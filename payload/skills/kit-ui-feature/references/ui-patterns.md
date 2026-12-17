# UI Pattern Contracts

These contracts are framework-neutral. Implement them with the project's existing primitives before adding a component library.

## Semantic theme variables

Define tokens by purpose rather than literal appearance: surface, elevated surface, text, muted text, border, focus, accent, success, warning, and danger. Provide state variants with sufficient contrast, and keep spacing, type, radius, shadow, and motion scales centralized. Components should consume semantic variables instead of one-off colors.

## Forms

Every control needs a stable unique ID and a visible associated label. Connect descriptions and errors with stable `aria-describedby` IDs. Show required status in text, use the native required semantics when applicable, and set `aria-invalid` only for a currently invalid value. Preserve entered values after recoverable failures. Supply accurate `autocomplete` and `inputMode` values rather than disabling autocomplete broadly.

Place field errors beside fields, form errors beside the form with a recovery action, and page failures in the page. Prevent duplicate submissions while keeping pending status understandable.

## Link versus button

Use a link for navigation and a button for an action. Style does not determine semantics. Never nest interactive controls, and do not simulate either control with a generic element when a native element works. Keep focus visible and touch targets comfortably operable.

## Cached shells and skeletons

Render a stable shell early. Reuse cached content only when its user, tenant, locale, and authorization scope still match. Distinguish stale-but-usable content from a first-load placeholder when freshness matters, and clear identity-scoped shells before an account or tenant switch.

Mark an updating region `aria-busy`. Skeleton geometry is decorative: hide it from assistive technology, remove it under reduced motion when it animates, and never create fake focusable controls. Reserve final dimensions to limit layout shift.

## Feedback hierarchy

Use persistent inline status for work users must track, such as saving, offline state, or conflicts. Use field/form/page errors at the scope where recovery happens. Use toasts only for brief outcomes that require no decision or detailed action. Do not announce the same event through several competing live regions.

Never use a loading cursor. Keep the normal cursor and show pending state in the affected control or region.

## Dialogs and drawers

Render modal surfaces in a portal or platform top layer. Give them an accessible name and optional description. On open, focus the least destructive useful control or first invalid field; contain focus; on close, restore it to the opener or a logical surviving control.

Support Escape and a visible close or cancel action unless dismissal would corrupt a pending operation. Lock background scroll without layout jumps and make the background inert. Decide explicitly whether pending work prevents dismissal or safely continues after dismissal. Backdrop click must never silently discard data. Destructive actions require a custom modal naming the target and consequence—never a browser-native confirmation dialog.

## Navigation and overflow

Use named navigation landmarks when multiple navigation regions exist. Mark the current destination with `aria-current`. Disclosure, menu, and drawer triggers expose expanded state and the controlled element. Closed content must not retain hidden tab stops. Do not hide scrollbars on scrollable regions.

## Reduced motion

Motion must be decorative or supplementary, not the only indicator of state. Honor reduced-motion preferences by removing shimmer, parallax, large transitions, and non-essential animation while preserving immediate state changes.

## Locale consistency

Drive document language, routes, formatting, validation, visible copy, and accessible labels from one active locale. Translate generic component labels as well as page content; a localized interface must not expose fallback labels from another language such as “Close” or “Loading.” Preserve real locale characters and UTF-8. Invalidate locale-scoped cached UI when the locale changes.
