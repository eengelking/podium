// What a repository name is (#1396), once for the reporter and the server: the reporter sends the name of the `origin` repository only when it is one, and the server finds
// a project by it only when it is one. A leaf with no imports, so both sides can read it.

/** The longest repository name. */
export const REPO_NAME_MAX = 100;

const REPO_NAME = /^[A-Za-z0-9._-]{1,100}$/;

/** Whether `name` is a repository name: ASCII letters, digits, dot, underscore and hyphen, 1 to 100, and not only dots (`.`, `..`). */
export const isRepoName = (name: string): boolean => REPO_NAME.test(name) && !/^\.+$/.test(name);

/** The name of a repository as it was sent, or null when it is not one (not a string, not ASCII, too long). Such a session simply has no project. */
export const repoNameOf = (raw: unknown): string | null => (typeof raw === 'string' && isRepoName(raw) ? raw : null);
