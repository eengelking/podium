---
title: "84. A development build is told by its hash and counts as the next listed release"
description: "The brain's window reads an ordered list of releases. A reporter that sends a commit hash counts as the line after its version's, so nightlies stamp theirs."
group: "Project internals"
number: 84
date: "2026-12-01"
status: "accepted"
order: 84
---

# 84. A development build is told by its hash and counts as the next listed release

*Builds on 82 and 83 (the brain's version window). Amends 56 and 60 for the nightly's archives (#983). The rules are in SPEC 13.7.*

## Context

SPEC 13.7 says a development or nightly build counts as the release it precedes, and nothing in a report said which release that
is. Every versioned file on `development` carries the last release's number, so a build of the 1.8 work calls itself 1.7.2. The
nightly's reporter archives were built without a stamp, so they looked like that release exactly.

## Decision

- The server holds the release lines (major.minor) in order, in `server/src/fleet/releaseLines.ts`. The list starts at 1.7 and its
  last entry is the server's own line, which on `development` may be the next, unreleased one. The floor, 1.8, is its own constant.
- A reporter that sends a build (a commit hash, `-dirty` included) counts as the line listed after its version's line, or as its
  own line when none is. Without a build it is its own line. The report gains no field.
- The nightly builds both reporters with the dev stamp and zips them with `--dev-stamped`, so they send a hash. This is a narrow
  exception to #983: the zip script still refuses a stamped folder without that flag, `release.yml` does not pass it, and the
  tracked `dist/` never holds a stamp.
- The next line is listed when its milestone's closing issues are filed, or after the release before it when the milestone was made
  ahead. Release-prep confirms it, or removes it to cut a patch. CI refuses a PR into `main` whose list does not end at its version.

## Why

- A development reporter and the server of the same commit must work together before the release exists, and the hash is the one
  thing a report already carries that says "not the release".
- The server's line cannot come from its own build: a nightly's source tarball, the end-to-end image and `npm run dev` have none.
  The list's last entry is the same in all of them.
- Order by position keeps a major step honest: after 1.9 comes whatever the list says comes next.

## Alternatives

- **Each build declares its release line in a new report field.** Rejected: a protocol change in the server and every reporter, a
  second number to keep true by hand, and a claim the server cannot check any better than the hash.
- **Leave a nightly unsupported.** Rejected: testers run nightlies to try what is coming, the brain included.
- **Bump the version when a milestone starts.** Rejected: feature work never touches versions (DECISIONS 60, #983).

## Cost

- After a release and before the next line is listed, a development build counts as that release.
- A hand-made hash in a report moves a reporter up one line. The window is a compatibility check, not a security one: who may call
  is decided by the certificate (SPEC 13.7).
- A nightly reporter now shows `dev: <hash>` on its status line and on the wall.
- One more list to keep, which a test and a CI check hold only partly: nothing fails when a next line is added late.

<!-- nav:start -->
---

Previous: [83. The brain's console, as settled with the mockups](83-the-brains-console-as-settled-with-the-mockups.md) · Up: [Decisions](README.md)
<!-- nav:end -->
