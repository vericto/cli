# Installing the Vericto CLI

Every channel serves the same binaries. The release pipeline cross-compiles them
once per version tag, publishes them to GitHub Releases with SHA-256 checksums
and a build attestation, and Homebrew, npm, Scoop and the installers all pin
those same files. The short commands are in the
[README](../README.md#install); this page has the per-channel notes, the Windows
channels, and how to check that what you downloaded is what was built.

## Channel notes

> **Homebrew:** the formula lives in the
> [`vericto/homebrew-tap`](https://github.com/vericto/homebrew-tap) tap and is
> published by the release pipeline on every version tag, starting with
> 1.8.1. It installs the same prebuilt binaries as every
> other channel (on Linux, the static musl ones), each pinned by its SHA-256;
> Homebrew refuses a download that does not match. `brew install
> vericto/tap/vericto` names the tap explicitly, which also tells Homebrew to
> trust that formula. If `vericto` is already installed with
> `npm install -g`, remove that one first (`npm uninstall -g
> @vericto/vericto-cli`): both put a `vericto` in the same `bin` directory
> under a Homebrew-managed Node.
>
> **npm:** the release pipeline builds **and publishes** `@vericto/vericto-cli`
> to the registry on every version tag, for every platform, Windows included.
> `latest` always points at the newest release: a fix released on an older line
> is published under a `release-<major>.<minor>` dist-tag instead
> (`npm install @vericto/vericto-cli@release-1.13`), so it never becomes what a
> plain `npm install` or `npx` resolves to. Prereleases go under their own
> identifier (`@rc`, `@beta`).
>
> **Docker:** the image is **`ghcr.io/vericto/cli`**. It was
> `ghcr.io/vericto/vericto-cli` until the repository was renamed, and **GHCR does
> not redirect a renamed package**: that old name is a separate package which
> went on serving 2.4.0 as `latest` to anyone who had it pinned. It is now
> mirrored on every release so a pull there is not stale, but it is deprecated
> and stops being updated after 2027-06-30. **Change any
> `ghcr.io/vericto/vericto-cli` reference to `ghcr.io/vericto/cli`**; the digests
> are identical, so nothing else about the image changes.

> Building from source needs a C compiler and libclang (the embedded engine's
> `pg_query` compiles PostgreSQL's parser and runs bindgen): Xcode Command Line
> Tools on macOS, `clang` and `libclang-dev` on Debian/Ubuntu, and on Windows the
> Visual Studio Build Tools (C++ workload) and LLVM (`winget install LLVM.LLVM`). The
> `rust:*-alpine` images cannot load libclang from a build script; build in a
> Debian container targeting musl, as the `Dockerfile` does. To build the thin
> client only, without offline mode:
> `cargo install --path . --no-default-features`. See
> [CONTRIBUTING.md](../CONTRIBUTING.md) for details.

## Windows

Windows 10/11 on x64 and on ARM64 (a native `aarch64` build since 1.11.0), offline
mode included. Any of these, in PowerShell (Windows PowerShell 5.1 or PowerShell 7):

```powershell
# PowerShell installer: puts vericto.exe in %USERPROFILE%\.cargo\bin and adds it
# to PATH. It checks the archive's SHA-256 before unpacking anything.
powershell -ExecutionPolicy Bypass -c "irm https://github.com/vericto/cli/releases/latest/download/vericto-cli-installer.ps1 | iex"

# winget, once the submission below is approved
winget install Vericto.VerictoCLI

# Scoop, from Vericto's bucket
scoop bucket add vericto https://github.com/vericto/scoop-bucket
scoop install vericto/vericto

# npm (Node 18+), also zero-install: npx @vericto/vericto-cli check ...
npm install -g @vericto/vericto-cli
```

`-ExecutionPolicy Bypass` applies to that one command only; Windows' default
policy (`Restricted`) refuses to run the installer otherwise. Scoop is updated
by the release pipeline and pins the archive's SHA-256 too.

**winget cannot find this package yet.** Adding an identifier that
`microsoft/winget-pkgs` has never seen requires a moderator there to approve
the submission, and ours
([PR #470116](https://github.com/microsoft/winget-pkgs/pull/470116), for 2.0.0)
has passed validation but is still waiting for that review. Until it merges,
`winget install Vericto.VerictoCLI` reports no matching package — use the
PowerShell installer, Scoop or npm. Later versions are held back deliberately:
a second pull request would only queue behind the first, so the release
pipeline's winget job stays paused until this one lands.

A manual install, with the checksum check (use
`vericto-cli-aarch64-pc-windows-msvc.zip` on ARM64):

```powershell
$v = "2.4.2"; $zip = "vericto-cli-x86_64-pc-windows-msvc.zip"
$base = "https://github.com/vericto/cli/releases/download/v$v"
Invoke-WebRequest "$base/$zip" -OutFile $zip
Invoke-WebRequest "$base/$zip.sha256" -OutFile "$zip.sha256"
if ((Get-FileHash $zip -Algorithm SHA256).Hash -ne (Get-Content "$zip.sha256").Split(" ")[0]) { throw "SHA-256 mismatch" }
Expand-Archive $zip -DestinationPath "$env:LOCALAPPDATA\Programs\vericto"
# then add $env:LOCALAPPDATA\Programs\vericto to your PATH
```

> **SmartScreen:** the Windows binaries are not code-signed yet. A `vericto.exe`
> unpacked from a zip downloaded **with a browser** carries the "downloaded from
> the internet" mark, and Windows may stop it with "Windows protected your PC".
> Check the SHA-256 (above) or the build attestation
> (`gh attestation verify <zip> --repo vericto/cli`), then
> `Unblock-File vericto.exe`. The PowerShell installer and npm download with
> PowerShell or Node, which do not add that mark.

On Windows, `vericto login` stores its config in
`%APPDATA%\vericto\config.toml`, readable by your user only (see
[Configuration](../README.md#configuration)). SQL files are read as UTF-8, with or without
a byte-order mark, or as UTF-16 with one (what Windows PowerShell 5.1's `>`
writes), and CRLF line endings are fine.

## Verifying a download

Every release ships SHA-256 checksums — `sha256.sum` (all artifacts) and a
per-artifact `.sha256` — for an integrity check:

```bash
# Verify a downloaded artifact against the published checksum
sha256sum -c vericto-cli-x86_64-unknown-linux-musl.tar.xz.sha256
```

Releases from v1.5.1 on also carry **keyless build attestations** (§9):
Sigstore-backed provenance that ties each artifact to this repository, the
release workflow and the commit it was built from. Checksums show the download
is intact; the attestation shows who built it and from what source:

```bash
# Requires the GitHub CLI (gh 2.49+). Download the artifact first:
# `gh attestation verify` checks a local file, not a URL.
gh release download v2.4.2 --repo vericto/cli -p 'vericto-cli-x86_64-unknown-linux-musl.tar.xz'
gh attestation verify vericto-cli-x86_64-unknown-linux-musl.tar.xz --repo vericto/cli

# The Docker image carries the same, stored in GHCR (no download needed)
gh attestation verify oci://ghcr.io/vericto/cli:2.4.2 --repo vericto/cli
```

**Up to and including 2.4.0, verify offline instead.** Those attestations were
signed while this repository belonged to a personal account named `vericto`, since
renamed `vericto-admin`. GitHub indexes an attestation under the account that signed
it, so `--repo` and `--owner` no longer find them; the signatures themselves are
unaffected. Fetch the bundle from that account and verify it against the repository
path the signing certificate records, which is the one from before the move:

```bash
digest=sha256:...   # for an image, from `docker buildx imagetools inspect`
gh api "users/vericto-admin/attestations/$digest" --jq '.attestations[].bundle' > bundle.jsonl
gh attestation verify "oci://ghcr.io/vericto/vericto-cli@$digest" \
  --bundle bundle.jsonl --repo vericto/vericto-cli
```

For a release archive, pass its file path in place of the `oci://` reference and its
own SHA-256 as `$digest`. Images for 2.4.0 and earlier were pushed to
`ghcr.io/vericto/vericto-cli`; this release and later go to `ghcr.io/vericto/cli`,
with the same digests, and are mirrored back to the old name (see the Docker
channel note above).

Homebrew checks the SHA-256 pinned in the formula before it installs
anything. To check the attestation of the archive it downloaded:

```bash
gh attestation verify "$(brew --cache vericto/tap/vericto)" --repo vericto/cli
```

The npm package checks the binary it downloads on install: from the next
release on, `@vericto/vericto-cli` carries the published SHA-256 of every
platform archive and refuses to install one that does not match (or that it
has no checksum for). It is published with npm provenance, so
`npm audit signatures` verifies that it was built by this repository's release
workflow.

