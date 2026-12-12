# Board format

What an alignment board is made of, and the text the maintainer pastes back. The template (`../assets/board-template.html`) implements all of it; this page is what to write into it.

## Status vocabulary

| Status | Glyph and word | Meaning |
|---|---|---|
| open | ○ Open | A question with no answer yet. |
| decided | ✓ Decided | The maintainer answered, or the spec already says so. Carries its source. |
| assumed | ≈ Assumed | A detail the author filled in. It stands unless the maintainer objects. |
| changed | Δ Changed this round | Moved since the last round. Say from what, by id. |
| prove | ▲ Prove first | Must be shown to work before it is built (a spike, a measurement). Say how. |
| gap | ◇ Gap left | Left open on purpose. Say why and who owns it. |

A flag (⚑) is the maintainer's, not the author's, and sits beside any status.

## Items

Every item has an id (D, A, C, P, G, Q followed by a number, never reused), a short title, one line of detail, a section, and a status. Ids are stable across rounds so the chat can say "Q7" and mean one thing. A question is an item with options.

## A good question

- One question per card, in a sentence the maintainer can answer without opening anything else.
- `why`: what it decides, and what breaks or changes if it goes the other way.
- Two to four options. Each has a label and a line saying what it means in practice, including its cost. No option exists only to make up the number.
- Exactly one `rec`, with `recWhy`. The recommendation is a position, not a hedge. If you have none, the question is not ready; find out more first.
- It sits in the section that draws what it asks about, next to that drawing, so the maintainer is looking at the thing when they answer.
- "Other, see note" is added automatically. Do not write it.

Open questions are a cost to the maintainer. Decide what the spec, the standards or an earlier answer already decide, and show it as Decided or Assumed instead of asking.

## Diagrams

Any change with logic needs one: a flow between people, agents, the server and the console; a state machine; a gate sequence; a data path. Label every edge with what travels. Mark the new parts `new` (dotted, hot color). Put the failure path in, and what the person is told. Caption it with the one thing to notice.

## The pasted text

Copy puts this on the clipboard, and Read shows the same text to edit first:

```
Board: mockup/podium-align-chat.html | 3 of 5 open questions answered | 2 flagged
ANSWERS
Q4 | Who sees the ended notice | Answer: Both people | recommended
Q5 | Where the End button sits | Answer: Other, see note | NOT the recommendation | Note: in the header menu instead
Q6 | Reopen window | UNANSWERED
FLAGS
s2 | End a chat, with a diagram | FLAG: the refused path should say who can reopen
D3 | Ended chats keep their messages | FLAG: (no text)
```

Apply it by id. An answered question becomes Decided with that answer. A flag is a change request on the section or item it names: make the change, or say why not. A `NOT the recommendation` answer is final; do not argue it, but do carry its consequences into the spec and the other questions.

## Rounds

When a board is extended, add a first section, "What changed in this round" (the template has none, because a first round has nothing to compare), listing the round's changes and mark moved items Changed. Do not delete earlier Decided items; they are the record of how the design was agreed. Keep the page public: no secret, address, home path or session link.
