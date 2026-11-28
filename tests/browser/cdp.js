// Tiny Chrome DevTools Protocol driver (Node 22+: global WebSocket/fetch).
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

// Never wait forever on a browser that is already going away.
const giveUp = (p, ms) => Promise.race([p, new Promise(r => setTimeout(r, ms))]);

// One DevTools connection to one page: send(), evaluate(), goto(), plus what
// the page reported (errors, dialogs).
function attach(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const opened = new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  const events = [];
  const errors = [];
  const dialogs = [];
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); msg.error ? p.rej(new Error(JSON.stringify(msg.error))) : p.res(msg.result); return; }
    events.push(msg);
    if (msg.method === 'Runtime.exceptionThrown') errors.push('EXCEPTION ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
    if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning'))
      errors.push(msg.params.type.toUpperCase() + ' ' + msg.params.args.map(a => a.value ?? a.description).join(' '));
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') errors.push('LOG ' + msg.params.entry.text + ' ' + (msg.params.entry.url || ''));
    if (msg.method === 'Page.javascriptDialogOpening') {
      // "Leave site? Changes you made may not be saved." Answer "leave" so the
      // run goes on, and let the test see that the page asked (page.dialogs).
      dialogs.push(msg.params.type + ': ' + msg.params.message);
      send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    }
  };
  async function evaluate(expr) {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  async function goto(url) {
    let timer;
    const loaded = new Promise((res, rej) => {
      const t = setInterval(() => { const i = events.findIndex(e => e.method === 'Page.loadEventFired'); if (i >= 0) { events.splice(i, 1); clearInterval(t); res(); } }, 50);
      timer = setTimeout(() => { clearInterval(t); rej(new Error('timeout waiting for the page to load: ' + url)); }, 30000);
    });
    events.length = 0;
    await send('Page.navigate', { url });
    await loaded;
    clearTimeout(timer);
  }
  return { opened, send, evaluate, goto, errors, dialogs, detach: () => ws.close() };
}

async function launch({ browser, port = 9333, profile }) {
  if (typeof WebSocket === 'undefined') throw new Error(`Node 22+ is required (no global WebSocket in ${process.version})`);
  fs.rmSync(profile, { recursive: true, force: true });
  const proc = spawn(browser, [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=1400,900', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  // Keep the tail of the browser's stderr so a failed launch explains itself.
  let stderr = '', exited = null;
  proc.stderr.on('data', (d) => { stderr = (stderr + d).slice(-4000); });
  proc.on('error', (e) => { exited = `could not be started: ${e.message}`; });
  proc.on('exit', (code, signal) => { exited = exited || `exited early (code ${code}, signal ${signal})`; });
  let target;
  for (let i = 0; i < 150 && !target && !exited; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); } catch (e) {}
    if (!target) await new Promise(r => setTimeout(r, 200));
  }
  if (!target) {
    proc.kill();
    throw new Error(`Browser ${exited || 'did not open a debuggable page within 30s'}: ${browser}\n--- browser stderr ---\n${stderr.trim() || '(empty)'}`);
  }
  const page = attach(target.webSocketDebuggerUrl);
  await page.opened;
  await page.send('Runtime.enable'); await page.send('Page.enable'); await page.send('Log.enable');
  // A second tab in the same browser: "the user opened PocketOffice again".
  // It has its own connection, errors and dialogs.
  page.newPage = async (url) => {
    const { targetId } = await page.send('Target.createTarget', { url: 'about:blank' });
    const info = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.id === targetId);
    const other = attach(info.webSocketDebuggerUrl);
    await other.opened;
    await other.send('Runtime.enable'); await other.send('Page.enable');
    other.targetId = targetId;
    other.close = () => page.close();   // closes the browser, as for the first page
    if (url) await other.goto(url);
    return other;
  };
  page.close = async () => { await giveUp(page.send('Browser.close').catch(() => {}), 3000); proc.kill(); };
  return page;
}
module.exports = { launch };
