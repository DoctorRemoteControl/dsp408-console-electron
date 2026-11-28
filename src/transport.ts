import { setImmediate as afterPoll } from 'node:timers/promises';
import { Socket } from 'node:net';
import { encodeFrame, FrameDecoder, isReply, requestCommand } from './protocol.js';
import type { DspTransport, TcpTarget } from './types.js';

const CONNECT_TIMEOUT_MS = 2000;
const RESPONSE_TIMEOUT_MS = 1200;
const READY_WAIT_MS = 500;
const READY_MARKER = Buffer.from([0x01, 0x00, 0x01, 0xbe]);
const STARTUP_READ_COMMANDS = new Set([0x10, 0x13, 0x2c, 0x22, 0x14, 0x29, 0x56, 0x27]);

interface PendingRequest {
  accepts(payload: Buffer): boolean;
  resolve(payload: Buffer): void;
  reject(reason: unknown): void;
  timer: ReturnType<typeof setTimeout>;
}

interface ExchangeOptions {
  keepOpenOnTimeout?: boolean;
  retryingSameRead?: boolean;
  onMeterGrace?: () => void;
}

interface ReadyWaiter {
  resolve(): void;
  reject(reason: unknown): void;
}

export class ResponseTimeout extends Error {}

export class TcpTransport implements DspTransport {
  private readonly decoder = new FrameDecoder('reject');
  private readonly readyWaiters = new Set<ReadyWaiter>();
  private ready = false;
  private pending: PendingRequest | undefined;
  private failure: { cause: unknown } | undefined;

  private constructor(private readonly socket: Socket, private readonly signal?: AbortSignal) {
    socket.on('data', (chunk: Buffer) => this.receive(chunk));
    socket.on('error', (error: Error) => this.terminate(error));
    socket.once('end', () => this.close());
    socket.once('close', () => this.close());
    signal?.addEventListener('abort', this.abort, { once: true });
  }

  static async connect(target: TcpTarget, signal?: AbortSignal): Promise<TcpTransport> {
    signal?.throwIfAborted();
    const socket = new Socket();
    const transport = new TcpTransport(socket, signal);

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        socket.off('connect', onConnected);
        socket.off('close', onClosed);
      };
      const onConnected = () => {
        cleanup();
        resolve(transport);
      };
      const onClosed = () => {
        cleanup();
        reject(transport.failure?.cause);
      };
      const timer = setTimeout(() => {
        transport.terminate(new Error(`DSP connection timed out after ${CONNECT_TIMEOUT_MS} ms`));
      }, CONNECT_TIMEOUT_MS);

      socket.once('connect', onConnected);
      socket.once('close', onClosed);
      try {
        socket.setNoDelay(true);
        socket.connect({ host: target.host, port: target.port });
      } catch (error) {
        transport.terminate(error);
      }
    });
  }

  get closed(): boolean {
    return this.failure !== undefined;
  }

  async request(
    payload: Uint8Array,
    accepts: (payload: Buffer) => boolean,
    timeoutMs = RESPONSE_TIMEOUT_MS,
  ): Promise<Buffer> {
    return this.exchange(payload, accepts, timeoutMs);
  }

  async discardBufferedReplies(): Promise<void> {
    if (this.pending) throw new Error('Another DSP request is pending');
    // With no pending request, the data handler discards complete frames. Give
    // the socket another poll turn to deliver any replies already buffered.
    await afterPoll();
    await afterPoll();
    if (this.failure) throw this.failure.cause;
  }

  /** Retry a known read once if its completed send was followed by a response timeout. */
  async startupRead(
    payload: Uint8Array,
    accepts: (payload: Buffer) => boolean,
    timeoutMs = RESPONSE_TIMEOUT_MS,
  ): Promise<Buffer> {
    if (payload[0] !== 0 || payload[1] !== 1 || payload[2] !== payload.length - 3 ||
        !STARTUP_READ_COMMANDS.has(payload[3])) {
      throw new Error('Invalid DSP LAN startup read.');
    }
    try {
      return await this.exchange(payload, accepts, timeoutMs, { keepOpenOnTimeout: true });
    } catch (error) {
      if (!(error instanceof ResponseTimeout)) throw error;
      return this.exchange(payload, accepts, timeoutMs, { keepOpenOnTimeout: true, retryingSameRead: true });
    }
  }

  /** For startup queries with a reply distinguishable from the next command. */
  async optionalStartupRead(
    payload: Uint8Array,
    accepts: (payload: Buffer) => boolean,
    timeoutMs: number,
  ): Promise<void> {
    try {
      await this.exchange(payload, accepts, timeoutMs, { keepOpenOnTimeout: true });
    } catch (error) {
      if (!(error instanceof ResponseTimeout)) throw error;
    }
  }

  async pollMeter(
    onGrace: () => void,
    timeoutMs = RESPONSE_TIMEOUT_MS,
  ): Promise<{ reply: Buffer; expired: boolean }> {
    let expired = false;
    const reply = await this.exchange(requestCommand(0x40), payload => isReply(payload, 0x40), timeoutMs, {
      onMeterGrace: () => {
        expired = true;
        onGrace();
      },
    });
    return { reply, expired };
  }

  private async exchange(
    payload: Uint8Array,
    accepts: (payload: Buffer) => boolean,
    timeoutMs: number,
    { keepOpenOnTimeout, retryingSameRead, onMeterGrace }: ExchangeOptions = {},
  ): Promise<Buffer> {
    if (this.failure) throw this.failure.cause;
    if (this.pending) throw new Error('Another DSP request is pending');
    if (!retryingSameRead) this.decoder.ignoreFrameAlreadyStarted();
    const frame = encodeFrame(payload);

    return new Promise((resolve, reject) => {
      let sent = false;
      const expire = (elapsedMs: number) => {
        const timeout = sent
          ? new ResponseTimeout(`DSP response timed out after ${elapsedMs} ms`)
          : new Error(`DSP send timed out after ${elapsedMs} ms`);
        if (keepOpenOnTimeout && sent) {
          this.pending = undefined;
          reject(timeout);
        } else {
          // ACKs have no request ID. A late ACK must never verify a later request.
          this.terminate(timeout);
        }
      };
      const timer = setTimeout(() => {
        if (!sent || !onMeterGrace) {
          expire(timeoutMs);
          return;
        }
        // Meter replies cannot identify which request they answer. Keep the original pending.
        pending.timer = setTimeout(() => expire(timeoutMs * 2), timeoutMs);
        try {
          onMeterGrace();
        } catch (error) {
          this.terminate(error);
        }
      }, timeoutMs);
      const pending = { accepts, resolve, reject, timer };
      this.pending = pending;
      try {
        this.socket.write(frame, error => {
          if (error) this.terminate(error);
          else sent = true;
        });
      } catch (error) {
        this.terminate(error);
      }
    });
  }

  async waitForReady(timeoutMs = READY_WAIT_MS): Promise<void> {
    if (this.failure) throw this.failure.cause;
    if (this.ready) return;

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.readyWaiters.delete(waiter);
      };
      const waiter: ReadyWaiter = {
        resolve: () => {
          cleanup();
          resolve();
        },
        reject: reason => {
          cleanup();
          reject(reason);
        },
      };
      // Warm reconnects may proceed without the unsolicited startup marker.
      const timer = setTimeout(waiter.resolve, Math.min(timeoutMs, READY_WAIT_MS));
      this.readyWaiters.add(waiter);
    });
  }

  close(): void {
    this.terminate(new Error('DSP connection closed'));
  }

  private readonly abort = () => this.terminate(this.signal?.reason);

  private receive(chunk: Buffer): void {
    if (this.closed) return;
    try {
      for (const payload of this.decoder.push(chunk)) {
        if (payload.equals(READY_MARKER)) {
          this.ready = true;
          for (const waiter of this.readyWaiters) waiter.resolve();
          continue;
        }
        const pending = this.pending;
        if (pending?.accepts(payload) && this.pending === pending) {
          this.pending = undefined;
          clearTimeout(pending.timer);
          pending.resolve(payload);
        }
      }
    } catch (error) {
      this.terminate(error);
    }
  }

  private terminate(cause: unknown): void {
    if (this.failure) return;
    this.failure = { cause };
    this.signal?.removeEventListener('abort', this.abort);
    this.socket.destroy();

    const pending = this.pending;
    if (pending) {
      this.pending = undefined;
      clearTimeout(pending.timer);
      pending.reject(cause);
    }
    for (const waiter of this.readyWaiters) waiter.reject(cause);
  }
}
