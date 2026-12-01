#!/usr/bin/env node
// Prove that the search library of SPEC 13.4 (MiniSearch) does what the brain's search needs (#1387, DECISIONS 81), and compare
// the ways of merging the project part and the person part of a search into one order. The library is not a dependency of this
// repository yet (#1399 adds it), so the script is given the folder of an installed copy.
// Usage: node scripts/minisearch-check.mjs <install folder> [--bench]
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const HELP = `Usage: node scripts/minisearch-check.mjs <install folder> [--bench]
Checks an installed copy of MiniSearch against what SPEC 13.4 needs of it, and compares four ways of merging two index parts into
one order. <install folder> is a folder that holds node_modules/minisearch. Make one in a new, empty folder outside the repository:
  npm install --prefix <install folder> --ignore-scripts minisearch@7.2.0
--bench also times a search at the limits of SPEC 13.9 (20,000 project and 5,000 personal memories) and takes about a minute.
Exit code 0 when every check holds, 1 when one fails (each is listed), 2 on a bad call.`;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(HELP);
  process.exit(0);
}
const [folder, ...extra] = args.filter((a) => !a.startsWith("-"));
const unknown = args.filter((a) => a.startsWith("-") && a !== "--bench").concat(extra);
const root = folder ? join(resolve(folder), "node_modules", "minisearch") : "";
if (!folder || unknown.length || !existsSync(join(root, "dist", "es", "index.js"))) {
  console.error(unknown.length ? `unknown argument ${unknown.join(" ")}` : "no node_modules/minisearch in the given folder");
  console.error(HELP);
  process.exit(2);
}
const MiniSearch = (await import(pathToFileURL(join(root, "dist", "es", "index.js")).href)).default;

let failures = 0;
let passes = 0;
function check(name, ok, detail = "") {
  if (ok) passes += 1;
  else failures += 1;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? ` [${detail}]` : ""}`);
}
const section = (title) => console.log(`\n== ${title}`);
const near = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
const f3 = (n) => n.toFixed(3);

// ---------------------------------------------------------------- the spec's tokenizer and search options

/** SPEC 13.4 step 1: NFKC, lowercase, split on anything but a letter, a digit or a combining mark, cut at 40 code points. */
function tokenize(text) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{Nd}\p{M}]+/u)
    .filter(Boolean)
    .map((word) => [...word].slice(0, 40).join(""));
}
const FIELDS = ["name", "tags", "description", "resourceNames", "body", "resourceContent"];
const BOOST = { name: 3, tags: 3, description: 2, resourceNames: 2, body: 1, resourceContent: 0.5 };
const prefixRule = (term) => [...term].length >= 3;
const OPTIONS = {
  fields: FIELDS,
  storeFields: ["tags", "changed"],
  tokenize,
  processTerm: (term) => term,
  searchOptions: { boost: BOOST, prefix: prefixRule },
};
/** Every field is always a string: MiniSearch's average field length is wrong when a document leaves a field out. */
const doc = (id, fields = {}) => ({ id, name: "", tags: "", description: "", resourceNames: "", body: "", resourceContent: "", changed: 0, ...fields });
const indexOf = (docs, options = OPTIONS) => {
  const index = new MiniSearch(options);
  index.addAll(docs);
  return index;
};
const scores = (results) => new Map(results.map((r) => [r.id, r.score]));
const sameScores = (a, b) => {
  const left = scores(a);
  const right = scores(b);
  return left.size === right.size && [...left].every(([id, score]) => right.has(id) && near(score, right.get(id)));
};
const ids = (results) => results.map((r) => r.id);

// ---------------------------------------------------------------- the library itself

const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const filesUnder = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)]));
const files = filesUnder(root);
const esm = readFileSync(join(root, "dist", "es", "index.js"));
section("package");
console.log(`  minisearch ${manifest.version}, Node ${process.version}`);
console.log(`  installed: ${files.length} files, ${files.reduce((n, f) => n + statSync(f).size, 0)} bytes`);
console.log(`  dist/es/index.js: ${esm.length} bytes, ${gzipSync(esm, { level: 9 }).length} gzipped (not minified)`);
check("license is MIT", manifest.license === "MIT", manifest.license);
check("no runtime dependency", Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies }).length === 0);
check("the module imports nothing", !/^import\s/m.test(esm.toString()));

// ---------------------------------------------------------------- tokenizer

section("custom tokenizer (index and query)");
check("NFKC folds full-width letters and ligatures", tokenize("ＤＥＰＬＯＹ ﬁle").join() === "deploy,file");
check("splits on punctuation, underscore, hyphen, apostrophe, symbols and emoji", tokenize("a_b-c'd.e/f+g🚀h=i").join() === "a,b,c,d,e,f,g,h,i");
check("digits stay in the word", tokenize("http2 v1.8").join() === "http2,v1,8");
check("a combining mark stays inside the word", tokenize("q̣̇uick हिन्दी").length === 2, tokenize("q̣̇uick हिन्दी").join(" | "));
const astral = "𐐨".repeat(50);
check("cut at 40 code points, not 40 UTF-16 units", [...tokenize(astral)[0]].length === 40 && tokenize(astral)[0].length === 80);
const tok = indexOf([doc("t", { name: "Ｄｅｐｌｏｙ_Ｓｔｅｐｓ", body: "x".repeat(60) })]);
check("the index uses it for documents and for the query", ids(tok.search("DEPLOY, steps!")).join() === "t");
check("a query word over 40 characters is cut the same way and matches", ids(tok.search("x".repeat(55))).join() === "t");
check("an array of tags is indexed word by word", ids(indexOf([doc("a", { tags: ["db-schema", "ci"] })]).search("schema")).join() === "a");

// ---------------------------------------------------------------- ranking

section("BM25 ranking and field boosts");
// MiniSearch is BM25+ (Lv and Zhai): idf * (d + tf*(k+1) / (tf + k*(1 - b + b*len/avgLen))), idf = ln(1 + (N - n + 0.5)/(n + 0.5)),
// with k = 1.2, b = 0.7, d = 0.5 by default. len is the number of distinct words in the field, idf and avgLen are per field.
const bm25 = (tf, n, N, len, avg, k = 1.2, b = 0.7, d = 0.5) => Math.log(1 + (N - n + 0.5) / (n + 0.5)) * (d + (tf * (k + 1)) / (tf + k * (1 - b + (b * len) / avg)));
const formulaDocs = [doc("a", { body: "kafka kafka lag alert" }), doc("b", { body: "other words here" }), doc("c", { body: "more other words here now" })];
const formula = indexOf(formulaDocs).search("kafka");
const expected = bm25(2, 1, 3, 3, (3 + 3 + 5) / 3);
check("score is BM25+ with k=1.2 b=0.7 d=0.5 and the length counted in distinct words", near(formula[0].score, expected), `${f3(formula[0].score)} = ${f3(expected)}`);
const two = indexOf(formulaDocs).search("kafka lag");
const sum = bm25(2, 1, 3, 3, 11 / 3) + bm25(1, 1, 3, 3, 11 / 3);
check("the library also multiplies the sum by the number of query words matched", near(two[0].score, sum * 2), `${f3(two[0].score)} = 2 x ${f3(sum)}`);
check("the same query word twice counts twice, so the caller must drop repeats", near(indexOf(formulaDocs).search("kafka kafka")[0].score, 2 * expected));

const filler = Array.from({ length: 20 }, (_, i) => doc(`f${i}`, { name: `filler ${i}`, body: `plain words number ${i}` }));
const nameBody = indexOf([doc("inName", { name: "kafka notes", body: "alpha beta" }), doc("inBody", { name: "alpha beta", body: "kafka notes" }), ...filler]);
const ranked = nameBody.search("kafka");
check("a match in name ranks above the same match in body", ids(ranked)[0] === "inName", `${f3(ranked[0].score)} over ${f3(ranked[1].score)}`);
const flat = nameBody.search("kafka", { boost: { name: 1, body: 1 } });
const boosted = nameBody.search("kafka", { boost: { name: 3, body: 1 } });
check("a field boost multiplies that field's score", near(scores(boosted).get("inName"), 3 * scores(flat).get("inName")));
check("a boost below 1 works", near(scores(nameBody.search("kafka", { boost: { body: 0.5 } })).get("inBody"), 0.5 * scores(flat).get("inBody")));
check("a boost of 0 is read as 1, so a field is left out with `fields`", near(scores(nameBody.search("kafka", { boost: { body: 0 } })).get("inBody"), scores(flat).get("inBody")));
// idf is per field: a word in most names and almost no body scores higher from the body, whatever the boost.
const common = indexOf([
  doc("inName", { name: "deploy notes", body: "alpha beta" }),
  doc("inBody", { name: "alpha beta", body: "deploy notes" }),
  ...Array.from({ length: 200 }, (_, i) => doc(`n${i}`, { name: i < 150 ? `deploy ${i}` : `filler ${i}`, body: `plain words ${i}` })),
]).search("deploy");
check(
  "NOT guaranteed: when the word is common in names and rare in bodies, the body match wins (idf is per field)",
  scores(common).get("inBody") > scores(common).get("inName"),
  `body ${f3(scores(common).get("inBody"))}, name ${f3(scores(common).get("inName"))}`,
);

// ---------------------------------------------------------------- prefix

section("prefix matching for terms of 3 or more characters");
const pre = indexOf([doc("long", { body: "deployment" }), doc("short", { body: "de" }), doc("astral", { body: "𐐨𐐩𐐪𐐫" })]);
check("2 characters match only the exact word", ids(pre.search("de")).join() === "short");
check("3 characters match as a prefix", ids(pre.search("dep")).join() === "long");
check("the length is counted in code points (2 astral letters are not 3 characters)", pre.search("𐐨𐐩").length === 0 && pre.search("𐐨𐐩𐐪").length === 1);
const exact = indexOf([doc("exact", { body: "deploy alpha" }), doc("prefix", { body: "deployment alpha" })]).search("deploy");
check("an exact word outranks a prefix of equal rarity", ids(exact)[0] === "exact", `${f3(exact[0].score)} over ${f3(exact[1].score)}`);
const stuffed = indexOf([
  doc("inName", { name: "deploy notes", body: "alpha" }),
  doc("stuffed", { name: "alpha", body: "deploya deployb deployc deployd deploye deployf deployg deployh deployi deployj deployk deployl" }),
  ...filler,
]).search("deploy");
check(
  "NOT guaranteed: each word a prefix reaches adds its own score, so many different words stuffed in a body beat a name match",
  ids(stuffed)[0] === "stuffed",
  `stuffed ${f3(scores(stuffed).get("stuffed"))}, name ${f3(scores(stuffed).get("inName"))}`,
);

// ---------------------------------------------------------------- remove and replace

section("removing and replacing an entry");
const base = Array.from({ length: 30 }, (_, i) => doc(`m${i}`, { name: `memory ${i}`, body: `kafka words ${"extra ".repeat(i % 3)}item${i}` }));
const victim = doc("victim", { name: "kafka secretword", body: "kafka kafka hidden phrase of many more words than the rest have" });
const fresh = () => indexOf(base);
const logged = [];
const removed = indexOf([base[0], victim, ...base.slice(1)], { ...OPTIONS, logger: (level, message) => logged.push(message) });
removed.remove(victim);
check("remove(original) leaves the same results and scores as an index that never held it", sameScores(removed.search("kafka"), fresh().search("kafka")));
check("remove(original) takes the removed words out of the index", removed.search("secretword").length === 0 && removed.termCount === fresh().termCount);
check("remove(original) logs nothing", logged.length === 0);
const edited = doc("m1", { name: "memory 1", body: "replacement text" });
removed.remove(base[1]);
removed.add(edited);
check("remove(old) then add(new) equals a fresh index of the new text", sameScores(removed.search("kafka replacement"), indexOf([...base.filter((d) => d.id !== "m1"), edited]).search("kafka replacement")));
const changedLog = [];
const corrupt = indexOf([base[0], victim], { ...OPTIONS, logger: (level, message) => changedLog.push(message) });
corrupt.remove({ ...victim, body: "not what was indexed" });
check("remove() needs the text exactly as it was indexed (a changed one warns and corrupts the index)", changedLog.length > 0 && corrupt.termCount > indexOf([base[0]]).termCount);

for (const [label, drop] of [
  ["discard(id)", (index) => index.discard("victim")],
  ["replace(doc)", (index) => index.replace(doc("victim", { name: "unrelated", body: "unrelated" }))],
]) {
  const index = indexOf([base[0], victim, ...base.slice(1)], { ...OPTIONS, autoVacuum: false });
  drop(index);
  const control = label === "discard(id)" ? fresh() : indexOf([...base, doc("victim", { name: "unrelated", body: "unrelated" })]);
  const truth = control.search("kafka");
  // A search drops one occurrence of a dead entry per query, and the removed text holds "kafka" twice in its body.
  const [first, second, third] = [1, 2, 3].map(() => index.search("kafka"));
  check(`${label}: the removed text is no longer found`, index.search("secretword").length === 0);
  check(`${label}: NOT usable, the next searches are still scored with the removed text counted`, !sameScores(first, truth) && !sameScores(second, truth));
  const lowest = Math.min(...first.map((r) => r.score));
  if (label === "discard(id)") check(`${label}: a memory can even score below zero meanwhile`, lowest < 0, f3(lowest));
  check(`${label}: and the same search then answers differently`, !sameScores(second, third));
}
const lazy = indexOf([base[0], victim, ...base.slice(1)], { ...OPTIONS, autoVacuum: false });
lazy.discard("victim");
check("discard leaves the words in the index until a vacuum", lazy.termCount > fresh().termCount, `${lazy.termCount} terms, ${fresh().termCount} without the entry`);
await lazy.vacuum();
check("vacuum() (asynchronous) then equals a fresh index", lazy.termCount === fresh().termCount && sameScores(lazy.search("kafka"), fresh().search("kafka")));

// ---------------------------------------------------------------- filtering, weight, order, paging

section("filtering, required tags, weight and a total order");
const tagged = indexOf([
  doc("a", { name: "kafka lag", tags: ["ops", "kafka"] }),
  doc("b", { name: "kafka lag", tags: ["ops"] }),
  doc("c", { name: "something else", tags: ["ops", "kafka"] }),
]);
const hasTags = (...wanted) => (result) => wanted.every((tag) => result.tags.includes(tag));
check("`filter` reads stored fields and keeps only memories with every required tag", ids(tagged.search("kafka", { filter: hasTags("ops", "kafka") })).sort((a, b) => a.localeCompare(b)).join() === "a,c");
check("an empty query finds nothing by itself", tagged.search("").length === 0);
check("required tags with no query words work with the wildcard query", ids(tagged.search(MiniSearch.wildcard, { filter: hasTags("kafka") })).sort((a, b) => a.localeCompare(b)).join() === "a,c");
check("`filter` runs after scoring: a filtered-out memory still counts in the statistics", near(scores(tagged.search("lag", { filter: hasTags("kafka") })).get("a"), scores(tagged.search("lag")).get("a")));

const weightFactor = (w) => 1 + 0.5 * Math.tanh(w / 10);
const faded = (w, at, now, halfLife = 90) => w * 0.5 ** ((now - at) / halfLife);
check("the weight factor stays between 0.5 and 1.5", weightFactor(1e6) <= 1.5 && weightFactor(-1e6) >= 0.5 && weightFactor(0) === 1);

/** The spec's order over the library's relevance: weight, superseded halving, then most recently changed, then id. */
function ordered(results, at, memories) {
  return results
    .map((r) => {
      const m = memories.get(r.id) ?? {};
      return { id: r.id, changed: r.changed, score: r.score * weightFactor(faded(m.weight ?? 0, m.weightAt ?? at, at)) * (m.superseded ? 0.5 : 1) };
    })
    .sort((a, b) => b.score - a.score || b.changed - a.changed || (a.id < b.id ? -1 : 1));
}
const twins = Array.from({ length: 25 }, (_, i) => doc(`t${String(i).padStart(2, "0")}`, { name: "kafka lag", changed: i % 4 }));
const memories = new Map(twins.map((d, i) => [d.id, { weight: (i % 3) * 4, weightAt: i % 5, superseded: i % 7 === 0 }]));
const forward = indexOf(twins).search("kafka");
const backward = indexOf([...twins].reverse()).search("kafka");
check("the library orders by score only, so ties follow insertion order", ids(forward).join() !== ids(backward).join());
check("sorting by score, then changed, then id gives one total order", ids(ordered(forward, 10, memories)).join() === ids(ordered(backward, 10, memories)).join());
const all = ordered(forward, 10, memories);
const paged = [];
for (let cursor = null; ; ) {
  const after = (r) => !cursor || r.score < cursor.score || (r.score === cursor.score && (r.changed < cursor.changed || (r.changed === cursor.changed && r.id > cursor.id)));
  const page = ordered(indexOf(twins).search("kafka"), 10, memories).filter(after).slice(0, 10);
  if (!page.length) break;
  paged.push(...page);
  cursor = page.at(-1);
}
check("a cursor (query time, score, changed, id) returns every result once on an unchanged index", ids(paged).join() === ids(all).join(), `${paged.length} of ${all.length}`);

// ---------------------------------------------------------------- two parts, one order

// MiniSearch has no way to give one index the statistics of another. The proof below does it through the members the library's
// types declare `protected`: each part gets its own range of internal ids, and a search runs the library's own scoring over a
// view of the parts, with N, the document frequencies and the average field lengths counted over the memories it may return.
const SLOT = 2 ** 32;
class Part extends MiniSearch {
  constructor(slot, options = OPTIONS) {
    super(options);
    this._nextId = slot * SLOT;
  }
}
const partOf = (slot, docs) => {
  const part = new Part(slot);
  part.addAll(docs);
  return part;
};

function viewOf(parts, mayRead = () => true) {
  const view = new MiniSearch(OPTIONS);
  const documentIds = new Map();
  const storedFields = new Map();
  const fieldLength = new Map();
  const totals = FIELDS.map(() => 0);
  for (const part of parts) {
    for (const [shortId, id] of part._documentIds) {
      if (!mayRead(id)) continue;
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
        for (const [shortId, tf] of postings) {
          if (!documentIds.has(shortId)) continue;
          if (!merged.has(field)) merged.set(field, new Map());
          merged.get(field).set(shortId, tf);
        }
      }
    }
    return merged.size ? merged : undefined;
  };
  const atPrefix = (prefix) => {
    const terms = new Set();
    for (const part of parts) for (const [term] of part._index.atPrefix(prefix)) terms.add(term);
    // Sorted, so that the scores are added in the same order however the parts were built.
    return new Map([...terms].sort((a, b) => a.localeCompare(b)).map((term) => [term, get(term)]).filter(([, data]) => data));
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

// A fixed pseudo-random source, so a run gives the same fixtures every time.
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const VOCAB = ["server", "test", "build", "config", "release", "branch", "database", "migration", "query", "index", "token", "session", "route", "page", "agent", "report", "container", "image", "volume", "port", "timeout", "retry", "cache", "lock", "queue", "stream", "socket", "header", "cookie", "login"].concat(
  Array.from({ length: 370 }, (_, i) => `w${i}x`),
);
function corpus(prefix, count, rnd, bodyWords, topics = {}) {
  // Squaring the draw makes the first words much commoner than the last, as in real text.
  const words = (n) => Array.from({ length: n }, () => VOCAB[Math.floor(rnd() ** 2 * VOCAB.length)]);
  return Array.from({ length: count }, (_, i) => {
    const d = doc(`${prefix}${i}`, {
      name: words(3 + Math.floor(rnd() * 3)).join(" "),
      tags: words(2),
      description: words(8 + Math.floor(rnd() * 8)).join(" "),
      body: words(Math.floor(bodyWords * (0.5 + rnd()))).join(" "),
      changed: Math.floor(rnd() * 1000),
    });
    for (const [word, share] of Object.entries(topics)) {
      if (rnd() >= share) continue;
      d.body += ` ${word}`;
      if (rnd() < 0.3) d.description += ` ${word}`;
      if (rnd() < 0.1) d.name += ` ${word}`;
    }
    return d;
  });
}

const none = new Map();
const MERGES = {
  "raw scores": (parts, query) => parts.flatMap((p) => p.search(query)),
  "per-part max normalization": (parts, query) =>
    parts.flatMap((p) => {
      const found = p.search(query);
      const top = found[0]?.score ?? 1;
      return found.map((r) => ({ ...r, score: r.score / top }));
    }),
  "rank fusion (RRF, k=60)": (parts, query) => parts.flatMap((p) => ordered(p.search(query), 0, none).map((r, rank) => ({ ...r, score: 1 / (60 + rank + 1) }))),
  "shared statistics": (parts, query) => viewOf(parts).search(query),
};

section("merging the project part and the person part");
const TOPICS = ["kafka", "grafana", "vault", "terraform"];
const QUERIES = [...TOPICS, "kafka retry", "vault token", "grafana timeout", "terraform migration", "database migration", "session cookie", "rep release", "con"];
const shares = (list) => Object.fromEntries(TOPICS.map((t, i) => [t, list[i]]));
for (const [label, personCount, projectCount] of [
  ["small personal part (40) beside a large project part (3,000)", 40, 3000],
  ["large personal part (3,000) beside a small project part (40)", 3000, 40],
]) {
  const rnd = random(1387);
  const smallShares = shares([0.2, 0.15, 0.2, 0.1]);
  const largeShares = shares([0.01, 0.005, 0.02, 0.01]);
  const person = corpus("p", personCount, rnd, 80, personCount < projectCount ? smallShares : largeShares);
  const project = corpus("j", projectCount, rnd, 160, personCount < projectCount ? largeShares : smallShares);
  // Planted: a name match in each part, a body match in each part, and the same memory in both.
  const plant = (id, fields) => doc(id, { description: "planted entry for the check", ...fields });
  const planted = (side) => [
    plant(`${side}-name`, { name: "zookeeper quorum", body: "steps for the cluster when a node is lost" }),
    plant(`${side}-body`, { name: "cluster steps", body: "steps for the zookeeper quorum when a node is lost" }),
    plant(`${side}-twin`, { name: "nginx reload", body: "reload without dropping a connection" }),
  ];
  // "zookeeper" and "nginx" are also spread through the smaller part, so the two parts see them as differently rare. "haproxy" is in
  // most names of the smaller part and almost none of the larger, like a project's own name. "certbot" and "varnish" each have a name match
  // in one part and only a body match in the other.
  const small = personCount < projectCount ? person : project;
  const large = personCount < projectCount ? project : person;
  const [big, little] = personCount < projectCount ? ["project", "person"] : ["person", "project"];
  for (const d of small.slice(0, 12)) d.body += " zookeeper nginx";
  for (const d of small.slice(0, 32)) {
    d.name += " haproxy";
    d.body += " haproxy";
  }
  const lone = (id, word, field) => plant(id, field === "name" ? { name: `${word} limits`, body: "what to raise first" } : { name: "limits to raise", body: `raise the ${word} first` });
  small.push(lone(`${little}-haproxy`, "haproxy", "name"), lone(`${little}-certbot`, "certbot", "body"), lone(`${little}-varnish`, "varnish", "name"));
  large.push(lone(`${big}-haproxy`, "haproxy", "body"), lone(`${big}-certbot`, "certbot", "name"), lone(`${big}-varnish`, "varnish", "body"));
  const personal = partOf(1, [...person, ...planted("person")]);
  const shared = partOf(2, [...project, ...planted("project")]);
  const union = indexOf([...person, ...planted("person"), ...project, ...planted("project")]);
  /** [word, the memory matching in name, the memory matching it in body]: each pair is across the two parts. */
  const pairs = [
    ["zookeeper", `${big}-name`, `${little}-body`],
    ["zookeeper", `${little}-name`, `${big}-body`],
    ["haproxy", `${little}-haproxy`, `${big}-haproxy`],
    ["certbot", `${big}-certbot`, `${little}-certbot`],
    ["varnish", `${little}-varnish`, `${big}-varnish`],
  ];

  console.log(`\n  ${label}`);
  console.log("  merge                       name>body across parts  twins equal      top-10 shared with one index  big part's share of top 10");
  const table = {};
  for (const [name, merge] of Object.entries(MERGES)) {
    const run = (query) => ordered(merge([personal, shared], query), 0, none);
    const held = pairs.map(([word, inName, inBody]) => {
      const s = scores(run(word));
      return s.get(inName) > s.get(inBody) && !near(s.get(inName), s.get(inBody));
    });
    const ng = scores(run("nginx"));
    const twinRatio = ng.get(`${little}-twin`) / ng.get(`${big}-twin`);
    let overlap = 0;
    let wanted = 0;
    let fromBig = 0;
    for (const query of QUERIES) {
      const top = ids(run(query)).slice(0, 10);
      const truth = ids(ordered(union.search(query), 0, none)).slice(0, 10);
      overlap += truth.filter((id) => top.includes(id)).length;
      wanted += truth.length;
      fromBig += top.filter((id) => personal.has(id) === (big === "person")).length;
    }
    table[name] = { held, twinRatio, overlap: overlap / wanted };
    const count = `${held.filter(Boolean).length} of ${pairs.length}`;
    console.log(`  ${name.padEnd(28)}${count.padEnd(24)}${`x${f3(twinRatio)}`.padEnd(17)}${`${Math.round((100 * overlap) / wanted)}%`.padEnd(30)}${Math.round((100 * fromBig) / wanted)}%`);
  }
  for (const [word, inName, inBody] of pairs) {
    const raw = scores(MERGES["raw scores"]([personal, shared], word));
    const one = scores(union.search(word));
    console.log(`  ${word.padEnd(10)} ${inName.padEnd(16)} raw ${f3(raw.get(inName)).padStart(7)} shared ${f3(one.get(inName)).padStart(7)}   ${inBody.padEnd(16)} raw ${f3(raw.get(inBody)).padStart(7)} shared ${f3(one.get(inBody)).padStart(7)}`);
  }
  const s = table["shared statistics"];
  check("shared statistics: a name match beats a body match of the same word, across parts", s.held.every(Boolean));
  check("shared statistics: the same memory in both parts scores the same", near(s.twinRatio, 1));
  const every = QUERIES.concat("zookeeper", "nginx", "haproxy", "certbot", "w30");
  const matchesOne = (q) => {
    const truth = union.search(q);
    // A query that finds nothing would compare two empty lists and prove nothing.
    return truth.length > 0 && sameScores(viewOf([personal, shared]).search(q), truth);
  };
  check("shared statistics: every query gives the results and scores of one index over both parts", every.every(matchesOne));
  for (const other of ["raw scores", "per-part max normalization", "rank fusion (RRF, k=60)"]) {
    check(`${other}: breaks name over body or equal twins, and does not give the order of one index`, (!table[other].held.every(Boolean) || !near(table[other].twinRatio, 1)) && table[other].overlap < 1);
  }
}

section("statistics over only what this search may return");
const mine = corpus("mine", 50, random(1), 60, { kafka: 0.2 });
const elsewhere = corpus("elsewhere", 200, random(2), 300, { kafka: 0.9 });
const team = corpus("team", 100, random(3), 120, { kafka: 0.05 });
const mayRead = (id) => !id.startsWith("elsewhere");
const parts = [partOf(1, [...mine, ...elsewhere]), partOf(2, team)];
const seen = viewOf(parts, mayRead).search("kafka retry");
check("a memory the reader may not read is never returned", seen.length > 0 && ids(seen).every(mayRead));
check("and changes no score: the same as one index without it", sameScores(seen, indexOf([...mine, ...team]).search("kafka retry")));
check("whereas searching the whole part and filtering after would let its words move the scores", !sameScores(seen, viewOf(parts).search("kafka retry", { filter: (r) => mayRead(r.id) })));
check("required tags with no query words and `filter` work through the view", viewOf(parts, mayRead).search(MiniSearch.wildcard, { filter: (r) => r.tags.length > 0 }).length === mine.length + team.length);
const before = JSON.stringify(parts.map((p) => p.toJSON()));
viewOf(parts, mayRead).search("kafka rep con");
check("a search through the view changes neither part", before === JSON.stringify(parts.map((p) => p.toJSON())));
parts[1].remove(team[0]);
parts[1].add(team[0]);
check("remove and add work on a part with its own id range", sameScores(viewOf(parts, mayRead).search("kafka retry"), seen));

// ---------------------------------------------------------------- cost at the limits

if (args.includes("--bench")) {
  section("cost at the limits (20,000 project and 5,000 personal memories, about 150 words of body, no resources)");
  const rnd = random(7);
  const project = corpus("j", 20000, rnd, 150);
  const person = corpus("p", 5000, rnd, 150);
  let start = performance.now();
  const parts = [partOf(1, person), partOf(2, project)];
  console.log(`  build of both parts: ${Math.round(performance.now() - start)} ms`);
  const one = indexOf([...person, ...project]);
  const median = (run) => {
    const times = Array.from({ length: 5 }, () => {
      start = performance.now();
      run();
      return performance.now() - start;
    }).sort((a, b) => a - b);
    return `${Math.round(times[2])} ms`;
  };
  for (const [label, query] of [
    ["one rare word", "w369x"],
    ["one common word", "server"],
    ["a prefix that reaches many words", "w10 w30"],
    ["12 common words", VOCAB.slice(0, 12).join(" ")],
  ]) {
    console.log(`  ${label.padEnd(34)}one index ${median(() => one.search(query)).padEnd(9)}view of two parts ${median(() => viewOf(parts).search(query))}`);
  }
  console.log(`  of which building the view's id maps and totals: ${median(() => viewOf(parts))}`);
}

console.log(`\n${failures ? "FAILED" : "PASSED"}: ${passes} checks held, ${failures} failed (minisearch ${manifest.version})`);
process.exit(failures ? 1 : 0);
