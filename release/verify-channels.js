#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Vericto S.A.S.
// SPDX-License-Identifier: AGPL-3.0-only

// Checks that every channel the CLI is advertised on actually serves a given
// release, and says which one does not.
//
// Releasing fans out to seven places (DESIGN.md §9) and, until this existed,
// nothing closed the loop: a publish job that skipped itself left a `::notice`
// nobody reads, a channel that silently froze stayed frozen, and the gap was
// only ever found by hand, months later. Two real cases this is built from:
//
//   * 1.9.0 built, tagged, released and reached Homebrew, but the npm publish
//     job failed on a too-old npm and nothing reported it; the registry still
//     jumps from 1.8.2 to 1.10.0.
//   * the container image moved from ghcr.io/vericto/vericto-cli to
//     ghcr.io/vericto/cli, and GHCR does not redirect a renamed package, so the
//     old name went on serving 2.4.0 as `latest` to anyone who had it pinned.
//
// Channels we control (npm, the new GHCR package, the Homebrew tap, the Scoop
// bucket, the GitHub release and the download URLs the install scripts use) are
// FAILURES when they lag: a release is not finished until they serve it.
// Channels we do not control are reported, never failed: winget merges on a
// microsoft/winget-pkgs moderator's schedule, so "submitted, awaiting review"
// is a notice and only "never submitted" is a warning. The legacy GHCR name is
// reported as well, so it cannot go stale unnoticed again.
//
// usage: node release/verify-channels.js <version> [--json]
// Exits 0 when nothing we control lags, 1 otherwise. Needs no credentials: all
// of it is public. GITHUB_TOKEN, if set, is used for the GitHub API calls to
// get the higher anonymous-vs-authenticated rate limit.

"use strict";

const { compareVersions, parseVersion } = require("../npm-installer/dist-tag.js");

const PACKAGE = "@vericto/vericto-cli";
const REPO = "vericto/cli";
const IMAGE = "vericto/cli";
// The name the image was published under before the repository was renamed.
// GHCR does not redirect a renamed package, so this is a separate package that
// keeps serving whatever was last pushed to it.
const LEGACY_IMAGE = "vericto/vericto-cli";
const TAP = "vericto/homebrew-tap";
const BUCKET = "vericto/scoop-bucket";
const WINGET_ID = "Vericto.VerictoCLI";

// The first release published to npm. v0.1.0 shipped before the channel
// existed, so it is not a gap in it; anything from here on is.
const NPM_SINCE = "1.0.0";

// The release's platform archives, as dist-workspace.toml's `targets` builds
// them. Windows is a .zip, everything else a .tar.xz.
const TARGETS = [
  "x86_64-unknown-linux-musl",
  "aarch64-unknown-linux-musl",
  "x86_64-apple-darwin",
  "aarch64-apple-darwin",
  "x86_64-pc-windows-msvc",
  "aarch64-pc-windows-msvc",
];

const archiveName = (target) =>
  `vericto-cli-${target}.${target.includes("windows") ? "zip" : "tar.xz"}`;

// Everything a release must carry for the channels to have something to point
// at: the six archives and their checksums, the combined checksum file, the two
// install scripts docs/install.md tells people to pipe, the npm tarball and the
// Homebrew formula.
function expectedAssets() {
  const archives = TARGETS.map(archiveName);
  return [
    ...archives,
    ...archives.map((a) => `${a}.sha256`),
    "sha256.sum",
    "vericto-cli-installer.sh",
    "vericto-cli-installer.ps1",
    "vericto-cli-npm-package.tar.gz",
    "vericto.rb",
  ];
}

// The URLs a user is told to fetch directly: the install scripts and, through
// them, the archives. These are what breaks when a release is half-published.
const downloadUrl = (version, name) =>
  `https://github.com/${REPO}/releases/download/v${version}/${name}`;

// `fail` is ours and stops the run; `warn` is loud but does not; `info` is a
// note. Anything that is not ok is named with its channel either way.
const OK = "ok";
const FAIL = "fail";
const WARN = "warn";
const INFO = "info";

const result = (channel, status, summary, detail) => ({ channel, status, summary, detail });

// ── HTTP ────────────────────────────────────────────────────────────────────
// One injectable primitive: everything else is built on it, so the tests drive
// every channel from a table of canned responses and never touch the network.
// Returns { status, headers (lower-cased keys), body (text) }.
async function httpRequest(url, { method = "GET", headers = {} } = {}) {
  const response = await fetch(url, { method, headers, redirect: "follow" });
  const got = {};
  for (const [k, v] of response.headers) got[k.toLowerCase()] = v;
  return {
    status: response.status,
    headers: got,
    body: method === "HEAD" ? "" : await response.text(),
  };
}

// A transport error is not an answer, so it must not read as one: it becomes a
// response with status 0 carrying the reason, and every check then treats it
// like any other non-200. Without this a single unreachable host would throw
// out of the run before any channel had been reported, which is the shape of
// silence this whole file exists to remove.
function guardHttp(http) {
  return async (url, options) => {
    try {
      return await http(url, options);
    } catch (e) {
      return { status: 0, headers: {}, body: "", error: e.message };
    }
  };
}

// "HTTP 503", or the transport error when there was no response at all.
const whyNot = (r) => (r.status === 0 ? `no response: ${r.error || "unknown error"}` : `HTTP ${r.status}`);

async function getJson(http, url, headers) {
  const r = await http(url, { headers: { accept: "application/json", ...headers } });
  if (r.status !== 200) return { status: r.status, json: null, why: whyNot(r) };
  try {
    return { status: 200, json: JSON.parse(r.body), why: null };
  } catch {
    return { status: 200, json: null, why: "the response was not JSON" };
  }
}

function githubHeaders(token) {
  const headers = { accept: "application/vnd.github+json", "user-agent": "vericto-verify-channels" };
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

// The greatest stable (non-prerelease) version in a list, by semver precedence.
function greatestStable(versions) {
  let best = null;
  for (const v of versions) {
    const parsed = parseVersion(v);
    if (!parsed || parsed.prerelease.length > 0) continue;
    if (best === null || compareVersions(v, best) > 0) best = v;
  }
  return best;
}

// ── Channels ────────────────────────────────────────────────────────────────

// npm: the version must be on the registry, and `latest` must still be the
// greatest release published. That second half is the standing guard on the
// dist-tag derivation in npm-installer/dist-tag.js: if a publish ever moves
// `latest` backwards, this says so on the next run.
async function checkNpm({ version, http }) {
  const url = `https://registry.npmjs.org/${PACKAGE.replace("/", "%2f")}`;
  const { json, why } = await getJson(http, url);
  if (!json) {
    return result("npm", FAIL, `the registry did not serve ${PACKAGE} (${why})`);
  }
  const versions = Object.keys(json.versions || {});
  const tags = json["dist-tags"] || {};
  if (!versions.includes(version)) {
    return result("npm", FAIL, `${PACKAGE}@${version} is not on the registry`, {
      latest: tags.latest,
    });
  }
  const greatest = greatestStable(versions);
  if (greatest && tags.latest !== greatest) {
    return result(
      "npm",
      FAIL,
      `${PACKAGE} dist-tag latest is ${tags.latest}, but the greatest published release is ${greatest}`,
      { distTags: tags },
    );
  }
  return result("npm", OK, `${PACKAGE}@${version} is published, latest is ${tags.latest}`, {
    distTags: tags,
  });
}

// Every release that shipped should also be on npm. This is the check that
// would have caught 1.9.0 on the day it happened instead of months later: it
// compares the published GitHub releases against the registry and names the
// versions the registry never received. A gap in an older release is a warning,
// not a failure — republishing history is a decision, not a release step.
async function checkNpmContinuity({ version, http, releases }) {
  const url = `https://registry.npmjs.org/${PACKAGE.replace("/", "%2f")}`;
  const { json, why } = await getJson(http, url);
  if (!json) {
    return result("npm-continuity", FAIL, `the registry did not serve ${PACKAGE} (${why})`);
  }
  const published = new Set(Object.keys(json.versions || {}));
  const missing = [];
  for (const release of releases || []) {
    if (release.draft || release.prerelease) continue;
    const tag = String(release.tag_name || "").replace(/^v/, "");
    const parsed = parseVersion(tag);
    if (!parsed || parsed.prerelease.length > 0) continue;
    if (compareVersions(tag, NPM_SINCE) < 0) continue;
    if (!published.has(tag)) missing.push(tag);
  }
  if (missing.length === 0) {
    return result("npm-continuity", OK, `every published release is on ${PACKAGE}`);
  }
  const status_ = missing.includes(version) ? FAIL : WARN;
  return result(
    "npm-continuity",
    status_,
    `${missing.length} released version(s) never reached ${PACKAGE}: ${missing.join(", ")}`,
    { missing },
  );
}

// GHCR serves public packages to an anonymous bearer token.
async function ghcrDigests(http, image, refs) {
  const { json } = await getJson(
    http,
    `https://ghcr.io/token?scope=repository:${image}:pull&service=ghcr.io`,
  );
  const token = json && json.token;
  if (!token) throw new Error(`ghcr.io issued no pull token for ${image}`);
  const auth = { authorization: `Bearer ${token}` };
  const tagList = await getJson(http, `https://ghcr.io/v2/${image}/tags/list`, auth);
  const digests = {};
  for (const ref of refs) {
    const r = await http(`https://ghcr.io/v2/${image}/manifests/${ref}`, {
      headers: {
        ...auth,
        accept: [
          "application/vnd.oci.image.index.v1+json",
          "application/vnd.docker.distribution.manifest.list.v2+json",
          "application/vnd.oci.image.manifest.v1+json",
          "application/vnd.docker.distribution.manifest.v2+json",
        ].join(", "),
      },
    });
    digests[ref] = r.status === 200 ? r.headers["docker-content-digest"] || null : null;
  }
  return { tags: (tagList.json && tagList.json.tags) || [], digests };
}

// The image we publish now: the version tag must exist and `latest` must be
// the same manifest, so `docker pull ghcr.io/vericto/cli` is the release.
async function checkGhcr({ version, http }) {
  let seen;
  try {
    seen = await ghcrDigests(http, IMAGE, [version, "latest"]);
  } catch (e) {
    return result("ghcr", FAIL, `ghcr.io/${IMAGE} could not be read: ${e.message}`);
  }
  if (!seen.digests[version]) {
    return result("ghcr", FAIL, `ghcr.io/${IMAGE}:${version} does not exist`, { tags: seen.tags });
  }
  if (seen.digests[version] !== seen.digests.latest) {
    return result(
      "ghcr",
      FAIL,
      `ghcr.io/${IMAGE}:latest is ${seen.digests.latest}, not the ${version} manifest`,
      seen.digests,
    );
  }
  return result("ghcr", OK, `ghcr.io/${IMAGE}:${version} and :latest are the same manifest`);
}

// The name the image had before the repository was renamed. GHCR does not
// redirect it, so anyone who pinned it keeps pulling from a package we no
// longer release to. Never a failure — the end state for it is a decision, not
// a release step — but always reported, with what `latest` there actually is.
async function checkLegacyGhcr({ version, http }) {
  let seen;
  try {
    seen = await ghcrDigests(http, LEGACY_IMAGE, [version, "latest"]);
  } catch (e) {
    return result("ghcr-legacy", INFO, `ghcr.io/${LEGACY_IMAGE} could not be read: ${e.message}`);
  }
  if (seen.digests[version] && seen.digests[version] === seen.digests.latest) {
    return result("ghcr-legacy", OK, `ghcr.io/${LEGACY_IMAGE}:latest mirrors ${version}`);
  }
  const frozenAt = greatestStable(seen.tags);
  return result(
    "ghcr-legacy",
    INFO,
    `ghcr.io/${LEGACY_IMAGE} is the pre-rename package and does not serve ${version}: ` +
      `its newest tag is ${frozenAt || "unknown"}. Pulls there are stale; the current image is ` +
      `ghcr.io/${IMAGE}.`,
    { frozenAt },
  );
}

// The Homebrew formula pins the four macOS/Linux archives by URL; all four must
// be this release's, which is what homebrew-publish.yml checks before pushing.
async function checkHomebrew({ version, http }) {
  const url = `https://raw.githubusercontent.com/${TAP}/main/Formula/vericto.rb`;
  const r = await http(url, { headers: { accept: "text/plain" } });
  if (r.status !== 200) {
    return result("homebrew", FAIL, `the tap did not serve Formula/vericto.rb (${whyNot(r)})`);
  }
  const pinned = r.body.split(`/releases/download/v${version}/`).length - 1;
  if (pinned !== 4) {
    const serving = (r.body.match(/\/releases\/download\/v([0-9.]+)\//) || [])[1];
    return result(
      "homebrew",
      FAIL,
      `${TAP} Formula/vericto.rb points at ${pinned} v${version} archives, expected 4` +
        (serving ? ` (it is serving v${serving})` : ""),
    );
  }
  return result("homebrew", OK, `${TAP} serves v${version}`);
}

async function checkScoop({ version, http }) {
  const url = `https://raw.githubusercontent.com/${BUCKET}/main/bucket/vericto.json`;
  const { json, why } = await getJson(http, url);
  if (!json) {
    return result("scoop", FAIL, `the bucket did not serve bucket/vericto.json (${why})`);
  }
  if (json.version !== version) {
    return result("scoop", FAIL, `${BUCKET} serves ${json.version}, not ${version}`);
  }
  return result("scoop", OK, `${BUCKET} serves ${version}`);
}

// winget is the one channel whose merge is not ours: a submission waits for a
// microsoft/winget-pkgs moderator. Awaiting review is a notice. Having neither
// a merged manifest nor an open pull request means the release was never
// submitted, which IS ours, so that is a warning naming the channel.
async function checkWinget({ version, http, token }) {
  const manifest =
    `https://raw.githubusercontent.com/microsoft/winget-pkgs/master/manifests/` +
    `v/Vericto/${WINGET_ID.split(".")[1]}/${version}/${WINGET_ID}.yaml`;
  const r = await http(manifest, { headers: { accept: "text/plain" } });
  if (r.status === 200) {
    return result("winget", OK, `${WINGET_ID} ${version} is merged into winget-pkgs`);
  }
  const query = `repo:microsoft/winget-pkgs is:pr is:open ${WINGET_ID} in:title`;
  const { json } = await getJson(
    http,
    `https://api.github.com/search/issues?q=${encodeURIComponent(query)}&per_page=20`,
    githubHeaders(token),
  );
  const open = ((json && json.items) || []).map((i) => `#${i.number} (${i.title})`);
  if (open.length > 0) {
    return result(
      "winget",
      INFO,
      `${WINGET_ID} ${version} is not merged yet; ${open.length} submission(s) awaiting a ` +
        `winget-pkgs moderator: ${open.join(", ")}. Merging is Microsoft's, not ours.`,
      { open },
    );
  }
  return result(
    "winget",
    WARN,
    `${WINGET_ID} ${version} is not in winget-pkgs and no submission is open: the release was ` +
      `never submitted. Check the winget-publish job on the release run.`,
  );
}

// The release itself: the channels all point at its assets, so a missing one
// breaks them downstream rather than here.
function checkGithubRelease({ version, release }) {
  if (!release) {
    return result("github-release", FAIL, `there is no published release for v${version}`);
  }
  if (release.draft) {
    return result("github-release", FAIL, `the v${version} release is still a draft`);
  }
  const have = new Set((release.assets || []).map((a) => a.name));
  const missing = expectedAssets().filter((name) => !have.has(name));
  if (missing.length > 0) {
    return result(
      "github-release",
      FAIL,
      `the v${version} release is missing ${missing.length} asset(s): ${missing.join(", ")}`,
      { missing },
    );
  }
  return result("github-release", OK, `the v${version} release carries every expected asset`);
}

// What the install scripts and the manifests actually fetch. The release API
// listing an asset and the download URL serving it are different things: a
// renamed repository, a yanked asset or a tag that moved shows up here and
// nowhere else.
async function checkDownloadUrls({ version, http }) {
  const names = [
    ...TARGETS.map(archiveName),
    "sha256.sum",
    "vericto-cli-installer.sh",
    "vericto-cli-installer.ps1",
  ];
  const broken = [];
  for (const name of names) {
    const url = downloadUrl(version, name);
    const r = await http(url, { method: "HEAD" });
    if (r.status !== 200) broken.push(`${name} (HTTP ${r.status})`);
  }
  if (broken.length > 0) {
    return result(
      "download-urls",
      FAIL,
      `${broken.length} of ${names.length} v${version} download URLs do not serve: ${broken.join(", ")}`,
      { broken },
    );
  }
  return result("download-urls", OK, `all ${names.length} v${version} download URLs serve`);
}

// ── Running them ────────────────────────────────────────────────────────────

const CHECKS = [
  checkGithubRelease,
  checkDownloadUrls,
  checkNpm,
  checkNpmContinuity,
  checkGhcr,
  checkHomebrew,
  checkScoop,
  checkWinget,
  checkLegacyGhcr,
];

// One pass over every channel. A check that throws is a check that did not
// answer: that is a lag we cannot rule out, not a pass.
async function runChecks(ctx) {
  const results = [];
  for (const check of CHECKS) {
    try {
      results.push(await check(ctx));
    } catch (e) {
      results.push(result(check.name, FAIL, `the check itself failed: ${e.message}`));
    }
  }
  return results;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// version:  the release to verify.
// attempts: how many passes to make while something we control still lags.
//           Straight after a release the channels are not all there yet —
//           raw.githubusercontent.com caches the tap and the bucket for a few
//           minutes — so a release-time run needs to wait before it calls a
//           channel broken. A scheduled run has nothing to wait for: 1 pass.
// waitMs:   how long to wait between passes.
async function verifyChannels({
  version,
  http: rawHttp = httpRequest,
  token = "",
  attempts = 1,
  waitMs = 60000,
  sleep = defaultSleep,
} = {}) {
  if (!parseVersion(version)) throw new Error(`not a release version: ${JSON.stringify(version)}`);
  const http = guardHttp(rawHttp);

  const pass = async () => {
    // Fetched per pass, not once: a release created moments ago can still 404,
    // and two channels need the release list. The GitHub API is the
    // rate-limited one, so it is fetched here rather than per check.
    const releaseTag = await getJson(
      http,
      `https://api.github.com/repos/${REPO}/releases/tags/v${version}`,
      githubHeaders(token),
    );
    const releaseList = await getJson(
      http,
      `https://api.github.com/repos/${REPO}/releases?per_page=100`,
      githubHeaders(token),
    );
    return runChecks({
      version,
      http,
      token,
      release: releaseTag.status === 200 ? releaseTag.json : null,
      releases: Array.isArray(releaseList.json) ? releaseList.json : [],
    });
  };

  let results = await pass();
  let attempted = 1;
  while (attempted < Math.max(1, attempts) && results.some((r) => r.status === FAIL)) {
    await sleep(waitMs);
    attempted += 1;
    results = await pass();
  }
  return {
    version,
    attempts: attempted,
    results,
    failed: results.filter((r) => r.status === FAIL).length,
  };
}

// GitHub Actions reads ::error:: / ::warning:: / ::notice:: from stdout and
// shows them on the run; outside Actions they are just prefixed lines.
const ANNOTATION = { [FAIL]: "error", [WARN]: "warning", [INFO]: "notice" };

function report(outcome, write = console.log) {
  write(`Channel verification for v${outcome.version}`);
  for (const r of outcome.results) {
    write(`  [${r.status.toUpperCase().padEnd(4)}] ${r.channel}: ${r.summary}`);
  }
  for (const r of outcome.results) {
    const kind = ANNOTATION[r.status];
    if (kind) write(`::${kind} title=${r.channel}::${r.summary}`);
  }
  write(
    outcome.failed === 0
      ? `Every channel we control serves v${outcome.version}.`
      : `${outcome.failed} channel(s) we control do not serve v${outcome.version}.`,
  );
  return outcome.failed === 0;
}

module.exports = {
  LEGACY_IMAGE,
  TARGETS,
  archiveName,
  checkDownloadUrls,
  checkGhcr,
  checkGithubRelease,
  checkHomebrew,
  checkLegacyGhcr,
  checkNpm,
  checkNpmContinuity,
  checkScoop,
  checkWinget,
  expectedAssets,
  greatestStable,
  report,
  runChecks,
  verifyChannels,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const flag = (name, fallback) => {
    const at = args.indexOf(`--${name}`);
    return at === -1 ? fallback : Number(args[at + 1]);
  };
  const version = args.find((a) => !a.startsWith("-") && !/^\d+$/.test(a));
  if (!version) {
    console.error("usage: verify-channels.js <version> [--json] [--attempts N] [--wait SECONDS]");
    process.exit(2);
  }
  verifyChannels({
    version,
    token: process.env.GITHUB_TOKEN || "",
    attempts: flag("attempts", 1),
    waitMs: flag("wait", 60) * 1000,
  })
    .then((outcome) => {
      if (asJson) console.log(JSON.stringify(outcome, null, 2));
      const ok = report(outcome, asJson ? () => {} : console.log);
      process.exit(ok ? 0 : 1);
    })
    .catch((e) => {
      console.error(`verify-channels.js: ${e.message}`);
      process.exit(1);
    });
}
