# Spec: <Feature name>

Spec ID: SPEC-<YYYY-MM-DD>-<feature-slug>
Status: draft
Supersedes: none

## Problem and why
## Goals / Non-goals
### Goals
- G-1: <goal>
### Non-goals
## User stories
- US-1: As a <role>, I want <capability>, so that <benefit>.
## Acceptance criteria (EARS)
- AC-1: WHEN <trigger>, the system shall <response>. (Source: US-1. Verify: unit | integration | e2e | manual.)
## Edge cases
## Non-functional
## Inputs (provenance)
- <input>: [deterministic: repo-intel] (<file>:<symbol>)
## Untrusted inputs
## Design review
## Module interactions
## Parallel work
## [NEEDS CLARIFICATION: ...]

<!--
Copy this file to <package>/specs/<YYYY-MM-DD>-<feature-slug>/spec.md when the feature changes one
package (client, server, reviewer-core, mcp), or to docs/specs/<YYYY-MM-DD>-<feature-slug>/spec.md
when it spans several packages or none. Follow docs/specs/README.md.
Allowed statuses: draft | approved | implemented.
  draft: written by spec-creator. approved: set by spec-creator after the user approves.
  implemented: set by doc-writer after verified implementation.
The Supersedes line holds none or a link such as [SPEC-<id>](<relative path>/spec.md). A superseded spec gets a
"Superseded by:" line below its Supersedes line.
Acceptance criteria use one EARS pattern each: The system shall ... | WHEN ... | WHILE ... |
IF ..., THEN ... | WHERE ... . Every criterion has an observable result.
Each criterion names its source goal or user story and a verification hint.
Specs state behavior and contracts between modules; file-level design belongs in the Development Plan.
Provenance tags, each with the file and symbol that provide the input:
  [reused: SPEC-<id>] | [reused: <capability name>] | [deterministic: repo-intel] | [new: <n> LLM call(s)]
Open questions: - [NEEDS CLARIFICATION: <question>; options: <option>, <option>]
Proposals: - [NEEDS CLARIFICATION: Proposal: <idea>]
Diagrams are optional Mermaid blocks, for example a sequenceDiagram under Module interactions or a
stateDiagram-v2 under Design review. See .claude/skills/mermaid-diagram/SKILL.md.
Parallel work holds None. unless the feature is built at the same time as another branch; then it lists
owned paths, shared files and who may change them, merge order, reserved migration and ADR numbers, and
verification commands. See docs/specs/README.md#parallel-work.
Mark a non-blocking question where it applies as [NEEDS CLARIFICATION: <question>] and list it under the
closing heading. Write "None." under any heading with nothing to say.
-->
