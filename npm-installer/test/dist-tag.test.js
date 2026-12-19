// SPDX-FileCopyrightText: 2026 Vericto S.A.S.
// SPDX-License-Identifier: AGPL-3.0-only

// Tests for the npm dist-tag derivation (node --test, no dependencies).
// The behaviour these pin down is the one that keeps a backport release from
// becoming `npm install @vericto/vericto-cli`.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const {
  assertUsableTag,
  compareVersions,
  distTag,
  parseVersion,
  prereleaseTag,
} = require("../dist-tag.js");

const CLI = path.join(__dirname, "..", "dist-tag.js");
const WORKFLOW = path.join(__dirname, "..", "..", ".github", "workflows", "npm-publish.yml");

test("versions parse strictly: no `v` prefix, no partial versions", () => {
  assert.deepEqual(parseVersion("1.13.3"), { major: 1, minor: 13, patch: 3, prerelease: [] });
  assert.deepEqual(parseVersion("1.14.0-rc.1"), {
    major: 1,
    minor: 14,
    patch: 0,
    prerelease: ["rc", "1"],
  });
  // Build metadata is accepted and ignored.
  assert.deepEqual(parseVersion("2.4.2+build.7"), { major: 2, minor: 4, patch: 2, prerelease: [] });
  for (const bad of ["v1.13.3", "1.13", "1", "", "latest", "1.13.3.1", "1.13.x", null, undefined]) {
    assert.equal(parseVersion(bad), null, String(bad));
  }
});

test("versions compare by semver precedence, including the 1.9/1.10 trap", () => {
  // The whole reason this file exists: string order says 1.9.0 > 1.10.0.
  assert.equal(compareVersions("1.10.0", "1.9.0"), 1);
  assert.equal(compareVersions("1.9.0", "1.10.0"), -1);
  assert.equal(compareVersions("2.4.2", "2.4.2"), 0);
  assert.equal(compareVersions("2.0.0", "1.13.3"), 1);
  assert.equal(compareVersions("2.4.10", "2.4.9"), 1);
  // A prerelease sorts below the release it leads to, and prerelease
  // identifiers compare numerically, then alphabetically, numbers lowest.
  assert.equal(compareVersions("2.5.0-rc.1", "2.5.0"), -1);
  assert.equal(compareVersions("2.5.0", "2.5.0-rc.1"), 1);
  assert.equal(compareVersions("2.5.0-rc.2", "2.5.0-rc.10"), -1);
  assert.equal(compareVersions("2.5.0-alpha", "2.5.0-beta"), -1);
  assert.equal(compareVersions("2.5.0-1", "2.5.0-alpha"), -1);
  assert.equal(compareVersions("2.5.0-rc", "2.5.0-rc.1"), -1);
  assert.equal(compareVersions("2.5.0+a", "2.5.0+b"), 0);
  assert.throws(() => compareVersions("1.13", "2.4.2"), /not a release version: "1\.13"/);
  assert.throws(() => compareVersions("2.4.2", "not a version"), /not a release version/);
});

test("a newer release becomes latest", () => {
  const r = distTag("2.4.3", "2.4.2");
  assert.equal(r.tag, "latest");
  assert.equal(r.movesLatest, true);
  assert.match(r.reason, /newer than latest \(2\.4\.2\)/);
  assert.equal(distTag("2.5.0", "2.4.2").tag, "latest");
  assert.equal(distTag("3.0.0", "2.4.2").tag, "latest");
  // 1.10.0 over 1.9.0 is only "newer" under semver, not string order.
  assert.equal(distTag("1.10.0", "1.9.0").tag, "latest");
});

test("a backport is published off latest, under its own release line", () => {
  // The footgun: 1.13.4 published while 2.4.2 is current must not move latest.
  const r = distTag("1.13.4", "2.4.2");
  assert.equal(r.tag, "release-1.13");
  assert.equal(r.movesLatest, false);
  assert.match(r.reason, /latest stays at 2\.4\.2/);
  assert.equal(distTag("2.3.1", "2.4.2").tag, "release-2.3");
  assert.equal(distTag("1.9.0", "2.4.2").tag, "release-1.9");
  // Republishing the current latest is not newer either, so it stays off latest
  // rather than being treated as a promotion.
  assert.equal(distTag("2.4.2", "2.4.2").movesLatest, false);
  assert.equal(distTag("2.4.2", "2.4.2").tag, "release-2.4");
});

test("the first publish of an unpublished package becomes latest", () => {
  for (const none of ["", "  ", undefined, null]) {
    const r = distTag("1.0.0", none);
    assert.equal(r.tag, "latest");
    assert.equal(r.movesLatest, true);
    assert.match(r.reason, /no latest yet/);
  }
});

test("a prerelease never moves latest", () => {
  const r = distTag("2.5.0-rc.1", "2.4.2");
  assert.equal(r.tag, "rc");
  assert.equal(r.movesLatest, false);
  assert.match(r.reason, /does not move latest/);
  assert.equal(distTag("2.5.0-beta.2", "2.4.2").tag, "beta");
  assert.equal(distTag("2.5.0-Alpha.1", "2.4.2").tag, "alpha");
  // A prerelease of an *older* line is still a prerelease, not a backport tag.
  assert.equal(distTag("1.13.4-rc.1", "2.4.2").tag, "rc");
  // And one with no latest to compare against still does not take latest.
  assert.equal(distTag("1.0.0-rc.1", "").tag, "rc");
  // An identifier npm would read as a version falls back to `next`.
  assert.equal(prereleaseTag(["1"]), "next");
  assert.equal(distTag("2.5.0-1", "2.4.2").tag, "next");
  assert.equal(prereleaseTag([]), "next");
  assert.equal(prereleaseTag(["latest"]), "next");
  assert.equal(prereleaseTag(["rc-2"]), "next"); // not a plain word
});

test("the version being published must be a release version", () => {
  for (const bad of ["v2.4.3", "2.4", "", "latest", undefined]) {
    assert.throws(() => distTag(bad, "2.4.2"), /not a release version/, String(bad));
  }
});

test("an unreadable current latest stops the publish instead of taking latest", () => {
  // A lookup that returned an error page, a range or a truncated read must not
  // be read as "nothing is published yet".
  for (const junk of ["<html>", "2.4", "^2.4.2", "v2.4.2", "null"]) {
    assert.throws(() => distTag("1.13.4", junk), /not a release version/, junk);
  }
});

test("a dist-tag npm would read as a version or a range is refused", () => {
  for (const bad of ["1.13", "v1.13", "V2", "=1.0.0", "", " latest", "re lease", "-rc", "1"]) {
    assert.throws(() => assertUsableTag(bad), /not a usable dist-tag|read as a version range/, bad);
  }
  for (const ok of ["latest", "next", "rc", "beta", "release-1.13", "legacy-1.9", "v-next"]) {
    assert.equal(assertUsableTag(ok), ok);
  }
});

// Deriving the tag is only half of it: the publish has to use it. A bare
// `npm publish` is the bug, so the workflow is pinned here the way
// windows/test pins dist-workspace.toml.
test("the publish workflow passes the derived tag to npm publish", () => {
  const yaml = fs.readFileSync(WORKFLOW, "utf8");
  const publish = yaml.match(/^\s*npm publish .*$/m);
  assert.ok(publish, "npm-publish.yml must publish the package");
  assert.match(publish[0], /--tag "\$tag"/, "npm publish must pass the derived --tag");
  assert.match(yaml, /tag=\$\(node npm-installer\/dist-tag\.js "\$version" "\$latest"\)/);
  // The tag comes from the registry's current latest, and a lookup that fails
  // for any reason other than "not published" must stop the publish.
  assert.match(yaml, /npm view "\$name" dist-tags\.latest/);
  assert.match(yaml, /grep -q 'E404'/);
  assert.match(yaml, /could not read the current dist-tags/);
});

test("the command prints the tag on stdout and the reason on stderr", () => {
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

  let r = run("2.4.3", "2.4.2");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "latest\n");
  assert.match(r.stderr, /newer than latest/);

  r = run("1.13.4", "2.4.2");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "release-1.13\n");

  // No current latest argument at all: an unpublished package.
  r = run("1.0.0");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "latest\n");

  // A bad version exits non-zero and prints nothing a shell would use as a tag.
  r = run("v2.4.3", "2.4.2");
  assert.equal(r.status, 1);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, /not a release version/);

  r = run();
  assert.equal(r.status, 2);
  assert.match(r.stderr, /usage/);
});
