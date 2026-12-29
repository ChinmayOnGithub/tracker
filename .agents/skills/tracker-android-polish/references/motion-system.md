# Shared Motion System

## Motion Tokens
- `fast`: `120ms` (small state changes: chips, checkboxes, badge fades)
- `standard`: `200ms` (most UI transitions, tab indicators, button press release)
- `emphasized`: `280ms` (bottom sheets, dialogs, top date bar slide)
- `slow`: `350ms` (large layout transitions)
- `pressInScale`: `0.96`
- `pressOutScale`: `1.0`

## Reduced Motion Policy
When `reduceMotion` resolves to `true` (user setting `'on'`, or `'system'` when OS Reduce Motion is enabled):
- Scale animations collapse to `1.0`.
- Large slide translations collapse to short `80ms–120ms` opacity fades.
- Loading and functional state feedback remain clear and intact.
