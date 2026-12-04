---
title: "87. TLS is always on, with no way to turn it off, and the server does not start without it (#683)"
description: "PODIUM_TLS and --tls are removed, a reporter has no HTTP path, and a server that cannot make its certificates exits instead of running on HTTP."
group: "Project internals"
number: 87
date: "2026-12-02"
status: "accepted"
order: 87
---

# 87. TLS is always on, with no way to turn it off, and the server does not start without it (#683)

*Decided by the maintainer on 2026-12-02, while #683 was being built. It amends 86, and 42 as 86 amended it. It finishes what #683 set
out to do: a reporter connects with its certificate and nothing else.*

## Context

86 made TLS the default and kept `PODIUM_TLS=off` as the way out, with the server running on HTTP alone when it could not make its
certificates. #683 removes the reporter token over plain HTTP. With TLS off and sign-in on, that leaves a reporter no way in at all, so an
option to turn TLS off could only produce a server nothing can report to, and a server that fell back to HTTP when OpenSSL was missing
produced the same state without anyone choosing it.

## Decision

- **TLS is always on.** `PODIUM_TLS`, `podiumctl start --tls`, `--tls=off` and `podiumctl config set PODIUM_TLS` are gone. The server
  does not read `PODIUM_TLS`, and `podiumctl` passes none; one left in an old `config.env` is not read, `podiumctl` says once that it is
  no longer used, and `podiumctl config unset PODIUM_TLS` removes it. `podiumctl` always publishes the reporter port and mounts the CA
  folder.
- **The server does not start without it.** It makes its CA and serving certificate, and opens the reporter port, before the console's
  HTTP listener opens. If it cannot (OpenSSL is not installed, the CA folder cannot be written, a certificate cannot be read, the port
  is bad or taken) it logs an error with a stable code and the cause, and exits with status 1. A missing OpenSSL is `tls.openssl_missing`,
  with how to install it. The others are `tls.failed`, with a `code` of `TLS_CERTIFICATE`, `TLS_PORT` or `TLS_LISTEN`. The console does not
  come up on HTTP. `podiumctl start` shows that line, and `podiumctl status` shows it as `problem:` while the server is stopped.
- **There is no loopback exception, and no setting that allows a reporter over HTTP.** On a server with sign-in the HTTP listener refuses
  the reporter routes from every address. The Admin setting `tls.allowReportersOverHttp`, and the first-run decision that seeded it,
  are removed. Where 86 says an install that already has reporters keeps working by seeding that setting on, that is no longer so: its
  reporters need a config from the Admin, as the refusal tells them.
- **A server with sign-in off is not changed.** It has no identity to prove and takes reports as before; its reporter, with no config,
  sends nothing to a server that needs one.

## Why

- A server that runs without TLS is a server no reporter can use, so running is not a safer state than stopping. It is the same state
  with the reason hidden in a log. Stopping puts the reason where the person is looking, at start.
- A setting to turn off the one connection a reporter has is a setting that breaks the product.
- One path for a reporter is easier to secure and to explain than a path that depends on a flag and on whether OpenSSL was there.

## Alternatives

- **Keep the opt-out and the HTTP fallback (86).** Rejected: with the token gone, both lead to a server that cannot be reported to.
- **Start on HTTP when the certificate cannot be made, and say so on the Admin page and in `podiumctl status`.** Considered first, as the
  reading of "simply be on". Rejected by the maintainer: a Podium that is up without TLS is not what was decided.
- **A loopback exception.** Rejected again, as in 85 and 86: a container's published port arrives from the container network, and
  anything on the machine can reach loopback.

## Cost

- OpenSSL has to be on any machine that runs the server directly (the container image has it), and a CA folder that cannot be written
  stops the server where 86 let it run.
- Someone who ran with `PODIUM_TLS=off` has to start with TLS on, a free reporter port (`PODIUM_TLS_PORT`) and a config for each
  person. Scripts that start a throwaway server give it a port of its own.
- A server that is down because of OpenSSL takes the console down with it. The log line, `podiumctl start` and `podiumctl status`
  name the cause so that it is quick to fix.

<!-- nav:start -->
---

Previous: [86. TLS is on by default, and the Admin makes each person a certificate (#684)](86-tls-is-on-by-default-and-the-admin-makes-each-person-a-certificate.md) · Up: [Decisions](README.md) · Next: [88. An Admin group has a private channel, and an Admin reads it only by name and with every member told (#1391)](88-an-admin-group-has-a-private-channel-that-an-admin-reads-only-by-name-and-with-every-member-told.md)
<!-- nav:end -->
