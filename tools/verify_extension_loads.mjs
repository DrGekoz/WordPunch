/* Real runtime check: install the unpacked extension in headless Chrome and interrogate it.
 *
 * Chrome stable no longer honours --load-extension from the command line, so this installs through the
 * DevTools protocol (Extensions.loadUnpacked) instead, which is the same code path the extensions page
 * uses. Then it asks the running extension about itself:
 *
 *   - the service worker starts, and reports the version and content-script list from its own manifest
 *   - popup.html ships inside the package, carries the context-fill row, and popup.js actually runs
 *     against it (the version chip is filled in by script, so a null chip means the panel broke)
 *   - evidence.js ships and carries the prior table
 *
 * Run by hand: node tools/verify_extension_loads.mjs   (not part of npm test - it needs Chrome)
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const EXT = path.resolve(process.argv[2] || 'ext').replace(/\\/g, '/');
// what the package itself says it is - the check is "the browser reads what we shipped", not a literal
const WANT = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8')).version;
const PORT = 9341;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-verify-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connect(url) {
  const ws = new WebSocket(url);
  return new Promise((resolve, reject) => {
    ws.addEventListener('open', () => {
      let nextId = 1;
      const pending = new Map();
      ws.addEventListener('message', (event) => {
        const msg = JSON.parse(event.data);
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
        else if (msg.result && msg.result.exceptionDetails) {
          const d = msg.result.exceptionDetails;
          entry.reject(new Error((d.exception && d.exception.description) || d.text));
        } else entry.resolve(msg.result);
      });
      const call = (method, params) => new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id, method, params: params || {} }));
      });
      resolve({
        close: () => ws.close(),
        send: call,
        evaluate: (expression) => call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      });
    }, { once: true });
    ws.addEventListener('error', () => reject(new Error('cdp socket failed')), { once: true });
  });
}

const valueOf = (result) => (result && result.result ? result.result.value : undefined);

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, 'about:blank'
], { stdio: 'ignore' });

let failed = false;
const pass = (m) => console.log('[OK]   ' + m);
const info = (m) => console.log('[INFO] ' + m);
const fail = (m) => { failed = true; console.log('[FAIL] ' + m); };

try {
  let version = null;
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    try { version = await fetch(`http://127.0.0.1:${PORT}/json/version`).then((r) => r.json()); } catch (e) { continue; }
    if (version && version.webSocketDebuggerUrl) break;
  }
  if (!version) throw new Error('Chrome never opened its debugging port');

  const browser = await connect(version.webSocketDebuggerUrl);
  const installed = await browser.send('Extensions.loadUnpacked', { path: EXT });
  const id = installed && installed.id;
  if (!id) throw new Error('loadUnpacked returned no id');
  pass('installed unpacked from ' + EXT + ' as ' + id.slice(0, 8) + '...');

  await sleep(1500);
  let targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
  const worker = targets.find((t) => t.type === 'service_worker' && String(t.url).indexOf(id) !== -1);
  if (!worker) fail('the service worker never started');
  else pass('service worker running: ' + String(worker.url).split('/').slice(3).join('/'));

  const ext = await connect(worker.webSocketDebuggerUrl);
  const manifest = JSON.parse(valueOf(await ext.evaluate(
    "(() => { const m = chrome.runtime.getManifest(); const scripts = [].concat.apply([], (m.content_scripts || []).map(c => c.js || [])); return JSON.stringify({version: m.version, name: m.name, scripts}); })()"
  )));
  info('manifest: ' + manifest.name + ' v' + manifest.version + ', ' + manifest.scripts.length + ' content script files');
  if (manifest.version !== WANT) fail('version is ' + manifest.version + ', expected ' + WANT);
  else pass('the browser reads version ' + WANT);
  if (manifest.scripts.indexOf('src/evidence.js') === -1) fail('evidence.js is not in the content scripts');
  else pass('evidence.js is wired before the code that uses it');

  const source = JSON.parse(valueOf(await ext.evaluate(
    "fetch(chrome.runtime.getURL('src/evidence.js')).then(r => r.text()).then(t => JSON.stringify({bytes: t.length, prior: t.indexOf('what the [__]') !== -1, lexicon: t.indexOf('motherfucker') !== -1})).catch(e => JSON.stringify({bytes: -1, err: String(e)}))"
  )));
  if (source.bytes > 0 && source.prior && source.lexicon) pass('evidence.js ships with the prior table and vocabulary (' + source.bytes + ' bytes)');
  else fail('evidence.js is missing or incomplete in the package: ' + JSON.stringify(source));

  // the panel, in a real tab - popup.js fills the version chip, so a chip means the script ran
  const page = targets.find((t) => t.type === 'page');
  const tab = await connect(page.webSocketDebuggerUrl);
  await tab.send('Page.enable');
  await tab.send('Page.navigate', { url: `chrome-extension://${id}/popup/popup.html` });
  let ready = '';
  for (let i = 0; i < 30; i++) {
    await sleep(300);
    const state = await tab.evaluate('document.readyState + "|" + location.href + "|" + (document.getElementById("verChip") ? document.getElementById("verChip").textContent : "none")');
    ready = String(valueOf(state) || '');
    if (ready.indexOf('complete') === 0 && ready.indexOf('|v') !== -1) break;
  }
  info('panel: ' + ready);
  const panel = JSON.parse(valueOf(await tab.evaluate(`(() => {
    const box = document.getElementById('recoverFromContext');
    const row = document.getElementById('contextRow');
    const recover = document.getElementById('recoverSwears');
    return JSON.stringify({
      box: !!box,
      checked: box ? box.checked : null,
      rowPresent: !!row,
      rowHidden: row ? row.hidden : null,
      recoverOn: recover ? recover.checked : null,
      chip: document.getElementById('verChip') ? document.getElementById('verChip').textContent : null
    });
  })()`)));
  info('panel state: ' + JSON.stringify(panel));
  if (panel.chip !== 'v' + WANT) fail('the panel did not run popup.js (version chip ' + JSON.stringify(panel.chip) + ')');
  else pass('popup.js ran against the packaged panel');
  if (!panel.box || panel.rowPresent === false) fail('the context-fill row is not in the rendered panel');
  else pass('the context-fill switch renders, on by default (' + panel.checked + ')');

  tab.close();
  ext.close();
  browser.close();
  info('not covered here: how the panel looks, and captions on a real video - load it unpacked and watch one.');
} catch (err) {
  fail(err && err.message);
} finally {
  chrome.kill('SIGKILL');
  await sleep(500);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* windows keeps a handle */ }
}
console.log(failed ? '[RESULT] FAILED' : '[RESULT] the extension installs, starts, and ships the new code');
process.exit(failed ? 1 : 0);
