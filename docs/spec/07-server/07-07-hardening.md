---
title: "7.7 Hardening"
description: "Binding, tokens, TLS and the other protections the server must apply."
group: "Reference"
section: "7.7"
order: 7
---

# 7.7 Hardening

## Binding and the token

- Bind `127.0.0.1` by default. The container image listens on `0.0.0.0` inside the container, and `podiumctl`
  publishes it on the host's `127.0.0.1` ([4.4](../04-architecture.md#44-packaging-running-and-distribution)).
- If `PODIUM_TOKEN` is set, `POST /report` and `POST /hook` (and the other reporter routes) require a client certificate on the reporter port,
  and no token or admin secret is a reporter credential (#683); `DELETE` requires `X-Podium-Token`. Reads and the
  `drop` route stay open on localhost, except the reads that need a sign-in as the session's owner or an Admin: a file's diff, an agent's full text and live activity, stored activity, recordings, Chat and memories ([13.3](../13-the-brain/13-03-who-can-read-and-write.md)).
- Over plain HTTP, tokens and the admin secret travel in a header, so a server reachable over a network needs
  a trusted network or a TLS proxy. Built-in TLS is always on (DECISIONS 87): the server opens a second port for reporters, which needs a
  client certificate, and a reporter with a certificate sends no token (*Built-in TLS*, below). That is the only connection for a reporter. The console stays on
  plain HTTP; a reporter route on plain HTTP is refused, loopback included, and the token-over-HTTP path ended in 1.8 ([Deprecations](../../DEPRECATIONS.md#reporter-tokens-over-plain-http)). Podium does not serve HTTPS to browsers;
  a person who wants it puts a proxy in front (#305).

## Built-in TLS (#577)

Designed in DECISIONS 42, on #323 and #577. Podium makes its own CA, signs a serving certificate, and gives each
person a client certificate in one generated config file ([5.9](../05-mod-api/05-09-mod-configuration-userconfig.md)), the way
`kubeadm` and `kubectl` do. A person's machine trusts nothing new and installs nothing. The certificates are for
`podium-reporter` only: the TLS port serves no console and no browser (#665).

**Enabling.** TLS is always on (DECISIONS 87, #683; it was on by default in DECISIONS 86 and opt-in in DECISIONS 42), and there is no
setting that turns it off. The first start creates a CA and a serving certificate when none exist. A CA that exists is never overwritten.
A missing or unreadable key, OpenSSL not installed, a CA folder that cannot be written or a port that cannot be opened stops the server:
it logs an error with a stable `code` and the cause (`tls.openssl_missing`, with how to install OpenSSL, or `tls.failed` with `TLS_CERTIFICATE`,
`TLS_PORT` or `TLS_LISTEN`), exits with status 1 and does not open the console on HTTP, so a Podium is never up without TLS. A `PODIUM_TLS` set
in the environment is not read. No person is made for the Admin: the Admin creates
each person and their reporter config, and the default Admin (the admin secret) does not use `podium-reporter`. A person has one live certificate, so
a second machine uses the same file and a reissue revokes the earlier certificate on all of them.

**Ports.** HTTP keeps `4317` and serves the console and Admin, and refuses reporter routes. The reporter port is
`4318`, changed with `PODIUM_TLS_PORT`, and is HTTPS with mutual TLS. `podiumctl` publishes both and the
Containerfile exposes both. The port a reporter config names is the one people reach, `PODIUM_TLS_PUBLIC_PORT` when it
is set and the listening port otherwise; `podiumctl` sets it in container mode to the host's `PODIUM_TLS_PORT`, since
the server listens on 4318 inside (#649). A value that is not a port is ignored. The reporter port serves only the
routes a reporter calls (`POST /api/fleet/report` and `/hook`, the peers, asks, diffs, deliveries, Chat channel and conversation, recording and brain routes
under a session, and `POST /api/reporter/renew`); any other path on it is a `404` and the console is not reachable there. The Host check
applies to both ports (DECISIONS 33).

**Keys and certificates.** The CA, the serving certificate and every person's certificate use EC P-256 keys, made
with `openssl` (called with `execFile`, no shell).

| Certificate | Lifetime | Names and subject |
|---|---|---|
| CA | 10 years, fixed at creation | `CA:TRUE`, `keyCertSign`, with SKID and AKID. |
| Serving | 1 year (`tls.serving.lifetimeDays`) | `serverAuth`. Names are `localhost`, `127.0.0.1`, the bind address and `PODIUM_ALLOWED_HOSTS`. |
| Person | 90 days (`tls.reporter.lifetimeDays`) | `clientAuth`. Subject `CN=pdm_<key id>, O=podium`. A name never goes into the subject. |

**Storage.** In `/data/tls` (`data/tls` in standalone mode): `ca.crt`, `ca.key`, `serving.crt`, `serving.key` and
`previous/` (the last 3 replaced serving certificates). Every key is mode 0600 and the directory 0700. `/data` is
durable, so a restart or a rebuild keeps the CA. Person certificates are in a table of the main database (every adapter) with
`fingerprint_sha256` (unique), `serial`, `issuer_fingerprint`, `person_id`, `not_before`, `not_after`,
`issued_at`, `revoked_at` and `reason`. The CA's and the serving certificate's dates and fingerprint are in a
small metadata table or in settings rows. Podium keeps only a person's certificate, never their key.

**Serving certificate renewal.** It is always automatic, with no setting to turn it off. It renews at start and `tls.serving.renewBeforeDays` before expiry, with the same
names and the same CA, and is swapped in with `setSecureContext` without a restart (an open connection keeps the
old one, a new connection gets the new one). The replaced certificate goes to `previous/`. A failure is logged,
retried daily and shown to the Admin. An Admin can renew now, which also re-issues for a changed bind address or
`PODIUM_ALLOWED_HOSTS`.

**Settings.** Changed in Admin > Server > Certificates ([7.1](07-01-endpoints.md#certificate-routes-577)). Each change is written to
the Admin log.

| Key | Default | Range |
|---|---|---|
| `tls.serving.lifetimeDays` | 365 | 30 to 825 |
| `tls.serving.renewBeforeDays` | 30 | 7 to 90 |
| `tls.reporter.lifetimeDays` | 90 | 30 to 365 |
| `tls.header.countdown` | true | on or off |

`tls.header.countdown` hides only the healthy countdown in the header pill. The pill is blue at 30 days or fewer,
orange at 10, red at 5, and reads "Certificate expired" after that. It tracks the CA and the serving certificate,
whichever expires first, and never a person's certificate. A failed renewal and an expired certificate always show.

**Reporters over HTTP (removed in 1.8, #683).** The setting `tls.allowReportersOverHttp` and the exception for loopback are gone
([Deprecations](../../DEPRECATIONS.md#reporter-tokens-over-plain-http)); `PUT /certificates` with that key answers `unknown setting`. The HTTP port (4317)
refuses every reporter route with no exception, so reporters must use the reporter port (4318) with a reporter config, and a route
that is answered on the reporter port needs a client certificate that is a live person's, with no token and no admin secret as a substitute.
A server with sign-in off has no identity to prove and takes reports as before, but a real reporter sends nothing without
a reporter config, which such a server cannot make, so only the simulator reports to it. The console stays on HTTP so an Admin can always sign in,
and the Administrators group always keeps a member, so a server whose certificate expired can be recovered.

When the HTTP gate refuses a request that carries a live person's own token, the server notes the refusal for that person and source address (at most one write per 30 seconds for each, and never the token itself). The note is kept 30 days after the last refusal and is cleared when that reporter reports with a certificate. It is shown to that person only, in My reporters (`GET /api/fleet/respond/peers/refused`, owner-only), and no Admin route reads it (DECISIONS 86, #684). How it works is in [Built-in TLS](../../architecture/02-components/14-built-in-tls.md).

**Mapping a certificate to a person.** The reporter port runs `https.createServer` with `requestCert: true`,
`rejectUnauthorized: true` and `ca` set to the Podium CA(s), so Node drops a client without a valid certificate in the
handshake. `ca` matters: without it Node verifies against the public roots. Nothing in Podium sets
`rejectUnauthorized: false`, so a safety check does not rest on application code (#665). A certificate that passed the
handshake is looked up by SHA-256 fingerprint, never by subject or serial, and its revocation and issuer are checked
on every request. Extended key usage is enforced both ways.

**Revocation.** An Admin can revoke a person's certificate, their token, or both (Revoke all). Revoking only the
certificate stops the reporter and leaves the token and the console sign-in. Revoking the token also revokes the
certificate, so a person who is cut off cannot go on with the other credential; Revoke all is the same action
by name, and a reissue (or a token rotation followed by one) gives the person a way back. Revoke token and Revoke
all are refused (`400`) for the last active member of Administrators, as Delete and removing them from the group
are, and the message says to add another person to it first; the admin secret still signs in to Admin either way. Revoking only the certificate
is not guarded, since the console sign-in does not use it. The server checks the fingerprint's revocation and
issuer on **every request**, or destroys the open sockets when a certificate is revoked or a CA retired, because a
keep-alive connection stays authorized after the client `ca` list is narrowed.

**CA rotation.** Planned rotation has an overlap. The server makes a new CA, signs a cross certificate for it with
the old one (`CA:TRUE`, `keyCertSign`, SKID and AKID, no `pathlen:0`, a lifetime of 120 days that ends the overlap: a
reporter's 90-day certificate and a margin), and presents `[new leaf, cross certificate]` in that order, leaving the
cross certificate out once it has expired. A CA is made with `pathlen:1`, because OpenSSL refuses the chain `[leaf, cross]`
under a root with `pathlen:0`; a CA made before that (`pathlen:0`) cannot take a planned rotation and is refused with
a message that points to **Rotate CA and end the overlap now**. `GET /api/admin/certificates` says so in `canOverlap`
(false for such a CA), and the page then shows why before the Admin presses anything: the confirmation explains that the
CA cannot be rotated with an overlap, **Rotate CA** is disabled with that reason as its description, and only **Rotate CA
and end the overlap now** is open. The cutover makes a `pathlen:1` CA, so the next rotation can be planned (#638). A new CA's subject is `CN=Podium CA <date>`, so two
CAs in one overlap can be told apart. Only one overlap is open at a time. The old CA's key is not kept: the planned
rotation replaces `ca.key` and nothing is signed with the old key afterwards. The listener, the serving renewer, the
check on each request and the CA(s) in a new config all read one list of trusted CAs, so they cannot disagree. It trusts both CAs for client certificates until the cross certificate expires (its 120 days end the overlap by themselves) or the Admin retires the old CA, whichever comes first, and the new CA
reaches reporters in the renewal response ([6](../06-reporter-protocol/06-08-version-compatibility.md#authenticating-by-certificate-577)). The Admin retires the old CA
when none are left; the page counts the reporters still on it (each person once, by their newest live certificate), and
retiring refuses them at once and closes the open connections that came in on a certificate the old CA signed. After a leaked CA key there is no overlap (**Rotate CA and end the overlap now**): a hard cutover, no
in-band delivery, and every reporter needs a reissued config; every open connection that held a client certificate is
closed. A reporter asleep past both the cross certificate and
its own certificate's end needs a reissue.

**Failure behavior** (written from #577, pending the maintainer's confirmation in the review of #578).

- *The reporter* says what is wrong in the status line and in `/podium`, never a bare "offline", for each of:
  no `node`; no config file; a config file that is group- or world-readable; an expired certificate (it says it
  expired on a named date and that an Admin must generate a new config, from the certificate's `notAfter` and the
  machine's clock, with no connection attempt); a revoked certificate; a name in the
  file that does not match the session's; an unreachable server (it retries as today); a server certificate that
  is expired, not for this name or not signed by the CA in the file; and a skewed clock. When a server certificate
  looks expired or not yet valid, the status line is `check the clock` if the server's time is unknown (the handshake
  failed before any reply) or differs from the machine's by more than 5 minutes, and it shows this machine's date (and
  the server's, from the `Date` header of its last reply, when known). It does not claim the clock is certainly wrong. A
  server time within 5 minutes of the machine's leaves the message that the server certificate expired (#650). It never
  sends a credential over `http://` when the URL was `https://`, and never falls back to HTTP unasked. Wording follows
  `docs/standards/voice.html`.
- *The helper* returns a structured error and aborts the response on a mid-body upstream error ([5.9](../05-mod-api/05-09-mod-configuration-userconfig.md)).
- *The server* logs `tls.*` events (handshake failures, use of a revoked or expired certificate, renewals) and
  writes every rotate, retire, revoke and setting change to the Admin log. The header pill covers the CA and the
  serving certificate. Each person's expiry is shown on Admin > People.

**Threat model** (written from #577, pending the maintainer's confirmation in the review of #578). `.github/SECURITY.md` carries the same list for readers.

- *TLS stops:* passive snooping of tokens, reports and answers; an active man in the middle; a host answering as
  the server (the reporter verifies the CA from its file); replay of captured traffic; a stolen database yielding
  usable reporter credentials (person certificates are public and tokens are hashes); and an expired or revoked
  certificate being used (checked on every request).
- *TLS does not stop:* a compromised machine or a stolen config file (the private key is in it: revoke the
  certificate and keep the file mode 0600); a stolen console token (revoke it); **a stolen `/data/tls`**, which
  holds the CA key and so everything it signs (an emergency rotation, a hard cutover and a reissue, and the folder
  must be backed up and permissioned like a secret); any process running as the same user (it can read the config
  and use the helper's socket).

**Browsers.** Browsers do not use this TLS (#665). The console and Admin are plain HTTP on the console port, with the
name-and-token sign-in, and a person who wants HTTPS for them puts a proxy in front. No browser needs the CA, so the
Certificates page has no Download CA and no browser-trust text.

**Platforms and limits.** The reporter supports macOS, Linux and Windows 11, and the server runs on macOS and Linux ([5.9](../05-mod-api/05-09-mod-configuration-userconfig.md)).
A public certificate authority and ACME are out of scope: a server with a real name can sit behind a TLS proxy
(#305).

## Who a report is from (issue #36)

- `PODIUM_TOKEN` is the *admin secret*. It opens Admin and may `DELETE` a session; it is not a reporter credential (#683).
- A person's token is `pdm_<12 hex key id>_<48 hex secret>` (192 bits of randomness). The server makes it in
  Admin, shows it once and stores only a SHA-256 of it. Random tokens of that length need no slow or keyed
  hash. It signs the person in to the console and is not a reporter credential either.
- A report's sender is the person of the client certificate on the reporter port (*Built-in TLS*, above), and it is
  accepted only when `Report.userName` equals that person's name, compared case-insensitively.
- A hook has no body name, so the certificate alone identifies it.
- With no `PODIUM_TOKEN`, a report with no certificate is accepted with no owner ("Unassigned").
- A session id that already belongs to another owner is refused with `409`.
- Any valid credential may `DELETE` a session, but a person's token only on a session that person owns (`403` for another person's).

## Activity history (#432)

Stored activity is reported text and can hold anything an agent read or ran, so it is one of the reads that are not open (with a file's diff, an agent's full text and its live feed).

- Keeping it needs authentication on. Without a token the server runs the *Not stored* policy and refuses to save
  another.
- Reading it needs a respond session (the same sign-in as the file diff, *Responding* in
  [8.1](../08-ui/08-01-what-the-ui-must-do.md)). The session's owner (the signed-in person whose `people.id` is the session's
  owner id, never matched by name, [DECISIONS 77](../../decisions/77-data-binds-to-a-persons-or-an-agents-id-never-to-a-name.md)) and an Admin can read it. An Admin can read it because the Admin runs the
  server and can already delete it; unlike the file diff, this is not limited to the owner. A session owned by
  `Admin` is read with the admin secret. A session with no owner can be read only by an Admin. Everyone else gets
  `403`, and the live route's `history.canRead` is false for them.
- An Admin never reads it in silence (#1074). When an Admin reads the stored Activity of a session that is not their own
  and has an owner, the read is recorded before the page is sent (a failure to record stops the read), the Admin log
  writes `activity_admin_read` once per reading session, and again for newer entries read after the reading had stopped
  being live (DECISIONS 98), with who, whose, session and loop and never entry text, the
  owner's console shows a red notice under the status band while the Admin reads and a quiet line after, and each of
  the owner's live reporter sessions shows a callout that is never sent to the model.
- Only the Admin changes the policy, previews it, lists what is stored and deletes it, through the Admin API
  ([7.1](07-01-endpoints.md)), which needs the unlocked Admin session. Each change and each delete is written to the
  admin log (`activity_history_changed`, `activity_deleted`), and each purge run that removes something is
  (`activity_purged`), with counts and sizes and never entry text.
- The text is never logged, and a backup of the database folder holds it until a purge or a delete removes it. A
  delete removes it from the database and compacts the file; it does not change copies made earlier.

## Session recording (#353)

A recording is the most Podium keeps of a conversation: whole prompts, file contents, command output and tool results
([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md#session-recording-opt-in-353)). It is one of the reads that are not open, and the only one whose content is written
as it happens.

- **It needs all three yes answers** to capture or store anything: the Admin's `session-recording` flag, a choice by
  the session's owner or an Admin, and the reporter's `sessionRecording` option. With the flag off the server lists
  no loop to record, refuses the mod's route (`403`) and the browser routes (`404`), stops every recording, and keeps
  what is stored until it expires.
- **It needs authentication on.** Without a token the flag cannot be turned on and the server reads it as off, for the
  reason the Activity history gives: nobody could be told apart as the one who may read.
- **A start needs headroom under the disk budget.** Headroom is one full request, 480,000 bytes. A start (`PUT`) is
  refused with `409` when the stored total plus 480,000 bytes is above the budget, because ingest stops a recording at the
  entry that would pass the budget and a recording that starts with less room would stop at its first batch. The error
  reads "the disk budget has no room for a new recording". Deleting a recording makes room.
- **Who may read, choose, stop, delete or open it:** the session's owner and an Admin, by the Activity history's
  rule (a respond session; the signed-in person whose `people.id` is the session's owner id, never matched by name
  (DECISIONS 77); a session owned by `Admin` is read with the admin secret; a session with no owner by an Admin
  only). Everyone else gets `403`. The owner and an Admin are equals here: either can start, stop and delete, and an
  Admin can do it without the owner's knowing, which is why the notice cannot be hidden and the owner's terminal is
  told, by the mod, every time.
- **An Admin's replay is told to the owner (#1075).** An Admin who opens a replay of a session that is not theirs (a
  session owned by `Admin`, or a person's own, is not) is recorded in `chat_admin_reads` under the thread
  `replay:<session id>`: who and when, never any text, one record for all the reads of one Admin less than 30 minutes
  apart, so paging back is the same record; newer entries replayed after the reading had stopped being live make a new one
  (DECISIONS 98). The owner is told in two places and the Admin log keeps `recording_read`. (1)
  The console shows the owner a red notice on the orchestrator page and on the card's recording band while the replay
  is live (30 seconds after the Admin's last read or ping), and a quiet line for each earlier replay, newest first,
  three at most, until the owner has seen it. The red notice has no X (it is shown while the replay is live), and each quiet line has an X that hides it in that browser, and only the owner (an Admin
  only for a session of their own) can use it; the record, the log line and the callout stay. (2) The reporter's
  next report reply carries one content-free callout, `<Admin> (an Admin) is replaying your recorded Podium session
  <name>.`, for the person only and never for the model, even when peer messaging is off. The stream carries only the
  `replay` change counter ([7.6](07-06-sse-stream.md)); the owner's console reads who is replaying from
  `GET /api/fleet/respond/recording-reads` ([7.1](07-01-endpoints.md)).
- **Everyone** who can open the console sees that a session is recorded: the state, who started it, which loops are and
  are not recorded and when it goes (`SessionView.recording`, [7.4](07-04-view-types.md)), and never any content. This is
  not a wall notice and has no way to be closed ([8.1](../08-ui/08-01-what-the-ui-must-do.md#session-recording-353-mockuppodium-recordinghtml)).
- **Only the Admin** changes the retention and the two sizes, lists every recording with its owner, who started it,
  state and size, and stops or deletes any of them, through the Admin API ([7.1](07-01-endpoints.md)).
- **The admin log.** Each of these is written with who did it and the session, never any text:
  `recording_started` (loops, by whom), `recording_stopped`, `recording_deleted` (entries, bytes),
  `recording_limit` (the session or the budget stopped one), `recording_read` (a replay was opened: a read without
  `before`, so paging back does not repeat it), `recording_settings_changed` (the three values before and after) and
  `recording_purged` (a purge run that removed something, with counts and sizes). The flag is `feature_changed`, as for
  every flag.
- The text is never logged, in a line, an error or the admin log. A backup of the database folder holds it until a
  purge or a delete removes it; a delete removes it and compacts the file, and does not change copies made earlier.
- A recording is redacted on the machine before it is sent and the server adds no second pass. Redaction is best
  effort ([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md#session-recording-opt-in-353)), so the User Guide says that a recording can hold a secret.

## File diff (#319)

A file's diff is source code. Reads are open by design, so this is one of the few that are not.

- It needs authentication on, the Admin's `file-diff` flag, and the reporter's `fileDiff` option on the machine.
- It needs a respond session, as responding does (the sign-in to respond, under *Responding* in [8.1](../08-ui/08-01-what-the-ui-must-do.md)). Only the
  session's owner can open a diff: the signed-in person whose `people.id` is the session's owner id, never matched
  by name (DECISIONS 77). An Admin who is not the owner cannot, and neither can a person in Administrators. A
  session owned by `Admin` (reported with the admin secret) can be opened only by a browser signed in with the
  admin secret. A session with no owner has no one who can. Everyone else gets `403`. Opening is kept to the
  owner because a diff is source code and fewer people who can read it means fewer places it can leak.
- Each diff opened is not written to the admin log with its text. The log records only that the diff of a
  path was opened, by whom (`file_diff_opened`: actor, session, path), never the text. A diff loaded ahead
  (#631, `GET …/files/diff?path=…&ahead=1`, refused with `403` unless the reporter sent `fileDiffPreload`)
  is logged when it is loaded as `file_diff_loaded` with the same fields. Opening one that was already loaded
  makes no diff request, so the browser tells the server with `POST …/files/diff/opened`, owner only, which
  writes `file_diff_opened`.
- Signed out, or for a session that is not yours, the Files row shows the counts and no link, with a line
  that says why ([8.1](../08-ui/08-01-what-the-ui-must-do.md)).

## The Admin API (`/api/admin`)

**Sign-in**
- Off (403) when `PODIUM_TOKEN` is empty.
- `POST unlock` takes a name and a token, the same pair as the sign-in to respond (#215): the token of a person
  in the built-in **Administrators** group with that person's name (case-insensitive), or the admin secret with
  the name `Admin`. A missing name or token is a `400`.
- It starts an in-memory session whose id is in an `HttpOnly; SameSite=Strict` cookie scoped to `/api/admin`.
  The session ends after 10 idle minutes, on lock, when another person signs in to the console in that browser (below), and on restart, so rotating
  the admin secret (which needs a restart) ends every session.
- Idle means that no one did anything. What a page asks again by itself (the Reporters list and a reporter's page
  every 10 seconds; About, Data, Stored activity and the recordings table every 30 seconds) carries the header
  `X-Podium-Background`, and such a request is answered like any other but is not activity (#1389). The header can
  only let a session end sooner: it opens nothing and extends nothing, whatever it holds. `GET notice` and the ping
  of open words are not activity either. A click, a change of page, a read or a save is.
- Five wrong names or tokens from one source address lock that source for 15 minutes. A name or token that is
  unknown, mismatched, revoked, rotated away or from a person outside Administrators is refused with the same
  `401 wrong name or token`, never saying which part was wrong, and counts toward the same lockout.

**No second sign-in (#215)**
- `POST unlock/from-respond` (no body) opens a session for a browser whose sign-in to respond (below) is an
  Administrator's, or Admin's with the secret. It is a `401` for anyone else.
- So an Administrator who is signed in to the console opens Admin without typing anything again, including
  after the idle lock. It records the same `unlock` entry and actor.

**An explicit lock holds it shut (#272)**
- `POST lock` also marks that browser's sign-in to respond as held, and `unlock/from-respond` is a `401` for a
  held sign-in. So reloading `#/admin` after Lock Admin shows the name-and-token sign-in while the console
  sign-in itself stands.
- Unlocking with the name and token of the person who is signed in to respond in that browser lifts the hold
  (the idle lock then lets them back in as before). A different Administrator unlocking there does not.
- A new sign-in to respond starts without a hold, and another browser's sign-in is unaffected. The hold lives
  in memory with the sign-in and ends with it.
- The Admin button in the top bar shows only to a browser signed in to respond as an Administrator
  (`GET respond/me` says `admin`), and not on the Admin page itself (`TopBar.tsx`). Signed out or signed in as anyone else, there is no Admin button in the top bar. Anyone else reaches Admin at `#/admin`, which shows the name-and-token
  sign-in.
- Hiding the button is not the check: every Admin route except `GET session` and the two unlocks needs an
  open session.

**Another person signing in ends it (#1547)**
- A successful `POST /respond/sign-in` ends the Admin session the same browser holds, unless it is the same person's, so the newcomer never has the
  powers of the one before. "The same person" is the same `people.id`, never the name. The server does it at the sign-in, so calling the route
  directly changes nothing.
- A session opened with the admin secret has no person. A sign-in with the admin secret keeps it; any person's sign-in ends it, an Administrator's
  too, because they cannot be shown to be whoever typed the secret. The admin secret signing in ends a person's session.
- A sign-out alone ends nothing, so an Administrator who replaces their own token, and with it their own sign-in, keeps the page that shows the new
  one. A sign-out and then another person's sign-in ends it. A sign-in that fails changes nothing.
- The sign-in request does not carry the Admin cookie, which is scoped to `/api/admin`. Each unlock therefore sets a second cookie,
  `podium_admin_ref` (`HttpOnly; SameSite=Strict; Path=/`), holding a separate random value that names the session and opens nothing. Its path is `/`
  because a route matches in any letter case and a cookie path does not. Lock Admin clears it.
- `GET session` for a browser whose session was ended this way answers `unlocked: false` with `ended: "another-sign-in"`.
- It writes no Admin log entry, as no end of an Admin session does; the sign-in is logged as `respond_sign_in`.

**Administrators (#172)**
- Migration 14 creates the group on every server (a group already of that name is adopted). It is named `administrators` since #1504, and is found by its `built_in` flag and never by its name.
- A group's name follows the public channels' naming format (#1504): folded to lowercase, then `^[a-z0-9][a-z0-9-]{0,39}$`, with `general` and `group` refused, and the refusal (`400`) carries the reason a form shows. Group names and public channel names share one list: a name one has is refused to the other (`409`). Changing the built-in group's name is refused in the store.
- It is built in: `DELETE groups/:id` on it is a `400` that says why, and group listings carry `builtIn`.
- The admin secret opens Admin without being a member: it is a credential and not a person, and no person row
  stands for it, so the group may hold no people and nobody can be locked out of Admin.
- A person is in any number of groups (#1390), and is an Administrator when one of them is Administrators and
  their token is not revoked. The last such person cannot be taken out of the group, revoked or deleted
  (`400`, "... Add another person to it first."), and the check and the change are one step.
- A session an administrator opened records who opened it and ends on the next request after they leave the
  group or their token is revoked.
- A membership added or removed is recorded with who did it ([7.2](07-02-database.md#several-groups-per-person-1390))
  and in the admin log, one entry per person and group (`group_member_added`, `group_member_removed`): `<person> added to
  <group>`, `<person> removed from <group>`, and `(when created)` after it. Deleting a
  person writes only `person_deleted` to the admin log; the memberships that end are in the record. Deleting a group writes one entry, `group_deleted`, for the archive and none for each of its people, because nobody is removed (#1433). Deleting a group archives it and its channel under one id (DECISIONS 88, #1486): its memberships and its project assignments stay (its people do not reach its projects while it is archived), and an Admin can unarchive it.
- A revoked person's groups cannot be changed (`400`) until they have a new token.
- A group's name and a machine's name are not a person's content, so these routes tell nobody and
  are not in the Admin read registry. A membership is told: every current member of the group's channel sees the
  change as a line in it and as a notice, and in `podium-reporter` when an Admin made it ([DECISIONS 88](../../decisions/88-an-admin-group-has-a-private-channel-that-an-admin-reads-only-by-name-and-with-every-member-told.md), #1391; the rules are
  under "Group channels" below). This replaces the earlier rule that a membership tells nobody. A person who left is not told of an Admin's read, but a person removed from a group is told of the removal itself, in the lower-right notice and in `podium-reporter` (decided 2026-12-04, #1488).
- The admin log records an `actor` for each entry: the person's name, or `Admin secret`. Entries from before it
  was recorded have none.
- A person's certificate reports as that person, and the owner `Admin` is unchanged.

**Protections**
- Every change needs the header `X-Podium-Admin: 1` and, when an `Origin` is sent, the server's own host. No
  CORS is enabled.
- Every response carries `Cache-Control: no-store`.
- The secret and tokens are never logged, never put in an error, the activity list or the admin log, and never
  stored by the page in `localStorage` or `sessionStorage`.

**The admin log**
- It records unlocks, failed unlocks, lockouts, people, rotations, revocations, group changes, the feature flags (a flag turned on or off, kind `feature_changed`), the wall settings (a notice
  turned on or off, background sessions shown or hidden), the model prices (a price set, a price reset), a
  reporter taken off the list (`reporter_removed`) and the Activity history (#432: a policy saved,
  `activity_history_changed`; entries deleted by the Admin, `activity_deleted`; a purge run that removed
  something, `activity_purged`, one entry per run, with counts and sizes and never text; an Admin's reading of
  another person's stored Activity, `activity_admin_read`, once per reading session and again for newer entries, #1074 and DECISIONS 98) and session recording
  (#353: `recording_started`, `recording_stopped`, `recording_deleted`, `recording_limit`, `recording_read`,
  `recording_settings_changed` and `recording_purged`, never text; [7.7](#session-recording-353)), each with the source
  address.

**Every Admin route**

Paths are under `/api/admin`. Every route needs an open session except `GET /session`, `GET /notice` and the two unlocks, and every change (`POST`, `PUT`,
`DELETE`) needs the header above. The shapes are in [7.1](07-01-endpoints.md#admin-api). A route that writes the admin log
names its kind; `none` means it writes none. A route whose part is off (reporters, messaging, Activity history,
recording) answers `404`.
The brain's Admin routes (`/brain/...`) are listed in [13.11](../13-the-brain/13-11-interfaces.md) and are not in this table.

| Method and path | Purpose | Admin log kind |
|---|---|---|
| `GET /session` | Whether Admin is on and this browser is unlocked, whose session it is (`personId`), with the server's version and build. Open to anyone. | none |
| `GET /notice` | The count the top bar shows an unlocked Admin of features that stopped after a harness update. `{ unlocked: false }` to anyone else. Does not count as activity, so it never holds off the idle lock. | none |
| `POST /unlock` | Sign in with a name and a token. | `unlock`; `unlock_failed` on a wrong pair |
| `POST /unlock/from-respond` | Sign in with no second prompt from a browser signed in to respond as an Administrator. | `unlock` |
| `POST /lock` | End the session and hold this browser's sign-in to respond shut. | none |
| `GET /people` | List people, paged, searched by name, group or machine, and sorted. | none |
| `POST /people` | Add a person, in any number of groups. Answers the token once, and the config file once. | `person_created`; `group_member_added` for each group; `certificate_issued` |
| `POST /people/:id/rotate` | Give the person a new token and end the old one. Answers the new token once. | `token_rotated`; `group_member_added` for each group when it restored a revoked person |
| `POST /people/:id/revoke` | Revoke the person's token, and their certificate with it. Refused for the last Administrator. | `token_revoked`; `group_member_removed` for each group the person is in |
| `POST /people/:id/certificate/reissue` | Issue a new config file, once. Restores a revoked person. | `certificate_issued`; `person_restored` and `group_member_added` for each group when it restored one |
| `POST /people/:id/certificate/revoke` | Revoke only the person's certificate. | `certificate_revoked` |
| `POST /people/:id/revoke-all` | Revoke the certificate and the token. Refused for the last Administrator. | `revoked_all`; `group_member_removed` for each group the person is in |
| `GET /people/:id/certificate.pem` | The person's certificate and the CA, public halves only. | none |
| `POST /people/delete` | Delete 1 to 500 people, all or none (`{ ids }`). Refused for the person who is signed in to Admin. | `person_deleted`, one per person |
| `GET /people/pick` | People to add to one group, found by name. | none |
| `GET /people/:id/groups` | A person's groups, paged, searched and sorted. | none |
| `PUT /people/:id/groups/:groupId` | Add a person to a group. | `group_member_added` |
| `DELETE /people/:id/groups/:groupId` | Remove a person from a group. Refused for the last Administrator. | `group_member_removed` |
| `GET /people/:id/machines` | The machines a person has reported from, with when each was last seen. | none |
| `GET /groups` | List groups, paged and sorted, with their member counts. | none |
| `GET /groups/pick` | Groups to pick, found by name. | none |
| `GET /groups/renamed` | The groups the upgrade renamed to the channel format (#1504), for the notice on Admin > Groups. | none |
| `GET /groups/:id` | One group's counts, for the delete question. | none |
| `GET /groups/:id/members` | A group's members, paged, searched and sorted. | none |
| `POST /groups` | Create a group. | `group_created` |
| `PUT /groups/:id` | Rename a group and its channel (`{ name }`), which share one id; the name is checked as a new group's is. Refused with a reason for a name another group or a public channel has, the built-in group and its name, an archived group and an unknown one. Each current member is told. | `group_renamed` |
| `DELETE /groups/:id` | Delete (archive) a group, with or without a channel. A built-in group is refused. | `group_deleted`, one entry for the archive (#1433); none for each member, because nobody is removed |
| `GET /archived-channels` | The archived group channels (#1511), searched by either name, sorted and paged: the group id, the name it was archived under, the group's name, when and by whom, the people then and the messages, and never any text. | none (a read of counts and names) |
| `POST /archived-channels/:id/unarchive` | Unarchive the channel of a deleted group under its own id, after the Admin confirmed. Refused (`name-taken` 409) while another group or a public channel has its original name, and `not-found` 404 for a channel that is not archived. Every Admin and every current member is told (console and `podium-reporter`). | `channel_unarchived` |
| `POST /archived-channels/:id/delete-request` | Ask to delete an archived group channel for good (#1496). Only a named Admin may ask (the admin secret is refused with `named-admin` 403), and asking is the asker's approval. The only Admin deletes at once. Refused with `not-found`, `not-archived` or `deleted` 404, `already-open` 409. | `channel_delete_requested`; `channel_deleted` when it runs |
| `POST /archived-channels/:id/delete-request/approve` | A named Admin approves; the last approval deletes the channel with its messages. Refused with `not-open` or `already-answered` 409. | `channel_delete_approved`; `channel_deleted` |
| `POST /archived-channels/:id/delete-request/refuse` | One refusal ends the request. | `channel_delete_refused` |
| `POST /archived-channels/:id/delete-request/cancel` | The asker alone cancels, which tells nobody. Refused with `not-requester` 403. | `channel_delete_cancelled` |
| `GET /about` | What the server and its reporters are running. Read-only, with no token, address or machine name. | none |
| `GET /reporters` | List reporters, paged, filtered and sorted. | none |
| `POST /reporters/remove` | Take reporters off the list by `keys`, by `state` or by a `match` filter. | `reporter_removed` |
| `GET /reporters/ignores` | List the ignore rules. | none |
| `POST /reporters/ignores` | Add an ignore rule (`{ kind, pattern }`), which also drops the reporters it matches. | `reporter_ignore_added` |
| `DELETE /reporters/ignores/:id` | Remove an ignore rule. | `reporter_ignore_removed` |
| `GET /reporters/:key` | One reporter's detail. | none |
| `DELETE /reporters/:key` | Take one reporter off the list. | `reporter_removed` |
| `GET /reporters/:key/peers` | The reporter's messaging links, trust, and a page of the open requests without their words (no held message's text, no agent's reason). | none |
| `POST /reporters/:key/peers/requests/:requestId/read` | Read the words of one open request. Recorded before it is answered, and the owner is told. Refused while messaging is off, for a closed request, and for a person's message to an agent. | `peer_request_read` |
| `POST /reporters/:key/peers/requests/:requestId/reading` | Keep the words open on screen live (every 15 seconds). Not Admin activity. | none |
| `POST /reporters/:key/peers/propose` | Propose a messaging level between two reporters (`{ from?, to, level }`). The owner must accept it. Answers `202`. | none here; the messaging trail records it |
| `PUT /reporters/:key/peers/pause` | Pause or resume all of the reporter's messaging links (`{ paused }`). The person is told. | `peer_links_paused` or `peer_links_resumed` |
| `DELETE /reporters/:key/peers/:other` | Remove the messaging link between two reporters. The person is told. | `peer_link_removed` |
| `GET /peers/conversations` | The conversations between agents in a range (`live`, `24h` or `30d`), names and counts. | none |
| `GET /peers/conversations/:a/:b` | Read one conversation's text. Recorded before it is answered, and its owners are told. A person's Chat is refused (`403`), and so is every read while messaging is off (#1458). | `chat_admin_read` |
| `GET /settings` | Every setting the Admin page shows. | none |
| `PUT /settings` | Change one setting per call (the body's one key says which). | See the table below |
| `POST /activity-history/preview` | What a policy would delete, before it is saved (`{ settings }`). Changes nothing. | none |
| `GET /stored-activity` | The stored sessions of the Activity history, or of the recordings with `source=recordings`, paged and filtered. | none |
| `POST /stored-activity/delete` | Delete stored sessions by `ids`, a `match` filter or `all`. The owners are told. | `activity_deleted`; `recording_deleted` for recordings |
| `GET /certificates` | The CA, the serving certificate and the settings. | none |
| `GET /certificates/ca.pem` | The CA certificate. | none |
| `PUT /certificates` | Change the `tls.*` settings. | `tls_settings_changed` |
| `POST /certificates/renew` | Renew the serving certificate now. | `tls_serving_renewed`; `tls_serving_renew_failed` |
| `POST /certificates/rotate-ca` | Rotate the CA (`{ endOverlap }`). | `tls_ca_rotated` |
| `POST /certificates/retire-ca` | Retire the old CA. | `tls_ca_retired` |
| `GET /recordings` | List recordings, paged, by `state` and `q`. | none |
| `POST /recordings/:sessionId/stop` | Stop a session's recording. The owner is told. | `recording_stopped` |
| `DELETE /recordings/:sessionId` | Delete a session's recording. The owner is told. | `recording_deleted` |
| `GET /reports/retention`, `GET /reports/spend/projection`, `GET /reports/spend/today/:owner`, `GET /reports/:report` | The Reporting reports ([7.1](07-01-endpoints.md)). Read-only. | none |
| `GET /log` | The admin log, paged. | none |

`PUT /settings` takes one key per call. Each is logged under its own kind:

| Key | Admin log kind |
|---|---|
| `forgetReporters` | `reporters_forget_changed` |
| `peerMessaging` | `peer_limits_changed` |
| `chat` | `chat_settings_changed` |
| `activityHistory` | `activity_history_changed` |
| `recording` | `recording_settings_changed` |
| `brainWeights` | `brain_weights_changed` |
| `showBackgroundSessions` | `wall_background_changed` |
| `cardTitleMachine` | `wall_card_title_changed` |
| `features` | `feature_changed`, one per feature |
| `notices` | `wall_notice_changed`, one per notice |
| `modelPrice` | `model_price_changed`; none when the values did not change |
| `resetModelPrice` | `model_price_reset`; none when nothing was overridden |

**Names**
- A name is 1 to 48 characters, with no control characters, unique case-insensitively. A group name
  follows the channel naming format instead: 1 to 40 lowercase letters, digits and hyphens, starting with a
  letter or digit, with `general` and `group` reserved.
- The name `Admin` is reserved for the admin secret (it signs in to Admin, and sessions reported with it before 1.8 are owned by it).
- A person sees no one's token, including their own. Only an Admin rotates it, and there can be several.

## Which reporters the server knows (#142)

**What is recorded**
- After each accepted report (`POST /report` and `POST /hook`, never a refused one, and never the simulator's,
  whose `reporter.hostSurface` is `simulator`, so a simulator run leaves no row behind, #168) the server notes
  its sender in `reporters`.
- One row per account on a machine. The row's key is:
  - `machine.id` for the first account to report, and `<machine id>#<owner>` for each other account on that
    machine (two accounts on one machine send the same id, #221);
  - or the source address when the report carries no machine (a reporter with no user name sends none,
    [6.2](../06-reporter-protocol/06-02-the-report.md)), with the prefix `addr:` for a mod and `hooks:` for the settings hooks. Several
    machines behind one address share a row until they send an id.
- A session belongs to one reporter. A report with no machine id that carries a session already recorded under
  another `addr:` (or `hooks:`) row is filed under that row, oldest first. A row created for the new address
  before the session turned up is merged into it.
- So a reporter whose address changes, as a container's does when it restarts, stays one row, with its
  first-seen time and sessions kept. A reporter that has never reported a known session from a new address
  still gets its own row. Migration 12 merges rows that already share a session.
- A reporter with no machine name is named by its newest session's project, else its source address (`named`
  is false, and the page says no name is set and that the `userName` option sets one).
- The row keeps the machine name, source address, owner, the credential as `pdm_<key id>` or `admin secret`
  (the key id only finds a person and is not a secret; the token never reaches this table), the reporter and
  Claude Code versions, and the first and last time it was heard.
- `reporter_sessions` records the sessions it reported, so the total outlives the 30-day session retention.

**State**

The server works the state out from the last report, the time the server started and now:

| State | Meaning |
|---|---|
| `reporting` | Heard from in the last 2 minutes. |
| `idle` | Under 1 hour. |
| `silent` | Longer. |
| `restart` | Last heard before this server started; shown as "Not since restart". |

`silent` means only that nothing arrived. The server cannot tell a reporter that is turned off from one that
cannot reach it, and the page says so.

**Refusals and the admin secret**
- The server also keeps the last 200 refused reports in memory only (source address, time, one of its fixed
  reasons) and shows those from a reporter's address in its detail. They are lost on restart.
- A reporter whose `credential` is `admin secret` is always flagged (`adminSecret`), whatever the setup. Only a record
  made before 1.8 can carry it, because the admin secret is no longer a reporter credential (#683). `GET reporters` returns the count of them
  (`adminSecret`, unfiltered), takes `admin=1` to list only them and `sort=token` to put them first, and each
  row carries its `credential`. With authentication off there is no credential, so nothing is flagged.
- A reporter's compatibility is `checkReporter` ([6.8](../06-reporter-protocol/06-08-version-compatibility.md)) on its version, and
  `unknown` for the settings hooks.

**Detail and removal**
- `GET reporters/:key` also returns how many of its sessions are running, the refusals, and its sessions that
  still exist, newest first and paged like the other lists (`page`, `pageSize`). `recent` is that page, with
  `recentTotal`, `recentPage` and `recentPageSize`.
- `DELETE reporters/:key` takes a reporter off the list (kind `reporter_removed`). It returns if it reports
  again, and its sessions are untouched.
- `POST reporters/remove` does the same for many at once and writes one `reporter_removed` entry with the
  count.

**Ignoring (#167)**
- `POST reporters/ignores` adds a rule that matches a reporter's key, its source address or its reporter
  version, and takes the reporters it matches off the list.
  - `*` means "anything", never a regular expression. Case is ignored. An identical rule is kept once.
  - A pattern of only `*` is a 400, since it would turn every reporter away.
- `GET` lists the rules and `DELETE reporters/ignores/:id` removes one (kinds `reporter_ignore_added` and
  `reporter_ignore_removed`).
- A key rule on a machine id covers every account on that machine. A rule on `<machine id>#<owner>` covers
  that account only (#221).
- A report (`POST /report`, and `POST /hook` by address) from a reporter a rule matches is **refused** with 403
  `this reporter is ignored by the Admin`, before anything is stored. Its sessions stop appearing on the fleet
  until the rule is removed. The refusal is logged (`report.ignored`) and shown in the reporter's refusals.
- The simulator is never matched.

**Access and format**
- All of these need an unlocked session, because a source address and a machine name are personal data.
- The report format is unchanged: there is no install id, and the mod's options are not sent, so the page
  cannot show them.

## Responding (#206)

This is the only way anything reaches a session from Podium, so every rule here holds whatever else is set.

**Off by default, five switches**
- It needs authentication on (`PODIUM_TOKEN` set). With it empty there is no credential to check, so every
  respond route answers `403` and every report reply says `respond: false`.
- It needs the Admin's **Respond from Podium** flag (`respond` in `FEATURES`, Admin > Settings > Feature
  flags, "Lets people answer and message the sessions they own. Each answer is written to the admin log with
  who sent it.", off by default, a change written to the admin log as `feature_changed`).
- It needs the Admin's `activity-feed` flag.
- On the session's machine it needs the reporter's `respond` option (not `off`) and `activityFeed` option
  ([5.9](../05-mod-api/05-09-mod-configuration-userconfig.md)).
- With any of them off there is no Respond button and no message box, the browser routes that answer a session or
  send to it refuse (signing in, and the routes with their own switch, do not), the report reply's `respond` is false and its `deliveries` empty, and the mod accepts
  nothing. Podium is observe-only, as before.
- The mod checks its own two switches and its level itself and never relies on the server for them.

**Who**
- Only the session's owner (the person whose `people.id` is the session's owner id, never matched by name,
  DECISIONS 77) or an Admin (the admin secret, or a person in Administrators) can respond. An Admin sends, runs a
  command or answers on a person's session only with that person's permission (below, #1251).
- A session owned by `Admin` can be answered only by an Admin.
- Everyone else gets `403 { error: "not your session", owner }`, and the console shows Respond dimmed with
  whose session it is.

**The browser's credential**
- Reads stay open, except those named above that need a sign-in, and every respond route except `GET /respond/me` needs a respond session.
- `GET /respond/usage/:report` (#726) reads the person from the respond session on the server, never from the request. It offers only reports whose every figure is the person's own, and it is off with the `my-usage` flag.
- `POST /respond/sign-in` takes a name and a token. It checks them with `checkNameToken`
  (`server/src/fleet/nameToken.ts`), which Admin's unlock shares: a person's token is accepted only with that person's name, compared case-insensitively, and
  the admin secret only with the name `Admin`. The sign-in dialog says nothing of the reporter or its options.
- It is available whenever authentication is on, with no feature needed (DECISIONS 86, #684): `GET /respond/me` says `enabled` when a token is
  configured, and with no token configured `POST /respond/sign-in` answers `403 { error: "authentication is off" }`. Signing in opens nothing a
  feature's switch protects; each respond route, the file diff, the stored Activity, My usage, Chat and a recording keep their own check. A person's console
  sign-in is not part of the move of reporters to a certificate (DECISIONS 85, #683): only the reporter loses the token.
- A person in Administrators signs in with their own name and token and can respond to every session.
- It starts a session whose random 32-byte id is in a cookie, `podium_respond`,
  `HttpOnly; SameSite=Strict; Path=/api` (and `Secure` over HTTPS). The path is wide so that
  `POST /api/admin/unlock/from-respond` receives it (#215). The session is held in the server's memory only.
- It ends on sign-out, on restart, after 12 hours without use, and on the next request after the person's
  token is revoked or rotated. An Admin's rights follow their membership of Administrators on every request.
- Five wrong tokens from one source address lock it out for 15 minutes, counted together with failed Admin
  unlocks.
- A sign-in and a failed sign-in are written to the admin log (`respond_sign_in`, `respond_sign_in_failed`).
- The token is never stored by the page and never logged.

**Cross-site protection, as in the Admin API**
- Every respond route that changes something needs the header `X-Podium-Respond: 1` and, when an `Origin` is
  sent, the server's own host.
- No CORS is enabled. Every response carries `Cache-Control: no-store`. JSON bodies over 64 KB are refused, except on the routes that carry a memory's text, which have a larger limit of their own.

**The mod's routes**
- Asks, held requests, closes and results ([7.1](07-01-endpoints.md)) are answered on the reporter port to a client
  certificate, checked as for `POST /report`; no token is a reporter credential (#683).
- The certificate must be the session's owner's: the person in it owns the session.
- No certificate is refused at the TLS handshake, another owner's session is `403`. They need no `Origin` check, since a page on
  another site has no client certificate to send.

**The mod never trusts the server**
- It acts only within its own `accepts` ([5.3](../05-mod-api/05-03-events-the-reporter-hooks.md#responding-from-podium)), only on an ask it has open and a hook
  of its own is waiting on, and runs no command but `/clear` and `/compact`.
- A tool's answer never carries `updatedPermissions` ("always allow" and every other change to permission
  rules stay in the terminal).
- A plan approval's only `setMode` is `auto`, `acceptEdits` or `default` with `destination: "session"`, and its
  `updatedInput` is the event's own `tool_input`, unchanged.

**The admin log**
- Each answer, message and command the server takes is written to the admin log as `respond_sent`, with:
  - who sent it (`actor`) and the source address;
  - the session (its name and the first 8 characters of its id);
  - the kind of answer: answered a question, sent a message in place of an answer, approved a plan (with the
    mode), sent a plan back, allowed a tool once, denied a tool, sent a message, ran `/clear`, ran `/compact`.
- Its detail ends with the delivery's short id in brackets (`dlv_` and 8 hex digits).
- What then became of that answer is a second row with the same actor and short id:
  - `respond_result` when the mod reports a result: the session took it, queued it, did not take it, refused
    it, or it had closed before the session got it. A repeat of the result a delivery already has, as from a
    mod retrying, writes no second row.
  - `respond_dropped` when the server let go of it with no result: its sender discarded it, its ask closed
    first, the session ended first (for a message, command or handed-over answer still waiting for a result),
    the session ended while a message was still queued (Podium cannot tell whether the harness read it), the
    session was deleted first, or responding was turned off first.
- Deleting a session or turning responding off writes one row for each such delivery, not one for the lot, so
  a row always pairs with its `respond_sent` by id (DECISIONS 34).
- A delivery that already has a result is not written again, and one that is dropped twice (a session that
  ended, then was deleted) is written once.
- An Admin opening an ask that is not their own (`GET …/asks/:askId`) is written as `ask_read` (#1073): actor, the owner, the session (its name and the first 8 characters of its id) and the ask's id, never the question, plan or tool input. One row for each read record (opens of the same, unchanged ask less than 30 minutes apart are one; another ask, or this one changed, is a new record, [DECISIONS 98](../../decisions/98-an-admins-read-of-something-else-inside-a-reading-is-told-again.md)), written after the read is recorded and before the ask is sent. The owner is told in the console and in `podium-reporter` (see [7.1](07-01-endpoints.md#browser-routes-for-an-admins-read-of-a-persons-session-1073-1074)); the owner's own open writes nothing.
- The server log has the same as `respond.sent`, `respond.result` and `respond.dropped`, and each refusal as
  `respond.refused` with its reason.
- The text of an answer, a message, a question, a plan or a tool's input is never logged, shipped or stored on
  disk ([7.2](07-02-database.md)). The exception is a keep policy of the Activity history
  ([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md)): the "You, from Podium" entry is stored, redacted (#1818).

**An Admin responds only when the owner allows it (#1251).** An Admin, or the admin secret, can read a waiting ask in full (told to the owner, as above), but sends a message, runs `/clear` or `/compact`, or answers an ask on a person's session only when that person has allowed it for the reporter the session runs on. The allow is a link from `person:admin` to the reporter in `peer_rights`, off by default, and only the reporter's owner gives or takes it back (`PUT /respond/peers/reporters/:key/admin-respond`). A session owned by Admin or by no one needs no allow. A refused try is written to the Admin log as `respond_refused` and told to the owner on their `act:` thread and in their reporter, never with the text. The reporter puts every message in one frame that names the sender, quotes the text and closes it ([6.2](../06-reporter-protocol/06-02-the-report.md)). See DECISIONS 72.

**What the content is shown as, and to whom**
- An ask's content and the answers are served only to the session's owner or an Admin
  (`GET /respond/sessions/:id/asks/:askId`), never in the state or the stream, which carry only a summary
  ([7.4](07-04-view-types.md)).
- Question text, option labels and descriptions, previews and tool input are drawn as text nodes. The plan's
  markdown goes through the existing renderer from #97 (`frontend/src/fleet/components/Markdown.tsx`).
- Allow once is refused (`422`) for a tool whose input was cut off (`tool.cut`), since the person could not see
  all of what they would allow. Deny still works. The modal doesn't offer Allow then: it selects Deny and says
  "This command is too long to show in full here, so it can only be allowed in the terminal. You can still deny
  it from here."

**Validation**
- The server validates every ask and every delivery against the limits in [6.2](../06-reporter-protocol/06-02-the-report.md).
- It clamps nothing it would then act on (a delivery over a limit is a `400`, not cut).
- It strips control characters except line breaks from text.
- It checks an answer against its ask: one option for a single-choice question, indexes in range, a kind that
  fits the ask's kind.

**Security note**
- `.github/SECURITY.md` says what responding exposes: that it lets the server's people send answers and
  messages into sessions whose owners opted in, what the console shows to whom, and that the browser's token
  and the session cookie travel over plain HTTP unless a TLS proxy is in front (built-in TLS serves no browser).

## Orchestrator messaging (#347)

Designed on #347 (DECISIONS 37). The server and the protocol (#412), the mod (#414), My reporters (#415), the
Admin's pages (#416), Traffic (#417) and an owner's stricter limits (#436) are built. One orchestrator's text becomes a turn in another's session,
so every rule here holds whatever else is set. The routes are in [7.1](07-01-endpoints.md) and what is kept in
[7.2](07-02-database.md#what-orchestrator-messaging-keeps-and-where-347).

**Words used here**
- A reporter is one machine plus one person. Rights belong to reporters.
- A link is a pair of reporters, either way round, the same reporter twice included (two orchestrators on one
  machine). Pause link, Remove link, the messages per minute and how long messages are kept go by link.
- A conversation is the messages between two orchestrators on a link. Round trips are counted per conversation. The reporter's side is described in
[5.3](../05-mod-api/05-03-events-the-reporter-hooks.md#orchestrator-messaging-from-the-reporter-347). Mockups: `mockup/podium-my-reporters.html`,
`mockup/podium-traffic.html`, `mockup/podium-peer-messages.html`.

**Off by default**
- It needs authentication on, the Admin's **Orchestrator messaging** flag (`peer-messaging` in Admin > Settings >
  Feature flags, off by default, a change written to the Admin log as `feature_changed`), the `peers` option on both
  machines, and a right between the two reporters.
- The report reply says `peers: true` only with authentication on, the flag on, the report made with a person's certificate,
  and its `session.peers` true. Otherwise `peerDeliveries` and `peerRequests` are empty and every messaging route
  refuses (`403`).
- With the flag off, the report reply says `peers: false`, no tool is offered, My reporters hides its messaging
  sections and Chat leaves the top bar. Every message still waiting is dropped and Podium's notices are cleared.
  The rights stay.
- A browser can sign in for My reporters with responding off, because the sign-in is open whenever authentication is on (DECISIONS 86).
- An older reporter sends no `peers`. Its sessions are never listed, never resolved as a `to`, and never sent a
  message.

**One person only**
- A right, and a message, can only join two reporters with the same owner. The server refuses anything else,
  whatever the settings say. Messaging between the orchestrators of two people is not built: Anthropic's terms leave it
  unclear (DECISIONS 37). Text crosses owners only in Chat (#1034), in three ways: a person writing to another person's
  agent, which the agent's owner approves first and which the agent receives framed as that person's text; that agent's answer
  to the person; and an agent reading General after it was called in there (General is read by everyone signed in, so this
  reveals nothing more). See Chat below and DECISIONS 61.
- A reporter on the admin secret cannot take part, since its sessions belong to no one: no right can name it, its
  sessions are never listed, and a mod route called with the admin secret is refused.
- Every write that joins two reporters checks this itself, and stores nothing when it fails.

**Rights**
- Rights belong to a pair of reporters and go one way: A can see B, A can send to B, and the same from B to A.
  Sending includes seeing. A right to send is with approval or without approval.
- A reply is a message too and needs its own right to send.
- The owner sets rights on My reporters, signed in as for responding. **Trust my own reporters** gives every pair
  of the owner's reporters the right to send without approval, including reporters added later.
- An Admin can propose a right on Admin > Reporters > a reporter. It applies only once the owner accepts it, and
  no default accepts it for them. A proposal only raises a right: the server refuses one at or below the stored level,
  and accepting one never lowers a right that rose in the meantime. An Admin's **Pause all links** and any removal take
  effect at once.
- An orchestrator can ask for a right with `podium_request_access`. The owner's default for that is Ask me, Allow
  or Decline. Allow never lowers a right already given; a right to send is created as the owner's "A new right to send
  starts as". An asked request's answer reaches the orchestrator that asked as a notice.
- Trust my own reporters makes every pair send without approval. A pause still holds under it, and so does a removal,
  which then leaves the link paused.
- Lowering a right does not recall a message already taken: it is delivered under the right it was sent with. Remove
  link drops it.
- A request is answered in My reporters or with `/podium allow|decline|deliver <id>` in a session. Answering in one
  closes it in the other; a second answer is a `410` that says how it closed.

**Who a message is from**
- The sender is the session and certificate of the request that carries it, never a name in the message. The server
  resolves `to` (`name@machine`, case-insensitive) only among the same owner's live orchestrators whose `peers` is on
  and that the sender's reporter can see. A name it cannot find there, another person's, and one it has no right to see
  all get the same `404`, so a refusal says nothing about who else exists. Two that match are a `409`, which names the ids that tell them apart. An inbound message carries the id the server gave the sender
  (`from.id`, #1284), and the mod frames the reply address as `name@machine#id`, so a reply reaches the sender and never a later
  agent that took its name (#500).
- A message is only for an orchestrator, and only an orchestrator sends one.

**Limits**, set by the Admin in Admin > Settings, in an Orchestrator messaging section shown while the flag is on
(#416), which an owner can make stricter on their own links. A value is saved when its box loses focus or on Enter; one
out of range is refused in place, and the error says nothing was saved and which value still applies.
- round trips in a conversation before the owner approves the next message, 10 by default (1 to 100);
- messages per minute on a link, either way, 6 by default (1 to 60);
- the longest message, 20,000 characters by default (1 to 20,000), counted after control characters other than line
  breaks and tabs are replaced.
- Over the length or the rate, a message is refused with the reason (`422`, `429`), never cut.
- A round trip is two changes of direction in a conversation, counted from the last message the owner approved. At the
  cap the next message waits for approval, as it does on a link with approval, and approving it starts the count again.
- An owner's stricter limits (My reporters > Defaults) apply to the owner's links. A limit above the Admin's is
  refused, and if the Admin later lowers theirs, the lower one applies.

**Delivery**
- A message that needs approval is held until its owner approves it. The server hands any other message over in the
  reply to the receiver's next report, within about the report interval, whether the session is running or waiting. It
  holds one only while a permission prompt is open (`waitReason: "permission"`), because the message would answer the
  prompt, and never hands one to a session that is `done`. A running subagent does not hold a message back (#1252).
- A message handed to an idle agent enters the session as a prompt. One handed over while the agent works is read at its
  next step (#1264): OpenCode takes it as a `steer` prompt, and Claude Code adds it to the main loop's next tool result,
  or submits it as a prompt when the turn ends first. It ends with
  Podium's own note, after the quoted text, that says it was sent while the agent was working and lets the agent decide
  whether it matters more than what it was doing.
- When a message was taken, the server log line `peers.delivered` carries `waited_ms`, the time from send to the
  result. For OpenCode that is the time until the host accepted the prompt, which is earlier than the agent reads it.
- A held message is dropped if the receiver ends (it reports `done` or leaves the live set), a session is deleted, the
  link is removed, the receiving reporter refuses it, or the flag goes off. The sender is told by a notice while it is
  live, except when the flag goes off.
- A declined message is not delivered, and its sender is told.
- Pause link holds every message on that link and keeps its rights. Resume link lets them go.
- A message takes a result as responding's do (`took`, `queued`, `refused`), through its own route, with the same
  dedupe: a repeat of the result it has is a `200` and is logged once.

**What is kept, and who can read it**
- The text of each message is stored, with its sender, receiver, times and delivery state, until 30 days after
  the last message on its link (Admin > Settings, 1 to 365 days), and is deleted with its sessions. This is unlike responding,
  which keeps nothing: a conversation between agents is only worth having if a person can read it afterwards. A conversation
  whose agents have all left is hidden and then deleted after a grace period ([7.5](07-05-lifecycle-timers.md)), which
  ends it sooner than this rule. A message the owner writes in Chat to an agent is stored here too, as a person's message
  (`author`), because the person is a peer in the conversation; it is not responding's and is not dropped with it.
- Only the owner and an Admin can read the text. Everyone else sees that two orchestrators talk, and the counts
  (`GET /api/fleet/peers/traffic`). The text never goes in the state, the stream or a log.
- Message text is drawn as text nodes. The only element inside it is Podium's own `[redacted]` marker.

**The admin log**
- Each message sent, delivered, approved, declined or dropped, and each right set, proposed, accepted, declined,
  paused, resumed or removed, is a row with the sender, the receiver, the owner and the kind. Never the text. The kinds
  are `peer_sent`, `peer_delivered`, `peer_approved`, `peer_declined`, `peer_dropped`, `peer_right_set`,
  `peer_right_proposed`, `peer_right_accepted`, `peer_right_declined`, `peer_right_paused`, `peer_right_resumed`,
  `peer_right_removed`, `peer_access_requested`, `peer_defaults_changed` and `peer_limits_changed` (Chat's rows are under [Chat](#chat-1034)). A message's row ends
  with its short id (`dlv_` and 8 hex digits), a request's with `prq_` and 8.
- The server log has the same as `peers.sent`, `peers.delivered` and so on, and each refusal as `peers.refused` with
  its reason.

**Security note**
- `.github/SECURITY.md` says what messaging exposes: anyone holding a person's reporter config file (their private key) can send text into that person's
  linked orchestrators, and the text is kept on the server.

## Chat (#1034)

Chat adds channels and lets a person write in a conversation. Everything under "Orchestrator messaging" still holds, including
that it is off by default and needs the Admin's flag, authentication, and the `peers` option on the reporter. The routes are in
[7.1](07-01-endpoints.md#routes-for-chat-1034), what is kept in [7.2](07-02-database.md#what-chat-keeps-and-where-1034).

**Who can read what.** Each table is one audience, and each has its own read path.

| What | Who can read it | Who can write it |
|---|---|---|
| **General** (`public_messages`) | Everyone signed in. It is public to the people on the server | Any signed-in person; an agent through its reporter's certificate, bound by the channel's flags |
| **A public channel** (`public_messages`, keyed by channel; #1035, DECISIONS 69) | Every signed-in person, every reporter and every Admin. It is public to the server, and an Admin's read raises no notice and writes no record, as for General | Any signed-in person; any orchestrator through its reporter's certificate, only where an `@` called it in during the last hour, as for General (a subagent is refused by the reporter, which posts through its orchestrator); bound by the channel's flags |
| **My group** (`group_messages`) | The person, their own agents, and an Admin | The person; their agents through their certificate |
| **A group channel** (#1391; [DECISIONS 88](../../decisions/88-an-admin-group-has-a-private-channel-that-an-admin-reads-only-by-name-and-with-every-member-told.md)), one for each Admin group of two or more, and always for Administrators | Its current members (the people in the group and the agents their owners joined, an agent only under 69's call-in and one-hour rule), and nobody else. An Admin who is not a member reads it only as a named Admin, never with the admin secret, after a warning that can be cancelled, and every current member is told (see "Group channels" below) | Its members; an agent only when its owner has joined it and an `@` called it in during the last hour |
| **A conversation of people** (`conversations`, #1278; DECISIONS 74) | Its members, and nobody else. An Admin has no read while no agent is a member; with an agent in it an Admin reads it as a Direct Message, with the notice below | Its members |
| **A Direct Message** (`peer_messages`) | The conversation's owner, and an Admin. In a conversation across owners (a person and another person's agent), both owners and an Admin | The owner of the agents; for a message to another person's agent, the person who wrote it |

- Another person gets a `403` or nothing, never another person's rows. A person who is not in a Direct Message gets the same
  `404` whether the conversation exists or not, so the answer does not say who talks to whom. No group-facing or agent-facing
  route can return a `peer_messages` row, and a static test fails if one could. The older routes no longer return a person's Chat:
  Traffic (`GET /api/fleet/peers/traffic`) leaves out every conversation with a person at one end, and the routes that return one conversation's
  text (`GET peers/conversations/:a/:b`, for an owner and for an Admin) answer an Admin who is not its owner with a `403` that points to Chat when a person is
  at one end, where the read is recorded and its people are told. A conversation between two agents is read on those routes, and the Admin's read is recorded
  and its owner told the same way (#1072). The admin secret, which has no person, can read General and name a
  person's group as an Admin does, and it has no counts of its own.
- **An Admin never reads in silence** (#1034). When an Admin reads a person's My group or a Direct Message, including a conversation
  across owners, the people in it are told, and it stays on the conversation's record. This replaces the earlier rule that an Admin
  read raised no alert. Every person in the conversation is told, not only its owner, and so is a person whose conversation has left the
  list because its agents ended. The person sees a red banner in the thread that names every Admin reading it (a tip lists each with the time
  they started), a red "Admin reading" tag on the row, and a record line in the thread: "<Admin> (an Admin) read this conversation
  on <day and time>.", one for each Admin and reading session, never any text. The record is kept at least until each person it names has seen it, and
  after that it goes by retention like the rest of Chat: "seen" means that person's console loaded the group or conversation (or, for a look at their list, their own overview), and the
  retention sweep, the purge of a hidden conversation and a writer's Delete conversation leave a record that is not yet seen. Every live
  reporter session of each person shows a callout too (see "Callouts" below), whether or not messaging is on for that reporter. The record is written
  before the Admin is answered, so a read that cannot be recorded is not made. An Admin who signs in with their own name is
  named by it; the admin secret has no name, and is named "Admin secret". The Admin's open thread pings every 15 seconds to say it is
  still read; a reading is live for 30 seconds after the last read or ping, and reads of one thread by one Admin less than 30 minutes
  apart are one session. A read that comes back inside the session after it stopped being live wakes the consoles again, and a person the
  session did not name yet (a member who joined, a maintainer appointed) is added to its record and owed it (#1458).
  **A read of something else is told again** ([DECISIONS 98](../../decisions/98-an-admins-read-of-something-else-inside-a-reading-is-told-again.md), #1458): inside the session it makes a new record, with its own record line, callout and
  Admin log line, while loading or repeating the same thing does not. A separate thing is new at once: another ask, memory, memory's log, request or search of group channels, and an agent's
  words or a waiting ask that changed. The same conversation, recording, stored Activity, search, memory, request or list with something newer in it is new when the Admin reads it after the reading stopped being live, and **an edit counts as newer**: a message or memory edited since it was read, a request decided since, or an answer added to an ask by someone other than that Admin. The record is made from the very content that is served. A **return to a
  live Activity feed** is new as well, even when nothing changed: a fetch made after that Admin's own viewer lease (the interval asked for plus 15
  seconds, renewed by their fetches and never by a ping) ran out, or after a restart. Polling inside the lease is one visit. What arrives while the
  read is live, older content paged back to and new entries in a project's log stay part of the record they are in. A record keeps ids, hashes and the newest
  thing's time for this, never text, and the console names an Admin once however many of their records are live. This applies to every read that is recorded here and in
  [7.1](07-01-endpoints.md#browser-routes-for-an-admins-read-of-a-persons-session-1073-1074), except a request's words (below), where every read is a record. "Once for each session" below and elsewhere means once for each record.
  The Admin log records `chat_admin_read` once for each session. General and every public channel are public and are never recorded: an Admin's read of one raises no notice and writes no `chat_admin_reads` row (DECISIONS 69), because the content is readable by everyone signed in and there is no one to tell. An agent's read of one is the same owner-only call as its read of General (`channels.agentRead` in the Admin read registry): the admin secret and any other person are refused.
  An Admin can read, pause and resume any Direct Message link, and pause, resume, disconnect and remove all the messages of a
  person's My group; General for everyone (pause, remove all) is the Admin's already, and so is a public channel's. An Admin's power over a public channel is also told to the person it affects, in words and with the Admin's name (#1035): a pause for everyone and a remove all are told to every live reporter session and
  recorded as a line on the channel's thread (`chat_admin_reads`, kind `paused`, `resumed` or `cleared`, never any text), and an edit of the description or the removal of the channel is owed to the person who opened it (#1328): it is kept on their `act:<id>` thread (kind `channel_edited` or `channel_removed`, the words in `detail`, never any text) until they have seen it, and each reporter session of theirs shows it from that record ("<Admin> (an Admin) edited the description of the channel <name> you opened."), so an opener with no live session when the Admin acts, or a restart of the server, loses nothing. The Admin log's `channel_edited` and `channel_removed` rows name the opener and how many sessions were told. Removing a channel removes the records of it. An Admin cannot remove a link, allow a message,
  delete a conversation, or write in a Direct Message or in a person's My group (`403`, "An Admin can read and stop a person's group but cannot write in it."). An Admin's pause names the Admin and the owner cannot resume it; an Admin's pause, resume, disconnect, reconnect and remove all
  each leave a record line ("<Admin> (an Admin) paused this link on ...") and a callout, and each is recorded before it is done, so a stop that cannot be recorded does not happen.
  Remove all messages never deletes the Admin's records. Delete conversation, the retention days and the purge delete only the records nobody is still owed a look at.
  An Admin's `@` of another person's agent needs that agent's owner to approve it, as anyone's does.
- **An Admin cannot read a conversation of people (#1278).** While no agent is a member, no route, page, tool or log shows an Admin its text, its name, its members or its counts: a read answers `404`, and an Admin's browse of a person's Chat (`?owner=`) leaves it out. A person-to-person conversation cannot run away, so there is nothing for an Admin to stop. A conversation that has an agent in it is read, paused and stopped as a Direct Message is, and every person in it is told in the console and in `podium-reporter`, with a record in the Admin log that never holds the text.
- **Group channels (#1391, [DECISIONS 88](../../decisions/88-an-admin-group-has-a-private-channel-that-an-admin-reads-only-by-name-and-with-every-member-told.md)).** Each Admin group of two or more members has a private channel, made automatically and named after the group, and it is its own audience (not My group, not a public channel, not a conversation of people). It is addressed by its own id and its access is worked out from current membership each time it is read, so no route, page, tool or log returns its text to anyone who is not a current member except as below. The built-in Administrators group is the exception to the rule that a group of fewer than two has no channel: its channel always exists, cannot be archived or renamed, and its members are the people in the Administrators group (named persons), who read it with no warning. The admin secret, and any setup Admin with no person, has no read of it.
  - **An Admin's read.** An Admin who is not a member reads a group channel only as a named Admin (the admin secret may not, for any group channel), and only after a warning that offers a way to cancel. Every current member is told in the console (a red notice naming the Admin, shown while the read is live, and a record line that never holds the text) and in `podium-reporter` (a callout to the person, never sent to the model). The Admin log records who, whose and when, and never the text. A person who has left the group, or is revoked, is not a current member and is not told. If the channel has no members, the other Admins are told in their place. An Admin who is the only Admin who can sign in, reading a channel with members or without, sees a banner ("You are the only Admin, so no other Admin was told.") and the Admin log says that no other Admin could be told; the members, if there are any, are told as always. A record owed to the other Admins of an empty channel still reaches their reporter sessions after a restart, because the record names them. An Admin who is a member reads as a member.
  - **What an Admin may do.** Read (above), pause and disconnect a channel that has agents in it, each told to its members in words with the Admin's name. An Admin never clears a group channel, never writes or edits in it, and cannot rename or archive the Administrators channel. An Admin may clear a person's My group (61).
  - **Membership.** Adding a person to the group adds them to the channel and removing them removes them. A person who leaves loses all access and their messages stay; a person added back sees everything. A revoked person is not a current member, and revoking and restoring each write a membership line. Every change is a permanent line in the channel shown from `group_changes` (written in the same transaction, never swept), a notice in the lower-right corner that stays until dismissed, and a callout in `podium-reporter` when an Admin made it. Acknowledgements are stored, and the change is also logged outside the chat. An Admin who adds themselves is told to the members by this, which is the only notice of it.
  - **Agents.** A member may `@` their own agents. To `@` another member's agent its owner must have allowed it; otherwise the message is held and the owner told. An agent joins only when its own person adds it, reads only under the call-in and one-hour rule of 69, and loses access at once when its owner leaves; access is checked again at delivery. It regains access automatically when its owner is added back, unless the owner had removed it on purpose while still a member.
  - **Keeping and removing.** A channel is kept once it exists, even with one member or none, and follows the Admin's chat retention; an archived one is never removed by retention, and after an unarchive a message is removed only when it is older than the days kept and the channel has been unarchived at least that long (#1494). The membership, archive, unarchive and rename lines are never removed. Renaming a group renames its channel and releases the old name at once; deleting a group archives the channel as `<name>-<archiveEpoch>` (milliseconds), freeing the name, and a new group of that name gets a new, empty channel. An Admin can unarchive the archived channel in Admin > Archived channels (DECISIONS 88, amended 2026-12-04): it is refused while its original name is used by another group or channel, it keeps its messages and membership lines, all Admins and all the people who were in it are told (console notice and `podium-reporter`, never the model) and the Admin log records it with who, which channel and when, never any text. Reading it afterwards follows the same warning rule. Retention never removes an archived channel, but an approved permanent delete does (#1496): every Admin named when it was asked must approve, one refusal ends it, and it lapses after 7 days (`channel_delete_expired`, by `Podium`). The delete removes the channel's messages and everything kept under its id, and every Admin but the one acting is told (console and `podium-reporter`); the Admin log records `channel_delete_requested`, `channel_delete_approved`, `channel_delete_refused`, `channel_delete_cancelled` and `channel_deleted` with who and when, never any text (7.1). The built-in group is `administrators` and cannot be renamed, and nothing can be renamed to its name. A group's name follows the channel naming format (lowercase letters, digits and hyphens, 1 to 40, starting with a letter or digit; `general` and `group` are reserved), and groups and public channels share one list of names.
  - **Messaging off (#1458).** An Admin's read of a group channel is refused with the rest of Chat (`403`, 7.1) while orchestrator messaging is off, and the refusal is written to the Admin log with who, whose and when, never the text. No member is told, because nothing was read.
- **A person changes only their own messages (#1269).** A person may edit or delete a message they wrote in a channel or in a Direct Message. Who wrote it is the person's id (`author_id`), never the name. An Admin has no way to edit or delete anyone else's message: the routes refuse with `403` ("An Admin can read a conversation but cannot change its messages." in a Direct Message), and the admin secret, which has no person and no messages of its own, is refused with `403` too. A message is locked once Podium has sent it to an agent, and a deleted message keeps only a tombstone with no text ([7.2](07-02-database.md)). An edit may not add or remove an `@` of an agent or a person (`422`), sends nothing again, and is held to the same `maxChars`, `perMinute` and secret redaction as a new message. An edit or delete that reaches a Direct Message copy of a message waiting for another person's approval changes that copy too and closes its request.
- **Pins (#1036, [DECISIONS 91](../../decisions/91-chat-pins-are-kept-from-retention-and-chat-search-is-a-second-in-process-index-searched-one-audience-at-a-time.md)).** A pin is a read and a write of the conversation it is in, so its routes check the reader against that audience's own store, as its messages do, and a pin route of one audience never answers about another's message. A person pins only where they read as one of the conversation's people (a current member of a group channel or a conversation, the person in their own My group and Direct Messages, anyone signed in in General and a public channel). An Admin who is not one of them never pins, and sees and removes a pin only inside a live read of the conversation, the one that already tells its people; the unpin notes that read again. The admin secret neither pins nor unpins (`403`). A person unpins only their own pin; an Admin may unpin anyone's.
  - **An Admin's removal of a person's pin is told to that person, in both places.** In the console, a Warning in the lower-right corner that names the Admin ("<Admin> (an Admin) removed your pin of a message in <place>."), with Acknowledge; in `podium-reporter`, a callout to the person and never to the model, kept on the person's `act:<id>` record as a stop of kind `pin_removed` and owed until they have seen it (see "Callouts" below). The record is written before the pin is removed. The other readers of a shared conversation get the Info notice, with the Admin named. An Admin's own pin tells no one.
  - **Other removals.** A pin removed in General, a public channel, a group channel or a conversation of people is told to everyone else who can read it, once each, as an Info notice. The notice is stored once for the removal and acknowledged by each person separately (DECISIONS 91), and it is listed only for a person who can read the conversation at that moment. A person's own unpin in their own My group or Direct Message tells no one. No notice holds a message's text.
  - **A pin keeps a message.** Its author cannot delete it until it is unpinned, and retention and Remove all messages leave it ([7.2](07-02-database.md#chat-pins-1036)).
- **Search (#1036, DECISIONS 91).** A search is a read. It returns only messages the person can read at the moment of the search, checked against each audience's own store after the index has matched, so a message that the index still holds after the person lost access (a group channel they left, an archived one, a conversation they left, a revoked token) is never returned. There is one route for each audience, so no answer holds the text of two. The index is split into one part for each conversation (one for each owner of a Direct Message), and no figure of a search is worked out from a part the person may not read. The words are in the body of a `POST` and are never written to a URL, a log, the Admin log, the browser's storage or a notice.
  - **The admin secret cannot search Chat** (`403`, `needs-person`): it has no person and no conversations of its own, and it names no one, so no member could be told who searched. A person whose token is revoked is refused (`not-allowed`).
  - **An Admin reading as a person** searches their own conversations and never that person's.
  - **An Admin's search of group channels (#1490).** A named Admin may search group channels they are not a member of, and only the ones they picked by id, never every group channel and never an archived one. It needs the confirmation of the warning; before anything is answered each picked live channel's read is recorded, and every current member is told as for a read: the red notice naming the Admin, the record line of a read (the search is recorded as one), the lower-right notice and the `podium-reporter` callout ("<Admin> (an Admin) is searching the group channel <name>, which you are in."). The open results keep the read live every 15 seconds. The Admin log records `chat_admin_read` with "searched", the Admin, the channel and the members told, and never what was searched for. A search that cannot be recorded answers nothing, a search with no words and no filter records nothing, and a refusal records nothing.
- **Audit events record the action and never the text.** For a channel: `group_sent`, `group_delivered`, `group_dropped`,
  `group_paused`, `group_resumed`, `group_disconnected`, `group_reconnected`, `group_cleared`, and the same with `general_` and, for a public channel beside General (#1035), with `channel_` (`channel_sent`, `channel_paused`, `channel_cleared` and the rest, the row naming the channel). A public channel's own life is `channel_opened`, `channel_edited` (its description) and `channel_removed`, each with the actor and the channel's name. For
  a Direct Message: `chat_sent` (a person's message), `chat_across_requested` and `chat_across_sent` (a person writing to another
  person's agent), `chat_deleted`, and `chat_purged` for the hourly retention. A person's edit or delete of their own message (#1269) is `group_message_edited` and `group_message_deleted`, the same with `general_` and `channel_`, and `chat_message_edited` and `chat_message_deleted` for a Direct Message; each row has the actor, the place and the short message id, and never the text. An Admin's reading is `chat_admin_read` (the Admin, the scope and the names of the people told; "searched" and `search: true` for an Admin's search of group channels, #1036) and an Admin's browsing of a person's list is `chat_admin_browse`. An Admin's read or search of a group channel refused because orchestrator messaging is off is `chat_admin_read_refused` (the Admin and the channel, #1458). A pin is `chat_pinned` and an unpin `chat_unpinned`; an Admin's removal of another person's pin is `chat_admin_unpinned`, naming whose pin it was and how many of their sessions were told (#1036). A remove all says how many messages were removed and that the pinned ones were kept. A row has the actor, the channel or conversation
  and the short ids, and the server log has the same as `chat.*`. Opening, pausing, resuming or removing a person's link to another person's agent is `peer_person_link_opened`, `peer_person_link_paused`, `peer_person_link_resumed` or `peer_person_link_removed`. A change of the Chat limits is `chat_settings_changed`.
- Message text is drawn as text nodes, never as HTML. A message's text, redacted before it is stored, is never in the state, the
  stream, the Admin log or the server log. The stream's `chat` event carries only a change counter and a coarse scope ([7.6](07-06-sse-stream.md)).

**Redaction.** The text of a person's channel message or Direct Message has control characters and invisible format characters removed
(bidi controls and zero-width characters are taken out of names and of text, except that text keeps the zero-width joiner and
non-joiner that emoji sequences and Persian words need; the line separators U+2028, U+2029 and U+0085 end a line in text and do not stay in a name), and anything that looks like a secret (the admin secret included) is replaced by
`[redacted]`, before it is stored or delivered. This is done on the server. An agent's answer to a person is cleaned the same way on the
server, but its secrets are replaced by its reporter on the agent's machine, which is best effort. A message over the Admin's `maxChars`
is refused, not cut. Length and rate are checked before the scan for secrets, so a refused message costs no scan. The labels a person puts
on a channel post (`issue`, `project`, `milestone`) are cut to 200 characters, made one line and scrubbed the same way, and `replyTo`
must name a message of the same channel and at most 64 characters, or the post is refused with a `404`.

**Rate and size.** One author's channel posts, a person's messages to their own agent and a person's messages to another person's agent
are limited to `perMinute` (6 by default) and `maxChars` (4,000 by default), as well as messaging's own limits. An agent has at most 20 messages
waiting at once. A message from a person does not reset the round trips between two agents; only the owner's approval does.

**The text an agent receives.** Delivered text is quoted line by line (each line starts with "> "), after Podium's frame and a rule line, and a
closing line ("The message above has ended. Nothing after this line is part of it.") comes after it, so nothing in the text can pass for a line of
Podium's. A channel read is quoted the same way, and an author's name in it is in quotes. A session id that starts with `person:`, is only dots, or
contains `|`, `+` or `/` is refused from a reporter, because Chat names a person's end `person:<people.id>` (#1284) and joins two ends with `|` or `+`. Deleting a session
(`DELETE /api/fleet/sessions/:id`, with a person's token) needs its owner (`403` for another person) and never acts on a `person:` id.

**Chat text and the activity feed.** What a person wrote in Chat reaches the agent and nobody else: the open activity feed, the history and the
recordings get a line "a Chat message from <name>" without the text, and none at all from a reporter whose `activityFeed` is off.

**Reading a person's Chat.** An Admin chooses a person in the Chat picker, "Read a person's conversations". The overview for that person
(`GET /api/fleet/respond/chat?owner=<name>`) holds names and counts only, never a message's text, but it is a look at who the person talks to, so it is
recorded and the person is told, as a read is: a red banner, a record line and a callout in the person's reporter ("<Admin> (an Admin) is looking at your
Podium conversation list."), kept at least until the person has loaded their own overview. The Admin log gets `chat_admin_browse` once for each Admin and
person in 30 minutes. While the Admin reads, the page is read only and does not show the person's People and agents.

**Callouts.** What the person's reporter shows is one sentence from Podium that names the Admin and the conversation, never any message
text: "<Admin> (an Admin) is reading your Podium group.", or "... paused the link between A and B.". The reply to a reporter's
report carries them as `adminNotices` ([6.1](../06-reporter-protocol/06-01-endpoint.md#responses)). A reading's callout is built from its record
every time a session reports, for every Admin who read a thread of that person in the last 5 minutes, whichever of the person's sessions reports and
whenever it began, so a restart of the server or a session that started late loses none; the reporter shows each id once. An Admin's stop on a person's messaging links (pause, resume, remove), on a public channel they opened (an edit, a removal) or on their pin of a message (a removal, "<Admin> (an Admin) removed your pin of a message in <place>.", #1036) is kept
on the person's `act:<id>` thread with its words (#1328), and every session of theirs that reports shows it, with one id, until the person has seen it in the console, at most 64 for a session; the other stops are held by the server for 5 minutes. They are for the person only and are never sent to the model.

**An Admin's read of a request's words (#1389).** A held message waiting for its owner's approval, and the reason an agent gives when it asks for access, are
content. Admin > Reporters lists the requests without them. Reading one is a separate, confirmed act ([7.1](07-01-endpoints.md#admin-api)), refused when it
cannot be recorded, and the owner is told in both places. Whose the request is, and whether the Administrator is its owner, are `people.id` and never a name;
an owner reading their own tells no one, and the admin secret, which is no person, is always told and is named "Admin secret".

- **Records.** Every confirmed read is a record of its own in `chat_admin_reads`, thread `request:<owner id>:<request id>`, kind `read`: no read merges with an
  earlier one, and a ping only extends the latest. `detail` holds JSON naming what was read (a held message's two session names and ids, or the asking agent,
  the level and the target machine), never the words. A read is live for 30 seconds after it was confirmed or last pinged.
- **Console.** The owner's console gets the live readers and the record lines from `GET /api/fleet/respond/request-reads`, whether or not messaging is still on,
  and is woken by the stream's `reads` counter. A record is seen one at a time, when its line has been drawn. The same records are on the owner's Chat and
  Traffic views of the conversation a held message belongs to. So that the owner can get there, a browser can sign in with every feature off, because the sign-in is open
  whenever authentication is on (DECISIONS 86, #684; before that it was offered only while a record was kept); retention removes the records. The sign-in is an ordinary one (it
  can open Admin for an Administrator), and every other route keeps its own flag.
- **Reporter.** Every session of the owner that reports gets a callout through `adminNotices`, with messaging on or off in that session: "<Admin> (an Admin) is
  reading a held message in your Podium conversation between X and Y.", or "... is reading why X asks to see M." while the read is live, and "<Admin> (an Admin)
  read ... on Nov 30 at 14:02 UTC." after it. The line after has an id of its own, and `replaces` holds the live line's id, so a session shows a read's live
  line once and then the line after it once (#1460). Claude Code adds the second line under the first in the transcript; OpenCode puts it in the first one's
  place on the board above the prompt. Neither shows a live line after the one that replaced it. A read stays owed until the owner's console has drawn it, for at
  most 90 days, and a session that starts later gets it with its date. In a held message's words only, a session name
  over 60 characters is cut to 59 and `…`, so the longest line fits the 300 characters a reporter keeps.
- **How many lines.** Every read has a line of its own, listed oldest first after the other notices, and a live one is `critical`. A read is never folded into a
  count. The rules for a long reply are below.
- **Admin log.** `peer_request_read`: "Root read a held message of Ed (Ed told, 2 sessions)", or "Root read the reason of <agent>'s access request to Ed (Ed
  told, 0 sessions: it waits up to 90 days)". The words are in the answer to the read and nowhere else: no record, notice, log row or server log line holds them.

**What may fold (#1686).** Only a line the console grades as information (`severity: "info"`) folds into a count: "<n> more notices are in the console.", worded for its kind where the count is of one kind ("more project notices", "more first uses of new credentials are listed on My reporters"). A
warning, a critical line and a line with no severity (an Admin's read or stop) is never folded or dropped. The severities are the console's: the access notices
and alerts ([7.1](07-01-endpoints.md#admin-api)), the group notices, the project notices, and the replaced credentials (the replacement a warning, the first use
information). The server folds each of these kinds past three lines, showing the warnings and critical lines and, in the room they leave, the newest
information lines; one information line left over is shown, not counted. A reply holds at most 64 notices. A reporter from before #1686 keeps the first 8,
so a longer reply puts the 7 that matter most first (critical, then warning and ungraded, then information, each newest first) and a count of the rest in the
8th place, marked `legacy`, which a newer reporter skips. Past 64, information lines go first and the last line counts what is left out.

**An Admin's stop or delete of a person's things (#1078).** An Admin who stops a recording, deletes a recording or stored activity, deletes a session
with the admin secret, revokes a person's token or certificate, deletes a person, or removes one of a person's reporters tells that person, as a read does.
Each act writes a record on the person's `act:<id>` thread (the person's `people.id`, #1284) (`recording_stopped`, `recording_deleted`, `activity_deleted`, `session_deleted`,
`access_revoked`, `reporter_removed`, (#1487) `group_renamed`, and (#1251) `respond_refused`; never any text), which the person's Chat overview shows as a quiet line, once, with the Admin's name. Each also sends a
callout to every live reporter session of that person ("<Admin> (an Admin) stopped the recording of your session <name>."), through `adminNotices` as above. A
server with no sign-in has no Admin to name and tells no one; a session or reporter with no owner, or on the admin secret, has no person to tell; an Admin
acting on their own things tells no one. Revoking or deleting a person is told after it succeeds, because a refusal (the last Administrator) must not leave a
false notice: the person's token is then dead, so the callout cannot reach a session that already reports with it, and a deleted person has no overview to
show a record on, so for those two the Admin log is the lasting record.

**Stopping a session.** A channel's menu is the stop button for a runaway session. **Pause** holds messages and keeps access,
**Disconnect** takes the agents' access away, and **Remove all messages** deletes the history but the pinned messages (#1036). In My group the person and an Admin can
do all three. In General, and in a public channel (#1035), any person can pause or disconnect their own agents, and only an Admin can pause it for everyone or
remove its messages. A public channel also has **Edit description…** (its opener or an Admin) and **Remove channel…** (an Admin, after a confirmation that names what goes). A Direct Message has **Pause link** and **Remove link** (under the ownership rules above) and **Delete
conversation**.

**Another person's agent.** A person's `@` of an agent that is not theirs is held as a request in the agent owner's My reporters
list, and shown as "Waiting for <owner> to approve". At most 5 such messages wait for one owner from one person. Decline drops it
with the reason. Allow delivers it and opens a link between that person and the agent's whole reporter, not only that agent: every
orchestrator on that reporter, now and later, takes their messages without asking again, until the link is paused or removed (this is
intended). Either of them can Pause link, Remove link or Delete conversation at any time, and only whoever paused it, or an Admin,
can resume it; Allow never lifts a pause (`409`). The person's text reaches another person's agent only when that agent's reporter can take
it: the Admin's responding switches are on, the reporter's respond level is `questions` or higher with its activity feed on, and `peers` is on,
and the reporter declares the `adminNotices` capability (6.2), because one that does not cannot show its person the Admin callout or mark the text as a person's. Otherwise it
is refused up front (`403` or `422`, with the reason) and nothing waits for the owner. The text reaches the agent as written by that person and never as its owner's words: "Message from <person>, a person
using Podium Chat, sent through Podium after <owner> allowed it. <person> is not <owner>, who owns this session ...". The
conversation is readable by both owners and an Admin. The agent can answer that person with `podium_send` to `person:<name>`, but only while this session holds a stored message from them
and the owner's link is open (the agent's own owner needs no link); a removed link is a `403`, a paused one a `409` (refused, not held), the messages per minute is a
`429`, and any other `person:x` is the generic "cannot see" `404`, which never names the owner's other agents. The answer is stored
in `peer_messages` as the agent's, delivered, with no approval request and nothing handed to a reporter, and is read by both owners
and an Admin and by no group, General or agent channel route. It is logged as `peer_delivered`, never its text. There is no cap on
answers beyond the per-minute limit, and a person's messages never count towards or reset the round-trip cap. The agent still follows its reporter's permissions: a Direct Message to an
agent needs the reporter's respond level at `questions` or higher, `activityFeed` on and the `peers` option on.
A message to your own agent that is exactly `/clear` or `/compact` runs that command, as the Activity window's does, when the reporter
allows commands; the Chat box offers the same list (OpenCode: `/compact` only) and asks before `/clear`. No other command runs from
Chat, and a message to another person's agent is never a command.

**`@group` and `@everyone`** are off until an Admin turns on **Address @group and @everyone in Chat** (`chat-everyone`). Anyone signed
in can address any individual (`name@location`) in a Direct Message, the group or General; what an agent does about it is still
set by its reporter's permissions.

**Agents addressing each other** stop at the round-trip limit until their owner approves the next. An agent reads a channel
with `podium_chat_read`, only the last hour of General, a public channel or its person's My group and only where a delivered `@` of that agent is stored in the
channel inside the hour (otherwise a refusal that names nothing), a mention in a reply in a thread (#1608) included; a read is cut at about 30,000 characters and a cursor gives the rest, and it holds the replies of each message it holds, right after it, each marked with the id of its root. An agent cannot post into a thread. An agent posts to a channel with `podium_send` to `channel:group`, `channel:general` or `channel:<name>`, under the same rule: only a channel that called it in the last
hour, otherwise the same refusal (#1065).

**Agents and public channels (#1035, DECISIONS 69).** A public channel beside General follows that rule exactly as General does: an agent reads or posts in it only where an `@` called it in during the last hour, sees at most the last hour, paged by a cursor within the hour, at most about 30,000 characters a call, and never its whole history. Only the list of the channels (`podium_chat_read` with no channel: names, descriptions, links, openers, message counts, the paused and disconnected flags, no message text) needs no call-in. A post is redacted on the machine before it leaves. The channel's flags bind the agent (a paused channel takes no post, a disconnected one neither reads nor posts).
Only an orchestrator's main loop lists, reads or posts: a subagent's call is refused by the reporter on both harnesses (Claude Code by the call's `agentId`, OpenCode by its own child session), and the server, which cannot tell, takes the call as its orchestrator's.
A channel message never interrupts a running turn: an agent reads it when it chooses to, or sees it at the end of its turn.
Agents addressing each other in a channel is still not built: an `@` in an agent's post is stored as not delivered.

## The `Host` header (#256, DNS rebinding)

A page on another site can point its own name at this server's address, and the browser then lets that page
read the open routes.

- The server runs a check ahead of every route (before the response headers, the log and the routers). It
  answers `403 { "error": "host not allowed" }` to a request whose `Host` is none of:
  - `localhost` (with or without a trailing dot), an address in `127.0.0.0/8`, or `[::1]`;
  - the address the server is bound to (`HOST`);
  - a name or address in `PODIUM_ALLOWED_HOSTS` (comma-separated; set with `podiumctl config set`);
  - when `HOST` is `0.0.0.0`, `::` or empty, any IP address (an address cannot be rebound, a name can).
- The port is never compared, a missing or malformed `Host` is refused, and names are compared
  case-insensitively.
- In container mode the server listens on `0.0.0.0` inside the container, so any address is taken there and a
  name needs `PODIUM_ALLOWED_HOSTS`.
- A refusal is logged as `http.host_refused` (warn) with the `Host` value only, never a header, query, path or
  body, and at most once a minute per value.
- See DECISIONS 33.

## Behind a reverse proxy (#305)

- `PODIUM_TRUST_PROXY` (set with `podiumctl config set`, then `podiumctl restart`) names the proxy hops whose
  `X-Forwarded-For` and `X-Forwarded-Proto` the server believes. It is passed to Express `trust proxy`.
- It is off by default, and then nothing changes: `req.ip` is the connection's peer and `req.secure` is false
  behind a proxy that terminates TLS.
- The value is one of: a hop count (`1`); addresses or CIDR ranges, comma-separated (`10.0.0.5,172.16.0.0/12`),
  which may include `loopback`, `linklocal` and `uniquelocal`. Empty, `0`, `false` and `off` mean off.
- `true` is refused, since it trusts every hop. A malformed value stops the server at start with a message
  naming `PODIUM_TRUST_PROXY`, rather than trusting nothing or too much.
- With it set, `req.ip` and `req.secure` follow the headers only through trusted hops; a request from an address
  that is not trusted is read as before, so a client cannot spoof them.
- It changes what the source address is everywhere it is used: the `source` of the admin log rows, the Admin and
  sign-in lockout, the admin-secret guess throttle (#255), and the `Secure` flag of the Admin and respond cookies
  (and the plain-HTTP warning on a sign-in, above).
- Trusting a hop that does not overwrite `X-Forwarded-For` lets any client choose its source and defeats the
  lockouts; the documentation says so.
- See DECISIONS 35.

## Guessing the admin secret through `X-Podium-Token` (#255)

- The route that checks it (`DELETE /sessions/:id`) throttles wrong secrets per source address, with a counter of
  its own, apart from the Admin and sign-in lockout (which is unchanged). Reporter routes take a certificate and read
  no secret.
- Five *different* wrong values from one address throttle it for 15 minutes. The same wrong value sent again
  counts once, so a script with a stale credential, which always sends the same one, throttles nobody.
- A person's token (`pdm_…`, 192 bits) is never counted or throttled, whether right, revoked or unknown. The
  per-address limit on failed requests (below) is separate.
- While an address is throttled, any other value is answered `429 { ok: false, error: "too many wrong tries", retryAfterSec }`
  with a `Retry-After` header, even the right admin secret, since answering it would confirm a guess.
- The refusal is logged as `auth.failed` (`reason: "too many wrong secrets"`, `status: 429`) and shown in the
  Reporters page's refusals. The value is never logged.
- The counters are in memory only.
- At start the server warns (`server.weak_token`, never the secret) when `PODIUM_TOKEN` is under 24
  characters.

## Failed requests per address (#667)

- Ahead of every `/api` route, one address may make 300 requests a minute that end in a response of 400 or more.
  `PODIUM_FAILURE_LIMIT` changes the number (a whole number of at least 1; anything else stops the server at start).
- Successful requests are never counted. Every response of 400 or more counts, a `404` or `409` included.
- Past the limit the next request gets `429 { ok: false, error: "too many failed requests", retryAfterSec }` with a
  `Retry-After` header, until the minute is over. That includes a valid request from the same address, a reporter
  with a certificate included.
- The first refusal for an address in a window is logged as `auth.throttled` (`warn`). The counters are in memory only.
- The address is the one Express sees, so behind a proxy it follows `PODIUM_TRUST_PROXY` (7.7, reverse proxy).
- It is separate from the wrong-secret throttle and the Admin and sign-in lockout, which are unchanged.

## Test-only timings (#791)

- The end-to-end suite shortens six times with environment variables: `PODIUM_TEST_ADMIN_IDLE_MS` (the Admin idle lock, 10 minutes),
  `PODIUM_TEST_SIGN_IN_IDLE_MS` (the sign-in to respond ending when idle, 12 hours), `PODIUM_TEST_LOCK_MS` (the lockout, 15 minutes),
  `PODIUM_TEST_READ_LIVE_MS` (how long an Admin's read stays live after its last ping, 30 seconds), `PODIUM_TEST_SIGN_IN_CHECK_MS`
  (how often the page checks its sign-in, once a minute) and `PODIUM_TEST_REPORTING_MS` (how long a reporter heard from stays
  `reporting` before it is `idle`, 2 minutes) (#1623).
  Each is a whole number of milliseconds from 1 to 999999999, read once at start. The number of wrong tries stays 5.
- The page learns the last two from the server, only when they are set: the snapshot's `config.readPingMs` (half the read window, in
  place of the page's 15-second ping) and `checkMs` on `/api/fleet/respond/me`. A real server sends neither.
- The reporting threshold is the storage's: the server opens its storage with it, and every adapter compares a reporter's last report
  with it as a bound value, so the state is the same on every database. With none set, it is 2 minutes.
- They count only with `PODIUM_TEST_TIMINGS=1`. A timing set without the flag, a value that is not a whole number in that range, or a
  flag that is not `0` or `1` stops the server at start.
- When any is active the server logs a `warn` event `server.test_timings` (fields: the timings in effect) saying never to set it on a real
  server.
- With none set, the times are the ones above and nothing differs. See DECISIONS 50.

## Plain HTTP warnings (#306)

Nothing blocks. The server logs a `warn` event `server.respond_plain_http` (fields `trigger`, `bind`, or
`request_host`; never a token, header or cookie value):

1. Once at start, and again whenever the Admin turns Respond from Podium on, when `HOST` is not loopback
   (`127.*`, `localhost`, `::1`) and the flag is on.
2. On a sign-in to respond whose connection Express sees as `http` and whose `Host` is not loopback, at most
   once a minute. `req.protocol` follows `X-Forwarded-Proto` only from a hop named in `PODIUM_TRUST_PROXY`
   (see "Behind a reverse proxy").

Other places the warning shows:

- Admin > Settings adds a caution to the Respond from Podium row when the console itself is loaded over
  `http:` from a non-loopback host.

## Request limits and validation

- Body limit 512 KB. Validate every field's type and length, and clamp strings:
  - name ≤ 80, text ≤ 240, excerpt ≤ 400;
  - `promptText` and `answerText` ≤ 20,100 (line breaks kept, other control characters removed);
  - arrays ≤ 200 agents, ≤ 100 events and ≤ 100 plan steps per report.
- Background work (#119, #897): `background` lists at most 20 tasks (descriptions ≤ 120), and a loop at most 60
  `backgroundItems` (labels ≤ 80, command and output ≤ 20,100 each). Over one report the commands and output share
  200,000 characters, and an item that does not fit loses its output, then its command.
- `toolCounts` takes at most 100 distinct tool names per agent, and per `session.loop`. The mod stops adding new
  names past 100 (they still count in `toolCalls`), and the server keeps the 100 most used (ties by name)
  instead of rejecting the report, so the counts then add up to less than `toolCalls`.
- `toolStats` (#721) has the same cap of 100 names per agent and per `session.loop`, and the server keeps the busiest 100 (failures
  plus asks plus timed calls, ties by name) instead of rejecting the report. Names are clipped like `toolCounts` and names that clip
  alike are added up. Every count is a non-negative integer, and a `times` key must be a whole number from 0 to 159: any other
  value rejects the report with its path. A tool with nothing left in it is dropped.
- `session.files` keeps the first 200 files (paths clipped to 300 characters and stripped of control
  characters, counts non-negative integers, `total` never below the listed count) rather than rejecting a
  longer list.
- `userName` is clipped to 80. `machine.name` is clipped to 64, trimmed and must not be empty. `machine.id`
  must be 1 to 32 letters, digits, `-` or `_`.
- `activity` (on the session and on each agent) takes at most 20 entries. A longer list is rejected. Each
  entry's text is clipped to 300 characters and stripped of control characters. Past 60,000 characters of
  activity in one report, the server drops the feed of the loops that do not fit (the orchestrator's first,
  then the agents' in order) rather than the report.
- An activity entry's `id` is clipped to 200 characters, and its `command` and `output` to 20,100 (the 20,000-character
  cap plus the cut-off marker), keeping line breaks. `exitCode` is a non-negative integer; `commandCut`, `outputCut`,
  `done` and `failed` are booleans. A wrong type is rejected with the field's path. The new fields are dropped, not
  rejected, on an entry that is not a `tool` entry, and `output` and `outputCut` are dropped unless the session's
  `activityOutput` is true. `done`, `exitCode` and `failed` are kept with the feed whatever `activityOutput` says, and
  count toward neither budget (#598). An older server drops them without `activityOutput`, so it ignores the new fields:
  its rows stay as they were. Past 200,000 characters of commands and output in one
  report, the server drops the output of the oldest entries that do not fit, then their command (the orchestrator's
  loop first, then the agents' in order, each from its newest entry back), and keeps their summaries.
- Reject, never crash, on junk.
- Never execute, `eval`, or interpolate reported strings into SQL (parameterized statements only) or into HTML
  (the UI uses React text nodes only).
- CORS: none needed (same origin). Do not enable `*`.

## The release check's request (#499)

The release check ([6.8](../06-reporter-protocol/06-08-version-compatibility.md#the-release-check-499-mockuppodium-update-noticehtml-mockuppodium-update-check-adminhtml)) is the only request the
server makes to a site that is not set by the operator (log shipping, `PODIUM_LOG_SHIP_URL`, goes to an address the operator names), and the only one that does not answer a reporter or a browser.

- It is one HTTPS `GET` to `api.github.com` a day, with `User-Agent: podium-release-check` and no body, no token and no
  identifying field. The reply is read as JSON and only `tag_name`, `prerelease` and `draft` are used.
- It runs only while the Release check flag is on. Off, the server makes no outbound request.
- A server that cannot reach GitHub works as before: nothing waits on the check and nothing shows its failure.
- The container needs no new capability or port for it. A firewall that blocks outbound HTTPS makes every check fail
  quietly, which looks the same as no newer release.

## Server logging (issue #140)

- Each log line is an event with a stable dotted name (`report.rejected`, `session.started`,
  `admin.feature_changed`), a level and flat fields.
- Never log report bodies. Log one line per error with the path.
- `PODIUM_LOG_LEVEL` is `debug`, `info` (default), `warn` or `error`.
- `PODIUM_LOG_FORMAT` is `text` or `json`:
  - `text` (default) prints the message alone, as before. The events added in #140, such as `session.*`,
    `reporter.*`, `admin.*` and `sweep.removed`, print in text only at `debug`, so the default output is
    unchanged. A refused credential (`auth.failed`) and the `tls.*` events print at their own level, so an
    Admin can see why a reporter is refused. Repeats of one event, route, source and reason within 60 seconds
    are folded into the first line, and the next line says how many were held back. `json` and the shipper
    are not folded.
  - `json` prints one object per line with `timestamp`, `level`, `message`, `event`, `service`, `host`,
    `version` and the event's fields.
- Access logging is one `http.request` line per request at `debug`, with no query string, header or body. A
  request the client drops before the response is one `http.aborted` line at `debug` with the same fields but
  no status.
- `sweep.removed` names at most the first 10 session ids and counts the rest in `session_ids_omitted`.
- `update.check_failed` (warn) is one short line when the daily release check ([6.8](../06-reporter-protocol/06-08-version-compatibility.md#the-release-check-499-mockuppodium-update-noticehtml-mockuppodium-update-check-adminhtml)) gets no usable answer.
- **Shipping.** When `PODIUM_LOG_SHIP_URL` is set the server also pushes the JSON lines, gzipped NDJSON, to
  VictoriaLogs' `/insert/jsonline` with `_time_field=timestamp&_msg_field=message&_stream_fields=service,host`
  and the headers in `PODIUM_LOG_SHIP_HEADERS` (`Name=Value;Name2=Value2`).
  - Shipping is off by default and never delays a request.
  - It keeps at most `PODIUM_LOG_SHIP_BUFFER` lines (2000) while the endpoint is down, drops the oldest past
    that and says so once in the server's own output.
- No token, admin secret, ship header value, prompt, answer or activity text is ever logged or shipped. The mod
  does not ship logs.

## Response headers and the container (#249)

Every response carries `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: no-referrer` and a `Content-Security-Policy`:

- `default-src 'self'`;
- scripts only from the server and the page's one inline script (the theme setter in `frontend/index.html`,
  allowed by its SHA-256, computed from the built page at start);
- styles from the server, inline styles and Google Fonts;
- fonts from the server and `fonts.gstatic.com`;
- images from the server and `data:` URIs (`img-src 'self' data:`);
- `connect-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'self'` and
  `frame-ancestors 'none'`.

The route that serves the page (`index.html`) is limited to 600 page fetches a minute for each address, successful or not (CodeQL `js/missing-rate-limiting`); past that it answers `429 too many requests`. No API call counts.

A new third-party origin or a second inline script needs the policy changed in
`server/src/securityHeaders.ts`. `podiumctl` starts the container with `--cap-drop ALL` and
`--security-opt no-new-privileges`, on top of the non-root user ([4.4](../04-architecture.md#44-packaging-running-and-distribution)).

---

<!-- nav:start -->
---

Previous: [7.6 SSE stream](07-06-sse-stream.md) · Up: [7. The server](README.md)
<!-- nav:end -->
