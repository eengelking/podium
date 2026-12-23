---
title: "Reporters, identity and Admin"
description: "How reporter certificates, people, console tokens and the Admin area work, and which server files own them."
group: "Project internals"
order: 1
---

# Reporters, identity and Admin

Files: `server/src/fleet/tokens.ts`, `server/src/storage/sqlite/people.ts` (and the PostgreSQL and MariaDB siblings), `server/src/admin/adminRouter.ts`. The reasoning is in
DECISIONS 20 and 30.

**Who is reporting**

- `requireCertificate` in `routes.ts` turns the client certificate of the reporter port's connection into an identity before it reads
  a body (`certAuth` checks its fingerprint against `person_certificates` on every request, so a revoke reaches an open
  connection): `{ kind: 'person', via: 'certificate' }`, or open when auth is off (no `PODIUM_TOKEN`). A token is never a
  reporter credential, over HTTP or HTTPS (#683, [DECISIONS 87](../../decisions/87-tls-is-always-on-with-no-way-to-turn-it-off-and-the-server-does-not-start-without-it.md)).
- The token path, `requireToken`, remains only for `DELETE /sessions/:id`. A person's token (`pdm_<key id>_<secret>`,
  found by key id and checked against a stored SHA-256 in constant time) or the admin secret (`PODIUM_TOKEN`) is accepted there and at
  the console's sign-in.
- The identity gives the session its `owner` (the name, for display) and its `owner_id` (the person's `people.id`, null for the admin secret), which `ingest.ts` writes into `sessions.owner` and `sessions.owner_id`; who owns a session is the id, never the name (#1284, [DECISIONS 77](../../decisions/77-data-binds-to-a-persons-or-an-agents-id-never-to-a-name.md)). The
  certificate decides who, and the report's `userName` is only a consistency check.
- `storage/sqlite/people.ts` owns the migration-6 tables (people, groups, person_machines, admin_log, settings) and every paged
  query.

**The Admin API**

- It is a separate router mounted at `/api/admin`.
- An unlock exchanges a name and token for a random session id held in a process-memory map (with who opened it,
  checked again on every request) and an `HttpOnly; SameSite=Strict` cookie. The token is an Administrator's own
  (#172), or `Admin` with the admin secret, checked by `fleet/nameToken.ts` as the sign-in to respond is.
- Sessions have an idle expiry, a per-address lockout, and a required `X-Podium-Admin` header on changes.
- A restart ends every Admin session, which is also how rotating the admin secret ends them.
- The Admin page (`frontend/src/fleet/admin/`, route `#/admin`) holds a new token, and a person's reporter config
  file, in component state only until the owner says it is saved (`OnceBox.tsx`). Neither is written to browser storage,
  and the file cannot be fetched again: the server keeps the certificate and never the key.
- Admin > People (`PeopleTab.tsx`, #587) reads `GET /api/admin/people`, which adds each row's
  `certificate` (`notAfter`, `revoked`). `peopleCert.ts` turns that into the Reporter certificate badge
  and its note; `RowMenu.tsx` is the per-row Actions menu (a details disclosure placed from its button).

**Opening Admin from the console sign-in** (#215, #272)

- A browser already signed in to respond as an Administrator opens Admin with no second sign-in. The respond
  routes widen their cookie to `Path=/api` and fill in a `RespondBridge` (`fleet/respondBridge.ts`) that the
  Admin router asks on `POST unlock/from-respond`.
- `POST lock` calls the bridge's `hold` to mark that sign-in, so `administratorOf` answers null until
  `POST unlock` calls `release` for that same person or the person signs in to respond again.
- The top bar's Admin button reads `me.admin` from `useRespond`. The server, not the button, is the check.
- Another person's sign-in ends the browser's Admin session (#1547). The sign-in route calls the bridge's `signedIn`, which the Admin router fills
  in. The Admin cookie never reaches that route, so each Admin session also has a `ref`, sent as the `podium_admin_ref` cookie on every path, which
  only finds the session to end it. An ended session stays in the map, marked, so that `GET session` can say why and `AdminView` stops at the lock
  screen rather than reopening from the new sign-in.

<!-- nav:start -->
---

Up: [Components](README.md) · Next: [Admin page patterns](02-admin-page-patterns.md)
<!-- nav:end -->
