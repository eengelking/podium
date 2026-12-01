---
title: "84. Settings-hook ingest uses the reporter port with a certificate, and a command that renews it (#686)"
description: "Proposed: POST /api/fleet/hook takes only a certificate on the reporter port once the token over HTTP goes, and a small command makes the call and renews."
group: "Project internals"
number: 84
date: "2026-12-01"
status: "proposed"
order: 84
---

# 84. Settings-hook ingest uses the reporter port with a certificate, and a command that renews it (#686)

*Proposed, not decided. This is the recommendation from the research on #686, written down so the maintainer can accept, change or
reject it on #683. It amends 5 and builds on 42 if accepted. Until then 5 and 42 stand and nothing here is in effect.*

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
  file), posts the event over mutual TLS, renews the certificate when 30 days are left, and always exits 0. Where the command
  lives (a `podiumctl` verb or a script in the reporter archive) is settled in its own issue.
- **The config file lists the person's certificate first.** The reader parses by role and not by position (SPEC 5.9), so this
  changes nothing for the reporter, and a plain `curl --cert F --cacert F` then works for a one-off call.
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
- **Remove hook ingest.** The cheapest. It loses the "no mod, no restart" beat and any use nobody has told the repo about. It is
  the fallback if the maintainer says no one runs it.
- **Claude Code's `http` hook type.** Cannot present a client certificate.

## Cost

- A command to build, test on every platform the reporter supports, and keep working with the reporter's config rules.
- The command needs `node`, as the mod's helper does, so a machine without `node` cannot report this way.
- A hook-only person needs a reporter config like anyone else. From the release that removes the token, the one-line `curl` in
  the docs stops working.
- Hook-only sessions still carry the reduced display and the 10-minute stale window (5).

<!-- nav:start -->
---

Previous: [83. The brain's console, as settled with the mockups](83-the-brains-console-as-settled-with-the-mockups.md) · Up: [Decisions](README.md)
<!-- nav:end -->
