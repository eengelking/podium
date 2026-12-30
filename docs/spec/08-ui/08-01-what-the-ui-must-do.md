---
title: "8.1 What the UI must do"
description: "The UI's requirements, one line each, from the page frame through the Admin pages, responding and the orchestrator page."
group: "Reference"
section: "8.1"
order: 1
---

# 8.1 What the UI must do

Each line below is a requirement. The sections run from the page frame (shell, wall, board) through the Admin
pages, responding, the orchestrator page and the right panel.

## Shell

**Top bar**
- Logo and name, which are one link to the fleet page (`#/`, accessible name "Podium, fleet"), then Fleet,
  Board and History buttons, then Chat while orchestrator messaging is on (it replaced Traffic, #1034) and Admin for a signed-in Administrator (below). Each leaves the wall as it is when already there.
- Fleet returns to the wall from the board or an orchestrator's page.
- The button for the page you are on is left off, since its pill already names it: no Fleet on the wall, no
  Board on the board, no History in History, no Admin in Admin, no Chat on Chat and no My reporters link on
  My reporters (#468; Traffic and My reporters were shown as the current page until then).
- History and Admin draw this same top bar (#452, #468), so their buttons, connection pill and Sign in match the
  other pages. Neither has a Hide top bar control or wall mode button, because they have no wall and the bar is one
  line; the `\` shortcut does nothing there. The Chat link shows while orchestrator messaging is on, signed in
  or not, and the My reporters link while a person is signed in (#470, #684: with messaging off it counts nothing, but a revoked reporter and an Admin's reads are on its page). The My memories link (#1402) sits beside My reporters while the Admin's Brain flag is on and a person is signed in, and is left off My memories itself. The My usage link (#726) sits beside it while the `my-usage` flag is on and a person is signed in, and is left off My usage itself.
- On Admin the bar's Sign in is the sign-in to respond, the same as everywhere. It does not unlock Admin: the
  Admin session is its own unlock, with its own form on the locked screen and Lock Admin at the bottom of the Admin
  menu. The locked, disabled and checking screens keep the same bar. There is no "Back to fleet" link; Fleet is
  the way back.
- A pill names the page. The page supplies it, not the top bar: "Fleet" on the wall, "Board" on the board
  (#346), "Orchestrator" on an orchestrator's page (#225), "History" in History, "Admin" in Admin.
- A connection pill: "N reporters live", or "1 reporter live". There is no synced time (#178). It reads "connecting…" while the first connection is made, and red
  "disconnected, retrying" when SSE is down.
- Admin's top bar shows this same pill, from the same component and count, right after its "Admin" pill (#187).
- There is no clock. Only notifications go to the right of the connection pill (the certificate pill, "N reporters need an update",
  "N features stopped after a harness update" and "N reporters newer than the server"), because its width changes with the
  reporter count and a control after it would move; the buttons stay at the far right.
- No Pause or simulator buttons (those belong to the simulator script).

**The info row** (#1209, `mockup/podium-page-title-once.html`)
- The page's name is the page pill in the top bar and is not said again. The info row holds the page's description
  alone, with no bold name before it, on every page that shows it. A page's name and description are one entry
  (`pageInfo.ts`), so the pill, the row and the (i) cannot drift apart. No two pages share a name or a description.
- The row is one line and its text stops at the middle of the row, or before the open drawer, whichever is nearer.
  The text is cut only between sentences: the row shows as many whole sentences as fit, and a first sentence that
  does not fit uses the whole row and is never cut inside. A description's first sentence is at most 36 characters,
  so it fits at 400 px beside the (i) and the Wall options pill.
- When a sentence is left out, an (i) button comes before the text, at the left edge of the row, clear of the top bar's
  collapse tab, which hangs into the middle of the row. Hovering or focusing it shows the tip "Click to read
  the full description"; a click opens a modal, under the (i) and not in the middle of the page, titled "About" and
  the page's name, with the full description. The modal closes with its X, Esc or a click on the dimmed area and
  gives focus back to the (i). It is as wide as its text needs, with the same padding on all four sides.
- The page body does not say the name or the description again where the pill and the row already say them: Chat and
  Traffic start at their content, with a visually hidden `h1`. A page whose body has a title and description of its
  own that differ from the pill and the row (each Admin page) keeps them.
- **My usage and My reporters have a page header** (DECISIONS 97), the Admin pages' one: the page's name as its one
  visible `h1`, and one description under it.
  - My usage (`mockup/podium-my-usage.html`): "What your own sessions cost, how they ended and what failed. Only you can
    see this page.", with Export beside the title. Signed out it says the first sentence only, with no Export. While it
    loads, and before the server has said the page exists, the `h1` is visually hidden.
  - My reporters (`mockup/podium-my-reporters.html`): "The machines that report your sessions to this server, and which
    of them may message each other.", in every state, with "Only your own reporters are here." added where the person's
    reporters are listed.
- The Wall options drawer opens over the row and never makes it taller.

**Wall options** (#1129, `mockup/podium-wall-options.html`)
- The info row under the top bar ends in one drawer, Wall options (`WallOptions`), that holds the display controls:
  Refresh every, Shortcuts, Theme and Light / Dark / System, in that order. Every page that shows the row draws the
  same drawer with all four controls: the wall, the Board, the orchestrator page, My reporters, My memories, My usage, Chat,
  History ([8.5](08-05-history.md)) and Admin. No page builds the row itself.
- Shut, the drawer is one `EdgeTab` pill (`.edge-tab-opts`) with a sliders glyph, named and tipped "Wall options",
  with `aria-expanded` and `aria-controls`. A click opens it: the same pill becomes the collapse button at the
  drawer's left end, named "Hide wall options", with a chevron pointing right. It starts shut on every page load.
- The pill, a press anywhere outside the drawer, and `Esc` close it; `Esc` puts focus back on the pill. A press
  inside it (a select, the switch, a mode, a change of theme) and a press in the Keyboard shortcuts list opened
  from it leave it open.
- Each control reads and writes its one stored setting, so a change on one page shows on every other.

**Theme picker**
- The theme picker is in the Wall options drawer, on every page that shows the info row.
- It is a Theme dropdown and a Light, Dark or System radio group, with arrow keys moving through the radios.
- The choice is remembered in `localStorage` under `podium.theme` with try/catch.
- The default is Podium in System mode, which follows the OS. An old stored `light` or `dark` becomes Podium in
  that mode.
- The choice is applied to `<html>` before first paint.
- A theme with no palette for the chosen mode uses Podium's palette for that mode.

**Refresh every** (#138, `mockup/podium-update-interval.html`)
- The Wall options drawer carries a **Refresh every** dropdown (2s, 5s, 10s, 20s, 30s, 60s; default 2s), before
  the Shortcuts switch and the Theme dropdown.
- It is remembered in `localStorage` under `podium.updateEvery`, with try/catch. A stored value that is not one
  of the six is ignored.
- It sets how often the fleet page redraws: the browser keeps receiving every event, but shows the newest
  state once per interval, and the elapsed times and clock move on the same interval.
- A change shows at once when it is a change of connection phase, a session that newly reaches waiting or
  stale, an agent that newly has a failure, a change in Chat, a change to the wall's settings or flags, or a session that left.
- The pulse and blink beat (`useHeartbeat`) is not affected. History and Admin show and save the setting but do
  not redraw on it yet, and the activity feed has its own.
- It goes with the info row when the top bar is collapsed, and the red disconnect banners replace the info
  row, so it is absent then.

**Notifications area** (#1547, `mockup/podium-notification-center.html`; it takes the place of the legend, which is gone)
- A row under the middle column on the wall, the orchestrator page, a replay, the Board, Chat, My reporters, My memories and My
  usage, and under the page on History and Admin. It says a bell, "N notices" and a count for each severity
  ("1 critical", "2 warnings", "3 info"), each with its shape and word, or "No notices".
- The line is one button, and an `EdgeTab` on the row's top edge ("Show notifications" / "Hide notifications") does the
  same: both open and close the notification list ([Wall notices](#wall-notices-114-mockuppodium-wall-noticeshtml)).
- The content above it scrolls and the area does not. The rail and the right panel keep their full height beside it.
- It has a background halfway between the card surface and the page background and a top border. It stays in wall mode
  and with the top bar hidden.
- At 1040 px and below it is pinned to the bottom of the window, and the page leaves room under its last line for it and
  for the popup notice while that shows.

**Columns**
- Three columns: left rail (252 px), main, right panel (340 px).
- Drag handles sit between them exactly as in the mockup: limits 180 to 440 and 260 to 700, main ≥ 420,
  double-click or Home resets, arrow keys 16 px, Shift 48 px, widths remembered, handles hidden and panels
  stacked below 1040 px.

**Collapsing**
- The left pane, the right pane and the top bar each collapse and expand on their own, from a visible control
  and from a shortcut: `[` left, `]` right, `\` top bar, `w` wall mode, `Esc` leaves wall mode.
- The single-key shortcuts (`[`, `]`, `\`, `w`) are off by default (WCAG 2.1.4, #636). A **Shortcuts** switch (the
  Admin `.sw` switch in a `.field`) in the Wall options drawer turns them on. It is on every page that shows the
  drawer, Admin included, which shows and saves it but has no single-key shortcuts yet. It is kept per
  browser in `localStorage` under `podium.shortcuts` (`true` or `false`), the way the theme and the refresh interval
  are. While it is off the four keys do nothing, `Esc` still leaves wall mode, and every button still works. The
  pane controls' tips and the Wall mode button's title name their keys only while it is on. The switch's own hint
  (its `title` and `aria-describedby`) names all four keys.
- While Shortcuts is on, the word "Shortcuts" is a button (`.kbd-link`, a 1px dotted `--muted` underline, `--ink` on
  hover, a pointer cursor and a focus ring) that opens the console's `Modal`, "Keyboard shortcuts" (#828). The modal
  lists every shortcut in two columns split by a 1px `--border` pipe, `\`, `[` and `]` on the left and `w` and `Esc`
  on the right, each key in the inline code chip, with a note where a key does nothing (`[` and `]` on Traffic, `w`
  on Traffic or My reporters). The page switch ignores `w` on Chat, My memories and My usage too, which draw no wall, but the note names only the two pages above. Under 480 px the columns stack with a rule between them. The X, `Esc` and a press on
  the dimmed area close it, and focus returns to the word. While the switch is off the word is a plain label. One
  array, `SHORTCUTS`, feeds this list and the switch's hint. Mockup `mockup/podium-shortcuts-help.html`.
- The shortcuts are ignored while typing in a field, with ctrl, meta or alt held, and on a resize handle.
- Every collapse control in the app is one pill, `EdgeTab` (`.edge-tab`): the top bar's, the Kanban KPI rows',
  the Plan / Files fold's, both panes' and the Wall options pill in the info row. It shows a styled tip (`data-tip`) on hover and keyboard focus, and a
  new collapse or open control uses it. A pane's pill sits in the `.cols` grid beside the pane, straddling its
  inner edge near the top, and, while Shortcuts is on, the tip names the shortcut ("Collapse the left pane ([)").
- A collapsed pane leaves a 24 px edge strip holding the same pill as its expand button (`aria-expanded`, `aria-controls`). Its
  content is `hidden`, so it is out of the tab order and the accessibility tree, and its saved width comes
  back when it opens.
- A collapsed top bar leaves a 4 px strip with a Show top bar button, and takes the info banner with it.
- The disconnect alert never collapses. With everything collapsed, a lost connection still shows the red "Lost
  the connection…" alert (and a red strip), and reconnecting clears it.
- The collapsed flags are remembered in `localStorage` under `podium.collapsed`, apart from the widths. The Board
  (`podium.collapsed.board`) and My reporters (`podium.collapsed.reporters`) keep their own.
- Below 1040 px the panes are stacked, so the pill becomes a 28 px full-width bar that collapses the stacked section
  (the rail's closes it upward, the activity panel's downward), and the Wall mode button is hidden.

**Wall mode**
- A Wall mode button (in the top bar, or in the upper right corner when the top bar is collapsed) collapses
  all three at once and asks the browser for fullscreen from that click only. A refusal changes nothing.
- It is left with `Esc`, the Exit wall mode button, or the browser leaving fullscreen, and each pane returns to
  its state from before.
- Wall mode is not remembered, so a reload comes back out of it.
- After 4 seconds without pointer, touch or key activity the cursor and the wall mode buttons hide (never
  while the pointer is over one), and any activity brings them back.
- `prefers-reduced-motion` removes the transitions.

## Kanban board (#346, `mockup/podium-kanban.html`)

`#/board` (also with a query) is a page of the fleet console: the same top bar, info row, left rail, right
activity panel and notifications area as the wall, with the board in the middle.

- It is read-only. Nothing on it can be dragged or changed, and the mod sends nothing new.
- It is built from the plan each session already carries ([5.6](../05-mod-api/05-06-what-the-engine-does-and-does-not-tell-you.md)),
  so it needs no endpoint. A session with no task list has no steps (5.6), and plan mode is not read.

**Columns**
- Pending, In progress, Review, Blocked and Done, in that order, each with a count. A step sits in the column
  of its state (`pending`, `active`, `blocked`, `done`).
- Review holds an in-progress step while its session waits on its person (`status` waiting, and not on
  background work). A session that waits on its person with no step in progress (a session with no plan, say)
  gets one card of its own there that opens its page, on All only (#443).
- A Review card says why the session waits, in the words of its card on the wall: "Waiting for your input" or
  "Waiting for your approval" (or "Waiting on you" when the kind is not known). It adds the question it asks
  (the first `question` of an AskUserQuestion note), the tool it wants to use ("Tool: Bash"), or the short
  message it sent. A step moved to Review shows the same text under its own.
- Review is where review logic can be added later, and nothing else moves in.

**Cards**
- A card has three parts, always in this order:
  1. the orchestrator's name with its model-color square as the title (left off in the By orchestrator
     layout, where the lane names it). While Admin > Settings > The wall > **Title cards with the machine** is
     on (#480), the title is `machine | session`, the machine's name, a space, a pipe, a space, then the
     session's name (`Silverbolt | Foobar`), with the pipe in the muted color and a little extra room either side;
  2. the work, which is `activeText` while the step is in progress (the step text when it has none) and the
     step text otherwise, never both;
  3. as the last line, the agent doing it (`ownerLabel`, for example "general-purpose · Sonnet medium") when
     there is one.
- A Review card puts why it waits between the work and the agent.
- The orchestrator's model is not named on a card.
- The card is one link named by what it shows (its orchestrator when the card shows one, its work, its reason and its agent), then its state as one more word, such as "api-refactor Porting endpoints , active" (WCAG 2.5.3, #636). A plain click opens that
  orchestrator's page, exactly as a click on its card on the wall does. A modified click (a new tab) goes to
  the fleet page.

**Which sessions**
- Every session the fleet page shows (the wall's background-session setting applies, the wall's status filter
  and search do not).
- A session with open steps fills the columns, a stale one included.
- A session with no plan, an empty one, or a finished one, and not waiting on its person, is listed in the strip
  described below, with a link to its page. An (i) in the strip opens the note on how to get a plan
  (the task tools, with a link to the Gotcha). The note is not on the page until the (i) is clicked. It opens
  as a popover above the strip, so it does not grow the strip or run into the notifications area, and Escape closes it.
- The strip is pinned to the bottom of the page, directly above the notifications area, with 16 px of space from the page
  edges and from the area, so it reads as a panel and not as part of it. It overlays the board and
  does not move as cards come and go, whatever the height of the board. It stays in the page's flow, so the
  board always ends with room as tall as the strip and the last card can be scrolled clear of it; a focused card
  scrolls into view clear of it too. It is at most 200 px tall or 30% of the viewport, whichever is less: past
  that its chips scroll inside it, so it cannot cover most of the board. With no session in the strip nothing
  is pinned. In the stacked narrow layout, where the page scrolls as a whole, the strip is pinned to the bottom
  of the viewport instead, above the notifications area. It keeps its label and its place in the tab order, after the
  columns.
- In wall mode the columns are as tall as the space between the Board header and the notifications area, and end at its
  top edge, so they follow the window as it is resized or goes fullscreen. A column with more cards
  than fit scrolls inside itself and the page does not scroll. With the strip showing, the columns end above it,
  which keeps its 16 px of space from the area (#497).
- A finished session is one whose steps are all done and whose status is stale or done, so its Done cards
  leave the board. A running or waiting session whose steps are all done keeps them.
- When no session has steps the board says "No plans on the board" and the pinned strip lists them all.
- **Plans | All (#426).** A two-state switch right after the Board title, the Board's segmented control
  (`kb-seg`, the one that holds Mixed | By orchestrator), named "Sessions shown". **All** (default) is the page
  above. **Plans** shows only the columns: the strip is not on the page, so no session without a plan is listed.
  The switch changes nothing else: the tiles, the left list and the My orchestrators, Group and layout controls work the same
  in both modes. A no-plan session waiting on its person has a Review card on All only (#443): on Plans every column lists only sessions that have a plan, so a session with no plan or an empty one is in none of them. The
  empty board says "None of the N active sessions has open steps. Switch to All to list them." in Plans and the
  wording above in All. The choice is kept in `podium.board` (`view`: `plans` or `all`).

**Order, paging and layout**
- The step that changed last is first in its column. The rest keep plan order, session by session.
- **The words and the Admin pager (#1684).** Every pager and stepper says Back and Next. The Admin pager ("Showing N to M of T", Rows per page, Back,
  "Page P of Q", Next), which most lists on this page use, is drawn only for a list of more than 25 rows, the smallest page size, and Back, the page
  number and Next stay on one line. The count under a list that is not paged follows the same rule.
- A column pages at 25 cards with the same footer as the Files and Plan tabs ("Showing 1-25 of N", page
  buttons, "25 per page" when there is one page) at the bottom of the column, and scrolls inside itself.
- Mixed (default) shows every orchestrator's cards in each column with the orchestrator on the card. By
  orchestrator puts a lane label before each orchestrator's cards and drops it from the card.
- The choice and the My orchestrators | Everyone switch are remembered in `localStorage` under `podium.board`.
- A Group dropdown appears once any session has a group.
- **My orchestrators | Everyone (#451)** is a two-state switch in the same segmented control (`kb-seg`), named
  "Whose sessions", after the Group dropdown. **Everyone** (default) shows every session. **My orchestrators** narrows
  the board to the signed-in person's sessions. It appears only while someone is signed in (see People view below);
  with nobody signed in it is not on the page, and a remembered choice falls back to Everyone.
- Each column is at least 210 px wide, so a narrower board scrolls sideways. At 640 px or less it becomes one
  column at a time behind a tab row that keeps the counts.

**Running counts (#409, #426, #450)**
- Eight tiles under the Board header, with the Fleet page's KPI tile styling, in this order: **Orchestrators live**
  (`Kpis.live`), **Orchestrators running** (`Kpis.running`), **Orchestrators waiting** (`Kpis.waiting`),
  **Orchestrators with plans**, **Subagents live** (`Kpis.agentsTotal`), **Subagents running** (`Kpis.agentsRunning`),
  **Subagents waiting** (`Kpis.agentsWaiting`) and **Total cards**. The server derives the `Kpis` figures for the Fleet
  page's KPI strip, so the two pages cannot disagree. The board counts nothing of those itself; each reads "–"
  until the first update.
- Running means: an orchestrator whose status is running, and a subagent whose status is running (forks
  included). Waiting for an orchestrator is as the Fleet page counts it (waiting on its person, not idle on background
  work). Waiting for a subagent means its status is queued (not started yet); an agent has no other waiting status.
  Not counted as running: an orchestrator waiting, idle on background work, stale or ended; a session that
  ends takes its subagents out of the count.
- Captions: Orchestrators live "forks excluded", Subagents live "forks included", Subagents waiting "queued",
  Orchestrators with plans "of N live" (`Kpis.live`), Total cards "N done". The running and waiting tiles of
  orchestrators have no caption.
- The counts are always the whole fleet. Mixed or By orchestrator, Plans | All, the Group dropdown and My orchestrators change
  the cards, never the counts. The tile group is named "Orchestrators and subagents, plans and cards, whole fleet".
  While Group, My orchestrators or the Fleet page's own filters (People, hidden detached sessions) narrow the board,
  every caption reads "whole fleet".
- **Plan figures (#426).** **Orchestrators with plans** counts sessions that have a plan with steps on the board; a
  finished plan and a no-plan session waiting on its person do not count. **Total cards** is every step in those plans,
  done included, and no Review card for a session without a plan. They are worked out from the sessions the page
  received, so nothing new is sent or stored, and neither My orchestrators, Group nor Plans | All changes them.
- The tiles update with the rest of the console and never move the columns below them. They sit four across
  in two rows, and two across at 640 px or less.

**Panels**
- The board keeps its own collapsed flags under `podium.collapsed.board` and opens with the left and right
  panels collapsed to their edge tabs, so the columns get the width. The top bar starts open. The fleet page's
  flags are separate.
- The eight KPI tiles collapse and reopen as one element (#538). Open, a small chevron pill sits on the block's bottom
  edge ("Hide KPI rows"); collapsed, the block is a thin bar the width of the tiles with the open chevron centered
  ("Show KPI rows"). The choice is saved under its own key, `podium.collapsed.board.kpis`, apart from the top bar's
  flags and the fleet page's, and the tiles start open. The control is a button with `aria-expanded` and
  `aria-controls`. Wall mode neither reads nor changes it. There is no shortcut for it.
- Opening the board clears the selected orchestrator. Selecting a session or "All orchestrators" in the rail,
  or a click on an activity event, leaves the board.

**Live updates**
- The board redraws with the rest of the console.
- A card whose step changes column slides to its new place in about 220 ms and flashes for about 2.7 seconds.
  A new step fades in.
- A polite status region ("Board updates") announces the change ("step moved to Done", with "and N more
  changes" when several moved at once).
- With `prefers-reduced-motion` the slide and the fade are dropped and the flash stays.
- Cards of a finished orchestrator leave without a fade.

## Left rail

**Footer.** The bottom left corner of the rail holds a footer, one row each: "Theme credits" and "License"
(links to `docs/THIRD_PARTY_NOTICES.md` and `LICENSE`), the version (`Podium v1.1.0`) and the
copyright line at the very bottom. The version is the label (6.8, The label): the number alone for a release, `1.1.0-dev+a1b2c3d4` for a dev build,
`.dirty` after the commit for local edits, and `1.1.0-nightly.20261201+a1b2c3d4` for a nightly; a long label breaks before the suffix and before the plus sign.
There is no Dev row. No version row shows when the server did not give one. It collapses with the rail.

**Rail items.** An "All orchestrators" item and one item per live session: status dot, name, blowout badge,
model chip, plan bar and `done/total`, running/total agents.

- Red left edge when blowout level is 2.
- Follows the current sort.
- Rows enter and leave with the mockup's animations (respect `prefers-reduced-motion`).

**Paging (#242, `mockup/podium-rail-pager.html`).** When the rows would not fit the rail's height, the list shows
one page of rows and a pager. When they fit there is no pager and no scrollbar, and the rail looks as before.

- A page is as many rows as fit the room between the "All orchestrators" item and the footer, measured in the
  browser from the rail's height, a row's height and a band header's height. A tall window holds more rows a page
  than a short one, and a resize re-measures and keeps the reader at the first row they were on. A page always
  holds at least one row, so a window too short for one row scrolls instead.
- The pager is the shared page footer (`PageNav`, the one the Files and Plan tabs use) in its compact form:
  "Showing 1–8 of 24", Back, "1 of 3", Next. It sits at the bottom of the rail directly above the footer,
  whatever the page's length. Its room (and the line below it) is reserved whether or not that line shows, so a
  page break never moves when the line appears.
- Paging is by rows. With the people view grouped (People or Group), a band that continues onto the next page
  gets its header repeated there, marked "continued", so a page never starts with orphaned rows. A band's count
  and attention mark are the whole band's, not the page's, and the header still narrows the wall.
- A selection on another page stays selected. The pager then carries "Selected: `<name>` is on page N", and N is a
  button that goes to that page. "All orchestrators" is not a row and shows on every page.
- A page change is announced in a visually hidden `role="status"` region ("Page 2 of 3, showing 9 to 16 of 24
  orchestrators"). The pager buttons are real buttons: "Back to the previous page" and "Next page".
- When the list changes the page stays unless it no longer exists, then the last page shows.
- Paging never touches the wall: every card stays on it.
- **Stacked (#474).** At 1040 px and below the panes stack and the page scrolls as a whole, so the rail has no height
  to fit rows into and does not page: it lists every row and shows no pager. Widening past 1040 px while the page is
  open pages again and lands on the page that holds the selection (the first page when nothing is selected).

## Fleet wall (default view)

**KPI tiles**
- Orchestrators live.
- Subagents running (the number running, forks included, and nothing beside it).
- Context blowouts.
- Plan steps done.
- Est. cost today (sparkline).
- Tokens, last minute (sparkline).

**Toolbar**
- Status segments All / Running / Waiting / Stale / Blowouts.
- A Sort menu (Status, Model, Context blowouts, Context used, Cost, Newest).
- A text filter over name, project and branch.
- "N shown · M cleared today".

**Columns (#145)**
- Cards are never narrower than 360 px and stretch to fill the row.
- The wall holds as many 360 px cards, 12 px apart, as fit in its own width, at most four and never more
  columns than there are cards: four from a 1476 px wall, three from 1104, two from 732, otherwise one. A lone
  card is half the wall when two columns fit and the full width otherwise.
- Rows after the first keep the same column width, so a short last row stays left-aligned (five cards on four
  columns are 4 + 1).
- In the People and Group views every band uses the same columns, worked out from the total cards shown, so
  bands line up.
- The columns are recomputed whenever the wall's width or the number of cards changes. Collapsing or expanding
  a pane or the top bar, dragging a pane, or entering Wall mode can therefore change the columns and the card
  width.
- This applies to the fleet wall only, not History, the agent tree or Admin.

**Session cards (#144, `mockup/podium-card.html`)**

A card has four layers in a fixed order, divided by hairlines, with the content padding unchanged at 12 px.

1. **Who and where.**
   - A state shape, the name, the model chip and the effort meter (see Effort meter below).
   - The owner line in the People view.
   - The project path (one line, shortened from the front when too long, full path as its tooltip) with the
     session id at the right end of the same line (#322).
     - The id is its first eight characters, in the mono face.
     - A click copies the whole id, and the text reads "Copied" for 1.6 s, or "Copy failed" when the
       clipboard refuses.
     - It is a real button that sits beside the card's own button, not inside it (#759), laid over the space the path line keeps for it. It is at least 24 by 24 px, it comes right after the card in the tab order, and a click on it never opens the card.
     - Its accessible name is "Copy session id" and the eight characters, and while it reads "Copied" or "Copy failed" its name is that text.
   - The git line: branch icon, worktree chip or dashed "main checkout" chip, ahead/behind arrows, modified
     count or "clean".
     - The branch is one line ending in an ellipsis when too long, with the full name as its tooltip, and
       never wraps mid-name.
     - Other git chips move to a second line whole when the line is full.
   - Small tags, only when they apply: "nobody attached" and "hides in", "settings hooks", and the reporter
     version warning.
2. **What it is doing.**
   - The plan title, current step (the first pending step when none is active, #179) and progress bar, or "No
     plan reported. Agents were launched ad hoc."
   - The agent strip: a square per agent, filled by model color. A circle is a fork, faded is done, a red
     outline is failed, dashed is queued, blinking is running. It shows its running, done and failed count and
     the tokens-per-second sparkline at its right end.
3. **Cost and health.**
   - Four readouts in fixed columns: Cost, Tokens, Time and Context.
   - Context carries a thin bar and the blowout badge.
   - A session its harness compacted on its own (`compactions` above 0) also gets the **Comp pill** after the badge: a compress mark and
     the word Comp, in the delegation blue (`--deleg`), because it is information and not a warning. Its title and screen-reader text read
     "<harness> compacted this session automatically N times", with the session's own harness name. It stays for the life of the session, since the count is of the stored
     events. The label row wraps, so in the narrow cell the pill drops to its own line instead of being clipped, with or without the
     blowout badge. The orchestrator panel shows it after the Context readout.
   - A level 2 blowout adds the red card edge and turns the context figure red. Its sentence ("Context
     exceeded N× ...") is the Context readout's tooltip and the orchestrator page's callout, not card text.
4. **The status band.**
   - Always the last thing in the card, full width to the card's edges and the same height on every card, so
     cards in a row end on one line.
   - It holds the state shape and one sentence: "Running", "Done", "Waiting for your input." or "Waiting for
     your approval.", "Waiting for 1 background shell to finish." (blue, with the dashed-ring clock shape), or
     the heartbeat-lost line.
   - States that want the person (waiting) or say the session is lost (heartbeat lost) get the heavier tint.
     Running, done and background waits get a light tint. Every band has the same thin top line.
   - A heartbeat-lost card has its Remove button as its own element at the right end of the band, so the
     changing countdown text cannot move it. The band's text keeps clear of it.
   - A countdown under a minute has no space before its unit: "Goes away in 55s."
   - The state shape beside the name is the same shape as in the band, so state is never carried by color
     alone.

Empty states have an instruction, never a blank panel.

## Tables whose entries hold many items (#1390)

- Where an entry can hold many items (a person's groups or machines, a group's people), its table cell does not list
  them. It shows one control with the count, which opens a list of the items that is paged and searchable, with a way to
  add where items can be added.
- A table row is at most two lines.

## Admin layout (#143, `mockup/podium-admin.html`)

Admin has a grouped side menu on the left that runs the full height and one page at a time on the right. The
menu and the page scroll on their own.

**The menu**
- It is `<nav aria-label="Admin sections">` of buttons, the current one `aria-current="page"`, in five
  groups:
  - People and access: People, Groups, Archived channels (#1511), Reporters.
  - Server: Settings, Model prices, Security, Certificates, Data, Stored activity (#432), About (#862).
  - Reporting (#484): Usage, Spend, People and groups, Sessions, Tools, Harness updates (#724), Failures, Admin activity.
  - Memories (#1396, #1403): Memory projects, People's memories, Memory record, Memory settings ([13.8](../13-the-brain/13-08-the-console.md)).
  - Activity: Admin log.
- The page that was "Reporting and security" is now **Security** (#484), so two entries do not both say
  "Reporting". Its content is unchanged.
- **About** (#862) is the last page of the Server group: "What software this server and its reporters are running." Its header
  carries **Copy details**, which puts the whole page on the clipboard as plain text (the button reads Copied, or Copy failed
  when the browser refuses). It has four sections, read from the running server, with nothing collected from a machine:
  **Podium server** (the version label, which names the build when the server is not a tagged release; Running as Container or Stand-alone;
  Started and uptime; System), **Built with** (Node.js and Express as the server runs them, React and TypeScript as the
  console was built with), **Database** (the adapter in use, the database's version, the schema version reached, and the size
  when the database can say) and **Reporters** (one row for each reporter and version heard from in the last hour, with the
  machines that run it, a version outside the range this server reads flagged, and the range shown; each is labelled with its build). It reads again every
  30 seconds.
- Each group has a heading (#244, `mockup/podium-admin-menu.html`): a small outline icon, the group's name at
  18 px in the primary ink, and a rule under it, with the groups 24 px apart. The name is 16 px from 761 to
  1280 px of viewport, where the rail is 224 px and 18 px would wrap "People and access". No color is used,
  since color means model and status.
- A list's page shows its count as a badge once it has loaded.
- Activity is what the person does (#1389). A page that updates by itself does not hold the lock off: it locks at
  the first refresh after 10 idle minutes, with the page still open.
- Lock Admin and "Locks after 10 minutes without activity." sit at the bottom of the menu. Under them is the
  left rail's footer (Theme credits, License, the version label and the copyright; the
  version, the build and the nightly day come from `GET /api/admin/session`). The footer shows on the lock screen too.
- Below 760 px the menu is a scrolling strip above the page, the group headings show only their icon and a
  hairline sits between groups, the footer moves to the bottom of the page, and tables scroll inside their
  panel.

**Every page is the same stack**
- A header (an H1 and a one-line lead), then sections, each an H2 with an optional one-line help above one
  panel.
- A token shown once sits above the header of whichever page is open until the owner says it is saved.

**People** (`mockup/podium-several-groups.html`, #1390)
- **Create user**: a Name field, a **Groups (optional)** search field and a **Create user** button. The token it makes
  is shown once, and so is the person's reporter config file (see *The show-once box*). The groups field is
  a search-to-pick: at most eight entries, "Showing N of M", an entry already picked greyed with "Already chosen". The
  picks are one row of chips with an X each that never wraps, as many whole chips as fit and one **+N more** button
  (**N groups** when not even the first fits beside it), which opens a list dialog titled "Groups for the new person"
  with **Remove**. A pick of Administrators asks "Create `<name>` as an Administrator?" first. A taken or empty name
  marks the field.
- **Reporting people**: a **Search people** label with its field to the right, the table, and the pager. The columns
  are the selection box, Person, Groups, Machines seen, Reporter certificate, Console token, Last report and Actions,
  with widths set by the stylesheet, so a sort, a page or a search never moves them. Every column but the selection box
  and Actions sorts the whole list on the server from its heading. A person has two credentials, so the table has a
  **Reporter certificate** cell and a **Console token** cell, each with its own badge (shape, word and color) and a
  note that opens on hover and on keyboard focus. The certificate's note gives the date and what happens next; the
  token's is `pdm_<key id>`, as the Reporters page names it, and no page ever shows any of the secret (#218). There is
  no Status column. "created" sits under Last report (#587). No group name is in the table.
- **Count buttons**: the Groups cell is one button ("4 groups", "1 group" or "No group") and the Machines seen cell one
  ("2 machines", or the words "none yet"). Each opens a list dialog: one fixed height, a search above the part that
  scrolls, a sortable table, the pager and a footer with a status line and **Done**.
- **A person's groups** ("Groups of `<name>`"): an **Add a group** search-to-pick, **Search existing groups**, the
  columns Group, People and **Remove**. A change is saved at once, with "Added `<group>`. It is in the Admin log." or
  "Removed …". Adding to or removing from Administrators asks first, and says what the person keeps; removing yourself
  says this Admin session locks, and does so, back to the sign-in with "You are no longer in Administrators, so Admin
  is locked." The server's refusal to remove the last active Administrator is shown in the dialog. A failure says
  "Could not … (HTTP N). Nothing was changed." A revoked person's list is read-only and says why, and a person in every
  group is told so in place of adding.
- **A person's machines** ("Machines seen for `<name>`"): Machine and Last seen, read only. The line under the title is
  "N machines, at most 10 kept", and the footer says a machine unseen for 30 days is dropped at their next report.
- **The certificate badge** reads *valid*, *renewal due* (30 days or fewer left, or half the certificate's lifetime when that is shorter, the point where the reporter renews it itself),
  *lapses soon* (the certificate is close to its end and the reporter has not renewed it, so reissue the config in
  time), *expired* (the reporter is refused and cannot renew: reissue the config), *revoked* or *none*.
- **The Actions menu**: each row has one menu, grouped Console token (Rotate token, Revoke token, or Issue new
  token for a revoked token), Reporter certificate (Download certificate, Reissue config…, Revoke certificate) and
  Person (Revoke all…, Delete…). An action that does not apply is disabled, not hidden. Up, Down, Home, End and
  Escape work, and it closes when focus leaves it. Rotate token, Revoke token, Revoke certificate, Revoke all,
  Reissue config and Issue new token each open a warning-bordered confirmation in a full-width row under the
  person that says what will happen; Delete opens the dialog. Revoke token's confirmation says the reporter is
  refused too, since revoking the token revokes the certificate ([7.7](../07-server/07-07-hardening.md), *Revocation*). Issue new
  token's says, while the person's certificate is revoked, that their reporter stays refused until Reissue
  config (#629).
  **Download certificate** gives the public certificate and the CA, never a key.
- **The show-once box** (after Create user, Reissue config or a token rotation) is headed "Token and reporter
  config for `<name>`". It holds the token, which is for the person's console sign-in and which a reporter does not use,
  and the file `reporter-config-<name>-<epoch>.pem` with **Download reporter config**, the
  two steps (save it in `~/.podium/`; optionally set `PODIUM_REPORTER_CONFIG`) and the note that a running
  session does not pick it up and podium-reporter needs Node.js on the PATH. A reissue shows only the file and a
  rotation only the token, headed "Token for `<name>`". When the certificate could not be made, the person is still
  created and the box is headed "Token for `<name>`" with the error, and says that a reporter config comes from Reissue
  config on this page. Its buttons are **Copy token** (the token alone), **Download reporter config** and **I have saved
  it**; none is primary, since Create user is the page's primary button. The file cannot be fetched again.
- **Pins of people who left** (#1515): a section under the table lists people who were deleted, or can no longer read where they pinned, and gives their pins, and the memories the pins hold, to someone else. No message text is shown there. The rules are in [13.2](../13-the-brain/13-02-the-memory.md).

**Groups**
- Lead: "Arrange people into groups. The fleet wall shows a band per group."
- **Create group** (help: "A person can be in any number of groups. Groups arrange the console, and the built-in Administrators group also lets its people open Admin with their own token."): a **Name** field (placeholder "For example frontend, backend or devops", at most 40 characters, with the format under it: 1 to 40 lowercase letters, digits or hyphens, starting with a letter or digit, and the server's reason when a name is refused, #1504) and a primary **Create group** button.
- **Manage groups** (help: "Rename a group and its channel is renamed with it. Deleting a group archives it. Its people stay in it, and it gives them no access to its projects while it is archived."): a table with the columns Group and People, both sortable from their headings, and a hidden Actions column, with fixed widths (#1487: under each group's name a second line says what its channel is: "Private channel of the same name" with a lock, "Private channel, no one in it" once it is kept down to none, "Channel always on, cannot be archived or renamed" for the built-in group, or "No channel yet, it starts at two people"), then the lines "A person in several groups is in each one's People count and listed under each on the wall. Their spend is counted once, in the group they have been in longest." and "A group you delete is archived and listed in Archived channels, where an Admin can unarchive it. That holds for a group with no channel too. Each archive is one entry in the Admin log." and a pager. With no group it says "No groups yet. Create one above, then pick it for a person on the People page."
- A group's People cell is one button ("12 people", "1 person" or "No one") that opens "People in `<group>`": an **Add a person** search-to-pick, **Search people in this group**, and the columns Person, Token and **Remove**, with the same Administrators questions as the person's dialog. For Administrators the dialog says how many people there can open Admin with their own token, and that the admin secret also opens it. The admin secret is a credential and is not listed as a member.
- The built-in **administrators** group carries a "built in" tag, whose tip says a person in it can open Admin with their own token and that the admin secret also opens it. Its **Rename** and **Delete** are greyed with `aria-disabled`, so they keep hover and focus, and their tips say "administrators is built in. It cannot be renamed." and "administrators is built in. It cannot be renamed or deleted." Any other group's **Rename** opens a dialog, "Rename the group `<name>`" (#1487), with a **New name** field that lowercases what is typed, the name format, what happens (the channel is renamed with it, a line in the channel says who renamed it, the old name is free at once, everyone in the group is told) and each refusal's reason on the field (a name another group or a public channel has, an archived group), with **Cancel** and **Rename group**. Any other group's **Delete** opens a dialog, "Delete the group `<name>`?", that says deleting it archives it and its people stay in it, that while it is archived it gives them no access to its projects and how many of them are then in no group, and that the archive is one entry in the Admin log (#1433); for a group with a channel, that the channel is archived with it and an Admin can unarchive it from Archived channels (#1511), and for a group with people and no channel, that it can still be unarchived from Archived channels; with **Cancel** and **Delete group**.

**Archived channels** (#1511, DECISIONS 88 rule 7, `mockup/podium-group-channels.html`)
- Lead: "The channels of deleted groups. Each keeps its messages, and no one can post in it. No message text is shown here." Under People and access, after Groups, with the number of archived channels as its badge.
- One section, "Archived channels" (help: "Retention never removes one. Unarchiving one brings it back to Chat, and reading it afterwards asks first and tells its members."), with a **Search by name** field (shown once any channel is archived; it runs from page one a moment after typing stops and matches part of the name it was archived under or its group's name), and a table with fixed widths and the columns **Name as archived**, **Group**, **Archived** (the time and "by" who), **People then** and **Messages** (numbers, right-aligned), all five sortable from their headings, newest first by default, and a hidden Actions column holding the row's **Actions** menu (#1496, DECISIONS 88 rule 7): under "Channel" **Unarchive**, and under "Permanent delete" **Request permanent delete** (**Delete permanently** when this Admin is the only named Admin), **Approve**, **Refuse** and **Cancel request**. An item that does not apply is disabled, never hidden, and its tooltip says why (a request is already open; no request is open; you already answered; only the Admin who asked can cancel; the admin secret cannot ask for or approve, because each approval is a named Admin's own). A row with a request shows it under the name as a badge with its status in words: **Pending** (who asked, how many of the Admins have approved and who has not, and when it lapses, with "Unarchive is off until it is answered, expires or is refused"), **Refused** (by whom and when) or **Expired** (after 7 days with no answer), and an ended request stays on the row until another replaces it. A row has names, a time and counts, never message text. A group with no channel is listed too (#1433): its Archived cell says "a group with no channel" in place of who archived it, and its Messages is 0. The paging is the Admin pager (Showing N to M of T, Rows per page, Back, Next). At 520 px or narrower only the name, the time and the button show.
- Empty: "No archived channels." with "A group channel is archived when its group is deleted. It appears here, with no message text." A search with no match says "No archived channel matches “<text>”." with **Clear search**.
- **Unarchive** opens "Unarchive `<name as archived>`?" with no name field. It says the channel comes back to Chat as `<group>` with its messages and membership lines, that nothing in it is shown here, and that an Admin who reads it afterwards sees the warning first and tells its members. "Who is told" says all Admins and the people who were in it, who get access again, each see a lower-right notice in the console and a callout in `podium-reporter` (never sent to the model), and that the Admin log records who, which channel and when, never any text. **Cancel** and **Unarchive channel** (primary). While another group or a public channel has the name the server refuses, and the dialog says "Cannot unarchive. The name `<group>` is used by another group or channel. Rename that group in Admin > Groups, or the channel that has the name in Chat, then try again." in a red alert, and the button stays inert. Nothing is renamed for the Admin.
- **Request permanent delete** opens "Delete `<name>` permanently?" (#1496). It says the request asks every Admin to approve, that nothing is deleted until all of them have, and that the asker's request counts as their approval. For the only named Admin the dialog says their approval is enough, that it is deleted when they confirm and that the Admin log records that no other Admin existed, and its button reads **Delete permanently**. The dialog lists what is removed (the messages, the membership lines, the acknowledgements and the memberships), what stays (the group id and the spend history under it), that it cannot be undone or unarchived, how it ends (one refusal ends it, it lapses after 7 days and deletes nothing, and it can be asked again, and the channel cannot be unarchived while it is open) and who is told (every Admin, in a lower-right notice and in `podium-reporter`, never the model; the Admin log records who and when, never any text). **Cancel** and **Request permanent delete** (a red button). The Admin who asked reads "Pending" on the row. **Approve** acts at once, except the approval that completes the set, which opens "Approve deleting `<name>`?" naming who asked and who approved and ending in **Approve and delete**. **Refuse** acts at once and ends the request. **Cancel request** clears it and tells nobody. A refused or lapsed request leaves nothing deleted and the row can be asked about again.

<a id="admin-reporting-484"></a>**Reporting (#484, `mockup/podium-admin-reporting.html`)**
- A menu group of eight pages, all Administrator-only like the rest of Admin. Every page but Spend is the usual stack: a
  header, then one **Period and filters** section above one **Report** section. Spend (#239) has *Spend today*, *Projection*, then
  *Spend over time* with its filters inside that panel, then *Tokens and cache hit rate*, and no separate Period and filters section.
- **Period and filters**: a **Period** choice (Last 7 days, Last 30 days, Last 90 days, This month, Last month,
  Custom with From and To), **By** (Day, Week, Month), and **Person**, **Group** and **Model** where the report has
  them. The default is Last 30 days by day. Under the controls one line states the time zone ("Days are in
  Europe/Berlin time") and what the report is based on and how far back it goes ("Based on daily rollups since
  2026-03-02; today is read live"). The choice is remembered in `localStorage` under `podium.adminReporting`, read
  and written with try/catch.
- **Report**: a summary row of totals, a chart in a neutral ink (never a hue, as on Spend) whose gridlines carry
  value labels and whose axis names the first and last period, the table the chart is
  drawn from, and the pager. **Export** has **CSV** and **JSON**, and **Print** prints the page without the menu.
  An export is exactly the table's `columns` and `rows` for the chosen period and filters ([7.7](../07-server/07-07-hardening.md),
  `GET reports/:report`).
- **Sorting (#1133).** Every column heading of a report table is a button, on these pages and on My usage. A click sorts
  every row of the period, not only the page shown, and returns to the first page. A number column starts largest
  first; the period and text columns start with the oldest and A to Z; a second click reverses it. A missing value
  goes last either way, a key reads as the words the table prints ("No owner", not "-"), and the Whole period or
  Total row never moves. The sorted heading shows an arrow and carries `aria-sort`. No column moves when a heading is
  clicked (#1144): every heading keeps room for the arrow, and the columns keep the widths they had at the first click
  until the period or filter changes. The sort is not remembered, and a
  new period or filter starts in the order the server sent. Export is unchanged and keeps the server's order.
- A period that reaches before the first rollup day says "Podium has no history before 2026-03-02. The figures
  below cover 2026-03-02 to 2026-04-01." A period with no rows says "Nothing was recorded in this period."
  Neither draws zeros.
- The pages:
  - **Usage**: active people, active reporters, sessions started and the peak of sessions live at once, per
    period.
    Since #722 the page adds two sections after that report: *Sessions per person per day* (each person's active days, sessions, sessions per active day and busiest
    day, with a Total row for everyone in the filter, paged) and *Busiest hours* (the most sessions live at once in each hour of the day, as a chart with a Chart and
    Table switch). Each has its own CSV and JSON. The Harness filter narrows both and the report above them is not sent it, as on Sessions. The Group filter narrows the
    people table; the hours count every session, so the page says the Group filter does not apply to them.
    Since #724 a third section, *Projects and branches per person*, counts the projects and git branches each person worked in (a branch once per person and project, a project and a branch once in the
    total row), with its own CSV and JSON.
  - **Spend**: total, and by person, group, model or project (**Break down by**), per period. It keeps the
    content of the old Admin > Activity > Spend page: *Spend today, by person* and *by group* as Chart or Table,
    now the first section of this page with its `podium.adminSpend` choices unchanged, above the report. Figures
    are estimated from tokens, not a bill, and a model without a price shows a dash. A session counts on the day it
    was last seen, so a session that runs past midnight is not split. The page has four sections, in this order:
    *Spend today* (with the breakdown below), *Projection*, *Spend over time* and *Tokens and cache hit rate* (#723).
    - **Breakdown (#482).** A row in *Spend today, by person* is a button (Enter and Space work). It opens the
      person's breakdown under the list, with a **Close** button, and focus moves to its heading. The breakdown
      is of the same "since midnight" figure as the row, cut three ways, each adding up to the row:
      - *By session*: each session that spent something today, with its name, model, the share it spent today and
        a link to it in History.
      - *By model*: each model's share of today's spend.
      - *Orchestrator and agents*: the session's own loop against the agents it launched. A session's today share is
        split in the same proportion as its whole cost (the agents' `cost_usd_est` against the rest).
      - The amounts use the same estimate and prices as the table. A part on a model with no price shows a dash
        and is left out of the sum, and a line under the breakdown counts those sessions ("plus 2 sessions on
        models without a price"), so the priced parts still add up to what the row shows.
      - On *by group*, a group row opens the same panel with a **By person** cut first (its members and their
        shares), and a click on a member opens that person's breakdown. A row for sessions with no owner opens the
        panel with only the by-session and by-model cuts.
      - It reads `GET reports/spend/today/:owner` (the live sessions, as the table does; `owner` is the name,
        `Admin`, or `-` for no owner). The people in it are drawn as text.
    - **Projection (#483).** A forecast of spend over a horizon ahead, from the rollups.
      - **Horizon**: *Rest of this month* (default) or *Next 30 days*. **Window**: the trailing 7, 14 (default)
        or 30 complete days the run rate is taken over. Today is not in the window.
      - Method: the **run rate** is the window's priced spend divided by its days. *Rest of this month* is the
        month's spend so far, today included, plus the run rate for each day left after today. *Next 30 days* is
        30 times the run rate. It does not allow for weekdays, a trend or a price change.
      - Shown: the projected total, and beside it the window ("14 days, 2026-10-06 to 2026-10-19"), the run rate
        per day, and the assumptions in one line ("Based on the 14 days 2026-10-06 to 2026-10-19. Straight run rate: weekdays, trends and price changes are not allowed for. Not a budget. Models without a price are left out."). Per person or group when **Group by** says so, each with its own run rate.
      - With fewer than 7 complete days of history in the window (the server has less, or a person has been
        active on fewer than 3 of them), it shows "Not enough history to project. Podium has N days so far" in
        place of the number, never a guess. A person under that rule is listed with a dash.
      - Models without a price are left out and the projection says how many sessions that was in the window.
      - It reads `GET reports/spend/projection?horizon=&window=&by=person|group`, which returns the same
        `columns` and `rows` as any report, so CSV and JSON export work. Because the rollups hold the history,
        no extra history is recorded for it.
  - **Harness updates** (#724, `mockup/podium-admin-reporting-compat.html`): *Features that stopped* (a summary panel, then a table of each hook, event field or tool name a version of Claude Code or OpenCode
    stopped sending: its kind, what the console loses, the share of sessions that sent it before and now, and the reporters on that version; or "Nothing has stopped") and *Reporters behind the newest version*
    (a chart and a table per period, with a row for each harness). A figure's meaning is in a tip that opens on hover and focus. It has the Harness filter and its own CSV and JSON, and the top bar counts the
    features for an unlocked Admin (6.8).
  - **People and groups**: how many people, groups and reporters there are; who reported in the period; who has
    not reported (quiet for the period, or never); the reporter versions and engine versions in use. Since #724 a *Platform and reporter version* section lists the reporters heard from in the last 30 days by harness, operating system and
    reporter version, with a status, a Harness filter and its own CSV and JSON.
  - **Sessions**: counts by outcome, model, effort and plan; average and longest duration; agents launched per
    session; and how many sessions hit a context blowout and how full the window got.
    Since #722 (`mockup/podium-admin-reporting-session-time.html`) the page adds four sections after that report, for every harness:
    *Length and waiting by day, week or month* (sessions, average and longest length, time waiting on people and its share of session time, a chart of the
    waiting, and a row for the whole period and for each harness), *What sessions waited for* (permission, question or plan: waits, time, average wait, share),
    *Agents launched* (by type, a column for each harness, the long tail as one row) and *How deep agent chains go*. Each table has its own CSV and JSON in its
    title line, as the Spend projection does. The Harness filter narrows these four sections. The report above them is not kept per harness, so it is never sent the
    filter and the page says it covers every harness. A Person, Group or Model filter holds the four sections back with a line that says why. Where waiting was not
    recorded yet (it is recorded from the upgrade on) the period shows a dash and the page says from which day it is. Durations use the app's duration format.
    Since #725 (`mockup/podium-admin-reporting-answers.html`) two sections follow *What sessions waited for*: *Answers sent through Podium* (a summary of answers, tool
    permissions, questions and plans, a chart of the total per day, week or month, a table by kind with a row for the whole period and for each harness, and a pager) and *How
    long sessions waited for an answer* (the median and 90th percentile in minutes and seconds, by kind with a dash for a message, and by period). Each has its own CSV and JSON,
    follows the Harness filter and is held back by a Person, Group or Model filter with the same line. Where counting had not begun the period shows a dash and the page says from
    which day it is. A figure that comes from time classes says it can be a few seconds off, and the page says that an answer given in the terminal is not counted.
    Since #723 (`mockup/podium-admin-reporting-cost-tokens.html`) the page adds two more after them: *Model and effort mix* (the share of sessions on each model, or at each effort with
    **Mix of**, in each day, week or month, the long tail as one column) and *Context fullness at the end* (sessions that ended under 50%, from 50% to 80% and above 80% full, and how many
    compacted on their own or continued after a `/clear`, with a row for each harness). Each has its own CSV and JSON, follows the Harness filter and is held back by a Person, Group or Model
    filter with the same line. A session with no context size is counted in a line under the table, not in a row.
  - **Tools** (#720 to #724): the page's lead is "Which tools sessions call, how many calls a session makes, and which harness versions are in use. Counts and names only." It has the Harness filter and the usual *Period and filters*, then a *Tool calls by day/week/month* chart section (only tool names and counts are kept: no arguments, paths or commands) and these base sections, in order: *Calls by tool* (an MCP server shows its total and opens to the tools under it), *Tool failures* (failures divided by calls per tool, the bars showing the number of failures and the figure after each its share of that tool's calls; counts only, no error text), *Permission prompts* (how often a tool asked before it ran and how the ask ended), *Call duration* (the middle call and the slower twentieth of calls per tool, slowest first), *Calls per session* (the middle session and the busier tenth) and *Harness versions* (reporters on each version per period; each harness is compared only with its own newest version). Since #724 a *Skills* section lists how often each skill was used, by harness, and by how many people (Podium's reporters see skills, not other slash commands). Since #723 two sections follow *Calls by tool*: *Cost per tool call and per session* (by model and harness, with the priced total; a model without a price
    shows a dash and its calls are counted apart) and *What sessions that used a tool cost* (the average priced spend of a session that called each tool, paged, labelled as not the
    tool's own cost, which Podium cannot measure). Each has its own CSV and JSON and follows the Harness filter.
  - **Spend** (#723): a fourth section, *Tokens and cache hit rate*, after Spend over time: the four token counts and the cache hit rate in each period as a chart and a table, with a row for the
    whole period and for each harness. It has its own Harness filter and CSV and JSON, and says that cache hit rate is cache read over all input.
  - **Failures**: counts by failure class and tool, over time and by person, each class row linking to History
    filtered to those sessions while they are within the 30 days History keeps. It is the root-cause report.
  - **Admin activity**: the Admin log filtered by kind and period, read from `admin_log` (90 days).
- Names are untrusted text, drawn as text nodes. A CSV cell is neutralized as in [7.7](../07-server/07-07-hardening.md).

**Security (#484)** (lead: "What proves who a reporter is, and what protects the tokens and certificates."; it is `admin/ReportingTab.tsx`, the page that was "Reporting and security")
- There is no switch for the admin secret: it is no reporter credential, because every reporter route takes a client certificate and nothing else (#683, DECISIONS 87), so the page has nothing to turn on or off for it.
- *What protects this*: a plain list: tokens are stored hashed and cannot be shown again; a reporter connects with its client certificate, and Podium decides who a report is from by the person the certificate was made for, not by the name in it; revoking takes effect on the next report; wrong guesses at the admin secret are limited and logged in the Admin log; reporters connect over TLS on their own port, and the console is served over HTTP, so put a proxy in front of it for HTTPS.

**Certificates (#586, `mockup/podium-tls-certificates.html`)** (Server group; lead: "Podium's own certificate authority (CA) and the certificates it signs. Reporters trust the CA and connect on the reporter port, which accepts only a valid reporter certificate. The console is served over HTTP; put a proxy in front of it for HTTPS.")
- The page has these sections, in order, and the header's certificate pill (a warning when the CA or the serving certificate is close to expiring, or a renewal failed) opens it.
- *Status*: a band when something needs attention, then a table (Certificate, Expires, Renewal, Status) with a row for the CA (valid for years, time left, renewed By hand, with its fingerprint as a button that copies it), a row for the old CA while a rotation overlaps (retiring, kept for the overlap, with the date its chain stays verified) and a row for the serving certificate (expiry, the date it renews itself, and a badge: valid, renewal due, lapses soon, expired, or "not trusted: the CA expired"). An expired CA or serving certificate adds a **To restore access** note. A **CA fingerprint** note says every reporter config carries this CA, so comparing fingerprints shows which CA signed a config. While an overlap runs, **Retire old CA…** ends it, after a confirmation ("Retire the old CA?"), and says how many reporters then need a new reporter config.
- *Renewal and lifetimes* (help: the serving certificate renews itself and keeps the one it replaced as a backup, reporters renew their own, a change saves when the field is left or the switch flipped and is written to the Admin log): three number rows, **Serving certificate lifetime** (default 365 days, 30 to 825), **Renew when this many days remain** (7 to 90) and **Reporter certificate lifetime** (default 90 days, 30 to 365; a reporter renews its own certificate when 30 days remain, or half its lifetime when that is shorter), and the switch **Show the expiry countdown in the header** (a failed renewal and an expired certificate always show).
- *Rotate by hand* (help: for a change of host name, or if a private key may have been exposed): **Renew now** (a new serving certificate from the same CA, the old one kept as a backup, reporters need nothing; primary when the serving certificate has expired and the CA has not) and **Rotate CA…**, which opens a confirmation: **Rotate CA** (a new CA with an overlap of 120 days, during which the serving certificate chains to both CAs and each reporter picks up the new CA when it renews; disabled while a rotation is in progress, or when the CA was made before overlap was possible), **Rotate CA and end the overlap now** (every reporter then needs a new reporter config and open connections are closed) and **Cancel**, which has focus when the question opens. A result line says what happened.
- *Previous certificates* (help: kept as a backup in `/data/tls/previous`, the last 3): a table of Certificate, Valid, Serial and Status ("kept"), or "No earlier certificate has been replaced yet."

**Admin log (#143)** (Activity group; lead: "What happened in Admin, newest first.")
- One section, *Recent activity*, whose help names how long entries are kept (for example "Entries are kept for 90 days.", from the reply's `retainMs`, in whole days, else whole hours, else minutes). A table with When, Who ("Not recorded" when there is no actor), What happened (a failure is in the warning color) and From, then the pager. It says "Nothing has happened yet." when empty. The menu badge is the total. Nothing in it holds message text.

**The lock screen**
- Admin opens one of four ways. While it checks it says "Checking…". With no server token it says "Admin is off" and how to turn it back on (`podiumctl config unset PODIUM_TOKEN`, then `podiumctl restart`). Otherwise it is locked, or open.
- Locked: a form headed **Admin** whose lead says to sign in with a name and token, and that an Administrator signed in to respond opens Admin without it unless they locked it with **Lock Admin**. A **Name** field, a **Token** password field (cleared after every try), a primary **Unlock Admin** and a hint: use your own name and token if you are in Administrators, or the name `Admin` with the admin secret, which `podiumctl token` prints on the server's machine; Admin locks again after 10 minutes without activity. A notice line above the form says why it is locked ("Admin is locked.", "Admin locked after 10 minutes without activity. Sign in with your name and token to continue.", or, when another person's sign-in ended the session, "Someone else signed in to the console, so Admin is locked. Sign in with your name and token to continue."). When the words of someone's request were on screen as it locked (#1389), the line adds "The words you were reading were cleared, and the read has ended." Empty fields say "Enter your name and your token."; a wrong pair says "That name and token do not open Admin."; too many tries says "Too many wrong tries. Try again in N minutes." The rail's footer shows on this screen too.

**Data and Stored activity (#432, `mockup/podium-activity-history.html`)**
- **Data** (it was Data kept under Reporting, #484, and moved to the Server group because it now holds a setting
  and deletes, while a report only reads). Sections: *Daily rollups* (each table, its rows, its oldest day, how long
  it is kept; the text says a rollup holds counts, tokens, cost and names, and no prompts or tool input), *Detail
  rows* (samples, events and ended sessions, the Admin log, and Activity history, each with how long it is kept,
  and a line saying the first four are set with `RETAIN_*` environment variables (`RETAIN_SAMPLES_MS`, `RETAIN_EVENTS_MS`,
  `RETAIN_SESSIONS_MS`, `RETAIN_ADMIN_LOG_MS`) and cannot be changed here),
  and *Activity history*.
- *Activity history* is one form of Settings-style rows, each the full width of its panel. A select picks the
  policy (Not stored, Purge after a set time, Purge when the session ends, Keep everything). *Purge after* adds a
  row for the number and unit, and any keep policy adds a row for the optional size cap and a warning bar (the
  warning color, `role="note"`) that says every reporter will send more, the server will store more, and that only
  the session's owner and the Admin can read it. A line under the form shows the last purge, and the stored total.
  Without a server token the keep choices are disabled with a line saying a token is needed.
- **Save** is the page's one primary button. A save that would remove stored entries (a shorter time, purge when
  the session ends) or stop capturing first asks, in the warning-bordered confirmation box: it names how many
  entries and how much space will go, and offers a button for each answer. Returning to Not stored offers *Stop
  and delete N entries*, *Stop, keep what is stored* and *Cancel*. The count comes from the preview route.
  Saving is written to the Admin log.
- **Stored activity** shows the totals (entries, size on disk, sessions, how many match), the filters (session,
  loop, project, owner, older than, entries from and to, source), a table of sessions with a tick box (name and
  project, owner, state as shape plus word, entries, size, oldest entry) and the pager. A selection bar offers
  *Delete N…* for the ticked sessions, *Delete all N that match…* (only with a filter set) and *Delete
  everything…*. Each opens the confirmation box naming the entries and size that will go, and for a running
  session says it keeps being captured while the policy keeps history. After a delete a line says how many entries
  went, how much space was freed, and that the Admin log has it. Source has two choices: Activity and, since #353, Recordings (its rows are sessions with a recording, sized in bytes of
  text, and *Delete* on them is the recording's delete).
- Nothing here shows entry text. Reading stored text is in the Activity window ([8.1](08-01-what-the-ui-must-do.md)).

**Spend (#239, `mockup/podium-admin-spend.html`)**
- Since #484 this page is Reporting > Spend, not Activity > Spend. Its content below is unchanged except that a
  row is now a button that opens a breakdown (#482), and the projection (#483) and the over-time report sit
  below it (see *Reporting*).
- The page's first section, **Spend today, by person** (or **by group**), whose lead says it is estimated from tokens, not a
  bill.
- Its panel has a toolbar with **Group by** (People, Groups) and **Show as** (Chart, Table) and, at the right
  of that row, the total spent and the live session count. Then the list, then the pager with its usual sizes.
- The list is largest first and counts what was spent since midnight on the server, live or ended sessions
  (the same rule as "Est. cost today"). A person whose sessions ended today still has a row but no band on the
  wall.
- A chart row is a monogram, the name, the person's group, a bar in a neutral ink (never a hue: hues mean model
  and status), the amount and the share.
- The table has person (or group), group, live, spend and share, and a Total row.
- A person in several groups has their spend counted once, in the group they have been in longest (DECISIONS 89), so
  the group rows add up to the total. By group, a line under the pager says "A person in several groups is counted once,
  in the group they have been in longest, so these rows add up to the total. The wall lists them under each of their
  groups."
- The total, the live count and the Total row cover everyone, whatever page or page size is showing.
- The numbers are the fleet stream's (`kpis.costTodayByOwner` and the live sessions) paged in the browser. The
  page's Group by, Show as and rows per page are remembered in `localStorage` under `podium.adminSpend`, read
  and written with try/catch.
- Only an Administrator opens Admin, but the same numbers are in the fleet stream, so this is a place for the
  view, not access control.

**Rules for every Admin page**
- Names are untrusted text and drawn as text nodes.
- Every search is a label with its field to its right, alone in the table's toolbar. Every list of more than 25 rows ends in the
  pager (range, Rows per page, Back, Next).
- Every on/off setting is a switch row: name, id when it has one, a one-line description and On/Off.
- Buttons are 30 px tall and 26 px in a table row. A panel has at most one primary button. A confirmation is
  inline in the row. An error says what failed.
- Spacing steps are 4, 8, 12, 16, 24 and 32 px.
- The theme picker stays in the info row under the top bar.

## Feature flags (#118, `mockup/podium-feature-flags.html`)

Admin > Settings starts with a "Feature flags" group, above the wall notices, with the hint "Turn a feature off
for everyone on this server. A flag that is off hides the feature in the console and stops its data. New
features that can be switched off appear here."

- It has one switch row per flag, in the same style as a notice's row: the flag's name, its id in mono beside
  the name, a one-line description and On/Off.
- The flags are:
  - **Agent activity feed** (`activity-feed`): "Shows an agent's recent tool calls and text in its panel while
    someone watches. Needs the reporter's activityFeed option on the machine as well. Nothing is kept after
    the panel closes unless the Admin chooses to keep activity in Admin > Server > Data. Off, nothing is captured
    or kept."
  - **Bash output in the activity feed** (`activity-output`, #431, `mockup/podium-feed-expand-admin.html`): "Lets a
    person open a Bash row in the Activity feed to see what the command printed and how it exited. Needs the Agent
    activity feed on, and the reporter's activityOutput option on the machine as well. Output is held in memory while
    the panel is open and is never stored. Off, no output is captured or sent." It sits under Agent activity feed.
    With a warning bar (`role="note"`) under it while it is on: "Output holds whatever a command printed: file
    contents, environment dumps and tokens the redactor does not know. Podium hides the secrets it recognizes, but it
    cannot promise to catch all of them. Anyone who can open the Activity panel of a session can read its output
    while the panel is open." Off by default.
  - **Respond from Podium** (`respond`, #206, [7.7](../07-server/07-07-hardening.md)).
  - **File diff** (`file-diff`, #319): "Lets the owner of a session, and only the owner, open a changed file's diff in
    the console. The diff is source code, read from the machine only when
    asked, with secrets hidden, and never stored. Needs the reporter's fileDiff
    option on the machine as well." (The reporter's `fileDiffPreload`, on by default, reads every changed file's diff while the owner has the page open; see [5.9](../05-mod-api/05-09-mod-configuration-userconfig.md).)
  - **Orchestrator messaging** (`peer-messaging`, #347, [7.7](../07-server/07-07-hardening.md#orchestrator-messaging-347)): "Lets a person's
    orchestrators find and message each other, on the machines they choose, through this server. Only between one
    person's own reporters. Each machine must also turn it on in podium-reporter, and the owner gives each pair the
    right on My reporters."
  - **Address @group and @everyone in Chat** (`chat-everyone`, #1034): "Lets a message in Chat address @group (every
    orchestrator in the sender's group) or @everyone (everyone signed in). Off, a message that uses either is refused and
    nothing is sent. Addressing one agent as name@location is always allowed. Needs Orchestrator messaging on."
  - **Session recording** (`session-recording`, #353, [7.7](../07-server/07-07-hardening.md#session-recording-353),
    `mockup/podium-recording.html`): "Lets a session's owner, or an Admin, record everything an orchestrator and its
    agents do, so a run can be replayed to see what happened and why. Needs sign-in on the server. Off by default."
    With a warning bar (`role="note"`) under it: "A recording holds whole prompts, file contents, command output and
    tool results. Secrets are removed on the machine before it is sent, but that is best effort. A session is
    recorded only when its owner has allowed it in the reporter and someone has chosen it. Only the owner and an
    Admin can read a recording." When the server has no sign-in the row stays switchable, and its description adds "This server has no
    sign-in, so nothing can be recorded."
  - **My usage page** (`my-usage`, #726): "Gives each signed-in person a My usage page in the top bar with their own spend,
    sessions, failures and tool calls. Only their own: it never shows another person, and an Administrator sees their own
    figures there too. Needs sign-in on the server. Off by default."
  - **Background shell output in the activity modal** (`background-output`, #897): "Lets a person open a background shell or
    monitor in the Activity modal's Background tab to see its whole command and what it printed. Needs the Agent activity
    feed on, and the reporter's backgroundOutput option on the machine as well. Output is held in memory while the tab is
    open and is never stored, so an Admin who reads it is recorded and the person is told. Off, the tab still lists each
    item's state and times." Off by default.
  - **Brain** (`brain`, #1395, [13.1](../13-the-brain/13-01-what-the-brain-is.md)): "Agents can keep and find memories. Nothing
    happens until a person turns a mode on in My reporters, and the machine's own brain option (off, sync or memory) must
    allow it too. A session does the lowest of the three. A session with no person behind it never has the brain. Turning
    this off stops every brain call at once and keeps every memory. Needs sign-in on the server. Off by default." It sits
    before the Release check. As in the mockup (`mockup/podium-admin-memories.html`), the switch asks before it turns the brain on or
    off ("Turn the brain on?" or "Turn the brain off?"); no other flag asks. The mockup's sentence that the console
    then asks everyone to sign in is not true since DECISIONS 86 and is not used.
  - **Release check** (`update-check`, #499, [6.8](../06-reporter-protocol/06-08-version-compatibility.md#the-release-check-499-mockuppodium-update-noticehtml-mockuppodium-update-check-adminhtml),
    `mockup/podium-update-check-admin.html`): "Asks GitHub once a day for the latest Podium release and shows a notice
    when a newer one is out. Off, this server makes no request to GitHub." It is the last row.
- Flags default to on, except `respond`, `file-diff`, `peer-messaging`, `chat-everyone`, `session-recording`, `activity-output`, `my-usage`, `background-output` and `brain`, which are off by default.
- They live in the server's `settings` table (`feature.<id>`), apply to every browser, survive a restart, and
  each change is written to the admin log (`feature_changed`).
- The console gets them in `StateBody.features` and a change as a fresh snapshot.
- A later flag adds one entry to `FEATURES` in `server/src/storage/features.ts`.
- What turning the activity feed off does is under *Right panel* below and in
  [6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md).

## Responding (#206, `mockup/podium-respond.html`)

The mockup is the specification: every string, frame and placement in it is literal, and this section is only
a map of it.

**Respond button**
- **Respond** sits at the right end of the amber waiting band, on the fleet card and on the orchestrator
  page's status band, with the reply icon and, for a question, the number of questions in the ask.
- It shows only while the session waits on its person with an open ask whose kind the session accepts (or,
  idle, with `message` in `accepts`), and only while `features.respond` and `features["activity-feed"]` are on
  and `GET /respond/me` says `enabled` (a token is set: the sign-in is open whenever authentication is on, DECISIONS 86; the flags
  above are what make it mean responding).
- It is never on a blue band (waiting on background work).
- It is gone when responding is off and when the reporter can't answer (`respond` null, or the ask's kind
  removed by `limits`).
- Signed out (with `enabled` true), it is live on every waiting card, since Podium doesn't know whose sessions are yours;
  it leads to the sign-in form.
- Signed in, on a session that is neither yours nor answerable as an Admin, it is dimmed, with "`<Owner>`'s
  session" beside it and the tooltip "Only `<Owner>`, who owns this session, or an Admin `<Owner>` has allowed, can respond."
- The card's own click target is unchanged.

**The modal**
- It opens the existing Activity modal (#118) on the orchestrator's main loop. The modal gains the answer
  panel between the feed and the message box, and the message box at the bottom.
- Expand on the orchestrator's Activity panel opens the same modal, so a message can be sent while the session
  runs.
- The panel's content comes from `GET /respond/sessions/:id/asks/:askId` and is fetched again whenever the
  session's `asks[].state` changes.
- Section 3 of the mockup has every case, grouped as signing in, a question, plan approval, a tool permission,
  its turn ended, and when Podium can't send the answer.

**Signing in**
- Signed out, Respond opens the modal with the feed and the sign-in form (Name, Token, Sign in) in the answer
  panel, and no message box.
- The top bar's far end, after a divider that follows History, Chat, the wall mode button and Admin,
  has **Sign in** (shown while `GET /respond/me` says `enabled`, which is whenever authentication is on), which opens a small Sign in dialog with the same form. Signed in, that spot shows "Signed in
  as `<name>`" and **Sign out**.
- These go after the spacer, at the end of the bar, so the controls before them don't move. Nothing is added
  next to the connection pill.
- A wrong pair, an empty field, the lockout and a sign-in that ended show the mockup's messages.
- The page never keeps the token.

**The feed**
- An answer, message or command sent from Podium is a feed entry: "You, from Podium:" for the signed-in
  person's own, "`<Name>`, from Podium:" (for example "Alex, from Podium:") for someone else's, with the
  mockup's notes, such as "(queued until the session is idle)". The entry keeps the whole message, up to the
  message limit of 20,000 characters, in the live feed and in the Activity history alike (#1818); only the
  entries the reporter sends are cut to 300 characters. The server redacts the entry before showing or keeping it
  ([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md)); the session gets the message as typed.
- The server adds these entries to the loop's in-memory feed ([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md)) when it
  takes the delivery and updates them when the mod reports its result. In that feed they follow the feed's lease
  rules. When the Admin keeps the Activity history (#432), they are stored in it with the other entries.

**Settings**
- Admin > Settings > Feature flags has the **Respond from Podium** row ([7.7](../07-server/07-07-hardening.md)), off by default.

## Session recording (#353, `mockup/podium-recording.html`)

The mockup is the specification: every string, frame and placement in it is literal, and this section is only a map
of it. It is built from the components on `development` (the mockup's notes say which are new), and a new component
becomes a standard in the release-prep PR, not in the feature PR.

**Admin**
- **Settings > Feature flags > Session recording** (`session-recording`) with its warning bar ([8.1](#feature-flags-118-mockuppodium-feature-flagshtml)
  lists the others). It stays switchable when the server has no token, and its description then adds "This server has no sign-in, so nothing can be recorded."
- **Settings > Session recording** holds the form of the three limits: *Keep a recording for* (a number and hours or
  days, 6 hours by default, at most 7 days), *Disk budget* (GB) and *Limit for one session* (MB). Saving is the
  page's primary button and is written to the Admin log; a shorter time removes recordings that are already older,
  and the form says so. A line under it says how many recordings and how much is stored, of the budget. The defaults
  are set from measurement ([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md#session-recording-opt-in-353)).
- **Recordings** (a section on the same page) lists every recording, running or kept: the session, who owns it, who
  started it, its state as shape plus word (Recording, Stopped, Limit reached, Budget reached), size, when it goes, and **Stop** or
  **Open replay**, and **Delete**. Stop and Delete ask first in the warning-bordered confirmation box. The state word is
  `.badge.recording` (a filled dot, in the critical color) while it records.
- *Stored activity* lists the same recordings with its Source filter set to Recordings.

**Choosing what to record**
- **Recording** is the last cell of the orchestrator page's facts panel, after Fork, shown to the session's owner and an
  Admin (to everyone else it states the state and has no button). The facts stay twelve cells in two rows of six:
  Machine and System become one cell (`Silverbolt | macOS 26.0`). Not recorded, the cell is a button like Resume and
  Fork: the word **Record** and the record mark. Recorded, it states the state and when it goes.
- The record mark is a ring with a disc inside. The ring is always neutral; the disc is neutral when idle, absent
  when the recording is only kept, and critical and pulsing on the app's shared beat (`data-beat`, still under
  reduced motion) only while it records.
- **Record** opens the modal with the Respond modal's option rows: the orchestrator, its agents and its forks, each
  with a box. Recording is per loop, starts when **Start recording** is pressed, and keeps nothing from before. The
  modal has five states: the owner allows it; just after Start; the owner has not allowed it (nothing to press, and
  the text names the `sessionRecording` option); the feature is off; and a viewer who is not the owner or an Admin.

**The notice cannot be hidden**
- It is not a wall notice. Wall notices are for informational notes that someone may close, and consent is not one:
  there is **no X and no switch**, on the wall or in Admin, and nothing a viewer can do hides it.
- On the wall, a recorded card gets a second band in the critical color with a filled dot, the words "Recording
  everything" or "Recording N of M loops", and who started it and when it goes (`.band.recording`).
- On the orchestrator page, a layer inside the page's surface above its band (`.rec-bar`) says what is kept, who
  started it, which loops are recorded and which are not (in words, not on the agent table), and when it is deleted,
  with **Stop recording**, **Open replay** and **Delete recording** for the owner and an Admin.
- When an Admin opens a replay of a session that is not theirs, its owner is told (#1075, `mockup/podium-replay-notice.html`).
  Under the layer, a red notice (`.ch-nav.ro.crit`, an eye and words) names the Admin, says only the owner and Admins can
  open it and that it clears about 30 seconds after the Admin stops, and the card's recording band gains a second line,
  "`<Admin>` (an Admin) is replaying it now." After the replay a quiet line stays for each one, newest first, three at
  most: "`<Admin>` (an Admin) replayed this recording on `<time>`, for `<n>` minutes." The red notice has no X: it is shown while the
  replay is live and nothing a viewer does hides it. Each quiet line has an X (`.x`) at the far right that hides it in
  that browser. Only the owner sees them, and so only the owner can close them (an Admin for a session of their own).
  The band's line has no X.
- The terminal shows the same text ([5.3](../05-mod-api/05-03-events-the-reporter-hooks.md#session-recording-from-the-reporter-353)).

**Stopped, ended and limit**
- Stopping keeps what was recorded. The page goes to a third state, "Recording stopped", with the same layer in the
  neutral color and a ring in place of the filled dot, and it keeps **Open replay** and **Delete recording**.
  A recording that hit a limit reads the same way with the limit named.
- An ended session shows its final state (the Done band, all agents done) plus that layer. It is reached from
  History ([8.5](08-05-history.md)), whose row has a line under the name, "recording kept until `<time>`" (shown to the session's owner and to an
  Admin only, from the row's `recording`, [7.1](../07-server/07-01-endpoints.md)), and from Admin's Recordings table.
  Nothing is shown once the recording is deleted or has expired.

**Replay**
- A page of its own, at `#/?open=<id>&replay` (built on #542's address, so it survives a reload; a viewer who may not
  read it sees the refusal at the same address), reached from **Open replay**, with a back link to the orchestrator
  page. Read-only: a replay never runs anything or sends anything to the session.
- It is the Activity feed's rows, oldest first, with the loop's name before each row, and a collapsed result under
  each tool call, the one its `callSeq` names (a stored row carries its own `seq`, so calls that overlap get their own
  results; a result with no `callSeq` goes to the oldest call of the same loop and tool still waiting). A loop filter, a position slider (`.scrub`) and **Jump to next failure** move through it. A failed
  call uses the failure box. A compaction, a clear, a gap, a stop and a limit are marked rows (`.feed li.mark`). A
  prompt, a clear or a compact that came from Podium, and a `decision`, show who sent it as the Activity history marks
  a Podium entry ("You, from Podium" for the signed-in viewer's own, else the name). A `decision` is a row of its own
  right after the call it answers (`callSeq`), reading `Answered a question`, `Approved a plan`, `Sent a plan back`,
  `Allowed a tool once` or `Denied a tool` by `name` and `failed`, with its text; one with `failed` uses the failure
  styling, because it refused something.
- **It loads the newest 200 rows** (`RECORDING_LIMITS.page`) and **Show older** pages back through a long run
  (`GET …/recording?before=`, [7.1](../07-server/07-01-endpoints.md)). The whole result is stored; it is not all loaded at once.
- **Thinking.** The replay says in its header that thinking text is not available, and each place the model thought has
  a Reasoning row that reads "Thinking: text is not available" ([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md#session-recording-opt-in-353)).
- States: loading ("Loading…"), a failed load (the error box with Try again), nothing recorded yet, a delete asking
  first, a stopped recording, a recording that reached its limit, and a viewer who is not the owner (the empty-state
  box with a plain refusal). When the person it was read for signs out or another signs in (#1547), the rows leave the page and "Open this recording
  again" stands in their place with **Open recording**; nothing is read until it is pressed. A loop name too long for its row is cut with its full name as a title.
- Confirmations: in Admin, the warning-bordered box with a button for each answer. Everywhere else, the Respond
  modal's confirmation box: a bold question, Cancel, and the critical-colored action button. Stop, Delete and Delete
  this recording all ask first and say what stays and what goes.

## Wall notices (#114, `mockup/podium-wall-notices.html`)

The lower-right notice (#1506, `mockup/podium-group-channels.html`; #1547, `mockup/podium-notification-center.html`): every notice the console shows for the person is drawn in one place, the lower-right corner (`components/NoticeCorner.tsx`), and a place that has one hands it to `useCornerNotices`. The wall's notes are
among them; the old stack at the bottom of the wall is gone (#1506, rule 14 of #1391). The places that raise them are mounted once, above the page switch (`Console.tsx`), so a notice shows on every page whether or not the page it concerns was ever opened. When who is signed in changes (a sign-out, an ended sign-in, another person, or a sign-in on a tab that had none), every notice raised or read before is dropped, with the confirmation of a closed one and the status line, the list closes, and what is owed is read again.

**What a page has open goes with the person it was read for (#1547).** My reporters, My usage and Chat start again for the new person. A full task prompt or answer and a file diff close, and so do the stored and live Activity entries; another person who signed in gets the stored entries by opening the page again. The Respond window closes when a different person signs in (the same person signing in again finds it as it was). In Admin, a person's words are cleared, the token shown once goes when a different person signs in to the console, and both go when another Administrator opens Admin in the same browser. Another person's sign-in also ends the Admin session on the server ([7.7](../07-server/07-07-hardening.md#the-admin-api-apiadmin)), so an open Admin page goes to its lock screen with nothing left on it and says "Someone else signed in to the console, so Admin is locked. Sign in with your name and token to continue." It does not reopen by itself as the newcomer, though an Administrator who loads Admin again opens it as themselves. No read is made again by itself, so none is recorded or told that nobody asked for; a read already made stays recorded.

- **Severity.** There are three, each a shape, a word and a color, so none is shown by color alone: **Info** (a circle with an i, the ordinary notice), **Warning** (a triangle, the warning color) and **Critical**
  (a circle with a cross, the critical color, announced as an alert). Each card is the severity's color on a 4 px edge, with the word and a time: the server's time where it gives one (group, credential and concluded notices), else when the console first saw it, with the day added when it is not today.
- **Order and one at a time.** The most severe first, then the newest. The popup shows one notice. With two or more, a bar under it holds **Back**, "N of M" and **Next** and nothing else, and paging dismisses nothing; with one notice there is no bar. A new notice raises the count and leaves the shown one in place; a new critical notice, and the confirmation of what the person just closed, are shown at once. There is no Hide button (#1657): the X on every card is the one control that closes a notice. A Warning and a Critical notice stay until they are dealt with. The popup draws nothing while it has no notice to show.
- **Where it sits (#1683, `mockup/podium-align-notices.html`).** 14 px from the right and 14 px above the bottom of the window, at every width, drawn over the notifications area. With a bar under it the bar is the lowest thing, and is as wide as the card.
- **Folding (#1683).** About 10 seconds after an Info notice is on screen (in the popup or the open list, in a visible tab; the pointer or focus on it holds it, and the wait starts again when they leave) it folds: it leaves the corner and stays in the list and the area's count, not dismissed, and does not come back to the corner. A line along the card's bottom edge shows the wait, dashed while held. Info never folds while the person owes it something: an Acknowledge card, a live read, or a link to something to decide (a new request to a maintainer, an offer to the person, and an ask to maintain that an Admin can appoint from). For all of these the X only puts the card into the list.
- **Confirmations (#1683).** What the person just did is confirmed by an Info notice. With nothing to press it goes entirely after its wait; with an action (Undo, Open it, Unpin, See sent offers, Open Admin > Settings) it folds, so the action stays reachable in the list. The word after a purge ("Purged. Now rotate the secret") asks something of the Admin, so it never folds or goes: it stays until its X. An Admin's other confirmations can name a memory or a person, so they also go when Admin locks.
- **Yielding (#1683).** While a menu or dialog is open, or the focus is in a message box (a composer, a message being edited, or a text field of an answer), Info, Warning and the bar are hidden, the area still counts them and their wait does not run; a new notice is still announced and the focus is never moved. A Critical card is never hidden: it sits above the message box (in the resting corner when there is no room above it), under an open menu, and behind a modal dialog as at rest.
- **The list.** The notifications area's line and edge tab open every notice not yet dismissed, under the heading "Notifications" with "N, most severe first". It rises over the page, which is blurred, and lies above any open modal. Esc, its X ("Close notifications"), the edge tab, the line or a press outside closes it; opening it puts the focus on its X, as for any modal, and so does dismissing a notice that held the focus; focus is held while it is open and goes back to what opened it; Esc closes only the list, not a modal under it, and does not leave wall mode. Closing it dismisses nothing. Empty it says "No notices. New ones appear here and in the lower-right corner."
- **Announcing.** A notice that arrives in the popup is a status, a critical one an alert. One that arrives and is not shown is announced by its severity and name. Paging announces the position only.
- **Controls (#1657).** Every card has an X in its upper right (accessible name "Close notice: `<name>`"). On a notice that needs no action from the person the X is a true dismissal. On one that still needs them (an Acknowledge card, a live Admin read) it only closes the popup: the notice stays in the list and the notifications area, comes back to the popup with the next new notice, and a live read is never silenced. A card may also have an **Acknowledge** button for an event the person is told of once, and actions of its own under the text: an in-app link on the left, directly under the note, and buttons right-aligned, with the same space under a last link as under a button. A notice that cannot be dismissed (a live Admin read) has the X, a line saying that it stays in the list, and no Acknowledge button. In the list the X follows the same rule, and closing a card that needs an action closes it for that opening of the list only. There is no Dismiss all.
- **Where it is used today.** The wall's notices (below), the confirmation after one is closed, the notices of a replaced credential (#1434; the replacement a warning, the first use of the new
  credential an Info notice) and an Admin's "Stopped reading" (it stays when the Admin moves to another page, until its wait ends, its X, another read, Admin locks or ten minutes pass). The group notices (#1488: a person added, removed, revoked or restored, and a group archived or unarchived) are built on it and show on every page while the person is signed in, from `GET /api/fleet/respond/group-notices` and read again on the `group-notices` stream event: each stays until dismissed (folding aside), a member's has **Acknowledge** and no X, and the notice to the person who was removed has an X only and is Critical (Info for an add or a restore, Warning for the rest). The notices of a change to who can read a project, the join, read and leave alert and an Admin's read of a group channel or of a project's memory (#1433, `AccessNotices.tsx`, from `GET /api/fleet/respond/access-notices` and `group-channel-reads`, read again on the `access-notices` stream event) are built on it too: an access notice has an X that hides it in that browser only; the alert is Critical with the line "Stays for 30 days. It cannot be dismissed." and no X; Admins who read one channel or one project at once are one Critical notice that clears about 30 seconds after the last stops, then an Info notice with an X; and a channel row in Chat carries a red **Admin reading** tag while a read is live ([13.8](../13-the-brain/13-08-the-console.md), mockup `mockup/podium-memory-notices.html`). An Admin's in-thread red notice, the record lines of an ended read,
  the consent bands of a recording and the errors a page shows (the status message at the top of the main column) are not notices of this kind and keep their place.
- The wall's notes keep their rules, with one change (#1657): the X of Update available and of Background sessions dismisses the note for this person only, in this browser, and tells the server nothing; their own buttons, **Skip** (the release, for everyone) and **Turn off** (the note, for everyone, with the confirmation that says where to switch it back on), act for everyone as the X did before. Each note's action stays in the note.
- **Turn off** turns a notice off for everyone (`POST /api/fleet/notices/:id/close`) and shows a confirmation, an Info notice
  in the same corner, that names the notice and links to `#/admin/settings`. The confirmation has its
  own X and, having that link, folds into the list after its wait (above). It stays when its link to Admin > Settings is followed.
- Errors and connection problems are not notices. They keep their place and have no X, and so does the short
  status message at the top of the main column that clears itself after 6 seconds. What a notice's own control could not
  do is said there on every page, and in the list while it is open.
- The switches live in Admin > Settings > Wall notices, one row per notice (name, one-line description,
  On/Off). They are stored in the server's `settings` table and sent to the wall in `StateBody.wall`, so they
  apply to every browser and survive a restart. A change reaches open tabs through the `wall` stream event.
- All notices default to on.
- The notices are the background-sessions note, the concluded-direct-messages note and the update notice. The first two are in
  `NOTICES`; the update notice is handled apart (below). A later notice that has its own switch adds one entry to
  `NOTICES` in `server/src/storage/features.ts` and one to `WallNotices` in `Console.tsx`.
- **The concluded-direct-messages notice (#1283, `mockup/podium-chat-dm-ended.html`)** is in `NOTICES` as `concluded-direct-messages`
  ("Concluded direct messages", on by default). There is one row for each Direct Message that was concluded because an agent in it ended, for the people in it only. It reads
  `Tester ended.` then `Its direct message with dev was concluded and deleted. A conversation with two or more people stays.`, and adds `A message you wrote to it was not delivered.`
  (or `N messages you wrote to it were not delivered.`) when a message of the person's never reached the agent. When the agent was cleared with `/clear` (#1340) the heading is
  `Tester was cleared.` and the text starts `It is still running under a new session.`. It reports an event, not a standing state, so it departs from
  "closing turns it off for everyone" as the update notice does: its X is "Close notice: Concluded direct messages", dismisses only that row (`DELETE /api/fleet/respond/chat/concluded/:id`),
  and the confirmation is titled **Notice dismissed** and says `“Concluded direct messages” will show again the next time a direct message is concluded. You can turn it off in Admin > Settings.`
  The switch under Admin > Settings > Wall notices turns the whole kind off. The rows come from `GET /api/fleet/respond/chat/concluded` and are read again whenever the console's `chat`
  signal moves; the server keeps them in memory for 24 hours, so a person who was not connected when it happened is not shown it, and a restart forgets them.
- **A concluded Direct Message that is open (#1283).** The thread stays open with the read-only banner `Tester ended. This direct message has been concluded and deleted. Nothing in it is kept.`
  (and the not-delivered sentence), a **Back to conversations** button, and the composer off (`This direct message has ended.`). Nothing else of it is left to show: the console reads
  no messages for it, shows none and shows no read error (a 404 on a Direct Message is told by the composer, `That conversation is gone, so nothing can be sent.`), and the banner is as high as its text (#1340).
  After a `/clear` the banner reads `Tester was cleared. It is still running under a new session. This direct message has been concluded and deleted. Nothing in it is kept.`
- **A conversation of people and agents that stays after an agent ended (#1283).** The agent is listed as `Agent, ended` in the members panel and an `Ended. It can no longer be written to.`
  tag in the header, the thread ends with the line `Tester ended. This direct message has been concluded for Tester. You and Maya can keep writing here.`, and a message that would
  go to the agent is skipped with `it ended, so it did not get this message`. A conversation with two people and one agent shows this way. "Ended" is read from the session, so it holds after a restart.
- **The update notice (#499, `mockup/podium-update-notice.html`)** is the one notice that is not in `NOTICES`. It reads
  `Podium 0.15.0 is available` and a **Release notes**
  button that opens the release in a new tab. The words are the notice's text; hovering it shows `You are running 0.14.3` and the running label (6.8, The label), and Admin > About shows the same on a screen with no hover. The offered release is a plain number. It shows only while `StateBody.wall.update` is set
  ([6.8](../06-reporter-protocol/06-08-version-compatibility.md#the-release-check-499-mockuppodium-update-noticehtml-mockuppodium-update-check-adminhtml)).
  - Its X is "Close notice: Update available" and dismisses it for this person only, in this browser. Its
    **Skip `<version>`** button hides the release the notice names, for everyone
    (`POST /api/fleet/update-notice/close`), not the notice: a newer release shows it again. The confirmation after Skip is titled
    **Notice dismissed**, says `“Update available” will show again when a release newer than 0.15.0 comes out. You can turn the release check off in Admin > Settings.`, and
    links to Admin > Settings as the others do.
  - Its switch is the **Release check** flag under Feature flags, because turning the notice off for good means
    stopping the check. It has no row under Wall notices.
- Whether background sessions are shown is a separate server setting (`StateBody.wall.showBackgroundSessions`,
  off by default), switched in Admin > Settings > The wall or by the note's Show them / Hide them link, so
  turning the note off never removes the way to show them.
- Whether a card is titled with its machine is a third setting (`StateBody.wall.cardTitleMachine`, #480), switched
  in Admin > Settings > The wall (**Title cards with the machine**), off by default, for everyone on this server and
  without a restart: the change reaches open tabs through the `wall` stream event. Off, a card's title is the
  session's name alone, as before. On, it is `machine | session` (`Silverbolt | Foobar`), on the wall's cards only;
  the rail, the Board, the orchestrator page and History keep the session's name. The fallback: a session with no
  machine name (a reporter with no `userName`, or older than 0.9.0) is titled with its session name alone, and a
  session with no name with its machine's name alone, so a title is never empty and never has a lone pipe. The
  change is written to the Admin log (`wall_card_title_changed`). An older server's `wall` with no
  `cardTitleMachine` reads as off.

## Model prices (#117, `mockup/podium-model-prices.html`)

Admin > Model prices is its own page since #143 (under Server, after Settings).

- A sentence says the figures are US dollars per million tokens, that changing one changes today's cost
  everywhere at once, and the date of the built-in sheet.
- One table: a row per model (the built-in rows in the sheet's order, then the models the Admin added), with
  five price columns: Input, Output, Cache read, Cache write, 5 min and Cache write, 1 hour.
- Haiku 5.5 is two peer rows, both named `Haiku 5.5` with the prompt size under the name (`Prompts up to
  100,000 tokens`, `Prompts over 100,000 tokens`), joined by a dashed divider while a full divider separates
  models.
- Each price is a text box with a number keyboard and an accessible name such as
  `Sonnet 5.5 cache write 1 hour`.
- A box whose value differs from the saved one has an accent border, and the row shows Cancel and Save (a row
  with no unsaved edit shows nothing).
- A saved row that differs from the built-in price shows a Changed tag, a note with the built-in input price
  and a Reset to built-in button. An Admin-added model shows an Added by you tag and a Remove button.
- A value that is empty, not a number, negative or over 1000 is refused on the row with a message that names
  the price (`Output must be zero or more.`), the box is marked `aria-invalid`, and nothing is sent. A refusal
  from the server is shown the same way.
- Above the table, an **Add a model** section with a **Model id** field and an **Add model** button adds a row
  with empty boxes (all five must be filled before Save), and refuses an id already in the table.
- A saved change reaches every open browser as a fresh snapshot.

## People view (#34, `mockup/podium-people.html`; the controls row #245, `mockup/podium-wall-controls.html`)

It appears once any live session's `owner` is a person (not `Admin`, not null). Until then the wall, the rail
and the right panel are exactly as above.

**Controls row**
- The wall's one control row, the same row as the status filter, Sort by and the text filter, gains an
  outlined **People** cluster (#245): **Group by** (People, Group, All, and Me while a person is signed in) and
  **Order by** (Needs attention, Spend, Name; hidden for All and Me).
- Order by orders the bands and Sort by, beside the filter, orders the cards inside each band. Their tooltips
  say so.
- The row gives way in a fixed order as the wall narrows, measured on the toolbar's own width and never hiding
  a control:
  - below about 1470 px, the caption "N shown · M cleared today" becomes an info icon whose tooltip and
    `aria-label` carry the same words;
  - below about 1300 px, the cluster takes its own line under the filter row, so the row is never more than
    two lines;
  - below about 651 px, the buttons and the Sort by menu tighten;
  - below about 635 px, the cluster's "People" label is dropped;
  - below about 599 px, the text filter gives a little more.
- With the people view off, the row is the plain toolbar and keeps its caption in words.

**Group by modes**
- People are derived from live sessions only: a person whose sessions all leave has no band.
- *People*: one band per owner, keyed by the name, so one person on two machines is one band.
  - A band header is a button that collapses the band to its header (`aria-expanded`, "N hidden").
  - It shows a monogram (one or two initials in a neutral circle; a person never gets a color, because color
    means model and status), the name, a "you" tag for the viewer, the person's group as a chip, the machines
    the person's live sessions run on, "N live", the waiting and stale counts in amber, and the person's share
    of today's estimated spend (`kpis.costTodayByOwner` against `kpis.costToday`) as an amount, a percentage
    and a neutral bar.
  - Sessions reported with the admin secret are the **Admin** band and sessions with no owner the
    **Unassigned** band, always after the people.
  - Each card in a person's band gets a line with its machine (`machine.name`, plus the first four characters
    of `machine.id` when one person has two machines with the same name).
- *Group*: one band per group from Admin that is not archived, holding every member's orchestrators, each card naming its owner.
  A person in several groups is under each of them (#1491), by the group's id, so a rename moves no one. A change of
  membership, a rename, an archive or an unarchive reaches an open console with a fresh snapshot, with no refresh.
  Spend is not counted twice: a person's spend is counted once, in the group they have been in longest (DECISIONS 89),
  and another band that lists them says "N people are counted in another group", with the names in its tooltip. Picking a
  group in the list leaves only its band.
  - A group with no live session has no band.
  - People with no group, Admin and Unassigned are under **No group**, last.
  - The viewer's group is marked "your group".
- *All*: the flat wall, each card naming its owner (called None before #245).
- *Me*: offered only while a person is signed in to the console ([7.7](../07-server/07-07-hardening.md); `GET /respond/me` with a
  name that is not `Admin`). A flat wall of only that person's orchestrators, each card naming its machine but
  not its owner, ordered by Sort by. A remembered Me with nobody signed in falls back to People until someone
  signs in.
- Cards inside a band follow the Sort menu and the status and text filters, and a band with nothing left to
  show is hidden.

**Order by**
- *Needs attention* puts the signed-in viewer's band first, then the most waiting plus stale, then the most
  spend.
- *Spend* is most spend first.
- *Name* is alphabetical.

**Rail and right panel**
- The left rail groups the same way. A header per band (monogram, name, you tag, attention count, orchestrator
  count) is a toggle that narrows the wall and the rail to that person or group, and **All orchestrators**
  undoes it. The wall's control row no longer repeats that with a "Showing X" line.
- For Group, All and Me each rail row carries the owner's monogram.
- The right panel on the wall is the activity list alone. Spend by person or group is on Admin > Reporting > Spend
  (#239, above).

**Remembered state and "me"**
- Group by, Order by and the collapsed bands are remembered in `localStorage` under `podium.people`, read and
  written with try/catch.
- Who "me" is comes from the browser's sign-in, the same one Respond uses, so it exists only while the Admin's
  respond and activity-feed flags are on and someone is signed in. Signed out, or signed in as `Admin`, there
  is no Me, no "you" tag and no viewer's band first.
- #245 retired the "You are" picker, "Only me" and the `podium.me` key. A stale `podium.me` is ignored.
- Names and machine names are untrusted text and drawn as text nodes.

## Pinned cards (#496, `mockup/podium-pin-cards.html`)

A person can pin a wall card so it keeps its place until they unpin it. Pinning is on the Fleet wall only: not the
Board, History, Admin or the rail, and there is no dragging a card to a new place.

- Each wall card has a pin button in its first row, just before the model chip. The row keeps an empty 24 px space
  there, so no card text is covered; the button is a sibling of the card's own button, laid over that space. Its name
  is "Pin `<session>` to its place on the wall" and, once pinned, "Unpin `<session>`", with `aria-pressed`. It shows on
  hover and keyboard focus (always on touch screens). A pinned card always shows it, filled, and has a stronger
  border, so pinned is not shown by color alone. Any number of cards can be pinned.
- A pin holds a slot: the card's place in reading order (first, second, third...) in its wall, or in its band
  while Group by makes bands. The slot is the card's position when it was pinned. The card holds that slot while
  statuses, costs, activity and the sort order change and while other cards appear, leave or re-order; the unpinned
  cards fill the other slots in the usual order. Unpinning returns the card to the usual order.
- Two pinned cards never share a slot: a later pin that would take a taken slot goes to the next free one. A slot
  past the last card means last, and the card returns to its slot as more cards arrive.
- A slot is a place in the flow, not a row and column, so a change in the number of columns (a window resize, a pane
  moving) leaves it reading in the same order, left to right and top to bottom.
- A pinned card the filter hides, or that Group by "Me" leaves out, is not drawn and leaves no gap: the other cards
  close up, and it returns to its slot when it is shown again. Its pin is kept. Changing Group by changes the
  band, so the card keeps the slot number it was pinned at in whatever band it falls in.
- A pin for a session that ended or was removed is dropped once the fleet is loaded, so no stale pin remains and
  a session that comes back is not pinned.
- Pins are remembered per browser in `localStorage` under `podium.pins` as a list of `{ id, slot }` (at most 200),
  read and written with try/catch. They are not per person and the server does not know about them. Anything
  unreadable is ignored.

## Reporters page (#142, `mockup/podium-reporters.html`)

Admin > Reporters, under People and access after Groups, with the number of reporters as its badge. Admin only,
like the rest of Admin.

**The list**
- A strip of five buttons (**All reporters**, **Reporting**, **Idle**, **Silent**, **Not since restart**),
  each with its count from `counts` and a tooltip with the state's definition, filters the list
  (`aria-pressed`).
  - A row's own state is a focusable element whose tooltip adds when the reporter was last heard and, for Not
    since restart, when the server started and that the server cannot tell whether the reporter still runs.
  - "no name set" under an unnamed reporter's name explains the same way and is also in the detail.
- Under it, a **Search reporters** label with its field to the right, which searches machine, person, address,
  machine id and version after a 250 ms pause.
- The table columns:
  - State.
  - Machine (with its machine id, or "no machine id, matched by address ...").
  - Person ("Admin" for the admin secret).
  - Token: the token's key id, or `admin secret` as plain text on a row an older Podium recorded with it (the admin
    secret can no longer report, #683, so there is no warning, band or filter for it).
  - Reporter version: a warning with "outdated" or "newer" beside a version outside the supported range, "no
    mod" for the settings hooks.
  - Last report ("3 h ago", counted from the server's `serverTime`).
  - Sessions (with "N live").
- The headers sort (`aria-sort`), and no column moves when one is clicked (#1144): the arrow has room on every heading,
  and the columns keep their widths until the search or a filter changes. The table is paged like the other Admin lists.
- There is no note under the table. What Silent and Not since restart mean is the tooltip on the state chip and
  on the strip button:
  - "Silent means the server has not heard from this reporter for a while. It does not mean the reporter is
    turned off: Podium can only see what arrives."
  - "Not since restart is what every reporter reads after this server restarts, until it reports again. Most
    rows show it for a short while after a restart; it does not mean they stopped."
- How an unnamed reporter is named and matched is the tooltip on "no name set" (#181).
- The list and an open detail ask the server again every 10 seconds while the page is visible, so a reporter
  that stops moves to Silent without a reload.

**Removing reporters**
- Each row has a checkbox, and the header box selects the page. When more rows match than fit, a line offers
  **Select all N that match** (sent as `match`, so it reaches past one page).
- A bar above the table, always there so the rows do not move, reads "Tick reporters to remove many at once."
  until a row is ticked, then shows **N selected**, **Remove N…** and **Clear selection**.
- Removing asks "Remove N reporters from the list? They come back if they report again, unless ignored. Their
  sessions are not touched." with **Remove N reporters** and **Keep them**.
- With a state chosen, **Remove all `<state>` (N)** beside the search asks the same.
- **Remove from list** has a tooltip that says what it does and does not do: it takes the row away and nothing
  else, the sessions stay, and the reporter comes back the next time it reports (#181).

**Ignore rules**
- **Ignore rules** is its own section after the reporters section (a heading, a help line and its own panel,
  like the other Admin pages).
- It lists each rule (what it matches, the pattern, when added) with **Remove rule**, says a matching reporter
  is refused and its sessions stop appearing until the rule is removed, and has a form (**Rule matches**,
  **Pattern**, **Ignore matching reporters**).
- A reporter's detail has **Ignore…**, which sits at the right of the header beside **Remove from list** (the
  name and state stay on the left; #247). Its label ends in an ellipsis because it opens a choice before
  anything happens, and its tooltip says so. It offers this reporter only, everything from its address, or
  every reporter on its version, and says its reports are turned away.
- Admin > Settings has **Forget old reporters** (off by default) with a **Days** box (30 by default), in its **Reporters** section.
- Admin > Settings holds, in order: Feature flags; Session recording limits and Recordings (only while `session-recording` is on); Orchestrator messaging limits (only while `peer-messaging` is on); Chat (only while `peer-messaging` is on, #1495: one box, **Keep chat messages, in days**, default 90, 1 to 365; its line says it covers General, the public channels, My group and every group channel, that the lines about a group channel's members are never removed, and that an archived channel is never removed by it); Wall notices; The wall; Reporters.

**Detail**
- Selecting a row opens its detail in place with an **All reporters** link.
- The header has the name, state and **Remove from list**, which asks "Remove X from the list? It comes back if
  it reports again. Its sessions are not touched." with **Remove reporter** and **Keep it**.
- **Reporter** shows version, compatibility, the harness version (labelled with the reporter's own harness, Claude Code or OpenCode), first seen, last report, and sessions seen
  (with a tooltip).
- **Where it comes from** shows machine, machine id, source address, person, and token as `pdm_<key id>` or
  "admin secret" on an old row.
- Below the details, **Recent sessions** and **Reports the server turned away** are each their own section with
  a title, a help line and a panel, like the other Admin pages (#188).
  - Recent sessions has the shared pager (**Rows per page** 25, 50 or 100, 50 by default, **Back**,
    **Next**), so every session the server still holds for the reporter can be reached.
  - The turned-away list is not paged, since the server keeps at most 20 per reporter.
- Explanations sit in tooltips (`title`), shown with a dotted underline.
- A reporter removed while its detail is open shows "That reporter is no longer on the list."
- Machine names, addresses and refusal reasons are untrusted text and drawn as text nodes.

**Requests waiting for a person** (#1389, `mockup/podium-admin-request-read.html`). While orchestrator messaging is on, a reporter that has a person shows
**Requests waiting for <person>** between its details and **Messaging**: the open requests between that person's own reporters, newest first, in the Admin pager
(25, 50 or 100 a page, 50 by default). The server sends no held message's text and no agent's reason with the list.
- Each row is **Held message** (who sent it to whom, on which machines, how long ago), **Access request** (who asks to see or send to which machine, and "It gave
  no reason." when it gave none) or **Admin proposal** (which holds no words and has no control). A held message and a reason have **Read message…** or **Read
  reason…**, whose accessible name starts with those words and adds who and when.
- **Reading asks first**, in a small dialog, "Read this held message?" or "Read this reason?": a warning callout (the person is told, every time; the Admin log
  records who, whose and when, never the text), **What they see** (In the console, In their session, If they are away, with the sentence the person gets under
  the Admin's name, or "Admin secret"), how the read ends, then **Cancel**, focused, and **Read and tell <person>**. With a read already open it says that
  reading this ends it.
- **The words** open under their row as text nodes, in a labelled region ("The message, 214 characters. Only <person> can answer the request.") that is capped
  and scrolls, and takes the focus. A red notice above the list says what is being read, that the person is told and that their notice clears about 30 seconds
  after the read stops. **Stop reading** is in the notice and again under the words. Stopping says "Stopped reading" and gives the focus back to the row's
  control. One read is open at a time, and the row being read stays in view if newer requests push it to the next page.
- The page pings every 15 seconds, hidden or not, and again when the tab comes back. A read ends, and the words leave the page, on Stop reading, a change of page
  or page size, leaving the reporter's page, closing the tab, Admin locking, a second read, and the console's signed-in person signing out or another signing in (#1547), which says in a plain note why. A ping answered "orchestrator messaging is off" clears the words,
  takes messaging off the page and says so in a plain note; one answered "no longer waiting" says the request was answered or removed; one refused as too late
  (409), or 30 seconds with no ping the server took, says "The read ended because Podium did not hear from this page for more than 30 seconds, so the words were
  cleared. It stays recorded, and <person> still gets the line saying you read it."
- While a read is out (asked for and not yet answered) every **Read message…**, **Read reason…**, **Show message** and **Show reason** button is disabled
  (`aria-disabled`, so the one pressed keeps the focus): no second read can be confirmed and then dropped.
- A request that had gone, or messaging switched off, when the Admin confirmed says nothing was read and the person was not told. Another refusal shows the
  server's reason as an error.
- **The Admin's own reporter** (by person id, never by name) has **Requests waiting for you** with **Show message** / **Hide message**: no dialog, notice, ping
  or record. The admin secret is no person and is always told.
- A person with no open request shows "No requests between <person>'s reporters", saying what would show and that a person's messages to their agents are not
  listed here.

## My reporters page (#347, `mockup/podium-my-reporters.html`)

Built (#415). A console page, `#/me/reporters`, for a signed-in person. The rules are in
[7.7](../07-server/07-07-hardening.md#orchestrator-messaging-347).

- The top bar reads *Signed in as Ed*, then **My reporters · N waiting**, then **Sign out**, with 16 px between the
  name and the button (approved on #347). **My reporters** shows once a person (not the admin secret) is signed in
  (with messaging off it counts nothing), and "· N waiting" only while N is above 0: plain **My reporters** at 0 and before the first
  read. On the My reporters page the link is left off, since the pill names it. The page and the count
  share one read, every 10 seconds on the page and every 30 seconds elsewhere.
- **A revoked reporter** (#684, SPEC 13.8, DECISIONS 83 and 86). A token reporter that the HTTP port refused is listed beside the live ones, with or without messaging on,
  as a **Revoked** row (a red badge in the State column, the machine's name or its address, **Stopped** in the Messaging column, "Refused <time> ago", the Admin switch off and unavailable). Under the list a note reads
  "<machine> is revoked, so nothing is sent or received on its links.", and a callout titled "To connect this machine again" ("these machines" for several) gives three steps: **Update the podium-reporter.** (with the harness's own
  update line; for OpenCode, `opencode plugin update` then `opencode service restart`, or, for a reporter installed from the zip, unzip the newer one over the same folder and restart the service); **Install a reporter configuration file.** (save the file in `~/.podium/` on that machine and ensure its permissions are set to only allow you to read it; if you're unsure where your configuration file is, ask your Administrator for the file or request a new one);
  and **Start a new agent harness session.** (a session already running does not pick the file up; the podium-reporter needs Node.js on the machine's PATH). It closes with "If any instructions are unclear, ask your Administrator or read the User Guide in the Podium documentation."
  **Reissue config** stops the old file on every machine that has it. The row stays until that reporter connects with a certificate, and for 30 days after its
  last refusal. The Admin page shows no token or certificate mark for it in this release (#683).
- **An Admin's read of a request's words** (#1389, `mockup/podium-admin-request-read.html`; PROJECT.md "An Admin Never Reads in Silence"). While a read is live the
  top bar button carries a red **Admin reading** tag, on every page that has the bar; otherwise "· N Admin reads" counts the reads whose lines the person has not
  seen. With messaging off the button still shows for a signed-in person, so the machines Podium revoked (#684) and an Admin's reads can be found on its page; it counts nothing then. With every feature that uses a sign-in off, the console
  still has **Sign in** whenever authentication is on (DECISIONS 86). Its dialog is the same in every case: the title "Sign in", no subtitle, the body "Use your username and token to sign into Podium. If you do not have a username or token, reach out to your Administrator.", and no footer hint;
  a wrong pair reads "The username and token do not match. Please check the username and token and try again." and empty fields "Enter your username and token to sign in." It does not mention podium-reporter or its options. So the console asks `GET /respond/me` on every page with the top bar,
  whatever the flags.
  - On the page, above everything and with messaging on or off: a red notice with no X for each thing being read now ("Dana (an Admin) is reading a held message
    in your Podium conversation between X and Y."; "Dana and Alex (Admins) are reading …" for one thing two Admins read), saying it clears about 30 seconds after
    they stop. Then a quiet line for each read that ended ("Dana (an Admin) read … on Nov 30 at 14:02.", in local time), newest first, three before **Show N more
    reads**, each with an X that hides it in that browser only.
  - A read is marked seen only once its line has been drawn in a visible tab. The red notice alone marks nothing.
  - The request being read carries the **Admin reading** tag on its box, and a quoted message or reason there is capped, scrolls and is a labelled region.
  - A held message's reads also show on its Direct Message in Chat (the red notice, the tag on the row and the header, then a line among the messages).
- The page mirrors Admin > Reporters for the person's own reporters only, in the Admin page layout under the top
  bar:
  - **Waiting for you**: one consent box (`.confirm`) per request, naming who asked and what changes, with a
    button per answer. An orchestrator's reason and a message waiting for approval are quoted as text. An Admin's
    proposal is matched to its Grid cell and Board card by reporter key, not by machine name, and says what the
    pair has today. An orchestrator's request says what allowing gives, or that it changes nothing when the pair
    already has as much, since allowing never lowers a right.
  - **Your reporters**: machine, state, system, Messaging (On, or Off on the machine, with how to turn it on
    there in words, for each harness seen on that machine, or every harness when none is known), Brain ([13.8](../13-the-brain/13-08-the-console.md)), version, last report, Admin may respond (#1251: a centered `.sw` switch in each row, off by default, "Admin may respond on <machine>: On" in the page's status line, a failed save put back with the page's own error), then the Memories button (#1698: the mockup's order, and no live orchestrators column; the Grid's row headings give each reporter's live count). State uses Admin > Reporters' badge, words and note
    (Reporting, Idle, Silent, Not since restart) from the server's `state`, and Last report is `lastSeenAt` counted
    from the server's `serverTime`. Version is drawn as on Admin > Reporters from the server's `compat`, so an
    outdated reporter is flagged whether or not it has a live session.
  - **Defaults**: Trust my own reporters (a switch), When an orchestrator asks for access (Ask me, Allow,
    Decline), A new right to send starts as (With approval, Without approval), and the owner's stricter limits
    (#436, [7.7](../07-server/07-07-hardening.md#orchestrator-messaging-347)): round trips, messages per minute and longest message, one
    `PeerLimits` row each.
    - A box shows the limit that applies, and its most is the Admin's value. A line says whose value it is.
    - **Use the Admin's limit**, or typing exactly the Admin's value, sends `null`.
    - A value above the Admin's, below 1, not a whole number, or an empty box is refused in its row and nothing is
      saved.
    - When the Admin later goes below the owner's value, the owner's is kept and the row says the Admin's applies.
    - It saves through `PUT /api/fleet/respond/peers/defaults`.
  - **Who can message whom**, with a **Grid | Board** switch that the browser remembers:
    - Grid: rows send, columns receive, and every cell is a select labeled "A to B". The diagonal is between
      orchestrators on the same machine. A cell with messaging off says why.
    - Board: one reporter's peers as cards in four columns (No access, Can see, Can send with approval, Can
      send). Dragging is never the only way: each card has a Move to list. Each card also says what that
      reporter can do back.
    - Giving A the right to send to B asks at once whether B can answer.
- Every level is an icon and a word, the same everywhere: No access, Can see, Can send, with approval, Can send.
  No hue carries the meaning.
- The Admin's view (#416) is the Messaging section on Admin > Reporters > a reporter, in the Admin shell, with the
  same Grid | Board switch. It shows every pair of the owner's reporters, from one read.
  - A change is sent as a proposal and shows as Proposed, waiting for the owner, until the owner accepts it. Only
    more than a pair has can be proposed: No access, today's level, or a level below it are not offered (the server
    refuses them too), since taking a right away is the owner's choice.
  - A `.warnbar` says a change is sent to the owner to accept, and a second one says when the owner's Trust my own
    reporters locks the choices.
  - **Pause all links** in the detail's header applies at once and **Resume all links** undoes it.
  - The details add System and Messaging (On, Paused, Off on the machine, Reporter can't message: update it, or
    Cannot take part).
  - A reporter on the admin secret, with no owner, with messaging off on the machine, or too old to message says so
    in an empty block and offers no choices. With the flag off, Admin shows none of this.
- Empty: "No reporters yet", and how a machine gets here. Not signed in, the admin secret and messaging off each
  get their own empty block too.
- A change shows at once and keeps focus where it was. If saving fails, the page says "Could not save the change:
  … Nothing changed. Try again." and takes back only that change; a newer change still saving stays shown.
- **Panels (#446).** The page sits between the left rail and the Activity panel, as the Board does, and keeps the rail's
  footer (see Left rail) in the bottom left corner.
  - It keeps its own collapsed flags under `podium.collapsed.reporters`, apart from `podium.collapsed` and
    `podium.collapsed.board`, and opens with both side panels collapsed to their edge tabs. The top bar starts open.
    They open and close with the console's animation, which `prefers-reduced-motion` removes, and stack below 1040 px
    as on the wall: rail, page, Activity panel.
  - The rail and the Activity panel show the whole fleet, as the wall does. `GET /api/fleet/stream` sends every viewer
    the same fleet, so they show no orchestrator that the wall would not.
  - Opening the page clears the selected orchestrator, as opening the Board does, so the rail marks "All
    orchestrators". Selecting a session or "All orchestrators" in the rail, or a click on an activity event, leaves My
    reporters for the console, as it does from the Board.
  - The console's own messages, such as a failed Remove in the rail, show at the top of the page in the wall's
    `.callout.notice`.
  - Unlike the Board it has no KPI tiles and no Wall mode button (#446). With Shortcuts on, `[` and `]` open and
    close the panels and `\` the top bar; `w` does nothing, and Esc only leaves a wall left on from the fleet.

## My usage page (#726, `mockup/podium-my-usage.html`)

`#/me/usage`, a page of the fleet console like My reporters (no wall, and its side panels start shut; its collapsed flags are kept under
their own key, `podium.collapsed.usage`). Its pill reads "My usage". It needs sign-in on the server and the Admin's **My usage page**
switch (`my-usage`, off by default, above). With the switch off there is no top bar link and the address says the page was not found
(the route answers 404). Signed out, it says how to sign in and shows nothing.

- It shows only the signed-in person's own figures, an Administrator's included: the server decides whose from the sign-in, the page
  sends no name, group or id, and the server ignores one if it is sent ([7.1](../07-server/07-01-endpoints.md)).
- The header and the filters are those of the Admin Reporting pages (**Period**, **By**, **Break down by**), with no Person, Group or Model
  filter, and the same period applies to every section. It opens on the last 30 days by day.
- Five sections: Spend, Spend by project (it follows Spend), Sessions by outcome, Failures and Tool calls. **Harness** narrows Tool calls
  only, because the daily figures the others read are not kept per harness, and the page says so.
- Every table heading is a button that sorts the table, as on Admin Reporting. Every section has **CSV** and **JSON**, and the top has
  **Print**, for exactly the table shown, with the person's own rows only.
- A period that reaches before the history says "Podium has no history before ..." and shows what there is, never zeros.

## Chat page (#1034, `mockup/podium-chat.html`)

Built. A console page, `#/chat`, reached from **Chat** in the top bar after History while orchestrator messaging is on (left off
the bar on Chat itself). It replaces Traffic ([below](#traffic-page-347-mockuppodium-traffichtml)), and `#/traffic` opens it.
A conversation is a thread of messages, laid out like Slack or Teams: a sidebar and the open thread. The rules for who may read what
are in [7.7](../07-server/07-07-hardening.md#chat-1034) and the routes in [7.1](../07-server/07-01-endpoints.md#routes-for-chat-1034).

- **Chat with Agent (#1067).** The orchestrator page has a default button, **Chat with Agent**, beside the session's name, in one row
  with it. It is a link to `#/chat?with=<session id>`, so it opens in the same tab and Back returns to the orchestrator. It reads the
  same on every page, so its size never follows the name; the name is in its tooltip, "Open your direct chat with <name> in Chat".
  It shows while orchestrator messaging is on, as the top bar's Chat link does, and is left off while it is off. It stays on an
  ended session, where Chat says the session will not receive a new message. Chat opens the person's own Direct Message with that
  agent, or one ready to start when there is none, and opens General for a session it does not list. The address is applied once, so
  a later choice in the sidebar is not undone. Opening one's own conversation is not an Admin read and shows no Admin notice.
- **Panes.** The page sits between the left rail and the Activity panel as the Board does, and opens with both side panels
  collapsed to their edge tabs, kept under `podium.collapsed.chat` apart from the others. The top bar starts open. It has no
  Wall mode button. With Shortcuts on, `[` and `]` open and close the panels and `\` the top bar; `w` does nothing.
- **The chat fills the window** (#1230, `mockup/podium-chat-redesign.html`). Below the banners the chat is as tall as the window, with the same 16 px gutter on all four sides (8 px on a phone), and only the sidebar and the message list scroll; the page does not. At 1040 px and narrower the console stacks and has no window height to fill, so the chat is most of the window tall (never under 360 px) and the page scrolls as a whole, like every stacked page. The sidebar's width does not change.
- **Sidebar.** Three lists (`mockup/podium-channels.html`, #1035), in a column `clamp(300px, 30%, 360px)` wide so that a channel's description and a long Direct Message name are not cut off: **Channels** (*General*, then every public channel by name with its description and unread count, then *My group* for a signed-in person),
  **Direct Messages** (every open or ongoing conversation, with the two agents and the person as the third) and **People and agents** (the person's own
  orchestrators, never a subagent or a fork, and the other people, to start a Direct Message with) (#1234). Each section has a title in 12 px capitals with a count, which stays at the top of the list while it scrolls and folds
  the section with a chevron; a hairline sits between sections. Rows keep the app's 13 px type with an 11 px muted line under it, and the selected row has a bar on its left; a row with new messages has a bold name.
  The Channels, Direct Messages and People and agents titles each have a **+** with a tip, **Create a channel**, **Start a direct message** and **Start a direct message** (the last two open the same New direct message form), in place of the labeled New channel and New direct message buttons; at the
  50-channel limit (beside General) the Channels **+** is off and the reason is under it. A conversation is named for its members, you left out and the other person first, with its agent's tile or the two
  parties overlapped beside the name. Clicking a person in People and agents, or **Message** in its menu, opens New direct message with their name searched. Each row has an unread count, or a mention count (`@ 2`) when it is
  addressed to the person. A Direct Message row also shows when part of its conversation has ended ("Tester ended"). A row that
  is an agent shows the app's own state icon (running, waiting for you, delegating, idle on background work, heartbeat lost,
  done) in the same shape and color as the session cards, and a person shows the avatar below. A People and agents row takes its state's
  color when pointed at or focused. People and agents lists every live session of the person, including one the wall keeps off because it has
  done nothing yet, and a session that ends leaves it by the wall's own leave animation (one class, one time, and the same reduced-motion rule) (#1110).
  **People and agents is paged ten at a time** (#1272, `mockup/podium-chat-people-cap.html`), with the left rail's compact footer (`Showing 1–10 of 23`, then Back, `1 of 3` and Next; with one page, `10 per page`). The page size is fixed. The order is
  the rows that need the person first (an agent that is running, delegating or waiting for you, or one with unread messages or mentions in a Direct Message with it; a done, idle-on-background-work or heartbeat-lost agent does not need the person by its state), then the newest last message in a Direct Message with the person or agent, then the name; a new message moves its sender up. The order and the
  count come from the Direct Messages the console already holds, so nothing is stored for the page, and the page number is the console's own. A person who is not on the page is found with the **+** (New direct message), which searches everyone. A row opens with a click or Enter, and has a **...** button and a right-click that open its menu.
  Above the Direct Messages a notice row says how many messages from other people wait for the person's approval in My reporters,
  and links there.
- **Who sent it** (#1231). Shape says what the sender is, then color, then a word. An agent is a rounded tile in its model's color with a state mark at its corner and an `Agent · <model>` tag by its name; a person is a neutral ring, a gap and a disc with their initials, never a hue (color already means model and status); you are the same disc inverted. Two parties in one conversation overlap as a pair. An avatar is decorative: the name is always beside it, so a screen reader reads the name, and an avatar is a button only where it opens a menu.
- **The menu on a sender's avatar** (#1235). Right-clicking the avatar of another sender in a thread, or pressing Enter, the ContextMenu key or Shift+F10 on a focused message, opens the menu of that sender; the message list is one tab stop and the avatars take none. It opens at the pointer, or under the avatar from the keyboard, stays inside the window, closes on Escape with the focus back on the message and on Tab. A person's menu is **Message <name>** and **Mention <name>**; an agent's is **Message**, **Mention** and **Open orchestration page**. Message is offered on every person and agent in the thread, the members panel and the sidebar and is never hidden: it opens New direct message with the name searched, and when nothing can take it the dialog says why. Mention writes the address (`@Maya@console`) at the caret in the channel's message box and focuses it, and is offered only where a channel is open, so a Direct Message has none. Your own avatar has no menu. An Admin reading as a person gets no item that sends (a person's menu is a note that says so; an agent keeps Open orchestration page).
- **A public channel's thread** (#1035). The header names the channel, says that everyone signed in to the server can read and post in it (every person, orchestrator and Admin; a subagent does not post, its orchestrator does; an orchestrator reads it when it chooses to or when its turn ends),
  shows its description, a link chip when it is linked ("Issue #1035", "Milestone v1.7", "Project podium") and "Opened by <name>" when the opener is still known. An orchestrator's messages name its person ("orchestrator of <name>") where the console knows whose it is.
- **A group channel** (#1492, DECISIONS 88, `mockup/podium-group-channels.html`). Each group channel the person is a current member of is a row under **Channels**, after the public channels, with the channel icon and a lock on its corner, the word **Private** in its tag line, its people and agents, an unread or mention badge and a menu (**Pause my agents**, **Disconnect my agents**; its note says no one can remove its messages). It is read from `GET /respond/chat/group-channels` and again on the console's `chat` signal, so a channel the person left, or that was archived with its group, leaves the list and an open one falls back to General. Its thread has the channel's own view, as a conversation of people has: a header with the lock, its people and agents, a **Private** tag, a paused or disconnected tag for the person's agents (the box stays on, because a stop binds agents only), a line that says who can read it, the members panel (People, then the agents joined to it, with **Add my agents** above them: it lists the person's own running agents, each with **Add** or **Remove**, joining or taking out only their own and read again on the signal), and the messages with a line for each person added or removed and for a revoke, a restore, a rename, an archive and an unarchive (#1488), merged among them by time and drawn centred ("<Admin> added X to the group, so X is in this channel.", "Archived on <date> by <Admin>."). The person edits and deletes their own message as everywhere in Chat. There is no way to open an archived channel from Chat.
- **The retention line** (#1495, `mockup/podium-group-channels.html`). At the foot of the sidebar, for everyone who has Chat, a note with a clock says **Chat keeps messages for N days.** (**1 day** at one), N being `settings.retainDays` of the overview, 90 until an Admin sets another. It is read with the overview, so it is read again on the console's `chat` signal, and saving the setting raises that signal: the number changes on an open page with no reload. A person is told that a group channel's membership lines are never removed. An Admin is also told that the setting is in Admin > Settings and that retention never removes an archived channel.
  An Admin who is not in a channel sees it under **Group channels** (#1490), with its member count and a tag that says reading tells its members (**Needs a named Admin** for the admin secret, **Admin reading** while another Admin reads). Opening it reads nothing: the page says the Admin is not a member and offers **Read as an Admin…**, which opens a warning (it names who is told, in the console and in `podium-reporter`, that Podium logs who, whose and when and never the text, and shows what the members will see) with **Cancel** focused first. **Read and tell N members** reads the channel, as a thread with no message box and no members panel, under a red banner with **Stop reading**; a channel with no members says the other Admins are told, and an Admin who is the only Admin, whether or not the channel has members, sees a banner that says no other Admin was told. A member sees a red notice naming each Admin who reads, while the read is live, and a record line that stays. The admin secret is offered no read. Reading as another person (`?owner=`) shows none of the group channels.
- **New channel** opens a modal: **Name** (lowercase letters, numbers and hyphens, at most 40, not changeable later), **Description** (at most 280, with a count), **About (optional)** (*Nothing*, *Issue*, *Milestone* or *Project*) and **Which one**, and a note that everyone signed in can read and post, Admins and orchestrators included.
  A refusal is shown in place in a red banner in the server's own words, with the focus moved to the field that is wrong: a name that is empty, malformed or taken, a link that another channel already has (the banner names that channel), a reference missing for a kind, and the 50-channel limit. **Edit description…** reuses the modal with the name and the link fixed.
- **New direct message** opens a modal with a search (**Find an agent or person**), a list of **Your agents** and **Other people's agents** (each an orchestrator with its state; never a subagent, a fork or an ended session of another person), a **Message** box and **Send message**. An agent that cannot take a message now is shown disabled with the reason in words. Opened from a person (their row in People and agents, or a menu on them), it opens with their name searched and their orchestrator chosen when exactly one can take a message, the message box focused; with none or several it chooses nothing and the reasons are shown. **Cancel** and **Send message** stay at the bottom of the dialog while the form scrolls.
  Another person's agent says its owner approves before it is delivered, and after sending the page says the message waits for that approval. It starts the same conversation an `@` or the People and agents list does and keeps nothing new.
- **Thread.** The header names the conversation, says who can read it, and shows who is in it as the members avatar stack (below), not as chips. The thread is anchored to the bottom (#1230): the newest message sits just above the message box, and a short or empty thread grows upward from there. A conversation with no messages opens with an introduction to it in place of "No messages yet". **Earlier messages** above
  the oldest loaded one pages back, 50 at a time, keeping the reader's place. The message box is always at the bottom of its pane, and the list above it fills the space and scrolls.
  **Newest messages** (#1036, `.pn-jump`) floats over the bottom edge of the list, above the message box, once the reader has scrolled more than 160 px up from the newest message, and takes them back to it.
  - **Rows and the bubble** (#1232). A message is a flat row, and every message, yours included, is in the same bubble (the `--sel` surface, no border); only yours is on the right. A run from one sender (the same author within five minutes, on the same day) shares one avatar, name and time, and the rest hang under it with their time in the left gutter on hover. A day divider ("Today") separates days, and a red **New** line marks the first unread message. A fenced block in a message is drawn as text in a monospace block that scrolls sideways and takes focus so the arrow keys scroll it, with its language word and a **Copy** button (a refused clipboard says so); inline code is drawn as code. Nothing in a message is HTML.
  - **Keyboard and screen reader** (#1231, #1232). The message list is one tab stop and the arrow keys move between messages; avatars take no tab stop. The list is a polite live region, so a message that arrives while the conversation is open is announced, and the history that loads with it, the Earlier messages a person asks for and a message the person has just sent are not.
  - A message shows its author, the time, its text as text
  (never HTML) and, for a message to an agent, where it is: waiting (until the agent's turn ends), working, done, held (while the
  channel is paused), not delivered or dropped (with why), or waiting for the owner's approval. A mention is a chip in the text. A
  person's message that went to both agents of a conversation is shown once.
- **An @ in a Direct Message with an agent in it** (#1282, `mockup/podium-chat-dm-target.html`). In a conversation that has an agent in it, typing `@` (or the **Mention** button) opens the address list of a channel, narrowed to the members of that conversation: its agents and its people other than the writer, each with its state, and no `@group`, no `@everyone` and nobody outside it. An agent that has ended is listed and cannot be picked, with the reason in words. A message with no `@` goes to every agent in it; one that names members goes to those members only. Under a message that was handed to an agent, one muted line says who it was for with an icon and words ("For everyone in this conversation", "For Tester", "For Maya. No agent received it."), and the delivery line below it names only the agents it was handed to ("Delivered to Tester", "Waiting for infra-notes to take it", "infra-notes did not take it"). A message written before this was kept shows neither. A refusal (an `@name@location` that is not a member, `@group`, `@everyone`) is shown above the box in the server's words, nothing is sent and the text stays. The header of a conversation with an agent says who is in it ("You, Maya and 2 agents."); the members panel says an Admin can read it.
- **Edit and delete your own message** (#1269). There is no button. A right-click (a long press on a touch screen) on one of your own messages opens a menu at the pointer with **Edit message** (hint E) and **Delete message** (hint Del), and Enter, the ContextMenu key or Shift+F10 on the focused message opens it beside the message. Up, Down, Home and End move in the menu and Escape closes it. A message that is locked keeps both items disabled with the reason under them. The same two items are offered in channels (My group, General, a public channel) and in Direct Messages, and never on another person's or an agent's message; an Admin is offered neither on anyone's. The same menu holds **Pin message** or **Unpin message** (#1036, below), between Edit and Delete on your own message and first on another's, before its sender's items; a pinned message of yours keeps Edit and has Delete off ("This message is pinned, so it is a memory and cannot be removed. Unpin it first.").
  - **Edit** turns the text into a box with **Save** and **Cancel**. Enter saves, Shift+Enter adds a line and Escape cancels. A refusal is shown inside the box in the server's own words and the text is kept. A saved message shows "edited <time>".
  - **Delete** asks first: an alert dialog "Delete this message?" that quotes the message, says who loses it, and says "This cannot be undone.". **Cancel** has the focus first and the arrow keys move between **Cancel** and **Delete message**. Afterward the row reads "This message was deleted by <You or the name> at <time>." and has no text.
  - **Keyboard from the box.** Up in an empty box goes to your latest message; Up and Down then move between your own messages; E edits, Delete or Backspace deletes, Enter, the ContextMenu key or Shift+F10 open the menu, and Escape goes back one step. A message that cannot be changed ignores E and Delete and says why, and so does Delete on a pinned message.
  - **Locked.** A message is locked once it has been sent to an agent: in a channel, a mention of an agent that is waiting, working or done; in a Direct Message, a state of queued, handed or delivered, or approved by its owner. A message that is held (the channel is paused), waits for another person's approval, was not delivered, declined or dropped, or names no agent can still be changed; a mention of a person never locks. An edit may not add or remove an `@` and sends nothing again. A change shows at once in every console that has the thread open, including the earlier pages it holds ([7.6](../07-server/07-06-sse-stream.md)).
- **Pins** (#1036, `mockup/podium-align-chat.html`, [DECISIONS 91](../../decisions/91-chat-pins-are-kept-from-retention-and-chat-search-is-a-second-in-process-index-searched-one-audience-at-a-time.md)). Anyone who reads a conversation as one of its people may pin a message in it: every signed-in person in General and a public channel, a current member in a group channel or a conversation of people, and the person in their own My group and Direct Messages. **Pin message** is in the message's menu (above); a pinned message has **Unpin message** in its place, on for the person who pinned it and for an Admin, and off for anyone else with "Only the person who pinned it, or an Admin, can unpin it." A deleted message cannot be pinned. A pin is one message, or a thread when the message is a root with replies (#1608): its menu then has **Pin message** and **Pin thread** (the same pin) and **Unpin thread** once pinned, and the strip and the Pinned tab say "Thread:" before its text and "N replies" after it, and open its thread when it is clicked. A reply cannot be pinned on its own.
  - **The marker and the count.** A pinned message carries a marker that names who pinned it, with the date in its tip, and the header has a tag "N pinned" (none when nothing is pinned).
  - **The strip.** At the top of the thread, under its banners, a strip shows the three newest pins, newest first: each the first line of its message (the whole text in its tip), its author, who pinned it and when, and **Unpin**. Its header says "Pinned N" and "Showing 3 of N" and has **Show all N**, which opens the right panel on the Pinned tab. A conversation with no pin has no strip.
  - **The Pinned tab.** Every pin of the conversation, newest pin first, in the same rows, paged by the server with the left rail's compact footer (`PageNav`, Back to the previous page and Next page as arrows) and **Rows per page** (25, 50 or 100; 50 until changed) on a row of its own. An empty list says "No pinned messages yet. Pin one from its menu." and has no footer, and a list that fits one page shows its count only. A pin whose message is gone says "This message is no longer here."
  - **What a pin keeps.** A pinned message cannot be deleted (above) and can be edited. Chat's retention skips it until it is unpinned, and then counts from the message's own date, so it may go at the next sweep; **Remove all messages** leaves the pinned messages. Deleting a conversation, a channel or a Direct Message removes its pins with it ([7.2](../07-server/07-02-database.md#chat-pins-1036)).
  - **Live.** A pin or an unpin by anyone shows on every console that has the conversation open, from the content-free `chat` signal, with no refresh ([7.6](../07-server/07-06-sse-stream.md)). A refused pin or unpin shows the server's words above the messages.
  - **Who is told.** A pin removed in General, a public channel, a group channel or a conversation of people is told to everyone else who reads it, as an Info notice in the lower-right corner ("Sam Reyes unpinned a message in the channel ops."); the person who removed it gets none. A person who unpins their own pin in their My group or a Direct Message tells no one. When an Admin removes someone else's pin, wherever it is, that person gets a Warning that names the Admin ("Dana Whitlock (an Admin) removed your pin of a message in General."), the other readers get the Info notice with the Admin named, and the person is told in `podium-reporter` as well, a callout to the person that the model never gets ([7.7](../07-server/07-07-hardening.md#chat-1034)). One removal is one notice for each person. Each notice has **Acknowledge**, never holds the message's text, and is shown for 7 days.
  - **An Admin and a person's pin.** An Admin who is not one of a conversation's people (a person's My group or Direct Message read as them, a group channel under its warned read) sees and removes its pins only inside the Admin read that already tells its people, and never pins there. The admin secret neither pins nor unpins.
- **Search** (#1036, `mockup/podium-align-chat.html`, DECISIONS 91). A field at the top of the sidebar, above **Read as an Admin**: "Search all your chats". Enter shows the results in the thread's place (at 760 px and narrower, the thread's screen), with the focus on their heading. Before anything is asked the pane says what a search covers: General and the public channels; the group channels the person is in now (one they left, or an archived one, shows nothing); and their own Direct Messages and conversations, and their orchestrators' chats in My group. A search never returns what the person cannot read at that moment ([7.7](../07-server/07-07-hardening.md#chat-1034)).
  - **Words.** A message matches when it holds every word asked (the first 12 are used); a word of 3 characters or more also matches the longer words it begins. Case does not matter.
  - **Filters**, in one row under the header: **Conversation** ("Any you can read", a search box with suggestions; each one chosen is a chip, and several can be chosen), **Author** ("Anyone", a person or an agent, a search box with suggestions, chosen by id), **From** and **To** (dates, the To day included) and **Issue or milestone** ("1521 or v1.8", read from the message's text and from a channel post's own issue or milestone). Filters alone, with no words, are a search.
  - **Results.** Pinned results first under "Pinned", then "Other results", each newest first. A result names its conversation, with its icon and kind, the author, the day, "edited" when it was, and "Pinned" when it is; then the part of the text around the words, the words in bold; the issue and milestone chips it names; and **Open the conversation**, which opens its conversation at the newest messages and says when the message was written. The header says how many results there are and "Pinned first", with **Clear search**. Results are paged with the compact footer and **Rows per page** (25, 50 or 100; 50 until changed); the first 1,000 are paged, and the footer says to narrow the search to reach the rest. When one audience could not be searched, the pane says which conversations the results leave out. Nothing found: "No message matches “…” with these filters." and what was searched.
  - **Live and private.** The results are read again on the `chat` signal, so a pin, an edit or a delete shows without a refresh. The words go in the body of a `POST`, never in an address, a log or the browser's storage.
  - **An Admin reading as a person** searches their own conversations, never that person's, and the pane says so; opening a result returns the Admin to their own lists first. **The admin secret** cannot search Chat: the pane says "The admin secret cannot search Chat." and why, with no filters.
- **An Admin searches group channels they are not in** (#1036; #1490). A named Admin may choose, in the Conversation filter, a group channel they are not a member of: its suggestion and its chip say that searching it tells its members. Only the channels chosen are searched, never every group channel. The search first opens the warning of a group channel read in its search words ("Search <name> as an Admin?", what the members see, **Cancel** focused first and **Search and tell N members**, or **Search and tell the members** with no number when more than one channel is chosen, since one person may be in several); Cancel searches nothing, tells no one and says so. After it, a red banner over the results says "You are searching <names> as an Admin. You cannot send here.", that every member is told in the console and in the reporter while the Admin searches and that Podium logs the search and never the text, with **Stop**. The page keeps the read live every 15 seconds while the results are open; after Stop the members' notice clears in about 30 seconds, and a search whose read ran out says "Your search of … is not open any more." and asks again. Each member is told as for a read of the channel: the red notice that names the Admin, the record line, the lower-right notice and the `podium-reporter` callout. An archived channel is never offered or searched.
- **The box** (#1233). One box: the text on top, a tools row under it with an **@** button in a channel and a **/** button in a message to your own agent, and **Send** as the one primary button, an icon that stays muted until there is something to send. It starts at one line and grows to 180 px. Enter sends and Shift+Enter adds a line. A send that fails says so above the box and keeps the draft. In a channel typing `@` opens a list (a combobox) of what the
  address can mean, each with its avatar, role and state, narrowed as more is typed, with a line that says how many match; the arrow keys move, Enter or Tab picks and
  Escape closes. Every `@` that starts a word opens it again, narrowed by the text typed after that `@` alone, so one message can address as many
  people and agents as the writer picks (#1343). `@group` and `@everyone` are listed but cannot be picked while the Admin has them off. A box that cannot send
  is disabled and says why under it: Paused, Disconnected, "has ended and will not receive this", or a link that was removed. A sent
  message to an agent shows Waiting until the agent has taken it, and the page does not promise an immediate reply.
- **Threads** (#1608, `mockup/podium-align-chat.html` sections 2 and 4, D18 to D22, A9 to A14, Q10 to Q16). Every chat surface has them: General and the public channels, My group, a group channel, a conversation and a Direct Message to an agent. A thread is the replies to one message, the root, and has one level. **Open thread** is in the menu of every message of the main chat (first for someone else's, after **Edit message** for your own), by right-click, long press, Enter, the Menu key and Shift+F10; a deleted message has it only while replies stand under it, and a reply has none. A root with replies shows a button under its text, an icon, "N replies" and "Last reply <time>" (`.pn-rc`, named "Open thread, N replies"), which opens its thread. Replies are never in the main chat, and the count changes without a refresh, on the console's `chat` signal. The thread opens in the **Thread** tab of the right panel: the panel always has the tabs **Members**, **Pinned** and **Thread** (Pinned and Thread for an Admin reading a channel from outside), one Thread tab for every thread, with no count, no label of a thread and no X of its own; opening another thread shows it in the same tab. Before one is open the tab says how to open one. The view (`.pn-thr`) keeps the root on top (`.pn-root`) with "N replies" under it, and the replies oldest first in a focusable region named "Replies, oldest first" with its own scrollbar, opened at the newest reply. A thread of more than 50 replies says "Showing N of M" with **Earlier messages** at the top, which keeps the reader's place, with no pager; **Newest replies** (`.pn-jump`) floats over the bottom edge when the reader has scrolled up, as **Newest messages** does in the main chat. The message box, "Reply in thread" with "Replies stay in this thread. Enter sends.", stays at the bottom of the panel and posts with `threadOf`; you edit and delete your own reply with its menu. An Admin reading sends nothing, and an Admin's read of a thread of a group channel they are not in goes through the same warning, record and notice as the channel. A thread the viewer cannot read, or that is gone, says so in the tab. A search result that is a reply opens its root's thread. A Direct Message has the same panel: its **Members** tab lists its two parties. Agents cannot post into a thread; their answer is a message of the main chat.
- **Members and the right panel** (#1236; the panel and its tabs #1036, `mockup/podium-align-chat.html`). The header of *My group* and of a channel has an avatar stack (up to four avatars, then the count; one button, named "Members, 9.
  Show the list") that opens a panel on the right, closed when a conversation opens and not remembered. The panel has fixed tabs, **Members** (the default), **Pinned** (below) and **Thread** (#1608, below), and an X at its upper
  right; an Admin reading a channel from outside, who has no member list, has Pinned and Thread only. The tab row shows a left and a right arrow only when its tabs do not fit. Between the thread and the panel is a divider with a
  visible grip (`ResizeHandle`, the panel `chat`): it is dragged, or moved with Left and Right (Shift for 48 px), and a double-click or Home resets it. The panel is 260 to 700 px wide, 300 by default,
  the width is kept in the browser, and the thread keeps at least 420 px beside Chat's list. The Members tab has a search ("Find a member"), the filters
  All, Waiting N and Running N, People then Agents with counts (an agent's state is a shape and a word; a person has none, because the page has no presence
  for them), and a footer "Showing N of M" with "Show N more". Escape or the close button closes the panel (an Escape the @ list or the divider used is theirs) and the focus returns to what opened it; at 760 px and narrower it
  is a sheet over the thread, the whole width, with no divider. It is built from what the page already has: in My group, the person (the one an Admin reads as) and their orchestrators with
  the subagents and forks the console knows; in a channel, the people and agents the overview lists, which is not everyone who can read it, and the panel
  says so. There is no route that lists a large channel. A Direct Message has two parties, named by avatars before its title; it has the avatar stack and the same panel, whose Members tab lists the two.
- **Menus.** Right-click and the **...** button open the same menu, which opens on arrow keys, closes on Escape and offers
  only what the viewer may do.
  - A Direct Message: **Pause link** or **Resume link**, **Remove link…** (a confirmation that names what goes) and **Delete
    conversation…** (a confirmation; it removes the messages and leaves the list, and is separate from Remove link, which takes
    the rights away and keeps the conversation until it expires or is deleted). On a conversation with another person's agent
    a menu item that is not the viewer's to use is disabled and a note says why ("Paused by Ed. Only Ed can resume it").
  - A channel, the stop button for a runaway session: **Pause** (hold messages, keep access), **Disconnect** (take the agents'
    access away) and **Remove all messages…** (its confirmation says that pinned messages stay until they are unpinned, and they do, #1036). In *My group* the person and an Admin can do all three (an Admin's pause is the Admin's to lift). In *General* any person can pause or
    disconnect their own agents, and only an Admin can **Pause General for everyone** or remove its messages. A public channel's menu is General's, with **Edit description…**
    (its opener or an Admin) and **Remove channel…** (an Admin only, in a confirmation that names the channel, says its messages are removed for everyone and cannot be recovered, and says the opener is told an Admin removed it; the choices are **Keep it** and **Remove channel**).
    An Admin's pause for everyone, remove all, description edit and channel removal are told to the people they affect, in the console and in their reporters ([7.7](../07-server/07-07-hardening.md#chat-1034)).
  - An agent, in People and agents or in the members panel: **Open orchestration page**, which opens that orchestrator on
    the fleet console (`#/?open=<id>`), and **Message** where it applies.
  - A menu that only has something to say is a note (a popover with no choices).
- **An Admin reading, and the person told** (#1034, [7.7](../07-server/07-07-hardening.md#chat-1034)). An Admin sees **Read as an Admin** at the top of
  the sidebar: a picker, "Read a person's conversations", of everyone else who uses Chat. An Admin with no person of their own who has chosen no one and picked no row has no thread open: the area says "Choose General or a channel to read it." and where to choose a person (#1238). Choosing a person shows that person's My group and
  Direct Messages, read only: the Admin's message box is off, with "An Admin cannot send here" in it, the reason and a **Stop reading** button under it, the sidebar has no unread counts and no People and agents, and a banner on the thread says
  "Reading <person>'s conversation as an Admin. You cannot send here." and that the person is told while the Admin reads and a line stays afterward.
  In a Direct Message the Admin's menu is Pause link and Resume link, and nothing else. For the people in the thread, while an Admin reads: a
  red banner above the messages names every Admin reading (one, two, or the first two and a count) and says the notice clears about 30 seconds
  after the last stops, with a tip, **Who is reading**, that lists each Admin with the time they started; a red **Admin reading** tag on the
  row and the header; and a line among the messages (kept at least until the person has seen it) ("Root (an Admin) read this conversation on Nov 6 at 14:20.") that is not a message,
  so it has nothing to select and no delivery line. An Admin's read of one held message from Admin > Reporters shows on its Direct Message the same way, in its
  own words (see My reporters page, #1389). An Admin's pause shows a red **Paused by an Admin** tag and a banner that says only an Admin can
  resume it; the owner's Resume link is disabled with that reason. An Admin's pause, resume, disconnect, reconnect and remove all leave a line too ("paused this link",
  "resumed this link", "removed messages", which is true of a removal before pins and of one that kept the pinned messages). The open thread of an Admin pings every 15 seconds so the notice stays up. Each is a status with an
  icon and words, never color alone. When the conversation an Admin read has since been deleted, the person's list shows the same quiet line at the top, newest
  first and at most 20 ("Root (an Admin) read your conversation with Tester on Nov 5 at 09:12. That conversation has since been deleted."; "removed messages in",
  "paused" or "resumed" when that is what the Admin did), with the names in `<bdi>`. The server sends each once and marks it seen, so the page keeps what it was
  given while it stays open and a later load does not show it again.
- **A Direct Message expires and leaves the list when every agent session in it has ended or disconnected from Podium** ([7.5](../07-server/07-05-lifecycle-timers.md)).
  It comes back with its history if the same peers return while it is kept (the longest resume window of its agents, or the grace period when none is known, [7.5](../07-server/07-05-lifecycle-timers.md)).
- **Narrow.** At 760 px and narrower the sidebar and the thread are two screens, with **Back to the list** on the thread.
- **Not signed in, or the admin secret.** General and the public channels are read and written by every signed-in person. The admin secret reads them and has
  no group, no Direct Messages and no counts of its own, and says so. An Admin reading a public channel sees no Admin-reading notice and the people in it are told nothing, because it is public.
- A failed action says so in place ("Could not pause General: … Nothing changed. Try again.") and changes nothing.
- The info row has an (i) button before its text, always (#1209; it was beside the page title, #1099). It opens **About Chat**: the page's description, then **Chat privacy and controls**, the rules in short form, in a modal under the (i) that closes with its X, Esc or a click on the dimmed area and gives focus back to the (i). The rules no longer sit under the thread (#1099).

**Not in this release.** Sending selected messages to an agent did not ship. An agent's `@` of another agent in a channel is stored as not delivered. Joining, leaving or muting a channel and reactions are not built. Search cannot yet move a conversation to the message it found: **Open the conversation** opens it at its newest messages.

## Traffic page (#347, `mockup/podium-traffic.html`)

**Replaced by Chat (1.6, #1034); its code is removed in 1.9.** The same conversations are Chat's Direct Messages, and `#/traffic` opens
Chat at once, so the console never rests on the page and its top bar has no Traffic link ([DEPRECATIONS](../../DEPRECATIONS.md)). The read
`GET /api/fleet/peers/traffic` keeps working until 1.9. The rest of this section describes the page as it was built, and as its code still draws it.

Built (#417). A console page, `#/traffic`, that was reached from **Traffic** in the top bar after History while the flag was
on (left off the bar on the Traffic page itself). It draws no rail, side panel or wall, so it offers no Wall mode button, and `[`, `]` and `w` do nothing there; `\`
still hides and shows the top bar.

- **Who is talking**: a map (inline SVG) of the orchestrators in the open read, grouped in a box per machine with its
  OS (from the owner's reporters when signed in, else from a live session on that machine, drawn or not; "System not
  reported" only when none says), the busiest machine first and then by name, so nothing moves as messages arrive. A
  node shows the app's status shape and its state as a word ("ended" once it is no longer live). A line joins two
  orchestrators that have messaged each other:
  - solid while active, dashed in the warning color while a message waits for approval, dotted and muted while
    paused; the label has the message count, and for waiting or paused also an icon and the word. A paused link where
    a message also waits for approval keeps the waiting line and icon, and its label reads "N messages, waiting,
    paused", its accessible name starts with the same words, then ", a message needs approval";
  - an active link where neither side can send (both `aToB` and `bToA` false, as after Remove link) keeps the solid
    line, and its label adds No access's struck circle and "no right to send"; the line's accessible name ends
    ", no right to send". The browser works this out from `aToB` and `bToA`; the server's `state` stays `active`;
  - an arrow at one end when only that way can send, and a thicker line for more messages, as a second signal;
  - each label sits at the first point along its curve that clears the other labels and the nodes and fits inside the
    map; when no point fits, the first clear one is slid back inside the map, so a label is never cut off at its edge;
  - a legend for the styles, which also names the owner's machines with messaging off.
- Each line is a link (focus, Enter). Selecting it opens the conversation beside the map (below it at 900 px and
  narrower):
  - the pair and their machines, its state (on a paused link where a message also waits for approval, both the
    waiting state and Paused; "No right to send" with No access's icon in place of Active when neither side can
    send; the same in the Table), **Pause link** or **Resume link**, and **Remove link…** (a
    confirmation that names the two machines and what goes; once removed, it says neither machine can send to the
    other, or for two orchestrators on one machine that they cannot message each other);
  - the round trips used against the limit, or on a one-way link which side cannot answer and that the right is
    given in My reporters;
  - the messages as an Activity feed (`.feed`), oldest first, each with sender, receiver, time and delivery state
    as an icon and words. The text is text nodes; the only element in it is `.rd`;
  - how many days a conversation is kept, from the read's `retainDays`.
  - Pause and Remove act on the two reporters, through the owner's routes, so they also pause or remove the other
    conversations between the same two machines.
- **Table** shows the same links as text (pair and machines, messages, last message, round trips, state) and is
  where a 640 px or narrower screen opens. **Show** picks Live sessions, Last 24 hours or Last 30 days. Both are
  radio groups that move with the arrow keys.
- Not signed in, or not the owner: the map and counts show, the page never asks for the text, and the conversation
  says only its owner and an Admin can read it. An Admin reads it, but only the owner pauses or removes it here; an
  Admin's one action on a link is Pause all links, in Admin > Reporters > the reporter. The Admin's remove route
  (`DELETE reporters/:key/peers/:other`, 7.1) has no button.
- Empty: "No orchestrator has messaged another yet", with a link to My reporters; Show stays. A failed Pause, Resume
  or Remove says so in place and the link is unchanged.
- Long names are cut with an ellipsis and keep their full text as a title.

## Effort meter

Wherever effort appears (cards, facts bar, agent tree, agent panel) it is five small bars with no text. One bar
is lit for `low` up to five for `max`, so the count carries the level and color is never the only signal.

- Lit bars are colored by level: low orange, medium green, high blue, xhigh purple, and max one rainbow color
  per bar.
- The level is the meter's tooltip and accessible name ("Effort: medium").
- When effort was not reported (`null`), the bars are dimmed and the tooltip says "Effort not reported".
- When effort is text that is not one of the five levels (a report v2 can send any, such as `minimal`), the meter is
  five hollow bars, outlined and unfilled, and the tooltip and accessible name say what was sent ("Effort: minimal")
  (#936, `mockup/podium-effort-other.html`). The count of lit bars carries a level, so none are lit.
- The effort column of the agent tree orders no effort first, then `low` to `max`, then any other text after `max`,
  ordered by that text; descending is the reverse.

## What a harness declares (#940)

A session's `capabilities` (7.4) decide which fields the console draws, one key at a time. A key that is `false` means the
harness cannot report that field: the field is absent, not zero. Today `context` and `effort` are the keys the console acts on:
`context: false` leaves out the Context cell on the card, and the orchestrator page says once that the
harness does not report context size; `effort: false` leaves out the card's effort meter. The agent tree and the orchestrator panel follow the
same two keys (#944): a field the harness does not report has no column in the tree, in its header, the orchestrator row or any agent row, and no row in
the panel, and nothing stands in its place. `true`, and a key the session did not declare,
draw the field unless the console's own table for that harness says it cannot report it (`frontend/src/fleet/harness.ts`), which is
the only thing a session with nothing declared (Claude Code, v1, stored before #940) is drawn from. No code names a harness
to decide this. The model chip reads `modelLabel` when there is one and the family name when there is not, with the model id as its
title, on the card, the rail, the orchestrator page, the agent tree's orchestrator row and the History row. An agent's chip does the same with the agent's own `modelLabel` (#945), on its tree row and in its panel.

## Orchestrator page (click a card or rail item; #165, `mockup/podium-orchestrator.html`)

The header, the facts and a status band are one bordered surface, in this order: the header, then (only when
the session has context blowouts and its Blowouts cell is open) the blowout detail, then the facts, then the
status band as the last row.

**Address**
- The open orchestrator is kept in the address as `#/?open=<id>`, the way History keeps its opened session, so a
  reload or a shared link opens the same page. The wall is `#/`. The selected agent is not in the address.
- Opening an orchestrator from the wall adds a browser history entry, so Back returns to the wall and Forward opens
  it again. Moving to another orchestrator (the rail, an activity event) replaces that entry, so Back still returns
  to the wall.
- "All orchestrators" and Fleet return to the wall's entry when the console added one, and otherwise replace the
  address with `#/`. Opening an orchestrator from the board, My reporters, Traffic or Chat goes to its address (`#/?open=<id>`).
- When the open session leaves the fleet, the address goes back to `#/` with the usual message. An address naming
  a session that is not in the fleet lands on the wall with "That session is not in the fleet. Sessions that ended are listed in History."

**Header block** (on the left)
- The name at 28 px beside the state shape, which is the status band's shape.
- The goal line: the plan title and current step.
  - With no step active, the first pending step is shown as the current one, marked "(inferred)".
  - "plan complete" when every step is done (#179).
- The working directory, then a `|` and the repository name when there is one. The `|` is decoration and is hidden from screen readers.
- The git line.

The session id is not in the header; it is a cell in the facts grid (#352).

**Charts** (on the right)
- Three charts: tokens per second, peak context (with a dashed 100% line, red blowout markers and a "N
  blowouts in 60s" caption), and subagents running. Each has a crosshair and a value readout on hover.
- The three charts are equal in height and fill the height of the header row (#197). Each chart's title and
  readout stay at the top, "60s ago" and "now" stay at the bottom, and the graph takes the space between,
  never shorter than 46 px and with no maximum. Gridlines, the 100% line, blowout markers and the crosshair
  scale with the graph.
- Off the chart, the readout of peak context and subagents running is the newest second.
- The tokens-per-second readout is the average of the newest 10 seconds (#191), because tokens reach the
  server in bursts and the newest second alone is usually 0. Its tooltip says "Average over the last 10
  seconds".

**Facts grid**

Twelve cells in fixed places, six to a row (two columns at 640 px and narrower, by the page's own width, so six
rows). Row one is Agents, Est. cost, Tokens, Running for, Agent time, Blowouts. Row two is Machine and System
(one cell), Reporter, Session, Resume, Fork and Recording (#352, `mockup/podium-fork.html`; #427, `mockup/podium-facts-system.html`; #353). A cell
never moves because another has nothing to say.

- **Agents**: running, done, and a red "N failed" button that opens the first failure. The orchestrator counts
  as an agent, running while the session runs, done once it is done, and neither while the session is stale.
- **Est. cost**: the session's ledger. It reads **Cost**, not Est. cost, when the harness reports the cost itself (`costSource` is `harness`), and its popup says so.
- **Harness** (#853): when the wall holds sessions of more than one harness, each card's model row and the orchestrator header carry a harness badge (a shape and the harness's name). With one harness on the wall there is no badge.
- **Tokens**.
- **Running for**: wall-clock time.
- **Agent time**: the orchestrator's time plus every agent's own. It can be longer than running for when
  agents run at once.
- **Machine** (#427, joined with System in one cell, #353) reads `machine.name | machine.os`, such as `Silverbolt | macOS 26.0`. The name is
  `machine.name` from the session's report, in the mono face. The system is `machine.os` as the reporter sent it, such as
  `Fedora Linux 44` or `macOS 15.4`, with the icon for its family and the wording My reporters and Admin > Reporters use
  (`systemKind`, `SystemTag`), so the three never disagree; it is cut with an ellipsis when it is long. The popup reads "The machine
  this session runs on, and its system." and says which of the two is missing. A part the report did not send reads "Not reported" in the
  muted face, never blank or "undefined". A session that sent no machine (no `userName`, so a settings-hooks session or one in the
  Admin or Unassigned band) has the popup say Podium learns the machine only from a reporter that has a user name, and that installing
  podium-reporter and setting `userName` in its options fills it in. A machine with no system (a reporter older than the one that sends
  it, or a command that failed on the machine) has the popup say that updating podium-reporter fills it in. The cell is focusable, so
  the popup opens from the keyboard.
- **Reporter** (#124):
  - `reporterVersion` as given, such as `0.11.0`.
  - "Settings hooks" when it is null, with the hooks note as its tooltip.
  - When `compat` is `outdated` or `newer`, the card chip's wording without the leading "reporter", for
    example `0.3.0 · update`, in the warning color, with the same tooltip text as the note, taken from the
    same `versionNote` so the card and the bar never disagree.
- **Blowouts** (the last cell of row one since #427) is always present: "none" when clear, otherwise the count with a warning shape, amber at level 1
  and red at level 2. A button (`aria-expanded`, `aria-controls`) opens and closes the blowout detail (the
  sentence and each affected loop as a link), closed by default. A level 2 blowout also gives the whole
  surface the card's red top edge.
- **Session** (#322, #352) is the first eight characters of the session id in the mono face, with a copy icon.
  It is a button that copies the whole id and reads "Copied" with a check for 1.6 s, or "Copy failed" when the
  clipboard refuses, as the card's id does. Its accessible name is "Session" and the eight characters, then ", copy the full id" (the visible words first, WCAG 2.5.3, #636; the card's own control keeps "Copy session id" and the eight characters), and its tooltip is the whole id.
- **Resume** and **Fork** are quiet whole-cell controls with no button chrome. Each has its label (**Resume**,
  **Fork**) over "Command" and a copy icon, and behaves as Copy resume command and Copy fork command below.
  Their accessible names are "Copy resume command" and "Copy fork command".
  - The command comes from the session's harness (7.4). Claude Code has both. OpenCode has Resume only. A harness
    with no entry has neither. A cell whose command is `null` keeps its place and is not a button: its label over the
    words "Not available", with a title that says why ("OpenCode has no fork command Podium can give." or "Podium has no
    resume command for <harness>."), and no popup. A harness other than Claude Code gets the popup without the lines that
    are Claude Code's own (`--mcp-config` and the other flags it does not restore, permissions allowed for the session, and
    the transcript's 30 days).
  - Each has a popup that says what the command does, opened by hover and by keyboard focus, closed by Escape
    or when the pointer or focus leaves. It holds text only, and the cell points to it with
    `aria-describedby`. It opens above the cell, aligned to the cell's right edge, so it must not be clipped
    by the surface.
  - Machine and System have the same kind of popup, text only, opened by hover and keyboard focus and closed by
    Escape. In the two-column layout a popup in the left column opens to the right, so it stays on the page.
  - The Resume popup says it continues this same session in a new terminal with the whole conversation, that it
    should be run once the session has ended because resuming one that is still running in another terminal
    writes both into the same conversation, that it starts in the session's working directory and does not
    restore flags such as `--mcp-config`, and that Fork is the way to try something without changing this
    session.
  - The Fork popup says it starts a copy of the conversation in a new session, that this session is not
    changed, that permissions allowed for the session are not carried over, that it works in the same
    directory so file edits are real (start it in a worktree to keep them apart), that flags such as
    `--mcp-config`, `--settings`, `--plugin-dir` and `--add-dir` are not restored, and that it needs the
    session's transcript, which Claude Code keeps for 30 days by default.
  - Fork is offered for a live, waiting or ended session. Podium cannot tell whether the transcript still
    exists, so it does not offer a "transcript gone" state; the popup names the 30-day limit.
  - Fork is on History's opened session as on any ended session, as Resume is ([8.5](08-05-history.md)). There is no worktree variant: nothing in
    `claude --help` says `--worktree` combines with `--resume --fork-session`, so the popup advises it.
- The orchestrator's model, effort and context are not in the bar. Its row in the agent tree shows them (#109).

**The status band**
- It is the last row of the surface, full width, at least 58 px tall, with one bold line and an optional detail
  line. It replaces the status chip beside the name and the waiting, background-wait, heartbeat-lost, hooks
  and reporter-version callouts.
- It uses the card band's states, shapes, sentences and tints (`cardKind`):
  - running: "Running";
  - done: "Done";
  - waiting: the wait sentence, with the detail "Answer in its terminal." and what it waits on (only when the viewer cannot respond; with Respond on the band, the detail is what it waits on alone);
  - a background wait: its sentence, with the task description as the detail (tooltip: the full text);
  - heartbeat lost: "No heartbeat for 0:38. Goes away in 37s." with the detail "The session may have crashed
    or been closed without a clean exit." and a **Remove now** button laid over its right end as its own
    element (only for a viewer who can remove).
- Waiting and heartbeat lost get the heavier tint.
- **Delegating** (#98, #287) shows here and on the card, the rail item and the wall: "Delegating to N agents."
  with the blue ring shape, naming the agents. The card carries the sentence and lists the agents in its
  tooltip. The page adds them as the detail line. Failed agents do not change the band.

**Plan section and agent tree**

Two columns: the plan section and the agent tree.

*The plan section* is a tab list, **Plan** and **Files** (arrow keys, Home and End move between them; Plan is
selected first and the choice is not saved). While Files is selected the left column is 400 px wide instead of
300.

- **Folding (#604).** A button on the column's right edge ("Hide plan and files", `aria-expanded`) folds the whole
  column to a 28 px rail that holds the same button ("Show plan and files") and the name set sideways, and the agent
  tree takes the width. The rail is as tall as the open column was. The choice is one flag for every orchestrator's
  page, kept in `localStorage` under `podium.planFiles.collapsed`; it is open unless a stored `true` says
  otherwise. The panel stays mounted while folded, so the selected tab, its scroll and the plan's page are there
  when it opens again, and the Files widening is not applied while folded. Where the two columns stack, the same
  button hides the panel in the stack and the folded bar is 16 px high across the width. Nothing on the page links
  into the panel, so no link has to open it first.

- **Plan** is the checklist (active, blocked, pending, done, with owner label), under a progress bar that a
  hairline separates from the first step (#200).
  - **Order (#454).** In progress first, then blocked, then pending in plan order, then done in the order they
    finished, oldest first. A step that finishes moves to the end of the done steps; one the model reopens
    goes back among the open steps in plan order. Open work stays on the first page. Done steps whose finish
    the server never saw (a plan already part done when it first arrived) come first among the done, in plan
    order. The count, the bar, the inferred step and the Board keep plan order; only this list is reordered.
    The server numbers the finishes (`doneSeq` on each step of `session.plan`, never sent by a reporter, [7.4](../07-server/07-04-view-types.md)), so a reload keeps the order (#465). Two reports carry the same plan when
    their source and title are equal and every step id they share has the same text; the numbers carry over only between
    the same plan. A report with no plan in between does not break that: the server keeps the last plan until one returns.
    A different plan starts over, and one first seen already part done gets no numbers. A step
    that moves keeps its row and the viewer's page, and the list says once, politely, to assistive
    technology: "`<step>` finished and moved to the end of the list." (several at once: "N steps finished and
    moved to the end of the list."). Rows do not slide, so reduced motion needs no special case.
  - Each state has its own mark, so shape carries the state as well as color: a green circle with a check for
    done, a ring with a filled dot for in progress, a ring with a slash for blocked, an empty ring for not
    started.
  - With no step active the first pending step gets a dashed ring and the note "up next · inferred" (#179),
    display only, never sent to or from the reporter.
  - A plan of more than 10 steps shows 10 at a time with the same pager as Files under the list ("Showing
    1–10 of 23", the page buttons; none for 10 steps or fewer, #214). The count beside the tabs and the
    progress bar cover the whole plan, not the page. The panel opens on the page holding the current step, and
    a plan that changes keeps the page being viewed unless it no longer exists.
  - The plan panel does not say where the steps were read from.
- **Files**, from `session.files`, lists every file the session changed, committed or not.
  - Each row: the file name in bold over its folder, a letter for the status (A, M, D, R) with the word for
    screen readers, and the signed counts (`+12 −3`, the word `binary` for a binary file), with a five-block
    bar beside them (green for the share of added lines, red for the rest) that carries no numbers.
  - With the `file-diff` flag and the session's `fileDiff` option on, and the session's signed-in owner
    (#319, `mockup/podium-file-diff.html`), a row is a button named by the words on it with the action in front, "Open diff of", the file name, its status and its folder (#800). Enter, Space and a
    click open the shared `Modal` (#97): the title is the path, the sub line is the status letter and the
    counts. The modal is a wide variant (up to 1240 px). The diff is side by side: the old file on the left
    and the new one on the right, level line for line, with a filler beside a line that has no partner (an
    untracked file has an empty left, a deleted one an empty right). In a modal narrower than 720 px it is one
    column with both line numbers. It is text nodes in a monospace face, line breaks kept; removed and added
    lines carry a `−`/`+` gutter mark as well as color; hunk headers are set apart. Long lines wrap at the
    pane's edge by default (#623, `mockup/podium-file-diff-wrap.html`): a line continues under its own text, its
    number and mark appear once on its first visual line, and side by side each pair of lines sits on one grid
    row, so the old and new halves stay level (the panes stay two elements in the same order, so keyboard and
    screen reader order do not change). A **Wrap lines** switch (the `.sw` on/off switch, with its On or Off
    word) at the lower right of the modal's bottom row turns wrapping off, and then long lines scroll inside the
    modal, each side on its own with the other following. The choice is kept in the browser
    (`podium.diffWrap`), and a failed read means wrapped. The switch shows only where a diff is drawn. The
    note below (the cut and the count of hidden values) sits between the pager and the switch. Each `[redacted]` in it
    is bold and in the critical color, and a footer counts them ("3 values hidden as possible secrets").
    It shows a loading state (the word "Loading" at 18px with three dots that fill in on the console's shared
    beat, all three still when the reader prefers reduced motion). The bottom row always starts at the left with the
    Files tab's pager (#630, `mockup/podium-file-diff-step.html`): "Showing file 3 of 12" and Back and Next
    buttons (`‹` and `›`) that step through every file in `session.files`, in the list's order and not only the
    page the first one came from, without closing the modal. Each button is named for the file it opens ("Next
    file: src/b.ts") and has that as its tooltip, and is disabled at the first and last file (no wrap). The
    modal's content changes in place: the title, counts and diff, the scroll back to the top, the Wrap lines
    choice kept, and focus on the button used (or on the other one when the used one has just been disabled).
    With the session's `fileDiffPreload` on (#631) the page loads every listed file's diff in the background when it opens
    (`DiffPreloader`: first-listed first, two at a time, the file being opened moved to the front with one more place, nothing
    while the tab is hidden, held in the page's memory only and dropped when the page, the session or the access goes), so a
    loaded file opens at once. A file whose status, counts, `from` or `rev` changed is loaded again and its old text stays
    until the new one swaps in; a failed one shows today's message and is asked for again when opened, not in the background.
    With it off, only the file in view is asked for, 120 ms after the last step so that holding a key down asks for the file it stops on and not each one it passes (the server holds four a session), and a reply for a file the person has left is dropped, so the last file's
    diff is never drawn under the next file's title; a 429 or 504 shows for the file in view and the buttons
    still step past it. The row shows in loading, failed and binary states too. Below 480 px the switch comes up
    beside the pager and the note takes a line of its own. Where the diff is
    drawn, it fills the modal; for `binary`, `withheld`, `too-large`, `unavailable`, a deleted, renamed or
    untracked file, and a cut diff ("Showing the first N lines of M") it shows a plain message. Close, Esc and the dimmed
    area return focus to the row.
  - Otherwise the row is not a button. With the `file-diff` flag off nothing changes, since a flag that is off
    hides its feature. With it on, a line under the list says why: "Sign in to open diffs." (signed out),
    "Only `<Owner>` can open diffs." (someone else's session, an Admin included), "This session has no owner, so no
    one can open its diffs.", or "Turn on the fileDiff option of podium-reporter on this machine to open diffs."
    A session that has ended shows no line.
  - A summary line above the list gives the file count and the totals (`6 files · +855 −145`).
  - The list shows 20 files a page, and the pager footer reads "Showing 1–20 of 47" with the page buttons
    (previous, numbered, next) once there is more than one page, and "20 per page" when there is not (#200).
  - A footer says when the reporter cut the list (`Listing the first 200 of 340 files.`) or when the starting
    commit is gone and the diff is against the upstream or the working tree only.
  - With no files the tab says `Files will appear here once a file has been updated.` When the reporter is
    older than 0.6.0 or the session is hook-only, a note under it says to update the mod.
  - The tab label carries the count (`Files 3`).

*The agent tree* has indented guides, the agent marker (#141), task, type, model chip, effort meter, context
bar (amber from 75%, red from 80%) with blowout badge and red stripes at 2+, tokens, cost, time, status chip,
and inline failure class.

- **The marker** at the start of a row is the same one the card's agent strip draws: a square in the agent's
  model color for a subagent, a circle for a fork, faded when done or aborted, outlined red when failed, dashed
  and unfilled when queued.
  - In the tree it has a 1.5 px border, the model color mixed toward the theme's ink so it follows light and
    dark (dashed in the model color when queued).
  - It is not a stroke icon, so it never reads as an empty box, and it is decorative: the status chip carries
    the state.
  - A square's color is the model, on the cards and the tree rows.
  - The Kind row of the agent panel keeps its own icons.
- **Sorting.** A column header sorts the tree: the children of each parent, and the top-level agents, are
  ordered by that column, and every child stays under its parent at every depth (#101). Clicking the same
  header again reverses it, and **Launch order** clears the sort.
- The full task and type are each row's tooltip.
- Selecting a row opens the agent panel. The selected row keeps a highlighted background and does not flash.

*The orchestrator's own row* is selectable too and opens an orchestrator panel: name, status, model, effort,
context with blowout badge, tokens, cost, time, git line, and from `session.loop` the steps, tools used and
skills loaded, laid out and worded as in the agent panel.

- The orchestrator's tool counts cover its own calls, not those of the agents it launched.
- When the reporter sent no `session.loop` (a mod older than 0.4.0), those rows are left out rather than shown
  empty, and one note under the facts says they need podium-reporter 0.4.0 or later, as the agent panel does
  for tool counts.
- A settings-hooks session has no mod, so it shows neither the rows nor the note.

## Agents that launch agents (#101, `mockup/podium-nested-agents.html`)

A subagent or a fork can launch its own agents ([5.3](../05-mod-api/05-03-events-the-reporter-hooks.md)), and every place that
lists or counts agents treats them like top-level ones.

- **Tree.** The agent tree nests each under its real parent at any depth. Each level past the second widens
  the Task column by one 16 px guide (a `--deep` custom property on the table), and the table scrolls sideways
  inside its own box, so a deep row keeps as much room for its task as a second-level one and no guide is
  dropped. The tree's caption says how many were launched by other agents ("6 launched, 4 by other agents").
- **Cost.** An agent's row is its own estimate. The facts bar and the card are the session's ledger, which
  includes every agent once at every depth. The orchestrator's row and panel are its own share, the ledger less
  each agent's estimate (never below zero), so the rows add up to the facts bar (#109). Each says so in its
  tooltip, and the Cost header's tooltip says both.
- **Tokens** add the same way ([5.6](../05-mod-api/05-06-what-the-engine-does-and-does-not-tell-you.md#tokens-as-shown-issue-96)).
- **Agent panel.** It has a **Launched by** row (the parent's task as a button that opens it, or "the
  orchestrator"). For an agent that launched any, it also has **With its agents**: its own estimated cost and
  Tokens figure plus those of every agent under it, each counted once (a parent cycle cannot loop), with the
  count of those agents and how many are not priced.
- **Counting.**
  - The card's agent strip is in tree order, and a nested agent's square names its parent in its tooltip.
  - The rail, the facts bar and the card count every agent once and the orchestrator as one more (#109). The
    wall's "agents running" tile counts agents only, since "orchestrators live" is beside it.
- **Activity.** A spawn row in the activity feed for a nested agent ends with "· launched by `<parent's task>`"
  and opens that agent.
- A plan step can be owned by a nested agent like any other.
- The Files tab lists the session's working-tree changes and names no agent, so changes made by nested agents
  are in it.
- A settings-hooks session has no parent ids ([5.3](../05-mod-api/05-03-events-the-reporter-hooks.md)): its agents are all at the
  top level and its note says so.

## Delegating (#98)

In the agent tree, the page header and band, the fleet card (and so the wall) and the rail item (#287), a row
whose own status is `running` and that has at least one running direct child reads **delegating** instead of
"running", in a blue ring-dot style that is not amber (amber and the word "waiting" mean the session is
waiting on the person).

- The orchestrator's children are the agents with no parent, or whose parent is not in the list. An agent's
  children are the agents whose `parentId` is its id.
- Hovering the chip lists the agents it is waiting on ("Waiting on 2 agents: A, B. Not waiting on you."), and
  the same text is its accessible name.
- It is derived in the browser from `agents[].status` and `parentId` only. It is not a session status. The
  card, the rail item and the page all take it from one function (`stateKind` over `waitingOnByRow`), so they
  cannot disagree.
- On the card the band reads "Delegating to N agents." in the blue style with the ring shape beside the name.
  On the rail item the dot is the blue ring and the screen-reader text is "delegating".
- A delegating session still counts as running in the status filter, the sort order and the KPI counts (live,
  running, waiting), because the server status is still `running`.
- When the session itself is waiting, stale or done its own status shows, and when its last running child
  finishes the card and the rail item go back to "Running".
- Podium cannot tell a foreground launch from a background one, so an agent launched in the background reads
  as delegating while it runs.
- The color is the `--deleg` and `--deleg-text` tokens, defined in every theme and mode and checked by
  `scripts/theme-contrast.ts`.

## Waiting on a background process (#119, `mockup/podium-background-wait.html`)

A session that ended its turn but has background work in flight (a shell, a monitor, a background agent or a
workflow) or a scheduled wake-up is not waiting on the person.

- Its card, rail item, orchestrator page's status band and activity row read "Waiting for 1 background shell
  to finish" (counts per kind when there are several; "Waiting for a scheduled wake-up at 14:30" for a
  wake-up; with both, "Waiting for 1 background shell to finish, and a scheduled wake-up at 14:30"), in the
  blue ring style of Delegating, not amber.
- It keeps its place in the Waiting filter, but is not counted in "waiting on you".
- The card carries only that short line, so a long task description cannot wrap it.
- The orchestrator page's band adds the task description after the line, as its detail row, cut at a
  character limit and ended with " ..." (a space, then three dots). The tooltip lists each task.
- The ring dot pulses like the running dot, on the same shared beat.
- In the activity feed the newest such row is tinted and outlined in blue with a kind pill, as a waiting row is
  in amber.
- A shell's command is shortened and redacted, and never sent whole.
- When the work ends the wording goes back to normal at once. "Waiting for your input" and approval waits are
  unchanged.

**An agent or fork that waits** (#1267, `mockup/podium-align-orchestrator.html` sections 5 to 10). One whose turn has ended while a shell or monitor of its
own still runs is not done. It is a look on a `running` agent, not a new status:

- Its agent tree row reads the short form, "waiting on shell" ("waiting on monitor", "waiting on 2 tasks"), with the orchestrator's pulsing blue ring, the
  sentence and each task in the tooltip. Its square stays the solid running square. A parent above it still reads delegating, and so does a waiting agent with a
  running child of its own.
- Its side panel shows that status chip only, with no band.
- Its square on the card says "waiting on shell" on hover; the card's and the rail's counts, the facts bar, the KPIs, the wall's status filter, sort by
  status and the running time all treat it as running. It is never "waiting on you".
- The activity feed has a row for the wait that names the agent at its end and says "Open agent", tinted blue while that agent waits, and plain and in the past
  tense once it does not.
- In Chat's Members list it reads "Idle" with the idle-on-background mark, and the Running filter still lists it.
- The Background tab says who started a shell without "which has finished" while the agent waits.

## Right panel

**Activity list**
- Newest first, **12 rows**, "Show 12 more" and "Show fewer", count text "Showing N of M", footnote "Only
  the latest 150 events are kept in memory."
- Each row is a button that selects the session and agent it is about, scrolls the agent row into view and
  flashes the whole row once (the only place a row flashes).
- Failure rows say "Show root cause", blowout rows "Show context history".
- Rows of sessions that have left the live set are greyed, say "Session ended" and do nothing.
- Filtered to the selected orchestrator when one is selected.

**Agent detail**
- Status.
- **Failure box**: class, failing call, output tail, evidence list, explanation if present, what happened next.
- **Blowout box**: timeline of each overflow with time and token counts, explanation.
- Kind, type, model and effort (marked "inherited" for a fork), context, tokens, cost, time, steps.
- **Tools used** as chips (below), skills as chips.
- A **Report** group, an **Activity** section (below).
- Child agents as buttons ("Launched by this agent"), and a back button.
- A **Launched by** row and, for an agent that launched any, a **With its agents** row (see "Agents that
  launch agents" above).

**Report group**

Two buttons, **Task prompt** and **Final answer**, each with the length of the text (`1,842 chars`).

- A button is enabled only when there is text for it.
- Without the full text it falls back to the 400-character excerpt and says `excerpt only`.
- With neither it is dimmed, dashed and inert and says `not reported`, and for the answer of an agent that is
  still running `not finished`. It turns on when the answer arrives, without a reload.
- A click opens a centered modal (`role="dialog"`, `aria-modal`, labeled by its title) with the text rendered
  as markdown, the rest of the page blurred behind it.
  - Markdown supports headings, lists with one level of nesting, tables (each row a card below 720 px), bold, italic,
    inline code, fenced code, block quotes and links; an image stays as its text, so nothing is fetched. A fence
    closes only on a fence at least as long as the one that opened it, and a link's address may hold one level
    of balanced parentheses.
  - The renderer builds elements only: raw HTML in the text shows as text, and a link opens in a new tab with
    `rel="noopener noreferrer"` and only for `http:`, `https:` and `mailto:`.
  - The modal closes with the X, Esc or a click on the dimmed area. Focus moves in, Tab stays inside, and focus
    returns to the button. While it is open the page behind gets no keys (Esc does not leave wall mode).
  - A **Copy** button copies the raw text.
  - When only the excerpt is shown a note says so: for a mod older than 0.10.0 it says to update, otherwise it
    names the `fullPrompts` option.
  - The full text is fetched when the modal opens. If that fails the modal shows the excerpt and says so.

**Activity section** (#118, `mockup/podium-agent-feed.html`)

It sits under the Report group of the agent panel, and under the git line of the orchestrator panel. It shows
the loop's recent tool calls and the text it writes ([6.4](../06-reporter-protocol/06-04-failure-and-excerpt-rules.md)).

- *The list.* Newest at the bottom, at most 20. Each row has its time since the loop started (`01:22`, the
  clock time as its tooltip), an icon for its kind (tool call, text, reasoning) with the kind as its accessible
  name, and the text. A tool call's name is in the delegating blue followed by its argument summary in mono.
  Text is in the secondary ink. Each `[redacted]` the mod put in is marked in red.
- *Following.* The list follows the newest entry. Scrolled up, it stops following and a **Jump to latest**
  pill brings it back.
- *Header.* An **Expand** button (`aria-haspopup="dialog"`) and, while the loop runs, a **Refresh every**
  dropdown (5s, 10s, 20s, 30s, 60s; default 5s; remembered per browser in `localStorage` under
  `podium.activityEvery`, with try/catch).
- *Fetching.* The panel fetches `GET /api/fleet/sessions/:id/agents/:agentId/activity`
  ([7.1](../07-server/07-01-endpoints.md)) at once and then on that interval, only while the panel or its modal is open and the
  tab is visible. Each fetch renews the server's lease. The route needs a sign-in as the session's owner or an Admin (#1082): on a 401 or 403 the panel shows, in place of the entries, that the live activity is open to the owner and the Admin (and to sign in on a 401), says "Not shown" in the footer and asks again at the next poll. An Admin whose fetch succeeds for another person's loop pings `POST /respond/sessions/:id/admin-reads/live/reading` every 15 seconds so the owner's notice lasts. The Report buttons' full text is the same: a 401 or 403 keeps the 400-character excerpt and says who can open the rest.
- *Starting empty.* A viewer sees only what arrived after their first fetch, so it starts with "Watching from
  now. Earlier activity is not kept, and nothing is kept after you close this."
- *Footer.* One row that keeps its height whatever the text says (each text on one line; the count is cut with
  an ellipsis and carries its full text as a tooltip; the time reads "Updated Ns ago" from the first second,
  never "just now"): "Last N of M since you started watching" (or "Nothing yet") and "Updated Ns ago". Then
  the line "Kept only while someone is watching. Closing this clears it. Recognized secrets are removed before
  anything is shown or kept."
- *Finished.* A finished agent (or an ended session) is fetched a few more times for its last entries (and for as long as its own Background list holds a running item, #1242), offers no
  dropdown while nothing is being fetched, and says "Agent finished, no more updates" (for the orchestrator's main loop, "Session ended, no more updates").
- *Stored history (#432).* When the Admin keeps the Activity history and a reply carries `history`, the window
  changes as follows. Under the default policy none of it applies and the window is as described above.
  - A viewer who may read it (`canRead`) gets the newest stored page from
    `GET /api/fleet/respond/sessions/:id/activity-history` ([7.1](../07-server/07-01-endpoints.md)), and the live entries after it
    without repeating one the page already holds. The 20-entry cap no longer applies. An ended loop still loads
    its stored page.
  - Under the list, while older entries are stored, a row says "Showing the newest N" with a **Show older**
    button (a small button; the row is as tall as the button). Older entries are prepended without moving what
    the viewer was reading.
  - The footer count reads "412 stored entries since 2026-10-12" (one entry: "1 stored entry"), and the time
    reads as above. The line under it says how long entries stay and who can read them: "Kept until 2026-11-11,
    then purged." (when the policy is a period), "Kept until the session ends, then removed." or "Kept until the
    session is removed from Podium.", each followed by "Only the owner and the Admin can open it.
    Recognized secrets are removed before anything is shown or kept." The modal shows the same line.
  - A viewer who may not read it sees no entries. The list says "History is kept for this session. Only Ed and
    the Admin can open it." (or, when not signed in, "Sign in as Ed or an Admin to open it."; for a session owned
    by `Admin`, "Only an Admin can open it." and "Sign in as an Admin to open it."; on the History page, which does
    not know whether the viewer is signed in, the plain line is followed by "Sign in if that is you."), the count says
    "Nothing to show", and the line under says stored activity can hold anything an agent read or ran, so it is
    not shown to other viewers. A refusal from the history route (401 or 403) shows the same.
  - A failure to load stored history does not stop the live entries; the next fetch asks again.
- *Expand* opens the same feed, larger, in the console's modal, with the same blur, Esc, X, click-outside,
  focus trap and focus return as the Report modal (one shared `Modal` component), and the dropdown in its
  header. It shares the panel's fetching.
- *Option off.* When the option is off (`activityFeed: false`), a dashed note says "Recent tool calls and text
  appear here while the agent works." and names the `activityFeed` option (Send an agent's recent activity)
  and the 300-character cut. Nothing is fetched. For a mod older than 0.13.0 the note says to update instead.
- *Admin flag off.* When the Admin has turned the feed off (the `activity-feed` flag, *Feature flags* above),
  the section shows a dashed note instead, "The activity feed is turned off by the Admin." with "Someone with
  Admin access can turn it back on in Admin > Settings > Feature flags. Nothing is fetched or kept while it is
  off.", and no list, no Refresh every dropdown and no Expand button. An open modal shows the same note.
  - This note takes the place of the reporter-option and update notes when both apply.
  - The panel learns it from `StateBody.features` and from the route's `enabled: false`. While the panel is
    open it keeps asking the route on its interval (no lease is taken while the flag is off), so the feed
    starts again by itself, empty, when the flag is turned back on.
- *Output off (#431).* A Bash row's output block says in words why there is none: "Output is turned off by the Admin."
  (the `activity-output` flag, with "Someone with Admin access can turn it on in Admin > Settings > Feature
  flags."), or "Output is turned off for this machine." (naming the `activityOutput` option, "Send a Bash command's
  output"). An older reporter sends no `command`, so a cut row shows its 300 characters with the note "cut at 300
  characters; this reporter sends no more" and no chevron. The Expand and Respond modals and the replay follow the
  same words.
  - A call that finished before the panel was open has its command and no output, since output is captured only while
    a viewer has the panel open. The mod still reports that the call finished (`done`, `failed`, `exitCode`, #598), so
    the row shows its status mark on the line and beside Output, and the block says "Output was not collected." and
    "Output is only collected while this panel is open." The Admin's flag and the machine's option, when off, are said
    in place of that, and the status mark still shows. A stored-history row says "Output is not kept in history." and
    "Only the command is stored. Output is shown while someone is watching the session and is gone after."
  - A call with no `done` is told by its loop. The newest entry of the feed, a Bash call with no `done` and no output,
    while the loop is working, says "Running." and "The output appears here when the command finishes.", and its line
    says "running". Any other call with no `done` (an older call, one a later entry follows, or any call of a loop
    that has ended) says "Output was not collected." with no status mark. An older reporter sends no `done` without
    output, so its rows read this way, apart from the newest one while the loop works.
  - A failed call with no exit code shows a cross and the one word "Failed"; with a code, "Exit N, failed". A call that
    succeeded shows a bare check with "Succeeded, exit 0" for a screen reader.
- *Memory tab (#1428, SPEC 13.8, `mockup/podium-memory-notices.html`).* With the brain on, the Respond window's tab list gains a third tab, **Memory**, and the arrow keys move among all three and wrap. It is not in an agent's Activity window. It lists the session owner's stored memory searches; anyone else is told only the owner can read it and nothing is requested.
- *Output and Background tabs (#897, `mockup/podium-background-items.html`).* In the Activity modal (the Expand window and the Respond window) the feed is the **Output** tab and a second tab, **Background**, lists the shells and monitors a loop started and those the agents under it started (#1242). The two are a tab list (`role="tablist"`, aria-label "Activity"): Left and Right move between them and focus follows. **Background** carries a count of its items while there are some, and no count when the reporter does not send background items (`backgroundOutput` is `null`).
  - *The list.* The feed's own rows, oldest first, newest last, following the newest and offering **Jump to latest** when scrolled up. A row has its start time (a tooltip says "Started" with the clock time, or "First seen" when the harness reports no start time), a shape, a word and a color for its state (Running, "Finished, exit 0", "Failed, exit N", or "Ended without an exit code", which is never called killed), the name **Shell** or **Monitor**, the command (secrets marked as in the feed), how long it has run (`m:ss`, `h:mm:ss` from an hour) and, while it runs, "last output N s ago".
  - *Scope and owner (#1242).* The orchestrator's tab lists its own items and those of every subagent and fork under it, nested ones included, and never another orchestrator's. A subagent's or fork's tab lists its own and its own children's, never its parent's or a sibling's. An item another agent started has a line under its state, "Started by *name*" (the agent's task description, as the console names it elsewhere), with ", which has finished" when that agent is done while its shell still runs; an item the loop started itself has none. A finished agent's tab keeps asking for updates while its own list holds a running item, and for a few more answers after the agent finishes (the reporter sends the items with its next report after the lease starts); it stops when nothing runs.
  - *Quiet.* A running item that has printed nothing for 5 minutes or more (the quiet mark needs a time of last output; a reporter that cannot read the file sends none) shows "Quiet for N min", the sign of a shell that is stuck.
  - *An open row* shows the whole **Command** with **Copy command**, and the **Output** with **Copy output** and the exit mark, and a **Collapse** button. When the output is missing it says why in words: "Output is off." with the Admin's `background-output` flag in Admin > Settings, or with the reporter's `backgroundOutput` option (Send a background shell's command and output) and how to turn it on for the harness, or "Output was not collected." when the option is on but the file could not be read; a finished item with nothing says "The command printed nothing.", a running one "Nothing printed yet.". A command is sent with its output, under the same switches, so without them the row shows only the first word and says "Only the first word is shown."
  - *Empty and off.* "No background shells or monitors" when there are none; "This reporter does not send background items." for a reporter older than 1.7.0, with how to update; the same dashed note as the Output tab when the Admin has turned the feed off or the route refused. On OpenCode the tab says it has no monitors.
  - *Footer.* "Showing the newest N of N" and the update time, "Kept only while someone is watching. Closing this clears it. Secrets are removed before they leave the session." and "Only the running items and the 20 latest finished ones are kept. Quiet means no output for 5 minutes."
  - A command and its output are the person's own content: they come only through the activity route, so an Admin's read of them is recorded and told to the person like any other Admin read of Activity (below).
- *An Admin's read is told to the owner (#1073, #1074, `mockup/podium-admin-read-notices.html`; PROJECT.md, "An Admin never reads in silence").* The owner of a session sees, on the orchestrator page under the status band and above the ask in the Respond window, one `SessionReadNotes` block for each kind of read (`ask`, `activity`, `text`, `live`). While an Admin reads, a red notice with an eye icon and no close button (`role="status"`) says who and what ("Root is reading your waiting plan, question or tool request.", "... paging through the stored Activity of `<session>`.", "... reading the whole prompt and answer of an agent in `<session>`.", "... watching the live activity of an agent in `<session>`."; two Admins are named, more are counted), followed by "Only you and Admins can open it. The notice clears about 30 seconds after" the reading stops. Each finished read leaves a quiet line ("`<Admin>` read the stored Activity of `<session>` on `<time>`."), newest first, at most three, each with an X that hides it in that browser only; the record and the Admin log stay. A person who is not the session's owner, an Admin included, sees none of these, and cannot dismiss another person's. The notes hold words and never any text of the session. The reporter's one-line callout is in 5.4 and 7.1.
- A settings-hooks session has no mod and shows no Activity section.

**Tools used**
- One chip per tool with its call count, most used first and ties by name, in the Skills chip style, under the
  label "Tools used (N calls)".
- The five most used show. With more, a "Show all N" button (`aria-expanded`) shows every tool and then reads
  "Show fewer".
- A green dot on a chip marks the tool used last (with a visually hidden "last used"). When that tool is not
  among the five shown, a line "Last used: name" says so.
- An agent with no calls shows "None seen".
- When the reporter sent no `toolCounts` (older than 0.2.0), the panel shows the "Last tool  name (N calls)"
  line instead and no chips.
- When that reporter is a mod below 0.2.0 (not a settings-hooks session, which has no mod to update), one note
  under the line says tool counts need podium-reporter 0.2.0 or later, gives the version the session reports
  and the update command, and points at `/reload-plugins`.

## Data flow

`useFleet` loads `/api/fleet/state`, opens the SSE stream, applies `session`/`activity`/`removed`/`wall`/`tick`
with a pure reducer, and on reconnect refetches state. Elapsed times tick locally every second from `startedAt`
so numbers move between server messages. Memory: keep at most 150 events; keep `series` as sent. A tab has one
stream, held above the page switch (`Console.tsx`) and read by every page, History and Admin included (#1547).

## Copy resume command and Copy fork command

Copy `resumeCommand` or `forkCommand` with `navigator.clipboard.writeText` inside the click handler and show
"Copied" with a check for 1.6 s. When the clipboard refuses, nothing changes and the cell stays as it was;
there is no fallback field (#352). Nothing is sent to the server, stored or logged. Podium never runs the
command: the person pastes it into a terminal.

<!-- nav:start -->
---

Up: [8. The UI](README.md) · Next: [8.2 Components](08-02-components.md)
<!-- nav:end -->
