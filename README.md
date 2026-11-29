# DSP408 Console

The Electron version of DSP408 Console supports t.racks DSP408 V0104 and FIR408 V0113P.
The application connects directly over Ethernet or USB HID on Linux and
Windows x64 and displays live levels, gain and mute for all twelve channels. After a supported write,
it reads the stored parameter back from the DSP and shows the actual value.

## Firmware support

| Firmware | Ethernet | USB HID on Linux and Windows x64 |
| --- | --- | --- |
| DSP408 V0104 | Live meters, settings reads and supported edits including channel link groups and test tone | Live meters and settings reads including test tone |
| FIR408 V0113P | Live meters, channel link groups, settings reads and supported edits | Live meters, channel link groups and settings reads |
| FIR408 V0115P | Live meters and checked channel link edits | Live meters and read-only channel link groups |
| DSP204 and DSP206 V0104 / V0104P | Live meters and checked channel link, gain, mute, delay, crossover, PEQ, routing matrix, input gate, output compressor, limiter and test tone edits | Live meters, crossover reads and channel link groups |
| DSP408 V0104P | Live meters, checked channel link edits and read-only crossover, gate, compressor, limiter and test tone settings | Live meters and read-only crossover, channel link groups, gate, compressor, limiter and test tone settings |
| `4x4MINI V010` and `4x4MINIPRO V010` | — | Live meters, checked channel link edits, and reads of channel settings, stored test tone and preset directory |

Linux USB also supports FIR408 V0113P Out8 gain.

DSP204 and DSP206 V0104 and V0104P also show live meters over
Ethernet or USB HID. The DSP204 displays InA, InB and Out1–Out4. The DSP206
displays InA, InB and Out1–Out6. These profiles use the firmware's Float32
level and CLIP thresholds. The shared packed threshold leaves CLIP unknown.
For LIMIT, the app reads the blocks containing the compressor ratios
and limiter thresholds at connection time. Those values gate the raw
activity for the panel LIMIT indicator. Reading or editing the output dynamics
records over Ethernet also refreshes these values.
**Channel settings** shows the stored high-pass and low-pass filters and link
groups over Ethernet and USB. On Ethernet, you can edit either pass on an unlinked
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
The Ethernet dynamics dialogs cover **Input gates** for InA and InB and
**Output compressors** and **Output limiters** for each physical output.
Threshold uses 0.5 dB steps. Each edit requires an unlinked target and checks
the full gate record or both output dynamics records and their bank's link
words before and after the write. The compact limiter has a fixed ratio.

DSP408 V0104P shows high-pass and low-pass settings and link groups for
InA–InD and Out1–Out8 in **Channel settings**. **Input gates**, **Output compressors** and
**Limiters** read the stored dynamics settings on demand. Use Ethernet to
change channel link groups.

Open **Test tone** to read the global source and stored sine frequency, and
use **Refresh** to read both values again. DSP408 V0104 and V0104P support
reads over Ethernet and USB HID. DSP408 V0104, DSP204 and DSP206 support
edits over Ethernet. Choose **Analog input**, **Pink noise**, **White noise**,
or **Sine**. The 31 sine frequencies range from 20 Hz to 20 kHz. Use **Apply**
to send the change. A source-only edit retains the current selector.
**Analog input** restores the input path and resets an invalid selector to
20 Hz. Choosing a sine frequency explicitly sets both source and selector.
The app verifies both stored values after the DSP acknowledgment and closes
the connection if it cannot confirm them.

The Mini and Mini Pro firmware IDs `4x4MINI V010` and `4x4MINIPRO V010`
open a USB view with four inputs and four outputs. The view shows
the shared input signal and CLIP statuses independently and each output's
combined compressor/limiter indicator. The output indicators use the ratio
bytes captured at connection time. Opening **Channel settings** or using its
refresh action reads all ten configuration blocks. Select a channel to inspect
its name, gain, mute, polarity, link group, input gate or output delay and compressor.
The same view shows the 4×4 on/off routing matrix, output crossovers and
seven PEQ bands per output with individual and global bypass. **Test tone**
reads the saved input source and sine selector. **Presets** shows the live
configuration name separately from the directory names and availability for
U01–U30, with F00 representing the factory slot.

While disconnected, open **Mini preset simulation** and choose a firmware identity.
The active slot and live name appear above the directory. F00 recalls factory
settings. U01 and U30 start with distinct stored settings. Select an occupied
slot to load it, or select any user slot to save. For an occupied destination,
confirm the displayed slot and previous name. The original editors use the Windows
ANSI code page. The simulation uses Windows-1252 and accepts 0–14 printable
bytes, including accented letters and the euro sign. Short names are padded with spaces.
Toggle **Mute Out1**, save to U02, load F00, then load U02 to compare the
readback. Each model keeps its own simulated presets until the app closes.

The embedded working image and three preset images come from offline runs of
the original Mini V010 build `20230511A` and Mini Pro V010 build `20230106A`.
Both produced the same bytes for these fixtures. Recall restores the first 420
bytes and resets the test source, sine selector and output EQ bypass. Physical
Mini USB connections provide read-only access.
[Preset images](src/mini-preset-images.json) · [Desktop UI verification](test/renderer-mini-simulation.cjs)

The interface supports English and German. The language control in the window
remembers the selected language.

Displayed PEQ Q values are estimates from the DSP selector curve for both
firmware profiles. An unedited Q keeps its exact stored selector in an outgoing
write. Explicit Q edits use the same decimal rounding and verified readback.

## Run from source

Use Node.js 22.12 or later and npm. GitHub access to the private repository is required.

```sh
git clone https://github.com/DoctorRemoteControl/dsp408-console-electron.git
cd dsp408-console-electron
npm ci
npm start
```

For Ethernet, enter the DSP address and select **Connect**. The default
port is `9761`. On DSP408 V0104 and FIR408 V0113P, use **Apply** or Enter
to submit an edited gain and **Mute** to toggle a channel. The status line
reports whether the DSP confirmed the change and whether the stored value
matched. The desktop application does not send a device PIN during connection.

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

A successful Ethernet startup also displays the active preset slot and the
name stored in the active configuration. It shows whichever field the DSP
provides. The factory slot appears as `F00`.

Open **Presets** over Ethernet to view the factory preset and user slots.
The DSP408 V0104 has 20 user slots and the FIR408 V0113P has 19. Loading a
preset replaces the DSP's active settings. The load checks that the selected
user slot is still occupied and its stored name has not changed. The app
waits for the DSP acknowledgment, confirms the active slot and name, and
reads the entire configuration. It rechecks the active slot and name
before replacing the displayed settings.
The first new meter sample restores the levels. Preset listing, loading
and saving require Ethernet.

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

**Signal path** shows whether each FIR408 V0113P output uses IIR or FIR.
Over Ethernet, select the mode for Out1 through Out8. The app checks the
mode before writing, requires the DSP acknowledgment, and reads the mode
back to confirm the change. USB shows the mode read-only.

On FIR408 V0113P, **FIR generator** reads filter type, window, high-pass
and low-pass frequencies, and tap count for all eight outputs on demand.
Ethernet editing is available for built-in filters on Out1, Out2 and
Out8. Each edit checks and verifies the full eight-byte record. The
generator settings are independent of the current FIR/IIR signal path.
USB and external filters are read-only.

**Export FIR coefficients** reads the first 512 reported values for InA,
InB or Out8 on FIR408 V0113P over Ethernet. All 40 replies must pass
validation before the save dialog opens. The UTF-8 file contains one
decimal per line with enough precision to recover the original Float32
values. Longer filters are represented by their first 512 coefficients.

**Channel settings** also provides delay, polarity, and high-pass and low-pass
crossover controls. DSP408 V0104 supports crossover editing on unlinked
channels. The output comparison lists stored high-pass and low-pass values
for every physical output. Select an output name to inspect that channel. Unapplied
crossover edits remain with their original channel and are discarded if the
underlying DSP record changes. The V0104, DSP204, DSP206 and FIR408 V0113P editors show
the owner and peers and lock the filter controls when a group is linked
or cannot be confirmed. The app checks the complete input or output bank of link words
before writing and again after the DSP acknowledgment. FIR408 V0113P
supports crossover editing on independent outputs.
Delay accepts 0 to 680 ms and follows the editors' whole-step conversion at
96 steps per millisecond. The editor prefills a six-decimal value that preserves
the current step when applied again.

Crossover frequency accepts 19.686266 to 20160 Hz. Both filter records are
read immediately before a write. If either record changed since the editor
loaded the channel, it shows the current settings for review. Each write
requires the DSP acknowledgment and exact readback of both filters. On
FIR408, the selected filter retains its hidden Q index and accepts edits
when that index is 0 through 36.

The **Parametric EQ** view reads the selected channel on demand over Ethernet
or USB. Inputs provide eight bands and outputs provide nine. Ethernet lets
you set frequency (19.686266 to 20160 Hz), gain (−12 to +12 dB), Q (0.4 to 128),
filter type and individual band bypass. USB shows these values read-only.
The editor reloads a band before writing, shows any intervening changes for
review, and verifies the DSP acknowledgment, stored band fields and its own
bypass bit after each write.

The **Routing matrix** view reads the physical output rows on demand.
Each row shows the input assignments and their crosspoint gains. To edit over Ethernet, choose the inputs that feed an
output or adjust one crosspoint gain between −60 and 0 dB. The DSP408 V0104
truncates typed gains according to its editor's steps. The FIR408 V0113P
rounds to the nearest gain step. A write first checks the current row against
the editor, then verifies the DSP acknowledgment and reads back the whole
row. USB displays the matrix read-only on DSP408 V0104 and FIR408 V0113P.

The **Input gates** view reads threshold, attack, release and hold for
InA through InD on demand over Ethernet or USB. It supports DSP408 V0104
and FIR408 V0113P. Ethernet edits check the complete current record and
verify the matching readback after the ACK. Threshold rounds to the nearest
0.5 dB. Previously stored release and hold times below 10 ms remain visible.
Set both times to at least 10 ms to apply an edit. USB is read-only.

On DSP408 V0104, **Output compressors** covers Out1 through Out8. On
FIR408 V0113P, **Input compressors** covers InA through InD. The app reads
threshold, ratio, attack, release and knee on demand. FIR408 also reports
frequency and type. Ethernet edits check and verify the complete record,
including the internal FIR408 context byte, which the app preserves. USB
is read-only.

The **Output limiters** view reads all eight outputs on demand over Ethernet
or USB. Edit threshold (−90 to +20 dB), attack (1 to 999 ms), release (10 to
3000 ms), and knee (0 to 12 dB) over Ethernet. Threshold rounds to the nearest
half-decibel and timing uses whole milliseconds. The DSP408 V0104 truncates
knee to a whole decibel. The FIR408 V0113P uses a whole-decibel knee and adds
a ratio selector (0 to 15). Larger stored ratio or knee values remain
visible and read-only. An edit checks the current raw record before sending
and requires the DSP acknowledgment and full matching readback. USB displays
the limiter settings read-only.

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

## Linux USB

Select **USB**, choose a discovered DSP, and select **Connect**. Use **Refresh**
after plugging in the device. DSP408 V0104 and FIR408 V0113P expose live
meters and channel settings over USB. The verified USB write is **Out8 gain
on FIR408 V0113P**. The app requires the exact USB firmware identity for this
write, checks the ACK, and reads the value back.

The user running the application needs read and write access to the DSP's
`/dev/hidrawN` node. A local administrator can grant temporary access to the
device shown by the USB selector. Replace the example path below with the
exact DSP path displayed by the app.

```sh
sudo setfacl -m "u:$(id -un):rw" /dev/hidrawN
```

Refresh the list after changing permissions. Use one active application
session per DSP.

The **Channel settings** dialog shows delay and polarity on DSP408 V0104 and
FIR408 V0113P. USB crossover reads cover every physical channel on the DSP204,
DSP206 and DSP408 with V0104 or V0104P firmware, and the outputs on FIR408 V0113P.

## Channel link edits

In **Channel settings**, open **Change link group**. Select other independent
channels from the same input or output bank to create a group. Select a
member of an existing group to dissolve it. **Review change** reads the DSP
and shows the members, the active preset slot and what the firmware copies.
The lowest channel leads a new group. On FIR408 V0115P the leader also copies
its stored FIR coefficients, and the result must fit within 4096 active taps
across both banks. Dissolving a group retains the current settings of each
member. Mini channel names and output routing stay local.

**Apply** starts the checked write sequence. The app verifies both banks
for each acknowledged row and reads the complete addressed configuration
after completion. If a connection drops, reopen **Channel settings** on the
same DSP and select **Resume saved change**. The app checks the saved intent,
preset and configuration, then continues from the next outstanding row.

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
`tar.exe`. Extract the ZIP from `release/` and run `DSP408-Controller.exe`
from the extracted folder. Keep the executable and its accompanying folders together.
Use **Ethernet** for direct network control. In **USB** mode, select **Refresh**
after connecting a DSP, choose it, and select **Connect**. Windows USB
displays live levels and reads the settings shown in the
[firmware table](#firmware-support). Link groups can be edited on Mini and Mini Pro.

To also build the unsigned installer, install NSIS 3.10 with the x64 stubs
and run `npm run package:windows -- --installer`. The setup installs for the
current user and adds a Start menu shortcut and an uninstall entry. Existing
install and program file names are used for upgrades.

The Windows USB backend uses the x64 DLL from [HIDAPI 0.16.0](https://github.com/libusb/hidapi/releases/tag/hidapi-0.16.0),
also bundled by the Java DSP408 protocol project. The DLL's BSD license is
included in `resources/windows-x64/`. Its SHA-256 is
`29e62f1c97c15656e396765795535a688a1a2e130d60f2fb6217ab3f0fd6f11b`.

The Windows package can be cross-built on Linux. Automated tests use simulated
USB devices. Native Windows execution and USB hardware verification are pending.

## Verify

```sh
npm test
xvfb-run -a npx electron test/renderer-mini-simulation.cjs
```

The tests cover reference frames, firmware-specific decoding, simulated
sessions over TCP and USB HID, and FIR coefficient export. Gain and mute
tests cover successful readback, mismatched readback, and communication
failures. USB tests also check report boundaries, device selection, and
restricted writes. DSP204 and DSP206 LAN crossover and dynamics edits also
passed loopbacks against the original V0104 and V0104P ARM firmware. Physical
checks on those two models are pending.

The [GitHub Actions workflow](.github/workflows/verify.yml) runs the
tests on Linux and Windows. The Windows job also builds and checks the
contents of the portable ZIP.

The desktop transport and firmware handling use DSP408-OpenWrt as the primary
reference. The Java/OSGi controller and Raider provide a second comparison,
including the verified FIR408 Out8 gain workflow on Linux USB.

## License

DSP408 Console is distributed under the [MIT License](LICENSE). Packaged
dependencies retain their own license notices.
