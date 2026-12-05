// The one group of a person (#1390), for every figure that needs one: the wall's band, spend and the reports. It is the group they
// have been in longest, the lower group id first when two were added at the same time. It is a subquery and never a join, so a
// person in several groups is one row and their spend is counted once. Every query that needs the one group uses this.

/** The name of the one group of the person whose `people.id` is the SQL expression `person`; NULL for no person or no group. */
export const mainGroupName = (person: string): string =>
  `(SELECT g.name FROM person_groups pg JOIN groups g ON g.id = pg.group_id WHERE pg.person_id = ${person} AND g.archived_at IS NULL ORDER BY pg.added_at, pg.group_id LIMIT 1)`;

/** The id of the one group `mainGroupName` names (#1505), so the daily rows are written with the group by id; NULL for no person or no group. */
export const mainGroupId = (person: string): string =>
  `(SELECT g.id FROM person_groups pg JOIN groups g ON g.id = pg.group_id WHERE pg.person_id = ${person} AND g.archived_at IS NULL ORDER BY pg.added_at, pg.group_id LIMIT 1)`;
