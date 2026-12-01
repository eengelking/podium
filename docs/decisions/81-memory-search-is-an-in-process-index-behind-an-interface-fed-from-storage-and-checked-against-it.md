---
title: "81. Memory search is an in-process index behind an interface, fed from Storage and checked against it"
description: "The brain's search runs from an index in the server process, rebuilt from Storage and updated on every write, and every result is re-checked through Storage."
group: "Project internals"
number: 81
date: "2026-11-25"
status: "proposed"
order: 81
---

# 81. Memory search is an in-process index behind an interface, fed from Storage and checked against it

*Amended by [82](82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md) (#1426): the index is split into one part per project and one per person, and the size estimate below is to be measured with worst-case text.*

*Amended (#1387): the library was checked against what SPEC 13.4 needs, and the way the two parts of a search merge is decided. See [Checked against the library](#checked-against-the-library-1387) below. The rest of the text is unchanged.*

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

Checked with **MiniSearch 7.2.0**, the current release on 2026-11-30, on Node 24. `scripts/minisearch-check.mjs` asserts the
behavior below against an installed copy and prints the sizes, the merge comparison and, with `--bench`, the cost; the minified
size was measured apart from it. The library is not a dependency of the repository until the index is built (#1399).

**License, dependencies and size.** MIT. No runtime dependency. 827 kB installed, most of it source maps, types and sources. The ES
module is 78 kB, 18 kB gzipped, and about 18 kB minified (5.8 kB gzipped).

### What is confirmed

- **BM25 ranking.** The variant is BM25+ with `k` 1.2, `b` 0.7 and `d` 0.5, which are settable per search. The length of a field is
  its number of distinct words. How rare a word is and how long a field is on average are counted per field. The library also
  multiplies a memory's sum by the number of query words it matched.
- **Per-field boosts.** A boost multiplies that field's score. A boost of 0 is read as 1, so a field is left out by not naming it.
- **Prefix matching for terms of 3 or more characters,** with a function that counts code points. An exact word weighs more than a
  prefix of it.
- **A custom tokenizer** with the rule of SPEC 13.4, used for the memory and for the query.
- **Removing and replacing an entry,** with `remove` and then `add`. This leaves the same scores as an index that never held the old
  text, and the old words leave the index.
- **Required tags and filters,** from stored fields, with the wildcard query when there are no query words.
- **The weight factor and a total order** are applied to the returned scores. The library sorts by score alone, so the tie rules
  are the index's own.

### What the index has to do around it

- **`discard` and `replace` are not used.** Until the removed entry has been cleaned out, searches count it in how rare a word is,
  so scores are wrong, differ from one search to the next and can fall below zero.
- **The index keeps the text it indexed,** because `remove` needs it unchanged and otherwise corrupts the index. The version in the
  database may be gone by then.
- Every field of a memory is given as a string, empty when there is nothing, or the average field length is wrong. Repeated query
  words are dropped before the search, because each repeat scores again. A filter runs after scoring, so it is not an access control
  and does not change the statistics.

### What is not guaranteed

- **A match in `name` does not always beat a match in `body`.** It does for two otherwise identical memories where the word is about
  as rare in both fields, which is what the contract's fixture holds. A word that is common in names and rare in bodies scores higher
  from a body, because each field counts rarity for itself.
- **Stuffing is only partly stopped.** Repeating one word saturates, as the reason above says. Writing many different words that
  begin with the query term does not: each adds its own score, and in the check twelve of them beat a name match.

### What the library lacks, and the merge rule

**MiniSearch cannot score one index with the statistics of another,** and raw scores from two indexes are not comparable.

- **The rule: both parts are scored against shared statistics, then sorted once.** The number of memories, the number that hold a
  word and the average field lengths are counted together, over the memories this search may return before the filters the searcher
  chose (type, kind, Global only, tags, reference and the session's rejections): the project's visible memories for a member, and
  the person's own memories of that project and Global ones. A hidden or trashed memory, and a personal memory of another project,
  are not counted. The result is the order one index over exactly those memories would give. Then come the weight factor and the
  superseded halving, and the order is score, most recently changed, `id`.
- **The workaround.** The library's types declare its index, document ids, field lengths and averages `protected`. The index runs
  the library's own scoring over a view of the parts that provides those members, and gives each part its own range of internal ids.
  The check proves this gives the results and scores of a single index. These members are not documented API, so the version is
  pinned exactly (no range), and the contract test asserts the two properties that depend on it: the same memory in both parts
  scores the same, and a memory the search may not return changes no score.
- **If a release breaks the view,** the replacement is the index's own BM25+ over its own postings, keeping the library's
  exported `SearchableMap` for prefix lookup, or another library behind `MemoryIndex`.

Compared on generated memories, a part of 40 beside a part of 3,000, in both directions. Planted pairs have a name match in one
memory and a body match in the other, and the top 10 is compared with that of a single index over both parts:

| Merge | Name over body, of 5 pairs | Same memory in both parts | Top 10 shared | Why not |
|---|---|---|---|---|
| Raw scores | 4 | the small part's scores 0.46 of the large part's | 93% to 96% | A part's rare words are not the other's |
| Each part divided by its best | 2 | equal | 82% to 83% | The best of a part ties the best of the other, however weak |
| Rank fusion | 2 | equal | 57% to 60% | Each part gets half of the top 10, whatever it holds |
| Shared statistics | 5 | equal | 100% | |

**Paging.** The order is total for one state of the index, and a cursor then returns every result once. A write to a part between
two pages changes the statistics, so a memory near the boundary can be seen twice or missed.

**Cost.** At 20,000 project and 5,000 personal memories with bodies of about 150 words and no resources, on a
laptop, a search over the view took 7 ms for a rare word, 23 ms for a common one and about 140 ms for twelve common words, against 2, 12
and about 90 ms on a single index. Both parts were built in 1.7 s. A search holds the server's one thread for that long. Memory use and
worst-case text are not measured here (#1399, #1412).

<!-- nav:start -->
---

Previous: [80. Memories sync by version chain with a three-way merge, and a conflict is kept and asked](80-memories-sync-by-version-chain-with-a-three-way-merge-and-a-conflict-is-kept-and-asked.md) · Up: [Decisions](README.md) · Next: [82. A memory is a person's or the project's, the brain can be the harness's memory, and who looked is on record](82-a-memory-is-a-persons-or-the-projects-the-brain-can-be-the-harness-memory-and-who-looked-is-on-record.md)
<!-- nav:end -->
