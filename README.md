# DSP408 Console · Electron

The Electron edition of DSP408 Console provides live meters, settings reads
and firmware-specific edits for t.racks DSP processors. It connects directly
over Ethernet or USB HID on Linux and Windows x64. The interface remembers
your choice of English or German. [Python browser edition for Linux](https://github.com/DoctorRemoteControl/dsp408-console-tkinter)

The window loads the bundled shared DSP console. The main process owns the Ethernet
and USB connections, including Windows HID, and the renderer accesses them through
the sandboxed preload. An installed copy works offline.

## Optional chat and MCP

Open **Assistant** on the connected console, enter your OpenAI API key, and select **Start chat**. Ask about the device or review a proposed crossover change before applying it. To share the console with an external MCP client or use a key saved on the companion computer, open **Assistant settings → External MCP connection**. [Companion and MCP setup](https://github.com/DoctorRemoteControl/dsp408-console-ui/blob/main/docs/assistant.md)

## Run from source

Use Node.js 22.12 or later and npm. Run from a public source checkout or
build a runnable package using the commands below. Check GitHub Releases
for prebuilt downloads. [Linux build](#build-and-run-the-linux-application) · [Windows x64 build](#build-and-run-the-windows-x64-application) · [Releases](https://github.com/DoctorRemoteControl/dsp408-console-electron/releases)

```sh
git clone https://github.com/DoctorRemoteControl/dsp408-console-electron.git
cd dsp408-console-electron
npm ci
npm start
```

## Connect to a DSP

- **Ethernet**. Enter the DSP's address and select **Connect**. The default
  TCP port is `9761`. The app connects without sending a device PIN.
- **USB**. Plug in the DSP, select **USB**, use **Refresh devices**, then
  select the device and **Connect**. On Linux, follow the [device access
  instructions](#linux-usb). Windows x64 uses the bundled HIDAPI backend.

Use **Add another DSP** to connect more processors. When two or more are
connected, **Connected DSPs** shows live input and output levels for each.
Select a device in the overview to edit its settings. **Disconnect** closes
the selected connection and leaves the other devices connected.

Use one active controller session per DSP.

For a 4x4 Mini or Mini Pro V010, connect in **USB** mode on Linux or Windows
x64. The meter view shows four inputs and four outputs. Use **Channel settings** for settings and channel links, and **Presets** to list, recall or save device presets. To try preset recall and store
offline, choose **Simulator** in **Device connection**.
[Mini USB settings](#mini-and-mini-pro-over-usb) · [Mini preset simulation](#mini-preset-simulation)

## Firmware support

| Firmware | Ethernet | Linux USB HID | Windows x64 USB HID |
| --- | --- | --- | --- |
| DSP408 V0104 | Live meters, settings and preset reads, supported settings edits, channel link edits and preset recall/store | Live meters, checked EQ, input gate, output compressor and limiter edits, crossover, link and test-tone readback, and preset recall/store | Same USB controls as Linux |
| FIR408 V0113P | Live meters, read-only channel links, supported settings edits and preset recall/store | Live meters, checked channel gain, EQ, input gate, input compressor, output limiter, output crossover and FIR/IIR signal path edits, channel link readback, and preset recall/store | Same USB controls as Linux |
| FIR408 V0115P | Live meters and channel link edits | Live meters, read-only channel links and preset recall/store | Same USB controls as Linux |
| DSP204 and DSP206 V0104 / V0104P | Live meters and channel link, gain, mute, delay, crossover, PEQ, routing, dynamics and test tone edits | Live meters, read-only crossovers and channel links, and preset recall/store | Same USB controls as Linux |
| DSP408 V0104P | Live meters, channel link edits and read-only crossovers, dynamics and test tone | Live meters, read-only crossovers, channel links, dynamics and test tone, and preset recall/store | Same USB controls as Linux |
| `4x4MINI V010` and `4x4MINIPRO V010` | USB HID connection required | Live meters, read-only channel settings, checked channel link edits, and preset recall/store | Same USB controls as Linux |

The verification section records simulator, firmware replay and hardware
checks. [Verify](#verify)

### DSP204 and DSP206

DSP204 and DSP206 V0104 and V0104P also show live meters over
Ethernet or USB HID. The DSP204 displays InA, InB and Out1–Out4. The DSP206
displays InA, InB and Out1–Out6. These profiles use the firmware's Float32
level and CLIP thresholds. The shared packed threshold leaves CLIP unknown.
For LIMIT, the app reads the blocks containing the compressor ratios
and limiter thresholds at connection time. Those values gate the raw
activity for the panel LIMIT indicator. Reading or editing the output dynamics
records over Ethernet also refreshes these values.
**Crossovers** shows the stored high-pass and low-pass filters, and
**Channel settings** shows channel links over Ethernet and USB. On Ethernet, you can edit either pass on an unlinked
channel. The app checks the stored pair and the link settings before writing
and verifies them after the DSP acknowledges the change. Over Ethernet, the
channel cards provide gain and mute, and **Channel settings** provides delay.
These edits require an unlinked channel and verify the stored fields after
the DSP acknowledgment. Over Ethernet, **Parametric EQ** shows eight bands
for each input and nine for each output. Edit individual bands on unlinked
channels. The PEQ dialog also displays the channel-wide bypass state.
PEQ gain is truncated toward zero in 0.1 dB steps.
The Ethernet routing matrix shows InA and InB and the detected model's
physical outputs. Route and crosspoint gain changes affect the selected
output, including when that output is linked.
Select InA or InB under **Inputs** for its gate, or choose a channel under
**Outputs** for its compressor and limiter.
Threshold uses 0.5 dB steps. Each edit requires an unlinked target and checks
the full gate record or both output dynamics records and their bank's link
words before and after the write. The compact limiter has a fixed ratio.

### DSP408 V0104P

DSP408 V0104P shows high-pass and low-pass settings and link groups for
InA–InD and Out1–Out8 under **Crossovers** and **Channel settings**. **Input gates**, **Output compressors** and
**Limiters** read the stored dynamics settings on demand. Use Ethernet to
change channel link groups. Crossovers, dynamics and test tone are read-only
on both transports.

### Test tone

In **Device settings**, select **Read test tone** to read the global source and stored sine frequency. DSP408 V0104 and V0104P support
reads over Ethernet and USB HID. DSP408 V0104, DSP204 and DSP206 support
edits over Ethernet. Choose **Analog input**, **Pink noise**, **White noise**,
or **Sine**. The 31 sine frequencies range from 20 Hz to 20 kHz. Use **Apply source** or **Start sine**
to send the change. A source-only edit retains the current selector.
**Analog input** restores the input path and resets an invalid selector to
20 Hz. Choosing a sine frequency explicitly sets both source and selector.
The app verifies both stored values after the DSP acknowledgment and closes
the connection if it cannot confirm them.

## Mini and Mini Pro over USB

The Mini and Mini Pro firmware IDs `4x4MINI V010` and `4x4MINIPRO V010`
open a USB view with four inputs and four outputs on Linux and Windows x64.
The view shows the shared input signal and CLIP statuses independently and
each output's combined compressor/limiter indicator. The output indicators
use the ratio bytes captured at connection time. The USB connection reads all ten configuration blocks. Select a channel under **Inputs** or **Outputs** to inspect its name, gain, mute, polarity, link group, input gate or
output delay and compressor.
The **Overview → Matrix** and the output **Crossovers** views show the 4×4 on/off matrix and output filters.
The output EQ has seven bands with individual and global bypass. **Test tone**
reads the saved input source and sine selector. **Presets** shows the active slot
and live configuration name separately
from the directory names and occupancy for U01–U30, with F00 as the factory slot.

## Mini preset simulation

In **Device connection**, choose **Simulator**, select a firmware identity and instance, and connect. Open **Presets**. The active slot and live name appear above the directory. F00
recalls factory settings. U01 and U30 start with distinct stored settings.
Select an occupied slot to load it, or select any user slot to save. For an occupied destination,
confirm the displayed slot and previous name. The original editors use the Windows
ANSI code page. The simulation uses Windows-1252 and accepts 0–14 printable
bytes, including accented letters and the euro sign. Short names are padded with spaces.
Mute **Out1** in **Overview → Gain**, save to U02, load F00, then load U02 to compare the
readback. Each simulator instance keeps its own presets until the app closes.

The embedded working image and three preset images come from offline runs of
the original Mini V010 build `20230511A` and Mini Pro V010 build `20230106A`.
Both produced the same bytes for these fixtures. Recall restores the first 420
bytes and resets the test source, sine selector and output EQ bypass.
[Preset images](src/mini-preset-images.json) · [Desktop UI verification](test/renderer-mini-simulation.cjs)

## Device controls

### DSP408 V0104 and FIR408 V0113P settings

On DSP408 V0104 and FIR408 V0113P, use **Apply** or Enter
to submit an edited gain and **Mute** to toggle a channel. The status line
reports whether the DSP confirmed the change and whether the stored value
matched.

For DSP408 V0104 and FIR408 V0113P, the Ethernet startup configuration
includes the stored channel labels. The application displays a distinct label
beside its fixed channel ID. USB displays the channel IDs. Both transports
show the delay in milliseconds and polarity for every channel. Ethernet reads
them from the complete startup configuration.
USB startup reads only the configuration blocks needed for gain, mute, delay,
polarity, crossover, and the DSP408 V0104 LIMIT indicator.

DSP408 V0104 meters show CLIP when the sample clears the firmware's channel
threshold. The shared boundary value leaves CLIP unknown. The LIMIT indicator
combines the compressor and limiter activity using the stored ratio and
threshold.

FIR408 V0113P reports CLIP for all twelve channels using the last sample
observed with the front-panel LED off and the first observed with it on.
Samples between those bounds have an unknown CLIP state. FIR408 V0115P
uses its own firmware thresholds. Its three-byte meter samples omit the
lowest byte and leave one ambiguous value at each transition.
The browser meter uses the editor's amplitude scale. The V0113P API also
retains its calibrated relative level in `level_db`. When synchronized
limiter settings are available, the V0113P panel indicator stays off with
ratio zero or the +20 dB bypass threshold, even if the raw activity bit is set.

A successful Ethernet startup also displays the active preset slot and the
name stored in the active configuration. It shows whichever field the DSP
provides. The factory slot appears as `F00`.

### USB presets

Open **Presets** after connecting the DSP by USB. DSP204, DSP206 and DSP408
V0104/V0104P have 20 user slots, FIR408 V0113P/V0115P have 19, and Mini/Mini Pro
V010 have 30. All have the factory recall slot F00. To save, select a user slot
and enter 1 to 14 printable ASCII characters. The app checks the reviewed slot
and active name, then checks the device's acknowledgments and readback.
A recall refreshes the complete configuration and waits for a fresh meter
sample. The compact models keep their existing channel control support.

### Ethernet presets

On DSP408 V0104 and FIR408 V0113P, open **Presets** over Ethernet to view
the factory preset and user slots.
The DSP408 V0104 has 20 user slots and the FIR408 V0113P has 19. Loading a
preset replaces the DSP's active settings. The load checks that the selected
user slot is still occupied and its stored name has not changed. The app
waits for the DSP acknowledgment, confirms the active slot and name, and
reads the entire configuration. It rechecks the active slot and name
before replacing the displayed settings.
The first new meter sample restores the levels.

Select a user slot in **Presets** to save the current settings with a name of
1 to 14 printable ASCII characters. Saving to an occupied slot requires
overwrite approval. The app rechecks the slot before and after naming,
waits for the flash write and session acknowledgments, and verifies the
saved slot's occupancy and name. The active preset display follows the DSP.
FIR408 V0113P also verifies that the saved slot and name are active. The
DSP408 v1.05 editor defines U20 as a save destination and the simulator
verifies its selector. Device verification of a V0104 U20 save is pending.

**Channel settings** can rename any input or output over Ethernet. Use up
to eight printable ASCII characters. Clear the field and apply to remove a
name. The app checks the stored name before writing and reads back all eight
bytes after the DSP acknowledgment.

### FIR408 V0113P signal path and coefficients

Select an output, open **Crossovers**, choose **IIR** or **FIR** under **Signal path**
and select **Apply**. The DSP confirms the mode on Out1 through Out8 over Ethernet
or direct USB. Confirmed IIR shows the stored high-pass and low-pass. Confirmed
FIR shows the generator. On USB the output must be independent. Before activating
FIR the controller counts active input and output taps across both link banks,
including linked members. It checks the 4096-tap limit again after the DSP acknowledges.

On FIR408 V0113P, **FIR generator** reads filter type, window, high-pass
and low-pass frequencies, and tap count for all eight outputs on demand.
Ethernet editing is available for built-in filters on Out1, Out2 and
Out8. Each edit checks and verifies the full eight-byte record. The
generator settings are independent of the current FIR/IIR signal path.
USB and external filters are read-only.

In **Device settings**, **Save FIR file** reads the first 512 reported values for
the selected channel (InA, InB or Out8) on FIR408 V0113P over Ethernet. All 40 replies must pass
validation before the save dialog opens. The UTF-8 file contains one
decimal per line with enough precision to recover the original Float32
values. Longer filters are represented by their first 512 coefficients.

### Crossovers and link status

**Channel settings** also provides delay, polarity, and high-pass and low-pass
crossover controls. DSP408 V0104 supports crossover editing on unlinked
channels. The output comparison lists stored high-pass and low-pass values
for every physical output. Select an output name to inspect that channel. Unapplied
crossover edits remain with their original channel and are discarded if the
underlying DSP record changes. The V0104, DSP204, DSP206 and FIR408 V0113P editors show
the owner and peers and lock the filter controls when a group is linked
or cannot be confirmed. The app checks the complete input or output bank of link words
before writing and again after the DSP acknowledgment. FIR408 V0113P
supports crossover editing on independent outputs over Ethernet and direct USB.
Delay accepts 0 to 680 ms and follows the editors' whole-step conversion at
96 steps per millisecond. The native controller verifies the stored step after each edit.

Crossover frequency accepts 19.686266 to 20160 Hz. Both filter records are
read immediately before a write. If either record changed since the editor
loaded the channel, it shows the current settings for review. Each write
requires the DSP acknowledgment and exact readback of both filters. On
FIR408 V0113P, the selected filter retains its hidden Q index and accepts edits
when that index is 0 through 36.

### Equalizer, routing and dynamics

The **Parametric EQ** view reads the selected channel on demand over Ethernet
or USB. Inputs provide eight bands and outputs provide nine. Ethernet lets
you set frequency (19.686266 to 20160 Hz), gain (−12 to +12 dB), Q (0.4 to 128),
filter type and individual band bypass. PEQ gains use tenths of a dB toward zero.
+3.19 dB reads back as +3.1 dB and −3.19 dB reads back as −3.1 dB.
On DSP408 V0104 and FIR408 V0113P, the editor checks that the channel is
independent before writing over Ethernet or USB. It reloads the band and
shows intervening changes for review. After the DSP acknowledges the write,
the editor verifies the stored band, neighboring settings in the affected
blocks, bypass bits and the channel link bank.
The console shows the original editor's 101 Q labels. For example, selector 38
displays as 3.6. Entering that value on another band selects the same position.

Open **Overview → Matrix** to read the physical output rows. On a writable
Ethernet connection, click **On** or **Off** to toggle one input for that output.
The other input assignments keep their current state. Edit the gain in the same
cell (−60 to 0 dB), including when the route is off. Matrix gain entries
follow the editor steps toward zero. For example, entering −20.9 dB gives
−20.5 dB. A write first checks the current row against
the editor, then verifies the DSP acknowledgment and reads back the whole
row. USB displays the matrix read-only on DSP408 V0104 and FIR408 V0113P.

The **Gate** control under **Channel** reads threshold, attack, release and hold for
InA through InD on demand over Ethernet or USB. It supports DSP408 V0104
and FIR408 V0113P. Ethernet edits check the complete current record and
verify the matching readback after the ACK. Gate, compressor and limiter thresholds
use half-decibel steps toward zero. For example, −60.3 dB reads back as −60.0 dB.
Previously stored release and hold times below 10 ms remain visible.
Set both times to at least 10 ms to apply an edit. Direct USB also supports
these edits on independent inputs of both firmware profiles.

On DSP408 V0104, select an output (Out1–Out8) for the compressor. On
FIR408 V0113P, select an input (InA–InD). The app reads
threshold, ratio, attack, release and knee on demand. FIR408 also reports
frequency and type. Ethernet edits check and verify the complete record,
including the internal FIR408 context byte, which the app preserves. Direct USB
uses the same checked record on independent channels.

The **Limiter** control reads the selected output on demand over Ethernet
or USB. Edit threshold (−90 to +20 dB), attack (1 to 999 ms), release (10 to
3000 ms), and knee (0 to 12 dB) over Ethernet. Timing uses whole milliseconds. The DSP408 V0104 truncates
knee to a whole decibel. The FIR408 V0113P uses a whole-decibel knee and adds
a ratio selector (0 to 15). Larger stored ratio or knee values remain
visible and read-only. An edit checks the current raw record before sending
and requires the DSP acknowledgment and full matching readback. Direct USB
supports these edits on independent outputs of both firmware profiles.

### Startup and metering

During Ethernet startup, an unanswered read has one retry on the same
connection. Invalid frames and malformed configuration replies stop startup. After three consecutive unanswered optional reads, the controller
starts reading configuration blocks. It repeats an incomplete configuration
pass from the beginning and only enables controls after a complete pass.
Startup ends after three incomplete passes or three consecutive unanswered
configuration blocks. The session notice, writes, and write readback each
use a single attempt.

During live Ethernet metering, a delayed reply clears visible levels and
pauses editing while the request is still pending. A reply that arrives
within the additional 1.2-second grace period is discarded after validation.
A fresh request then supplies the visible levels. The connection closes
if either response fails. Startup and USB retain their normal meter deadline.

## Gain, crossovers, EQ and dynamics over direct USB

Select **USB** in **Device connection** and connect. On FIR408 V0113P, open the
channel strip in **Overview → Gain**, adjust **Target gain** and release the slider. The
four inputs and eight outputs each have their own gain control when independent.
The strip shows the confirmed gain from the DSP. A read-only strip displays
a read-only message in its expanded controls.

For FIR408 V0113P crossovers, select an independent
output, open **Crossovers**, and choose **IIR** to edit its high-pass or low-pass. Set the cutoff
and filter mode, then select **Apply high-pass** or **Apply low-pass**. Each
edit verifies the stored pair, including both Q indices. Choose **FIR** in the
same view to use the stored FIR filter.

After choosing an input or output, open **PEQ** for its frequency response and band controls,
or choose **Gate**, **Compressor** or **Limiter** on that channel. Edit a value and select **Apply**. On DSP408 V0104 the compressor
belongs to each output. On FIR408 V0113P it belongs to each input. Both have
input gates and output limiters.

On Linux and Windows x64, the USB transport checks the firmware identity and
command layout. The controller rereads the settings displayed for review and
the link bank before sending. It waits for the DSP acknowledgment, rereads the
stored record and checks the bank again. A linked channel, an unknown group or
an unsupported firmware keeps the corresponding edit unavailable. For DSP204,
DSP206 and other firmware versions, see the profile table above.

## Linux USB

DSP408 V0104 and FIR408 V0113P expose live meters and channel settings
over USB. For a FIR408 V0113P gain edit, the app confirms the exact firmware
identity, the displayed gain and both link banks. After the DSP acknowledges
the edit, the app compares every byte of the gain block and the blocks for
both link banks. Only the addressed gain word may change.

The user running the application needs read and write access to the DSP's
`/dev/hidrawN` node. A local administrator can grant temporary access to the
device shown by the USB selector. Replace the example path below with the
exact DSP path displayed by the app.

```sh
sudo setfacl -m "u:$(id -un):rw" /dev/hidrawN
```

Refresh the list after changing permissions.

The **Channel** view shows delay and polarity on DSP408 V0104 and
FIR408 V0113P. USB crossover reads cover every physical channel on the DSP204,
DSP206 and DSP408 with V0104 or V0104P firmware, and the outputs on FIR408 V0113P.

## Channel link edits

In **Channel settings**, open **Channel links** on DSP408 V0104/V0104P,
FIR408 V0115P and DSP204/DSP206 V0104/V0104P over Ethernet, or on Mini and Mini
Pro V010 over USB. Mini and Mini Pro link edits require the exact USB firmware
identity. Select other independent channels from the same input or output
bank to create a group. Select a member of an existing group to dissolve it.
**Review link edit** reads the DSP
and shows the members, the active preset slot and what the firmware copies.
The lowest channel leads a new group. On FIR408 V0115P the leader also copies
its stored FIR coefficients, and the result must fit within 4096 active taps
across both banks. Dissolving a group retains the current settings of each
member. Mini channel names and output routing stay local.

**Apply or resume saved link edit** starts the checked write sequence. The app verifies both banks
for each acknowledged row and reads the complete addressed configuration
after completion. If a connection drops, reconnect to the same DSP and select
**Apply or resume saved link edit** in **Channel settings**. The app checks the saved intent,
preset and configuration, then continues from the next outstanding row.
The plan persists across application restarts. **Discard saved link plan** clears
the local plan. Any rows already written remain on the DSP.

## Build and run the Linux application

```sh
npm run package:linux
```

The package under `release/` includes the Electron runtime and the native
HIDAPI binding. Linux USB uses the system libraries `libudev.so.1` and
`libusb-1.0.so.0`. On x86-64, start the application with this command.

```sh
env -u ELECTRON_RUN_AS_NODE ./release/DSP408-Controller-linux-x64/DSP408-Controller
```

The `env` invocation clears a variable that some Electron-based IDE terminals
set for their own child processes. From a regular desktop session you can
also launch the executable from the extracted package directory.

## Build and run the Windows x64 application

```sh
npm run package:windows
```

The portable build requires `zip` and `tar` on Unix. On Windows it uses
`tar.exe`. Extract `release/dsp408-controller-windows-x64-<version>.zip`
and run `DSP408-Controller.exe` from the extracted folder. Keep the
executable and its accompanying folders together.

To also build the unsigned installer, install NSIS 3.10 with the x64 stubs
and run `npm run package:windows -- --installer`. The setup installs for the
current user and adds a Start menu shortcut and an uninstall entry. Existing
install and program file names are used for upgrades.

The Windows USB backend uses the x64 DLL from [HIDAPI 0.16.0](https://github.com/libusb/hidapi/releases/tag/hidapi-0.16.0),
also bundled by the Java DSP408 protocol project. The DLL's BSD license is
included under [resources/windows-x64](resources/windows-x64/LICENSE-HIDAPI-BSD.txt).
The DLL's SHA-256 is
`29e62f1c97c15656e396765795535a688a1a2e130d60f2fb6217ab3f0fd6f11b`.

The Windows package can be cross-built on Linux.

## Maintaining the shared console

For shared screens, styles, icons and translations, edit `web/` in the public
`DoctorRemoteControl/dsp408-console-ui` repository. Commit the changes there
first. From the Electron project, export the chosen commit and check the result.
The generated files and their manifest belong in `console/`. The two
host-owned files there are `console-adapter.js`, which translates requests
to the native IPC bridge, and `package.json`, which declares ES modules.

```sh
python3 /path/to/dsp408-console-ui/tools/export_console.py ./console --ref REVISION
python3 /path/to/dsp408-console-ui/tools/export_console.py ./console --ref REVISION --check
```

## Verify

`npm run build` verifies the checked-in file inventory and SHA-256 hashes in
`console/console-ui.json` before compiling. Both package commands and
`npm test` run this check using files in this repository.

On Linux, the renderer smoke tests use Xvfb and `xauth` to supply a display. Clearing
`ELECTRON_RUN_AS_NODE` lets Electron open a window from an IDE terminal.

```sh
npm test
env -u ELECTRON_RUN_AS_NODE xvfb-run -a npx electron test/renderer-mini-simulation.cjs
# With playwright-core on NODE_PATH, exercise the normal or packaged window.
xvfb-run -a node test/shared-window.cjs
xvfb-run -a node test/usb-processing-window.cjs
xvfb-run -a node test/shared-window.cjs "$PWD/release/DSP408-Controller-linux-x64/DSP408-Controller"
```

The USB processing window sends edits from the shared controls through real IPC
and the native controller into simulated 64-byte HID reports. The original
DSP408 V0104 firmware dispatcher also acknowledged the four tested commands
and returned the changed EQ band, gate, compressor and limiter records in
addressed configuration blocks. The FIR408 HID emulator also checks gain writes to all 12 channels, stale
settings and links changed during the edit. Physical gain verification is
available for Out8 on Linux. The other FIR408 gain targets, processing edits
on both models, and Windows hardware remain unverified on physical DSPs.

The tests cover reference frames, firmware-specific decoding, simulated
sessions over TCP and USB HID, and FIR coefficient export. Gain and mute
tests cover successful readback, mismatched readback, and communication
failures. USB tests also check report boundaries, device selection, and
restricted writes. DSP204 and DSP206 LAN crossover and dynamics edits also
passed loopbacks against the original V0104 and V0104P ARM firmware. Physical
checks on those two models are pending. The renderer tests cover offline Mini
preset recall and store and channel link preview, apply and resume. Mini and
Mini Pro USB behavior was checked with simulated devices. Physical Mini and
Mini Pro USB sessions, native Windows app execution and USB tests on Windows
hardware are pending.

The [GitHub Actions workflow](.github/workflows/verify.yml) runs the
tests on Linux and Windows. The Windows job also builds and checks the
contents of the portable ZIP.

The desktop transport and firmware handling use DSP408 on OpenWrt as the
primary reference. [DSP408 on OpenWrt](https://github.com/DoctorRemoteControl/DSP408-on-OpenWrt)

The Java/OSGi controller and Raider provide a second comparison, including
the verified FIR408 Out8 gain workflow on Linux USB.

## License

DSP408 Console is distributed under the [MIT License](LICENSE). Packaged
dependencies retain their own license notices.
