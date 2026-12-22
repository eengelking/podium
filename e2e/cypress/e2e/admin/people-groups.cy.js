// SPEC 8.1 Admin > People and Groups, and "Tables whose entries hold many items" (#1390): creating a person with any number of groups (token shown once),
// search, sorting from the headings, the count buttons and their list dialogs, the actions menu, deleting; a group's people, creating and deleting a group;
// the questions Administrators asks, and a person in several groups on the wall.
import { seeded } from '../../../support/commands';

const H_ADMIN = { 'X-Podium-Admin': '1' };
const nav = 'nav[aria-label="Admin sections"]';

// A row of Admin > People, found by its selection box, so a name that is also part of another cell's words cannot match.
const row = (name) => cy.get(`table[aria-label="People"] input[aria-label="Select ${name}"]`).closest('tr');
const groupsButton = (name) => row(name).find(`button[aria-label$="groups of ${name}"]`);
const openGroups = (name) => groupsButton(name).click();
const groupRow = (name) => cy.get(`table[aria-label="Groups"] button[aria-label="Delete the group ${name}"]`).closest('tr');
const dialog = () => cy.get('[role=dialog]');
const done = () => dialog().contains('button', 'Done').click();
/** Types into a search-to-pick and picks the entry with this name. */
const pick = (input, name) => {
  cy.get(input).type(name);
  cy.contains('[role=option]', name).click();
};
/** The names of the People table, in the order shown. */
const peopleAre = (names) =>
  cy.get('table[aria-label="People"] tbody input[aria-label^="Select "]').should(($c) => expect([...$c].map((c) => c.getAttribute('aria-label').slice('Select '.length))).to.deep.eq(names));
/** The first cell of each row of a table, in the order shown. */
const firstCells = (table, names) => cy.get(`${table} tbody tr`).should(($r) => expect([...$r].map((r) => r.querySelector('td .who, td .sg-name').textContent.replace('built in', ''))).to.deep.eq(names));
const heading = (table, label) => cy.contains(`${table} thead th button`, label);
const createUser = (name) => {
  cy.get('#admin-new-name').type(name);
  cy.contains('button', 'Create user').click();
};
const saved = () => cy.contains('button', 'I have saved it').click();

/** Makes a group through Admin's route and yields its id. The browser is already unlocked. */
const makeGroup = (name) => cy.request({ method: 'POST', url: '/api/admin/groups', headers: H_ADMIN, body: { name } }).then((res) => res.body.group?.id ?? res.body.id);
const groupId = (name) => cy.request('/api/admin/groups?pageSize=100').then((res) => res.body.rows.find((g) => g.name === name).id);
const putInGroup = (person, group) =>
  groupId(group).then((id) => cy.request({ method: 'PUT', url: `/api/admin/people/${seeded().people[person].id}/groups/${id}`, headers: H_ADMIN }).its('status').should('eq', 200));

// The row menu closes when the page scrolls, and Cypress scrolls an element into view before it clicks, so the summary is scrolled to first.
const openMenu = (name) => {
  row(name).find('summary').scrollIntoView().click();
  row(name).find('details').should('have.attr', 'open');
};
// The menu box is position: fixed inside the table's scroll area, which Cypress reads as clipped and scrolls to reach; that scroll closes the menu.
// So an item is clicked with force, after the menu is checked open and the item is checked to exist.
const choose = (label) => cy.get('details[open] .mi').contains(label).click({ force: true });

// Order: the tests below run in order on one server, and a later one reads what an earlier one left (named where it matters); the file resets the server once per describe.
describe('admin: people and groups', () => {
  before(() => cy.resetServer());
  beforeEach(() => cy.openAdmin());

  context('People', () => {
    it('lists the seeded people with a count of their groups and machines, and no group name', () => {
      cy.get('h1').should('have.text', 'People');
      row('Ed').should('contain.text', 'active').and('contain.text', 'Expires');
      groupsButton('Ed').should('have.text', 'No group');
      row('Ed').contains('button', /^3 machines$/);
      groupsButton('Alex').should('have.text', '1 group');
      row('Alex').contains('button', /^1 machine$/);
      row('Alex').find('select').should('not.exist');
      cy.get('table[aria-label="People"]').should('not.contain.text', 'platform');
      // Two people fit one page, so there is no pager (#1684).
      cy.get('table[aria-label="People"] tbody tr').should('have.length', 2);
      cy.get('.apager').should('not.exist');
    });

    it('sorts the list from its headings and keeps the columns where they are', () => {
      const table = () => cy.get('table[aria-label="People"]');
      const th = (label) => heading('table[aria-label="People"]', label).closest('th');
      peopleAre(['Alex', 'Ed']);
      th('Person').should('have.attr', 'aria-sort', 'ascending');
      cy.columnEdges(table).then(({ edges, now }) => {
        heading('table[aria-label="People"]', 'Person').click();
        th('Person').should('have.attr', 'aria-sort', 'descending');
        peopleAre(['Ed', 'Alex']);
        heading('table[aria-label="People"]', 'Groups').click();
        th('Groups').should('have.attr', 'aria-sort', 'ascending');
        th('Person').should('have.attr', 'aria-sort', 'none');
        peopleAre(['Ed', 'Alex']);
        heading('table[aria-label="People"]', 'Groups').click();
        peopleAre(['Alex', 'Ed']);
        heading('table[aria-label="People"]', 'Machines seen').click();
        peopleAre(['Alex', 'Ed']);
        heading('table[aria-label="People"]', 'Machines seen').click();
        peopleAre(['Ed', 'Alex']);
        cy.get('#admin-search').type('ale');
        peopleAre(['Alex']);
        table().should(($t) => expect(edges($t)).to.deep.eq(now));
      });
    });

    it('searches people by name, group and machine', () => {
      cy.get('#admin-search').should('have.attr', 'placeholder', 'Name, group or machine').type('ale');
      peopleAre(['Alex']);
      cy.get('#admin-search').clear().type('platform');
      peopleAre(['Alex']);
      cy.get('#admin-search').clear().type('build-pi');
      peopleAre(['Ed']);
      cy.get('#admin-search').clear().type('nobody here');
      cy.contains('No one matches “nobody here”.');
      cy.get('#admin-search').clear();
      peopleAre(['Alex', 'Ed']);
    });

    it('opens a person’s machines from the count, searchable and sortable, and returns to the count', () => {
      row('Ed').contains('button', '3 machines').click();
      dialog().should('contain.text', 'Machines seen for Ed').and('contain.text', '3 machines, at most 10 kept').and('contain.text', 'A machine unseen for 30 days is dropped at their next report.');
      const table = '[role=dialog] table[aria-label="Machines seen for Ed"]';
      // A machine is listed as its name and the start of its id; the seed's ids all start the same.
      firstCells(table, ['build-pi (e2e0)', 'ci-runner-01 (e2e0)', 'ed-mbp (e2e0)']);
      heading(table, 'Machine').click();
      firstCells(table, ['ed-mbp (e2e0)', 'ci-runner-01 (e2e0)', 'build-pi (e2e0)']);
      heading(table, 'Last seen').click().closest('th').should('have.attr', 'aria-sort', 'ascending');
      cy.get(`${table} tbody tr`).should('have.length', 3);
      cy.get('[role=dialog] .apager').should('not.exist');
      cy.get('#dlg-find').type('runner');
      firstCells(table, ['ci-runner-01 (e2e0)']);
      cy.get('#dlg-find').clear().type('zzz');
      dialog().should('contain.text', 'No machine matches “zzz”. Clear the search to see them all.');
      done();
      dialog().should('not.exist');
      cy.focused().should('have.attr', 'aria-label', '3 machines seen for Ed');
    });

    it('creates a person with no group and shows the token once, until it is saved', () => {
      createUser('Priya');
      // TLS is on (#683), so a new person's box holds the token and the reporter config.
      cy.contains('Token and reporter config for Priya');
      cy.contains('button', 'Copy token');
      cy.contains('button', 'Copy token settings').should('not.exist');
      cy.contains('button', 'Download reporter config');
      saved();
      cy.contains('Token and reporter config for Priya').should('not.exist');
      row('Priya').should('contain.text', 'none yet');
      groupsButton('Priya').should('have.text', 'No group');
      cy.contains(`${nav} button.navbtn`, 'People').find('.n').should('have.text', '3');
    });

    it('marks the name field for a name that is empty or taken', () => {
      cy.contains('button', 'Create user').click();
      cy.get('[role=alert]').should('have.text', 'Enter a name.');
      cy.get('#admin-new-name').should('have.attr', 'aria-invalid', 'true');
      createUser('Ed');
      cy.get('[role=alert]').should('have.text', 'That name is already taken');
      cy.get('#admin-new-name').should('have.attr', 'aria-invalid', 'true');
    });

    it('adds a group in the person’s list, saved at once, kept after a reload and recorded in the Admin log', () => {
      openGroups('Priya');
      dialog().should('contain.text', 'Groups of Priya').and('contain.text', 'In no group').and('contain.text', 'No group yet. Search above to add one.');
      cy.get('#dlg-add').type('Plat');
      // One entry means the answer for what was typed has arrived, so Enter picks it.
      cy.get('[role=dialog] [role=option]').should('have.length', 1).and('contain.text', 'platform');
      cy.get('#dlg-add').type('{enter}');
      cy.contains('[role=dialog] [role=status]', 'Added platform. It is in the Admin log.');
      dialog().should('contain.text', 'In 1 group');
      firstCells('[role=dialog] table[aria-label="Groups of Priya"]', ['platform']);
      cy.get('#dlg-add').type('Plat');
      cy.contains('[role=option]', 'platform').should('have.attr', 'aria-disabled', 'true').and('contain.text', 'Already in it');
      // Escape shuts the list of the search first, and the dialog stays.
      cy.get('#dlg-add').type('{esc}').should('have.attr', 'aria-expanded', 'false');
      dialog().should('be.visible');
      cy.get('#dlg-find').type('zzz');
      dialog().should('contain.text', 'None of their groups matches “zzz”. Clear the search to see them all.');
      done();
      cy.focused().should('have.attr', 'aria-label', '1 group: groups of Priya');
      cy.reload();
      cy.adminPage('People');
      groupsButton('Priya').should('have.text', '1 group');
      cy.adminPage('Admin log');
      cy.contains('td', 'Priya added to platform');
    });

    it('removes a group in the person’s list, and records it', () => {
      openGroups('Priya');
      dialog().find('button[aria-label="Remove Priya from platform"]').should('have.text', 'Remove').click();
      cy.contains('[role=dialog] [role=status]', 'Removed platform. It is in the Admin log.');
      dialog().should('contain.text', 'No group yet.');
      done();
      groupsButton('Priya').should('have.text', 'No group');
      cy.adminPage('Admin log');
      cy.contains('td', 'Priya removed from platform');
    });

    it('asks before it rotates a token, and shows the new one once', () => {
      openMenu('Priya');
      choose('Rotate token');
      cy.contains('Rotate Priya’s token?');
      cy.contains('.callout p', 'Priya and the maintainers of their projects are told that you replaced it and were shown it.');
      cy.contains('button', 'Cancel').click();
      cy.contains('Rotate Priya’s token?').should('not.exist');
      openMenu('Priya');
      choose('Rotate token');
      cy.contains('.callout button', 'Rotate token').click();
      cy.contains('Token for Priya');
    });

    it('revokes a token, then offers to issue a new one; the certificate actions are enabled because TLS is on', () => {
      openMenu('Priya');
      cy.contains('button.mi', 'Reissue config…').should('be.enabled');
      choose('Revoke token');
      cy.contains('.callout', 'Revoke Priya’s token?').contains('button', 'Revoke token').click();
      row('Priya').should('contain.text', 'revoked');
      openMenu('Priya');
      cy.contains('button.mi', 'Issue new token').should('be.enabled');
    });

    // Priya's token was revoked by the test above.
    it('shows a revoked person’s groups as read-only and says why', () => {
      openGroups('Priya');
      dialog().should('contain.text', 'Their token is revoked. Issue a new token to change their groups.');
      cy.get('#dlg-add').should('be.disabled');
      done();
    });

    it('opens a menu with the keyboard, moves with Down, Up, Home and End, skips what is disabled, and closes it with Escape', () => {
      const K = Cypress.Keyboard.Keys;
      // Tab from the row's groups count to its Actions button, as a keyboard user would.
      const tabToActions = (n = 0) => {
        cy.focused().then(($f) => {
          if ($f.attr('aria-label') === 'Actions for Alex') return;
          expect(n, 'tab stops before the Actions button').to.be.lessThan(12);
          cy.press(K.TAB);
          tabToActions(n + 1);
        });
      };
      groupsButton('Alex').focus();
      tabToActions();
      cy.press(K.SPACE);
      row('Alex').find('details').should('have.attr', 'open');
      const item = () => cy.focused().invoke('text');
      // A key is pressed only after the page has drawn the focus move of the one before (a frame), so none can arrive mid-update.
      const press = (key) => {
        cy.window({ log: false }).then((win) => new Promise((resolve) => win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve()))));
        cy.press(key);
      };
      // Opening the menu puts focus on its first enabled item.
      item().should('eq', 'Rotate token');
      press(K.DOWN);
      item().should('eq', 'Revoke token');
      press(K.UP);
      item().should('eq', 'Rotate token');
      press(K.END);
      item().should('eq', 'Delete…');
      press(K.HOME);
      item().should('eq', 'Rotate token');
      // TLS is on (#683), so the certificate actions are enabled and Down from Revoke token lands on the first of them.
      press(K.DOWN);
      item().should('eq', 'Revoke token');
      press(K.DOWN);
      item().should('eq', 'Download certificate');
      cy.press(K.ESC);
      row('Alex').find('details').should('not.have.attr', 'open');
      cy.focused().should('have.attr', 'aria-label', 'Actions for Alex');
    });

    it('deletes a person in a dialog that names them', () => {
      openMenu('Priya');
      choose('Delete…');
      dialog().should('contain.text', 'Delete Priya?').and('contain.text', 'Their group memberships are removed.');
      dialog().contains('button', 'Cancel').click();
      row('Priya').should('exist');
      openMenu('Priya');
      choose('Delete…');
      dialog().contains('button', /^Delete$/).click();
      cy.get('input[aria-label="Select Priya"]').should('not.exist');
    });

    it('deletes the selected people in one go, naming how many', () => {
      createUser('Bulk One');
      saved();
      createUser('Bulk Two');
      saved();
      cy.get('input[aria-label="Select Bulk One"]').check();
      cy.get('input[aria-label="Select Bulk Two"]').check();
      cy.get('[role=group][aria-label="Selected people"]').should('contain.text', '2 selected').and('contain.text', 'Delete 2…');
      cy.contains('button', 'Delete 2…').click();
      dialog().should('contain.text', 'Delete 2 people?');
      dialog().contains('button', 'Delete 2 people').click();
      cy.get('input[aria-label="Select Bulk One"]').should('not.exist');
      cy.get('input[aria-label="Select Bulk Two"]').should('not.exist');
      row('Ed').should('exist');
    });
  });

  context('Groups', () => {
    beforeEach(() => cy.adminPage('Groups'));

    it('shows the built-in Administrators group, whose greyed Delete says why, and platform with a count', () => {
      groupRow('administrators').should('contain.text', 'built in').and('not.contain.text', 'Admin (secret)').contains('button', /^No one$/);
      cy.get('button[aria-label="Delete the group administrators"]').should('have.attr', 'aria-disabled', 'true').and('not.be.disabled').focus();
      cy.contains('[role=tooltip]', 'administrators is built in. It cannot be renamed or deleted.').should('be.visible');
      cy.get('button[aria-label="Delete the group administrators"]').click();
      cy.get('[role=dialog]').should('not.exist');
      groupRow('platform').contains('button', /^1 person$/);
      // A channel is kept once made, so a group down to one person still has its channel (#1487); the seed's platform had two.
      groupRow('platform').should('contain.text', 'Private channel of the same name');
      // Administrators always has its channel, whatever the number of Admins (#1493).
      groupRow('administrators').should('contain.text', 'Channel always on, cannot be archived or renamed').and('not.contain.text', 'No channel yet');
      cy.get('table[aria-label="Groups"]').should('not.contain.text', 'Alex');
      cy.contains("A person in several groups is in each one's People count and listed under each on the wall. Their spend is counted once, in the group they have been in longest.");
    });

    it('sorts the groups from the Group and People headings', () => {
      const table = 'table[aria-label="Groups"]';
      firstCells(table, ['administrators', 'platform']);
      heading(table, 'Group').click();
      firstCells(table, ['platform', 'administrators']);
      heading(table, 'People').click().closest('th').should('have.attr', 'aria-sort', 'ascending');
      firstCells(table, ['administrators', 'platform']);
      heading(table, 'People').click().closest('th').should('have.attr', 'aria-sort', 'descending');
      firstCells(table, ['platform', 'administrators']);
    });

    it('lists a group’s people from the count, and adds and removes one there', () => {
      groupRow('platform').contains('button', '1 person').click();
      dialog().should('contain.text', 'People in platform');
      const table = '[role=dialog] table[aria-label="People in platform"]';
      firstCells(table, ['Alex']);
      cy.get(table).should('contain.text', 'active');
      pick('#dlg-person', 'Ed');
      cy.contains('[role=dialog] [role=status]', 'Added Ed. It is in the Admin log.');
      firstCells(table, ['Alex', 'Ed']);
      cy.get('#dlg-person').type('Ed');
      cy.contains('[role=option]', 'Ed').should('have.attr', 'aria-disabled', 'true').and('contain.text', 'Already in it');
      cy.get('#dlg-person').type('{esc}').should('have.attr', 'aria-expanded', 'false');
      cy.get('#dlg-find').type('ale');
      firstCells(table, ['Alex']);
      cy.get('#dlg-find').clear();
      firstCells(table, ['Alex', 'Ed']);
      dialog().find('button[aria-label="Remove Ed from platform"]').click();
      cy.contains('[role=dialog] [role=status]', 'Removed Ed. It is in the Admin log.');
      firstCells(table, ['Alex']);
      done();
      cy.focused().should('have.attr', 'aria-label', '1 person in platform');
    });

    it('creates a group, lists it, and deletes it in a dialog', () => {
      cy.get('#admin-new-group').type('frontend');
      cy.contains('button', 'Create group').click();
      groupRow('frontend').contains('button', /^No one$/);
      cy.get('button[aria-label="Delete the group frontend"]').click();
      dialog().should('contain.text', 'Delete the group frontend?').and('contain.text', 'No one is in it.');
      dialog().contains('button', 'Cancel').click();
      groupRow('frontend').should('exist');
      cy.get('button[aria-label="Delete the group frontend"]').click();
      dialog().contains('button', 'Delete group').click();
      dialog().should('not.exist');
      cy.get('button[aria-label="Delete the group frontend"]').should('not.exist');
    });

    it('shows the name format, folds a capital, and gives the reason a name is refused (#1504)', () => {
      cy.get('#admin-new-group').should('have.attr', 'maxlength', '40').and('have.attr', 'aria-describedby', 'admin-new-group-format');
      cy.get('#admin-new-group-format').should('contain.text', '1 to 40 lowercase letters, digits or hyphens');
      cy.get('#admin-new-group').type('Front End');
      cy.contains('button', 'Create group').click();
      cy.contains('[role=alert]', 'A group name is 1 to 40 lowercase letters, digits or hyphens, and starts with a letter or digit.');
      cy.get('#admin-new-group').should('have.attr', 'aria-invalid', 'true').clear().type('General');
      cy.contains('button', 'Create group').click();
      cy.contains('[role=alert]', '"general" is reserved.');
      cy.get('#admin-new-group').clear().type('Design-Team');
      cy.contains('button', 'Create group').click();
      groupRow('design-team').contains('button', /^No one$/);
      cy.get('#admin-new-group').clear().type('DESIGN-team');
      cy.contains('button', 'Create group').click();
      cy.contains('[role=alert]', 'That group already exists');
      cy.get('button[aria-label="Delete the group design-team"]').click();
      dialog().contains('button', 'Delete group').click();
      dialog().should('not.exist');
    });

    it('renames a group in a dialog, folds a capital, gives each refusal its reason, frees the old name and logs it (#1487)', () => {
      // Its own group, so the others in this file keep platform as it was.
      cy.get('#admin-new-group').type('crew');
      cy.contains('button', 'Create group').click();
      groupRow('crew').contains('button', /^No one$/);
      // Two people make its channel, which the rename's line is read from.
      putInGroup('Ed', 'crew');
      putInGroup('Alex', 'crew');
      cy.get('button[aria-label="Rename the group administrators, not allowed"]').should('have.attr', 'aria-disabled', 'true').and('not.be.disabled').click();
      cy.get('[role=dialog]').should('not.exist');
      cy.get('button[aria-label="Rename the group crew"]').click();
      dialog().should('contain.text', 'Rename the group crew').and('contain.text', 'The old name is free at once.').and('contain.text', 'Everyone in the group is told');
      cy.get('#admin-rename-group').should('have.value', 'crew').and('have.attr', 'maxlength', '40');
      // Each refusal says why on the field, and the group is as it was.
      cy.get('#admin-rename-group').clear().type('administrators');
      dialog().contains('button', 'Rename group').click();
      cy.contains('[role=dialog] [role=alert]', 'That group already exists');
      cy.get('#admin-rename-group').should('have.attr', 'aria-invalid', 'true').clear().type('platform');
      dialog().contains('button', 'Rename group').click();
      cy.contains('[role=dialog] [role=alert]', 'That group already exists');
      cy.get('#admin-rename-group').clear().type('Two Words');
      dialog().contains('button', 'Rename group').click();
      cy.contains('[role=dialog] [role=alert]', 'A group name is 1 to 40 lowercase letters, digits or hyphens, and starts with a letter or digit.');
      cy.get('#admin-rename-group').clear().type('general');
      dialog().contains('button', 'Rename group').click();
      cy.contains('[role=dialog] [role=alert]', '"general" is reserved.');
      cy.get('#admin-rename-group').clear().type('Site-Team');
      cy.get('#admin-rename-group').should('have.value', 'site-team');
      dialog().contains('button', 'Rename group').click();
      dialog().should('not.exist');
      groupRow('site-team').contains('button', /^2 people$/);
      groupRow('site-team').should('contain.text', 'Private channel of the same name');
      cy.get('button[aria-label="Delete the group crew"]').should('not.exist');
      // The channel keeps one permanent line of it, who and from what to what, which a member reads from the same page the channel is read from.
      // Ed reads it from outside the browser: his sign-in in this browser would end the Admin session the rest of the test uses (#1547).
      groupId('site-team').then((id) => {
        cy.task('respond:as', { as: 'Ed', method: 'GET', path: `/chat/group-channels/${id}/messages` }, { log: false }).its('body.items').then((items) => {
          const renamed = items.filter((i) => i.kind === 'line' && i.line.action === 'renamed').map((i) => i.line);
          expect(renamed).to.have.length(1);
          expect(renamed[0]).to.include({ by: 'Admin', from: 'crew', to: 'site-team' });
        });
      });
      // The old name is free at once, and the rename is in the Admin log with who did it, never a message.
      cy.get('#admin-new-group').type('crew');
      cy.contains('button', 'Create group').click();
      groupRow('crew').contains('button', /^No one$/);
      cy.adminPage('Admin log');
      cy.contains('tr', 'Renamed the group crew to site-team');
      // An archived (deleted) group cannot be renamed, and the answer says so.
      groupId('crew').then((id) => {
        cy.request({ method: 'DELETE', url: `/api/admin/groups/${id}`, headers: H_ADMIN }).its('status').should('eq', 200);
        cy.request({ method: 'PUT', url: `/api/admin/groups/${id}`, headers: H_ADMIN, body: { name: 'other' }, failOnStatusCode: false }).then((res) => {
          expect(res.status).to.eq(409);
          expect(res.body.code).to.eq('archived');
          expect(res.body.error).to.eq('That group is archived (deleted) and cannot be renamed. Unarchive it first.');
        });
      });
      groupId('site-team').then((id) => cy.request({ method: 'DELETE', url: `/api/admin/groups/${id}`, headers: H_ADMIN }).its('status').should('eq', 200));
    });

    it('says that deleting a group archives it, who stays in it and how many are then in no group (#1433)', () => {
      cy.get('button[aria-label="Delete the group platform"]').click();
      dialog().should('contain.text', 'Deleting it archives it. Its 1 person stays in it.').and('contain.text', 'While it is archived it gives them no access to its projects, and they are in no group.').and('contain.text', 'The archive is one entry in the Admin log.');
      dialog().should('not.contain.text', 'leaves it').and('not.contain.text', 'Each removal is recorded');
      dialog().contains('button', 'Cancel').click();
      groupRow('platform').should('exist');
    });

    it('shows the group on the wall as a band', () => {
      cy.visit('/#/');
      cy.get('[aria-label="Group by"]').contains('button', 'Group').click();
      cy.contains('button.bh', 'platform');
    });
  });
});

describe('admin: creating a person with several groups', () => {
  // Long names, so that six of them cannot sit in one row of chips.
  const names = ['alpha-platform-group', 'bravo-platform-group', 'charlie-platform-group', 'delta-platform-group', 'echo-platform-group', 'foxtrot-platform-group'];
  before(() => {
    cy.resetServer();
    cy.unlockAdmin();
    names.forEach((n) => makeGroup(n));
  });
  beforeEach(() => cy.openAdmin());

  const chips = () => cy.get('[role=group][aria-label="Picked groups"]');

  it('picks groups as one row of chips with the rest behind “+N more”, which opens them as a list', () => {
    cy.get('#admin-new-name').type('Nia');
    names.forEach((n) => {
      pick('#new-g', n);
      cy.get('#new-g').should('have.value', '').and('have.attr', 'aria-expanded', 'false');
    });
    cy.get('#new-g').type(names[0]);
    cy.contains('[role=option]', names[0]).should('have.attr', 'aria-disabled', 'true').and('contain.text', 'Already chosen');
    cy.get('#new-g').type('{esc}').clear().blur();
    chips().should(($row) => {
      const shown = $row.find('button[aria-label^="Remove "]').length;
      const more = /^\+(\d+) more$/.exec($row.find('button[aria-haspopup=dialog]').text());
      expect(more, 'a +N more button').to.not.eq(null);
      expect(shown + Number(more[1]), 'shown and hidden make all six').to.eq(6);
      const middles = [...$row[0].children].map((c) => Math.round(c.getBoundingClientRect().top + c.getBoundingClientRect().height / 2));
      expect(Math.max(...middles) - Math.min(...middles), 'one row').to.be.at.most(2);
    });
    chips().find('button[aria-label$="show all 6 picked groups"]').click();
    dialog().should('contain.text', 'Groups for the new person').and('contain.text', '6 groups picked').and('contain.text', 'They are added when you create the user.');
    cy.get('#dlg-find').type('foxtrot');
    firstCells('[role=dialog] table[aria-label="Groups for the new person"]', ['foxtrot-platform-group']);
    dialog().find('button[aria-label="Remove foxtrot-platform-group"]').click();
    cy.contains('[role=dialog] [role=status]', 'Removed foxtrot-platform-group.');
    dialog().should('contain.text', '5 groups picked');
    done();
    cy.contains('button', 'Create user').click();
    cy.contains('Token and reporter config for Nia');
    saved();
    groupsButton('Nia').should('have.text', '5 groups').click();
    firstCells('[role=dialog] table[aria-label="Groups of Nia"]', names.slice(0, 5));
    done();
    cy.adminPage('Admin log');
    cy.contains('td', 'Nia added to alpha-platform-group (when created)');
  });

  it('takes a chip off with its X', () => {
    pick('#new-g', names[0]);
    pick('#new-g', names[1]);
    chips().find(`button[aria-label="Remove ${names[0]}"]`).click();
    chips().find(`button[aria-label="Remove ${names[0]}"]`).should('not.exist');
    chips().find(`button[aria-label="Remove ${names[1]}"]`).should('exist');
  });

  it('asks before it creates a person as an Administrator', () => {
    cy.get('#admin-new-name').type('Omar');
    pick('#new-g', 'administrators');
    cy.contains('button', 'Create user').click();
    cy.contains('.callout', 'Create Omar as an Administrator?').contains('button', 'Cancel').click();
    cy.contains('Create Omar as an Administrator?').should('not.exist');
    cy.get('input[aria-label="Select Omar"]').should('not.exist');
    cy.contains('button', 'Create user').click();
    cy.contains('.callout button', 'Create Administrator').click();
    cy.contains('Token and reporter config for Omar');
    saved();
    row('Omar').should('contain.text', '(administrator)');
  });
});

// A person in two groups changes what the other tests read, so it runs on a server of its own.
describe('admin: a person in several groups on the wall', () => {
  before(() => {
    cy.resetServer();
    cy.unlockAdmin();
    makeGroup('aardvark');
    // Alex joined Platform in the seed, so Platform is the group Alex has been in longest.
    putInGroup('Alex', 'aardvark');
  });

  const wall = () => {
    cy.openConsole('#/');
    cy.get('[aria-label="Group by"]').contains('button', 'Group').click();
  };
  const leave = (group) => {
    cy.openAdmin();
    openGroups('Alex');
    dialog().find(`button[aria-label="Remove Alex from ${group}"]`).click();
    cy.contains('[role=dialog] [role=status]', `Removed ${group}. It is in the Admin log.`);
    done();
  };

  const band = (group) => cy.get(`section.pband[aria-label="${group}"]`);
  const removeFromGroup = (person, group) =>
    groupId(group).then((id) => cy.request({ method: 'DELETE', url: `/api/admin/people/${seeded().people[person].id}/groups/${id}`, headers: H_ADMIN }).its('status').should('eq', 200));

  it('lists the person under each group they are in, and counts their spend once, in the group they have been in longest (#1491)', () => {
    cy.openAdmin();
    groupsButton('Alex').should('have.text', '2 groups');
    wall();
    band('platform').find('.h').should('contain.text', 'Alex');
    band('aardvark').find('.h').should('contain.text', 'Alex');
    band('platform').should('contain.text', '1 live').and('not.contain.text', 'counted in another group');
    band('aardvark').should('contain.text', '1 live').and('contain.text', '1 person is counted in another group');
    band('aardvark').find('.spend').should('have.attr', 'title').and('contain', 'Alex (platform)');
  });

  /** A figure such as "$1.55" or "$1.55 40%" in cents, and the same for a report's number of dollars. */
  const cents = (text) => Math.round(Number(/\$([\d.]+)/.exec(text)[1]) * 100);
  const toCents = (usd) => Math.round(usd * 100);
  const sum = (list) => list.reduce((n, v) => n + v, 0);
  const todayTable = (by) => `table[aria-label="Spend today, by ${by}"]`;
  const report = (path) => cy.request({ url: `/api/admin/reports/${path}`, headers: H_ADMIN }).its('body');
  const rowOf = (body, key) => body.rows.find((r) => r.key === key);

  // Alex is the only person in platform and in aardvark, and platform is the one held longest. Each part is rounded to the cent, so a sum of
  // parts may differ from the rounded total by a cent.
  it('shows that spend in that group only on the wall, the Spend page and the reports, and the totals add up (#1518)', () => {
    cy.openAdmin('Spend');
    // The Spend page: by person Alex has an amount, by group the whole of it is platform's and aardvark has no row.
    const today = 'section[aria-labelledby="admin-spend-h"]';
    cy.get(`${today} [role=group][aria-label="Show as"]`).contains('button', 'Table').click();
    cy.get(todayTable('person')).contains('tbody tr', 'Alex').find('td.n').eq(1).invoke('text').should('match', /^\$\d/).then((alexText) => {
      const alex = cents(alexText);
      expect(alex, 'Alex has spent something').to.be.greaterThan(0);

      cy.get(`${today} [role=group][aria-label="Group by"]`).contains('button', 'Groups').click();
      cy.contains('A person in several groups is counted once, in the group they have been in longest, so these rows add up to the total.');
      cy.get(todayTable('group')).contains('tbody tr', 'platform').find('td.n').eq(1).should('have.text', alexText);
      cy.get(`${todayTable('group')} tbody`).should('not.contain.text', 'aardvark');
      cy.get(todayTable('group')).should(($t) => {
        const rows = [...$t.find('tbody tr')].map((r) => cents(r.querySelectorAll('td.n')[1].textContent));
        expect(sum(rows), 'the group rows add up to the Total row').to.be.closeTo(cents($t.find('tfoot tr').text()), 1);
      });

      // The wall: platform's band has the amount, aardvark's has none of it and says so, and the bands add up to the tile.
      wall();
      band('platform').find('.spend .v').should('contain.text', alexText);
      band('aardvark').find('.spend .v').should('contain.text', '$0.00');
      band('aardvark').should('contain.text', '1 person is counted in another group');
      cy.get('body').should(($b) => {
        const bands = [...$b.find('section.pband .spend .v')].map((v) => cents(v.textContent));
        const tile = cents($b.find('.kpi:contains("Est. cost today") .v').text());
        expect(sum(bands), 'the bands add up to Est. cost today').to.be.closeTo(tile, 1);
      });

      // The reports, each checked against its own total.
      report('spend?breakdown=group').then((body) => {
        expect(toCents(rowOf(body, 'platform').costUsd), 'platform in Spend over time').to.eq(alex);
        expect(rowOf(body, 'aardvark'), 'no row for aardvark').to.eq(undefined);
        expect(sum(body.rows.map((r) => r.costUsd)), 'the group rows add up to the total').to.be.closeTo(body.total.costUsd, 0.01);
      });
      report('spend?breakdown=person').then((body) => expect(toCents(rowOf(body, 'Alex').costUsd)).to.eq(alex));
      report('spend?breakdown=person&group=aardvark').its('rows').should('deep.eq', []);
      report('spend/today/platform?group=1').then((body) => {
        expect(toCents(body.total)).to.eq(alex);
        expect(body.byPerson.map((p) => p.owner)).to.deep.eq(['Alex']);
      });
      report('spend/today/aardvark?group=1').its('total').should('eq', 0);
      report('spend/projection?by=group').then((body) => {
        const keys = body.rows.map((r) => r.key);
        expect(keys).to.include('platform').and.not.include('aardvark');
      });
      report('people').then((body) => expect(body.rows.find((r) => r.person === 'Alex').group).to.eq('platform'));
    });

    // The same breakdown as a person reads it on the page.
    cy.openAdmin('Spend');
    cy.get('section[aria-labelledby="rep-spend-r"]').should('exist');
    cy.contains('label', 'Break down by').parent().find('select').select('Group');
    cy.get('section[aria-labelledby="rep-spend-r"] table tbody').should('contain.text', 'platform').and('not.contain.text', 'aardvark');
  });

  it('shows a membership change and a group delete on the open wall with no refresh (#1491)', () => {
    cy.unlockAdmin();
    wall();
    band('aardvark').should('exist');
    // Another browser's change reaches this open page over the stream: the page is never reloaded.
    makeGroup('zebra');
    putInGroup('Alex', 'zebra');
    band('zebra').find('.h').should('contain.text', 'Alex');
    removeFromGroup('Alex', 'zebra');
    band('zebra').should('not.exist');
    putInGroup('Alex', 'zebra');
    band('zebra').should('exist');
    // Deleting a group archives it: its band leaves, and Alex stays under the others.
    groupId('zebra').then((id) => cy.request({ method: 'DELETE', url: `/api/admin/groups/${id}`, headers: H_ADMIN }).its('status').should('eq', 200));
    band('zebra').should('not.exist');
    band('aardvark').should('exist');
    band('platform').should('exist');
  });

  it('moves the person to the group they stay in when they leave the other', () => {
    leave('platform');
    wall();
    cy.contains('button.bh', 'aardvark');
    cy.contains('button.bh', 'platform').should('not.exist');
    band('aardvark').should('not.contain.text', 'counted in another group');
  });

  it('puts a person with no group under Unassigned', () => {
    leave('aardvark');
    wall();
    cy.contains('button.bh', 'Unassigned').should('contain.text', '11 live');
    cy.contains('button.bh', 'aardvark').should('not.exist');
  });
});

// Order: each test reads the Administrators the one before it left.
describe('admin: Administrators', () => {
  before(() => cy.resetServer());

  const adminsDialog = () => {
    cy.adminPage('Groups');
    cy.get('table[aria-label="Groups"] button[aria-label$=" in administrators"]').click();
  };

  it('asks before it adds a person, from the group’s people', () => {
    cy.openAdmin();
    adminsDialog();
    dialog().should('contain.text', 'No one here can open Admin with their own token. The admin secret still opens it.');
    pick('#dlg-person', 'Alex');
    cy.contains('[role=dialog] .callout', 'Add Alex to Administrators?').contains('button', 'Cancel').click();
    dialog().should('not.contain.text', 'Add Alex to Administrators?').and('contain.text', 'No one yet. Search above to add a person.');
    pick('#dlg-person', 'Alex');
    cy.contains('[role=dialog] .callout button', 'Add to Administrators').click();
    cy.contains('[role=dialog] [role=status]', 'Added Alex. It is in the Admin log.');
    dialog().should('contain.text', '1 person here can open Admin with their own token. The admin secret also opens it.');
    dialog().find('button[aria-label="Remove Alex from administrators"]').should('have.text', 'Remove…');
    done();
    cy.get('button[aria-label="1 person in administrators"]').should('exist');
  });

  it('refuses to remove the last Administrator, and says why', () => {
    cy.openAdmin();
    openGroups('Alex');
    dialog().find('button[aria-label="Remove Alex from administrators"]').click();
    cy.contains('[role=dialog] .callout', 'Remove Alex from Administrators?').should('contain.text', 'They stay in their other group, platform.').contains('button', 'Remove from Administrators').click();
    cy.contains('[role=dialog] [role=alert]', 'Alex is the last person in administrators who can sign in. Add another person to it first.');
    firstCells('[role=dialog] table[aria-label="Groups of Alex"]', ['administrators', 'platform']);
    done();
    groupsButton('Alex').should('have.text', '2 groups');
  });

  it('asks before it adds and before it removes another Administrator, from the person’s groups', () => {
    cy.openAdmin();
    openGroups('Ed');
    pick('#dlg-add', 'administrators');
    cy.contains('[role=dialog] .callout', 'Add Ed to Administrators?').contains('button', 'Add to Administrators').click();
    cy.contains('[role=dialog] [role=status]', 'Added administrators. It is in the Admin log.');
    dialog().find('button[aria-label="Remove Ed from administrators"]').click();
    cy.contains('[role=dialog] .callout', 'Remove Ed from Administrators?').should('contain.text', 'Their open Admin session locks. They are then in no group.').contains('button', 'Remove from Administrators').click();
    cy.contains('[role=dialog] [role=status]', 'Removed administrators. It is in the Admin log.');
    done();
    groupsButton('Ed').should('have.text', 'No group');
  });

  it('sends an Administrator who removes themselves to the sign-in, with Admin locked', () => {
    cy.unlockAdmin();
    putInGroup('Ed', 'administrators');
    cy.clearCookies();
    cy.request({ method: 'POST', url: '/api/admin/unlock', headers: H_ADMIN, body: { name: 'Alex', token: seeded().people.Alex.token }, log: false }).its('status', { log: false }).should('eq', 200);
    cy.visit('/#/admin');
    openGroups('Alex');
    dialog().find('button[aria-label="Remove Alex from administrators"]').click();
    cy.contains('[role=dialog] .callout', 'Remove yourself from Administrators?').should('contain.text', 'this Admin session locks as soon as you confirm').contains('button', 'Remove from Administrators').click();
    cy.get('#admin-name').should('be.visible');
    cy.contains('You are no longer in Administrators, so Admin is locked.');
    cy.get('[role=dialog]').should('not.exist');
    cy.request({ url: '/api/admin/settings', failOnStatusCode: false }).its('status').should('eq', 401);
  });
});

describe('admin: long lists of groups', () => {
  const teams = Array.from({ length: 25 }, (_, i) => `team-${String(i + 1).padStart(2, '0')}`);
  before(() => {
    cy.resetServer();
    cy.unlockAdmin();
    teams.forEach((n) => makeGroup(n));
    // With Platform that is 26 groups for Ed, and 27 groups in all.
    [...teams, 'platform'].forEach((n) => putInGroup('Ed', n));
  });
  beforeEach(() => cy.openAdmin());

  it('shows eight entries of a search and says how many there are', () => {
    openGroups('Alex');
    cy.get('#dlg-add').click();
    cy.get('[role=dialog] [role=option]').should('have.length', 8);
    dialog().should('contain.text', 'Showing 8 of 27. Type more to narrow.');
    cy.get('#dlg-add').type('no such group');
    dialog().should('contain.text', 'No group matches “no such group”.');
  });

  // The 25/26 boundary of the pager (#1684): 26 rows are paged, 25 are not.
  it('pages a person’s groups, and drops the pager when a removal leaves 25 rows', () => {
    groupsButton('Ed').should('have.text', '26 groups').click();
    cy.get('#admin-dlg-size').select('25');
    cy.contains('[role=dialog] .apager', 'Showing 1 to 25 of 26');
    cy.get('#admin-dlg-prev').should('have.text', 'Back').and('be.disabled');
    cy.get('#admin-dlg-next').should('have.text', 'Next').click();
    cy.contains('[role=dialog] .apager', 'Showing 26 to 26 of 26');
    firstCells('[role=dialog] table[aria-label="Groups of Ed"]', ['team-25']);
    dialog().find('button[aria-label="Remove Ed from team-25"]').click();
    // Page 2 is gone with its row, so the list is back on its first page with all 25 and no pager.
    cy.get('[role=dialog] table[aria-label="Groups of Ed"] tbody tr').should('have.length', 25);
    cy.get('[role=dialog] .apager').should('not.exist');
    done();
    groupsButton('Ed').should('have.text', '25 groups');
  });

  it('says a person in every group is in every group', () => {
    putInGroup('Ed', 'team-25');
    putInGroup('Ed', 'administrators');
    cy.reload();
    cy.get(nav);
    openGroups('Ed');
    dialog().should('contain.text', 'They are in every group. Create another on the Groups page.');
    cy.get('#dlg-add').should('be.disabled');
  });
});
