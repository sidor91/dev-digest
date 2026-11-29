---
name: frontend-ui-architecture
description: Design or review React UI architecture in DevDigest's Next.js App Router. Use when deciding where frontend code belongs, how to split components, who owns state and business rules, or which modules may depend on each other.
metadata:
  version: "1.0.0"
---

# Frontend UI Architecture

## Start with ownership

1. Read [client/AGENTS.md](../../../client/AGENTS.md) and trace one affected route through its components, data hooks, and API calls. Locate the existing owner of each behavior before introducing a module.
2. For each component, state value, or function being moved or added, identify who uses it, what changes it, and which runtime it needs. Put it with the narrowest owner that can serve its callers.
3. Trace what the feature imports and what imports it. A route can consume shared UI, feature modules, and data hooks. Give shared modules explicit inputs so they can work independently of a route's private code. Expose the smallest interface callers need and keep implementation details with the owner.

## Place code by responsibility

| Code | Default placement in DevDigest |
| --- | --- |
| Route entry and composition | Keep `page.tsx` thin. Let it adapt route inputs and compose the screen. Put route-owned UI, interaction logic, and its tests in the route's `_components/`. |
| Private child component | Keep a small child in the same module when it has the same owner. Declare it at module scope to preserve component identity. Extract a sibling component when it owns a distinct part of the UI, a coherent interaction, or an interface that helps readers understand the parent. Use responsibility and coupling to decide when to split. |
| UI shared across routes | Use the nearest common feature scope for feature-specific behavior, `src/components/` for studio-wide UI, and existing `@devdigest/ui` primitives for feature-neutral controls. Share when callers need the same contract and should see the same future changes. Let visually similar components evolve independently when their behavior differs. |
| Constants and types | Keep a single-owner value or type beside its user. Move related definitions to a sibling module when multiple files in that feature use them or a separate name clarifies their role. Put query keys with their query definitions, UI copy in the existing message catalogs, and API types with their contracts. |
| Pure helpers and formatters | Keep a simple calculation where it is read. Extract a descriptively named function when it makes the caller clearer, represents a policy worth testing, or has real reuse. Keep feature-specific parsing, mapping, formatting, and validation in the feature. Use `src/lib/` for broadly useful utilities that can run without depending on a specific route or component. |
| Hooks and effects | Keep React-specific behavior with its UI owner. Extract a custom hook when it names a cohesive interaction or synchronization concern and gives callers a clearer interface. Use an ordinary function for calculations independent of React. Keep user-triggered work in the event handler and use Effects to synchronize with external systems. Give global shortcuts and subscriptions a deliberate owner and check their behavior with multiple mounted instances. |

## Own state and business rules at the right boundary

- Keep transient UI state with the smallest component that uses it. Lift state to the nearest common owner when components must coordinate. Derive values from their canonical inputs. Store a view choice in the URL when it should survive reloads, support back and forward navigation, or be shareable. Preserve unrelated search parameters and choose whether the change creates a history entry. A custom hook can reuse behavior. Shared state still needs an owner.
- Use the existing TanStack Query hooks in `src/lib/hooks/` for API-backed data. Keep query identity, mutations, and their cache updates together in the data layer. Use `src/lib/api.ts` for HTTP transport. Query results are the UI's source for persisted data. Give an editable draft its own lifecycle when users need to stage changes.
- Distinguish display policy, interaction orchestration, and authoritative rules by who must enforce them. Put frontend display policy in named feature functions where it merits extraction. Let components or hooks coordinate user actions and API results. Keep rules that must hold across callers, such as permitted review state transitions or persistent invariants, in the owning backend or review engine. Present validation feedback in the UI when it helps the user and use the API result as authoritative.
- Where permissions affect an action, use server-provided capabilities to guide the UI and enforce permissions at the mutation boundary. Route equivalent triggers, such as buttons and shortcuts, through the same guarded operation.

## Check the App Router boundary

- Pages and layouts are Server Components by default. Place `'use client'` at the module entry point that needs state, event handlers, Effects, or browser APIs. Check transitive runtime imports. A client entry point also makes its imported implementation part of the client graph. Keep server-only modules out of that graph and use `server-only` when adding a module that must stay on the server.
- Pass props supported by React's serialization rules across the server-to-client boundary. Compose server-rendered content in a Server Component and pass it as `children` or another slot to a Client Component when the client wrapper only owns interactivity. Keep browser-independent helpers free of runtime-specific imports when both sides use them.
- `_components/` opts its subtree out of routing. Use import direction and deliberate exports to protect its implementation details. When making a route thinner, preserve its existing data flow and the server/client boundary unless the task calls for changing them.

## Check the design against the change

Trace a real interaction from the route to the state owner or API and back to rendering. Confirm that each extraction makes a responsibility clearer and that each shared import preserves the owner's contract. In a review, explain the concrete consequence of a misplaced dependency, duplicated rule, or ambiguous owner.

Read the [research and source notes](README.md) when evaluating a disputed placement decision or explaining the evidence for a recommendation.
