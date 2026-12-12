# DevDigest

DevDigest is a local-first pull request review tool. It helps a reviewer understand what a pull request changes and what else that change can affect.

## Language

### Blast radius

**Blast radius**:
The map of what else in the repository a pull request can affect. It lists the pull request's changed symbols, their callers, and the affected endpoints and crons. It is read from the repository index, never recomputed for one request.
_Avoid_: Impact map, impact analysis, dependency graph

**Changed symbol**:
A function, class, or other named declaration that is declared in a file the pull request changes.
_Avoid_: Changed function, touched symbol

**Caller**:
A place in another file that imports or calls a changed symbol, identified by file, line, and enclosing symbol. A file the pull request also changes can still hold a caller. The file that declares the symbol never does.
_Avoid_: Consumer, dependent, usage, reference

**Affected endpoint**:
An HTTP route, written as `METHOD /path`, that is declared in a file holding a caller of a changed symbol.
_Avoid_: Impacted route, touched API

**Affected cron**:
A scheduled job declared in a file holding a caller of a changed symbol.
_Avoid_: Affected job, cron/job

**Degraded blast radius**:
A blast radius that is known to be incomplete, together with the reason: the feature is turned off, the repository index failed, is partial, or is missing, or the repository is too large to index.
_Avoid_: Partial result, empty map

### Repository index

**Repository index**:
The symbols, references, file ranks, and file facts that DevDigest builds for a repository when it clones it, recorded at one commit, the indexed commit.
_Avoid_: Repo map, code index (when you mean the stored data)

**Indexed commit**:
The commit at which the repository index was last built. Line numbers in a blast radius refer to this commit.
_Avoid_: Last sync, base commit

### Onboarding tour

**Onboarding tour**:
The five-part tour of one repository: Architecture overview, Critical paths, How to run locally, Guided reading path, and First tasks. The system picks its files, order, and tasks from the repository index at the indexed commit; one model call writes only the prose, the diagram, the one-line reasons, and run-command proposals. One tour is stored per repository and replaced on each generation.
_Avoid_: Onboarding guide, onboarding doc, onboarding page (the add-repository page at `/onboarding` is a different screen)

**Critical path**:
A top-ranked eligible file of the repository, listed with the number of files that import it. Eligible means not a test, configuration, declaration, migration, or fixture file, and not named `styles.*` or `constants.*`. The tour lists the top 5.
_Avoid_: Dependency chain, call chain (`getCriticalPaths` in repo-intel returns chains and is a different thing)

**Reading path**:
The ordered list of up to 8 files, starting at the primary entry point and following the import graph breadth-first, that a newcomer reads in the order a request flows through the code.
_Avoid_: Reading list, learning path

**First task**:
A `TODO` or `FIXME` line in an indexed non-test source file, with its path, line, marker, and text. The tour lists at most 10, found without a model call.
_Avoid_: Starter issue, good first issue

### PR Brief

**PR Brief**:
The stored, model-written summary, Risk areas, and Review focus of one pull request at one head commit. The system builds it from precomputed facts (stored Intent, blast radius, latest review, changed files) and one model call. One brief is stored per pull request and replaced on each generation; it is reported out of date when the head commit moves on.
_Avoid_: Risk brief (that is the name of its model feature in Settings), PR summary, digest

**Review focus**:
The ordered `file:line — reason` places in changed files of the pull request that a reviewer should read first. Selecting one opens the Files changed tab at that file and line.
_Avoid_: Hotspots, reading list (the Onboarding tour's Reading path is a different thing)

**Risk area**:
One concrete risk of a pull request, with a title, severity, explanation, and files from the pull request or its blast radius. Shown in the Intent card.
_Avoid_: Risk chip (the Intent's own short risk labels), finding (a reviewer agent's result)
