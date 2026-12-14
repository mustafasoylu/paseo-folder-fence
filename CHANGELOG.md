# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] - 2026-12-14

### Changed

- Repository docs cleaned up for release: development notes removed, testing steps moved to
  `TESTING.md`.

## [0.1.0] - 2026-12-14

### Added

- Fenced folders: Paseo refuses to create workspaces and worktrees in them, and to create or open
  agents, start terminals or run worktree setup commands there.
- Allow-only folders: when set, everything outside them is refused.
- Provider rules: limit which agent providers may run under a folder.
- Optional blocking of history opens that start the provider.
- Settings screen under Settings → Plugins → Folder Fence, with rule-path warnings and a path
  check.
- Command Center item "Folder Fence: check this workspace".
- Fail-closed handling: unreadable or invalid settings refuse every operation.

[0.1.1]: https://github.com/mustafasoylu/paseo-folder-fence/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/mustafasoylu/paseo-folder-fence/releases/tag/v0.1.0
