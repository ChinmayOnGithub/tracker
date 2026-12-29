# Regression Checklist

- [ ] Haptics disabled -> zero haptic calls on start/pause/finish/delete/toggle.
- [ ] Reduce motion enabled -> motion helper returns minimal fade durations and scale 1.0.
- [ ] Notification actions (`pause`, `resume`, `finish`, `start`) are idempotent under rapid double-taps and stale state.
- [ ] Finishing or clearing work cancels ongoing work notification.
- [ ] Undo snackbar restores deleted items without affecting irreversible permanent deletes.
- [ ] Settings (`Interaction` and `Notifications`) persist across restarts and separate concerns cleanly.
- [ ] Android release APK compiles cleanly (`assembleRelease`) with Quick Settings `TileService`, `shortcuts.xml`, and monochrome icon included.
- [ ] Physical device launch shows zero `AndroidRuntime:E` or `ReactNativeJS:E` errors.
