# Traps that cost rounds before

Read this before you draw the first frame.

## Class names and the app's own CSS

- `fleet.css` styles short class names globally (`.bar`, `.tools` and `.opt` all did). Prefix every class you add (`al-` for board parts), and search each new class against every stylesheet under `frontend/src/fleet/` (`fleet.css`, `chat.css`, `admin/admin.css`, `myMemories.css`, `offerPages.css` and any added later) before showing the page.
- Give small icon-only buttons `padding: 0` (`.podium button` has padding that squeezes an icon to nothing).
- Put popups inside the `.podium` wrapper. Anything outside it loses every `.podium .x` rule.
- When something looks wrong, read its computed style (`getComputedStyle`, bounding rectangles) before you tweak values.
- The app's Admin menu is a strip that scrolls sideways at 400 px. The template wraps it inside a frame, because on a board nothing scrolls. Other app parts that scroll inside themselves need the same treatment: lift the clipping, wrap or stack.

## Choices the maintainer has already made

Draw these first; do not offer them again as questions.

- Settings for one row go in a modal opened from a button on that row, with tabs, not repeated as page sections with a picker.
- A table cell stays one word. The rest goes in a popover with the standard dotted underline, with colored badges (shape, word, color) and a click through to the fix. Plain text lines in the popover were rejected.
- A picker that can reach hundreds (groups, people) is a search box with suggestions, as GitHub does, never a dropdown.
- Anything that can grow large in a cell (groups, machines, members) is one count button that opens a paged, searchable modal, with search-to-add where it applies (like tags in Jira). Chips listed inline were rejected. A row is one or two lines at most.
- Lists are paged, tables sort from their headers, and column widths never move when sorting. Sample data is long enough for the pager to show.
- A read notice uses the app's own component, not a new red box.
- A name is not cut while its column has room. A disabled button explains itself on hover, not with a line of text under it.

## Constraints that outrank a tidy picture

- **Live updates stay live.** Never draw a field that is on the live stream as fetch-on-open or refresh.
- **Everything the person must be told goes in the one lower-right notice** (`patterns.html`), never a new wall or board banner.
- **Sample data is bound to ids, not names.** A person or agent id binds data; a name binding is a security hole.
- **An Admin never reads in silence.** Any frame that shows an Admin reading a person's content shows the notice in the console and the one in `podium-reporter` (PROJECT.md, "Read This Too").
- **The message input is always at the bottom of its pane.** In any frame that draws a chat or a thread, the composer sits on the bottom edge of the pane, whatever the height of the frame or of the pane beside it, with the message list filling the space above it (the maintainer's rule, 2026-12-12). This places the composer the app shows; it adds none to a frame where the app has none (a pins, search or members panel alone). A composer floating under the last message, with empty space below it, is a drawing fault, in every state and at 400 px. A design that moves the composer is asked as a question on the board, never drawn as the default. Stretch the chat column to the frame's height with flex (no fixed `100vh`, no scrolling), and check every chat frame for this before you report.

## How to work

- Say how long a slow step will take before you run it (the screenshot run, a whole-suite check), and give a new time when it runs over.
- Questions on a board are a batch, by design. One question at a time is the rule in chat, but a board is how a set of decisions is asked and answered together, so do not split its questions into chat messages.
- Open every screenshot you saved before you say a visual fault did or did not happen. Saying "it looks right" about a picture you did not open is the usual way a defect ships.
- Look in the other worktrees before you say a mockup is missing. Uncommitted work sits there, and the inventory lists it.
