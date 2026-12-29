# Shared Interaction & Haptics Specification

## HapticsService (`@/shared/interaction/haptics`)
All components call `HapticsService`:
- `selection()` -> toggle switches, pull-to-refresh threshold, tab scroll-to-top
- `light()` -> start work, pause work, long press, card reorder, save success
- `medium()` -> delete / move to Bin
- `success()` -> finish work
- `warning()` / `error()` -> failed action / validation error

Rules:
- Respect `InteractionSettings.hapticFeedback` (`true` by default).
- Never fire haptics during render or 1s timer ticks.
- Dedupe rapid duplicate triggers within 40ms.

## Gestures, Undo & Sharing
- `SwipeActionRow`: horizontal activation threshold > vertical pan tolerance so scrolling never misfires.
- `SnackbarProvider`: global Undo toast respecting `undoDurationSeconds` (3s/5s/8s) only for reversible actions.
- `TrackerTabBar`: re-tapping active tab emits scroll-to-top event without resetting filters.
