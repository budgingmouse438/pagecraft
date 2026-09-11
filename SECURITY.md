# Security policy

## Trust boundary

Pagecraft runs locally and binds its editor and preview services to `127.0.0.1`. It is intended for projects you trust. Connecting a project may install its dependencies, run its development server, and execute its existing lint, test, and build scripts inside copied project directories. These are filesystem-isolated working copies, not operating-system sandboxes.

The editor does not deploy projects or send their source to a hosted service. Original project source changes only through an explicit Apply, Undo, or reviewed checkpoint restore action. `.env` files, private-key file extensions, symlinks, dependency trees, Git metadata, generated output, databases, and Pagecraft's own session data are excluded from checkpoints.

## Local controls

- Loopback-only listeners and strict `Host` checks reduce network exposure and DNS-rebinding risk.
- Editor API requests require a random process token and the active page-session identity.
- Project previews run on a separate origin and cannot invoke source-writing APIs directly.
- Preview proxy requests are read-only (`GET` and `HEAD`).
- Source paths are resolved and checked against the connected project root; symlinks are not copied.
- CSS edits reject declarations, URLs, `!important`, and markup-like payloads.
- Multi-file writes are journaled, atomic per file, conflict-checked, and recoverable.
- Validation results are tied to exact source and staged-patch hashes and become invalid when either changes.

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's **Security → Report a vulnerability** feature rather than a public issue. Include the affected version, reproduction steps, impact, and any suggested mitigation. Do not include private project source or credentials.

## Supported version

Until tagged releases begin, only the latest commit on the default branch receives security fixes.
