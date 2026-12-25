// What may be said of a database URL (#1450), for every kind on the network. A mistyped URL moves the password out of its user part: with
// three slashes there is no host and `user:password@host/db` is the database name, and an unencoded `/`, `?` or `#` in the password ends
// the host early. Both leave an `@` after the first of those characters, so that is what is looked for, in the text as it was written
// (the URL parser and the drivers do not read every form the same way). `podiumctl`'s `dbLabel` follows the same rule.

/** From the first `/`, `?` or `#` after `scheme://` to the end: what comes after the user, the password and the host. */
function afterHost(url: string): string {
  const rest = url.slice(url.indexOf('://') + 3);
  const end = rest.search(/[/?#]/);
  return end === -1 ? '' : rest.slice(end);
}

/** True when the database name holds an `@`, written as itself or as `%40`. */
export function atInDatabaseName(url: string): boolean {
  const rest = afterHost(url);
  return rest.startsWith('/') && /@|%40/.test(rest.split(/[?#]/)[0]!);
}

/** True when any part of the URL after the host may be a piece of the password: an `@` there, or one in the database name. */
export function mayHoldPassword(url: string): boolean {
  return afterHost(url).includes('@') || atInDatabaseName(url);
}

/** `host:port/dbname` for a database URL, with no user and no password; `<scheme>://<unparseable>` when that cannot be said safely. */
export function urlLabel(url: string): string {
  if (mayHoldPassword(url) || !URL.canParse(url)) return `${url.slice(0, url.indexOf('://'))}://<unparseable>`;
  const u = new URL(url);
  return `${u.host}${u.pathname}`;
}
