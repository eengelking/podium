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
- **The label is put together where it is shown** (phase 2 of #1394, approved in `mockup/podium-version-label.html`). Committed files and the wire's
  `version` stay a plain `X.Y.Z`. One function, `versionLabel(version, build, nightly)` in `plugin/core/versionLabel.ts`, makes `1.8.0` for a release,
  `1.8.0-dev+a1b2c3d4` for a development build (`.dirty` after the commit for local edits) and `1.8.0-nightly.20261201+a1b2c3d4` for a nightly. A new field
  `nightly` (a real `YYYYMMDD`) travels beside `build`, from the stamp of the nightly's reporter archives (`--nightly` of `plugin-build.mjs`) and from
  `nightly.json` in the nightly's source tarball, which `podiumctl build` records in `server/build.json`. The nightly workflow appends that file to the tar before it
  compresses it, which works with any git; `git archive --add-virtual-file` would need git 2.42, and the runner's git is not pinned. The server stores the build
  and the day on the reporter's row (and the day on the session), in every storage adapter, so Admin > Reporters and My reporters can label each reporter. The footers, Admin > About, the session page, the reporter lists, the notes that name a reporter, the status line, `/podium` of both harnesses and the messages of `podiumctl build`, `backup` and `restore` all show that label (phase 2, `mockup/podium-version-label.html`, approved 2026-12-01); the card chip, the compatibility ranges and the release an update notice offers stay plain numbers. podiumctl keeps its own copy of the function, since it has no dependencies, and a test holds it to the same answers.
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
- A development build and the release of the same number differ only by the build hash in the build field. The label tells them apart, from the
  displays that adopt it (the console's displays are the second half of #1394).
- Between releases the tracked `dist/` carries an older number than the source beside it.
- A hotfix needs a second PR that must not be squashed.

<!-- nav:start -->
---

Previous: [83. The brain's console, as settled with the mockups](83-the-brains-console-as-settled-with-the-mockups.md) · Up: [Decisions](README.md) · Next: [85. Settings-hook ingest uses the reporter port with a certificate, and a command that renews it (#686)](85-settings-hook-ingest-uses-the-reporter-port-with-a-certificate-and-a-command-that-renews-it.md)
<!-- nav:end -->
