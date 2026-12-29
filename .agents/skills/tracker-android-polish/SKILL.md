---
name: tracker-android-polish
description: Comprehensive workflow for implementing consistent Android interactions, shared motion tokens, centralized haptics, persistent work timer notifications, Android Quick Settings tile, launcher shortcuts, themed adaptive icons, Material You dynamic accents, and visual polish in Tracker mobile.
---

# Tracker Android Polish Skill

Read the reference specifications in `references/` before modifying interaction, notification, or native Android code:

1. `references/motion-system.md` — Shared durations, easing curves, reduced-motion policy, and standard transition rules.
2. `references/interaction-spec.md` — Centralized `HapticsService`, gesture rules, Undo snackbars, pull-to-refresh, scroll-to-top, and keyboard/Back behavior.
3. `references/android-native-requirements.md` — Persistent Work Timer notification & actions, Quick Settings `TileService`, launcher `shortcuts.xml`, adaptive monochrome icon, and Expo config plugin wiring.
4. `references/regression-checklist.md` — Mandatory automated and physical-device test scenarios across light/dark mode, offline, restart, and Android versions.

## Execution Order

1. Establish shared foundations in `m/src/shared/interaction/` first (`motion.ts`, `interactionSettings.ts`, `haptics.ts`, `animationPresets.ts`, `snackbar/`, `gestures/`).
2. Wire shared components (`Button`, `ProgressBar`, `Skeleton`, `TrackerTabBar` re-tap scroll-to-top) and consistent navigation transitions.
3. Upgrade `workNotifications.ts` with ongoing active-session notification, chronometer elapsed display, interactive idempotent actions, and permission/channel settings.
4. Implement native Android components (`TrackerWorkTileService.kt`, `shortcuts.xml`, `<monochrome>` adaptive icon) via `m/plugins/withAndroidWidget.js`.
5. Expose clean **Interaction** settings (separate from **Notifications**) and validate every feature via tests and Android APK build/install.
