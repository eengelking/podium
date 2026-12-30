// Redaction for a file's diff (SPEC 6.4, "File diff"). Pure: no `$` here.
//
// A diff can show any file, so this goes further than the activity feed's rule in failures.ts: it knows many token
// shapes, private key blocks, credentials in URLs, auth headers, keys named like a secret, and long random-looking
// values. It runs on the machine before the text is sent, on removed and context lines as well as added ones. A
// value becomes `[redacted]` and the rest of the line stays. It is best effort: a secret can take any shape.

const MARK = '[redacted]'

/** A file whose diff is never read: it usually holds secrets. Matched on the last path segment. */
export function withheldPath(path: string): boolean {
  const base = (path.split('/').pop() ?? '').toLowerCase()
  return /^\.env($|\.)/.test(base) || /\.(pem|key|p12|pfx)$/.test(base) || /^id_(rsa|ed25519|ecdsa|dsa)/.test(base) || base === '.npmrc' || base === '.netrc' || base.startsWith('credentials')
}

interface Count {
  n: number
  /** Filled with the name of each rule that found something, when the caller wants names (secretPatternNames). */
  names?: Set<string>
}
const mark = (c: Count): string => {
  c.n++
  return MARK
}

// Token shapes. Each match is replaced whole. The first of each pair is the name a refusal shows a person.
const SHAPES: [string, RegExp][] = [
  ['Anthropic API key', /sk-ant-[A-Za-z0-9_-]{10,}/g],
  ['OpenAI-style API key', /(?<![A-Za-z0-9])sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{20,}/g],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{20,}/g],
  ['GitLab token', /\bglpat-[A-Za-z0-9_-]{16,}/g],
  ['AWS access key ID', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{30,}/g],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['Stripe secret key', /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g],
  ['Stripe live publishable key', /\bpk_live_[A-Za-z0-9]{16,}/g],
  ['webhook signing secret', /\bwhsec_[A-Za-z0-9]{16,}/g],
  ['npm token', /\bnpm_[A-Za-z0-9]{30,}/g],
  ['SendGrid API key', /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g],
  ['Twilio API key', /\bSK[0-9a-f]{32}\b/g],
  ['JSON Web Token', /\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{3,}/g],
]
// A shape that keeps its label: `Bearer abc...`, `Basic dXNl...`, `AccountKey=...`.
const LABELLED: [string, RegExp][] = [
  ['Bearer token', /(\bBearer\s+)[A-Za-z0-9._~+/=-]{16,}/g],
  ['Basic authentication credential', /(\bBasic\s+)(?=[A-Za-z+/]*[0-9+/=])[A-Za-z0-9+/]{8,}={0,2}/g],
  ['Azure storage account key', /(AccountKey=)[A-Za-z0-9+/=]{20,}/g],
  ['Azure shared access key', /(SharedAccessKey=)[^;\s"']+/g],
]

const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@"'`]*:)([^\s/"'`]+)(@)/gi
// `https://<token>@github.com`: the user part alone is the secret. Not for ssh, git, sftp or scp, where it is a user name.
const URL_TOKEN_USER = /\b((?:https?|wss?|ftps?):\/\/)([^\s/:@"'`]{6,})(@)/gi
// The name may stand in Markdown (`**Cookie**:`, `__Cookie__:`). An underscore is a word character, so a name opened with one
// counts only when another follows it, which leaves a field such as `_cookie` alone. A single closing underscore counts only
// after an opening one, so that `cookie_ = x` is not read as a header.
const HEADER = /(?:\b|(?<=(?<![A-Za-z0-9_])_{1,3})(?=[A-Za-z-]{1,30}:?_))((?:proxy-)?authorization|set-cookie|cookie|x-api-key|x-auth-token|x-access-token)((?:[*`]{1,3}|__|(?<=(?<![A-Za-z0-9])_[A-Za-z-]{1,30})_)?["']?\s*[:=]\s*["']?)([^"'\n]+)/gi
const PEM_BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/
const PEM_INLINE = /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/g
const PEM_END = /-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/
const PEM_ENDS = new RegExp(PEM_END.source, 'g')

const KEYWORD = 'password|passwd|pwd|pw|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credential|salt|auth(?:[_-]?token)?'
// keyword, suffix, then an optional `?`/`!`, an optional quote, the operator, and the value (quoted or bare). What comes before
// the keyword in the same name (`DB_` in `DB_PASSWORD`) is not part of the match: matching it made the cost grow with the cube of
// a long run of name characters. Markdown that closes a label is read as part of the suffix (`**Password**:`), and Markdown
// after the operator counts only when a space follows it (`**Password:** x`). Both forms add no step to the backtracking over a
// long name, and there is one `\s*` after the operator, so that a long run of spaces is not split many ways.
const KEYED = new RegExp(`(${KEYWORD})([A-Za-z0-9_.*\`-]*)([?!]?["'\\]]?\\s*(?::=|=|:)(?:[*_\`]{1,3}(?=\\s))?\\s*)("[^"]*"|'[^']*'|\`[^\`]*\`|[^\\s"'\`,;&)}\\]]+)`, 'gi')
// A value in bold (`**$PASSWORD**`): what it stands for is judged without the emphasis.
const EMPHASIZED = /^(\*{1,3}|_{2,3})(.+)\1$/
const FLAG = /(--(?:password|passwd|pass|passphrase|passin|passout|(?:http|ftp|proxy)-password|token|secret|api-?key|auth(?:-token)?|access-key|secret-access-key|session-token|client-secret)(?:=|\s+))([^\s$<-]\S*)/gi
const MYSQL = /\b(mysql|mysqldump|mariadb)\b([^\n]*?\s-p)([^\s]+)/g
const SSHPASS = /(\bsshpass\b[^\n]*?\s-p\s*)(\S+)/g
// A short flag that takes a password, per tool (docker login, az login, mongosh, redis-cli, sqlcmd, bcp), because `docker run -p 8080:80` and `docker ps -a` are not passwords.
const SHORT_PASSWORD_FLAG = /(\b(?:(?:docker|podman|nerdctl)\s+login|az\s+login|mongosh?)\b[^\n]*?\s-p\s*|\bredis-cli\b[^\n]*?\s-a\s+|\b(?:sqlcmd|bcp)\b[^\n]*?\s-P\s*)([^\s$<-]\S*)/g
// `curl -u user:password`, `--user user:password`, `--proxy-user`: the part after the colon.
const USER_PASS = /(\b(?:curl|wget|http|https|xh|aria2c|lftp|ftp)\b[^\n]*?\s(?:-u|--user|--proxy-user|--http-user)(?:=|\s*)['"]?[^\s:'"$]+:)(?!\$)([^\s'"]+)/g
// `-pass pass:secret`, `-passin pass:secret`, `env:VAR` is a reference and stays.
const OPENSSL_PASS = /(\bpass:)(?!env:|file:|fd:|stdin)([^\s'"]+)/g
// `curl -b name=value` / `--cookie`: the cookie is a login. A file name (`-b cookies.txt`) has no `=` and stays.
const COOKIE_FLAG = /(\b(?:curl|wget|http)\b[^\n]*?\s(?:-b|--cookie)(?:=|\s+))("[^"=]*=[^"]*"|'[^'=]*=[^']*'|[^\s"'=-][^\s=]*=\S*)/g
// `smbclient -U user%password`.
const PERCENT_PASSWORD = /(\s-U\s*[^\s%]+%)(\S+)/g
// `htpasswd -b file user password`.
const HTPASSWD = /(\bhtpasswd\b[^\n]*?\s-[ac-zA-Z0-9_]*b\w*\s+\S+\s+\S+\s+)([^\s-]\S*)/g
// `.npmrc`: `//registry/:_authToken=...`, `_auth=`, `_password=`, also as `npm config set <key> <value>`.
const NPM_AUTH = /(\b_auth(?:Token)?|\b_password)(=|[ \t]+)([^\s"']+)/g
// `aws configure set aws_secret_access_key <value>`, `git config ... <key> <value>` where the key says it is a secret.
const CONFIG_SET = /(\b(?:configure|config)\s+set\s+\S*(?:secret|token|password|passwd|key)\S*\s+)(\S+)/gi

const TYPE_WORDS = /^(?:true|false|null|undefined|nil|none|string|number|boolean|any|unknown|void|object|never|bigint|symbol)$/i
const PLACEHOLDER = /^(?:<.*>|\{.*\}|\$.*|%.*%|x{3,}|\*+|\.{3}|your[-_ ].*|process\.env.*|env\..*)$/i

/** A value that stands for a secret rather than being one: a reference, a type, a placeholder. */
function looksLikeReference(value: string, quoted: boolean): boolean {
  if (value.includes(MARK) || value.includes('${') || value.includes('{{')) return true
  if (PLACEHOLDER.test(value) || TYPE_WORDS.test(value)) return true
  if (quoted) return false
  if (/[().<[{]/.test(value)) return true
  if (/^[a-z]+[A-Z][A-Za-z]*$/.test(value)) return true // camelCase: a variable
  if (/^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(value)) return true // CONSTANT_NAME
  if (/^[A-Z][a-z]+(?:[A-Z][a-z]+)*$/.test(value)) return true // PascalCase: a type
  return false
}

function keyed(text: string, c: Count): string {
  return text.replaceAll(KEYED, (whole, _kw: string, suffix: string, op: string, value: string) => {
    // `author`, `authority`, `tokens`, `passwords`: the keyword is only the start of a longer, ordinary word.
    if (suffix && /^[a-z0-9]/.test(suffix)) return whole
    const quoted = /^["'`]/.test(value)
    const inner = quoted ? value.slice(1, -1) : value
    const emphasized = EMPHASIZED.exec(inner)
    if (inner.length < 4 || looksLikeReference(inner, quoted) || (emphasized && looksLikeReference(emphasized[2]!, quoted))) return whole
    const q = quoted ? value[0]! : ''
    return `${whole.slice(0, whole.length - value.length)}${q}${mark(c)}${q}`
  })
}

// A header whose value is a variable or a template holds no secret.
const REFERENCE = /\$|\{\{|\[redacted\]/
const SCHEME = /^(?:bearer|basic|token|digest|api-?key|bot|key|oauth|jwt|splunk|ssws|geniekey|sharedkey|hmac|aws4-hmac-sha256)\s+/i
// Markdown or a template's backtick in front of the value.
const LEADING_MARKS = /^[`*_]+\s*/
const COOKIE_ATTRIBUTE = /^(?:path|domain|expires|max-age|samesite|priority)=/i

/**
 * The credential is the first word after any scheme, and it has to be the reference: a `$` further along the line says
 * nothing about it. A later `name=value` of 8 characters or more (a second cookie) has to be a reference too, unless it is
 * one of a cookie's attributes.
 */
function headerIsReference(value: string): boolean {
  return value.split(';').every((part, i) => {
    const word = part.trim().replace(LEADING_MARKS, '').replace(SCHEME, '').split(/\s/, 1)[0]!
    return REFERENCE.test(word) || (i > 0 && (COOKIE_ATTRIBUTE.test(word) || !/=[^=]{8}/.test(word)))
  })
}

function header(text: string, c: Count): string {
  return text.replaceAll(HEADER, (whole, name: string, sep: string, value: string) => (headerIsReference(value) ? whole : `${name}${sep}${mark(c)}`))
}

function entropy(s: string): number {
  const counts = new Map<string, number>()
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let h = 0
  for (const n of counts.values()) {
    const p = n / s.length
    h -= p * Math.log2(p)
  }
  return h
}

const LONG_VALUE = /[A-Za-z0-9+/_=~-]{24,}/g
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function randomLooking(t: string): boolean {
  if (/^sha\d+-/.test(t) || UUID.test(t)) return false
  if (/^[./~]/.test(t)) return false
  if (/^[0-9a-f]+$/i.test(t)) return t.length >= 32 && t.length !== 40 && t.length !== 64 && entropy(t) >= 3
  const classes = (/[a-z]/.test(t) ? 1 : 0) + (/[A-Z]/.test(t) ? 1 : 0) + (/[0-9]/.test(t) ? 1 : 0)
  if (classes < 2) return false
  const h = entropy(t)
  if (/[0-9]/.test(t)) return h >= 4
  return t.length >= 40 && h >= 4.3
}

// An integrity hash (`sha512-...`, which randomLooking passes over) is not a secret, also when it is written
// `integrity=sha512-...`. Only the hash itself is passed over, not the rest of its line.
const INTEGRITY_LABEL = /^[\w-]{0,40}integrity=/i

function longValues(text: string, c: Count): string {
  return text.replaceAll(LONG_VALUE, (t) => (randomLooking(t.replace(INTEGRITY_LABEL, '')) ? mark(c) : t))
}

type Rule = [name: string, apply: (s: string, c: Count) => string]

const PEM_NAME = 'private key block'

// A rule that keeps what comes before the value (the first capture group) and replaces the rest of the match.
const afterLabel = (re: RegExp) => (s: string, c: Count): string => s.replaceAll(re, (_m, head: string) => `${head}${mark(c)}`)

// Every rule, in the order they run. This is the one list of secret patterns: redaction applies it, and secretPatternNames
// reports which of it found something, so there is no second list. A rule added here needs a case in diffRedact.test.ts.
const RULES: Rule[] = [
  [PEM_NAME, (s, c) => s.replaceAll(PEM_INLINE, () => mark(c))],
  ['password in a URL', (s, c) => s.replaceAll(URL_CREDENTIALS, (_m, head: string, pass: string, at: string) => (pass === MARK ? _m : `${head}${mark(c)}${at}`))],
  ['token in a URL', (s, c) => s.replaceAll(URL_TOKEN_USER, (_m, head: string, user: string, at: string) => (user === MARK ? _m : `${head}${mark(c)}${at}`))],
  ['authorization or cookie header', header],
  ...SHAPES.map(([name, re]): Rule => [name, (s, c) => s.replaceAll(re, () => mark(c))]),
  ...LABELLED.map(([name, re]): Rule => [name, afterLabel(re)]),
  ['password or token command-line option', afterLabel(FLAG)],
  ['MySQL -p password', (s, c) => s.replaceAll(MYSQL, (_m, cmd: string, mid: string) => `${cmd}${mid}${mark(c)}`)],
  ['sshpass password', afterLabel(SSHPASS)],
  ['short password option of a login command', afterLabel(SHORT_PASSWORD_FLAG)],
  ['user:password command argument', afterLabel(USER_PASS)],
  ['OpenSSL pass: value', afterLabel(OPENSSL_PASS)],
  ['cookie command argument', afterLabel(COOKIE_FLAG)],
  ['smbclient user%password', afterLabel(PERCENT_PASSWORD)],
  ['htpasswd password', afterLabel(HTPASSWD)],
  ['npm auth setting', (s, c) => s.replaceAll(NPM_AUTH, (whole, key: string, op: string, value: string) => (value.includes(MARK) || value.includes('${') ? whole : `${key}${op}${mark(c)}`))],
  ['secret set by a config command', afterLabel(CONFIG_SET)],
  ['value of a name that means a secret', keyed],
  ['long random-looking value', longValues],
]

/** One line's content, without the diff prefix. */
function redactContent(content: string, c: Count): string {
  let s = content
  for (const [name, apply] of RULES) {
    const before = c.n
    s = apply(s, c)
    if (c.n > before) c.names?.add(name)
  }
  return s
}

export interface Redacted {
  text: string
  /** How many values were replaced. A private key block counts once. */
  redactions: number
}

/** Where the line starts a private key block that it does not close, after any it does close, or -1. */
function openBlockAt(content: string): number {
  let from = 0
  for (const end of content.matchAll(PEM_ENDS)) from = end.index + end[0].length
  const at = content.slice(from).search(PEM_BEGIN)
  return at < 0 ? -1 : from + at
}

/** Redacts a unified diff: hunk header context, and every context, added and removed line. Line breaks are kept. */
export function redactDiff(diff: string): Redacted {
  const c: Count = { n: 0 }
  let inKey = false
  const out = diff.split('\n').map((line) => {
    if (line.startsWith('@@')) {
      inKey = false; // a hunk ends any key block that was cut off in it
      const end = line.indexOf('@@', 2)
      return end < 0 ? line : line.slice(0, end + 2) + redactContent(line.slice(end + 2), c)
    }
    const p = line[0]
    if (p !== ' ' && p !== '+' && p !== '-') return line
    const content = line.slice(1)
    const open = openBlockAt(content)
    if (inKey) {
      // The line that closes one block can start the next.
      if (open >= 0) c.n++
      else if (PEM_END.test(content)) inKey = false
      return p + MARK
    }
    if (open >= 0) {
      inKey = true
      // What stands before the marker is read by the rules like any other text.
      return p + redactContent(content.slice(0, open), c) + mark(c)
    }
    return p + redactContent(content, c)
  })
  return { text: out.join('\n'), redactions: c.n }
}

/**
 * Redacts free text with the same rules, every line read as a diff's context line (#414, a message to another
 * orchestrator). Line breaks are kept, and a private key block across lines goes as it does in a diff.
 */
export function redactText(text: string): Redacted {
  const r = redactDiff(text.split('\n').map((line) => ` ${line}`).join('\n'))
  return { text: r.text.split('\n').map((line) => line.slice(1)).join('\n'), redactions: r.redactions }
}

/** Longest stretch redacted in one piece. The redactor's cost grows with the square of a line, so a minified file or a base64 blob is read in pieces. */
const REDACT_PIECE = 1000

/**
 * `redactText` for a text of any size. A line longer than REDACT_PIECE is redacted in pieces (cut at a space when it has one)
 * and put back together, so a 100,000 character line costs milliseconds, not seconds. A secret that straddles a cut is not
 * seen, like one split across two entries (SPEC 6.4, what redaction does not cover).
 */
export function redactBounded(text: string, redact: (t: string) => Redacted = redactText): Redacted {
  if (text.length <= REDACT_PIECE) return redact(text)
  const counts: number[] = []
  const pieces: string[] = []
  for (const line of text.split('\n')) {
    let n = 0
    let at = 0
    do {
      let end = Math.min(at + REDACT_PIECE, line.length)
      const space = end < line.length ? line.lastIndexOf(' ', end) : -1
      if (space > at) end = space + 1
      pieces.push(line.slice(at, end))
      n++
      at = end
    } while (at < line.length)
    counts.push(n)
  }
  const r = redact(pieces.join('\n'))
  const out = r.text.split('\n')
  // The put-back below counts lines. If the redactor ever adds or removes one, keep what it returned (every piece redacted, the
  // cuts left as line breaks) rather than shift content into the wrong line.
  if (out.length !== pieces.length) return r
  let i = 0
  const lines = counts.map((n) => out.slice(i, (i += n)).join(''))
  return { text: lines.join('\n'), redactions: r.redactions }
}

/** Every name secretPatternNames can return, in the order it returns them. */
export const SECRET_PATTERN_NAMES: readonly string[] = RULES.map(([name]) => name)

// The check reads a long line in windows that overlap, so its time grows with the length of the line and not with its square.
// Any stretch of CHECK_OVERLAP characters or fewer lies whole inside one window. A window starts and ends between tokens when
// there is such a place within CHECK_SNAP characters, so that a cut does not make a piece of a token or path look like a value.
const CHECK_WINDOW = 2000
const CHECK_OVERLAP = 1000
const CHECK_SNAP = 200
/** A character that LONG_VALUE reads as part of one value. */
const TOKEN_CHAR = /[A-Za-z0-9+/_=~-]/

function tokenStart(line: string, at: number): number {
  for (let i = at; i > at - CHECK_SNAP; i--) if (!TOKEN_CHAR.test(line.charAt(i - 1))) return i
  return at
}

function windows(line: string): string[] {
  const out: string[] = []
  let start = 0
  while (start + CHECK_WINDOW < line.length) {
    const end = tokenStart(line, start + CHECK_WINDOW)
    out.push(line.slice(start, end))
    start = tokenStart(line, end - CHECK_OVERLAP)
  }
  out.push(line.slice(start))
  return out
}

// Markdown around a label or a value (`**Password:** x`, `` `token`: x ``): a run of `*`, `_` or a backtick that is not
// inside a word. `DB_PASSWORD` keeps its underscore, and `_auth` the one it starts with.
function withoutMarkdown(text: string): string {
  const inWord = (at: number): boolean => /[A-Za-z0-9]/.test(text.charAt(at))
  return text.replaceAll(/[*_`]+/g, (run: string, at: number) => (inWord(at + run.length) && (run === '_' || inWord(at - 1)) ? run : ''))
}

/**
 * The names of the secret patterns that match `text`, for a caller that refuses the text rather than redacting it (SPEC 13.2).
 * Each name is a fixed string from this file; no part of `text` is ever returned. An empty list means nothing matched.
 *
 * The rules are the ones in RULES, and each piece of the text is read twice, the second time with Markdown taken off. A line
 * longer than CHECK_WINDOW is read in overlapping windows. A private key block is named by its BEGIN line. No line is skipped,
 * so the lines inside a block may be named as long values too.
 *
 * Limits. It is best effort, as redaction is: a secret can take any shape. A value broken over two lines is not seen. On a line
 * longer than CHECK_WINDOW, a match that needs more than CHECK_OVERLAP characters may be missed: a command name far from its
 * password option, or a quoted value longer than that. A window can also match what the whole line would not, which errs
 * toward refusing. Prose after a label or a header name that means a secret ("Password: must be...") matches too.
 * Strip control characters before the call: one inside a token hides it.
 */
export function secretPatternNames(text: string): string[] {
  const names = new Set<string>()
  const count: Count = { n: 0, names }
  for (const line of text.split('\n')) {
    if (PEM_BEGIN.test(line)) names.add(PEM_NAME)
    for (const piece of windows(line)) {
      redactContent(piece, count)
      redactContent(withoutMarkdown(piece), count)
    }
  }
  return SECRET_PATTERN_NAMES.filter((name) => names.has(name))
}
