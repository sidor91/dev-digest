# Client

Next.js 15 App Router studio with React 19 and TanStack Query.

## Checks

- Build with `pnpm build`.
- Verify UI changes with `pnpm test`, `pnpm typecheck`, `pnpm format:check`, and `pnpm lint`.
- Run `pnpm format` before finishing. Fix a new lint error by restructuring the code as described in [Code structure](#code-structure), not with `eslint-disable` or a new suppression. See [Code style](README.md#code-style).

## Read when

- Before changing a page, navigation, or an API hook, read the [UI route map](README.md#ui-route-map).
- When deciding between component and browser coverage, read the [client testing notes](README.md#testing) and the [suite map](../TESTING.md#suite-map).
- Before changing an internal mechanism, look for its description in [docs/](docs/).
- Before changing behavior, look for its specification in [specs/](specs/README.md), or in [docs/specs/](../docs/specs/README.md) when it spans several packages.
- When diagnosing a regression or revisiting an area, read [INSIGHTS.md](INSIGHTS.md).

## Local conventions

- Keep route pages thin and colocate feature logic and interaction tests in the route's `_components/` directory.
- Use the TanStack Query hooks in `src/lib/hooks/` for API-backed data.

## Code structure

Write code a reader new to the file follows in one pass. `pnpm lint` checks
the measurable part; these rules cover the rest. Decide where code lives with
the [frontend UI architecture skill](../.claude/skills/frontend-ui-architecture/SKILL.md).

- Give a component one job. When it loads data, applies a rule, and renders,
  keep loading in the `src/lib/hooks/` hooks, move the rule into a named pure
  function in the feature's `helpers.ts` with its own unit test, and move a
  self-contained block of markup into a child component.
- A rule worth testing is any condition that decides what the user sees, such
  as validating a server response, grouping items, or choosing a layout. Test
  it through its function, so a component test only checks the wiring.
- Name a condition once. When the same check guards two places, store it in a
  well-named variable and reuse it.
- Decide what to render before the JSX: compute it in a variable or return
  early, and keep the markup a flat list of elements.
- Write an event handler with more than one step, such as a `try`/`catch`
  around a mutation, as a named function above the JSX.
- Improve the code you touch to these rules when its neighbours are denser.
  The Smart Diff group header in
  `src/app/repos/[repoId]/pulls/[number]/_components/DiffTab/DiffTab.tsx`
  shows the target shape.
