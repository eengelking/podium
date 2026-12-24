// The types and words of Admin > Memory projects (#1396). The shapes are the server's own, read as types only; the extra fields the Admin routes add are written here.
import type { ProjectDetail as Detail, ProjectGroupRow as GroupRow, ProjectListRow as ListRow, ProjectMaintainerRow as MaintainerRow } from "../../../../server/src/storage/projectRows";

export type { ProjectPick } from "../../../../server/src/storage/projectRows";

/** A project in the list, and whether the signed-in Admin is one of its members. */
export type ProjectListRow = ListRow & { viewerMember: boolean };
export type ProjectDetail = Detail & { viewerMember: boolean };
/** An assigned group, with up to four names of the people in it. */
export type ProjectGroupRow = GroupRow & { peopleNames: string[] };
/** A maintainer, with the assigned groups that make them a member. */
export type ProjectMaintainerRow = MaintainerRow & { inGroups: string[] };

export const PROJECTS_LEAD = "Each project has its own memories. Podium finds a project by its repository's name. You decide which groups are its members and who maintains it.";

/** What a name typed for a project must be. One sentence, used wherever the rule is checked. */
export const NAME_WORDS = "Use letters, digits and hyphens only, 1 to 60 of them.";
export const NAME_PATTERN = /^[A-Za-z0-9-]{1,60}$/;
export const NAME_RULE = "Letters, digits and hyphens, at most 60. Names are compared without regard to case.";
export const REPO_RULE = "ASCII letters, digits, dots, underscores and hyphens, at most 100. Names are compared without regard to case.";

/** The server's own sentence for a refusal, or, when the failure has none, what went wrong and what to try. */
export const failWords = (e: unknown, what: string): string => (e instanceof Error && e.message ? e.message : `Could not ${what}. Check the connection and try again.`);

export const holdsWords = (n: number): string => `It holds ${n} ${n === 1 ? "memory" : "memories"}, counting Recently deleted, so it cannot be deleted. Move a repository name to point sessions at another project.`;
export const EMPTY_DELETE_WORDS = "It holds no memory. Its names, groups and maintainers go with it.";

/** Names in a cell or a sentence: all of them up to four, then three and a count (the mockup's `few`). */
export const fewNames = (a: readonly string[]): string => (a.length > 4 ? `${a.slice(0, 3).join(", ")} and ${a.length - 3} more` : a.join(", "));
