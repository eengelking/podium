#!/usr/bin/env node
// Prove what the brain's search needs (#1387, DECISIONS 81): what MiniSearch gives and lacks, and that the ranking of
// scripts/brain-ranking.mjs over its exported SearchableMap does what SPEC 13.4 asks, including the merge of the project part and
// the person part. The library is not a dependency of this repository yet (#1399 adds it), so the script is given the folder of
// an installed copy.
// Usage: node scripts/minisearch-check.mjs <install folder>
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { byId, CAP, chooseWords, expansions, FLOOR, K, libraryOptions, loadLibrary, MAX_EXPANSIONS, memory, Part, PREFIX_WEIGHT, search, seeded, STREAMS, tokenize } from "./brain-ranking.mjs";

const HELP = `Usage: node scripts/minisearch-check.mjs <install folder>
Checks an installed copy of MiniSearch and the ranking built on its SearchableMap against what SPEC 13.4 needs, and compares four
ways of merging two index parts into one order. <install folder> is a folder that holds node_modules/minisearch. Make one in a new,
empty folder outside the repository:
  npm install --prefix <install folder> --ignore-scripts minisearch@7.2.0
Time and memory are measured by scripts/brain-ranking-bench.mjs.
Exit code 0 when every check holds, 1 when one fails (each is listed), 2 on a bad call.`;

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(HELP);
  process.exit(0);
}
const library = args.length === 1 ? loadLibrary(args[0]) : null;
if (!library) {
  console.error(args.length === 1 ? "no node_modules/minisearch in the given folder" : "give exactly one folder");
  console.error(HELP);
  process.exit(2);
}
const { root, MiniSearch, SearchableMap } = library;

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
const scores = (results) => new Map(results.map((r) => [r.id, r.score]));
const sameScores = (a, b) => {
  const left = scores(a);
  const right = scores(b);
  return left.size === right.size && [...left].every(([id, score]) => right.has(id) && near(score, right.get(id)));
};
const ids = (results) => results.map((r) => r.id);
const idSet = (results) => ids(results).sort(byId).join();

/** SPEC 13.4's order over a relevance: weight, superseded halving, then most recently changed, then id. */
const weightFactor = (w) => 1 + 0.5 * Math.tanh(w / 10);
const faded = (w, at, now, halfLife = 90) => w * 0.5 ** ((now - at) / halfLife);
function ordered(results, at = 0, known = new Map()) {
  return results
    .map((r) => {
      const m = known.get(r.id) ?? {};
      return { id: r.id, changed: r.changed, score: r.score * weightFactor(faded(m.weight ?? 0, m.weightAt ?? at, at)) * (m.superseded ? 0.5 : 1) };
    })
    .sort((a, b) => b.score - a.score || b.changed - a.changed || byId(a.id, b.id));
}

const partOf = (memories) => {
  const part = new Part(SearchableMap);
  for (const m of memories) part.add(m);
  return part;
};
const find = (memories, query, options) => ordered(search([partOf(memories)], query, options));
const classOf = (memories, options = libraryOptions()) => {
  const index = new MiniSearch(options);
  index.addAll(memories);
  return index;
};
const filler = Array.from({ length: 20 }, (_, i) => memory(`f${i}`, { name: `filler ${i}`, body: `plain words number ${i}` }));
const nameAndBody = [memory("inName", { name: "kafka notes", body: "alpha beta" }), memory("inBody", { name: "alpha beta", body: "kafka notes" }), ...filler];
// A word in most names and almost no body.
const commonInNames = [
  memory("inName", { name: "deploy notes", body: "alpha beta" }),
  memory("inBody", { name: "alpha beta", body: "deploy notes" }),
  ...Array.from({ length: 200 }, (_, i) => memory(`n${i}`, { name: i < 150 ? `deploy ${i}` : `filler ${i}`, body: `plain words ${i}` })),
];
const prefixed = "abcdefghijkl".split("").map((letter) => `deploy${letter}`);
const stuffedWords = [memory("inName", { name: "deploy notes", body: "alpha" }), memory("stuffed", { name: "alpha", body: prefixed.join(" ") }), ...filler];

// ---------------------------------------------------------------- the package

const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const filesUnder = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)]));
const files = filesUnder(root);
const sizeOf = (file) => {
  const bytes = readFileSync(join(root, file));
  return `${bytes.length} bytes, ${gzipSync(bytes, { level: 9 }).length} gzipped`;
};
section("package");
console.log(`  minisearch ${manifest.version}, Node ${process.version}`);
console.log(`  installed: ${files.length} files, ${files.reduce((n, f) => n + statSync(f).size, 0)} bytes`);
console.log(`  dist/es/index.js: ${sizeOf("dist/es/index.js")} (not minified)`);
console.log(`  dist/es/SearchableMap.js: ${sizeOf("dist/es/SearchableMap.js")} (not minified)`);
check("license is MIT", manifest.license === "MIT", manifest.license);
check("no runtime dependency", Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies }).length === 0);
check("SearchableMap is a declared export of the package", Boolean(manifest.exports["./SearchableMap"]) && typeof SearchableMap === "function");

// ---------------------------------------------------------------- the MiniSearch class

section("the MiniSearch class: what it does");
// BM25+: idf * (d + tf*(k+1) / (tf + k*(1 - b + b*len/avg))), idf = ln(1 + (N - n + 0.5)/(n + 0.5)).
const idf = (n, N) => Math.log(1 + (N - n + 0.5) / (n + 0.5));
const bm25 = (tf, len, avg, b) => FLOOR + (tf * (K + 1)) / (tf + K * (1 - b + (b * len) / avg));
const formulaMemories = [memory("a", { body: "kafka kafka lag alert" }), memory("b", { body: "other words here" }), memory("c", { body: "more other words here now" })];
const classic = classOf(formulaMemories).search("kafka")[0].score;
check("it ranks by BM25+ (k 1.2, b 0.7, d 0.5), counting a field's length in distinct words", near(classic, idf(1, 3) * bm25(2, 3, 11 / 3, 0.7)), f3(classic));
const classNameBody = classOf(nameAndBody);
const boostOne = scores(classNameBody.search("kafka", { boost: { name: 1, body: 1 } }));
check("a field boost multiplies that field's score", near(scores(classNameBody.search("kafka", { boost: { name: 3, body: 1 } })).get("inName"), 3 * boostOne.get("inName")));
check("it matches prefixes from a rule counted in code points", classOf([memory("a", { body: "deployment" })]).search("dep").length === 1 && classOf([memory("a", { body: "deployment" })]).search("de").length === 0);
check("it takes a custom tokenizer for documents and queries", ids(classOf([memory("t", { name: "Ｄｅｐｌｏｙ_Ｓｔｅｐｓ" })]).search("DEPLOY, steps!")).join() === "t");
const victim = memory("victim", { name: "kafka secretword", body: "kafka kafka hidden phrase of many more words than the rest have" });
const base = Array.from({ length: 30 }, (_, i) => memory(`m${i}`, { name: `memory ${i}`, body: `kafka words ${"extra ".repeat(i % 3)}item${i}` }));
const removed = classOf([base[0], victim, ...base.slice(1)]);
removed.remove(victim);
check("remove(original) leaves the scores of an index that never held it", sameScores(removed.search("kafka"), classOf(base).search("kafka")));

section("the MiniSearch class: why its ranking is not used");
const warned = [];
const corrupt = classOf([base[0], victim], { ...libraryOptions(), logger: (level, message) => warned.push(message) });
corrupt.remove({ ...victim, body: "not what was indexed" });
check("remove() needs the text exactly as indexed, or it warns and corrupts the index", warned.length > 0 && corrupt.termCount > classOf([base[0]]).termCount);
const discarded = classOf([base[0], victim, ...base.slice(1)], { ...libraryOptions(), autoVacuum: false });
discarded.discard("victim");
const afterDiscard = discarded.search("kafka");
const lowest = Math.min(...afterDiscard.map((r) => r.score));
check("after discard() the next search still counts the removed text, and can score below zero", !sameScores(afterDiscard, classOf(base).search("kafka")) && lowest < 0, f3(lowest));
const perField = scores(classOf(commonInNames).search("deploy"));
check("rarity is per field: a word common in names and rare in bodies ranks the body match first", perField.get("inBody") > perField.get("inName"), `body ${f3(perField.get("inBody"))}, name ${f3(perField.get("inName"))}`);
const summed = scores(classOf(stuffedWords).search("deploy"));
check("every word a prefix reaches adds its own score: twelve stuffed in a body beat a name match", summed.get("stuffed") > summed.get("inName"), `stuffed ${f3(summed.get("stuffed"))}, name ${f3(summed.get("inName"))}`);
const smallScore = classOf([memory("twin", { name: "nginx" }), memory("o", { name: "other" })]).search("nginx")[0].score;
const largeScore = classOf([memory("twin", { name: "nginx" }), ...filler]).search("nginx")[0].score;
check("an index cannot take another's statistics: the same memory scores differently in two indexes", !near(smallScore, largeScore), `${f3(smallScore)} and ${f3(largeScore)}`);

// ---------------------------------------------------------------- SearchableMap

section("SearchableMap: stored words by prefix");
const rnd = seeded(11);
const letters = ["a", "b", "ab", "de", "ploy", "é", "𐐨", "1", "̣"];
const randomWord = () => Array.from({ length: 1 + Math.floor(rnd() * 5) }, () => letters[Math.floor(rnd() * letters.length)]).join("");
const radix = new SearchableMap();
const plain = new Set();
for (let i = 0; i < 4000; i += 1) {
  const word = randomWord();
  radix.set(word, word);
  plain.add(word);
}
for (const word of [...plain].filter((_, i) => i % 3 === 0)) {
  radix.delete(word);
  plain.delete(word);
}
const prefixes = [...plain].slice(0, 300).flatMap((word) => [word, word.slice(0, -1), `${word}a`]).filter(Boolean);
const agrees = (prefix) => [...radix.atPrefix(prefix)].map(([word]) => word).sort(byId).join() === [...plain].filter((word) => word.startsWith(prefix)).sort(byId).join();
check("set, delete and atPrefix agree with a plain set, after deletions", radix.size === plain.size && prefixes.every(agrees), `${plain.size} words, ${prefixes.length} prefixes`);

// ---------------------------------------------------------------- the ranking: tokenizer, formula, prefix

section("the ranking: tokenizer");
check("NFKC folds full-width letters and ligatures", tokenize("ＤＥＰＬＯＹ ﬁle").join() === "deploy,file");
check("splits on punctuation, underscore, hyphen, apostrophe, symbols and emoji", tokenize("a_b-c'd.e/f+g🚀h=i").join() === "a,b,c,d,e,f,g,h,i");
check("digits stay in the word", tokenize("http2 v1.8").join() === "http2,v1,8");
check("a combining mark stays inside the word", tokenize("q̣̇uick हिन्दी").length === 2, tokenize("q̣̇uick हिन्दी").join(" | "));
const astral = tokenize("𐐨".repeat(50))[0];
check("cut at 40 code points, not 40 UTF-16 units", [...astral].length === 40 && astral.length === 80);
check("a query word over 40 characters is cut the same way and matches", find([memory("t", { body: "x".repeat(60) })], "x".repeat(55)).length === 1);
check("each tag in a list is indexed word by word", find([memory("a", { tags: ["db-schema", "ci"] })], "schema").length === 1);

section("the ranking: BM25 with weighted fields");
const value = find(formulaMemories, "kafka")[0].score;
// Stream 2 is the body. Its length is every word, and one rarity covers all fields.
check("score = rarity x field weight x BM25+ of that field", near(value, idf(1, 3) * 1 * bm25(2, 4, 4, 0.7)), f3(value));
const oneEach = STREAMS.flatMap(({ fields }) => fields).map((field) => memory(field, { [field]: "kafka" }));
const byField = find(oneEach, "kafka");
check("name = tags above description = resource names above body above resource content", ids(byField).join() === "name,tags,description,resourceNames,body,resourceContent", byField.map((r) => `${r.id} ${f3(r.score)}`).join(", "));
const twoWords = scores(find(formulaMemories, "kafka lag"));
check("a query's score is the sum over its words, with no bonus for matching more of them", near(twoWords.get("a"), find(formulaMemories, "kafka")[0].score + find(formulaMemories, "lag")[0].score));
check("a repeated query word counts once", sameScores(find(formulaMemories, "kafka kafka KAFKA"), find(formulaMemories, "kafka")));
// Word i is held by i + 1 memories, so the last of thirteen is the commonest.
const numbered = Array.from({ length: 30 }, (_, m) => memory(`h${m}`, { body: Array.from({ length: 13 }, (_, i) => (m <= i ? `word${i}x` : "")).join(" ") }));
const prompt = `the ${Array.from({ length: 13 }, (_, i) => `word${12 - i}x`).join(" ")} the nowhere word0x`;
const everyone = numbered.map((m) => ({ ...m, description: "the" }));
const chosen = chooseWords([partOf(everyone)], prompt);
check("from a long prompt the 12 words the fewest memories hold are used, rarest first", chosen.join() === Array.from({ length: 12 }, (_, i) => `word${i}x`).join(), chosen.slice(0, 3).join(" "));
check("from a long prompt a word most memories hold is dropped, and so are repeats and words nothing matches", !chosen.includes("the") && !chosen.includes("nowhere") && new Set(chosen).size === chosen.length);
// A project's own name, in most of its memories: a query that fits drops no word.
const named4 = partOf([...Array.from({ length: 8 }, (_, i) => memory(`own${i}`, { name: "podium notes" })), memory("deploying", { name: "deploy steps" })]);
const short = search([named4], "podium deploy");
check("a query within the limit drops no word, however common: a project's own name still finds its memories", short.length === 9, `${short.length} of 9 found`);
const commonWords = Array.from({ length: 14 }, (_, i) => `shared${i}x`).join(" ");
const allCommon = partOf(Array.from({ length: 5 }, (_, i) => memory(`c${i}`, { body: commonWords })));
check("a long query whose words are all common still searches 12 of them", chooseWords([allCommon], commonWords).length === 12 && search([allCommon], commonWords).length === 5);
check("a query whose words match nothing finds nothing", search([partOf(everyone)], "nowhere").length === 0);
const repeats = find([memory("many", { body: "kafka ".repeat(CAP) }), memory("more", { body: "kafka ".repeat(CAP * 3) }), ...filler], "kafka");
check("a word's count stops at 127 in a field, and its score below weight x (k+1+d)", repeats.every((r) => r.score < idf(2, 22) * 1 * (FLOOR + K + 1)) && repeats.length === 2);
// What the library's quality multiplier (score x words matched) would do to the same scores.
const mixed = [memory("named", { name: "vault", body: "alpha" }), memory("mentions", { name: "alpha", body: "vault token" }), ...filler];
const mixedScores = scores(find(mixed, "vault token"));
check(
  "without that bonus a memory named for one word stays above a body that mentions two; with it, it would not",
  mixedScores.get("named") > mixedScores.get("mentions") && 2 * mixedScores.get("mentions") > mixedScores.get("named"),
  `named ${f3(mixedScores.get("named"))}, mentions ${f3(mixedScores.get("mentions"))}`,
);

section("the ranking: prefix matching");
const pre = [memory("long", { body: "deployment" }), memory("short", { body: "de" }), memory("astral", { body: "𐐨𐐩𐐪𐐫" })];
check("2 characters match only the exact word", ids(find(pre, "de")).join() === "short");
check("3 characters match as a prefix", ids(find(pre, "dep")).join() === "long");
check("the length is counted in code points", find(pre, "𐐨𐐩").length === 0 && find(pre, "𐐨𐐩𐐪").length === 1);
const exactness = find([memory("exact", { body: "deploy alpha" }), memory("prefix", { body: "deployment alpha" })], "deploy");
check("in the same field, an exact word outranks a longer word it begins", ids(exactness)[0] === "exact" && near(exactness[1].score, PREFIX_WEIGHT * exactness[0].score));
const one = [memory("one", { body: `${prefixed[0]} ${"pad ".repeat(11)}` }), memory("twelve", { body: prefixed.join(" ") }), ...filler];
const counted = scores(find(one, "deploy"));
check("only the best matching stored word counts: twelve score the same as one", near(counted.get("one"), counted.get("twelve")));
const stuffed = scores(find(stuffedWords, "deploy"));
check("so twelve words stuffed in a body stay below a name match", stuffed.get("inName") > stuffed.get("stuffed"), `name ${f3(stuffed.get("inName"))}, stuffed ${f3(stuffed.get("stuffed"))}`);
// 100 longer words; the i-th is held by 100 - i memories, so the last ones are the rarest.
const many = Array.from({ length: 100 }, (_, m) => memory(`x${m}`, { body: Array.from({ length: 100 - m }, (_, i) => `term${i}x`).join(" ") }));
const capped = partOf([...many, memory("exactly", { body: "term" })]);
const kept = expansions([capped], "term");
check(`a query word stands for itself and at most ${MAX_EXPANSIONS} longer words, the commonest`, kept.size === MAX_EXPANSIONS + 1 && kept.has("term") && kept.has("term0x") && !kept.has("term99x"), `${kept.size} of ${expansions([capped], "term", Infinity).size}`);

// ---------------------------------------------------------------- name over body

section("the ranking: a name match beats a body match of the same word");
// The guarantee is arithmetic: the least a name or tag match is worth is above the most body and resource content can be worth.
const [named, , body, content] = STREAMS;
const least = named.weight * (FLOOR + 1);
const most = (body.weight + content.weight) * (FLOOR + K + 1);
check("the weights keep it so: least name match above the most body plus resource content can reach", named.b === 0 && least > most, `${f3(least)} > ${f3(most)}`);
const beats = (label, memories, query) => {
  const s = scores(find(memories, query));
  check(label, s.get("inName") > s.get("inBody"), `name ${f3(s.get("inName"))}, body ${f3(s.get("inBody"))}`);
};
beats("an ordinary pair", nameAndBody, "kafka");
beats("the word common in names and rare in bodies", commonInNames, "deploy");
const longFiller = Array.from({ length: 50 }, (_, i) => memory(`l${i}`, { name: "a", description: "b", body: "pad ".repeat(2000) }));
const worstName = memory("inName", { name: `kafka ${"pad ".repeat(250)}` });
beats(
  "the worst case: a very long name against a one-word body and resource content stuffed with the word, among long bodies",
  [worstName, memory("inBody", { body: "kafka ".repeat(1500), resourceContent: "kafka ".repeat(9000) }), ...longFiller],
  "kafka",
);
beats("a match in tags the same way", [memory("inName", { tags: ["kafka"] }), memory("inBody", { body: "kafka" }), ...filler], "kafka");
beats("a stuffed body of words the query only begins, against a name holding the query word", [memory("inName", { name: "deploy" }), memory("inBody", { body: prefixed.join(" ").repeat(50), resourceContent: prefixed.join(" ") }), ...filler], "deploy");
beats("a name and a body that both only begin with the query word", [memory("inName", { name: "deployment" }), memory("inBody", { body: "deployment ".repeat(500) }), ...filler], "deploy");

/** Random corpora: one memory holds the words in its name, one only in body and resource content, both at random lengths. */
function trial(seed) {
  const r = seeded(seed);
  const pick = (n) => Math.floor(r() * n);
  const words = ["alpha", "beta", "gamma"].slice(0, 1 + pick(3));
  const padding = (n) => Array.from({ length: n }, () => `p${pick(50)}`).join(" ");
  const repeat = (word) => Array.from({ length: 1 + pick(200) }, () => word).join(" ");
  const held = words.map(repeat).join(" ");
  const others = Array.from({ length: pick(60) }, (_, i) => {
    const word = words[pick(words.length)];
    return memory(`o${i}`, { name: r() < 0.5 ? word : padding(3), description: padding(pick(40)), body: r() < 0.5 ? word : padding(pick(400)) });
  });
  const inName = memory("inName", { name: `${words.join(" ")} ${padding(pick(100))}`, body: padding(pick(300)) });
  const inBody = memory("inBody", { name: padding(pick(4)), body: `${held} ${padding(pick(3) * pick(300))}`, resourceContent: pick(2) ? held : "" });
  const s = scores(find([inName, inBody, ...others], words.join(" ")));
  return s.get("inName") > s.get("inBody");
}
check("2,000 random corpora of one to three words: never the other way", Array.from({ length: 2000 }, (_, i) => trial(i + 1)).every(Boolean));

section("the ranking: what is not promised");
const prefixName = scores(find([memory("inName", { name: "deployment" }), memory("inBody", { body: "deploy ".repeat(20) }), ...filler], "deploy"));
check("a name that only begins with the query word can rank below a body holding the word itself", prefixName.get("inBody") > prefixName.get("inName"), `body ${f3(prefixName.get("inBody"))}, name ${f3(prefixName.get("inName"))}`);
const described = filler.map((m) => ({ ...m, description: "pad ".repeat(20) }));
const describing = scores(find([memory("inName", { name: "kafka" }), memory("inText", { description: "kafka ".repeat(20) }), ...described], "kafka"));
check("a description repeating the word can rank above a name holding it once", describing.get("inText") > describing.get("inName"), `description ${f3(describing.get("inText"))}, name ${f3(describing.get("inName"))}`);
const weighted = ordered(search([partOf(nameAndBody)], "kafka"), 0, new Map([["inName", { superseded: true }], ["inBody", { weight: 100 }]]));
check("weight and superseding come after relevance and can reverse it", ids(weighted)[0] === "inBody");

// ---------------------------------------------------------------- remove and replace

section("removing and replacing an entry");
const part = partOf([base[0], victim, ...base.slice(1)]);
part.remove("victim");
const fresh = partOf(base);
check("remove(id) needs no text and leaves exactly the scores of a part that never held it", JSON.stringify(ordered(search([part], "kafka"))) === JSON.stringify(ordered(search([fresh], "kafka"))));
check("the removed words are gone", search([part], "secretword").length === 0 && part.words.size === fresh.words.size, `${part.words.size} words`);
const edited = memory("m1", { name: "memory 1", body: "replacement text" });
part.remove("m1");
part.add(edited);
check("remove then add equals a fresh part of the new text", sameScores(search([part], "kafka replacement"), search([partOf([...base.filter((m) => m.id !== "m1"), edited])], "kafka replacement")));
for (const m of [...part.entries.keys()]) part.remove(m);
check("removing everything leaves nothing, its counters at zero", part.words.size === 0 && part.entries.size === 0 && part.totals.every((total) => total === 0));

// ---------------------------------------------------------------- filtering, weight, order, paging

section("filtering, required tags, weight and a total order");
const tagged = partOf([
  memory("a", { name: "kafka lag", tags: ["ops", "kafka"] }),
  memory("b", { name: "kafka lag", tags: ["ops"] }),
  memory("c", { name: "something else", tags: ["ops", "kafka"] }),
]);
const hasTags = (...wanted) => (entry) => wanted.every((tag) => entry.tags.includes(tag));
check("a filter keeps only memories with every required tag", idSet(search([tagged], "kafka", { filter: hasTags("ops", "kafka") })) === "a,c");
check("required tags work with no query words", idSet(search([tagged], "", { filter: hasTags("kafka") })) === "a,c");
check("a filter changes no score", near(scores(search([tagged], "lag", { filter: hasTags("kafka") })).get("a"), scores(search([tagged], "lag")).get("a")));
check("the weight factor stays between 0.5 and 1.5", weightFactor(1e6) <= 1.5 && weightFactor(-1e6) >= 0.5 && weightFactor(0) === 1);
const twins = Array.from({ length: 25 }, (_, i) => memory(`t${String(i).padStart(2, "0")}`, { name: "kafka lag", changed: i % 4 }));
const known = new Map(twins.map((m, i) => [m.id, { weight: (i % 3) * 4, weightAt: i % 5, superseded: i % 7 === 0 }]));
const forward = ordered(search([partOf(twins)], "kafka"), 10, known);
check("score, then changed, then id is one total order, however the part was built", ids(forward).join() === ids(ordered(search([partOf([...twins].reverse())], "kafka"), 10, known)).join());
const paged = [];
for (let cursor = null; ; ) {
  const after = (r) => !cursor || r.score < cursor.score || (r.score === cursor.score && (r.changed < cursor.changed || (r.changed === cursor.changed && r.id > cursor.id)));
  const page = ordered(search([partOf(twins)], "kafka"), 10, known).filter(after).slice(0, 10);
  if (!page.length) break;
  paged.push(...page);
  cursor = page.at(-1);
}
check("a cursor (query time, score, changed, id) returns every result once on an unchanged index", ids(paged).join() === ids(forward).join(), `${paged.length} of ${forward.length}`);

// ---------------------------------------------------------------- two parts, one order

const VOCAB = ["server", "test", "build", "config", "release", "branch", "database", "migration", "query", "index", "token", "session", "route", "page", "agent", "report", "container", "image", "volume", "port", "timeout", "retry", "cache", "lock", "queue", "stream", "socket", "header", "cookie", "login"].concat(
  Array.from({ length: 370 }, (_, i) => `w${i}x`),
);
function corpus(prefix, count, draw, bodyWords, topics = {}) {
  // Squaring the draw makes the first words much commoner than the last, as in real text.
  const words = (n) => Array.from({ length: n }, () => VOCAB[Math.floor(draw() ** 2 * VOCAB.length)]);
  return Array.from({ length: count }, (_, i) => {
    const m = memory(`${prefix}${i}`, {
      name: words(3 + Math.floor(draw() * 3)).join(" "),
      tags: words(2),
      description: words(8 + Math.floor(draw() * 8)).join(" "),
      body: words(Math.floor(bodyWords * (0.5 + draw()))).join(" "),
      changed: Math.floor(draw() * 1000),
    });
    for (const [word, share] of Object.entries(topics)) {
      if (draw() >= share) continue;
      m.body += ` ${word}`;
      if (draw() < 0.3) m.description += ` ${word}`;
      if (draw() < 0.1) m.name += ` ${word}`;
    }
    return m;
  });
}

const alone = (parts, query) => parts.map((p) => ordered(search([p], query)));
const MERGES = {
  "raw scores": (parts, query) => alone(parts, query).flat(),
  "per-part max normalization": (parts, query) => alone(parts, query).flatMap((found) => found.map((r) => ({ ...r, score: r.score / found[0].score }))),
  "rank fusion (RRF, k=60)": (parts, query) => alone(parts, query).flatMap((found) => found.map((r, rank) => ({ ...r, score: 1 / (60 + rank + 1) }))),
  "shared statistics": (parts, query) => search(parts, query),
};

section("merging the project part and the person part");
const TOPICS = ["kafka", "grafana", "vault", "terraform"];
const QUERIES = [...TOPICS, "kafka retry", "vault token", "grafana timeout", "terraform migration", "database migration", "session cookie", "rep release", "con"];
const shares = (list) => Object.fromEntries(TOPICS.map((t, i) => [t, list[i]]));
for (const [label, personCount, projectCount] of [
  ["small personal part (40) beside a large project part (3,000)", 40, 3000],
  ["large personal part (3,000) beside a small project part (40)", 3000, 40],
]) {
  const draw = seeded(1387);
  const personIsSmall = personCount < projectCount;
  const smallShares = shares([0.2, 0.15, 0.2, 0.1]);
  const largeShares = shares([0.01, 0.005, 0.02, 0.01]);
  const person = corpus("p", personCount, draw, 80, personIsSmall ? smallShares : largeShares);
  const project = corpus("j", projectCount, draw, 160, personIsSmall ? largeShares : smallShares);
  // Planted: a name match in each part, a body match in each part, and the same memory in both.
  const plant = (id, fields) => memory(id, { description: "planted entry for the check", ...fields });
  const planted = (side) => [
    plant(`${side}-name`, { name: "zookeeper quorum", body: "steps for the cluster when a node is lost" }),
    plant(`${side}-body`, { name: "cluster steps", body: "steps for the zookeeper quorum when a node is lost" }),
    plant(`${side}-twin`, { name: "nginx reload", body: "reload without dropping a connection" }),
  ];
  // "zookeeper" and "nginx" are also spread through the smaller part, so the two parts see them as differently rare. "haproxy" is in
  // most names of the smaller part and almost none of the larger, like a project's own name. "certbot" and "varnish" each have a name
  // match in one part and only a body match in the other.
  const small = personIsSmall ? person : project;
  const large = personIsSmall ? project : person;
  const [big, little] = personIsSmall ? ["project", "person"] : ["person", "project"];
  for (const m of small.slice(0, 12)) m.body += " zookeeper nginx";
  for (const m of small.slice(0, 32)) {
    m.name += " haproxy";
    m.body += " haproxy";
  }
  const lone = (id, word, field) => plant(id, field === "name" ? { name: `${word} limits`, body: "what to raise first" } : { name: "limits to raise", body: `raise the ${word} first` });
  small.push(lone(`${little}-haproxy`, "haproxy", "name"), lone(`${little}-certbot`, "certbot", "body"), lone(`${little}-varnish`, "varnish", "name"));
  large.push(lone(`${big}-haproxy`, "haproxy", "body"), lone(`${big}-certbot`, "certbot", "name"), lone(`${big}-varnish`, "varnish", "body"));
  const personal = partOf([...person, ...planted("person")]);
  const shared = partOf([...project, ...planted("project")]);
  const union = partOf([...person, ...planted("person"), ...project, ...planted("project")]);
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
    const run = (query) => ordered(merge([personal, shared], query));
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
      const truth = ids(ordered(search([union], query))).slice(0, 10);
      overlap += truth.filter((id) => top.includes(id)).length;
      wanted += truth.length;
      fromBig += top.filter((id) => personal.entries.has(id) === (big === "person")).length;
    }
    table[name] = { held, twinRatio, overlap: overlap / wanted };
    const count = `${held.filter(Boolean).length} of ${pairs.length}`;
    const cells = [name.padEnd(28), count.padEnd(24), `x${f3(twinRatio)}`.padEnd(17), `${Math.round((100 * overlap) / wanted)}%`.padEnd(30), `${Math.round((100 * fromBig) / wanted)}%`];
    console.log(`  ${cells.join("")}`);
  }
  const s = table["shared statistics"];
  check("shared statistics: a name match beats a body match of the same word, across parts", s.held.every(Boolean));
  check("shared statistics: the same memory in both parts scores the same", s.twinRatio === 1);
  const every = QUERIES.concat("zookeeper", "nginx", "haproxy", "certbot", "w30");
  const matchesOne = (q) => {
    const truth = search([union], q);
    // A query that finds nothing would compare two empty lists and prove nothing.
    return truth.length > 0 && sameScores(search([personal, shared], q), truth);
  };
  check("shared statistics: every query gives the results and scores of one index over both parts", every.every(matchesOne));
  for (const other of ["raw scores", "per-part max normalization", "rank fusion (RRF, k=60)"]) {
    check(`${other}: does not give the order of one index`, table[other].overlap < 1);
  }
  check("raw scores: the same memory scores differently in the two parts", !near(table["raw scores"].twinRatio, 1), `x${f3(table["raw scores"].twinRatio)}`);
}

section("parts cut along the access boundaries of SPEC 13.3");
// A member's search in project "api" reads the project's part, their own memories of "api" and their Global ones. Nothing else.
const team = corpus("team", 100, seeded(3), 120, { kafka: 0.05 });
const mine = corpus("mine", 50, seeded(1), 60, { kafka: 0.2 });
const global = corpus("global", 30, seeded(4), 60, { kafka: 0.1 });
const otherProject = corpus("elsewhere", 200, seeded(2), 300, { kafka: 0.9 });
const otherPerson = corpus("theirs", 50, seeded(5), 300, { kafka: 0.9 });
const index = { project: partOf(team), here: partOf(mine), global: partOf(global), elsewhere: partOf(otherProject), theirs: partOf(otherPerson) };
const member = [index.project, index.here, index.global];
const asMember = () => search(member, "kafka retry");
const seen = asMember();
const oneOf = (memories) => search([partOf(memories)], "kafka retry");
check("a member's search equals one index over the project's, their own of that project and their Global memories", seen.length > 0 && sameScores(seen, oneOf([...team, ...mine, ...global])));
check("their memories of another project and another person's are in no part it reads", !seen.some((r) => r.id.startsWith("elsewhere") || r.id.startsWith("theirs")));
index.elsewhere.add(memory("late", { body: "kafka retry" }));
index.theirs.remove("theirs0");
check("so a change to those moves no score", JSON.stringify(asMember()) === JSON.stringify(seen));
check("a person who is not a member, or has stopped being one, reads no project part", sameScores(search([index.here, index.global], "kafka retry"), oneOf([...mine, ...global])));
check("a directory with no project reads only the Global part", sameScores(search([index.global], "kafka retry"), oneOf(global)));
// Hidden (3 flags) and trashed are state changes: the memory leaves its part, and returns on clear or restore.
const hidden = team.find((m) => m.body.includes("kafka"));
index.project.remove(hidden.id);
check("a hidden or trashed memory leaves its part: it is not returned and moves no score", sameScores(asMember(), oneOf([...team.filter((m) => m !== hidden), ...mine, ...global])));
index.project.add(hidden);
check("and clearing or restoring it gives the scores back", sameScores(asMember(), seen));
// What a session rejected, and the searcher's own choices, are readable memories: a filter, with the statistics unchanged.
const rejected = seen[0].id;
const without = search(member, "kafka retry", { filter: (entry) => entry.id !== rejected });
check("a memory the session rejected is filtered out and changes no other score", without.length === seen.length - 1 && without.every((r) => r.score === scores(seen).get(r.id)));
check("with no query words, only the memories of the parts read", search(member, "").length === team.length + mine.length + global.length);
check("a project changed or a memory moved is a remove from one part and an add to another", (index.here.remove(mine[0].id), index.global.add(mine[0]), sameScores(asMember(), seen)));

// The console's search is one person's, over all their projects: here 20 they are a member of, one they are not (their own memories
// of it only) and their Global part. Each project has a different size and shares of the word.
const projects = Array.from({ length: 20 }, (_, p) => ({
  project: corpus(`proj${p}-`, 5 + p * 7, seeded(100 + p), 60 + p * 5, { kafka: p / 25 }),
  own: corpus(`own${p}-`, 1 + (p % 4), seeded(200 + p), 60, { kafka: 0.5 }),
}));
const left = { project: corpus("leftteam-", 80, seeded(6), 200, { kafka: 0.9 }), own: corpus("leftown-", 3, seeded(7), 60, { kafka: 0.5 }) };
const everywhere = [...projects.flatMap((p) => [partOf(p.project), partOf(p.own)]), partOf(left.own), partOf(global)];
const readable = [...projects.flatMap((p) => [...p.project, ...p.own]), ...left.own, ...global];
for (const query of ["kafka retry", "kaf", "server database queue"]) {
  const across = search(everywhere, query);
  check(
    `a search across ${everywhere.length} parts equals one index over exactly what it may return [${query}]`,
    across.length > 0 && sameScores(across, search([partOf(readable)], query)) && !across.some((r) => r.id.startsWith("leftteam-")),
    `${across.length} found`,
  );
}

console.log(`\n${failures ? "FAILED" : "PASSED"}: ${passes} checks held, ${failures} failed (minisearch ${manifest.version})`);
process.exit(failures ? 1 : 0);
