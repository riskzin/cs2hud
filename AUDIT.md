# ChudHUD code audit — findings and resolution status

Audit date: 2027-01-01  
Baseline: public source at `890a67c`, plus the cleanup changes on the current
branch.

This document records the findings found during the public-repository audit.
It contains no operator data, local paths, credentials, or reproduced
internal-only content.

## Resolution status

Findings 1–15 are fixed on the current branch with regression coverage:
section-aware GSI merging, non-fatal persistence retries, guarded directory
cleanup, honest round-history display, atomic automation config writes, fresh
OBS scene-item IDs/events, Electron rejection handling, strict state schema,
atomic GSI installs with unique backups, bounded team identity and live reset,
resource caps, overtime fallback ambiguity, packaged notices, hardened CI, and
the public-export guard.

Finding 16 (historical deleted content still reachable in Git history) requires
a coordinated history rewrite/force-push and is **not** performed here.

The findings below are retained as the audit record; tests at the end of this
file verify the current fixes.

## Medium severity

### 1. Partial GSI packets can erase or miss live state

**Evidence**

- `apps/server/src/normalize.ts:595-609` returns the previous snapshot whenever
  player data is absent, even if supplied map, score, phase, round, or bomb
  fields changed.
- `apps/server/src/normalize.ts:341-343` defaults missing map scores to zero.
- `apps/server/src/normalize.ts:735-810` rebuilds absent phase and bomb sections
  as `unknown`.

**Impact**

A schema-valid player-only packet can change a live, planted `3–2` snapshot to
`0–0` with unknown phase and bomb state. A map-only round-end packet can leave
the old score, live phase, and planted bomb unchanged, suppressing round
history, ADR, and automatic scene transitions.

Whether current CS2 emits every packet variant needs live confirmation, but the
failure is reproducible for inputs accepted by the public schema.

**Recommendation**

Merge by supplied section, retain only genuinely absent fields, and ignore only
content-free heartbeats. Add map-only round-end/map-change and player-only
continuity tests covering scores, phase, bomb, ADR, and round history.

### 2. Persistence write failures can terminate the server

**Evidence**

- `apps/server/src/store.ts:278-287` calls the synchronous repository save
  without error handling.
- `apps/server/src/store.ts:316-322` invokes that save from a timer outside
  Express.
- `apps/server/src/persistence.ts:94-99` performs directory, write, and rename
  operations that can throw.

**Impact**

A full disk, permission change, locked temporary file, or failed rename can
raise an uncaught exception and terminate the HUD/OBS control process during a
broadcast.

**Recommendation**

Catch repository errors, log a rate-limited warning, retain in-memory state,
and retry with backoff. Handle shutdown flush errors separately. Add a throwing
repository test and verify that later packets and requests continue.

### 3. CLI cleanup can recursively delete unrelated directories

**Evidence**

- `packaging/build-resources.mjs:62-72,104` recursively removes the `--out`
  directory after only a small negative marker check.
- `tests/visual/run.mjs:81-86,254-259` recursively removes the user-selected
  `--data-dir` without an ownership check.

**Impact**

Pointing either option at an ordinary directory can erase unrelated files. A
disposable probe confirmed that the packaging command deleted a pre-existing
file from such a directory.

**Recommendation**

Require a dedicated ownership marker before recursive cleanup, reject
filesystem/repository roots and other dangerous paths, and clean a known child
directory where possible. Add regression tests using disposable directories.

### 4. Round history can display false winners and outcomes

**Evidence**

- `apps/overlay/src/components/RoundHistory.tsx:39-55` resolves sticky winner
  IDs through the current left/right positions. With `match.leftTeamId = 'b'`,
  the winner receives the wrong team name and colour; an unknown winner is also
  treated as the right team.
- `apps/overlay/src/components/RoundHistory.tsx:6-11` renders every unrecognized
  method, including explicit `unknown`, as an elimination.
- `tests/visual/lib/scenarios.mjs:976` currently codifies the unknown-as-
  elimination behavior.

**Impact**

The broadcast can attribute a round to the wrong team or claim an elimination
when the actual ending condition is unknown.

**Recommendation**

Resolve known winners through `state.teams[result.winner]`, use neutral
presentation for unknown winners, and render unknown methods honestly. Add
swapped-orientation and unknown-outcome tests.

### 5. Automation configuration has unsafe failure semantics

**Evidence**

- `apps/server/src/index.ts:764-787` applies auto-observer settings before
  attempting the disk write, then returns HTTP 500 with the new settings still
  active if that write fails.
- `apps/server/src/index.ts:997-1005` clears auto-scene in memory, suppresses
  file-write errors, and returns success.

**Impact**

Automatic observer commands can remain enabled after the operator receives an
error. Auto-scene can report that it was disabled while the old enabled file
remains on disk and is restored after restart.

**Recommendation**

Persist configuration atomically before applying it, or restore the previous
live configuration on failure. Never suppress configuration-write errors.

### 6. OBS scene-item mutations can use stale numeric IDs

**Evidence**

- `apps/server/src/obs.ts:274-294` reuses cached scene items when the source
  name still exists, including its numeric `sceneItemId`.
- `apps/server/src/obs.ts:540-567` does not invalidate caches for scene-item
  creation/removal or scene-list changes.

**Impact**

Removing and recreating a source with the same name can make the next visibility
command use an obsolete ID and fail or affect an unintended item. New or
renamed scenes can remain absent until reconnect.

**Recommendation**

Refresh immediately before mutations or invalidate on all relevant OBS events,
then retry once after an invalid-ID response. Add a remove-and-recreate-same-
name test.

## Low severity

### 7. Electron async calls can produce unhandled rejections

`apps/layer/src/main.ts:105-110,138-154` discards `shell.openExternal()` and
`loadURL()` promises without rejection handlers. Offline startup or an OS
open-link failure can therefore become an unhandled rejection despite the
event-based retry logic.

Attach explicit rejection handlers and add an offline-startup smoke test.

### 8. Persisted-state validation still allows boot-time crashes

`apps/server/src/persistence.ts:28-42` checks only a shallow snapshot shape.
`apps/server/src/store.ts:294-313` restores without an exception boundary, and
win-probability computation expects nested bomb data.

A valid JSON file with the checked top-level fields but missing nested data can
pass validation and prevent startup. Validate the complete versioned snapshot
and fall back safely after restore failures.

### 9. Server-side GSI installation is non-atomic

`apps/server/src/gsi-install.ts:327-343` writes directly over the target and
reuses one fixed `.bak` path. A crash can leave a truncated config, and a second
change overwrites the older rollback copy.

Use a unique temporary file plus rename, non-colliding backups, and per-target
results for multi-install operations.

### 10. Sticky team assignment has no match lifecycle

`apps/server/src/normalize.ts:619-636` retains assignments indefinitely, while
`apps/server/src/persistence.ts:65-70` silently applies a 64-entry bound only
during restore.

A later unrelated match can inherit stale identity, and enough unique players
can make runtime and restart behavior disagree. Add an explicit new-match/reset
operation and a consistent documented bound or eviction policy.

### 11. Remaining resource limits are incomplete

- `apps/server/src/telnet.ts:84-89` appends unlimited netcon output.
- `apps/server/src/obs.ts:350` constructs the OBS socket without a frame limit
  or handshake timeout.
- `packages/shared/src/index.ts:266-293` caps players but not weapons or world
  grenades; normalization also processes unbounded flame collections.

Cap these inputs and outputs, terminate over-limit connections, and reject
oversized nested structures rather than partially processing them.

### 12. Overtime fallback can reuse a regulation outcome

`apps/server/src/rounds.ts:50-57` tries an overtime-relative `round_wins` key
whenever the direct global key is missing. If regulation history is retained,
round 25 can incorrectly reuse round 1's method.

Track whether `round_wins` actually reset at overtime, or use a bomb-state/
unknown fallback when the layout is ambiguous. Add global-keyed overtime tests
with the direct key missing.

## Release and maintenance findings

### 13. Packaged output omits license notices

`packaging/build-resources.mjs:124-144` stages runtime files without copying
`LICENSE`, `THIRD_PARTY_NOTICES.md`, or bundled dependency license texts. A
packaging probe confirmed that no notice files were present.

Copy the project and third-party notices into every packaged build and generate
an accurate bundled-dependency notice inventory.

### 14. CI needs supply-chain hardening

`.github/workflows/ci.yml` lacks explicit `permissions`, a job timeout,
dependency auditing, SHA-pinned actions, and a guaranteed npm version that
enforces the repository's install-script policy.

Use read-only token permissions, a timeout, a supported Node/npm combination,
immutable action pins, and routine dependency review/audit automation.

### 15. Branch synchronization can overwrite release fixes

The release and working branches have diverged materially, including
release-only hardening work. Do not push a working branch directly to the
public remote: that can expose excluded files and overwrite release fixes.

Use a controlled public-safe export or public worktree, with automated checks
for forbidden files and unexpected code drift.

### 16. Deleted content remains in Git history

Removing a file from the current tree does not remove it from reachable Git
history. If excluded content must not be public, review and remediate history
through a coordinated process rather than relying on a current-file deletion.

## Verification performed

Against the audited public source and the current fix branch:

- Baseline audit: 324/324 unit tests, 958/958 visual checks, 12/12 baselines.
- Current fix branch: 349/349 unit tests, typechecking, production build, and
  969/969 visual checks with 12/12 baselines pass.
- WebSocket dependency is locked to `ws@8.23.4`; full and production-only
  dependency audits report zero vulnerabilities.
- Public-export guard passes; packaged-resource verification includes project
  notices and the npm license inventory.
- No live CS2, OBS, or interactive Electron session was used.

Filename and high-confidence secret scans found no obvious committed operator
state, local media manifest, generated server bundle, private key, or common
credential format. These scans reduce risk but are not a proof that no secret
has ever been committed.

## Positive controls worth retaining

- HTTP and WebSocket Host/Origin checks and non-loopback write-token support.
- Protected GSI configuration token generation/readback.
- WebSocket frame/client/heartbeat/backpressure controls.
- Strict match-override and asset URL/traversal validation.
- Narrow, sanitized observer command allowlist.
- Sandboxed and isolated Electron renderers with restricted navigation and
  denied permissions/popups.
