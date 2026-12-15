# Transom

## Frontend typography

- Font sizes come only from the type scale in `web/src/styles.css`: `text-label` (11px), `text-small` (12px), `text-body` (13px), `text-title` (15px) and `text-heading` (18px) in markup, `var(--text-label)` and so on in CSS. Tailwind's default sizes (`text-xs`, `text-sm`, …) are switched off, and arbitrary sizes such as `text-[12.5px]` or inline `fontSize` should not be used.
- Monospace (JetBrains Mono) text sits one step below the Inter text beside it, because it looks larger at the same size.
- The sign-in page is plain HTML in `internal/server/auth.go`; keep its sizes in line with the same scale.
