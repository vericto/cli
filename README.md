# vericto-cli

> Stops the migration that drops a table, and the `DELETE` with no `WHERE`, in
> your pre-commit hook and your CI pipeline — before the SQL is merged, let alone
> run against a database.

The installed command is `vericto`. By default it is a **thin client**: it sends SQL to the
Vericto backend (`POST /api/v1/ci/check-key`, API-key auth) and mirrors the verdict
as a process exit code. With `--offline` it evaluates locally instead, with the
embedded engine and the standard rules only (see [Offline mode](#offline-mode)). Available on **every plan**
— checks are metered by a monthly CLI allowance (free tier included; team/
enterprise unmetered). See [DESIGN.md](DESIGN.md) for the full design and
[docs/](docs/README.md) for the reference pages.

## Install

Releases are built with [`cargo-dist`](https://opensource.axo.dev/cargo-dist/):
cross-compiled binaries for Linux (x86_64/aarch64, static musl), macOS
(x86_64/aarch64), and Windows (x86_64/aarch64) are published to GitHub Releases on every
version tag, each with SHA-256 checksums (see
[Verifying a download](docs/install.md#verifying-a-download)).
Every other channel serves those same binaries.

```bash
# Homebrew (macOS arm64/x86_64, Linux arm64/x86_64)
brew install vericto/tap/vericto
brew upgrade vericto           # later releases
brew uninstall vericto         # and `brew untap vericto/tap` to drop the tap
```

```bash
# npm (great in CI: runners already have Node)
npm install -g @vericto/vericto-cli      # or, zero-install: npx @vericto/vericto-cli check ...
```

```bash
# Shell installer (Linux/macOS)
curl -fsSL https://github.com/vericto/cli/releases/latest/download/vericto-cli-installer.sh | sh
# (Windows: see docs/install.md)

# Docker (CI runners that prefer an image step). The image sets CI=true, so a
# missing key is exit 3 there, never an automatic offline run.
# The image is ghcr.io/vericto/cli. If you still pull ghcr.io/vericto/vericto-cli,
# change it: GHCR does not redirect a renamed package, and that name is
# deprecated (docs/install.md, "Channel notes").
docker run --rm -e VERICTO_API_KEY ghcr.io/vericto/cli:latest check migrations/*.sql

# Or download a prebuilt binary directly:
#   https://github.com/vericto/cli/releases
```

```bash
# From source
cargo install --path .
```

> **Per channel:** Homebrew installs the same pinned binaries from the
> [`vericto/homebrew-tap`](https://github.com/vericto/homebrew-tap) tap; npm
> publishes `@vericto/vericto-cli` for every platform, Windows included;
> building from source needs a C compiler and libclang for the embedded
> engine's `pg_query`, or
> `cargo install --path . --no-default-features` for the thin client only.
>
> **On Windows** (10/11, x64 and ARM64, offline mode included) use the
> PowerShell installer, Scoop or npm. `winget install Vericto.VerictoCLI` does
> not work yet: the submission to `microsoft/winget-pkgs` is still waiting for a
> moderator.
>
> Every release ships SHA-256 checksums and a keyless build attestation, so a
> download can be checked against what was built.
>
> **[docs/install.md](docs/install.md)** has all three: the per-channel notes,
> the Windows commands and the verification steps.


## Commands

```
vericto check [files...]   Evaluate SQL files or directories (or '-' for stdin). The core command.
vericto baseline [files]   Record current findings to .vericto-baseline.json.
vericto baseline prune     Remove baseline entries that no longer match any finding.
vericto rules list         List the workspace's effective rule catalogue.
vericto rules show <CODE>  Show one rule's detail (e.g. VERICTO-001), incl. its AST condition.
vericto rules simulate <F> Run a candidate rule change against recorded production traffic.
vericto rules test [paths] Run the fixtures of business policy documents (.vericto/policies).
vericto policies apply     Create or update the workspace's policies from .vericto/policies.
vericto keys list          List the workspace's API keys (read-only; manage them in the dashboard).
vericto approvals status   Where one statement approval stands (by its id).
vericto approvals wait     Block until a person decides, the request expires, or --max-wait runs out.
vericto docs [topic]       List documentation links by topic, or open one in your browser.
vericto feedback [msg]     Send feedback (bug/idea/other) to the Vericto team.
vericto login              Log in via your browser (default), or --api-key/--oidc for CI.
vericto logout             Remove the stored API key.
vericto doctor             Verify config, connectivity, auth, and plan quota.
vericto init               Scaffold a CI workflow (+ pre-commit hook with --hook).
vericto verify-receipt <f> Verify a signed run receipt offline (no network/account).
vericto version            Print the CLI version.
vericto completions <sh>   Print a shell completion script (bash|zsh|fish|powershell|elvish).
vericto serve --stdio      Local evaluation server for the SDKs: JSON Lines on stdin/stdout, offline.
vericto guard install      Guard a coding agent (Claude Code, Cursor, Codex): block destructive SQL and DB commands.
vericto guard test "<cmd>" Show what the guard decides for a command (also: hook, uninstall, status, log).
vericto guard install --hard  Hard mode: the database URL into the OS keychain, the agent on Vericto's MCP server.
```

Enable completions by writing the script where your shell looks for them, e.g.:

```bash
vericto completions bash > ~/.local/share/bash-completion/completions/vericto
vericto completions zsh  > "${fpath[1]}/_vericto"   # zsh
vericto completions fish > ~/.config/fish/completions/vericto.fish
```

## Guard coding agents (`vericto guard`)

`vericto guard` checks the commands and MCP tool calls a coding agent is about to
run, and blocks the destructive database ones before they run: `psql -c "DROP
TABLE …"`, a `DELETE` without `WHERE` in a heredoc or in Supabase's
`execute_sql`, `prisma migrate reset`, `rails db:drop`, `php artisan
migrate:fresh`, `alembic downgrade base`, `redis-cli FLUSHALL`, `aws rds
delete-db-instance`… SQL is parsed by the embedded engine, so `grep DROP` and
`SELECT 'DROP TABLE x'` are not findings. Anything that can lose data on a
production-looking target (`-h db.prod…`, `RAILS_ENV=production`, a production
`DATABASE_URL` in `.env`) is denied in every mode. The agent gets the rule code
and a fix so it can correct itself. It is offline and needs no account.

```sh
# Claude Code (inside Claude Code):
/plugin marketplace add vericto/cli
/plugin install vericto-guard@vericto

# Cursor / Codex / Claude Code without the plugin (in a terminal):
vericto guard install --agent cursor     # or: codex, claude, all
vericto guard test "npx prisma migrate reset --force"   # DENY VG-101
```

The policy goes in `.vericto.toml` under `[guard]`: the mode
(`block`/`ask`/`warn`), allow entries with a required reason, production host
patterns, and which checks are on. Decisions are logged locally with secrets
removed; `vericto guard log` shows them.

A hook is a guardrail, not a boundary: an agent can run a script the guard does
not read. **Hard mode** goes further: the agent never holds the database
credential.

```sh
vericto guard install --hard     # needs vericto-proxy 5.2.0+ (brew install vericto/tap/vericto-proxy)
vericto guard status             # hard mode per agent, the read-only check, what is still exposed
```

It finds the database URLs an agent can read (`.env*`, the environment, the
agents' MCP configuration, `~/.pgpass`, `~/.my.cnf`; shown redacted). With your
confirmation it moves them into the OS keychain through `vericto-proxy mcp
credential set` (the URL on stdin only) and checks that the role is read-only.
It then points each agent at `vericto-proxy mcp --database-url-keychain <name>
--require-read-only`, and denies direct database clients, credential-file reads
and keychain reads (rules `VG-701`…`VG-704`). Only with your consent does it take
the plaintext URLs out of their files. It is not an OS boundary: the server runs
as your user, and on Windows and Linux the user's processes can read the
keychain entry without a prompt. For strict isolation, run the server as another
OS user or in a container. See **[docs/guard.md](docs/guard.md)** for the rules,
the configuration, hard mode, each agent's behaviour and the limits.

## Baseline & suppression

Adopting the CLI on a repo with pre-existing unsafe SQL shouldn't turn the build
red on day one. Record the current findings, then only *new* ones fail:

```bash
vericto baseline migrations/*.sql          # writes .vericto-baseline.json
vericto check migrations/*.sql --baseline .vericto-baseline.json
```

Over time, some baselined findings get fixed — `check --baseline` already
notices this ("N baseline entr(y/ies) no longer match") but leaves the file
alone. Clean it up with `vericto baseline prune`, which re-runs the same check
and drops entries that no longer match anything:

```bash
vericto baseline prune migrations/*.sql --file .vericto-baseline.json
vericto baseline prune migrations/*.sql --dry-run   # preview, no write
```

Pass the same file set the baseline was originally recorded against — pruning
against a smaller set would drop entries for files that simply weren't
re-checked, not ones that were actually fixed.

Baselines record each finding's **statement**, not just its rule and file
(format v2, with a backend that reports per statement). Accepting one
`DELETE` without `WHERE` does not accept the next one someone adds to the same
file. A baseline from an older CLI (v1) keeps working as before; `check` notes
that it hides new findings of a baselined rule in that file — re-run
`vericto baseline` to upgrade it. In a workspace in sanitized mode, `baseline`
normalizes literals before sending, exactly like `check`. If the workspace
config can't be read, both fail closed (exit 4) without sending any SQL, unless
you pass `--allow-unsanitized`.

Suppress a single finding inline (a **reason is required**, so it stays
accountable). The comment applies to **its statement only**: put it directly
above the statement (no blank line in between) or on one of its lines:

```sql
-- vericto:ignore[VERICTO-001] one-off backfill, tracked in JIRA-42
DELETE FROM users;

DELETE FROM sessions; -- vericto:ignore[VERICTO-001] expired rows only, JIRA-43
```

Against an older backend that reports one result per file, an inline ignore
still applies to the whole file.

In SQL passed with `--sql` or through stdin, an ignore comment is **not
honoured by default**: nobody reviews that text, and it may come from the
agent whose SQL is being checked, so writing the comment must not be enough to
get past a gate that reads the exit code. The CLI says so in a `note:` and the
exit code stays. Put the SQL in a reviewed file, or opt in explicitly with
`--allow-inline-ignore` (no environment variable, so the choice is visible in
the command line). With the flag, each `--sql` entry is one input and its
ignore covers that entry only:

```bash
vericto check --allow-inline-ignore \
  --sql "DELETE FROM scratch_events -- vericto:ignore[VERICTO-001] nightly reset, OPS-12"
```

An ignore changes the exit code of `vericto check` and nothing else: the
finding is still reported as BLOCKED in every format, and `vericto serve`, the
SDKs, MCP `check_sql`, the Runtime API and the proxy never read these
comments, so SQL cannot approve itself where it is executed.

## Rules and business policies

`vericto rules list` and `vericto rules show` print what a `check` run is
actually scored against, so a CI failure that shows nothing but a rule code can
be read without opening the dashboard. `vericto rules simulate` replays a new or
tightened rule against up to 30 days of the workspace's recorded traffic and
reports which legitimate flows it *would* have blocked — before you enforce it,
and without running anything against your database. `vericto rules test` runs a
business policy's fixtures in the same backend evaluator that enforces the
policy, and `vericto policies apply` pushes the reviewed documents to the
workspace, typically from CI on the main branch.

```bash
vericto rules list --active-only                  # what check is scored against
vericto rules show VERICTO-001                    # full detail, AST condition included
vericto rules simulate .vericto/rules/orders.yaml --days 30 --fail-on-break 0
vericto rules test                                # every .vericto/policies/*.yaml
vericto policies apply --dry-run                  # validate; writes nothing
```

`list`, `show` and `test` use the same `ci_dryrun:execute` key as `check` and
spend no part of the monthly check allowance. `simulate` needs the
`rules:simulate` scope and `policies apply` the `policies:write` scope, neither
of which is ever a default. The file layouts, every exit code and the GitHub
Actions snippets are in
**[docs/rules-and-policies.md](docs/rules-and-policies.md)**.

## Inspecting API keys (`vericto keys`)

See which API keys exist in the workspace — handy for spotting a stale CI key or
confirming *which* key a runner is authenticated as (marked `*`):

```bash
vericto keys list          # name, status, scopes, last-used — current key marked *
vericto keys list --json   # machine-readable, for scripting
```

Read-only by design and returns metadata only — never a key secret or hash.
Creating, revoking, or rotating keys stays in the dashboard: an API key must not
be able to manage other keys (that would be privilege escalation). Uses the same
`ci_dryrun:execute`-scoped key as `check`, and spends no check allowance.

## Statement approvals (`vericto approvals`)

When a statement is blocked and somebody in the workspace was asked to approve
that exact statement, the block reports an **approval id**. These two commands
answer what happened to it, without re-sending the SQL:

```bash
vericto approvals status <APPROVAL_ID>          # once: pending / approved / denied / expired
vericto approvals status <APPROVAL_ID> --json   # machine-readable, for scripting
vericto approvals wait   <APPROVAL_ID>          # block until somebody decides
vericto approvals wait   <APPROVAL_ID> --max-wait 600 --poll-interval 10
```

**Exit `0` means the statement may run now, and nothing weaker.** Pending,
denied, expired, and approved-but-not-spendable all exit `1`, so this composes
safely:

```bash
vericto approvals status "$id" && psql -f statement.sql
```

That is `runnable` on the wire, and it is the only field that answers the
question: *approved* is not enough, because the workspace may be in observe mode
and the grant may already be spent. A denied or expired request exits `1` too —
the point is that no approval is in hand, not which way it failed; `--json` keeps
the distinction for a script that needs it.

`wait` polls, because there is no push channel. It stops on the first decision,
never sleeps past `--max-wait` (a 2-second wait with a 30-second poll interval
takes 2 seconds), and says plainly that a timeout is **not** a decision: the
request can still be answered afterwards. `--max-wait` is the decision deadline;
`--timeout` stays what it is everywhere else, the per-request HTTP timeout.

Whatever the answer, **do not rephrase the statement**: a rephrased statement is
a different statement, and no approval covers it. Retry the original unchanged.

Read-only, and spends no check allowance. There is no `list` — the API answers
about one request at a time, by the id a block reported; browsing the
workspace's requests is the dashboard's Approvals inbox.

## Documentation links (`vericto docs`)

Jump to the right doc without leaving the terminal — list every topic with its
URL, or open one straight in your browser:

```bash
vericto docs                 # topics grouped by category, with slugs to open
vericto docs enforcement     # open the "enforcement" page in your browser
vericto docs --json          # machine-readable, for scripting
```

The list groups topics by category (Getting started / Security & privacy /
Workspace). Each topic shows its name + a one-line blurb, with its full URL on
an indented line below. In terminals that support OSC 8 hyperlinks (iTerm2,
WezTerm, kitty, VS Code, Windows Terminal, GNOME Terminal, …) both the topic
name and the URL are **clickable** — click either to open that doc; elsewhere
the URL is shown as plain, copyable text.

Purely local — no network, no auth, no config needed. Links point at
`https://vericto.com/docs/<topic>`; override the base with `--app-url`
(or `$VERICTO_APP_URL`) for a self-hosted or staging docs site.

## Sending feedback (`vericto feedback`)

Send a bug report, an idea, or a note straight from the terminal — it lands in
your workspace's feedback inbox (the same place the dashboard's "share
feedback" writes to):

```bash
vericto feedback "the docs output looks great"
vericto feedback --category bug "rules show crashes on VERICTO-999"
echo "idea: add a --watch mode" | vericto feedback --category idea
vericto feedback            # no message → type it, then Ctrl-D
```

Categories are `bug`, `idea`, or `other` (default). Uses the same
`ci_dryrun:execute`-scoped API key as `check`; your CLI version is attached
automatically (via the User-Agent) so the team knows which build it came from.

## Project config (`.vericto.toml`)

Commit repo-wide defaults so pipelines don't repeat flags. Credentials are never
allowed here (use `vericto login` / env). Flags and env still override it.

```toml
# .vericto.toml
default_dialect = "postgres"
fail_on = "flag"
baseline = ".vericto-baseline.json"
# Offline only: more paths whose files are versioned migrations (see
# "Migrations and schema DDL" below). Relative to the repository root.
migration_paths = ["drizzle", "sql/changes"]
```

Resolution order (first wins): flags → env → `.vericto.toml` → `~/.config/vericto/config.toml`
(`%APPDATA%\vericto\config.toml` on Windows).

## Browser login (default, for a developer at a keyboard)

`vericto login` with no flags opens your browser instead of asking you to paste
a key by hand — the same "verified login" pattern `gcloud`/`aws sso`/`gh` use:

```bash
vericto login
```

1. The CLI starts a local server on `127.0.0.1` and opens
   `https://vericto.com/cli-auth?state=...&port=...` in your default browser.
2. You're already signed in to the dashboard (or it prompts you to sign in and
   comes right back here) — pick the workspace you want the CLI to use and
   click **Authorize CLI**.
3. The dashboard mints a **30-day**, `ci_dryrun:execute`-scoped key and hands
   your browser a one-time code — never the key itself — which it passes back
   to the CLI's local server.
4. The CLI exchanges that code for the actual key server-to-server and saves
   it. The browser tab tells you it's done; the terminal picks up right after.

Nothing is typed or pasted. Revoke the key anytime from the dashboard's
Settings → API Keys (it's named "CLI (browser login)"), same as any other key.
This requires a browser on the same machine as the CLI — for a remote/headless
session, use `--api-key` (below) or `--oidc` (CI, see next section).

## CI login without a long-lived key (OIDC)

Instead of storing a static `vtro_...` key in a CI secret, a pipeline can
authenticate with a short-lived, per-run token via OIDC / workload-identity — the
same federation GitHub Actions and GitLab CI already provide for cloud vendors.
The CLI obtains the provider's OIDC ID token, exchanges it at the backend for a
key scoped to `ci_dryrun:execute` only, and holds it **in memory** for the run —
it is never written to disk.

```bash
# One-time: point the CLI at a workspace (stores no secret). If run in CI with a
# token available, it also verifies the exchange works.
vericto login --oidc --workspace ws_123

# In CI: --oidc is auto-enabled when there's no static key and a token exists.
vericto check --changed --oidc --workspace ws_123
```

- **GitHub Actions** — needs `permissions: id-token: write`; the CLI fetches the
  token from the Actions token endpoint with audience `vericto`.
- **GitLab CI** — add an `id_tokens:` entry exported as `VERICTO_ID_TOKEN` (override
  the var name with `--oidc-token-env`), audience `vericto`.
- Create a **trust policy** for the workspace in the dashboard (issuer, audience,
  and a subject glob like `repo:my-org/*`) so the backend knows which tokens to
  honor. `vericto doctor --workspace ws_123` reports the active auth mode.

`vericto init --oidc --workspace ws_123` scaffolds CI templates wired for this (no
`VERICTO_API_KEY` secret). Static keys keep working unchanged for local dev and
providers without OIDC.

## Signed run receipts (audit evidence you keep)

`--receipt` asks the backend for a **signed, self-contained record** of a check
and writes it to a file. It's verifiable **offline** — no Vericto account, no
network — so it stays valid as durable compliance evidence regardless of your
plan's dashboard retention.

```bash
# Produce a receipt alongside the check
vericto check migrations/*.sql --receipt vericto-receipt.json

# Later (or on another machine), verify authenticity offline
vericto verify-receipt vericto-receipt.json --show
```

- Signed with Ed25519 over the SHA-256 of the canonical payload (scheme
  `ed25519-sha256`, the same infra as Vericto's audit-trail export).
- `verify-receipt` reports **exit 0** when authentic, **exit 3** when the
  signature or payload doesn't check out, **exit 2** for a malformed file.
- Archive the file as a CI artifact (GitHub/GitLab retention, or your own
  storage) — retention becomes *your* decision.
- No public key is bundled in the binary yet, so pass it with
  `--public-key <PEM|path>` (or `$VERICTO_RECEIPT_PUBLIC_KEY`). Get it once from
  `GET /api/v1/meta/export-signing-key` (the `public_key` field; for a receipt
  signed before a key rotation, add `?key_id=<the receipt's public_key_id>`)
  and keep the `.pem` with your artifacts; verification itself stays offline.
  Without a key, `verify-receipt` exits `3` and says so. A large run split
  into chunks writes a JSON array of per-chunk receipts (all must verify).

> If the deployment hasn't configured signing, `--receipt` prints a warning and
> writes nothing — the check itself still runs and gates as usual.

## Scaffolding CI (`vericto init`)

`vericto init` detects your CI provider from the git remote and writes a ready-to-run
config; nothing is overwritten without `--force`.

```bash
vericto init                 # auto-detect GitHub/GitLab
vericto init --hook          # also install a git pre-commit hook for staged SQL
vericto init --target gitlab --dialect mysql
```

- **GitHub** → `.github/workflows/vericto.yml` (runs `vericto check --changed`, uploads
  SARIF to Code Scanning). Add `VERICTO_API_KEY` as a repo secret.
- **GitLab** → `.vericto/gitlab-ci.yml` (Code Quality report on MRs). `include:` it
  from your `.gitlab-ci.yml` and add `VERICTO_API_KEY` as a masked CI/CD variable.
- **`--oidc --workspace <id>`** → templates wired for OIDC / workload-identity
  (GitHub `id-token: write`, GitLab `id_tokens:`) — no `VERICTO_API_KEY` secret.
- **`--hook`** → `.git/hooks/pre-commit` checking staged `*.sql` (bypass with
  `git commit --no-verify`).

## pre-commit framework

For repositories that use [pre-commit](https://pre-commit.com), this repo is a
hook repository. Add it to `.pre-commit-config.yaml`:

```yaml
repos:
  - repo: https://github.com/vericto/cli
    rev: v2.5.0 # the vericto-cli release; update it (or run `pre-commit autoupdate`)
    hooks:
      - id: vericto-check
        # args: [--dialect, mysql]   # postgres (default), mysql, oracle, mssql, snowflake, sqlite
```

Then `pre-commit install`. Each commit checks the `.sql` files it changes.

| Hook id | Runs | Needs |
|---|---|---|
| `vericto-check` | `vericto check --offline` on the changed `*.sql` files: the 42 standard rules, on your machine | nothing: no account, no API key, no network |
| `vericto-check-online` | `vericto check`: your workspace's rules, and the run is recorded | `VERICTO_API_KEY` in the environment, or a `vericto login` |

- **Installs itself.** The hooks use `language: node`: pre-commit installs
  `@vericto/vericto-cli` (the version of the `rev` you pin) into its own
  environment, and the package's postinstall downloads the release binary for
  your platform and checks its SHA-256. Nothing else to install on Linux,
  macOS or Windows; pre-commit uses the Node.js on your `PATH`, or downloads
  one when there is none (and always on Windows). Downloading happens once,
  when pre-commit builds the environment; checks run offline after that.
- **Exit codes are the CLI's** (see [Exit codes](#exit-codes)): a BLOCKED
  statement exits `1` and fails the commit; FLAGGED and MONITORED findings
  exit `0`, so the commit goes through and the hook prints them (`verbose:
  true`). To fail on FLAGGED too, add `args: [--fail-on, flag]`.
- **Arguments** go to `vericto check`: `--dialect`, `--fail-on`,
  `--baseline`, `--format`. `--dialect`, `--fail-on` and `--baseline` also
  fall back to `.vericto.toml`. The hooks select files by type (`*.sql`); to
  narrow them, set `files:`, e.g. `files: ^db/migrations/`.
- **`vericto-check-online`** follows the CLI's mode rules: in CI a missing
  key exits `3`; outside CI, with no key and no login, it checks offline and
  says so. Pass the key from the environment (`VERICTO_API_KEY`), never in
  `args`.
- To skip a finding on purpose, use an inline
  `-- vericto:ignore[VERICTO-030] <reason>` comment (see
  [Baseline & suppression](#baseline--suppression)).

If the environment fails to build with `npm error code EALLOWGIT`, your npm
has a bug that pre-commit 4.7.0 and later run into with `language: node` hook
repositories that carry a `package.json`, as this one does (we saw it with npm
11.10.1 to 11.12.1; 10.x and 11.14.1 and later work). Update npm, or set
`language_version: lts` on the hook so pre-commit downloads a Node.js LTS of
its own for it.

## Getting started

```bash
# One-time: opens your browser, mints a scoped key for the workspace you pick
vericto login

# Confirm everything works (reachability, auth, remaining quota)
vericto doctor
```

For scripts, headless boxes, or CI providers without OIDC support (§ below),
skip the browser and provide a key directly — it's verified against the
backend before anything is saved (a bad/revoked/wrong-scope key is rejected
here, not on the first `check` run mid-pipeline):

```bash
vericto login --api-key vtro_...
```

## Usage

```bash
# Check a migration file (exit 1 if anything is blocked)
VERICTO_API_KEY=vtro_... vericto check migrations/0001_init.sql --dialect postgres

# Multiple files / globs (shell-expanded)
vericto check migrations/*.sql

# A directory: every *.sql file under it, recursively, in sorted order
vericto check db/migrate/

# From stdin (pre-commit hooks)
git show :migrations/0001_init.sql | vericto check - --dialect mysql

# Machine-readable output
vericto check schema.sql --format json

# Dry-run: report findings but never fail the build
vericto check schema.sql --monitor
```

### Options (`vericto check`)

| Flag | Default | Description |
|------|---------|-------------|
| `[files...]` | — | SQL files or directories; `-` reads stdin. Optional with `--changed`/`--since`. A directory contributes the `*.sql` files under it, recursively, sorted by path; other files are ignored, links to directories are not followed, and a directory with no `.sql` file is exit `2` |
| `--changed` | off | Check only `*.sql` changed vs the CI merge base |
| `--since <ref>` | — | Explicit base ref for changed-file selection |
| `--stdin-file-list` | off | Read file paths from stdin, one per line (e.g. `git diff --name-only ... \| vericto check --stdin-file-list`) |
| `--dialect` | `postgres` | `postgres` \| `mysql` \| `oracle` \| `mssql` \| `snowflake` \| `sqlite` |
| `--format` | `text` | `text` \| `json` \| `sarif` \| `gitlab-codequality` \| `gitlab-sast` |
| `--output <file>` | stdout | Write the report to a file (CI artifacts) |
| `--receipt <file>` | — | Request a signed run receipt and write it to `<file>` (verify with `vericto verify-receipt`) |
| `--baseline <file>` | — | Ignore findings recorded in the baseline |
| `--monitor` | off | Report findings but exit 0 (dry-run) |
| `--fail-on` | `block` | `block` \| `flag` \| `any` — what causes exit 1 |
| `--timeout <secs>` | `30` | Per-request timeout (`$VERICTO_TIMEOUT`) |
| `--concurrency <n>` | `4` | Max in-flight chunk requests, capped at 8 (`$VERICTO_CONCURRENCY`) |
| `--ca-bundle <path>` | — | Extra CA PEM to trust (`$VERICTO_CA_BUNDLE`, then `$SSL_CERT_FILE`) |
| `--allow-degraded <reason>` | off | Exit 0 (not 4) if the backend is unreachable; reason required |
| `--allow-unsanitized` | off | If the workspace config can't be read, send the SQL as-is instead of failing (`$VERICTO_ALLOW_UNSANITIZED`) |
| `--allow-inline-ignore` | off | Honour `-- vericto:ignore[RULE] reason` in `--sql` and stdin input too (files always do). No environment variable |
| `--api-key` | `$VERICTO_API_KEY` / config | Vericto API key (`vtro_...`) |
| `--api-url` | `https://api.vericto.com` | Backend URL (`$VERICTO_API_URL` / config) |
| `--oidc` | off | Authenticate via CI workload-identity (§ OIDC above); auto-enabled when no key + a token is present |
| `--workspace <id>` | `$VERICTO_WORKSPACE_ID` / config | Workspace to authenticate against for OIDC |
| `--audience <aud>` | `vericto` | OIDC audience to request in the ID token |
| `--oidc-token-env <VAR>` | `VERICTO_ID_TOKEN` | Env var holding a pre-minted OIDC token (GitLab-style) |
| `--quiet` / `-q` | off | Only print the summary line |
| `--no-color` | off | Disable ANSI color (also auto-off for non-TTY / `NO_COLOR`) |
| `--offline` | off | Evaluate locally with the standard rules, no network (`$VERICTO_OFFLINE`); see [Offline mode](#offline-mode) |

`--dialect`, `--fail-on` and `--baseline` fall back to `.vericto.toml`, then their
defaults.

### Configuration

Credentials and defaults resolve in this order (first wins):

1. `--api-key` / `--api-url` flags
2. `VERICTO_API_KEY` / `VERICTO_API_URL` environment variables
3. Config file written by `vericto login`:
   `$XDG_CONFIG_HOME/vericto/config.toml` (default `~/.config/vericto/config.toml`;
   on Windows `%APPDATA%\vericto\config.toml`), created with `0600` permissions,
   and on Windows with an access list that grants your user alone (no
   inherited entries).

```toml
# ~/.config/vericto/config.toml
api_url = "https://api.vericto.com"
api_key = "vtro_..."       # 0600; never logged
default_dialect = "postgres"
```

### Exit codes

| Code | Meaning |
|------|---------|
| `0` | Nothing at/above `--fail-on` |
| `1` | A finding at/above `--fail-on` |
| `2` | Usage error (bad args, unreadable file) |
| `3` | Auth/config error (missing/invalid key, plan not entitled, monthly check allowance used up) |
| `4` | Backend/network error (incl. a workspace config that can't be read — no SQL is sent) |

Distinct non-zero codes let CI distinguish a real block from an outage.

When a run fails, stderr explains why, whatever `--format` and `--output`
are. A blocked statement reads `✖ Vericto blocked 1 statement`. A run that
fails only because of a stricter threshold names the verdicts and the
threshold, e.g. `✖ Vericto: 1 statement flagged; failing because --fail-on
flag`. The JSON `exit_code` field is the verdict's (`1` iff something is
BLOCKED), as the backend reports it; the process exit code also applies
`--fail-on`, `--monitor`, the baseline and inline ignores.
`vericto` with no arguments at all prints a pointer to `--help` and exits `0`;
any other bad invocation (an unknown command or flag, a missing argument) is `2`.

## Offline mode

```bash
# No account, no network: the standard rules at their default severities
vericto check --offline migrations/*.sql
git show :db/schema.sql | vericto check --offline - --dialect mysql
VERICTO_OFFLINE=1 vericto check db/migrate/
```

`--offline` (or `VERICTO_OFFLINE=1`) evaluates on your machine with the engine
built into the binary (`vericto-engine` 5.1.0) and its **42 standard rules at
their default severities**. No request is made, to Vericto or anyone else, and
the SQL never leaves the machine. `--dialect`, `--fail-on`, `--format`,
`--baseline`, inline `-- vericto:ignore[...]`, `--changed` and `--since` all
work as online, and the exit codes are the same.

In a **migration file** schema changes (`DROP TABLE`, `ALTER TABLE …`) are
flagged rather than blocked, because a versioned migration legitimately makes
them; anywhere else they are blocked. `TRUNCATE` and `DROP SCHEMA` /
`DROP DATABASE` block everywhere, migrations included: they empty or destroy
every table at once.

It is a baseline gate — "is this SQL obviously dangerous?" — not your
workspace's policy, and not evidence that a check took place. In CI a missing
credential stays exit `3` rather than falling back, so a pipeline whose secret
went missing fails instead of quietly checking fewer rules.

What counts as a migration file, the offline/online comparison table, how a run
decides which mode it is in, how every result records that it came from
offline, and the one-time connect tip (with the ways to turn it off) are in
**[docs/offline.md](docs/offline.md)**.

## Local evaluation server (`vericto serve --stdio`)

```bash
vericto serve --stdio            # JSON Lines on stdin/stdout
vericto serve --stdio --max-line-bytes 4194304
```

A long-lived process that evaluates SQL with the embedded engine. The Vericto
SDKs (`vericto-python`, `vericto-node`) use it for their offline mode: they
spawn the CLI once and send one JSON request per line. No network, no
account, no config file. Each `check` result is the document that `vericto
check --offline --format json` prints for the same SQL.

```text
server: {"type":"hello","protocol":1,"cli_version":"…","engine_version":"5.1.0","profiles":["runtime","ci"],"max_line_bytes":1048576}
client: {"id":"1","op":"check","sql":"DROP TABLE users","dialect":"postgres","profile":"runtime"}
server: {"id":"1","ok":true,"result":{"summary":{…},"queries":[{"status":"BLOCKED","rule_code":"VERICTO-010",…}],…}}
client: {"id":"2","op":"ping"}
server: {"id":"2","ok":true}
client: {"op":"shutdown"}
```

- `profile` is `runtime` by default, as in the Runtime API, MCP `check_sql` and
  the proxy's local mode, where a DROP TABLE is BLOCKED. `ci` reproduces
  `vericto check --offline`: with `"migration": true` the schema DDL rules
  (DROP TABLE, ALTER TABLE…) are capped at FLAGGED, as in a migration file;
  without it the SQL is checked like `--sql`, where they block.
- Errors are `{"id":…,"ok":false,"error":{"code":…,"message":…}}`, with code
  `INVALID_REQUEST`, `UNSUPPORTED_DIALECT`, `TOO_LARGE` (a line over
  `--max-line-bytes`, 1 MiB by default) or `INTERNAL`. The server keeps
  running after any of them.
- Requests may be pipelined. They are answered one at a time, in request
  order. Logs go to stderr and never contain SQL.
- It needs the `offline` feature, which every release build has.

The full contract is in [`docs/serve-protocol.md`](docs/serve-protocol.md).

## CI/CD

GitHub and GitLab are both first-class: findings render inline on PRs/MRs, not
just as an exit code. See DESIGN §10 for the full integration design.

**GitHub Actions** (SARIF → Code Scanning annotations):
```yaml
- run: vericto check --changed --format sarif --output vericto.sarif
  env:
    VERICTO_API_KEY: ${{ secrets.VERICTO_API_KEY }}
- uses: github/codeql-action/upload-sarif@v3
  with:
    sarif_file: vericto.sarif
```

**GitLab CI** (Code Quality report → MR annotations):
```yaml
vericto-check:
  script: vericto check --changed --format gitlab-codequality --output gl-code-quality.json
  variables:
    VERICTO_API_KEY: $VERICTO_API_KEY
  artifacts:
    reports:
      codequality: gl-code-quality.json
  rules:
    - changes: [ "migrations/**/*.sql" ]
```

## Known limitations

- `vericto guard` is a hook inside the agent's tool loop, not a security
  boundary: scripts, application code and agents or subagents that skip hooks
  are not covered (see [docs/guard.md](docs/guard.md#limits-read-this)).
  Hard mode (`install --hard`) is not an OS boundary either: the MCP server runs
  as the agent's OS user (see
  [docs/guard.md](docs/guard.md#threat-model-and-honest-limits)).

- Workspace checks require network access to the Vericto backend; offline mode
  covers the standard rules only (see above). The API key
  needs the `ci_dryrun:execute` scope; checks count against the plan's monthly
  CLI allowance (free tier included).
- Findings are reported **per statement, at their line**, when the backend
  supports it (`check_files`). Against an older backend each file is evaluated
  as one unit and reported at **file granularity** (its most severe finding,
  annotated at line 1).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the development setup, the checks CI
runs and how releases are cut. Report vulnerabilities as described in
[SECURITY.md](SECURITY.md), not in public issues.

## License

Dual-licensed: open source under the
[GNU Affero General Public License, version 3 only](LICENSE)
(SPDX `AGPL-3.0-only`) for version 2.0.0 and later, or under a
commercial license from Vericto S.A.S. ([legal@vericto.com](mailto:legal@vericto.com))
for anyone who cannot comply with the AGPL. Running it, including in
production and commercially, carries no obligations; distributing it, or
offering a modified version over a network, does. Versions 1.10.0 to 1.13.3
remain under the Functional Source License, Version 1.1, ALv2 Future License
(FSL-1.1-ALv2), each becoming Apache-2.0 two years after its release, and
versions 1.9.1 and earlier under the Elastic License 2.0.
[LICENSING.md](LICENSING.md) answers the common questions, including how the
embedded engine is licensed; see also [NOTICE](NOTICE) and
[TRADEMARKS.md](TRADEMARKS.md).

`LICENSE`, `NOTICE` and `THIRD_PARTY_LICENSES` (the licenses of every crate and
C library compiled into the binary, generated by `third-party/notices.py`) ship
with every distribution: in each release archive, so also in what the
`@vericto/vericto-cli` npm package and the Homebrew formula install (the npm
package carries `LICENSE` itself too), and in the container image
(`/usr/share/doc/vericto/`, label `org.opencontainers.image.licenses=AGPL-3.0-only`).
