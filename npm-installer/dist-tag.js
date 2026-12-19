#!/usr/bin/env node
// SPDX-FileCopyrightText: 2026 Vericto S.A.S.
// SPDX-License-Identifier: AGPL-3.0-only

// Picks the npm dist-tag a release is published under.
//
// `npm publish` with no `--tag` moves `latest` to whatever it just published,
// with no comparison against what is already there. A backport on an older line
// (say 1.13.4 while 2.4.2 is current) would therefore become the version
// `npm install @vericto/vericto-cli` and `npx @vericto/vericto-cli` resolve to,
// silently downgrading every new user. This derives the tag instead:
//
//   latest            the version is newer than the registry's current `latest`
//                     (or the package has never been published);
//   release-<X>.<Y>   the version is not newer, i.e. a backport: it is fetchable
//                     as `@vericto/vericto-cli@release-1.13` and by its exact
//                     version, and `latest` does not move;
//   <identifier>      a prerelease (1.14.0-rc.1 -> `rc`), which never moves
//                     `latest`; `next` when the identifier is not a plain word.
//
// A dist-tag that npm would read as a version or a range is rejected
// (`npm publish --tag 1.13` fails with "Tag name must not be a valid SemVer
// range"), so a bad tag stops the publish here rather than halfway through it.
//
// usage: node npm-installer/dist-tag.js <version> [current latest]
// Prints the tag on stdout and why it was chosen on stderr. The current
// `latest` is what `npm view <pkg>@latest version` returns, or empty when the
// package has never been published.

"use strict";

// Semver, strictly: no `v` prefix, no partial versions. Build metadata is
// accepted and ignored, as semver says it must be in comparisons.
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function parseVersion(version) {
  const m = SEMVER.exec(String(version ?? ""));
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] === undefined ? [] : m[4].split("."),
  };
}

// Semver precedence for one prerelease identifier: numeric identifiers compare
// numerically and rank below alphanumeric ones.
function compareIdentifiers(a, b) {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) return Math.sign(Number(a) - Number(b));
  if (aNum) return -1;
  if (bNum) return 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

// Semver precedence: -1 if a sorts before b, 1 if after, 0 if equal.
function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x) throw new Error(`not a release version: ${JSON.stringify(a)}`);
  if (!y) throw new Error(`not a release version: ${JSON.stringify(b)}`);
  for (const part of ["major", "minor", "patch"]) {
    if (x[part] !== y[part]) return Math.sign(x[part] - y[part]);
  }
  // A version with a prerelease sorts before the same version without one.
  if (x.prerelease.length === 0 && y.prerelease.length === 0) return 0;
  if (x.prerelease.length === 0) return 1;
  if (y.prerelease.length === 0) return -1;
  for (let i = 0; i < Math.max(x.prerelease.length, y.prerelease.length); i++) {
    const l = x.prerelease[i];
    const r = y.prerelease[i];
    // The shorter set of identifiers sorts first when all of them are equal.
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const c = compareIdentifiers(l, r);
    if (c !== 0) return c;
  }
  return 0;
}

// Tags npm refuses, and tags that would hide a release behind a name nothing
// looks up. `npm publish` rejects any tag that parses as a SemVer range, which
// covers `1.13`, `v1.13` and `=1.0.0`; reject the shape outright rather than
// find out from the registry halfway through a release.
function assertUsableTag(tag) {
  if (!/^[A-Za-z][A-Za-z0-9._-]*$/.test(tag)) {
    throw new Error(`not a usable dist-tag: ${JSON.stringify(tag)}`);
  }
  // Leading letter already rules out `1.13` and `=1.0.0`, but `v1.13` starts
  // with one and npm still reads it as the range >=1.13.0 <1.14.0.
  if (/^[vV]\d/.test(tag)) {
    throw new Error(`dist-tag ${JSON.stringify(tag)} would be read as a version range`);
  }
  return tag;
}

// The tag a prerelease goes under: its first identifier when that is a plain
// word (1.14.0-rc.1 -> `rc`), otherwise `next`. A numeric identifier
// (2.5.0-1 -> `1`) is not a tag npm would accept.
function prereleaseTag(prerelease) {
  const first = prerelease[0] ?? "";
  if (/^[A-Za-z][A-Za-z0-9]*$/.test(first) && first.toLowerCase() !== "latest") {
    return first.toLowerCase();
  }
  return "next";
}

// version: the version being published. latest: the registry's current
// `latest`, or an empty string / undefined when the package is unpublished.
// Returns { tag, reason, movesLatest }.
function distTag(version, latest) {
  const parsed = parseVersion(version);
  if (!parsed) throw new Error(`not a release version: ${JSON.stringify(version)}`);

  if (parsed.prerelease.length > 0) {
    const tag = prereleaseTag(parsed.prerelease);
    return {
      tag: assertUsableTag(tag),
      movesLatest: false,
      reason: `${version} is a prerelease, so it is published under "${tag}" and does not move latest`,
    };
  }

  const current = String(latest ?? "").trim();
  if (current === "") {
    return {
      tag: assertUsableTag("latest"),
      movesLatest: true,
      reason: `the registry has no latest yet, so ${version} becomes latest`,
    };
  }
  // compareVersions throws when `current` is not a version, i.e. when the
  // lookup returned something unexpected (an error page, a range, a truncated
  // read). Guessing there is how `latest` gets clobbered, so let it stop the
  // publish instead.
  if (compareVersions(version, current) > 0) {
    return {
      tag: assertUsableTag("latest"),
      movesLatest: true,
      reason: `${version} is newer than latest (${current}), so it becomes latest`,
    };
  }
  const tag = `release-${parsed.major}.${parsed.minor}`;
  return {
    tag: assertUsableTag(tag),
    movesLatest: false,
    reason: `${version} is not newer than latest (${current}), so it is published under "${tag}" and latest stays at ${current}`,
  };
}

module.exports = { assertUsableTag, compareVersions, distTag, parseVersion, prereleaseTag };

if (require.main === module) {
  const [version, latest] = process.argv.slice(2);
  if (!version) {
    console.error("usage: dist-tag.js <version> [current latest]");
    process.exit(2);
  }
  try {
    const { tag, reason } = distTag(version, latest);
    console.error(`dist-tag: ${reason}`);
    console.log(tag);
  } catch (e) {
    console.error(`dist-tag.js: ${e.message}`);
    process.exit(1);
  }
}
