# Changelog

All notable changes to Parallel Codex are documented here.

## [0.5.1] - 2026-07-30

### Added

- The Architecture candidate panel now shows its matching Run or submission
  round, the current recovery reason, the next orphan check, and an explicit
  retry action in both Chinese and English.
- Recovery coverage now includes real `ArchitectureService` restart,
  concurrent probes, active unrelated work, orphan grace, and corrupt
  candidate state.

### Changed

- Architecture candidate recovery is owned by one serialized controller.
  `ArchitectureView` observes and refreshes recovery state but can no longer
  finalize a candidate itself.
- Recovery failures are surfaced in the global error flow and candidate panel
  instead of being silently ignored.

### Validation

- 1,620 deterministic tests pass and 2 opt-in tests remain skipped.
- CLI and Desktop type checks and production builds pass.
- An isolated Desktop run verified the bilingual recovery reason, persisted
  round identifier, scheduled check, retry action, and narrow-window layout.

## [0.5.0] - 2026-07-30

### Added

- Every project-architecture candidate now persists a dedicated Supervisor
  round identifier before its Agent request is submitted.
- Architecture-generation requests use a candidate-scoped idempotency key, so
  retries reconnect to the same durable Run instead of creating duplicate work.
- A bounded recovery timer safely resolves orphaned candidate transactions
  whose submission never produced a Supervisor Run.

### Changed

- Desktop restart recovery now matches a generating candidate to its exact
  terminal Run and stages the proposal globally, without requiring the
  Architecture view to be opened.
- Unrelated completed Runs no longer finalize a fresh architecture candidate.
  Legacy candidates without a persisted round remain recoverable.
- Candidate provenance is taken from the matched Run. Accepted `.c4` sources
  are restored before review and still change only after explicit confirmation.

### Validation

- 1,611 deterministic tests pass and 2 opt-in real multi-workspace tests remain
  skipped.
- CLI and Desktop type checks, production builds, Desktop packaging, and a
  clean tarball installation pass.
- An isolated packaged Desktop restart verified automatic candidate staging,
  exact Run attribution, accepted-source restoration, the global review badge,
  and the complete bilingual candidate review surface.

## [0.4.9] - 2026-07-29

### Added

- Project architecture attention is now refreshed globally when a Worker run
  completes, even when the Architecture view is not open.
- The Architecture tab shows a bounded review count for project drift and
  pending architecture candidates, with Chinese and English labels.
- Architecture review state is synchronized back to the workbench after a
  candidate is applied, discarded, or rolled back.

### Changed

- A generating architecture candidate is finalized only after a new terminal
  run is observed and no run remains active. The accepted architecture still
  changes only after explicit user confirmation.
- GitHub Releases upload only the supported Desktop distribution formats:
  DMG, ZIP, AppImage, tar.gz, and their blockmaps. Electron Builder diagnostic
  metadata is no longer uploaded as a release asset.

### Validation

- 1,607 deterministic tests pass and 2 opt-in tests remain skipped.
- CLI and Desktop type checks pass.
- CLI and production Desktop builds pass.
- An isolated Desktop workspace was used to verify the bilingual Architecture
  review badge and drift entry end to end.

[0.5.1]: https://github.com/allendred/parallel-codex-tui/releases/tag/v0.5.1
[0.5.0]: https://github.com/allendred/parallel-codex-tui/releases/tag/v0.5.0
[0.4.9]: https://github.com/allendred/parallel-codex-tui/releases/tag/v0.4.9
