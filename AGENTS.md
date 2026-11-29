# Electron desktop console

Edit shared screens, styles and translations in the private
`DoctorRemoteControl/dsp408-console-ui` repository under `web/`.
Export a committed revision into `console/` and check it using the commands
in [README.md](README.md#maintaining-the-shared-console).

This repository owns `console/console-adapter.js`, its ES module declaration in
`console/package.json`, and the native Electron main process, preload, transports
and simulations in `src/`. Run `npm test` after updating the adapter or the
bundled console. The public checkout builds independently.
