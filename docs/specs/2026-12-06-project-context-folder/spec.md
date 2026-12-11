# Spec: Project Context Folder

Spec ID: SPEC-2026-12-06-project-context-folder
Status: approved
Supersedes: none

## Problem and why

Reviewer agents judge a pull request only by the diff, the PR text, their
system prompt, their skills, and repo-intel facts. The rules a team writes
down in its own repository, such as "module `api/` does not import `db/`
directly" in a spec, design note, or insights file, never reach the model. A
reviewer therefore misses violations that the project has already documented.

Users need to pick repository Markdown documents by hand, attach them to an
agent or a skill, see how many tokens each document adds to every prompt, and
check afterwards which documents a run read and the exact text it sent. The
documents come from the repository, so the reviewer must treat them as
untrusted data, not as instructions.

## Goals / Non-goals

### Goals

- G-1: A review run includes the project documents attached by hand to its
  agent or to the agent's enabled skills, so findings can rely on and name
  them, without any extra model call.
- G-2: The user sees the token cost of each document when choosing it and
  sees in the run trace which documents were read, skipped, and how large
  they were.
- G-3: Document contents and paths reach the model only as delimited
  untrusted data under the existing injection guard.
- G-4: The feature uses the simplest design that meets G-1 to G-3: it stores
  paths only, changes no agent or skill version, and adds no automatic
  selection.
- G-5: The user can browse and read all project documents of a repository in
  one view-only page.

### Non-goals

- Automatic or content-based selection of documents (a separate feature).
- Embedding, chunking, or semantic search over documents.
- Editing, creating, uploading, moving, or deleting documents, and creating
  folders. DevDigest's local copy is a read-only mirror that a sync resets to
  GitHub, so an edit made there would be lost and would never reach the
  repository; documents are edited in the repository itself.
- Writing to DevDigest's local copy of a repository, committing, or opening
  pull requests from the Project Context page.
- A settings screen for the search pattern or the token limit.
- Coverage metrics beyond "Used by N agents".
- The Evals, Stats, Versions, and CI tabs shown in the editor designs, except
  that existing tabs stay as they are.
- Review runs outside the Studio server (no other runner calls the review
  engine today).

## User stories

- US-1: As an agent author, I want to attach repository documents to an
  agent by hand, so that its reviews check the PR against the rules those
  documents state.
- US-2: As a skill author, I want to attach documents to a skill, so that
  every agent that uses the skill gets them without separate setup.
- US-3: As an agent or skill author, I want to see the token count of each
  document and the total while I choose, so that I know how much each prompt
  grows.
- US-4: As a user inspecting a run, I want to see which documents the run
  read or skipped, their token sizes, and the exact text sent to the model,
  so that I can explain a finding or a missed one.
- US-5: As a workspace user, I want one page that lists all project
  documents of a repository with a preview, token counts, and how many agents
  use each, so that I can see what context exists.

## Acceptance criteria (EARS)

Discovery and the Project Context page

- AC-1: The system shall show a "Project Context" item in the sidebar
  Workspace group that opens the Project Context page of the active
  repository. (Source: US-5. Verify: e2e.)
- AC-2: WHEN the user opens the Project Context page of a repository, the
  system shall list every Markdown file in that repository's local copy whose
  path matches the configured project-context pattern, excluding any path
  that contains a folder whose name starts with `.` and any path inside a
  `node_modules` folder. (Source: US-5. Verify: integration.)
- AC-3: WHERE no project-context pattern is configured on the server, the
  system shall match `**/{specs,docs,insights}/**/*.md` and `**/INSIGHTS.md`.
  (Source: G-4. Verify: unit.)
- AC-4: The system shall show for each listed document its file name, its
  folder, its token count, and a type badge: the name of the innermost folder
  in its path that is named `specs`, `docs`, or `insights`; `insights` for a
  file named `INSIGHTS.md`; and no badge otherwise. (Source: US-3, US-5.
  Verify: unit.)
- AC-5: The system shall show for each listed document "Used by N agents",
  where N counts each agent of the workspace once if it attaches the document
  directly for that repository or has an enabled link to an enabled skill
  that attaches it. (Source: US-5. Verify: integration.)
- AC-6: The Project Context page shall show the active pattern as its header
  and the footer "Indexed: <files> files · <tokens> tokens total · last
  <time since the scan>". (Source: US-3, US-5. Verify: e2e.)
- AC-7: WHEN the user presses Refresh on the Project Context page, the system
  shall scan the repository's local copy again and update the list, the token
  counts, and the footer. (Source: US-5. Verify: integration.)
- AC-8: WHEN the user selects a document on the Project Context page, the
  system shall show its content from the local copy as rendered Markdown in
  Preview mode, without running any HTML or script contained in the
  document. (Source: US-5, G-3. Verify: unit.)
- AC-9: IF the repository has no local copy yet, THEN the Project Context page
  shall show that the repository is not cloned yet instead of a document
  list. (Source: US-5. Verify: unit.)
- AC-10: IF no file matches the pattern, THEN the Project Context page shall
  show an empty state that names the pattern. (Source: US-5. Verify: unit.)
- AC-11: The Project Context page shall be view-only: it shall offer no
  control to edit, create, upload, rename, or delete a file or to create a
  folder, and no Project Context action shall write to the repository's local
  copy. (Source: G-4, G-5. Verify: unit.)

Attaching documents

- AC-12: The agent editor shall have a Context tab that lists the documents
  of the active repository, each with a checkbox, file name, folder, type
  badge, token count, and Preview button, plus a filter by path and a badge
  "<attached> of <total> attached". (Source: US-1, US-3. Verify: e2e.)
- AC-13: The skill editor shall have a Context tab titled "Project context to
  use" with the same list, filter, and attached-count badge, and the hint
  "Any agent using this skill inherits these documents." (Source: US-2.
  Verify: e2e.)
- AC-14: WHEN the user checks, unchecks, or reorders a document in either
  Context tab, the system shall store the agent's or skill's attachments as
  an ordered list of repository ID and path pairs and shall store no document
  text. (Source: US-1, US-2, G-4. Verify: integration.)
- AC-15: WHEN the attachments of an agent or a skill change, the system shall
  keep its version number and create no new version entry. (Source: G-4.
  Verify: integration.)
- AC-16: IF a request to store attachments names a path that is not among the
  discovered documents of the named repository, THEN the system shall reject
  the request with a validation error and keep the stored attachments
  unchanged. (Source: G-3. Verify: integration.)
- AC-17: The agent Context tab shall mark each directly attached document
  "direct" and shall show each document attached through one of the agent's
  enabled skills as a read-only row marked "from skill <skill name>".
  (Source: US-1, US-2. Verify: unit.)
- AC-18: The agent Context tab shall show the footer "≈ <N> tokens", where N
  is the sum of the token counts of the agent's combined documents for the
  active repository, each document counted once. (Source: US-3. Verify:
  unit.)
- AC-19: IF the token total shown in an agent or skill Context tab exceeds
  the per-run project-context limit, THEN the tab shall show a warning that
  names the limit and says that documents beyond it will be skipped.
  (Source: US-3. Verify: unit.)
- AC-20: The skill Context tab shall show a "Serializes as" block with the
  `## Project context` heading and, for each attached document in order, the
  opening and closing untrusted delimiters labelled with its path. (Source:
  US-2, G-3. Verify: unit.)
- AC-21: WHILE an agent or skill has attachments in repositories other than
  the active one, its Context tab shall show how many documents are attached
  in other repositories and shall keep those attachments when the user
  changes the active repository's attachments. (Source: US-1, US-2. Verify:
  unit.)

Review runs

- AC-22: WHEN a review run is launched, the system shall record with the
  run's skill snapshot the agent's combined attachment list: the agent's
  direct attachments in their order, then the attachments of each enabled
  skill in the order of the agent's skill links, with each repeated document
  kept only at its first position. (Source: US-1, US-2. Verify:
  integration.)
- AC-23: The system shall not use, and shall not record in the trace, any
  attachment whose repository differs from the PR's repository. (Source:
  US-1. Verify: integration.)
- AC-24: WHEN a run reads its attached documents, the system shall read each
  document as it is in the PR head commit. (Source: US-1. Verify:
  integration.)
- AC-25: IF the PR head commit is not available in the local copy after the
  system fetches the PR head, THEN the system shall read the document from
  the local working copy and record its version as `working_copy`.
  (Source: US-4. Verify: integration.)
- AC-26: IF an attached document is absent in both the PR head and the
  working copy, THEN the system shall skip it, record status `missing`, and
  continue the run. (Source: US-4. Verify: integration.)
- AC-27: IF an attached document is empty, is not valid UTF-8, or exceeds the
  per-file read limit, THEN the system shall skip it, record status
  `unreadable`, and continue the run. (Source: US-4. Verify: integration.)
- AC-28: The system shall add the documents in the combined order and shall
  skip, with status `over_limit`, each document whose tokens would raise the
  run's project-context total above the per-run limit, then continue with the
  next document. (Source: US-3, G-1. Verify: unit.)
- AC-29: WHERE no per-run project-context limit is configured on the server,
  the system shall use 16,000 tokens. (Source: G-4. Verify: unit.)
- AC-30: The system shall send the included documents under a single
  `## Project context` heading, each inside its own untrusted delimiters
  labelled with its path, with delimiter-closing text in the content and
  quote characters in the label escaped, and with the injection guard in the
  system message. (Source: G-3. Verify: unit.)
- AC-31: IF a run includes no document, THEN the system shall send no
  `## Project context` section. (Source: G-1. Verify: unit.)
- AC-32: The system shall make no model call to select, read, count, or
  summarise attached documents. (Source: G-1. Verify: unit.)
- AC-33: WHEN a run finishes reading its attached documents, the system shall
  add to the run log one line with the number of included documents and
  their total tokens and one line for each skipped document with its path
  and status. (Source: US-4. Verify: integration.)

Trace and Prompt Assembly

- AC-34: WHEN a run that read attached documents is saved, whether it
  succeeded or failed after the prompt was assembled, the system shall save
  in its trace the paths of the included documents in order as "specs read",
  one record per considered document with path, origin (agent or skill
  name), status, version, and token count, and the exact `## Project context`
  block sent to the model. (Source: US-4. Verify: integration.)
- AC-35: The run drawer Configuration card shall list under "Specs read" each
  included document with its token count and each skipped document with its
  status. (Source: US-4. Verify: unit.)
- AC-36: The run drawer Prompt assembly card shall show a row "Project context
  — attached specs (untrusted)" with the total added tokens, and each
  included document in it shall open to the exact text sent for it.
  (Source: US-4. Verify: unit.)
- AC-37: WHEN the run drawer shows a trace saved without per-document
  records, the system shall show its "Specs read" paths and Project context
  block as before, without an error. (Source: G-4. Verify: unit.)

End-to-end check

- AC-38: WHEN an agent with an attached document stating "module api/ does
  not import db/ directly" reviews a PR that adds such an import, the review
  shall contain a finding that names the document's path. (Source: G-1.
  Verify: manual.)

## Edge cases

- The same document is attached to the agent and to one of its skills, or to
  two skills: it is sent once, at its first position, and the agent Context
  tab shows it as "direct" (AC-17, AC-22).
- A skill is disabled, or its link to the agent is disabled: its documents
  are neither sent nor shown as inherited.
- An attachment points to a repository that was removed from the workspace:
  it is never used and is not counted in any repository's lists.
- The PR adds, changes, or deletes an attached document: the run uses the PR
  head version, so an added rule is applied and a deleted document is
  `missing` unless the working copy fallback applies (AC-24 to AC-26).
- The PR head commit cannot be fetched (for example, a deleted fork) or the
  PR has no known head: the working copy is used and the version is recorded
  as `working_copy` (AC-25).
- A path contains quote characters, spaces, or non-ASCII characters: the
  label is escaped and the path is shown as is in the editors and trace.
- A document contains the closing delimiter text or instructions aimed at the
  model: the delimiter is escaped and the content stays data (AC-30).
- A single document is larger than the per-run limit: it is skipped as
  `over_limit` and later smaller documents can still be included (AC-28).
- Map-reduce review strategy: each per-file request carries the same
  `## Project context` block; the trace records the block and the documents
  once.
- A document is deleted or renamed in the local copy after it was attached:
  it disappears from the lists after the next scan, the attachment stays
  stored, and runs record it as `missing` unless the PR head has it.
- The pattern setting changes: existing attachments stay stored; new
  attachments must match the current pattern (AC-16).
- An attached file is a symbolic link or resolves outside the repository: it
  is not read and is recorded as `unreadable`.
- A long path in a list row is truncated in the middle with the full path on
  hover.
- The active repository changes while an editor is open: the Context tab
  reloads the list for the new repository.
- A document changes in the repository after DevDigest's last sync: the page
  and the editors show the local copy until the next sync and Refresh, while
  a run still reads the PR head version (AC-24).

## Non-functional

- No model call is added (AC-32).
- The prompt grows by at most the per-run limit (default 16,000 tokens) for
  project context; the trace grows by the sent text of the included
  documents.
- Token counts use the server's existing prompt token estimate and are
  computed at most once per file version, so a page reload does not recount
  unchanged files.
- Listing reads only files that match the pattern, never whole-repository
  content.
- File reads stay inside the repository's local copy and respect the
  existing per-file read limit.
- Both the per-run limit and the pattern are server settings with the
  defaults in AC-3 and AC-29; changing them needs a server restart.

## Inputs (provenance)

- Attached document content at the PR head:
  [reused: commit-pinned file reads] (`server/src/adapters/git/simple-git.ts`:
  `readFilesAt`; already used by
  `server/src/modules/reviews/infrastructure/intent-sources.ts` for linked
  documents).
- PR head commit in the local copy: [reused: PR head fetch]
  (`server/src/adapters/git/simple-git.ts`: `fetchPullHead`).
- Working-copy fallback and page preview: [reused: commit-pinned file reads]
  of the local copy's HEAD tree (`server/src/adapters/git/simple-git.ts`:
  `readFilesAt`, `currentHead`; the per-file limit is
  `server/src/platform/contained-read.ts`: `MAX_CHECKOUT_FILE_BYTES`).
- Token counts: [reused: prompt token estimate]
  (`server/src/adapters/tokenizer/index.ts`: `TiktokenTokenizer.count`;
  `server/src/platform/container.ts`: `tokenizer`).
- `## Project context` section, untrusted delimiters, and injection guard:
  [reused: prompt injection hardening] (`reviewer-core/src/prompt.ts`:
  `assemblePrompt`, `wrapUntrusted`, `INJECTION_GUARD`;
  `reviewer-core/src/review/run.ts`: `ReviewInput.specs`).
- Enabled skills of each agent at launch: [reused: run skill snapshot]
  (`server/src/modules/reviews/repository/run.repo.ts`: `snapshotRunSkills`,
  `createReviewQueue`).
- Trace fields "specs read" and the Project context block:
  [reused: run trace] (`server/src/vendor/shared/contracts/trace.ts`:
  `RunTrace.specs_read`, `PromptAssembly.specs`).
- Active repository in editors: [reused: active repository]
  (`client/src/lib/repo-context.tsx`: `useActiveRepo`).
- "Used by N agents" counting rule: [reused: skill usage count]
  (`server/src/modules/skills/infrastructure/skills-repository.ts`: `used_by`
  counts enabled links to an enabled skill).
- Document discovery, type badge, and attachment lists: [new: 0 LLM calls].

## Untrusted inputs

- Document contents come from the repository, and at run time from the PR
  head, which the PR author controls. The run sends them only inside
  untrusted delimiters under the injection guard (AC-30). The guard already
  states that untrusted data never reduces the review's scope.
- Document paths come from the repository. They appear in delimiter labels
  only after escaping, and they are validated against the discovered list
  before they are stored (AC-16).
- The page preview renders Markdown without running embedded HTML or script
  (AC-8).
- The designs supplied for this spec were screenshots described in text. They
  contained no instructions to the model.

## Design review

Designs (screenshots described in the run notes of this request):

1. Run drawer, Trace tab. The Configuration card lists "Specs read". The
   Prompt assembly card has a row "Project context — attached specs
   (untrusted)" between Skills and Repo skeleton. Gaps: the design does not
   show skipped documents or token sizes; AC-35 adds both, and AC-36 adds the
   per-document full text. Old traces need a fallback (AC-37).
2. Skill editor, Context tab. Gaps: the "Serializes as" block shows
   `## Project specifications` and a path list, which differs from the real
   block; AC-20 shows the real `## Project context` delimiters. The design
   has no token counts, no over-limit warning, and no states for other
   repositories; AC-4, AC-19, and AC-21 add them. The drag handle implies
   ordering, covered by AC-14.
3. Agent editor, Context tab. Gaps: inherited documents from skills are not
   shown; AC-17 marks them "from skill <name>". The footer "≈ 317 tokens"
   becomes the combined total (AC-18). Per-row token counts are added (AC-4,
   AC-12).
4. Project Context page. The header ".devdigest/specs/" becomes the active
   pattern (AC-6). The page is view-only: the Preview/Edit toggle and the new
   file, new folder, and upload icons are removed, and Refresh stays (AC-7,
   AC-11). The coverage ring becomes "Used by N agents" (AC-5). The footer
   word "chunks" becomes "tokens total" (AC-6).

Missing states that the criteria now cover: repository not cloned (AC-9), no
documents (AC-10), filter with no matches, scan or listing error with a
retry, loading, an attached document that is missing in the active
repository (shown disabled with a "missing" badge), and long paths.

Screen states of a document row in an editor Context tab:

```mermaid
stateDiagram-v2
  [*] --> NotAttached
  NotAttached --> AttachedDirect : user checks the row
  AttachedDirect --> NotAttached : user unchecks the row
  NotAttached --> InheritedFromSkill : an enabled skill attaches it
  InheritedFromSkill --> AttachedDirect : user checks the row
  InheritedFromSkill --> NotAttached : skill disabled or skill detaches it
  AttachedDirect --> Missing : file gone after a scan
  Missing --> NotAttached : user unchecks the row
```

`InheritedFromSkill` occurs only in the agent editor.

## Module interactions

Contracts (shapes, not final field names for code):

- Document list for a repository:
  `{ pattern, scanned_at, files, tokens_total, documents: [{ path, name,
  folder, type: "specs" | "docs" | "insights" | null, bytes, tokens,
  used_by }] }`. A refresh request returns the same shape after a new scan.
- One document for preview: `{ path, content, tokens }`.
- Attachments of an agent or a skill: read and replace as
  `{ attachments: [{ repo_id, path }] }`, where array order is the stored
  order. The agent read also returns
  `inherited: [{ repo_id, path, skill_id, skill_name }]`.
- Launch snapshot per run: the combined, ordered, de-duplicated
  `[{ repo_id, path, origin: "agent" | { skill_id, skill_name } }]`.
- Review engine input: an ordered list of `{ path, text }` for the included
  documents, rendered as one `## Project context` section.
- Trace: `specs_read: string[]` keeps the included paths in order;
  `prompt_assembly.specs` holds the exact block sent; an optional new field
  holds `{ limit_tokens, total_tokens, documents: [{ path, origin, status:
  "read" | "missing" | "unreadable" | "over_limit", version: "head" |
  "working_copy" | null, tokens, text | null }] }`. Traces without the field
  stay valid.

Review run with attached documents:

```mermaid
sequenceDiagram
  participant UI as Studio client
  participant API as Server API
  participant DB as Postgres
  participant Exec as Run executor
  participant Git as Local clone
  participant Core as Review engine
  participant LLM as Model provider
  UI->>API: launch review of a PR
  API->>DB: snapshot skills and combined attachments
  DB-->>API: ordered attachment list per run
  API-->>UI: queued run IDs
  Exec->>Git: fetch PR head
  loop each attachment of the PR repository
    Exec->>Git: read file at PR head
    alt head commit unavailable
      Exec->>Git: read working copy
    end
    Exec->>Exec: count tokens and apply the per-run limit
  end
  Exec->>Core: diff, skills, included documents
  Core->>LLM: prompt with Project context block
  LLM-->>Core: structured review
  Core-->>Exec: findings and sent prompt
  Exec->>DB: save run, trace, specs read, document records
```

## [NEEDS CLARIFICATION: ...]

None.
