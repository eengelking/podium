// An Admin never reads a person's content in silence (#1080, PROJECT.md "Read This Too", DECISIONS 62). `adminReads.registry.ts` lists every call a route makes that
// returns a person's content and what an Admin who makes it gets. This test scans the route files against it, in the style of `storage/neutral.test.ts`:
// a call that is not listed, a store method that returns text and is not listed, and a listed entry that is no longer true all fail the run.
// A method returns text when its return type declares a content field, or holds, extends or picks from a type that does (#1389). The scan reads
// declared return types only: a method with an inferred one, a function-typed property and an answer built inline in a handler are not seen.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from '@typescript/typescript6';
import { ADMIN_READS, NOT_A_READ, NOT_CONTENT, type AdminReadEntry } from './adminReads.registry.js';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DECISIONS = path.join(SRC, '..', '..', 'docs', 'decisions');
/** The row and wire types the server shares with the reporters: a method of the server can return one. */
const PLUGIN_CORE = path.join(SRC, '..', '..', 'plugin', 'core');
/**
 * The fields that carry what a person wrote or received. A row type that declares one that can hold text is a row of content.
 * The second line is the brain's (SPEC 13.2, 13.6, 13.9): a memory, its resources and versions, and a proposal.
 */
const CONTENT_FIELDS = new Set([
  'text', 'prompt', 'answer', 'input', 'question', 'plan',
  'body', 'description', 'tags', 'content', 'resources', 'change', 'reason', 'note',
]);
/** A row of a person's memory queries, told by its name, whatever its fields are called (SPEC 13.13). Only an `owner-only` entry covers it. */
const MEMORY_QUERY = /^(?=.*(Memory|Brain))(?=.*Quer(y|ies))/;
function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : sourceFiles(p);
    return p.endsWith('.ts') && !p.endsWith('.test.ts') && !p.endsWith('.d.ts') ? [p] : [];
  });
}

const parse = (file: string): ts.SourceFile => ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
const rel = (file: string): string => path.relative(SRC, file).split(path.sep).join('/');
const read = (relative: string): string => fs.readFileSync(path.join(SRC, relative), 'utf8');

/** A file that mounts routes: it imports from express and registers a path with `get`, `post`, `put`, `patch` or `delete` on anything, whatever the router is called. */
const ROUTE_FILES = sourceFiles(SRC).filter((f) => {
  const text = fs.readFileSync(f, 'utf8');
  return /from 'express'/.test(text) && /\.(get|post|put|patch|delete)\(\s*['`/]/.test(text);
});

/** The callee of every call in a file, as written, with call parentheses and non-null marks dropped: `fleet.peers.messages.conversation`, `channels.page`. */
function callees(sf: ts.SourceFile): { text: string; line: number }[] {
  const out: { text: string; line: number }[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && (ts.isPropertyAccessExpression(n.expression) || ts.isIdentifier(n.expression))) {
      const text = n.expression.getText().replace(/\(\)/g, '').replace(/!/g, '').replace(/\?\./g, '.');
      out.push({ text, line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1 });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

/** Whether a callee ends with a registered call at a segment boundary: `messages.conversation` matches `fleet.peers.messages.conversation`, not `xmessages.conversation`. */
const endsWith = (callee: string, call: string): boolean => callee === call || callee.endsWith(`.${call}`);

type Declaration = ts.InterfaceDeclaration | ts.TypeAliasDeclaration;
interface Registry {
  reads: readonly AdminReadEntry[];
  notARead: Record<string, string>;
  notContent: Record<string, string>;
}
const REGISTRY: Registry = { reads: ADMIN_READS, notARead: NOT_A_READ, notContent: NOT_CONTENT };

const NO_TEXT = new Set([ts.SyntaxKind.NumberKeyword, ts.SyntaxKind.BooleanKeyword, ts.SyntaxKind.BigIntKeyword, ts.SyntaxKind.UndefinedKeyword, ts.SyntaxKind.NeverKeyword]);

function declarations(files: ts.SourceFile[]): Declaration[] {
  const out: Declaration[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) out.push(n);
    ts.forEachChild(n, visit);
  };
  for (const sf of files) visit(sf);
  return out;
}

/** Whether a type can hold no free text: a number, a flag, a fixed set of words, a function, or a union or alias of only those. */
function noText(t: ts.TypeNode, aliases: Map<string, ts.TypeNode[]>, seen = new Set<string>()): boolean {
  if (NO_TEXT.has(t.kind) || ts.isLiteralTypeNode(t) || ts.isFunctionTypeNode(t)) return true;
  if (ts.isParenthesizedTypeNode(t)) return noText(t.type, aliases, seen);
  if (ts.isUnionTypeNode(t)) return t.types.every((x) => noText(x, aliases, seen));
  if (!ts.isTypeReferenceNode(t)) return false;
  const name = t.typeName.getText();
  const found = aliases.get(name);
  if (!found || seen.has(name)) return false;
  seen.add(name);
  return found.every((x) => noText(x, aliases, seen));
}

/** The content fields a type's data holds that can hold text, at any depth. A method's parameters are not data it holds. */
function textFields(n: ts.Node, aliases: Map<string, ts.TypeNode[]>): string[] {
  const out: string[] = [];
  const walk = (m: ts.Node): void => {
    if (m !== n && (ts.isMethodSignature(m) || ts.isFunctionTypeNode(m))) return;
    if (ts.isPropertySignature(m) && m.type && CONTENT_FIELDS.has(m.name.getText()) && !noText(m.type, aliases)) out.push(m.name.getText());
    ts.forEachChild(m, walk);
  };
  walk(n);
  return out;
}

/** Every alias by its name. Two files may give one name to two types, so a name keeps them all. */
function aliasesOf(decls: Declaration[]): Map<string, ts.TypeNode[]> {
  const out = new Map<string, ts.TypeNode[]>();
  for (const d of decls) if (ts.isTypeAliasDeclaration(d)) out.set(d.name.text, [...(out.get(d.name.text) ?? []), d.type]);
  return out;
}

/** The type names a node's data refers to. A method or a function in it hands out a value when called, which the method scan reads itself. */
function references(n: ts.Node): string[] {
  const out: string[] = [];
  const walk = (m: ts.Node): void => {
    if (ts.isMethodSignature(m) || ts.isFunctionTypeNode(m)) return;
    if (ts.isTypeReferenceNode(m)) out.push(m.typeName.getText().split('.').pop()!);
    if (ts.isExpressionWithTypeArguments(m)) out.push(m.expression.getText().split('.').pop()!);
    ts.forEachChild(m, walk);
  };
  ts.forEachChild(n, walk);
  return out;
}

/** Adds every declaration that holds, extends or picks from a named row, and every one that holds such a declaration. */
function withHolders(rows: Set<string>, decls: Declaration[]): Set<string> {
  for (let more = true; more; ) {
    more = false;
    for (const d of decls) {
      if (rows.has(d.name.text) || !references(d).some((r) => rows.has(r))) continue;
      rows.add(d.name.text);
      more = true;
    }
  }
  return rows;
}

/**
 * The content rows the sources declare, and each method of `methods` that returns one and is covered by no entry.
 * `shared` is declarations only. A row of memory queries is covered by `owner-only` entries and by nothing else.
 */
function scan(methods: ts.SourceFile[], shared: ts.SourceFile[] = [], registry: Registry = REGISTRY): { rows: Set<string>; offenders: string[] } {
  const decls = declarations([...methods, ...shared]);
  const aliases = aliasesOf(decls);
  const isRow = (d: Declaration): boolean => textFields(d, aliases).some((f) => !(`${d.name.text}.${f}` in registry.notContent));
  const queries = withHolders(new Set(decls.map((d) => d.name.text).filter((n) => MEMORY_QUERY.test(n))), decls);
  const rows = withHolders(new Set([...queries, ...decls.filter(isRow).map((d) => d.name.text)]), decls);
  const covered = new Set<string>([...registry.reads.flatMap((e) => [e.call.split('.').pop()!, ...(e.covers ?? [])]), ...Object.keys(registry.notARead)]);
  const ownerOnlyCovers = (name: string): boolean => {
    const entries = registry.reads.filter((e) => e.call.split('.').pop() === name || e.covers?.includes(name));
    return entries.length > 0 && entries.every((e) => e.notice === 'owner-only');
  };
  const offenders: string[] = [];
  for (const sf of methods.filter((f) => !/(^|\/)storage\/(sqlite|postgres|mariadb)\//.test(rel(f.fileName)))) {
    const visit = (n: ts.Node): void => {
      // A private method cannot be called from a route, so it cannot be a read of its own.
      const isPrivate = ts.isMethodDeclaration(n) && !!n.modifiers?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword);
      if ((ts.isMethodSignature(n) || ts.isMethodDeclaration(n)) && n.type && !isPrivate) {
        const t = n.type.getText();
        const names = (set: Set<string>): boolean => [...set].some((r) => new RegExp(`\\b${r}\\b`).test(t));
        const name = n.name.getText();
        const where = `${rel(sf.fileName)}: ${name}`;
        if (names(queries)) {
          if (!ownerOnlyCovers(name)) offenders.push(`${where} returns memory queries and needs an owner-only entry in adminReads.registry.ts`);
        } else if ((names(rows) || textFields(n.type, aliases).length > 0) && !covered.has(name)) offenders.push(`${where} returns a row of content and has no entry in adminReads.registry.ts`);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return { rows, offenders: [...new Set(offenders)] };
}

describe('the Admin read registry (#1080)', () => {
  it('finds the route files it guards', () => {
    const names = ROUTE_FILES.map(rel);
    for (const f of ['fleet/routes.ts', 'fleet/respondRoutes.ts', 'fleet/peerRoutes.ts', 'fleet/recordingRoutes.ts', 'fleet/chatDmRoutes.ts', 'admin/adminRouter.ts']) expect(names).toContain(f);
  });

  it('lists each call once, with the fields its notice needs', () => {
    const seen = new Set<string>();
    const problems: string[] = [];
    for (const e of ADMIN_READS) {
      const key = `${e.call} ${e.files.join(',')}`;
      if (seen.has(key)) problems.push(`${e.call} is listed twice`);
      seen.add(key);
      if (e.notice === 'told' && !(e.via && e.case)) problems.push(`${e.call} is told: it needs via and case`);
      if (e.notice === 'owner-only' && !e.case) problems.push(`${e.call} is owner-only: it needs a case that shows the refusal`);
      if (e.notice === 'open' && e.decision === undefined && e.issue === undefined) problems.push(`${e.call} is open: it needs the decision or the open issue`);
      if (e.notice !== 'open' && (e.decision !== undefined || e.issue !== undefined)) problems.push(`${e.call} is ${e.notice}: only an open entry carries a decision or an issue`);
    }
    expect(problems).toEqual([]);
  });

  it('has no entry that is no longer true: each call is made in each file it names, the recording call is where it says, and each case and decision exists', () => {
    const problems: string[] = [];
    for (const e of ADMIN_READS) {
      for (const file of e.files) {
        if (!fs.existsSync(path.join(SRC, file))) problems.push(`${e.call}: ${file} does not exist`);
        else if (!callees(parse(path.join(SRC, file))).some((c) => endsWith(c.text, e.call))) problems.push(`${e.call}: ${file} no longer calls it`);
      }
      if (e.via) {
        const where = e.viaFile ?? e.files[0]!;
        if (!fs.existsSync(path.join(SRC, where)) || !callees(parse(path.join(SRC, where))).some((c) => endsWith(c.text, e.via!))) problems.push(`${e.call}: ${where} does not call ${e.via}`);
      }
      if (e.case) {
        if (!fs.existsSync(path.join(SRC, e.case.file))) problems.push(`${e.call}: the case file ${e.case.file} does not exist`);
        else if (!read(e.case.file).replace(/\\'/g, "'").split('\n').some((l) => l.includes(e.case!.title) && /^\s*(it|test)(\.\w+(\([^)]*\))?)?\(/.test(l))) problems.push(`${e.call}: ${e.case.file} has no case titled "${e.case.title}"`);
      }
      if (e.decision !== undefined && !fs.readdirSync(DECISIONS).some((f) => f.startsWith(`${e.decision}-`))) problems.push(`${e.call}: DECISIONS ${e.decision} does not exist`);
    }
    expect(problems).toEqual([]);
  });

  it('fails a route that calls a listed read from a file that is not listed for it', () => {
    const offenders: string[] = [];
    for (const file of ROUTE_FILES) {
      for (const c of callees(parse(file))) {
        for (const e of ADMIN_READS) {
          if (endsWith(c.text, e.call) && !e.files.includes(rel(file))) offenders.push(`${rel(file)}:${c.line} calls ${e.call}, which has no entry for this file`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('fails a store method that returns a row of content when no entry covers it', () => {
    const { rows, offenders } = scan(sourceFiles(SRC).map(parse), sourceFiles(PLUGIN_CORE).map(parse));
    expect(rows.size).toBeGreaterThan(5); // the scan found the row types: a change to how they are declared must not make it pass on nothing
    expect(offenders).toEqual([]);
  });

  it('keeps NOT_CONTENT to a content field that can hold text, of a type with one declaration', () => {
    const decls = declarations([...sourceFiles(SRC), ...sourceFiles(PLUGIN_CORE)].map(parse));
    const aliases = aliasesOf(decls);
    const problems = Object.keys(NOT_CONTENT).flatMap((key) => {
      const [type, field] = key.split('.');
      const found = decls.filter((d) => d.name.text === type);
      if (found.length !== 1) return [`${key}: ${found.length} declarations are named ${type}, and the key must mean one`];
      return textFields(found[0]!, aliases).includes(field!) ? [] : [`${key}: ${type} has no content field ${field} that can hold text`];
    });
    expect(problems).toEqual([]);
  });

  it('keeps NOT_A_READ to methods that exist and that no entry already covers', () => {
    const all = sourceFiles(SRC).filter((f) => !/(^|\/)storage\/(sqlite|postgres|mariadb)\//.test(rel(f))).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const covered = new Set<string>(ADMIN_READS.map((e: AdminReadEntry) => e.call.split('.').pop()!));
    const problems = Object.keys(NOT_A_READ).flatMap((m) => [
      ...(new RegExp(`\\b${m}\\(`).test(all) ? [] : [`${m} is in NOT_A_READ and is no method of any store or service`]),
      ...(covered.has(m) ? [`${m} is in NOT_A_READ and an entry covers it`] : []),
    ]);
    expect(problems).toEqual([]);
  });
});

/** The offenders the scan reports for a source of its own, so a case can show what a row that is not in the tree would do. */
const source = (name: string, code: string): ts.SourceFile => ts.createSourceFile(path.join(SRC, name), code, ts.ScriptTarget.Latest, true);
const NOTHING_LISTED: Registry = { reads: [], notARead: {}, notContent: {} };
const offendersIn = (code: string, registry: Partial<Registry> = {}, shared = ''): string[] => scan([source('fixture.ts', code)], [source('shared.ts', shared)], { ...NOTHING_LISTED, ...registry }).offenders;
const entry = (notice: AdminReadEntry['notice'], over: Partial<AdminReadEntry> = {}): AdminReadEntry => ({ call: 'brain.read', files: ['fixture.ts'], what: 'a fixture', notice, ...over });
const unlisted = (name: string): string => `fixture.ts: ${name} returns a row of content and has no entry in adminReads.registry.ts`;

describe('the scan on memory fields (#1389)', () => {
  it('fails a row with a body and no registry entry', () => {
    expect(offendersIn('interface Memory { id: string; body: string } interface BrainStore { readMemory(id: string): Promise<Memory> }')).toEqual([unlisted('readMemory')]);
  });

  it.each([
    ['a description', 'description: string'],
    ['tags as an array', 'tags: string[]'],
    ['tags as a readonly array', 'tags: readonly string[]'],
    ['tags as a ReadonlyArray', 'tags: ReadonlyArray<string>'],
    ['nested arrays', 'tags: string[][]'],
    ['an optional body', 'body?: string'],
    ['a body that may be undefined', 'body: string | undefined'],
    ['a body typed by an alias of a string', 'body: Markdown'],
    ["resources", 'resources: { id: string; name: string }[]'],
    ["a version's or a resource's content", 'content: string'],
    ["a request's proposed content held as an object", 'content: { name: string; size: number }'],
    ["a proposal's change", 'change: { to: string }'],
    ["a proposal's reason", 'reason: string | null'],
    ["a proposal's note", 'note: string'],
  ])('fails a row that holds %s', (_what, field) => {
    expect(offendersIn(`type Markdown = string; interface Row { id: string; ${field} } interface Store { read(): Promise<Row[]> }`)).toEqual([unlisted('read')]);
  });

  it.each([
    ['a page that lists rows', 'interface Page { items: readonly Row[] }'],
    ['a row that extends a content row', 'interface Page extends Row { total: number }'],
    ['a row picked from a content row', "type Page = Pick<Row, 'body'>"],
    ['a page of a page', 'interface Inner { rows: Row[] } interface Page { inner: Inner | null }'],
  ])('fails %s', (_what, wrapper) => {
    expect(offendersIn(`interface Row { body: string } ${wrapper}; interface Store { read(): Promise<Page> }`)).toEqual([unlisted('read')]);
  });

  it.each([
    ['a count', 'tags: number'],
    ['a flag', 'content: boolean'],
    ['a fixed set of words', "reason: 'not-found' | 'locked'"],
    ['a fixed set of words behind an alias', 'reason: Why | null'],
    ['no content field', 'title: string'],
  ])('passes a field that is %s', (_what, field) => {
    expect(offendersIn(`type Why = 'a' | 'b'; interface Row { id: string; ${field} } interface Store { read(): Promise<Row> }`)).toEqual([]);
  });

  it('passes a row once an entry covers its method, by its call or by covers', () => {
    const code = 'interface Memory { body: string } interface BrainStore { read(): Promise<Memory> }';
    expect(offendersIn(code, { reads: [entry('told')] })).toEqual([]);
    expect(offendersIn(code, { reads: [entry('told', { call: 'brain.open', covers: ['read'] })] })).toEqual([]);
    expect(offendersIn(code, { notARead: { read: 'a write' } })).toEqual([]);
  });

  it('fails a method that returns a type declared in plugin/core', () => {
    expect(offendersIn('interface Store { read(): Promise<Memory> }', {}, 'interface Memory { body: string }')).toEqual([unlisted('read')]);
  });

  it('does not count a field that NOT_CONTENT names, and still counts the other fields of its type', () => {
    const notContent = { 'Fail.reason': 'a code the server chose' };
    expect(offendersIn('interface Fail { reason: string } interface Store { read(): Fail }', { notContent })).toEqual([]);
    expect(offendersIn('interface Fail { reason: string; body: string } interface Store { read(): Fail }', { notContent })).toEqual([unlisted('read')]);
  });

  it('does not make a store a row because one of its methods returns one', () => {
    expect(offendersIn('interface Row { body: string } interface Store { get: () => Row; all(): Row[] } interface Storage { store: Store; open(): Storage }', { notARead: { all: 'a write' } })).toEqual([]);
  });
});

describe('the scan on memory queries (#1389)', () => {
  const needsOwnerOnly = (name: string): string => `fixture.ts: ${name} returns memory queries and needs an owner-only entry in adminReads.registry.ts`;
  const code = 'interface MemoryQueryRow { at: number; words: string } interface BrainStore { read(): Promise<MemoryQueryRow[]> }';

  it.each([
    ['no entry', {}],
    ['a told entry', { reads: [entry('told')] }],
    ['an open entry', { reads: [entry('open', { decision: 62 })] }],
    ['only a NOT_A_READ name', { notARead: { read: 'a write' } }],
    ['an owner-only entry and a told one', { reads: [entry('owner-only'), entry('told')] }],
  ] as [string, Partial<Registry>][])('fails a method that returns them with %s', (_what, registry) => {
    expect(offendersIn(code, registry)).toEqual([needsOwnerOnly('read')]);
  });

  it('passes one with an owner-only entry', () => {
    expect(offendersIn(code, { reads: [entry('owner-only')] })).toEqual([]);
  });

  it('holds a page of them, and a Brain name for them, to the same rule', () => {
    expect(offendersIn('interface BrainQueries { at: number } interface Page { items: BrainQueries[] } interface S { read(): Page }', { reads: [entry('told')] })).toEqual([needsOwnerOnly('read')]);
  });
});

