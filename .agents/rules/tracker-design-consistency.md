# Tracker Design & Interaction Consistency Rule

These rules apply permanently across all mobile (`m/`) changes:

1. **Reuse Shared Design Tokens & Components**: Use `@/theme/tokens`, `@/theme/ThemeContext`, and shared components (`Button`, `Card`, `ProgressBar`, `Skeleton`, `ContributionHeatmap`, `TrackerIcon`). Never invent ad-hoc color palettes, arbitrary spacing/padding hacks for system bars, or a second design system.
2. **Single Motion System**: Always import durations, easing curves, and press/sheet presets from `@/shared/interaction/motion` and `@/shared/interaction/animationPresets`. Never hardcode independent animation timings or conflicting directions inside individual screens.
3. **Centralized Haptics**: Never call `expo-haptics` or `Vibration` directly inside feature components. Always call `HapticsService` from `@/shared/interaction/haptics`, which enforces user preference (`hapticFeedback`), throttling, and deduplication.
4. **Reduced Motion & Accessibility**: Respect `reduceMotion` (`InteractionSettings`) and Android `AccessibilityInfo` preferences across every animation. Keep touch targets at `>= 48px`.
5. **Single Authoritative State**: Never duplicate timer calculations or notification state. Mobile app, notifications, Quick Settings tile, and Android widgets must share the canonical `WorkSessionService` / `/api/mobile/v1/work/session` source of truth and idempotent actions.
6. **Reversible Destructive Actions**: Use `SnackbarProvider` with the shared `Undo` pattern wired to soft-delete / `Bin` restore for reversible deletions; never show Undo for permanent hard deletes.
7. **Verification Gate**: Always run `tsc --noEmit`, `eslint .`, `bun test`, and verify real Android APK compilation (`assembleRelease`) and physical-device launch before reporting completion.
