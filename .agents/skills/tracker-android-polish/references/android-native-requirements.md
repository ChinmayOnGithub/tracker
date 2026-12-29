# Android Native Requirements

## Persistent Work Timer Notification
- Stable notification ID (`tracker-work-active`) updated in place on Start, Pause, Resume, Finish.
- Chronometer elapsed display without 1-second polling notifications.
- Action buttons (`PAUSE`, `RESUME`, `FINISH`, `START`) routed through an idempotent handler backed by `WorkSessionService` APIs.
- Cleared immediately on Finish / Reset / Logout.

## Quick Settings Tile (`TrackerWorkTileService.kt`)
- Extends `android.service.quicksettings.TileService`.
- Reads `TrackerWidgetStorage` & `TrackerWidgetAuth`.
- Maps tile state: `No active session` (Start Work), `ACTIVE` (Running · Pause), `PAUSED` (Paused · Resume), unauthenticated (`UNAVAILABLE`).

## App Launcher Shortcuts & Monochrome Adaptive Icon
- `res/xml/shortcuts.xml`: Start work (`tracker:///work?widgetAction=start`), Add note (`tracker:///notes`), Open today's journal (`tracker:///journal`).
- `<monochrome>` layer inside adaptive launcher icon resources for Material You themed icons.
