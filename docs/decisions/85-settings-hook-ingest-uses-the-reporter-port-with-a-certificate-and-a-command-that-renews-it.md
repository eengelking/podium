---
title: "85. Settings-hook ingest uses the reporter port with a certificate, and a command that renews it (#686)"
description: "POST /api/fleet/hook takes only a certificate on the reporter port once the token over HTTP goes, and a small command makes the call and renews."
group: "Project internals"
number: 85
date: "2026-12-01"
status: "accepted"
order: 85
---

# 85. Settings-hook ingest uses the reporter port with a certificate, and a command that renews it (#686)

*Since done: 87 (#683) removed the token over HTTP.*

*Decided by the maintainer on 2026-12-01, from the research on #686 (option 1 there). It amends 5 and builds on 42. The command it
describes is built (`docs/downloads/podium-hook.mjs`); the server stops taking the token on the hook route in the release that removes
the token over HTTP (#683).*

## Context

`POST /api/fleet/hook` takes Claude Code's settings hooks for sessions that never loaded the mod (5). The documented hook is a
`curl` to `http://127.0.0.1:4317` and, when the server has a token, an `X-Podium-Token` header. #683 deprecates the reporter token
over plain HTTP, removes it in 1.8, and decided there is no loopback exception. The hook route is a reporter route
(`plugin/core/tls/routes.mjs`), so that removal reaches it, and a mod-less session has no helper and no one to renew the 90-day
certificate. #683 handed the question to #686.

What the research found, on a throwaway server with TLS on:

- The route already works on the reporter port with a certificate and maps the call to the person in it.
- `curl` reaches it with the person's certificate, key and CA, but not with the config file as it is written. The file puts the CA
  first, `curl` takes the first certificate as the client certificate, and the key then does not match. The same file with the
  person's certificate first works with one `--cert F --cacert F`.
- A renewal needs only `curl`, `openssl` and a JSON encoder, so no Node helper is strictly required. It is not a one-liner.
- Claude Code's `http` hook type has no client certificate, CA or mutual TLS option, so it cannot reach the reporter port.
- Nothing in the repo calls the route except the documented snippet and the optional third beat of the demo, and the snippet
  hard-codes loopback.

## Decision

- **The route stays and takes a certificate only.** From the release that removes the token, `POST /api/fleet/hook` is answered
  on the reporter port to a valid client certificate and nowhere else. The HTTP port refuses it like every other reporter route,
  loopback included. The route takes no token and no new credential, and the certificate lifetime does not change.
- **A command makes the call.** A small command, built on `plugin/core/tls/client.mjs`, is the hook's `command`. It reads the
  event from stdin, finds the person's config the way the reporter does (`PODIUM_REPORTER_CONFIG`, the context, then the newest
  file), posts the event over mutual TLS, renews the certificate when 30 days are left, and always exits 0. It is one
  file with no install, `docs/downloads/podium-hook.mjs`, built from `plugin/core/tls/` by `scripts/build-podium-hook.mjs`, and a test
  fails when the file differs from its source. The docs site serves it. The whole command keeps to 3 seconds, because a synchronous
  hook holds the person's turn. It writes a problem on stderr, which Claude Code shows only in verbose mode or the transcript for a
  hook that exits 0, so the end of a hook-only certificate is not announced anywhere: the session stops appearing on the wall.
- **The config file does not change.** It still lists the CA first. A plain `curl --cert F --cacert F` with it fails (macOS `curl`
  exits 58, because it takes the first certificate as the client certificate), so `docs/REPORTER.md` says that and shows the form
  that works, with the file split by role. The research had suggested putting the person's certificate first; the maintainer decided
  against changing the format.
- **The docs' snippet is replaced** by the command, and no doc shows a token in a hook.

## Why

- It is the one option that keeps the deprecation whole. A token kept for hooks, on loopback or everywhere, leaves the path 683 is
  removing, and the loopback form does not hold: a container's published port makes a same-host caller arrive from the container
  network, and anything else on the machine can reach loopback.
- The renewal gap is real but small. The renewal route accepts a key and returns a certificate, and the client code to do it
  already exists and is shared with OpenCode.
- It is cheap to leave out what has no users in the repo: nothing in the code depends on the route, so the work is the command and
  the docs, not a change to the server.

## Alternatives

- **Keep the token for hooks on loopback only.** Rejected: it contradicts the no-loopback-exception decision on #683, fails in
  container mode, and any local user can send to loopback.
- **Keep the token for hooks everywhere.** Rejected: it leaves a token over plain HTTP for good, the thing 683 removes.
- **Plain `curl` with the config file and no wrapper.** Rejected as the main path: the file name carries an epoch, the certificate
  lapses after 90 days with nothing to renew it, and the expiry would be silent because the hook swallows errors.
- **A longer lifetime or a non-expiring credential for hook-only people.** Rejected: the lifetime is one setting for everyone
  (30 to 365 days), and a credential that never expires is a token by another name.
- **Remove hook ingest.** The cheapest. It loses the "no mod, no restart" beat and any use nobody has told the repo about. Not
  chosen.
- **Claude Code's `http` hook type.** Cannot present a client certificate.

## Cost

- A command to build, test on every platform the reporter supports, and keep working with the reporter's config rules.
- The command needs `node`, as the mod's helper does, so a machine without `node` cannot report this way.
- A hook-only person needs a reporter config like anyone else. From the release that removes the token, the one-line `curl` in
  the docs stops working.
- Hook-only sessions still carry the reduced display and the 10-minute stale window (5).

<!-- nav:start -->
---

Previous: [84. A version is set when its release cycle starts](84-a-version-is-set-when-its-release-cycle-starts.md) · Up: [Decisions](README.md) · Next: [86. TLS is on by default, and the Admin makes each person a certificate (#684)](86-tls-is-on-by-default-and-the-admin-makes-each-person-a-certificate.md)
<!-- nav:end -->
