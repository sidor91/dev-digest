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
