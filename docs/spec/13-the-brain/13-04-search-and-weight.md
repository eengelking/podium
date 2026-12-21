---
title: "13.4 Search and weight"
description: "Reading in steps from summary to resources, a swappable in-process search index checked against Storage, and adjustable weights with their history."
group: "Reference"
section: "13.4"
order: 4
---

# 13.4 Search and weight

The reasoning is in [DECISIONS 81](../../decisions/81-memory-search-is-an-in-process-index-behind-an-interface-fed-from-storage-and-checked-against-it.md).

## 13.4 An agent reads in steps

A memory is read the way a skill is: a short summary first, and the rest only when the agent asks. The aim is that an agent's
context holds only what it needs, however many memories there are.

1. **Search** returns summaries only. Each result carries the `id`, `name`, `description` (the summary), `type`, `tags`,
   `project`, `kind`, `weight`, `state`, `checked_at`, what superseded it, and the names and one-line descriptions of its
   resources. It never carries a body or a resource's content.
2. **Open a memory** returns its body, the linked memories the reader may read, and the list of its resources, each with name, description and size. It does not return
   their content.
3. **Open a resource** returns one resource's content. An agent opens only the ones it needs, one at a time.

At any step the agent decides "this is it" or keeps looking. A rejection is a vote ([13.4 Weight](#134-weight)).

## 13.4 The index

Search is served by an **index** in the server process, behind an interface (`MemoryIndex`). The database stays the only
durable store. The index is derived data: it holds nothing the database does not, it is never saved anywhere else, and it
can be rebuilt at any time from `Storage`.

- **It lives outside the adapters,** in `server/src/brain/`. It imports no database driver and reads memories only through
  store methods in `types.ts`, so `neutral.test.ts` holds and one engine serves SQLite, PostgreSQL and MariaDB alike.
- **It is split into parts cut along the access rules,** so no ranking is computed from words the reader may not read: one part for
  each project's memories, one for each person's memories of each project, and one for each person's Global memories
  ([DECISIONS 81](../../decisions/81-memory-search-is-an-in-process-index-behind-an-interface-fed-from-storage-and-checked-against-it.md#checked-against-the-library-1387),
  which refines the split of DECISIONS 82). Indexed resource text is capped, and the server has a budget for the whole index.
  How the parts of a search merge into one total order was settled by #1387 and is under [A search](#134-a-search).
- **The search library is swappable, and the first one is MiniSearch.** Only the implementation of `MemoryIndex` that uses it may
  import it, and a test in the style of `storage/neutral.test.ts` fails a file that imports a search library from anywhere else.
  Chat's search (#1036) is the one other user: its index is behind its own interface, `ChatIndex`, and its one implementation, `chatIndex.ts`, is the only other file the test allows
  ([DECISIONS 91](../../decisions/91-chat-pins-are-kept-from-retention-and-chat-search-is-a-second-in-process-index-searched-one-audience-at-a-time.md)).
  The first implementation uses its exported `SearchableMap` to store words and find them by prefix, and does the ranking of
  [A search](#134-a-search) itself (#1387). One contract test, `server/src/brain/indexContract.ts`, runs over every
  implementation. Another may score differently, so the contract asserts behavior and not scores, each property with the fixture
  it holds on: what matches (prefixes, an empty query, required tags with no words); what is filtered; that of two memories of
  equal weight, one holding a word in `name` or `tags` ranks above one holding it only in `body` and resource content, also when
  the word is common in names and rare in bodies and the other repeats it; that many words beginning with a query word count as
  one; that in the same field an exact word ranks above a longer word it begins; that the same memory in two parts scores the
  same; that a memory the search may not return changes no score; which words of a long query are used; that of two identical
  memories the superseded one ranks lower; that weight moves a score only within its bounds; that removal removes; that the order
  is total; and that paging returns every result once on an unchanged index. Replacing the library means writing one
  implementation that passes that test.
- **What it holds** for each memory is its `name`, `description`, `tags`, `body`, and the names, descriptions and **content** of
  its resources for matching, and its `kind`, `owner`, `project`, `state`, `type`, `references`, `weight` and `weight_at` for
  filtering and ranking, and the `supersedes` edges. The weight is kept beside the words and not among them, so a use or a vote does
  not index the text again. A fact written only inside a resource is found, and the result still carries only the summary. A pending
  request is not indexed, and neither is a trashed memory or one hidden by flags: it leaves its part and returns when it is
  restored or cleared.
- **Every write that changes what is matched, filtered or ranked updates it,** in the request that wrote, after the transaction
  commits and before the reply: a new version, a state change (flag, hide, trash, restore, purge), a project change, a vote or a
  use, an edge, a half-life or cap change, and the deletion of a person or a project. So there is no drift by design and an agent
  that saves a memory finds it a second later.
- **An update re-reads the memory by id through `Storage`** and keeps the memory's change counter it applied, so two updates
  that finish out of order cannot leave the older one in place.
- **While it builds or rebuilds, it says so.** At start, and after any rebuild, a search answers `503 indexing` with
  `Retry-After`, the tool tells the agent to wait and try again, and the console shows a banner that the brain is being
  re-indexed. The build's time and size are measured at the limits of [13.9](13-09-storage-limits-and-retention.md).
- **A check is the safety net.** Every 10 minutes and after any error in an update, the index compares each memory's change
  counter, read from the store in batches, with the one it applied. A mismatch is a defect: it re-reads those memories, or
  rebuilds with the banner, and logs the counts, never a memory.
- **It relies on one server per database** (DECISIONS 53). Server and database are one `podiumctl` deployment. More than one
  server process on a database is not supported, and the troubleshooting guide says so.

## 13.4 A search

A search is the query's terms (at most 12, chosen as [The query words](#134-the-query-words) says), the reader, and optionally a type, a kind (`personal` or `project`), Global only (a personal memory with no project),
**required tags** and a **required reference** (read in the normal form of [13.2](13-02-the-memory.md), so `./a/b.ts`, `#12` and `12` find what was stored as `a/b.ts` and `12`). **A search takes no project.** An agent's search covers the project the session works in and the person's Global memories,
and nothing else ([13.3](13-03-who-can-read-and-write.md)). A memory is returned only if it carries every required tag, so a person or an agent can keep unrelated memories out. `podium_brain_tags`
lists the tags the reader can see (the same memories a search reads: the session's project, when its person is a member of it, never another project they belong to, and their Global memories), with counts, so an agent chooses real ones instead of guessing. The list and its counts come
from a store method under the access rules, never from the index. Tags are the only categories; `type` is the one fixed one.

1. **Match.** Text is normalized with Unicode NFKC, lowercased, and split into words on anything that is not a letter, a digit or
   a combining mark, which stay inside the word. Words are cut at 40 characters by code point. The first version is English only
   ([13.1](13-01-what-the-brain-is.md)). Each query term also matches stored terms it is a prefix of when it is at least 3
   characters long.
2. **Relevance.** BM25 over the fields, weighted so that `name` and `tags` count most, then `description` and resource names,
   then `body`, and resource content least. The starting weights are `name` 3, `tags` 3, `description` 2, resource names and
   descriptions 2, `body` 1 and resource content 0.5. The fields of one weight are counted together as one group. Resource content
   can be large, so the index's size is part of the measurement of [13.9](13-09-storage-limits-and-retention.md). The formula is
   under [The score](#134-the-score).
3. **Weight.** The relevance is multiplied by `1 + 0.5 * tanh(w / 10)`, where `w` is the memory's weight faded to the time of the
   query, so weight moves a result by at most half either way and never hides one.
4. **Superseded.** A memory with a `supersedes` edge from a memory the reader may read of the same kind and project ([13.2](13-02-the-memory.md)) has its score
   halved and is marked.
5. **Rejected in this session.** A memory the session rejected is left out of that session's later searches
   ([13.4 Weight](#134-weight)).
6. **Order.** Score, highest first, then most recently changed, then `id`, so the order is total.

**Several parts, one order.** A search reads whole parts and no others:

| The searcher | Parts read |
|---|---|
| A member of the session's project | The project's, their own of that project, their Global |
| Not a member, or no longer one | Their own of that project, their Global |
| A session with no project | Their Global |
| A person searching in the console ([13.8](13-08-the-console.md)) | Their own of every project, their Global, and the part of every project they are a member of |

The parts are scored against **shared statistics** and sorted once; scores computed in each part on its own are never compared.
Each part keeps the number of its memories and the total length of each field group, so the statistics of a search are sums of
those counters, with no memory walked to count them. A memory the searcher may not be shown is in no part that is read, or has left
its part (trashed, hidden), so it is never counted. The searcher's own choices (type, kind, Global only, required tags and
reference) and the session's rejections are filters over readable memories: they change what is returned and no score.

## 13.4 The query words

A search uses at most 12 words of a query, or of a whole prompt in `memory` mode. Repeated words are dropped, and words that
match nothing in the parts read. **When 12 or fewer remain, all of them are used,** however common: a short search for a project's
own name returns the memories that hold it. Only when more remain are they chosen among:

1. Words that more than half of those memories hold are passed over, when other words remain.
2. Of the rest, the 12 held by the fewest memories are taken, and a tie goes to the earlier word.

So a long query whose words are all common still searches 12 of them. A memory holds a word here when it has that very word, or, for a word of 3 or more characters that
is only the beginning of the words the parts hold, one of the longest words it is a prefix of (the 64 of [Cost bounds](#134-cost-bounds)). A word that only some longer word holds is therefore not counted as the rarest: it is
counted by the memories its prefix matches. At most 256 distinct words of a longer query are weighed, the first ones, so a prompt of thousands of words costs a bounded amount (#1399).

## 13.4 The score

For one query word a memory scores `rarity × value`, and a query's score is the sum over its words. A repeated query word counts
once, and there is no further bonus for matching more of the words. The weights are **field weights, not fixed ratios**: how far a
name match stands above a body match depends on how often each field holds the word and on the fields' lengths.

- **Rarity** is one number for the query word, over all fields and every stored word it matches:
  `ln(1 + (N - d + 0.5) / (d + 0.5))`, where `N` is the number of memories counted and `d` how many of them hold a match.
- **Value** is the sum, over the field groups that hold the word, of `weight × (0.5 + n × 2.2 / (n + 1.2 × norm))`. `n` is how often
  the group holds the word, counted up to 127, and `norm` is `0.3 + 0.7 × length / average length`, in words. For `name` and
  `tags`, which are short and bounded, `norm` is 1. This is BM25+ with `k` 1.2, `b` 0.7 and 0.5 for one occurrence at least.
- **Only the best matching stored word counts.** The exact word counts in full and a longer word it begins counts 0.375 of that.
  A memory takes the highest of them, never their sum. A query word stands for itself and at most 64 longer words, those the most
  memories hold ([Cost bounds](#134-cost-bounds)).
- **A name match beats a body match of the same word.** A memory holding a query word in `name` or `tags` scores above one holding
  it only in `body` and resource content, whatever the lengths and counts, when its match is at least as exact. For a query of
  several words, it holds when the first memory has in `name` or `tags` every query word the second has. It holds because the
  least a name or tag match is worth, `3 × 1.5`, is more than body and resource content can reach, `(1 + 0.5) × 2.7`. A change to
  a weight or a constant keeps that true.
- **Not promised:** that a name holding only a longer word ranks above a body holding the word itself; that a name ranks above a
  `description` that repeats the word; and anything about the order after the weight factor and the superseded halving.

With no query words every memory has a relevance of 1. The reasons and the measurements are in
[DECISIONS 81](../../decisions/81-memory-search-is-an-in-process-index-behind-an-interface-fed-from-storage-and-checked-against-it.md#checked-against-the-library-1387).

## 13.4 Cost bounds

A search runs on the server's one thread, so what it can cost is bounded. These are requirements of the index (#1399). The numbers
are from #1387, on a laptop, with 25,000 memories unless it says otherwise
([DECISIONS 81](../../decisions/81-memory-search-is-an-in-process-index-behind-an-interface-fed-from-storage-and-checked-against-it.md#checked-against-the-library-1387)).

- **At most 64 longer words per query word,** besides the word itself, those the most memories hold. Where 12 three-letter
  beginnings each start thousands of words, a search of the 12 took 164 ms with the cap and 235 ms without on typical memories, and
  517 ms and 1.3 s on memories with every field at its limit. In generated text the cap lost no memory and no result of the first
  ten; real text may lose a memory that holds only a rare longer word.
- **At most 12 query words,** chosen as [The query words](#134-the-query-words) says.
- **The indexed text of one memory is capped,** within the server's budget for the whole index. Per memory the index took about
  11 kB for a typical one, 58 kB with every field at its limit and no resources, 280 kB with all resources at their limits, and
  770 kB for text in which no word comes twice. The cap is **20,000 characters** of a memory's body and resource content together (the body first, then the resources in order; what is past it is not found, and the name, description, tags and resource names and descriptions are always indexed), and the server's budget is **6,000,000 postings** (one for each word in each memory). A memory that would take the index past the budget is indexed by its short text only, and the count of such memories is logged and shown by the index's status. The measurement is in [13.9](13-09-storage-limits-and-retention.md#139-the-measured-size-of-the-index).
- **The build yields to the event loop,** so the server keeps answering and a search can be told `503`. Building 25,000 memories
  took 4 s for typical ones and 30 to 40 s with every field at its limit; the index of #1399 built 25,000 typical memories in 5 s, in steps of at most 25 ms that give the event loop back. A search while it builds is answered `503` with the code `indexing` and `Retry-After`.
- **The weight is outside the text index,** so a use or a vote does not index the text again.
- **The superseded halving comes from edges the index holds,** applied before the sort ([Candidates and pages](#134-candidates-and-pages)).

## 13.4 Candidates and pages

**The index never decides access.** It returns ranked candidate ids, narrowed by `kind`, `owner`, `project`, `state` and tags as a
first cut. Each candidate page is then **re-checked through `Storage`** with the real access rules of
[13.3](13-03-who-can-read-and-write.md), in one store call that returns only what the reader may read. A candidate the check refuses is dropped
and never returned, and more are fetched, up to three rounds. A refusal the first cut should have made is counted and logged. A
stale or wrong index can miss a memory but cannot show one the reader may not read.

A page is 10 memories by default and 50 at most, and the result says whether there is another page. The next page is asked
with a cursor that pins the query's time, so fading weights cannot skip or repeat a result between pages. Pinning the time is all
it does: a new version, an edit, a vote, a use, an edge or a state change between two pages can move scores, and a memory near the
boundary can then be seen twice or missed. The contract's paging property holds on an unchanged index. The server could instead
hold the first page's ranked ids for the session, which would make later pages exact; #1399 may weigh that, and nothing here
decides it.

**The superseded halving is applied before the sort,** from the edges the index holds, so it is part of the order and not something
done to a page after it is cut. Both ends of such an edge are in the same part, and an edge from a memory that is not in the index
does not count. The edges of the memories returned are checked through `Storage` too, and a hidden memory is filtered out; a
difference is a stale index, handled as above. A search result is never a use. Query text is never written to a server log; it is
stored for its person ([13.13](13-13-the-record.md)). The one other place it is kept is an Admin's search of a project's memories, which goes through this same
index: the Admin is shown only a memory whose name, description or tags hold a word of the query, and the words are kept for the project's maintainers and the Admin who searched
([13.3](13-03-who-can-read-and-write.md), [13.13](13-13-the-record.md)).

## 13.4 Weight

A memory's weight is what its **uses** add, up to a cap, plus what its **votes** add. Both start at 0 and fade with time.

| Event | Default amount | Counts when |
|---|---|---|
| A use | +1 | An agent opens the memory's body with `podium_brain_get`. A search result, a resource read and a person opening it in the console are not uses |
| An upvote | +3 | A person, or an agent for its person, votes up |
| "Not relevant", after opening it | -1 | Once for one person and one memory in one day, like a use |
| "Not relevant", from a search summary | 0 | It only leaves the memory out of that session |
| Wrong, outdated or unsafe | -4 | A person or an agent votes down with that reason. `unsafe` also flags the memory ([13.2](13-02-the-memory.md)) |
| Not relevant, as a vote | -1 | A person votes down with "Not relevant" in the console (#1675, DECISIONS 94): fine, but not useful here, so it counts for less. It is the Admin's "not relevant" amount, and it flags nothing. An agent's "not relevant" is the row above and never this vote |

**Uses alone add at most 10** (an Admin setting), and the use part is capped when it is written, so a much-used memory ranks higher and can still be voted down. Without the
cap, daily use would raise a memory so far that several "wrong" votes changed nothing. The owner, a maintainer or an Admin can also delete it.

**The amounts and the half-life are Admin settings** with these defaults, so they can be tuned without a code change. **A change
applies from then on.** Weights already stored are not re-scored.

**A history makes re-scoring possible later.** The server keeps every vote event (a random vote id, whether it was cast,
changed or withdrawn, the amount, the reason, the time) and a count per memory per day of uses and of "not relevant". The vote id
pairs a withdrawal with its vote and leads to no person. The history records no voter and no reader; the memory log ([13.13](13-13-the-record.md)) does. It lives as long as the
memory and is purged with it.

**A use counts once for one person and one memory in one day (UTC),** whatever the number of agents or sessions. **A vote is one
per person and memory:** an agent's vote is its person's vote, recorded with the agent that cast it, so fifty sessions cannot
vote fifty times.

**A rejection stays out of the session that made it,** whether it was made from the summary or after opening the memory, so the
same miss does not come back. An agent may reject from a summary without opening the memory, which is the point of a summary.

**Fading is lazy.** A memory keeps its use part, its vote part and `weight_at`. When an event happens, the store fades both
(`part * 0.5^((now - weight_at) / half-life)`), adds the amount to one of them and sets `weight_at = now`, in the same transaction
as the event. A read computes the faded weight, `min(use part, cap) + vote part`, and the search ranks by that value at the query's time, so nothing runs on a
timer and an untouched memory drifts to 0, ranked lower. Nothing is deleted for a low weight. The half-life is 90 days by default.
When the Admin changes it, one transaction fades every weight to that moment under the old half-life and keeps the new one from
then.

**A vote that is changed or withdrawn takes back what is left of it, not what it was.** Each vote keeps its time and amount. The
store removes the vote's faded remainder and adds the new amount, so voting, waiting and withdrawing cannot drive a memory down.

### Who may vote

- **An unsafe vote and its flag are one act** (#1675): withdrawing the vote, or changing it to another reason, withdraws the flag it made, and clearing that flag withdraws the vote ([13.3](13-03-who-can-read-and-write.md)). A flag made with words of its own stays.
- A voter votes only on a memory they may read. An agent votes up, or down as wrong, outdated or unsafe, only after it has opened
  the memory in the same session.
- A person's vote and an agent's vote carry the same amount, and each records which it was. This is revisited if it becomes a problem.
- A vote on a personal or Global memory is the owner's. Members vote on a project memory. A reason is visible to the owner, or
  to the maintainers of a project memory.

## 13.4 Keeping it true

- **A write reaches the index in the request that made it.** The store tells its listeners which memories a write changed (a new memory, a saved version, a move, a flag, a trash or restore, a purge for an exposed secret, a tombstone, an edge made or removed), after the write committed and before the reply, and the index reads each one again by id through `Storage`. A purge for an exposed secret therefore removes the memory from the index, from every part it was in, in the same request; nothing of it is left in a search result, the tags list or an index part.
- **Every page is re-checked through `Storage`.** A candidate page is checked with the access rules of [13.3](13-03-who-can-read-and-write.md) and what the reader may not read is left out, as if it did not exist; up to 3 pages are read to fill one. A refusal is counted and logged, never named.
- **A check every 10 minutes** compares each memory's change counter and each `supersedes` edge the index holds with the store, puts right a difference (a defect, logged with counts), and rebuilds when there are more than 500.
- **Query text is never logged,** and neither is a memory: only counts. The one exception is the words an Admin searched a project's memories for (13.3), which are the project's maintainers' and the searching Admin's to read.

## 13.4 What the server holds

`memories` holds the use part, the vote part and `weight_at`. A table of votes holds one current row per person and memory (the
person's id is not nullable, because a `NULL` in a unique key lets duplicates through on all three databases), the agent that
cast it, the amount, the reason and the time. A small table holds one row per person, memory, day and kind (use or "not
relevant"), swept after two days. The history holds vote events and daily counts with no person in them. A session's rejections live in memory with the session and are dropped when it ends.

## Related

- [13.9 Storage, limits and retention](13-09-storage-limits-and-retention.md)
- [13.11 Interfaces](13-11-interfaces.md)

<!-- nav:start -->
---

Previous: [13.3 Who can read and write](13-03-who-can-read-and-write.md) · Up: [13. The brain](README.md) · Next: [13.5 Sync with local memory files](13-05-sync-with-local-memory-files.md)
<!-- nav:end -->
