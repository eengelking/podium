#!/usr/bin/env node
// Measure the memory and the search time of the ranking of scripts/brain-ranking.mjs against MiniSearch's own index, at the limits
// of SPEC 13.9 (#1387, DECISIONS 81). Each size is built in a process of its own with a bounded heap, from small to large, and a
// size that would not fit is skipped and named, not tried. The text is generated and dropped as it is indexed.
// Usage: node scripts/brain-ranking-bench.mjs <install folder> [--heap-mb N] [--quick]
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { byId, expansions, libraryOptions, loadLibrary, MAX_EXPANSIONS, memory, Part, search, seeded } from "./brain-ranking.mjs";

const HELP = `Usage: node scripts/brain-ranking-bench.mjs <install folder> [--heap-mb N] [--quick]
Builds two index parts (a fifth personal, the rest project) with the ranking of scripts/brain-ranking.mjs and with MiniSearch, and
prints the heap they take, the build time and the median search time. <install folder> is a folder that holds
node_modules/minisearch (see scripts/minisearch-check.mjs --help).
--heap-mb N  the most heap a measurement may use (default 4096). A size predicted over three quarters of it is skipped.
--quick      only the smallest size of each kind of text.
A full run takes some minutes. MiniSearch is only the baseline: when it runs out of memory or time, that is printed as its result.
Exit code 0 when it ran, 1 when a measurement of our ranking failed or the harness did, 2 on a bad call.`;

// ---------------------------------------------------------------- the text

// The limits of SPEC 13.2 and 13.9, in characters.
const LIMITS = { name: 120, description: 300, tags: 10, tag: 40, body: 10_000, resources: 10, resourceName: 120, resourceDescription: 300, resourceContent: 8000 };
const KINDS = {
  typical: { label: "typical memories (a body of about 900 characters)", sizes: [5000, 25_000], body: 900, resources: false },
  body: { label: "every field at its limit, no resources (about 11 kB each)", sizes: [1000, 5000, 12_500, 25_000], body: LIMITS.body, resources: false },
  resources: { label: "every field and all 10 resources at their limits (about 95 kB each)", sizes: [250, 1000, 2500, 25_000], body: LIMITS.body, resources: true },
  stems: { label: "typical memories where 12 three-letter beginnings each start thousands of words", sizes: [5000, 25_000], body: 900, resources: false, stems: true },
  stemsLimit: { label: "the same beginnings with every field at its limit, no resources", sizes: [5000, 25_000], body: LIMITS.body, resources: false, stems: true },
  unique: { label: "fields at their limits and no word used twice anywhere (the worst dictionary)", sizes: [250, 1000, 2500, 25_000], body: LIMITS.body, resources: false, unique: true },
};
const SYLLABLES = ["ka", "lo", "mi", "ne", "su", "ta", "re", "po", "vi", "da", "ge", "hu", "bo", "ce", "fi", "ja", "ny", "qu", "we", "xo", "za", "el", "ar", "in"];
const VOCABULARY = 30_000;
function word(i) {
  let out = "";
  let n = i;
  do {
    out += SYLLABLES[n % SYLLABLES.length];
    n = Math.floor(n / SYLLABLES.length);
  } while (n);
  return out;
}

// Stems that each begin thousands of words, as "con" or "pro" do in English.
const STEMS = ["con", "pro", "com", "ser", "per", "tra", "dis", "rep", "res", "int", "ver", "sta"];
const PER_STEM = 2500;

function generator(kind) {
  const draw = seeded(1387);
  let counter = 0;
  // Zipf's law, as in real text: the word of rank r comes about 1/r as often as the first.
  const ranked = (size) => word(Math.floor(size ** draw()) - 1);
  let next = () => ranked(VOCABULARY);
  if (kind.unique) next = () => `q${(counter += 1).toString(36)}`;
  if (kind.stems) next = () => STEMS[Math.floor(draw() * STEMS.length)] + ranked(PER_STEM);
  const text = (chars) => {
    const words = [];
    for (let length = 0; length < chars; length += words.at(-1).length + 1) words.push(next());
    return words.join(" ").slice(0, chars);
  };
  const several = (count, chars) => Array.from({ length: count }, () => text(chars)).join(" ");
  return (id) =>
    memory(id, {
      name: text(kind.body === LIMITS.body ? LIMITS.name : 40),
      tags: Array.from({ length: kind.body === LIMITS.body ? LIMITS.tags : 3 }, () => text(LIMITS.tag).replaceAll(" ", "-")),
      description: text(kind.body === LIMITS.body ? LIMITS.description : 100),
      body: text(kind.body),
      resourceNames: kind.resources ? several(LIMITS.resources, LIMITS.resourceName) + several(LIMITS.resources, LIMITS.resourceDescription) : "",
      resourceContent: kind.resources ? several(LIMITS.resources, LIMITS.resourceContent) : "",
    });
}

// Words 0 to 23 are two letters and so match only themselves; from 24 on they have four, and their first three letters begin
// many words of the vocabulary.
const PREFIXES = [...new Set(Array.from({ length: 200 }, (_, i) => word(24 + i * 3).slice(0, 3)))].slice(0, 12);
const prefixesOf = (kind) => (kind.stems ? STEMS : PREFIXES);
function queries(kind) {
  if (kind.unique) return { "one 3-letter prefix": "q1a", "12 three-letter prefixes": "q10 q11 q12 q13 q14 q15 q16 q17 q18 q19 q1a q1b" };
  const prefixes = { "one 3-letter prefix": prefixesOf(kind)[0], "12 three-letter prefixes": prefixesOf(kind).join(" ") };
  if (kind.stems) return prefixes;
  return { "one rare word": word(20_000), "one common word": word(0), "12 common words": Array.from({ length: 12 }, (_, i) => word(24 + i)).join(" "), ...prefixes };
}

// ---------------------------------------------------------------- MiniSearch's own scoring over two parts

// The way DECISIONS 81 first proposed and rejected: the class's scoring run over a view of two instances, through members its
// types declare protected. Kept here only to be measured against.
function viewOf(MiniSearch, parts) {
  const view = new MiniSearch(libraryOptions());
  const documentIds = new Map();
  const storedFields = new Map();
  const fieldLength = new Map();
  const totals = libraryOptions().fields.map(() => 0);
  for (const part of parts) {
    for (const [shortId, id] of part._documentIds) {
      documentIds.set(shortId, id);
      storedFields.set(shortId, part._storedFields.get(shortId));
      const lengths = part._fieldLength.get(shortId);
      fieldLength.set(shortId, lengths);
      lengths.forEach((n, field) => (totals[field] += n));
    }
  }
  const get = (term) => {
    const merged = new Map();
    for (const part of parts) {
      for (const [field, postings] of part._index.get(term) ?? []) {
        if (!merged.has(field)) merged.set(field, new Map());
        for (const [shortId, tf] of postings) merged.get(field).set(shortId, tf);
      }
    }
    return merged.size ? merged : undefined;
  };
  const atPrefix = (prefix) => {
    const terms = new Set();
    for (const part of parts) for (const [term] of part._index.atPrefix(prefix)) terms.add(term);
    return new Map([...terms].map((term) => [term, get(term)]));
  };
  Object.assign(view, {
    _documentIds: documentIds,
    _storedFields: storedFields,
    _fieldLength: fieldLength,
    _documentCount: documentIds.size,
    _avgFieldLength: totals.map((total) => total / (documentIds.size || 1)),
    _index: { get, atPrefix },
  });
  return view;
}

// ---------------------------------------------------------------- one measurement, in its own process

function median(run) {
  run();
  const times = Array.from({ length: 5 }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  }).sort((a, b) => a - b);
  return Math.round(times[2]);
}

function builders(library, impl) {
  if (impl === "ours") {
    return {
      make: () => new Part(library.SearchableMap),
      searches: (parts) => ({ [`${MAX_EXPANSIONS} longer words`]: (query) => search(parts, query), "no cap": (query) => search(parts, query, { cap: Infinity }) }),
    };
  }
  let slot = 0;
  return {
    make: () => {
      const part = new library.MiniSearch(libraryOptions());
      // A range of internal ids of its own, which the view needs.
      slot += 1;
      part._nextId = slot * 2 ** 32;
      return part;
    },
    searches: (parts) => ({
      "as is, each part": (query) => parts.map((part) => part.search(query)),
      view: (query) => viewOf(library.MiniSearch, parts).search(query),
    }),
  };
}

/** Fills a fifth into the first part and the rest into the second, and returns the length of the text. */
function fill(parts, kind, size) {
  const next = generator(kind);
  let textBytes = 0;
  for (let i = 0; i < size; i += 1) {
    const m = next(`m${i}`);
    textBytes += m.name.length + m.description.length + m.body.length + m.resourceNames.length + m.resourceContent.length + m.tags.join(" ").length;
    parts[i % 5 === 0 ? 0 : 1].add(m);
  }
  return textBytes;
}

/** What a cap on the longer words of a query word loses, against no cap. */
function capLoss(library, kind, size) {
  const parts = [new Part(library.SearchableMap), new Part(library.SearchableMap)];
  fill(parts, kind, size);
  const top = (results) => new Set(results.sort((a, b) => b.score - a.score || byId(a.id, b.id)).slice(0, 10).map((r) => r.id));
  const prefixes = prefixesOf(kind);
  const truth = prefixes.map((prefix) => {
    const results = search(parts, prefix, { cap: Infinity });
    return { prefix, words: expansions(parts, prefix, Infinity).size, matched: results.length, top: top(results) };
  });
  const share = (list) => `${Math.round((100 * list.reduce((sum, n) => sum + n, 0)) / list.length)}%`;
  return [16, MAX_EXPANSIONS, 256, 1024].map((cap) => {
    const runs = truth.map((t) => {
      const results = search(parts, t.prefix, { cap });
      return { matched: results.length / t.matched, top: [...top(results)].filter((id) => t.top.has(id)).length / t.top.size };
    });
    return {
      cap,
      words: Math.round(truth.reduce((sum, t) => sum + t.words, 0) / truth.length),
      matched: share(runs.map((r) => r.matched)),
      top: share(runs.map((r) => r.top)),
      ms: median(() => search(parts, prefixes.join(" "), { cap })),
      uncappedMs: median(() => search(parts, prefixes.join(" "), { cap: Infinity })),
    };
  });
}

function measure(library, kind, size, impl) {
  const { make, searches } = builders(library, impl);
  globalThis.gc();
  const before = process.memoryUsage().heapUsed;
  const parts = [make(), make()];
  const start = performance.now();
  const textBytes = fill(parts, kind, size);
  const buildMs = Math.round(performance.now() - start);
  globalThis.gc();
  const heapMb = (process.memoryUsage().heapUsed - before) / 2 ** 20;
  const times = {};
  for (const [way, run] of Object.entries(searches(parts))) {
    times[way] = Object.fromEntries(Object.entries(queries(kind)).map(([label, query]) => [label, median(() => run(query))]));
  }
  return { heapMb, textMb: textBytes / 2 ** 20, buildMs, times };
}

// ---------------------------------------------------------------- the run

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(HELP);
  process.exit(0);
}
function bad(message) {
  console.error(message);
  console.error(HELP);
  process.exit(2);
}
const [folder] = args;
const library = loadLibrary(folder);
if (!library) bad("no node_modules/minisearch in the given folder");

if (args[1] === "--child") {
  const [, , name, size, impl] = args;
  console.log(JSON.stringify(impl === "cap" ? capLoss(library, KINDS[name], Number(size)) : measure(library, KINDS[name], Number(size), impl)));
  process.exit(0);
}

let heapLimit = 4096;
let quick = false;
for (let i = 1; i < args.length; i += 1) {
  if (args[i] === "--quick") quick = true;
  else if (args[i] === "--heap-mb" && Number(args[i + 1]) > 0) {
    heapLimit = Number(args[i + 1]);
    i += 1;
  } else bad(`unknown argument ${args[i]}`);
}

let failed = 0;
/** One measurement in a process of its own, or null when it gave no numbers. */
function inChild(name, size, impl) {
  const child = spawnSync(process.execPath, ["--expose-gc", `--max-old-space-size=${heapLimit}`, fileURLToPath(import.meta.url), folder, "--child", name, String(size), impl], {
    encoding: "utf8",
    timeout: 900_000,
  });
  if (child.status === 0) return JSON.parse(child.stdout);
  const row = `  ${String(size).padStart(6)} memories  ${impl.padEnd(11)}`;
  // A process out of memory or time ends on a signal. For the baseline that is a result; an error exit is a fault of the harness.
  if (impl === "minisearch" && child.signal) {
    console.log(`${row}DID NOT FINISH within ${heapLimit} MB and 15 minutes (${child.signal}): the baseline's result`);
    return null;
  }
  failed += 1;
  console.log(`${row}FAILED (${child.signal ?? `exit ${child.status}`})`);
  return null;
}
console.log(`Node ${process.version}, heap limit ${heapLimit} MB per measurement. Two parts, one fifth personal.`);
console.log("heap = what the index holds. MiniSearch's remove() also needs every indexed text kept, which is the 'text' column.");
for (const [name, kind] of Object.entries(KINDS)) {
  console.log(`\n== ${kind.label}`);
  const last = {};
  for (const size of quick ? kind.sizes.slice(0, 1) : kind.sizes) {
    for (const impl of ["ours", "minisearch"]) {
      const row = `  ${String(size).padStart(6)} memories  ${impl.padEnd(11)}`;
      const predicted = last[impl] ? (last[impl].heapMb * size) / last[impl].size : 0;
      if (predicted > heapLimit * 0.75) {
        console.log(`${row}NOT RUN: about ${Math.round(predicted)} MB predicted from ${last[impl].size} memories, in a straight line`);
        continue;
      }
      const result = inChild(name, size, impl);
      if (!result) continue;
      last[impl] = { heapMb: result.heapMb, size };
      console.log(`${row}heap ${String(Math.round(result.heapMb)).padStart(5)} MB  text ${String(Math.round(result.textMb)).padStart(5)} MB  build ${(result.buildMs / 1000).toFixed(1)} s`);
      for (const [way, times] of Object.entries(result.times)) {
        console.log(`           search, ${way.padEnd(17)} ${Object.entries(times).map(([label, ms]) => `${label}: ${ms} ms`).join(", ")}`);
      }
    }
  }
}
const capSize = quick ? 5000 : 25_000;
console.log(`\n== what a cap on the longer words of a query word loses (${capSize} memories, 12 three-letter prefixes, each searched alone)`);
for (const name of ["typical", "stems"]) {
  console.log(`  ${KINDS[name].label}`);
  for (const row of inChild(name, capSize, "cap") ?? []) {
    console.log(`    cap ${String(row.cap).padStart(4)}, a prefix beginning about ${row.words} words: memories still found ${row.matched}, top 10 kept ${row.top}; all 12 in one search ${row.ms} ms (no cap ${row.uncappedMs} ms)`);
  }
}
process.exit(failed ? 1 : 0);
