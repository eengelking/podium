---
title: "81. Memory search is an in-process index behind an interface, fed from Storage and checked against it"
description: "The brain's search runs from an index in the server process, rebuilt from Storage and updated on every write, and every result is re-checked through Storage."
group: "Project internals"
number: 81
date: "2026-11-25"
status: "accepted"
order: 81
---

*Amended by 91: `server/src/brain/chatIndex.ts` is the second file allowed to import the search library.*

# 81. Memory search is an in-process index behind an interface, fed from Storage and checked against it

*Amended by [82](82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md) (#1426): the index is split into one part per project and one per person, and the size estimate below is to be measured with worst-case text.*

*Amended (#1387): of MiniSearch only its exported `SearchableMap` is used and the index does the ranking itself, the parts are cut along the access rules and merged by shared statistics, and the size under Cost is replaced by measurements. See [Checked against the library](#checked-against-the-library-1387) below. The text above that section is unchanged.*

*Builds on 79 and 48. Relies on 53 (one server per database). The rules are in SPEC 13.4.*

## Context

The brain has to find memories fast and answer the same on SQLite, PostgreSQL and MariaDB. Each database has its own full-text search
and ranks differently, so the contract could not hold them to one answer. The first draft used a table of terms in every adapter,
which gives the same answer but is the largest table in the database, writes about a thousand rows for a long memory inside the
one-at-a-time transaction gate, and ranks by counting matched words, so a memory stuffed with words wins. The maintainer asked for a search
that is the same on every database and fast, and was open to an index outside the database that is filled from it, such as a
small search server. An adversarial review compared three options.

## Decision

- **Search is served by an index inside the server process, behind an interface (`MemoryIndex`).** The database stays the only durable
  store. The index is built from `Storage` at start, is updated in the request that wrote (after the commit, before the reply), and is checked
  against the store every 10 minutes.
- **The index never decides access.** It returns ranked candidates narrowed by owner, project, scope and state, and each page is
  then re-checked through `Storage` with the real access rules. A stale or wrong index can miss a memory and cannot show one the
  reader may not read.
- **It lives outside the adapters, imports no driver and reads memories only through store methods,** so one engine serves every adapter and
  no adapter carries search SQL.
- **The index is relevance by BM25 over fields, multiplied by a bounded weight factor,** as SPEC 13.4 states.
- **The library is MiniSearch, and it is swappable.** Only its implementation of `MemoryIndex` imports it, a test fails any other import, and one contract test runs over every implementation and asserts behavior, not scores, because libraries score differently. This is the pattern the storage adapters use (48).
- **It is re-indexed on every add, change and delete, and says so while it builds,** so there is no drift by design. The periodic check is a safety net.
- **A separate search server and embeddings are later implementations of the same interface,** not part of the first version.

## Why

- Results are the same on every adapter by construction, because one engine ranks them. The contract needs one differential case, not search SQL in
  three adapters.
- A save followed by a search a second later finds the memory, which an index fed at intervals cannot promise, and a trashed or purged
  memory leaves the index at once.
- Private text stays in one place. A search server would hold a second copy of every private memory in its own files and on its own
  port, and every trash and purge would have to reach it, which is a new place for an operator to read content in silence.
- Nothing new has to be installed, run, published, tested in CI or kept up to date. A second service would add a process to
  `podiumctl`, to the e2e matrix and to the CI jobs that PROJECT.md lists for a new database.
- BM25's saturation and length normalization stop a memory from winning on stuffed words, which a count of matched terms does not.
- The server already runs one process per database (53), so an in-memory index is coherent.

## Alternatives

- **Other libraries.** Fuse.js matches strings fuzzily and does not rank by relevance. Lunr cannot update its index in place. Orama and FlexSearch are capable, and can replace MiniSearch behind the interface if it falls short.
- **A table of terms in every adapter.** Rejected: the largest table in the database, heavy writes behind the transaction gate, a
  weak prefix match, and ranking by a count that a stuffed memory wins.
- **Each database's own full-text search.** Rejected: three rankings, so one query returns three orders and the contract cannot
  hold them.
- **A separate search server (for example Manticore) fed at intervals.** Rejected for now: a second process and port to package and
  secure, a second copy of private text with purges that have to reach it, results that lag a save, and results that still have to be
  re-checked against the database. It can come back as another implementation of the interface if the in-process index stops scaling.
- **Search by meaning (embeddings) from the start.** Deferred: it needs a model or a service, and has no form shared by the three databases.

## Cost

- The index holds every searchable memory in the server's memory. At the limits that is tens to a few hundred megabytes and a start-up
  build of seconds, which the build measures and sets a budget for.
- The index can drift if a write path skips the update. One store method that reports the change and the periodic check are the guards, and
  they have to be kept.
- A search before the first build answers `503` with `Retry-After`.
- The index is valid only with one server per database. If that ever changes, it needs a shared form.
- There is no stemming and no search by meaning in the first version.

## Checked against the library (#1387)

Checked with **MiniSearch 7.2.0**, the current release on 2026-11-30, on Node 24. The proof scripts of #1387 were removed when `MemoryIndex` was built (#1399): `server/src/brain/indexContract.ts` asserts the
behavior below against the index, and `scripts/brain-index-measure.ts` measures it. The library is a dependency of the server.

**License, dependencies and size.** MIT. No runtime dependency. 827 kB installed, most of it source maps, types and sources. The
whole ES module is 78 kB (18 kB gzipped); `SearchableMap`, the part used, is 19 kB (5 kB gzipped), unminified.

### What is used

**Only `minisearch/SearchableMap`,** a documented export of the package: a radix tree that stores the words and finds them by
prefix. It was checked against a plain set, after deletions. Nothing undocumented is used, so no exact version pin is needed.
**The index does the ranking itself,** about 125 lines of code in the proof, with the formula of SPEC 13.4.

Each feature the spec needs is confirmed:

| Needed | In the MiniSearch class | In the ranking over `SearchableMap` |
|---|---|---|
| BM25 with weighted fields | BM25+ (`k` 1.2, `b` 0.7, `d` 0.5) with per-field boosts, rarity per field | BM25+ with the same constants, weighted field groups, one rarity for all fields |
| Prefix matching from 3 characters | Yes, with a rule counted in code points | Yes, from `SearchableMap.atPrefix` |
| Removing and replacing an entry | `remove` with the text exactly as indexed, then `add` | By id, with no text, then `add` |
| A custom tokenizer | Yes | Its own, with the rule of SPEC 13.4 |
| Required tags, an empty query, a total order | A filter, a wildcard query; sorts by score alone | A filter that changes no score; order by score, changed, `id` |

**The class's own ranking is not used,** for these reasons, each asserted by the check:

- It cannot score one index with the statistics of another, which two parts need.
- It counts rarity per field, so a word common in names and rare in bodies ranks a body match above a name match.
- It adds the score of every word a prefix reaches, so twelve of them stuffed in a body beat a name match.
- `remove` needs the indexed text unchanged, so the index would have to keep every text.
- After `discard` or `replace`, searches count the removed text until it is cleaned out, and a score can fall below zero.

Running the class's scoring over a view of the two parts, through members its types declare `protected`, gives the shared
statistics. It was rejected: those members are not documented, it fixes neither ranking fault, and it was the slowest measured.

### The ranking

The rules are in SPEC 13.4, "The score". What was chosen, and why:

- **Fields of one weight are one group,** so a word's four counts fit one small number per memory. A count stops at 127.
- **Each group saturates on its own and is then multiplied by its weight,** and the weights are field weights, not fixed ratios.
  Keeping BM25+'s 0.5 for one occurrence is what puts a name match above body and resource content together (4.5 against 4.05).
  Without it, they could reach 3.3 against the name's 3.
- **One rarity per query word,** over all fields and every stored word it matches. A word is then as rare in a name as in a body,
  and a rare longer word cannot count for more than the word asked for.
- **Only the best matching stored word counts,** the exact word in full and a longer one at 0.375, the library's prefix weight.
- **No length normalization for `name` and `tags`.** With it, a very long name could lose to a short body. Without it the name
  match wins whatever the lengths and counts, under the conditions in SPEC 13.4.
- **A query of up to 12 distinct words uses every one.** Common words are passed over only to choose 12 from more, as SPEC 13.4,
  "The query words", states. Dropping them from a short query would lose the memories of a project searched for by its own name.
- **No bonus for the number of query words matched,** which the library has (it multiplies the sum). The sum already rewards each
  word matched, BM25 has no such factor, and with it a memory named for one word fell below a body that mentions two.

### Parts and the merge rule

**This amends the split of DECISIONS 82.** One part per person would hold their memories of every project, and an agent may read
only those of its own. **The parts are cut along the access rules of SPEC 13.3:** one per project, one per person and project, and
one per person's Global memories. A search is then a union of whole parts:

| Searcher | Parts |
|---|---|
| An agent of a member | The project's, the person's own of that project, their Global |
| An agent of a person who is not a member, or no longer one | The person's own of that project, their Global |
| An agent with no project | The person's Global |
| A person in the console | Their own of every project, their Global, and every project they are a member of |

**The console's search covers all of the person's projects** (decided by the maintainer on 2026-11-30, SPEC 13.8). It gives nobody
a memory they could not read before.

**The parts are scored against shared statistics, then sorted once.** Each part keeps its number of memories and the total length
of each field group, so a search sums counters and walks no memory to count them. What a searcher may never see is not in the parts
read: another person's memories and another project's are in other parts, and a trashed memory or one hidden by flags leaves its
part until it is restored or cleared. What the searcher or the session chose to leave out (type, kind, Global only, tags,
reference, rejections) is a filter over readable memories, and moves no score. The result is what one index over exactly the
memories of the parts would give.

Compared on generated memories, a part of 40 beside a part of 3,000, in both directions, each merge with this ranking. Planted
pairs have a name match in one memory and a body match in the other. **The 100% in the last column is by construction:** the
reference is one index over both parts, which shared statistics reproduce. It says the others differ from that, not that its order
is a good one.

| Merge | Name over body, of 5 pairs | Same memory in both parts | Top 10 shared with one index | Why not |
|---|---|---|---|---|
| Raw scores | 2 | the small part's scores 0.16 of the large part's | 69% to 95% | A part's rare words are not the other's |
| Each part divided by its best | 2 | equal | 87% to 92% | The best of a part ties the best of the other, however weak |
| Rank fusion | 2 | equal | 56% to 63% | Each part gets half of the top 10, whatever it holds |
| Shared statistics | 5 | equal | 100% | |

**Paging.** The order is total for one state of the index, and a cursor then returns every result once. A new version, an edit, a
vote, a use, an edge or a state change between two pages can move scores, so a memory near the boundary can be seen twice or
missed. Holding the first page's ranked ids for the session would make later pages exact; that is left to #1399.

### Memory and time

This replaces the estimate under Cost. Measured on a laptop with two parts, a fifth of the memories personal, each size in its own
process with at most 4 GB of heap. "Limit text" has every field at the limit of SPEC 13.2. Search is twelve words, each also the
beginning of other words.

| Memories | Text | Heap, this ranking | Heap, MiniSearch (plus the text it must keep) | Search, this ranking | Search, MiniSearch each part / view |
|---|---|---|---|---|---|
| 25,000 | typical, a body of 900 characters | 275 MB | 267 MB (+28) | 23 ms | 99 / 132 ms |
| 25,000 | limit text, no resources | 1.5 GB | 1.3 GB (+258) | 61 ms | 352 / 551 ms |
| 2,500 | limit text and 10 resources at their limits | 699 MB | 687 MB (+227) | 15 ms | 96 / 118 ms |
| 2,500 | limit text, no word used twice | 1.9 GB | 2.4 GB (+26) | 220 ms | 289 / 697 ms |

**The costly query is twelve short beginnings that each start thousands of words.** At 25,000 memories:

| Text | This ranking, 64 longer words per query word | No cap | MiniSearch, each part |
|---|---|---|---|
| typical | 164 ms | 235 ms | 3.1 s |
| limit text, no resources | 517 ms | 1.3 s | did not finish within 4 GB |

- **The cap on longer words** lost no memory and none of the first ten at 64 on this generated text, and 1% to 5% of memories at
  16. The commonest longer words are the ones kept, so a memory that holds only a rare one can be missed.
- Building 25,000 memories took 4 s for typical ones and 30 to 40 s for limit text. (An earlier figure of 1.7 s was for bodies of
  about 150 words and says nothing about large text.) A build that does not yield could not answer `503` meanwhile.
- **Whether the limits of SPEC 13.9 fit a memory budget is not settled, and on these numbers they would not fit a small one.**
  25,000 memories with all their resources were not built: in a straight line from 2,500 they need about 7 GB, and the worst
  dictionary about 19 GB. The straight line likely overstates ordinary text, whose words repeat. The limits are per person and
  per project, so a server holds more than 25,000. #1399 verifies this, and a limit that must change is changed in a later issue.
- Not measured: the time of an update, the memory a search uses while it runs, and a server under load. A search holds the
  server's one thread while it runs.

The requirements these put on the index are in SPEC 13.4, "Cost bounds": the cap on longer words, the choice of query words, a cap
on one memory's indexed text, a build that yields, weight outside the text index, and superseding from edges the index holds.

## The memory the index may take (decided 2026-12-23, #1150)

With the cap and the budget of SPEC 13.4 the index takes about 0.6 GB of ordinary text and up to 3.3 GB in the worst case (SPEC
13.9). The maintainer accepts the worst case: the budget and the resource limits stay as they are.

<!-- nav:start -->
---

Previous: [80. Memories sync by version chain with a three-way merge, and a conflict is kept and asked](80-memories-sync-by-version-chain-with-a-three-way-merge-and-a-conflict-is-kept-and-asked.md) · Up: [Decisions](README.md) · Next: [82. A memory is a person's or the project's, the brain can be the harness's memory, and who looked is on record](82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md)
<!-- nav:end -->
