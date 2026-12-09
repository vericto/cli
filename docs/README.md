# vericto-cli reference

The [README](../README.md) is the tour: what each command does, with the one
example you need to start. These pages are the detail behind it — read one when
the README's summary stops short of the answer.

| Page | Read it when |
| --- | --- |
| [install.md](install.md) | You are installing on Windows, picking a channel, or verifying a download against its checksum and build attestation. |
| [offline.md](offline.md) | You run `--offline` and need to know which rules apply, what counts as a migration file, and how a run chooses its mode. |
| [rules-and-policies.md](rules-and-policies.md) | You are simulating a rule change, running business policy fixtures, or applying policies from CI — and need the scopes, file layouts and exit codes. |
| [guard.md](guard.md) | You are putting `vericto guard` in front of a coding agent: the rules, the `[guard]` configuration, hard mode, per-agent behaviour and the limits. |
| [serve-protocol.md](serve-protocol.md) | You are writing a client for `vericto serve --stdio` — the JSON Lines contract the Vericto SDKs speak. |

Also in the repository root: [DESIGN.md](../DESIGN.md) for the full design,
[CONTRIBUTING.md](../CONTRIBUTING.md) for the build and the quality gate,
[SECURITY.md](../SECURITY.md) for reporting a vulnerability, and
[CHANGELOG.md](../CHANGELOG.md) for what changed in each release.
