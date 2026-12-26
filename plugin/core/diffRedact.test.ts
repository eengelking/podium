import { describe, test, expect } from 'claude-code/testing'
import { SECRET_PATTERN_NAMES, redactDiff, redactText, secretPatternNames, withheldPath } from './diffRedact.ts'

const one = (line: string) => redactDiff(line)

describe('redactDiff: shapes that are secrets', () => {
  const secrets: [string, string, string][] = [
    ['an Anthropic key', '+  key: "sk-ant-api03-abcdefghijklmnopqrstuv"', 'sk-ant-'],
    ['an OpenAI key', '+OPENAI=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789', 'sk-proj'],
    ['a GitHub token', ' const t = "ghp_abcdefghijklmnopqrstuvwxyz0123456789"', 'ghp_'],
    ['a GitHub OAuth token', '-gho_abcdefghijklmnopqrstuvwxyz0123456789ab', 'gho_'],
    ['a fine-grained GitHub token', '+github_pat_11ABCDEFG0abcdefghijklmnop_abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnop', 'github_pat_'],
    ['a GitLab token', '+glpat-abcdefghijklmnopqrst', 'glpat-'],
    ['an AWS access key id', '+aws_key = AKIAIOSFODNN7EXAMPLE', 'AKIAIOSFODNN7EXAMPLE'],
    ['an AWS temporary key id', '+AS' + 'IAIOSFODNN7EXAMPLE', 'AS' + 'IAIOSFODNN7EXAMPLE'],
    ['an AWS secret after its name', '+aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'wJalrXUtnFEMI'],
    ['a Google key', '+  "key": "AI' + 'zaSyA1234567890abcdefghijklmnopqrstuv"', 'AI' + 'zaSy'],
    ['a Slack token', '+SLACK=xo' + 'xb-123456789012-abcdefghijklmnop', 'xoxb-'],
    ['a Stripe live key', '+sk_' + 'live_abcdefghijklmnopqrstuvwx', 'sk_live_'],
    ['a Stripe webhook secret', '+whs' + 'ec_abcdefghijklmnopqrstuvwxyz012345', 'whs' + 'ec_'],
    ['an npm token', '+//registry.npmjs.org/:_authToken=npm_abcdefghijklmnopqrstuvwxyz0123456789', 'npm_abc'],
    ['a SendGrid key', '+SG.abcdefghijklmnopqrstuv.abcdefghijklmnopqrstuvwxyz0123456789abcdefg', 'SG.abc'],
    ['an Azure storage key', '+DefaultEndpointsProtocol=https;AccountName=x;AccountKey=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ab==', 'AccountKey=abc'],
    ['a JWT', '+const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r"', 'eyJhbGci'],
    ['a bearer credential', '+  Authorization: Bearer abcdefghijklmnopqrstuvwxyz', 'abcdefghijkl'],
    ['a basic credential', '+curl -H "Authorization: Basic dXNlcjpwYXNzd29yZA=="', 'dXNlcjpw'],
    ['a cookie header', '+Cookie: session=abc123def456; theme=dark', 'abc123def456'],
    ['an x-api-key header', '+  "x-api-key": "k_1234567890abcdef"', 'k_1234567890'],
    ['a password in a URL', '+DATABASE_URL=postgres://app:s3cr3tpass@db.internal:5432/app', 's3cr3tpass'],
    ['a password in an https URL', '+git clone https://user:ghs_notreallyatoken@github.com/x/y', 'notreally'],
    ['an env password', '+DB_PASSWORD=hunter2', 'hunter2'],
    ['a quoted password', '+  password: "correct horse battery"', 'correct horse'],
    ['a JSON secret', '+  "client_secret": "abc123XYZ"', 'abc123XYZ'],
    ['a yaml token', '+api_key: abcdef123456', 'abcdef123456'],
    ['an api key in code', "+const apiKey = 'abcd1234efgh5678'", 'abcd1234efgh5678'],
    ['a camelCase key', '+  accessKey: "abcd1234"', 'abcd1234'],
    ['a dashed key', '+auth-token = "abcd1234"', 'abcd1234'],
    ['a salt', '+SALT=9f8e7d6c5b4a', '9f8e7d6c5b4a'],
    ['a command line password', '+mysql -u root --password hunter2 db', 'hunter2'],
    ['a command line password flag', '+curl --token=abcdef123456 https://x', 'abcdef123456'],
    ['a mysql -p password', '+mysql -u root -phunter2 db', 'hunter2'],
    ['a random 32 character value', '+const seed = "q7Zk2LmX9pRt4VbN8cYd1HsW5eAg3JfU"', 'q7Zk2LmX9pRt4VbN8cYd1HsW5eAg3JfU'],
  ]
  for (const [name, line, leak] of secrets) {
    test(name, () => {
      const r = one(line)
      expect(r.text.includes(leak)).toBe(false)
      expect(r.text.includes('[redacted]')).toBe(true)
      expect(r.redactions >= 1).toBe(true)
      expect(r.text[0]).toBe(line[0])
      expect(secretPatternNames(line.slice(1)).length).toBeGreaterThan(0)
    })
  }

  test('keeps the key and the line around the value', () => {
    const r = one('+  password: "hunter2hunter2"')
    expect(r.text).toBe('+  password: "[redacted]"')
    expect(one('+DB_PASSWORD=hunter2').text).toBe('+DB_PASSWORD=[redacted]')
    expect(one('+postgres://app:s3cr3t@db/app').text).toBe('+postgres://app:[redacted]@db/app')
  })

  test('removed lines are redacted too', () => {
    const r = one('-  apiKey: "abcd1234efgh5678"')
    expect(r.text).toBe('-  apiKey: "[redacted]"')
  })

  test('counts every value', () => {
    const r = one('+a=1 password=hunter2 token=abcdef123456 AKIAIOSFODNN7EXAMPLE')
    expect(r.redactions).toBe(3)
  })

  test('a private key block is redacted over every line and keeps the line count', () => {
    const text = ['+-----BEGIN RSA PRIVATE KEY-----', '+MIIEowIBAAKCAQEAabcdefghijklmnop', '+qrstuvwxyz0123456789ABCDEFGHIJKL', '+-----END RSA PRIVATE KEY-----', ' after'].join('\n')
    const r = redactDiff(text)
    const lines = r.text.split('\n')
    expect(lines.length).toBe(5)
    expect(r.text.includes('MIIEow')).toBe(false)
    expect(r.text.includes('qrstuvwxyz')).toBe(false)
    expect(lines[4]).toBe(' after')
    expect(r.redactions).toBe(1)
  })

  test('a private key block with escaped newlines on one line', () => {
    const r = one('+"key": "-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkq\\n-----END PRIVATE KEY-----\\n"')
    expect(r.text.includes('MIIEvQ')).toBe(false)
  })

  test('a key block cut off in one hunk does not blank the next hunk', () => {
    const r = redactDiff('@@ -1 +1 @@\n+-----BEGIN PRIVATE KEY-----\n+MIIEvQIBADANBgkq\n@@ -40 +40 @@\n const visible = 1\n+const next = 2')
    expect(r.text.includes('MIIEvQ')).toBe(false)
    expect(r.text.includes(' const visible = 1')).toBe(true)
    expect(r.text.includes('+const next = 2')).toBe(true)
  })

  test('a block is closed at the end of the diff even without an END line', () => {
    const r = redactDiff('+-----BEGIN OPENSSH PRIVATE KEY-----\n+b3BlbnNzaC1rZXktdjEAAAAA')
    expect(r.text.includes('b3Bl')).toBe(false)
  })
})

describe('redactDiff: lines that must not change', () => {
  const clean: [string, string][] = [
    ['a token read from a call', '+  const token = getToken()'],
    ['a type annotation', '+  password: string'],
    ['an optional type annotation', '+  token?: string | null'],
    ['a reference to the environment', '+  apiKey: process.env.API_KEY,'],
    ['an environment variable reference', '+PASSWORD=${DB_PASSWORD}'],
    ['a shell variable', '+export TOKEN=$TOKEN'],
    ['a boolean', '+  auth: true'],
    ['an empty value', '+  password: ""'],
    ['a function name', '+function tokenize(input: string) {'],
    ['a comment about a token', '+// the token is read from the environment'],
    ['a header built from a variable', '+  headers: { Authorization: `Bearer ${token}` },'],
    ['a git sha', ' commit 7eb90e8d3f1a2b4c5d6e7f8091a2b3c4d5e6f708'],
    ['a sha-256', '+"hash": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"'],
    ['a uuid', '+id: 550e8400-e29b-41d4-a716-446655440000'],
    ['a long identifier', '+  const veryLongLineThatKeepsGoing = buildSomethingElseWithManyWords(first, second)'],
    ['a long import path', '+import { thing } from "../../components/some/very/long/path/to/the/module/index"'],
    ['an absolute path', '+  cwd: "/Users/someone/dev/claude-dashboard/.claude/worktrees/issue-319"'],
    ['a lock file integrity hash', '+      "integrity": "sha512-q7Zk2LmX9pRt4VbN8cYd1HsW5eAg3JfUq7Zk2LmX9pRt4VbN8cYd1HsW5eAg3JfU==",'],
    ['plain prose', '+Run the server and open the console in a browser.'],
    ['a version', '+  "version": "1.12.3-beta.4+build.20260101"'],
    ['a diff context line', ' export function routes(deps: Deps) {'],
  ]
  for (const [name, line] of clean) {
    test(name, () => {
      const r = one(line)
      expect(r.text).toBe(line)
      expect(r.redactions).toBe(0)
      expect(secretPatternNames(line.slice(1))).toEqual([])
    })
  }
})

describe('redactDiff: shape', () => {
  test('is idempotent', () => {
    const once = one('+DB_PASSWORD=hunter2')
    expect(one(once.text).text).toBe(once.text)
    expect(one(once.text).redactions).toBe(0)
  })
  test('keeps line breaks, carriage returns and the line prefixes', () => {
    const r = redactDiff(' a\n-b password=hunter2\n+c\n')
    expect(r.text).toBe(' a\n-b password=[redacted]\n+c\n')
  })
  test('does not change a hunk header or a file header', () => {
    expect(one('@@ -1,3 +1,4 @@ function password(token) {').text).toBe('@@ -1,3 +1,4 @@ function password(token) {')
  })
})

describe('withheldPath', () => {
  const withheld = ['.env', '.env.local', 'apps/web/.env.production', 'cert.pem', 'a/b/server.key', 'store.p12', 'x.pfx', 'id_rsa', 'home/.ssh/id_ed25519', 'id_rsa.pub.bak', '.npmrc', 'sub/.netrc', 'credentials', 'aws/credentials.json']
  for (const p of withheld) test(`withholds ${p}`, () => expect(withheldPath(p)).toBe(true))
  const shown = ['src/environment.ts', 'docs/env.md', 'keyboard.ts', 'monkey.ts', 'README.md', 'src/pemfile.ts', 'my.envelope']
  for (const p of shown) test(`shows ${p}`, () => expect(withheldPath(p)).toBe(false))
})

describe('redactText (a message to another orchestrator, #414)', () => {
  test('redacts free text with the diff rules, keeping its lines and what is not a secret', () => {
    const r = redactText('Use this token: ghp_abcdefghijklmnopqrstuvwxyz0123\n@@ not a hunk @@\n- a list item\nplain line')
    expect(r.text).toBe('Use this token: [redacted]\n@@ not a hunk @@\n- a list item\nplain line')
    expect(r.redactions).toBe(1)
  })

  test('a private key block across lines goes whole', () => {
    const r = redactText('key:\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----\nafter')
    expect(r.text).not.toContain('b3BlbnNzaC1rZXktdjEAAAAA')
    expect(r.text.split('\n')).toHaveLength(5)
    expect(r.text.endsWith('\nafter')).toBe(true)
  })

  test('text with nothing secret comes back as it was', () => {
    expect(redactText('Please run the systemd unit tests.\n')).toEqual({ text: 'Please run the systemd unit tests.\n', redactions: 0 })
  })
})

const COMMAND_SECRETS: [string, string][] = [
  [`curl -u 'admin:hunter22' https://x`, 'hunter22'],
  ['curl --user="admin:hunter22" https://x', 'hunter22'],
  ['curl -u admin:hunter22 https://x', 'hunter22'],
  ['curl --user admin:hunter22 https://x', 'hunter22'],
  ['curl -H "Authorization: Bearer abcdefghijklmnop1234" x', 'abcdefghijklmnop1234'],
  ['curl -H "Authorization: Token hunter22abc" x', 'hunter22abc'],
  ['curl -H "X-Api-Key: hunter22abc" x', 'hunter22abc'],
  ['git clone https://hunter22abcdef@github.com/a/b', 'hunter22abcdef'],
  ['git clone https://oauth2:hunter22abc@gitlab.com/a/b', 'hunter22abc'],
  ['mongodb+srv://user:hunter22@cluster0.x.net/db', 'hunter22'],
  ['redis-cli -a hunter22 ping', 'hunter22'],
  ['redis://:hunter22@host:6379', 'hunter22'],
  ['redis-cli --pass hunter22', 'hunter22'],
  ['docker login -u me -p hunter22', 'hunter22'],
  ['mysql -uroot -phunter22 db', 'hunter22'],
  ['mysql --password=hunter22', 'hunter22'],
  ['openssl enc -pass pass:hunter22', 'hunter22'],
  ['openssl rsa -passin pass:hunter22', 'hunter22'],
  ['gpg --passphrase hunter22 -d f', 'hunter22'],
  ['export AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'wJalrXUtnFEMI'],
  ['export DATABASE_URL=postgres://u:hunter22@h/db', 'hunter22'],
  ['PGPASSWORD=hunter22 psql', 'hunter22'],
  ['MYSQL_PWD=hunter22 mysql', 'hunter22'],
  ['htpasswd -b f user hunter22', 'hunter22'],
  ['wget --http-password=hunter22 x', 'hunter22'],
  ['wget --password hunter22 x', 'hunter22'],
  ['az login -p hunter22', 'hunter22'],
  ['kubectl --token=hunter22abcdef get', 'hunter22abcdef'],
  ['kubectl create secret generic s --from-literal=pw=hunter22', 'hunter22'],
  ['npm config set //registry.npmjs.org/:_authToken hunter22abcdef', 'hunter22abcdef'],
  ['//registry.npmjs.org/:_authToken=hunter22abcdef', 'hunter22abcdef'],
  ['curl "https://x/api?api_key=hunter22abc&x=1"', 'hunter22abc'],
  ['curl "https://x/api?access_token=hunter22abc"', 'hunter22abc'],
  ['curl "https://x/?sig=hunter22abcdefghijklmnop"', 'hunter22abcdefghijklmnop'],
  ['curl -d "client_secret=hunter22abc" x', 'hunter22abc'],
  ['curl -d \'{"password":"hunter22"}\' x', 'hunter22'],
  ['jq .secret <<< \'{"secret":"hunter22"}\'', 'hunter22'],
  ['sshpass -p hunter22 ssh h', 'hunter22'],
  ['ssh://user:hunter22@host', 'hunter22'],
  ['ftp://user:hunter22@host', 'hunter22'],
  ['amqp://user:hunter22@host', 'hunter22'],
  ['https://user:p@ss@host/', 'ss@host'],
  ['Server=h;Database=d;User Id=u;Password=hunter22;', 'hunter22'],
  ['DefaultEndpointsProtocol=https;AccountKey=abcd1234abcd1234abcd1234==', 'abcd1234abcd1234abcd1234'],
  ['stripe sk_test_abcdefghijklmnopqrstuv', 'abcdefghijklmnopqrstuv'],
  ['SLACK_WEBHOOK=https://hooks.slack.com/services/T000/B000/XXXXabcdefghijklmnop', 'XXXXabcdefghijklmnop'],
  ['https://discord.com/api/webhooks/123456/abcdefghijklmnopqrstuvwxyz', 'abcdefghijklmnopqrstuvwxyz'],
  ['-----BEGIN RSA PRIVATE KEY-----MIIEabc-----END RSA PRIVATE KEY-----', 'MIIEabc'],
  ['curl -H "Cookie: session=hunter22abc" x', 'hunter22abc'],
  ['curl -b "sid=hunter22abcdef" x', 'hunter22abcdef'],
  ['--client-secret hunter22abc', 'hunter22abc'],
  ['export OPENAI_API_KEY="sk-abcdefghijklmnopqrstuvwxyz"', 'abcdefghijklmnopqrstuvwxyz'],
  ['export MY_TOKEN=hunter22', 'hunter22'],
  ['ANTHROPIC_AUTH_TOKEN=hunter22abc claude', 'hunter22abc'],
  ['aws configure set aws_secret_access_key hunter22abcdef', 'hunter22abcdef'],
  ['echo aHVudGVyMjJhYmNkZWZnaGlqa2xtbm9w | base64 -d', 'aHVudGVyMjJhYmNkZWZnaGlqa2xtbm9w'],
  ['sqlcmd -S h -U sa -P hunter22', 'hunter22'],
  ['psql "host=h user=u password=hunter22 dbname=d"', 'hunter22'],
  ['mongo --username u --password hunter22', 'hunter22'],
  ['mongosh -p hunter22', 'hunter22'],
  ['smbclient -U user%hunter22 //h/s', 'hunter22'],
  ['http://u:hunter22@proxy:8080', 'hunter22'],
  ['HTTPS_PROXY=http://hunter22@proxy', 'hunter22'],
]

// Each row is a command a person runs and the secret in it. The Activity feed's row, its Command block, a failure's call and
// output, a prompt and a permission message all redact through this one function, so one table covers them all (#895).
describe('redactText: secrets in the commands people run (#895)', () => {
  for (const [command, secret] of COMMAND_SECRETS) {
    test(command, () => {
      const r = redactText(command)
      expect(r.text.includes(secret)).toBe(false)
      expect(r.redactions).toBeGreaterThan(0)
      expect(secretPatternNames(command).length).toBeGreaterThan(0)
    })
  }
})

describe('redactText: commands that must not change (#895)', () => {
  const same = [
    'git clone git@github.com:a/b.git',
    'git clone ssh://git@github.com/a/b.git',
    'git clone https://github.com/a/b.git',
    'docker run -p 8080:80 nginx',
    'docker ps -a',
    'docker login -u me --password-stdin',
    'psql -p 5432 -h localhost',
    'curl -u "$USER:$PASS" https://x',
    'curl -u admin:$PASS https://x',
    'curl -u "admin:$PASS" https://x',
    'echo _auth\nhunter22',
    'curl -b cookies.txt https://x',
    'openssl enc -pass env:SECRET_VAR',
    'npm config set registry https://registry.npmjs.org/',
    'aws configure set region us-east-1',
    'redis-cli -h localhost ping',
    'ls -la /work/podium/plugin/claudecode/hooks',
    'https://example.com:8080/path?x=1',
  ]
  for (const command of same)
    test(command, () => {
      expect(redactText(command).text).toBe(command)
      expect(secretPatternNames(command)).toEqual([])
    })
})


// secretPatternNames (#1393): the check that refuses a write. The values are built from pieces so that no scanner reads them as live.
const FILL = 'abcdefghijklmnopqrstuvwxyz0123456789'
const RANDOM = 'q7Zk2LmX9pRt4VbN' + '8cYd1HsW5eAg3JfU'
const PW = 'hunter' + '22'
const keyLine = (edge: 'BEGIN' | 'END') => '-----' + edge + ' RSA PRIVATE' + ' KEY-----'

/** One case for each pattern: its name, a text only it matches, and the part of that text that is the secret. */
const NAMED: [name: string, text: string, secret: string][] = [
  ['private key block', keyLine('BEGIN') + 'MIIEabc' + keyLine('END'), 'MIIEabc'],
  ['password in a URL', 'postgres://app:' + PW + '@db.internal/app', PW],
  ['token in a URL', 'https://' + PW + 'abc@github.com/a/b', PW],
  ['authorization or cookie header', 'Cookie: session=' + PW, PW],
  ['Anthropic API key', 'sk-' + 'ant-' + FILL, FILL],
  ['OpenAI-style API key', 'sk-' + 'proj-' + FILL, FILL],
  ['GitHub token', 'gh' + 'p_' + FILL, FILL],
  ['GitHub fine-grained token', 'github' + '_pat_' + FILL, FILL],
  ['GitLab token', 'gl' + 'pat-' + FILL, FILL],
  ['AWS access key ID', 'AK' + 'IAIOSFODNN7EXAMPLE', 'IOSFODNN7'],
  ['Google API key', 'AI' + 'za' + FILL, FILL],
  ['Slack token', 'xo' + 'xb-' + FILL, FILL],
  ['Stripe secret key', 'sk' + '_live_' + FILL, FILL],
  ['Stripe live publishable key', 'pk' + '_live_' + FILL, FILL],
  ['webhook signing secret', 'wh' + 'sec_' + FILL, FILL],
  ['npm token', 'np' + 'm_' + FILL, FILL],
  ['SendGrid API key', 'S' + 'G.' + FILL + '.' + FILL, FILL],
  ['Twilio API key', 'S' + 'K' + '0123456789abcdef'.repeat(2), '0123456789abcdef'],
  ['JSON Web Token', 'ey' + 'Jhbmljb2Rl.ey' + 'Jhbmljb2Rl.c2lnbmF0', 'c2lnbmF0'],
  ['Bearer token', 'send Bearer ' + FILL, FILL],
  ['Basic authentication credential', 'send Basic ' + 'dXNlcjpwYXNz' + 'd29yZA==', 'dXNlcjpw'],
  ['Azure storage account key', 'AccountKey=' + FILL, FILL],
  ['Azure shared access key', 'SharedAccessKey=' + PW, PW],
  ['password or token command-line option', 'gpg --passphrase ' + PW, PW],
  ['MySQL -p password', 'mysql -uroot -p' + PW, PW],
  ['sshpass password', 'sshpass -p ' + PW + ' ssh host', PW],
  ['short password option of a login command', 'docker login -u me -p ' + PW, PW],
  ['user:password command argument', 'curl -u admin:' + PW + ' x', PW],
  ['OpenSSL pass: value', 'openssl enc -pass pass:' + PW, PW],
  ['cookie command argument', 'curl -b sid=' + PW + ' x', PW],
  ['smbclient user%password', 'smbclient -U user%' + PW, PW],
  ['htpasswd password', 'htpasswd -b file user ' + PW, PW],
  ['npm auth setting', '_auth=' + PW, PW],
  ['secret set by a config command', 'aws configure set aws_secret_access_key ' + PW, PW],
  ['value of a name that means a secret', 'DB_PASSWORD=' + PW, PW],
  ['long random-looking value', 'the seed is ' + RANDOM, RANDOM],
]

describe('secretPatternNames: one name per pattern (#1393)', () => {
  test('every pattern has a case here, so a new one cannot be added without one', () => {
    expect(NAMED.map(([name]) => name)).toEqual([...SECRET_PATTERN_NAMES])
    expect(new Set(SECRET_PATTERN_NAMES).size).toBe(SECRET_PATTERN_NAMES.length)
  })

  for (const [name, text, secret] of NAMED) {
    test(name, () => {
      const found = secretPatternNames('Notes.\n' + text + '\nMore notes.')
      expect(found).toEqual([name])
      expect(found.join(' ').includes(secret)).toBe(false)
    })
  }

  test('names each pattern once, in the order of the list, however often it matched', () => {
    const token = 'gh' + 'p_' + FILL
    const text = ['DB_PASSWORD=' + PW, token, token].join('\n')
    expect(secretPatternNames(text)).toEqual(['GitHub token', 'value of a name that means a secret'])
  })

  test('returns only names from the list, never text it was given', () => {
    const text = NAMED.map(([, t]) => t).join('\n')
    for (const name of secretPatternNames(text)) expect(SECRET_PATTERN_NAMES.includes(name)).toBe(true)
  })
})

describe('secretPatternNames: labels, headers and values it names (#1393)', () => {
  const named = 'value of a name that means a secret'
  const header = 'authorization or cookie header'
  const long = 'long random-looking value'

  const found: [string, string, string][] = [
    ['a random value after the word integrity', 'Data integrity matters. Seed: ' + RANDOM, long],
    ['a random value written as integrity=', 'integrity=' + RANDOM, long],
    ['a cookie with a price later on the line', 'Cookie: session=' + PW + ' and it costs $5', header],
    ['an authorization header with a template later on the line', 'Authorization: Token ' + PW + ' then {{ name }}', header],
    ['two cookies, the first a variable', 'Cookie: a=$A; session=' + PW + PW, header],
    ['a bold label with its colon inside', '**Password:** ' + PW, named],
    ['a bold label with its colon outside', '**Password**: ' + PW, named],
    ['an underscored bold label with its colon inside', '__Password:__ ' + PW, named],
    ['an underscored bold label with its colon outside', '__Password__: ' + PW, named],
    ['a code label', '`password`: ' + PW, named],
    ['a code label with its colon inside', '`password:` ' + PW, named],
    ['an italic label', '*Password:* ' + PW, named],
    ['a bold value', 'password: **' + PW + '**', named],
    ['a bold header name', '**Cookie:** session=' + PW + ' for $5', header],
  ]
  for (const [name, text, expected] of found) test(name, () => expect(secretPatternNames(text)).toContain(expected))
})

describe('secretPatternNames: text that holds no secret (#1393)', () => {
  const clean = [
    '',
    'The server keeps the current version and every version a mirror still names as its base.',
    'Run the tests in plugin/core/ before the pull request, then open server/src/storage/types.ts.',
    'The worktree is at /Users/someone/dev/claude-dashboard/.claude/worktrees/issue-319.',
    'Fixed in commit e709a440 (full: e709a4407eb90e8d3f1a2b4c5d6e7f8091a2b3c4).',
    'The memory id is 550e8400-e29b-41d4-a716-446655440000 and its owner has another.',
    'The digest is 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08.',
    'Set the password in Admin, then rotate the token.\n- a list item\n@@ not a hunk @@',
    'word '.repeat(2000),
    'Authorization: Bearer $TOKEN',
    'Authorization: Bearer ${token} and it costs $5',
    'Authorization: $AUTH',
    'Authorization: Token {{ token }}',
    'x-api-key: ${API_KEY}',
    'Cookie: session=$SESSION; Path=/',
    '**Authorization:** Bearer $TOKEN',
    '`Authorization: Bearer $TOKEN`',
    '**Password:** $PASSWORD',
    '"integrity": "sha512-' + RANDOM + RANDOM + '=="',
    'integrity=sha384-' + RANDOM + RANDOM,
    'The `DB_PASSWORD` variable holds it.',
  ]
  for (const text of clean) test(text.slice(0, 60) || 'an empty text', () => expect(secretPatternNames(text)).toEqual([]))
})

// Pinned so that it is a known thing: the long-value rule reads some ordinary names as values. A path segment that starts after
// a dot, has digits and has no break for 24 characters or more can be one.
describe('secretPatternNames: a known false positive in a path (#1393)', () => {
  test('a long relative path with digits', () => {
    const text = 'see .claude/worktrees/issue-1393-secret-pattern-check'
    expect(redactText(text).redactions).toBe(1)
    expect(secretPatternNames(text)).toEqual(['long random-looking value'])
  })
})

describe('secretPatternNames: private key blocks (#1393)', () => {
  const body = 'MIIEowIBAAKCAQEA' + FILL

  test('a block over several lines is named, and its body may be named as a long value too', () => {
    const text = ['key:', keyLine('BEGIN'), body, RANDOM, keyLine('END'), 'after'].join('\n')
    expect(secretPatternNames(text)).toEqual(['private key block', 'long random-looking value'])
  })

  test('what follows the END line is still checked', () => {
    const text = [keyLine('BEGIN'), 'abc', keyLine('END'), 'DB_PASSWORD=' + PW].join('\n')
    expect(secretPatternNames(text)).toEqual(['private key block', 'value of a name that means a secret'])
  })

  test('a block with no END line, and Windows line ends', () => {
    expect(secretPatternNames(keyLine('BEGIN') + '\r\nabc')).toEqual(['private key block'])
  })

  test('a BEGIN line far from its END line on one long line', () => {
    expect(secretPatternNames(keyLine('BEGIN') + ' x'.repeat(3000) + keyLine('END'))).toContain('private key block')
  })

  const setting = 'DB_PASSWORD=' + PW
  const around: [string, string][] = [
    ['a password setting on the line after a BEGIN line', 'A key starts with ' + keyLine('BEGIN') + '\n' + setting],
    ['a password setting on an END line', keyLine('BEGIN') + '\nabc\n' + keyLine('END') + ' ' + setting],
    ['a password setting and a BEGIN line on one line', setting + ' ' + keyLine('BEGIN')],
  ]
  for (const [name, text] of around) test(name, () => expect(secretPatternNames(text)).toContain('value of a name that means a secret'))
})

describe('secretPatternNames: a long line (#1393)', () => {
  // The line is read in windows of 2,000 characters that overlap by 1,000, so every offset here lies on or near a cut.
  const offsets: number[] = []
  // Few enough to stay quick under a harness's test runner, with its default time limit per test.
  for (let at = 700; at <= 5000; at += 487) offsets.push(at)
  for (const edge of [1000, 2000, 3000]) for (const d of [-30, -10, 0, 10]) offsets.push(edge + d)

  for (const filler of ['x ', 'x']) {
    test('finds every pattern wherever it sits, filled with ' + JSON.stringify(filler), () => {
      const long = filler.repeat(6000 / filler.length)
      for (const [name, text] of NAMED) {
        for (const at of offsets) {
          const found = secretPatternNames(long.slice(0, at) + ' ' + text + ' ' + long.slice(at))
          if (!found.includes(name)) expect(name + ' at ' + at).toBe('found')
        }
      }
    })
  }

  test('finds a secret across the 1,000th character of a long line', () => {
    const line = 'x'.repeat(995) + ' DB_PASSWORD= ' + PW + ' ' + 'y '.repeat(2000)
    expect(secretPatternNames(line)).toContain('value of a name that means a secret')
  })

  test('finds a command whose password option is 900 characters after its name', () => {
    const line = 'z '.repeat(800) + 'mysql ' + 'a '.repeat(450) + '-p' + PW + ' ' + 'z '.repeat(800)
    expect(secretPatternNames(line)).toContain('MySQL -p password')
  })

  test('a cut does not turn a piece of a long path into a value', () => {
    const line = 'see /srv/podium/data and plugin/core/diffRedact.ts, then 550e8400-e29b-41d4-a716-446655440000. '.repeat(200)
    expect(secretPatternNames(line)).toEqual([])
  })

  // Slowness is judged by how the time grows, not by a clock limit (#1633): 100,000 characters of dotted keywords take 0.35 s on a
  // fast machine, and took more than 4 s on a busy CI runner. One call on a text 8 times longer is timed against 8 calls on the
  // short one, the same number of characters, so the growth is 1 for a linear function, 8 for a quadratic one and 64 for a cubic
  // one. The two timings take turns, so a slow machine slows both alike, and each keeps its fastest run, so a pause in some runs
  // is ignored. The texts are short, so that a run takes a few milliseconds and some runs finish without a pause.
  const TIMES_LONGER = 8
  const growth = (unit: string, shortLength: number): number => {
    const make = (length: number): string => unit.repeat(Math.ceil(length / unit.length)).slice(0, length)
    const short = make(shortLength)
    const long = make(shortLength * TIMES_LONGER)
    const timed = (text: string, calls: number): number => {
      const start = performance.now()
      for (let i = 0; i < calls; i++) secretPatternNames(text)
      const took = performance.now() - start
      // Hundreds of times the usual: stop at once instead of running the other timings of it.
      if (took > 1000) throw new Error(`secretPatternNames took ${Math.round(took)} ms for ${calls} call(s) on ${text.length} characters`)
      return took
    }
    let fastestShort = Infinity
    let fastestLong = Infinity
    // A slow version stops after a second, so that the test fails with the growth and not at the runner's own time limit.
    const stopAt = performance.now() + 1000
    for (let i = 0; i < 30 && (i === 0 || performance.now() < stopAt); i++) {
      fastestShort = Math.min(fastestShort, timed(short, TIMES_LONGER))
      fastestLong = Math.min(fastestLong, timed(long, 1))
    }
    return fastestLong / Math.max(fastestShort, 0.01)
  }
  // The most growth a test accepts: between linear and quadratic, and between quadratic and cubic.
  const LINEAR = 3
  const QUADRATIC = 24

  // The time a long line takes is the number of windows times the time of one, so each is held on its own. This is the time of one:
  // the lines here fit in one window (1,000 characters, or 2,000 when they are quick to read). Some rules search the rest of the line
  // from every keyword or command name, which is quadratic and which the window keeps small. The keyed rule's old pattern was cubic
  // (#1393).
  const runs: [name: string, unit: string, shortLength: number, limit: number][] = [
    ['one run of letters', 'a', 250, LINEAR],
    ['a run of dotted letters', 'a.', 125, QUADRATIC],
    ['a run of keywords', 'token', 125, QUADRATIC],
    ['a run of dotted keywords', 'pw.', 125, QUADRATIC],
    ['a base64 blob', RANDOM, 250, LINEAR],
    ['a command name over and over', 'curl -u ', 125, QUADRATIC],
  ]
  for (const [name, unit, shortLength, limit] of runs) {
    test('the time to read one window does not grow too fast on ' + name, () => expect(growth(unit, shortLength)).toBeLessThan(limit))
  }

  // And this is the number of windows: lines of 4,000 and 32,000 characters that are quick to read, with a cut in the middle of a
  // token and with cuts moved to a space.
  for (const unit of ['a', 'x ']) {
    test('the time grows with the length of a long line, filled with ' + JSON.stringify(unit), () => expect(growth(unit, 4000)).toBeLessThan(LINEAR))
  }

  // A window that covered the whole line would find this one, as redactText does, and would cost seconds on a long run of keywords.
  test('a line longer than a window is not read whole', () => {
    const line = 'mysql ' + 'a '.repeat(1100) + '-p' + PW
    expect(redactText(line).redactions).toBe(1)
    expect(secretPatternNames(line)).not.toContain('MySQL -p password')
  })
})

// The keyed rule once matched what stands before the keyword too, so its cost grew with the cube of a long run of name
// characters: 3,000 of these took 2.5 s and 6,000 took 21 s (#1393). Locally it now takes a few milliseconds.
describe('redactText: a long run of keywords (#1393)', () => {
  test('is redacted quickly', () => {
    const start = Date.now()
    redactText('pw.'.repeat(1000))
    expect(Date.now() - start).toBeLessThan(1000)
  })

  test('still takes the whole name before the keyword into account', () => {
    expect(redactText('MY_APP.DB_PASSWORD=hunter22').text).toBe('MY_APP.DB_PASSWORD=[redacted]')
  })
})

// Known false positives, pinned (a maintainer decision): prose after a label or header name that means a secret reads as one.
describe('secretPatternNames: known false positives in prose (#1393)', () => {
  test('prose after a secret-like label', () => {
    expect(secretPatternNames('Password: must be at least 12 characters.')).toEqual(['value of a name that means a secret'])
  })
  test('prose after a header name', () => {
    expect(secretPatternNames('Authorization: only an Admin may remove a group.')).toEqual(['authorization or cookie header'])
  })
})

describe('redactText: more line shapes (#1453)', () => {
  const lines: [name: string, line: string, expected: string][] = [
    // Text before a private key marker.
    ['a setting before a BEGIN line', 'DB_PASSWORD=' + PW + ' ' + keyLine('BEGIN'), 'DB_PASSWORD=[redacted] [redacted]'],
    // The word integrity.
    ['a long value on a line that says integrity', 'Data integrity matters. Seed: ' + RANDOM, 'Data integrity matters. Seed: [redacted]'],
    ['a long value beside an integrity hash', 'integrity="sha384-' + RANDOM + RANDOM + '" seed ' + RANDOM, 'integrity="sha384-' + RANDOM + RANDOM + '" seed [redacted]'],
    ['a long value written as integrity=', 'integrity=' + RANDOM, '[redacted]'],
    // A header followed by a reference.
    ['a cookie header with a price after it', 'Cookie: session=' + PW + ' and it costs $5', 'Cookie: [redacted]'],
    ['a header with a template after it', 'Authorization: Token ' + PW + ' then {{ name }}', 'Authorization: [redacted]'],
    ['a header with the mark after it', 'x-api-key: ' + PW + ' was [redacted]', 'x-api-key: [redacted]'],
    ['two cookies, the first a variable', 'Cookie: a=$A; session=' + PW + PW, 'Cookie: [redacted]'],
    // Markdown around a label.
    ['a bold label with its colon inside', '**Password:** ' + PW, '**Password:** [redacted]'],
    ['a bold label with its colon outside', '**Password**: ' + PW, '**Password**: [redacted]'],
    ['an underscored bold label with its colon inside', '__Password:__ ' + PW, '__Password:__ [redacted]'],
    ['an underscored bold label with its colon outside', '__Password__: ' + PW, '__Password__: [redacted]'],
    ['a code label', '`password`: ' + PW, '`password`: [redacted]'],
    ['a code label with its colon inside', '`password:` ' + PW, '`password:` [redacted]'],
    ['an italic label', '*Password:* ' + PW, '*Password:* [redacted]'],
    ['a bold label and a code value', '**API key**, `api_key:` `' + PW + '`', '**API key**, `api_key:` `[redacted]`'],
    ['a bold label and a bold value', '**Password:** **' + PW + '**', '**Password:** [redacted]'],
  ]
  for (const [name, line, expected] of lines) {
    test(name, () => {
      const r = redactText(line)
      expect(r.text).toBe(expected)
      expect(r.redactions).toBeGreaterThan(0)
      // What has been redacted once does not change again.
      expect(redactText(r.text).text).toBe(expected)
      expect(secretPatternNames(line).length).toBeGreaterThan(0)
    })
  }

  test('a diff line with text before a BEGIN marker keeps its prefix, counts both and hides the body', () => {
    const r = redactDiff(['+DB_PASSWORD=' + PW + ' ' + keyLine('BEGIN'), '+MIIEabc', '+' + keyLine('END')].join('\n'))
    expect(r.text).toBe('+DB_PASSWORD=[redacted] [redacted]\n+[redacted]\n+[redacted]')
    expect(r.redactions).toBe(2)
  })
})

describe('redactText: ordinary text that looks like those shapes (#1453)', () => {
  const same = [
    'Data integrity matters. Run the tests in plugin/core/ before the pull request.',
    '      "integrity": "sha512-' + RANDOM + RANDOM + '==",',
    '      integrity sha512-' + RANDOM + RANDOM + '==',
    '  resolution: {integrity: sha512-' + RANDOM + RANDOM + '==}',
    'integrity=sha384-' + RANDOM + RANDOM,
    'data-integrity=sha384-' + RANDOM + RANDOM,
    '<script src="https://cdn.example.com/a.js" integrity="sha384-' + RANDOM + RANDOM + '" crossorigin="anonymous">',
    'Authorization: Bearer $TOKEN',
    'Authorization: Bearer ${token} and it costs $5',
    'Authorization: Token {{ token }}',
    'Authorization: Bot ${process.env.BOT_TOKEN}',
    'Authorization: SSWS ${apiToken}',
    'Authorization: AWS4-HMAC-SHA256 Credential=$KEY_ID/scope, SignedHeaders=host;x-amz-date, Signature=$SIGNATURE',
    '  headers: { authorization: `Bearer ${token}` },',
    '  authorization = `token ${t}`',
    '**Authorization:** Bearer $TOKEN',
    '`Authorization: Bearer $TOKEN`',
    'Set-Cookie: sid=${id}; Path=/api/v1/sessions; Domain=console.example.com; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly',
    'Cookie: session=$SESSION; theme=dark',
    '**Password:** $PASSWORD',
    '**Password:** **$PASSWORD**',
    '**Password:** <your password>',
    '**Password:** ******',
    '`token`: string',
    '**auth**: true',
    '**Passwords:** are kept hashed.',
    'The `DB_PASSWORD` variable holds it.',
    'Use `password`, `token` or `secret` for this.',
  ]
  for (const text of same) {
    test(text.slice(0, 80), () => {
      expect(redactText(text)).toEqual({ text, redactions: 0 })
    })
  }
})

describe('redactText: text before a BEGIN marker that holds no secret is kept (#1453)', () => {
  for (const before of ['A key file starts with this line: ', '"private_key": "', 'PRIVATE_KEY="']) {
    test(before, () => expect(redactText(before + keyLine('BEGIN'))).toEqual({ text: before + '[redacted]', redactions: 1 }))
  }
})

// Pinned so that it is a known thing: prose after a code label reads as a value, as prose after a plain label does.
describe('redactText: a known false positive after a code label (#1453)', () => {
  test('the first word after it is redacted', () => {
    expect(redactText('`secret`: each one is optional.').text).toBe('`secret`: [redacted] one is optional.')
  })
})

describe('redactText: long runs beside a label or a header (#1453)', () => {
  const slow: [string, string][] = [
    ['a label and a long run of spaces', 'password:' + ' '.repeat(20_000)],
    ['a label and a long run of emphasis marks', 'password' + '*'.repeat(20_000)],
    ['a label repeated with emphasis marks', '**pw:** '.repeat(2_000)],
    ['a header with many parts', 'Cookie: ' + 'a=$A; '.repeat(3_000)],
    ['a header part with a long name', 'Cookie: a=$A; ' + 'integrity'.repeat(2_000)],
  ]
  for (const [name, line] of slow) {
    test('stays within its time limit on ' + name, () => {
      const start = Date.now()
      redactText(line)
      secretPatternNames(line)
      expect(Date.now() - start).toBeLessThan(4000)
    })
  }
})

describe('redactDiff: a key block that starts where another ends (#1453)', () => {
  const BEGIN = keyLine('BEGIN')
  const END = keyLine('END')
  const body = 'MIIEowIBAAKC' + 'AQEAfake'
  const two: [name: string, lines: string[], expected: string[], redactions: number][] = [
    ['on the closing line of a block', [BEGIN, 'abc', END + ' ' + BEGIN, body, END, 'after'], ['[redacted]', '[redacted]', '[redacted]', '[redacted]', '[redacted]', 'after'], 2],
    ['with nothing between the two markers', [BEGIN, 'abc', END + BEGIN, body, END, 'after'], ['[redacted]', '[redacted]', '[redacted]', '[redacted]', '[redacted]', 'after'], 2],
    ['after a whole block on one line', [BEGIN + 'abc' + END + ' ' + BEGIN, body, END, 'after'], ['[redacted] [redacted]', '[redacted]', '[redacted]', 'after'], 2],
    ['after a setting and a whole block', ['DB_PASSWORD=' + PW + ' ' + BEGIN + 'abc' + END + ' ' + BEGIN, body, END], ['DB_PASSWORD=[redacted] [redacted] [redacted]', '[redacted]', '[redacted]'], 3],
  ]
  for (const [name, lines, expected, redactions] of two) {
    test(name, () => {
      const r = redactText(lines.join('\n'))
      expect(r.text.split('\n')).toEqual(expected)
      expect(r.redactions).toBe(redactions)
      expect(secretPatternNames(lines.join('\n'))).toContain('private key block')
    })
  }

  test('the same in a diff, with the line prefixes kept', () => {
    const r = redactDiff(['+' + BEGIN, '+abc', '+' + END + ' ' + BEGIN, '+' + body, '+' + END, ' after'].join('\n'))
    expect(r.text).toBe(['+[redacted]', '+[redacted]', '+[redacted]', '+[redacted]', '+[redacted]', ' after'].join('\n'))
  })

  test('a block that is closed on the line it starts on opens nothing', () => {
    const text = BEGIN + 'abc' + END + ' ' + BEGIN + 'def' + END + '\nafter'
    expect(redactText(text)).toEqual({ text: '[redacted] [redacted]\nafter', redactions: 2 })
  })
})

describe('redactText: a header name in Markdown (#1453)', () => {
  const lines: [name: string, line: string, expected: string][] = [
    ['bold, colon outside', '**Cookie**: session=' + PW, '**Cookie**: [redacted]'],
    ['underscored bold, colon outside', '__Cookie__: session=' + PW, '__Cookie__: [redacted]'],
    ['underscored bold, colon inside', '__Cookie:__ session=' + PW, '__Cookie:[redacted]'],
    ['italic with an underscore', '_Cookie_: session=' + PW, '_Cookie_: [redacted]'],
    ['italic with an asterisk', '*Set-Cookie*: sid=' + PW, '*Set-Cookie*: [redacted]'],
    ['code', '`x-api-key`: ' + PW, '`x-api-key`: [redacted]'],
    ['in a list item', '- **Authorization**: ' + PW, '- **Authorization**: [redacted]'],
    ['after an underscored name that is not a header', 'self._cookie = jar, Cookie: session=' + PW, 'self._cookie = jar, Cookie: [redacted]'],
  ]
  for (const [name, line, expected] of lines) {
    test(name, () => {
      const r = redactText(line)
      expect(r.text).toBe(expected)
      expect(redactText(r.text).text).toBe(expected)
      expect(secretPatternNames(line)).toContain('authorization or cookie header')
    })
  }

  const same = [
    '**Authorization**: Bearer $TOKEN',
    '`Authorization`: `Bearer ${token}`',
    '__Cookie__: session=$SESSION',
    '**Cookie**',
    '**Cookies** are kept for a day: then they expire.',
    'self._cookie = jar',
    'this.cookie_ = jar;',
    'authorization_ = buildHeader();',
    'const session_cookie = jar',
    'my__cookie: value',
  ]
  for (const text of same) test(text, () => expect(redactText(text)).toEqual({ text, redactions: 0 }))
})

describe('redactText: long runs of markers (#1453)', () => {
  const slow: [string, string][] = [
    ['END markers', (keyLine('END') + ' ').repeat(2_000)],
    ['BEGIN and END markers', (keyLine('BEGIN') + keyLine('END')).repeat(1_000)],
    ['underscores before a header name', '_cookie'.repeat(10_000)],
    ['a header name and emphasis marks', 'cookie' + '*'.repeat(20_000)],
  ]
  for (const [name, line] of slow) {
    test('stays within its time limit on ' + name, () => {
      const start = Date.now()
      redactText(line)
      expect(Date.now() - start).toBeLessThan(4000)
    })
  }
})
