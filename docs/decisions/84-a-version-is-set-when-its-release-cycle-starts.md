---
title: "84. A version is set when its release cycle starts"
description: "The first change of a milestone sets the next version, so a development build is the release it precedes. Hotfixes are merged back, not cherry-picked."
group: "Project internals"
number: 84
date: "2026-12-01"
status: "accepted"
order: 84
---

# 84. A version is set when its release cycle starts

*Builds on 82 and 83 (the brain's version window). Amends 56 and 60 for the nightly's archives and the time of the version bump
(#983). The rules are in SPEC 13.7 and 6.8.*

## Context

SPEC 13.7 says a development or nightly build counts as the release it precedes. The version was bumped at the end of a cycle, so
every versioned file on `development` carried the last release's number: a build of the 1.8 work called itself 1.7.2, and nothing
in a report said which release it preceded.

## Decision

- **The version is set when a cycle starts.** After a release merges to `main`, the first change of the next milestone sets every
  versioned file to the next minor. Release-prep assembles the changelog, rebuilds `dist/` and brings the standards in line. It
  changes the version only when the release turns out to be a patch or a major.
- **Committed versions are plain `X.Y.Z`**, in files and on the wire.
- **The brain's window judges the version alone.** The server holds the release lines (major.minor) in order, in
  `server/src/fleet/releaseLines.ts`. The list starts at 1.8, the floor, and ends at the line of `package.json`'s version, which a
  test holds. A cycle's first change appends its line; a major rename replaces the last entry.
- **An overdue deprecation removal fails only a release** (a PR into `main`, a push to `main`, release-prep), and is a warning
  everywhere else, because `development` reaches the removal's number before the removal is made.
- **A hotfix is always cut from `main`, and `main` is merged back into `development`** with a real merge commit. A version that
  conflicts keeps `development`'s.
- **The server reads its build from `server/build.json`** in a container too, and the running container has no `PODIUM_BUILD`.
- **The nightly's reporter archives carry the dev stamp**, so a nightly reporter names its commit and is not mistaken for the
  release of the same number. The zip script still refuses a stamped folder without `--dev-stamped`, `release.yml` does not pass
  it, and the tracked `dist/` never holds a stamp.

## Why

- A build that carries the release it precedes needs no inference anywhere: not in the brain, not in the console, not by a person
  reading a bug report.
- The server's line is then its own version, the same in a nightly's source tarball, an end-to-end image and `npm run dev`, none of
  which knows a commit.
- Order by position keeps a major step honest: after 1.9 comes whatever the list says comes next.
- A cherry-picked hotfix would bring its patch number into files that already carry the next version. A merge also leaves one
  history, so the next release PR does not meet the same change twice.

## Alternatives

- **Tell a development build by its hash and count it as the next listed release**, with the unreleased line listed ahead of the
  version. Rejected: a rule to infer what the version could say, a list entry that someone has to add and remove around each
  release with its own CI check, and a hand-made hash that moves a reporter up a line.
- **Each build declares its release line in a new report field.** Rejected: a protocol change in the server and every reporter, and
  a second number to keep true by hand.
- **Commit `-dev` versions** (`1.8.0-dev`). Rejected: every reader of a version, from the compatibility range to the plugin
  manifests, would have to understand a suffix, and release-prep would be back to editing every versioned file.

## Cost

- The number on `development` is a guess until release-prep. Renaming it to a major or a patch leaves builds made before the rename
  outside the list, or ahead of it.
- From the start of a cycle, a reporter of the last release shows `update available` against a development server, and a
  development server shows no update notice for the release it precedes.
- A development build and the release of the same number differ only by the build hash. The label shown for them is not changed
  here.
- Between releases the tracked `dist/` carries an older number than the source beside it.
- A hotfix needs a second PR that must not be squashed.
