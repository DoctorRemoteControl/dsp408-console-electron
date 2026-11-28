import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, Socket } from 'node:net';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { encodeFrame, requestCommand } from '../src/protocol.js';
import { TcpTransport } from '../src/transport.js';

const command = Buffer.from([0x01, 0x00, 0x01, 0x12]);
const commandFrame = Buffer.from('100201000112100313', 'hex');
const ack = Buffer.from([0x01, 0x00, 0x01, 0x01]);
const ackFrame = Buffer.from('100201000101100300', 'hex');
const unrelatedFrame = Buffer.from('100201000125100324', 'hex');
const readyFrame = Buffer.from('1002010001be1003bf', 'hex');
const acceptsAck = (payload: Buffer) => payload.equals(ack);

async function loopback(t: TestContext) {
  const server = createServer();
  const sockets = new Set<Socket>();
  const peer = new Promise<Socket>(resolve => server.once('connection', resolve));
  server.on('connection', socket => {
    sockets.add(socket);
    socket.setNoDelay(true);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
  });
  t.after(async () => {
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  return { target: { host: '127.0.0.1', port: address.port }, peer };
}

async function openLoopback(t: TestContext, signal?: AbortSignal) {
  const { target, peer } = await loopback(t);
  const transport = await TcpTransport.connect(target, signal);
  t.after(() => transport.close());
  return { transport, socket: await peer };
}

async function readCommand(socket: Socket): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of socket.iterator({ destroyOnReturn: false })) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= commandFrame.length) break;
  }
  return Buffer.concat(chunks);
}

test('receives a fragmented ACK after ignoring unrelated frames and unframed bytes', { timeout: 1500 }, async t => {
  const { transport, socket } = await openLoopback(t);
  const reply = transport.request(command, (payload: Buffer) => payload[3] === 0x01);
  assert.deepEqual(await readCommand(socket), commandFrame);

  socket.write(Buffer.concat([unrelatedFrame, Buffer.from([0xff]), ackFrame.subarray(0, 5)]));
  await delay(15);
  socket.write(ackFrame.subarray(5));

  assert.deepEqual(await reply, ack);
});

test('rejects an overlapping request and completes the pending one', { timeout: 1500 }, async t => {
  const { transport, socket } = await openLoopback(t);
  const first = transport.request(command, acceptsAck);
  await assert.rejects(transport.request(command, acceptsAck), /pending/i);
  assert.deepEqual(await readCommand(socket), commandFrame);
  socket.write(ackFrame);
  assert.deepEqual(await first, ack);
});

test('closes a timed-out connection before another request can accept a late ACK', { timeout: 1500 }, async t => {
  const { transport, socket } = await openLoopback(t);
  const peerClosed = once(socket, 'close');
  const timedOut = assert.rejects(transport.request(command, acceptsAck, 40), /timed out/i);
  assert.deepEqual(await readCommand(socket), commandFrame);
  await timedOut;
  assert.equal(transport.closed, true);
  await assert.rejects(transport.request(command, acceptsAck));
  await peerClosed;
});

test('a late optional startup response cannot satisfy the next selector', { timeout: 1500 }, async t => {
  const { transport, socket } = await openLoopback(t);
  const matchesSelector = (selector: number) =>
    (payload: Buffer) => payload[3] === 0x29 && payload[4] === selector;
  const firstRead = readCommand(socket);
  await transport.optionalStartupRead(Buffer.from('0001022909', 'hex'), matchesSelector(9), 25);
  await firstRead;
  assert.equal(transport.closed, false);

  const secondRead = readCommand(socket);
  const result = transport.request(Buffer.from('000102290a', 'hex'), matchesSelector(10));
  await secondRead;
  socket.write(Buffer.from('100201000229091003221002010002290a100321', 'hex'));
  assert.equal((await result)[4], 10);
});

test('disconnect rejects both the pending request and readiness wait', { timeout: 1500 }, async t => {
  const { transport, socket } = await openLoopback(t);
  const failedRead = assert.rejects(transport.request(command, acceptsAck), /closed/i);
  const failedReady = assert.rejects(transport.waitForReady(), /closed/i);
  assert.deepEqual(await readCommand(socket), commandFrame);
  transport.close();
  await Promise.all([failedRead, failedReady]);
  assert.equal(transport.closed, true);
});

test('aborting during connection preserves the abort reason', { timeout: 1500 }, async t => {
  const { target } = await loopback(t);
  const controller = new AbortController();
  const connecting = TcpTransport.connect(target, controller.signal);
  const reason = new Error('Canceled device selection');
  controller.abort(reason);
  await assert.rejects(connecting, error => error === reason);
});

test('aborting an open socket rejects its pending request with the abort reason', { timeout: 1500 }, async t => {
  const controller = new AbortController();
  const { transport, socket } = await openLoopback(t, controller.signal);
  const reason = new Error('Canceled device selection');
  const failedRead = assert.rejects(transport.request(command, acceptsAck), error => error === reason);
  assert.deepEqual(await readCommand(socket), commandFrame);
  controller.abort(reason);
  await failedRead;
  assert.equal(transport.closed, true);
});

test('a peer ending its connection rejects the pending request', { timeout: 1500 }, async t => {
  const { transport, socket } = await openLoopback(t);
  const failedRead = assert.rejects(transport.request(command, acceptsAck), /closed/i);
  assert.deepEqual(await readCommand(socket), commandFrame);
  socket.end();
  await failedRead;
  assert.equal(transport.closed, true);
});

test('a peer reset preserves the socket error for the pending request', { timeout: 1500 }, async t => {
  const { transport, socket } = await openLoopback(t);
  const failedRead = assert.rejects(transport.request(command, acceptsAck), { code: 'ECONNRESET' });
  assert.deepEqual(await readCommand(socket), commandFrame);
  socket.resetAndDestroy();
  await failedRead;
  assert.equal(transport.closed, true);
});

test('the unsolicited ready marker is never used as a request reply', { timeout: 1500 }, async t => {
  const { transport, socket } = await openLoopback(t);
  const completed: string[] = [];
  const reply = transport.request(command, () => true).then(payload => {
    completed.push('reply');
    return payload;
  });
  const ready = transport.waitForReady().then(() => completed.push('ready'));
  assert.deepEqual(await readCommand(socket), commandFrame);
  socket.write(Buffer.concat([readyFrame, ackFrame]));
  assert.deepEqual(await reply, ack);
  await ready;
  assert.deepEqual(completed, ['ready', 'reply']);
});

test('the readiness window expires without closing a warm connection', { timeout: 1500 }, async t => {
  const { transport } = await openLoopback(t);
  await transport.waitForReady(15);
  assert.equal(transport.closed, false);
});

test('an incomplete startup send closes the socket without retrying', { timeout: 1500 }, async t => {
  const { transport } = await openLoopback(t);
  const request = requestCommand(0x10);
  const frame = encodeFrame(request);
  const write = Socket.prototype.write;
  let sends = 0;
  t.mock.method(Socket.prototype, 'write', function (this: Socket, ...args: Parameters<typeof write>) {
    if (Buffer.isBuffer(args[0]) && args[0].equals(frame)) {
      sends++;
      // A stalled write never invokes its completion callback.
      return false;
    }
    return Reflect.apply(write, this, args);
  });
  await assert.rejects(transport.startupRead(request, () => true, 25), /send timed out/i);
  assert.equal(sends, 1);
  assert.equal(transport.closed, true);
});

test('only read commands can use a LAN startup retry', async t => {
  const { transport } = await openLoopback(t);
  for (const request of [requestCommand(0x12), requestCommand(0x34, [11, 0, 0]), requestCommand(0x40)]) {
    await assert.rejects(transport.startupRead(request, () => true, 25), /invalid DSP LAN startup read/i);
    assert.equal(transport.closed, false);
  }
});

test('a partial stale ACK cannot verify a later write', { timeout: 1500 }, async t => {
  const { transport, socket } = await openLoopback(t);
  const meter = Buffer.from([1, 0, 1, 0x40]);
  const first = transport.request(requestCommand(0x40), payload => payload.equals(meter));
  await readCommand(socket);
  socket.write(Buffer.concat([encodeFrame(meter), ackFrame.subarray(0, 5)]));
  await first;

  const failed = assert.rejects(transport.request(command, acceptsAck, 60), /response timed out/i);
  await readCommand(socket);
  socket.write(ackFrame.subarray(5));
  await failed;
  assert.equal(transport.closed, true);
});

test('a partial old block cannot replace the fresh reply to a new request', { timeout: 1500 }, async t => {
  const { transport, socket } = await openLoopback(t);
  const block = (selector: number, value: number) => Buffer.from([1, 0, 3, 0x24, selector, value]);
  const first = transport.request(requestCommand(0x27, [27]), payload => payload[4] === 27);
  await readCommand(socket);
  const stale = encodeFrame(block(28, 7));
  socket.write(Buffer.concat([encodeFrame(block(27, 0)), stale.subarray(0, 5)]));
  await first;

  const result = transport.startupRead(requestCommand(0x27, [28]), payload => payload[4] === 28);
  await readCommand(socket);
  socket.write(Buffer.concat([stale.subarray(5), encodeFrame(block(28, 99))]));
  assert.deepEqual(await result, block(28, 99));
});

test('a retry can still complete a partial reply to the same startup read', { timeout: 1500 }, async t => {
  const { transport, socket } = await openLoopback(t);
  const request = requestCommand(0x10);
  const payload = Buffer.from([1, 0, 2, 0x10, 0x33]);
  const frame = encodeFrame(payload);
  const result = transport.startupRead(request, response => response.equals(payload), 60);
  assert.deepEqual(await readCommand(socket), encodeFrame(request));
  socket.write(frame.subarray(0, 5));
  assert.deepEqual(await readCommand(socket), encodeFrame(request));
  socket.write(frame.subarray(5));
  assert.deepEqual(await result, payload);
});
