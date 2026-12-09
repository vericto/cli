# Offline mode (`vericto check --offline`)

Offline mode answers one question with no account and no network: is this SQL
obviously dangerous? It evaluates on your machine with the engine built into the
binary and the 42 standard rules at their default severities, and the SQL never
leaves the machine. It is not your workspace's policy and it leaves no record,
so it is a gate for a laptop or an air-gapped pipeline, not a substitute for a
logged check. The README summarises it under
[Offline mode](../README.md#offline-mode); this page has the detail.

```bash
# No account, no network: the standard rules at their default severities
vericto check --offline migrations/*.sql
git show :db/schema.sql | vericto check --offline - --dialect mysql
VERICTO_OFFLINE=1 vericto check db/migrate/
```

`--offline` (or `VERICTO_OFFLINE=1`) evaluates on your machine with the engine
built into the binary (`vericto-engine` 5.1.0) and its **42 standard rules at
their default severities**: Critical and High block, Medium flags, Low is
monitored, and in a **migration file** schema changes (DROP TABLE, ALTER
TABLE…) are flagged rather than blocked (see below). No request is made, to
Vericto or anyone else, and the SQL never leaves the machine. `--dialect`,
`--fail-on`, `--format`, `--output`, `--quiet`, `--monitor`, `--baseline`,
inline `-- vericto:ignore[...]`, `--changed` and `--since` (a local git diff)
all work as online, and the exit codes are the same.

## Migrations and schema DDL

A versioned migration legitimately drops and alters tables, so in a migration
file offline mode reports schema DDL (`DROP TABLE`, `ALTER TABLE … DROP
COLUMN`, `RENAME`, `DROP INDEX`, `DROP TRIGGER`, the Snowflake and SQLite
schema rules) as FLAGGED, and the default `--fail-on block` passes. Anywhere
else (`--sql`, stdin, any other file) it is checked like SQL that runs against
the database, where it is BLOCKED (exit `1`): an agent's or a script's
`DROP TABLE users` is not a migration. A file is a migration when:

- one of its directories is `migrations`, `migration` or `migrate` (any case):
  Rails `db/migrate`, Flyway `db/migration`, Django, Prisma, Supabase,
  Laravel, Knex, dbmate, golang-migrate, sqlx, Diesel;
- its name is a Flyway (`V2__add_users.sql`, `U2__…`, `B1__…`, `R__…`) or a
  golang-migrate (`0001_init.up.sql`, `0001_init.down.sql`) file name;
- it is under a path listed in `.vericto.toml`'s `migration_paths` (relative
  to the repository root), for other layouts (Drizzle's `drizzle/`, sqitch's
  `deploy/`).

`TRUNCATE` and `DROP SCHEMA` / `DROP DATABASE` block everywhere, migrations
included (engine 5.1.0): they empty or destroy every table at once, like a
`DELETE` without `WHERE`. A migration that really means it says so with an
inline ignore, which a reviewer sees:

```sql
-- vericto:ignore[VERICTO-011] rebuilt from the source of truth in the next step, JIRA-77
TRUNCATE lookup_countries;
```

Until 2.2.0 every offline input was capped, as online CI checks still are
(there, your workspace's policy decides).

It is a baseline gate: "is this SQL obviously dangerous?". It is not your
workspace's policy and not evidence that a check took place. Log in for your
workspace's rules and for the record.

## Offline and online compared

| | Offline (`--offline`) | Online (default) |
|---|---|---|
| Account, network | none; nothing leaves the machine | API key, login or OIDC; SQL goes to your workspace |
| Rules | the 42 standard rules, at their default severities | your workspace's rules: standard rules with your overrides, plus custom rules |
| Engine | the one in the binary (5.1.0 in 2.4.2) | the server's, always current |
| Schema DDL (DROP TABLE, ALTER) | flagged in migration files, blocked elsewhere | your workspace's policy, with the CI cap on every input |
| TRUNCATE, DROP SCHEMA / DATABASE | blocked | blocked once the backend runs engine 5.1.0 |
| Sensitive columns, masking, agent allowlists, observe mode | no | yes |
| Parse errors | allowed and reported | your workspace's parse-error policy |
| Granularity | one result per file, with its strongest finding | one result per statement, at its line |
| Audit trail, run reports | no record anywhere | every check recorded, with CI provenance |
| Signed receipts (`--receipt`) | refused (exit `2`) | yes |
| Baselines | inline suppressions work; a baseline recorded online does not match offline findings | yes |
| Metered | no | counts against the plan's monthly CLI allowance |
| Windows | yes (x64 and ARM64), since 1.11.0 | yes |

## Which mode a run uses

- `--offline` or `VERICTO_OFFLINE=1`: offline, also in CI, even if a key is set.
- Outside CI, with no API key, no login and no OIDC token: offline on its own,
  and it says so on stderr.
- In CI (any of `CI`, `GITHUB_ACTIONS`, `GITLAB_CI`, `BUILDKITE`, `CIRCLECI`,
  `JENKINS_URL`, `TF_BUILD`, `BITBUCKET_BUILD_NUMBER`, `TEAMCITY_VERSION`,
  `CODEBUILD_BUILD_ID`), a missing credential stays exit `3`: a pipeline whose
  secret went missing must not quietly fall back to fewer rules. Pass
  `--offline` there to choose it.
- Otherwise online. A present but invalid key is exit `3`, and an unreachable
  backend is exit `4` (or `--allow-degraded`): neither ever switches to offline.
- `.vericto.toml` cannot choose it: a committed `offline` key is rejected
  (exit `2`), like `api_key` and `allow_degraded`.

`--receipt`, `--oidc`, `--allow-degraded` and `--allow-unsanitized` need a
workspace, so offline mode refuses them (exit `2`) rather than ignoring them.

Every offline result says where it came from: `mode: offline` with the engine
version in the text summary and the CI failure header, `"mode": "offline"` and
`"engine_version"` in `--format json`, a `properties` bag (mode, engine and
ruleset version) in SARIF, a note on each finding in the GitLab reports, and
`Vericto (offline)` as the title of GitHub annotations. The ruleset version is
`standard@engine-<version>`. Online JSON and SARIF carry `"mode": "online"`.

A file with several statements reports the finding with the strongest action:
in a migration with `DROP TABLE a; UPDATE accounts SET balance = 0;` the DROP
is flagged, but the WHERE-less UPDATE blocks, so the file is BLOCKED and the
run fails.

## Connect tip (and how to turn it off)

After an interactive offline check that produces a result, the CLI prints
one line on stderr, once per user on the machine:

```text
Tip: connect a free Vericto workspace to keep a history of checks and share rules with your team: https://app.vericto.com/register?utm_source=cli&utm_medium=nudge&utm_campaign=first-check&v=<cli version>
```

It is not telemetry: the CLI makes no request for it and sends nothing.
The link only carries the CLI version and campaign parameters, which the
site sees if you open it. The CLI remembers it showed the tip with a small
marker file next to the config file,
`$XDG_CONFIG_HOME/vericto/connect-nudge-shown` (default
`~/.config/vericto/connect-nudge-shown`; on Windows
`%APPDATA%\vericto\connect-nudge-shown`). Delete that file and the tip can
show once more. If the file cannot be written, the tip is skipped silently.
Stdout and the exit code are the same with or without it.

It never shows when:

- `VERICTO_NO_NUDGE=1` or `DO_NOT_TRACK=1` is set;
- the run is in CI (any of the CI variables listed above, or `TRAVIS`,
  `APPVEYOR`, `DRONE`, `SEMAPHORE`, `BITRISE_IO`, `CIRRUS_CI`,
  `HARNESS_BUILD_ID`);
- stderr is not a terminal;
- `--format` is not `text`, or `--quiet` is passed;
- a credential is present: an API key (`--api-key`, `VERICTO_API_KEY` or
  `vericto login`), OIDC, or a workspace id;
- the command is anything other than `vericto check`, `vericto serve --stdio`
  (the SDKs' offline mode) included.

