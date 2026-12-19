// SPDX-FileCopyrightText: 2026 Vericto S.A.S.
// SPDX-License-Identifier: AGPL-3.0-only

// Tests for the channel verification (node --test, no dependencies, no
// network). Every check is driven through the one injected HTTP primitive, so
// each case is a table of canned responses: the point is that a lagging channel
// is named and that only the channels we control fail the run.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const {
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
  verifyChannels,
} = require("../verify-channels.js");

const CLI = path.join(__dirname, "..", "verify-channels.js");
const V = "2.4.2";

// A fake HTTP layer: `routes` maps a substring of the URL to a response. The
// first match wins, so a test overrides one channel and leaves the rest green.
function fakeHttp(routes, { log } = {}) {
  return async (url, options = {}) => {
    if (log) log.push(`${options.method || "GET"} ${url}`);
    for (const [needle, response] of routes) {
      if (url.includes(needle)) {
        const r = typeof response === "function" ? response(url, options) : response;
        return { status: 200, headers: {}, body: "", ...r };
      }
    }
    return { status: 404, headers: {}, body: "" };
  };
}

const json = (value, status = 200) => ({ status, body: JSON.stringify(value) });

// A registry packument whose `latest` is the greatest version published.
const npmOk = (versions = ["1.8.2", "1.10.0", V], latest = V) =>
  json({
    "dist-tags": { latest },
    versions: Object.fromEntries(versions.map((v) => [v, {}])),
  });

const releaseOk = () => json({ tag_name: `v${V}`, draft: false, prerelease: false, assets: expectedAssets().map((name) => ({ name })) });

const ghcrRoutes = (image, { tags, digests }) => [
  [`ghcr.io/token?scope=repository:${image}:pull`, json({ token: "anon" })],
  [`ghcr.io/v2/${image}/tags/list`, json({ name: image, tags })],
  [
    `ghcr.io/v2/${image}/manifests/`,
    (url) => {
      const ref = url.split("/manifests/")[1];
      const digest = digests[ref];
      return digest
        ? { status: 200, headers: { "docker-content-digest": digest }, body: "{}" }
        : { status: 404, headers: {}, body: "" };
    },
  ],
];

// Every channel green for 2.4.2.
function greenRoutes() {
  return [
    [`/releases/tags/v${V}`, releaseOk()],
    ["/releases?per_page=100", json([{ tag_name: `v${V}`, draft: false, prerelease: false }])],
    ["registry.npmjs.org", npmOk()],
    ...ghcrRoutes("vericto/cli", { tags: [V, "latest"], digests: { [V]: "sha256:aa", latest: "sha256:aa" } }),
    ...ghcrRoutes(LEGACY_IMAGE, { tags: ["2.4.0", "latest"], digests: { latest: "sha256:old" } }),
    ["homebrew-tap/main/Formula/vericto.rb", { status: 200, body: `url "x/releases/download/v${V}/a"\n`.repeat(4) }],
    ["scoop-bucket/main/bucket/vericto.json", json({ version: V })],
    [`winget-pkgs/master/manifests/v/Vericto/VerictoCLI/${V}/`, { status: 200, body: "PackageVersion: 2.4.2\n" }],
    ["releases/download/", { status: 200 }],
  ];
}

const find = (outcome, channel) => outcome.results.find((r) => r.channel === channel);

test("the expected asset list covers every target plus the installers", () => {
  const assets = expectedAssets();
  assert.equal(TARGETS.length, 6);
  for (const target of TARGETS) {
    assert.ok(assets.includes(archiveName(target)), target);
    assert.ok(assets.includes(`${archiveName(target)}.sha256`), target);
  }
  assert.equal(archiveName("x86_64-pc-windows-msvc"), "vericto-cli-x86_64-pc-windows-msvc.zip");
  assert.equal(archiveName("x86_64-apple-darwin"), "vericto-cli-x86_64-apple-darwin.tar.xz");
  for (const extra of ["sha256.sum", "vericto-cli-installer.sh", "vericto-cli-installer.ps1", "vericto-cli-npm-package.tar.gz", "vericto.rb"]) {
    assert.ok(assets.includes(extra), extra);
  }
});

test("the greatest stable version ignores prereleases and string order", () => {
  assert.equal(greatestStable(["1.8.2", "1.10.0", "1.9.0"]), "1.10.0");
  assert.equal(greatestStable(["2.4.2", "2.5.0-rc.1"]), "2.4.2");
  assert.equal(greatestStable(["not-a-version", "2.0.0"]), "2.0.0");
  assert.equal(greatestStable([]), null);
});

test("every channel serving the release passes and nothing fails", async () => {
  const outcome = await verifyChannels({ version: V, http: fakeHttp(greenRoutes()) });
  assert.equal(outcome.failed, 0);
  const statuses = Object.fromEntries(outcome.results.map((r) => [r.channel, r.status]));
  assert.deepEqual(statuses, {
    "github-release": "ok",
    "download-urls": "ok",
    npm: "ok",
    "npm-continuity": "ok",
    ghcr: "ok",
    homebrew: "ok",
    scoop: "ok",
    winget: "ok",
    // The pre-rename package does not serve 2.4.2: always reported, never a failure.
    "ghcr-legacy": "info",
  });
  assert.match(find(outcome, "ghcr-legacy").summary, /newest tag is 2\.4\.0/);
});

test("a version missing from npm fails and names npm", async () => {
  const routes = greenRoutes();
  routes[2] = ["registry.npmjs.org", npmOk(["1.8.2", "1.10.0"], "1.10.0")];
  const outcome = await verifyChannels({ version: V, http: fakeHttp(routes) });
  assert.equal(find(outcome, "npm").status, "fail");
  assert.match(find(outcome, "npm").summary, /@vericto\/vericto-cli@2\.4\.2 is not on the registry/);
  assert.ok(outcome.failed >= 1);
});

test("npm latest pointing at an older release than the greatest fails", async () => {
  // Exactly the backport footgun: 2.4.2 is published but latest went backwards.
  const http = fakeHttp([["registry.npmjs.org", npmOk(["1.13.4", V], "1.13.4")]]);
  const r = await checkNpm({ version: V, http });
  assert.equal(r.status, "fail");
  assert.match(r.summary, /latest is 1\.13\.4, but the greatest published release is 2\.4\.2/);
});

test("a registry that does not answer is a failure, not a pass", async () => {
  for (const response of [{ status: 503 }, { status: 200, body: "<html>" }]) {
    const r = await checkNpm({ version: V, http: fakeHttp([["registry.npmjs.org", response]]) });
    assert.equal(r.status, "fail");
  }
});

test("a release that never reached npm is reported by version", async () => {
  // The 1.9.0 case: released on GitHub, never published to the registry.
  const releases = [
    { tag_name: "v1.8.2", draft: false, prerelease: false },
    { tag_name: "v1.9.0", draft: false, prerelease: false },
    { tag_name: "v1.10.0", draft: false, prerelease: false },
    { tag_name: `v${V}`, draft: false, prerelease: false },
  ];
  const http = fakeHttp([["registry.npmjs.org", npmOk(["1.8.2", "1.10.0", V])]]);

  // A gap in an older release is loud but does not fail the current release.
  const older = await checkNpmContinuity({ version: V, http, releases });
  assert.equal(older.status, "warn");
  assert.match(older.summary, /1 released version\(s\) never reached .*: 1\.9\.0/);
  assert.deepEqual(older.detail.missing, ["1.9.0"]);

  // The release being verified missing from npm is a failure.
  const current = await checkNpmContinuity({ version: "1.9.0", http, releases });
  assert.equal(current.status, "fail");

  // Drafts, prereleases and releases from before the npm channel existed are
  // not expected on the registry.
  const ignored = await checkNpmContinuity({
    version: V,
    http,
    releases: [
      ...releases.filter((r) => r.tag_name !== "v1.9.0"),
      { tag_name: "v0.1.0", draft: false, prerelease: false },
      { tag_name: "v3.0.0", draft: true, prerelease: false },
      { tag_name: "v3.0.0-rc.1", draft: false, prerelease: true },
      { tag_name: "not-a-tag", draft: false, prerelease: false },
    ],
  });
  assert.equal(ignored.status, "ok");
});

test("GHCR fails when the version tag is absent or latest is a different manifest", async () => {
  const absent = await checkGhcr({
    version: V,
    http: fakeHttp(ghcrRoutes("vericto/cli", { tags: ["2.4.1", "latest"], digests: { latest: "sha256:bb" } })),
  });
  assert.equal(absent.status, "fail");
  assert.match(absent.summary, /ghcr\.io\/vericto\/cli:2\.4\.2 does not exist/);

  const drifted = await checkGhcr({
    version: V,
    http: fakeHttp(ghcrRoutes("vericto/cli", { tags: [V, "latest"], digests: { [V]: "sha256:aa", latest: "sha256:bb" } })),
  });
  assert.equal(drifted.status, "fail");
  assert.match(drifted.summary, /latest is sha256:bb, not the 2\.4\.2 manifest/);

  // No pull token at all is still a failure, not a silent pass.
  const noToken = await checkGhcr({ version: V, http: fakeHttp([["ghcr.io/token", json({})]]) });
  assert.equal(noToken.status, "fail");
  assert.match(noToken.summary, /issued no pull token/);
});

test("the pre-rename GHCR package is reported, never failed", async () => {
  // Frozen behind the current release: informational, names what it serves.
  const frozen = await checkLegacyGhcr({
    version: V,
    http: fakeHttp(ghcrRoutes(LEGACY_IMAGE, { tags: ["2.3.0", "2.4.0", "latest"], digests: { latest: "sha256:old" } })),
  });
  assert.equal(frozen.status, "info");
  assert.equal(frozen.detail.frozenAt, "2.4.0");
  assert.match(frozen.summary, /the current image is ghcr\.io\/vericto\/cli/);

  // Mirroring the current release: ok.
  const mirrored = await checkLegacyGhcr({
    version: V,
    http: fakeHttp(ghcrRoutes(LEGACY_IMAGE, { tags: [V, "latest"], digests: { [V]: "sha256:aa", latest: "sha256:aa" } })),
  });
  assert.equal(mirrored.status, "ok");

  // Unreadable: still not a failure, because this package is not a release step.
  const gone = await checkLegacyGhcr({ version: V, http: fakeHttp([]) });
  assert.equal(gone.status, "info");
});

test("Homebrew and Scoop fail when the tap or bucket lags", async () => {
  const stale = await checkHomebrew({
    version: V,
    http: fakeHttp([["Formula/vericto.rb", { status: 200, body: `url "x/releases/download/v2.4.0/a"\n`.repeat(4) }]]),
  });
  assert.equal(stale.status, "fail");
  assert.match(stale.summary, /points at 0 v2\.4\.2 archives, expected 4 \(it is serving v2\.4\.0\)/);

  // A formula that pins only some of the four archives is also a failure.
  const partial = await checkHomebrew({
    version: V,
    http: fakeHttp([["Formula/vericto.rb", { status: 200, body: `url "x/releases/download/v${V}/a"\n`.repeat(3) }]]),
  });
  assert.equal(partial.status, "fail");
  assert.match(partial.summary, /points at 3 v2\.4\.2 archives/);

  assert.equal((await checkHomebrew({ version: V, http: fakeHttp([]) })).status, "fail");

  const scoop = await checkScoop({
    version: V,
    http: fakeHttp([["bucket/vericto.json", json({ version: "2.4.0" })]]),
  });
  assert.equal(scoop.status, "fail");
  assert.match(scoop.summary, /serves 2\.4\.0, not 2\.4\.2/);
  assert.equal((await checkScoop({ version: V, http: fakeHttp([]) })).status, "fail");
});

test("winget distinguishes awaiting review from never submitted, and fails neither", async () => {
  const merged = await checkWinget({
    version: V,
    http: fakeHttp([[`VerictoCLI/${V}/`, { status: 200, body: "PackageVersion: 2.4.2" }]]),
  });
  assert.equal(merged.status, "ok");

  // Submitted and waiting on a microsoft/winget-pkgs moderator: not our fault.
  const waiting = await checkWinget({
    version: V,
    http: fakeHttp([
      ["api.github.com/search/issues", json({ items: [{ number: 470116, title: "New version: Vericto.VerictoCLI version 2.0.0" }] })],
    ]),
  });
  assert.equal(waiting.status, "info");
  assert.match(waiting.summary, /#470116/);
  assert.match(waiting.summary, /Merging is Microsoft's, not ours/);

  // Nothing merged and nothing open: we never submitted. Loud, still not fatal.
  const never = await checkWinget({ version: V, http: fakeHttp([["api.github.com/search/issues", json({ items: [] })]]) });
  assert.equal(never.status, "warn");
  assert.match(never.summary, /never submitted/);

  // Neither winget outcome may ever fail a release.
  for (const r of [merged, waiting, never]) assert.notEqual(r.status, "fail");
});

test("the GitHub release must exist, be published and carry every asset", () => {
  assert.equal(checkGithubRelease({ version: V, release: null }).status, "fail");
  assert.match(checkGithubRelease({ version: V, release: null }).summary, /no published release for v2\.4\.2/);

  const draft = checkGithubRelease({ version: V, release: { draft: true, assets: [] } });
  assert.equal(draft.status, "fail");
  assert.match(draft.summary, /still a draft/);

  const short = expectedAssets().filter((n) => n !== "vericto.rb" && n !== "sha256.sum");
  const missing = checkGithubRelease({ version: V, release: { draft: false, assets: short.map((name) => ({ name })) } });
  assert.equal(missing.status, "fail");
  assert.deepEqual(missing.detail.missing, ["sha256.sum", "vericto.rb"]);

  const full = checkGithubRelease({
    version: V,
    release: { draft: false, assets: expectedAssets().map((name) => ({ name })) },
  });
  assert.equal(full.status, "ok");
});

test("the download URLs the install scripts use are checked with HEAD", async () => {
  const log = [];
  const ok = await checkDownloadUrls({ version: V, http: fakeHttp([["releases/download/", { status: 200 }]], { log }) });
  assert.equal(ok.status, "ok");
  assert.equal(log.length, TARGETS.length + 3);
  assert.ok(log.every((line) => line.startsWith("HEAD ")));
  assert.ok(log.some((l) => l.includes(`/v${V}/vericto-cli-installer.sh`)));
  assert.ok(log.some((l) => l.includes(`/v${V}/vericto-cli-installer.ps1`)));
  assert.ok(log.some((l) => l.includes(`/v${V}/sha256.sum`)));

  const broken = await checkDownloadUrls({
    version: V,
    http: fakeHttp([["vericto-cli-installer.ps1", { status: 404 }], ["releases/download/", { status: 200 }]]),
  });
  assert.equal(broken.status, "fail");
  assert.deepEqual(broken.detail.broken, ["vericto-cli-installer.ps1 (HTTP 404)"]);
});

test("a check that throws counts as a failure, not a pass", async () => {
  const outcome = await verifyChannels({
    version: V,
    http: async () => {
      throw new Error("network is down");
    },
  });
  assert.ok(outcome.failed > 0);
  assert.ok(outcome.results.some((r) => /network is down/.test(r.summary)));
});

test("the version under verification must be a release version", async () => {
  for (const bad of ["v2.4.2", "2.4", "", undefined]) {
    await assert.rejects(() => verifyChannels({ version: bad, http: fakeHttp([]) }), /not a release version/);
  }
});

test("the report names every channel and annotates by severity", async () => {
  const routes = greenRoutes();
  routes[2] = ["registry.npmjs.org", npmOk(["1.8.2", "1.10.0"], "1.10.0")];
  const outcome = await verifyChannels({ version: V, http: fakeHttp(routes) });
  const lines = [];
  const ok = report(outcome, (l) => lines.push(l));
  assert.equal(ok, false);
  const text = lines.join("\n");
  for (const channel of ["npm", "ghcr", "homebrew", "scoop", "winget", "github-release", "download-urls", "ghcr-legacy"]) {
    assert.ok(text.includes(`${channel}:`), channel);
  }
  assert.match(text, /::error title=npm::/);
  assert.match(text, /::notice title=ghcr-legacy::/);
  assert.match(text, /channel\(s\) we control do not serve v2\.4\.2/);

  // A clean run says so and reports success.
  const clean = await verifyChannels({ version: V, http: fakeHttp(greenRoutes()) });
  const cleanLines = [];
  assert.equal(report(clean, (l) => cleanLines.push(l)), true);
  assert.match(cleanLines.join("\n"), /Every channel we control serves v2\.4\.2\./);
  assert.doesNotMatch(cleanLines.join("\n"), /::error/);
});

test("a channel that is only slow to propagate passes on a later pass", async () => {
  // Straight after a release the tap and the bucket are still served from
  // cache, so a release-time run must wait before it calls a channel broken.
  let propagated = false;
  const green = fakeHttp(greenRoutes());
  const http = async (url, options) => {
    if (url.includes("bucket/vericto.json")) {
      return { status: 200, headers: {}, body: JSON.stringify({ version: propagated ? V : "2.4.0" }) };
    }
    return green(url, options);
  };
  const waits = [];
  const outcome = await verifyChannels({
    version: V,
    http,
    attempts: 3,
    waitMs: 42,
    sleep: async (ms) => {
      waits.push(ms);
      propagated = true;
    },
  });
  assert.equal(outcome.failed, 0);
  assert.equal(outcome.attempts, 2);
  assert.deepEqual(waits, [42]);
});

test("retrying stops at the attempt limit and still reports the lag", async () => {
  const routes = greenRoutes();
  routes[2] = ["registry.npmjs.org", npmOk(["1.8.2"], "1.8.2")];
  const waits = [];
  const outcome = await verifyChannels({
    version: V,
    http: fakeHttp(routes),
    attempts: 3,
    waitMs: 7,
    sleep: async (ms) => waits.push(ms),
  });
  assert.equal(outcome.attempts, 3);
  assert.deepEqual(waits, [7, 7]);
  assert.equal(find(outcome, "npm").status, "fail");
});

test("a single pass is the default and never waits", async () => {
  const routes = greenRoutes();
  routes[2] = ["registry.npmjs.org", npmOk(["1.8.2"], "1.8.2")];
  const waits = [];
  const outcome = await verifyChannels({
    version: V,
    http: fakeHttp(routes),
    sleep: async (ms) => waits.push(ms),
  });
  assert.equal(outcome.attempts, 1);
  assert.deepEqual(waits, []);
});

test("warnings and notices alone do not trigger a retry", async () => {
  // winget and the legacy GHCR package are never ok on a normal run; waiting
  // for them would stall every release by the full retry budget.
  const waits = [];
  const outcome = await verifyChannels({
    version: V,
    http: fakeHttp(greenRoutes().filter(([n]) => !n.includes("VerictoCLI"))),
    attempts: 5,
    waitMs: 1,
    sleep: async (ms) => waits.push(ms),
  });
  assert.equal(outcome.failed, 0);
  assert.equal(outcome.attempts, 1);
  assert.deepEqual(waits, []);
  assert.equal(find(outcome, "winget").status, "warn");
});

test("the command refuses to run without a version", () => {
  const r = spawnSync(process.execPath, [CLI], { encoding: "utf8" });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage: verify-channels\.js/);
});

// A checker nothing runs is a checker that reports nothing, which is the exact
// failure it exists to remove. These pin the wiring, the way windows/test pins
// dist-workspace.toml against the installer it was derived from.
test("the release pipeline and the daily schedule both run the verification", () => {
  const ROOT = path.join(__dirname, "..", "..");
  const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");

  // Referenced from the dist config, so `dist generate` keeps the job.
  assert.match(read("dist-workspace.toml"), /^post-announce-jobs = \["\.\/verify-channels"\]$/m);
  assert.match(read("dist-workspace.toml"), /"verify-channels" = \{ contents = "read" \}/);

  // And actually present in the generated workflow: a regeneration that drops
  // it would otherwise be invisible.
  const release = read(".github", "workflows", "release.yml");
  assert.match(release, /uses: \.\/\.github\/workflows\/verify-channels\.yml/);
  assert.match(release, /custom-verify-channels:/);

  const workflow = read(".github", "workflows", "verify-channels.yml");
  assert.match(workflow, /^\s+workflow_call:$/m, "release.yml calls it");
  assert.match(workflow, /^\s+schedule:$/m, "it also runs on a schedule");
  assert.match(workflow, /^\s+workflow_dispatch:$/m, "and on demand");
  assert.match(workflow, /node release\/verify-channels\.js "\$VERSION"/);
  // Its own tests run before it reports on anything.
  assert.match(workflow, /working-directory: release/);
});

test("every release is mirrored to the pre-rename container package", () => {
  const docker = fs.readFileSync(
    path.join(__dirname, "..", "..", ".github", "workflows", "docker.yml"),
    "utf8",
  );
  assert.match(docker, new RegExp(`LEGACY_IMAGE_NAME: ${LEGACY_IMAGE}`));
  // A digest copy, so the mirrored image is byte-for-byte the released one and
  // no existing `docker pull` changes behaviour.
  assert.match(docker, /docker buildx imagetools create "\$\{args\[@\]\}" "\$\{REGISTRY\}\/\$\{IMAGE_NAME\}@\$\{DIGEST\}"/);
  assert.match(docker, /LEGACY_MIRROR_UNTIL: '\d{4}-\d{2}-\d{2}'/);
  // The deprecation is time-boxed, and the end of it is announced rather than
  // silent.
  assert.match(docker, /::warning title=Pre-rename image no longer mirrored::/);
  // Nothing in the release path deletes or retags the old package destructively.
  assert.doesNotMatch(docker, /imagetools\s+rm|packages\/container\/.*DELETE|--method DELETE/);
});
