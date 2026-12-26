// What the browser's pages answer when a run hangs (#1461). scripts/e2e-watchdog.mjs runs it in the Cypress container, before it stops it, and keeps what it prints in hang.txt:
// a page that answers says which command Cypress is in, so the wait is Cypress's; one that does not has stopped running. It asks through Chrome's own debugging port, on which
// Cypress listens too, and changes nothing. A command's arguments are never printed: one may hold a secret.
const { mkdirSync, readdirSync, readFileSync, writeFileSync } = require('node:fs');

const LIMIT_MS = 5000;

/** The debugging port from a running browser's arguments, read from /proc (the container is Linux), so no program is looked up on PATH. */
function debuggingPort() {
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    try {
      const port = /--remote-debugging-port=(\d+)/.exec(readFileSync(`/proc/${pid}/cmdline`, 'utf8'))?.[1];
      // As a number, so nothing but a port can reach the address the probe asks.
      if (port) return Number(port);
    } catch {
      // The process ended while the list was read.
    }
  }
}

/** Calls one method of a page's debugger. Rejects when there is no answer in LIMIT_MS. */
const call = (url, method, params) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const done = (settle, value) => {
      clearTimeout(timer);
      ws.close();
      settle(value);
    };
    const timer = setTimeout(() => done(reject, new Error(`no answer in ${LIMIT_MS / 1000} s`)), LIMIT_MS);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
    ws.onerror = () => done(reject, new Error('the connection failed'));
    ws.onmessage = (m) => {
      const answer = JSON.parse(m.data);
      if (answer.id === 1) done(resolve, answer.result);
    };
  });

/** Read in Cypress's runner: the test and the command it is in. Any other page answers with only its state. */
const STATE = `(() => {
  const C = window.Cypress, cmd = C?.cy?.state?.('current');
  return JSON.stringify({ ready: document.readyState, test: C?.currentTest?.titlePath?.join(' > '), command: cmd?.get?.('name'), commandState: cmd?.state, hook: C?.cy?.state?.('hookId') });
})()`;

(async () => {
  const port = debuggingPort();
  if (!port) return console.log('no browser is running');
  const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(LIMIT_MS) })).json();
  for (const page of pages.filter((p) => p.webSocketDebuggerUrl)) {
    const say = (what) => console.log(`${page.type} ${page.url}: ${what}`);
    try {
      const answer = await call(page.webSocketDebuggerUrl, 'Runtime.evaluate', { expression: STATE });
      say(answer?.result?.value ?? JSON.stringify(answer));
      if (page.type !== 'page') continue;
      const shot = await call(page.webSocketDebuggerUrl, 'Page.captureScreenshot', {});
      mkdirSync('/out/screenshots', { recursive: true });
      writeFileSync('/out/screenshots/hang.png', Buffer.from(shot.data, 'base64'));
    } catch (err) {
      say(err.message);
    }
  }
})().catch((err) => console.log(`the browser did not answer: ${err.message}`));
