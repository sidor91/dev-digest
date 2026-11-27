# Client insights

Record verified lessons from client work. Describe the symptom, cause, and reusable takeaway, with a link to supporting evidence.

## What Works

## What Doesn't Work

- 2026-11-26 — Review run accordions manage expansion independently, and each open accordion mounts a `FindingsPanel` that listens for `keydown` on `window`. With multiple panels open, one `a` or `d` keypress can dispatch an action for each panel that has a focused finding. Scope finding shortcuts to the active panel when changing this interaction. Evidence: `client/src/app/repos/[repoId]/pulls/[number]/_components/ReviewRunAccordion/ReviewRunAccordion.tsx` (`ReviewRunAccordion`) and `client/src/app/repos/[repoId]/pulls/[number]/_components/FindingsPanel/FindingsPanel.tsx` (`FindingsPanel`).

- 2026-11-27 — On a direct PR URL, resolving the PR number through `usePulls` also enables list polling and focus refetch on the detail screen. That list read may sync GitHub. Give the detail route its own query identity and retry the failed read. Evidence in `client/src/app/repos/[repoId]/pulls/[number]/page.tsx` (`PRDetailPage`), `client/src/lib/hooks/core.ts` (`usePulls`), and `server/src/modules/pulls/routes.ts` (PR list handler).

## Codebase Patterns

## Tool & Library Notes

## Recurring Errors & Fixes

## Session Notes

## Open Questions
