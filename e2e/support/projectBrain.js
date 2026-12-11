// What the project-memory specs share (#1404): a project made through the Admin routes, its members and maintainer, and calls made as one of them. Every call is by request, so nothing is typed and no secret is logged.
import { seeded } from './commands';

const H = { 'X-Podium-Respond': '1' };
const ADMIN = { 'X-Podium-Admin': '1' };
export const BRAIN = '/api/fleet/respond/brain';

/** An Admin route, called with the Admin cookie that `cy.addPerson` or `cy.unlockAdmin` leaves. */
export const admin = (method, url, body) => cy.request({ method, url: `/api/admin${url}`, headers: ADMIN, body, failOnStatusCode: false, log: false });

/**
 * Makes a group `crew` of Alex and the named new people, and a project `shop` it gives access to; with `maintainer` Alex is appointed. Fills and yields `world`:
 * `{ pid, gid, ids: { Alex, Sam, ... }, Sam: { name, token }, ... }`. Call it from `before`, after `cy.resetServer()` and `cy.setFlags({ brain: true })`.
 */
export function makeProject(names, { maintainer, apart = [] }) {
  const world = { ids: {} };
  for (const n of [...names, ...apart]) cy.addPerson(n).then((p) => { world[n] = p; });
  admin('POST', '/groups', { name: 'crew' }).its('body.id').then((id) => { world.gid = id; });
  admin('POST', '/brain/projects', { name: 'shop' }).its('body.id').then((id) => { world.pid = id; });
  cy.request({ url: '/api/admin/people?pageSize=100', log: false }).its('body.rows').then((rows) => {
    for (const n of ['Alex', ...names, ...apart]) world.ids[n] = rows.find((r) => r.name === n).id;
  });
  // The people kept apart are Admins who are not in the crew, so they are not members of the project.
  cy.request({ url: '/api/admin/groups?pageSize=100', log: false }).its('body.rows').then((rows) => {
    world.admins = rows.find((g) => g.name.toLowerCase() === 'administrators').id;
  });
  cy.then(() => {
    for (const n of apart) admin('PUT', `/people/${world.ids[n]}/groups/${world.admins}`).its('status').should('eq', 200);
    for (const n of ['Alex', ...names]) admin('PUT', `/people/${world.ids[n]}/groups/${world.gid}`).its('status').should('eq', 200);
    admin('PUT', `/brain/projects/${world.pid}/groups/${world.gid}`).its('status').should('eq', 200);
    if (maintainer) admin('PUT', `/brain/projects/${world.pid}/maintainers/${world.ids.Alex}`).its('status').should('eq', 200);
  });
  return world;
}

/** Signs the browser in as Alex (seeded) or as a person `makeProject` made. */
export const as = (world, name) => (name === 'Alex' || name === 'Ed' ? cy.signIn(name) : cy.signInAs(world[name]));

/** A change as the signed-in person, through the console's own route. */
export const send = (method, path, body) => cy.request({ method, url: `${BRAIN}${path}`, headers: H, body, failOnStatusCode: false, log: false });

/** The maintainer's own add, at once; yields `{ memoryId, ... }`. */
export const addMemory = (world, name, body) =>
  send('POST', `/projects/${world.pid}/memories`, { type: 'feedback', name, description: `About ${name}`, body }).then((res) => {
    expect(res.status, JSON.stringify(res.body)).to.eq(201);
    return res.body;
  });


/**
 * A change as another person, while the browser stays signed in as the one looking at the page: the call is made in Node with a sign-in of its own (`console:call`), so a page that is open sees it
 * arrive from the stream. Yields `{ status, body }`.
 */
export const otherCall = (world, name, method, path, body) => {
  const token = name === 'Alex' ? seeded().people.Alex.token : world[name].token;
  return cy.task('console:call', { name, token, method, path: `/brain${path}`, body }, { log: false });
};
