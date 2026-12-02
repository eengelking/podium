---
title: "86. TLS is on by default, and the Admin makes each person a certificate (#684)"
description: "Podium starts its reporter port with TLS unless PODIUM_TLS=off, and no one is made for the person: the Admin creates the person and their certificate."
group: "Project internals"
number: 86
date: "2026-12-01"
status: "accepted"
order: 86
---

# 86. TLS is on by default, and the Admin makes each person a certificate (#684)

*Decided by the maintainer on 2026-11-29 (TLS on by default, no token on loopback or anywhere) and 2026-12-01 (no first person is made
for anyone; the default Admin does not report). It builds on 42, 83 and 85, and carries out the first half of the migration that #683
ends. The removal of the token itself, and the marks that show a token reporter, belong to #683.*

## Context

42 made TLS an opt-in: a person turned it on, and until then a fresh install was plain HTTP on loopback with a token. #683 deprecates
the reporter token over plain HTTP in 1.5 and removes it in 1.8, and decided there is no loopback exception (85 follows from that). For
the removal to be safe, the certificate has to be the normal path, and a person on a token needs a short way onto it.

Two questions stood in the way. Whether TLS starts by default, and who the first reporter belongs to on a fresh install. The first
draft of #684 said "the first person's reporter config is created and installed for them". That would have made a person out of
nothing: Podium does not know the name of the person who will run Claude Code, and the default Admin (the admin secret) is a way in
for setting up and a backup, not a person who reports.

## Decision

- **TLS is on unless `PODIUM_TLS=off`.** The server starts the reporter port, made its own CA on first start (42), without any setting.
  `podiumctl` does the same in container and standalone modes. If TLS cannot start (OpenSSL is not installed, the port is taken), the
  server logs `tls.failed` with the reason and HTTP keeps working, as it did when TLS was opt-in; nothing stops the console from
  coming up.
- **No person is made automatically.** The default Admin creates a person, the person's console token and the person's reporter
  config on Admin > People, and gives them to that person (the config is shown once, 42). The Admin secret is not used with
  `podium-reporter`.
- **An install that already has reporters keeps working.** The first time TLS runs on such an install, `tls.allowReportersOverHttp`
  is seeded on, so no session is lost, and the Admin or the person turns it off after the reporters have moved. A fresh install seeds
  it off: there is nothing to keep.
- **One person, several machines.** Reissuing a config revokes the earlier certificate, so a second machine is either the same
  config file copied to it, or its own certificate: the Admin issues one per machine, and each stays valid until it expires or is
  revoked.
- **The server remembers a refused token reporter.** A request over HTTP that carries a person's token and is refused because
  reporters over HTTP are off is recorded for that person (the token's key id decides who; the token is never stored), with its source
  address, the machine name when a reporter of that person has reported from the same address, a count and the first and last time.
  The record goes when the same person's reporter next reports with a certificate from that address or machine, and 30 days after
  the last refusal. Only the person reads it (the page that shows it is My reporters, 13.8); there is no Admin read of it, so it needs
  no Admin-read notice.
- **A reporter row says how it connected.** Each row keeps `certificate` or `token`, the latest report deciding, readable by its
  owner and by `podiumctl status`. A row stored before this holds none until the reporter reports again.

## Why

- A certificate is the only way a reporter is authenticated that cannot be replayed by someone who watches the network, and it is the
  only way left once the token over HTTP is removed. Leaving it opt-in makes every install do the migration by hand at the moment
  the deprecation ends.
- Not making a person automatically keeps a name Podium invented out of the people list, the Admin log and the wall, and keeps the
  Admin secret, which can do everything, off the machines that run sessions.
- The failure of TLS to start leaves HTTP working because stopping the server for a missing tool would be a worse state than the
  one before this change.
- A person whose reporter was refused should not have to find the cause in a log: the refusal is the one moment Podium knows that
  a working reporter now needs a config.

## Alternatives

- **TLS stays opt-in.** Rejected: the removal in 1.8 would then arrive with no one on a certificate.
- **A loopback exception for the token.** Rejected on #683: in a container the published port arrives from the container network,
  and anything on the machine can reach loopback.
- **Refuse reporters until one is configured.** Rejected: a fresh install would show nothing and say nothing; the Admin creating a
  person and a config is the step that is needed, and the empty People list already says so.
- **Make a first person at first start, named after the operating system user, and install their config.** Rejected by the
  maintainer: Podium would be guessing who the person is, and installing a credential into a home folder from a server is the
  reverse of how the config travels (shown once, handed over by the Admin).

## Cost

- OpenSSL has to be on the machine that runs the server (the container image has it). Without it the reporter port is not started and
  reporters can only use HTTP until it is installed.
- Podium holds a CA key, which has to be on a volume and backed up (42, 580). Losing it means every config is reissued. The server
  warns at start when the folder would not survive its container, and now does so without `PODIUM_TLS` being set.
- A private key is shown once. A person who loses their config needs it reissued, which revokes the earlier certificate.
- A person with several machines copies the file or has one certificate per machine, and a reissue for one machine ends the others'
  unless they were issued separately.
- A new table (`reporter_refusals`) and a column (`reporters.credential_kind`) in every storage adapter.
