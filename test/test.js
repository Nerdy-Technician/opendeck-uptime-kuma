const http = require('http');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawn } = require('child_process');
const assert = require('assert');

const KEY = 'testkey';
const kumaState = { google: 1 };
const metricsText = () => [
  '# HELP monitor_status Monitor Status (1 = UP, 0 = DOWN, 2 = PENDING, 3 = MAINTENANCE)',
  '# TYPE monitor_status gauge',
  'monitor_status{monitor_name="Google",monitor_type="http",monitor_url="https://google.com",monitor_hostname="null",monitor_port="null"} ' + kumaState.google,
  'monitor_status{monitor_name="NAS",monitor_type="ping",monitor_url="https://",monitor_hostname="nas",monitor_port="null"} 0',
  'monitor_status{monitor_name="Pi-hole",monitor_type="dns",monitor_url="https://",monitor_hostname="null",monitor_port="null"} 2',
  'monitor_status{monitor_name="Backup",monitor_type="push",monitor_url="https://",monitor_hostname="null",monitor_port="null"} 3',
  'monitor_status{monitor_name="My \\"Quoted\\" Mon",monitor_type="http",monitor_url="https://x",monitor_hostname="null",monitor_port="null"} 1',
  'monitor_response_time{monitor_name="Google",monitor_type="http",monitor_url="https://google.com",monitor_hostname="null",monitor_port="null"} 45.4',
  'monitor_response_time{monitor_name="NAS",monitor_type="ping",monitor_url="https://",monitor_hostname="nas",monitor_port="null"} -1',
  'monitor_cert_days_remaining{monitor_name="Google"} 80',
].join('\n') + '\n';

let kumaHits = 0;
const kuma = http.createServer((req, res) => {
  if (req.url !== '/metrics') { res.writeHead(404); return res.end(); }
  kumaHits++;
  const auth = req.headers.authorization || '';
  const want = 'Basic ' + Buffer.from(':' + KEY).toString('base64');
  if (auth !== want) { res.writeHead(401); return res.end('nope'); }
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(metricsText());
});

// ---- mock Stream Deck host (raw websocket server) ----
function sdFrame(op, payload, fin = true) {
  const len = payload.length;
  let head;
  if (len < 126) head = Buffer.from([(fin ? 0x80 : 0) | op, len]);
  else if (len < 65536) { head = Buffer.alloc(4); head[0] = (fin ? 0x80 : 0) | op; head[1] = 126; head.writeUInt16BE(len, 2); }
  else { head = Buffer.alloc(10); head[0] = (fin ? 0x80 : 0) | op; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([head, payload]);
}
const received = [];
let sock = null;
const waiters = [];
function onClientMessage(obj) {
  received.push(obj);
  for (const w of [...waiters]) if (w.pred(obj)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(obj); }
}
function waitFor(pred, ms = 5000) {
  const hit = received.find(pred);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve, reject) => {
    const w = { pred, resolve };
    waiters.push(w);
    setTimeout(() => reject(new Error('timeout waiting')), ms);
  });
}
const toPlugin = (o) => sock.write(sdFrame(1, Buffer.from(JSON.stringify(o))));

const host = http.createServer();
host.on('upgrade', (req, s) => {
  const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  s.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  sock = s;
  let buf = Buffer.alloc(0);
  s.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      assert(buf[1] & 0x80, 'client frames must be masked');
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (buf.length < off + 4 + len) return;
      const m = buf.slice(off, off + 4);
      const p = Buffer.from(buf.slice(off + 4, off + 4 + len).map((b, i) => b ^ m[i % 4]));
      buf = buf.slice(off + 4 + len);
      onClientMessage(JSON.parse(p.toString()));
    }
  });
});

const lastTitle = (ctx) => [...received].reverse().find((m) => m.event === 'setTitle' && m.context === ctx);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function decodePng(dataUri) {
  const buf = Buffer.from(dataUri.split(',')[1], 'base64');
  let off = 8, w, h;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.slice(off + 8, off + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); }
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  return { w, h, px: (x, y) => { const o = y * (1 + w * 3) + 1 + x * 3; return [raw[o], raw[o + 1], raw[o + 2]]; } };
}
const near = (a, b, tol = 2) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

(async () => {
  await new Promise((r) => kuma.listen(0, '127.0.0.1', r));
  await new Promise((r) => host.listen(0, '127.0.0.1', r));
  const kumaPort = kuma.address().port;
  const base = 'http://127.0.0.1:' + kumaPort;

  const child = spawn(process.execPath, [path.join(__dirname, '..', 'dev.nerdytech.uptimekuma.sdPlugin', 'plugin.js'),
    '-port', String(host.address().port), '-pluginUUID', 'TESTUUID', '-registerEvent', 'registerPlugin', '-info', '{"x":1}'],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (d) => process.stdout.write('[plugin] ' + d));
  child.stderr.on('data', (d) => process.stdout.write('[plugin ERR] ' + d));

  const reg = await waitFor((m) => m.event === 'registerPlugin');
  assert.strictEqual(reg.uuid, 'TESTUUID');
  console.log('PASS register');
  await waitFor((m) => m.event === 'getGlobalSettings' && m.context === 'TESTUUID');
  console.log('PASS getGlobalSettings requested');

  const keys = {
    c1: ['dev.nerdytech.uptimekuma.monitor', { monitor: 'Google' }],
    c2: ['dev.nerdytech.uptimekuma.monitor', { monitor: 'NAS', label: 'My NAS box' }],
    c3: ['dev.nerdytech.uptimekuma.summary', {}],
    c4: ['dev.nerdytech.uptimekuma.monitor', { monitor: 'PausedOne' }],
    c5: ['dev.nerdytech.uptimekuma.monitor', { monitor: 'My "Quoted" Mon' }],
    c6: ['dev.nerdytech.uptimekuma.summary', { filter: 'google, nas' }],
    c7: ['dev.nerdytech.uptimekuma.monitor', { monitor: 'Pi-hole' }],
    c8: ['dev.nerdytech.uptimekuma.monitor', { monitor: 'Backup' }],
  };
  // willAppear sent BEFORE global settings arrive; one of them as fragmented frame, one very large
  for (const [ctx, [action, settings]] of Object.entries(keys)) {
    const msg = Buffer.from(JSON.stringify({ event: 'willAppear', action, context: ctx, payload: { settings } }));
    if (ctx === 'c2') { // fragmented
      const h = Math.floor(msg.length / 2);
      sock.write(sdFrame(1, msg.slice(0, h), false));
      sock.write(sdFrame(0, msg.slice(h), true));
    } else if (ctx === 'c5') { // extended 64-bit length: pad payload past 65535 bytes
      const big = Buffer.from(JSON.stringify({ event: 'willAppear', action, context: ctx, payload: { settings, pad: 'x'.repeat(70000) } }));
      sock.write(sdFrame(1, big));
    } else sock.write(sdFrame(1, msg));
  }
  await waitFor((m) => m.event === 'setTitle' && m.context === 'c5');
  assert(received.some((m) => m.event === 'setImage' && m.context === 'c1'), 'initial image drawn');
  console.log('PASS fragmented + 70KB frames parsed; initial image drawn');

  toPlugin({ event: 'didReceiveGlobalSettings', payload: { settings: { baseUrl: base + '/', apiKey: KEY, interval: 10, hostText: true, insecure: false } } });
  await sleep(1200);
  const t = (c) => lastTitle(c).payload.title;
  assert.strictEqual(t('c1'), 'Google\nUP\n45 ms');
  assert.strictEqual(t('c2'), 'My NAS box\nDOWN');
  assert.strictEqual(t('c3'), '1 DOWN\nof 5');
  assert.strictEqual(t('c4'), 'PausedOne\nN/A');
  assert.strictEqual(t('c5'), 'My "Quoted" Mon\nUP');
  assert.strictEqual(t('c6'), '1 DOWN\nof 2');
  assert.strictEqual(t('c7'), 'Pi-hole\nPENDING');
  assert.strictEqual(t('c8'), 'Backup\nMAINT');
  const img = [...received].reverse().find((m) => m.event === 'setImage' && m.context === 'c1');
  assert(img.payload.image.startsWith('data:image/png;base64,'));
  console.log('PASS basic auth (key as password, empty user), trailing slash base URL, parsing, titles for up/down/pending/maint/paused/quoted/summary/filter');

  // Property inspector round trip
  toPlugin({ event: 'propertyInspectorDidAppear', action: keys.c1[0], context: 'c1' });
  const st = await waitFor((m) => m.event === 'sendToPropertyInspector' && m.payload && m.payload.cmd === 'status' && m.payload.ok);
  assert.deepStrictEqual(st.payload.monitors.slice().sort(), ['Backup', 'Google', 'My "Quoted" Mon', 'NAS', 'Pi-hole']);
  console.log('PASS PI status/monitor list:', st.payload.message);

  // keyDown opens dashboard
  toPlugin({ event: 'keyDown', action: keys.c1[0], context: 'c1', payload: { settings: {} } });
  const ou = await waitFor((m) => m.event === 'openUrl');
  assert.strictEqual(ou.payload.url, base + '/dashboard');
  console.log('PASS keyDown -> openUrl', ou.payload.url);

  // bad key
  received.length = 0;
  toPlugin({ event: 'didReceiveGlobalSettings', payload: { settings: { baseUrl: base, apiKey: 'wrong', interval: 10, hostText: true } } });
  await sleep(800);
  assert.strictEqual(t('c1'), 'Google\nAUTH');
  assert.strictEqual(t('c3'), 'Kuma\nAUTH');
  console.log('PASS bad key shows AUTH (no false green)');

  // unreachable
  received.length = 0;
  toPlugin({ event: 'didReceiveGlobalSettings', payload: { settings: { baseUrl: 'http://127.0.0.1:1', apiKey: KEY, interval: 10, hostText: true } } });
  await sleep(800);
  assert.strictEqual(t('c1'), 'Google\nOFFLINE');
  console.log('PASS unreachable shows OFFLINE');

  // wrong path -> 404
  received.length = 0;
  toPlugin({ event: 'didReceiveGlobalSettings', payload: { settings: { baseUrl: base + '/sub', apiKey: KEY, interval: 10, hostText: true } } });
  await sleep(800);
  assert.strictEqual(t('c1'), 'Google\nURL');
  console.log('PASS 404 shows URL');

  // recover + polling interval + willDisappear stops polling
  toPlugin({ event: 'didReceiveGlobalSettings', payload: { settings: { baseUrl: base, apiKey: KEY, interval: 10, hostText: true } } });
  await sleep(600);
  assert.strictEqual(t('c1'), 'Google\nUP\n45 ms');
  // ---- v0.2.0 features ----
  const M = 'dev.nerdytech.uptimekuma.monitor', S = 'dev.nerdytech.uptimekuma.summary';
  const addKey = (ctx, action, settings) => { keys[ctx] = [action, settings]; toPlugin({ event: 'willAppear', action, context: ctx, payload: { settings } }); };
  addKey('c9', M, { monitor: 'Google', onPress: 'cycle' });
  addKey('c10', S, { onPress: 'cycle' });
  addKey('c11', M, { monitor: 'Google', onPress: 'refresh' });
  addKey('c12', M, { monitor: 'Google', flash: false });
  await sleep(300);
  assert.strictEqual(t('c9'), 'Google\nUP\n45 ms');
  const press = async (c) => { toPlugin({ event: 'keyDown', context: c }); await sleep(80); toPlugin({ event: 'keyUp', context: c }); await sleep(150); };

  await press('c9'); assert.strictEqual(t('c9'), 'Google\n45 ms\nping');
  await press('c9'); assert.strictEqual(t('c9'), 'Google\n80 days\nTLS cert');
  await press('c9'); assert.strictEqual(t('c9'), 'Google\nUP\n45 ms');
  console.log('PASS cycle monitor: status -> ping -> cert -> status');

  await press('c10'); assert.strictEqual(t('c10'), 'NAS\nDOWN');
  await press('c10'); assert.strictEqual(t('c10'), 'Pi-hole\nPENDING');
  await press('c10'); assert.strictEqual(t('c10'), '1 DOWN\nof 5');
  console.log('PASS cycle summary: lists problem monitors, down first');

  toPlugin({ event: 'keyDown', context: 'c9' });
  const lp = await waitFor((m) => m.event === 'openUrl', 2000);
  toPlugin({ event: 'keyUp', context: 'c9' });
  await sleep(150);
  assert.strictEqual(lp.payload.url, base + '/dashboard');
  assert.strictEqual(t('c9'), 'Google\nUP\n45 ms');
  console.log('PASS long press opens dashboard without cycling');

  // ---- card + heartbeat strip (host-text mode draws a minimal card) ----
  const imgOf = (c) => [...received].reverse().find((m) => m.event === 'setImage' && m.context === c).payload.image;
  const png = decodePng(imgOf('c11'));
  assert.strictEqual(png.w, 144);
  assert(near(png.px(124, 122), [74, 222, 128], 3), 'newest bar should be up-green: ' + png.px(124, 122));
  const empty = png.px(19, 122);
  assert(empty[1] < 130, 'empty slot should be a dim track: ' + empty);
  const bg = png.px(70, 40);
  assert(bg[0] > 55 && bg[0] < 66 && bg[1] > 148 && bg[1] < 160 && bg[2] > 95 && bg[2] < 106, 'gradient card colour: ' + bg);
  console.log('PASS gradient card and heartbeat strip drawn into key image');

  // ---- drawn-text mode (default): icon + text in the image, empty host title ----
  const whiteIn = (pg, y0, y1) => { let n = 0; for (let y = y0; y < y1; y++) for (let x = 10; x < 134; x++) { const q = pg.px(x, y); if (q[0] >= 200 && q[1] >= 200 && q[2] >= 200) n++; } return n; };
  const hostWhite = whiteIn(png, 58, 76), hostBadge = png.px(72, 24);
  assert.strictEqual(hostWhite, 0, 'host-text mode must not draw text');
  const cfg = (hostText) => ({ baseUrl: base, apiKey: KEY, interval: 10, hostText });
  received.length = 0;
  toPlugin({ event: 'didReceiveGlobalSettings', payload: { settings: cfg(false) } });
  await sleep(1300);
  const ttl = lastTitle('c11');
  assert(ttl && ttl.payload.title === '', 'drawn-text mode clears the host title');
  const png2 = decodePng(imgOf('c11'));
  assert(whiteIn(png2, 58, 76) > 20, 'name text drawn in image: ' + whiteIn(png2, 58, 76));
  assert(whiteIn(png2, 79, 100) > 20, 'value text drawn in image');
  const badge = png2.px(72, 24);
  assert(Math.abs(badge[0] - hostBadge[0]) + Math.abs(badge[1] - hostBadge[1]) + Math.abs(badge[2] - hostBadge[2]) > 15, 'icon badge drawn');
  assert(near(png2.px(124, 122), [74, 222, 128], 3), 'heartbeat strip kept in drawn-text mode');
  console.log('PASS drawn-text mode: icon badge, name and value in the image, empty host title');

  if (process.env.SAVE_IMG_DIR) {
    const dump = (name, c) => fs.writeFileSync(path.join(process.env.SAVE_IMG_DIR, name + '.png'), Buffer.from(imgOf(c).split(',')[1], 'base64'));
    dump('up', 'c1'); dump('down', 'c2'); dump('summary_down', 'c3'); dump('na', 'c4'); dump('quoted', 'c5');
    dump('pending', 'c7'); dump('maint', 'c8');
    await press('c9'); await sleep(100); dump('ping', 'c9');
    await press('c9'); await sleep(100); dump('cert', 'c9');
    await press('c9');
    await press('c10'); await sleep(100); dump('summary_problem', 'c10');
    await press('c10'); await press('c10');
  }

  // errors are drawn too
  received.length = 0;
  toPlugin({ event: 'didReceiveGlobalSettings', payload: { settings: { baseUrl: base, apiKey: 'wrong', interval: 10, hostText: false } } });
  await sleep(900);
  const errPng = decodePng(imgOf('c1'));
  assert(whiteIn(errPng, 79, 100) > 20, 'error value (AUTH) drawn');
  if (process.env.SAVE_IMG_DIR) fs.writeFileSync(path.join(process.env.SAVE_IMG_DIR, 'auth.png'), Buffer.from(imgOf('c1').split(',')[1], 'base64'));
  console.log('PASS error state drawn');

  // back to host-text mode for the remaining title-based tests
  received.length = 0;
  toPlugin({ event: 'didReceiveGlobalSettings', payload: { settings: cfg(true) } });
  await sleep(1300);
  assert.strictEqual(t('c1'), 'Google\nUP\n45 ms');

  // flash on down
  received.length = 0;
  kumaState.google = 0;
  toPlugin({ event: 'sendToPlugin', action: M, context: 'c1', payload: { cmd: 'test' } });
  await waitFor((m) => m.event === 'showAlert' && m.context === 'c1', 3000);
  await sleep(1400);
  const alerted = (c) => received.some((m) => m.event === 'showAlert' && m.context === c);
  assert(alerted('c9') && alerted('c11'), 'monitor keys flash');
  assert(alerted('c3'), 'summary flashes when down count rises');
  assert(!alerted('c12'), 'flash:false key must not flash');
  assert.strictEqual(t('c1'), 'Google\nDOWN');
  assert.strictEqual(t('c12'), 'Google\nDOWN');
  const imgs = new Set(received.filter((m) => m.event === 'setImage' && m.context === 'c1').map((m) => m.payload.image));
  assert(imgs.size >= 2, 'flash alternates images');
  const steady = received.filter((m) => m.event === 'setImage' && m.context === 'c12');
  assert(new Set(steady.map((m) => m.payload.image)).size === 1, 'non-flashing key keeps one image');
  console.log('PASS flash on down (monitor + summary), opt-out respected');

  // no flash on first sight of an already-down monitor, none when staying down
  received.length = 0;
  addKey('c13', M, { monitor: 'NAS' });
  await sleep(300);
  assert(!alerted('c13'), 'no flash for already-down monitor on appear');
  kumaState.google = 1;
  console.log('PASS no flash on appear');

  for (const c of Object.keys(keys)) toPlugin({ event: 'willDisappear', context: c });
  await sleep(300);
  const hits = kumaHits;
  await sleep(1500);
  assert.strictEqual(kumaHits, hits);
  console.log('PASS recovery; polling stops when no keys visible');

  child.kill(); kuma.close(); host.close();
  console.log('ALL TESTS PASSED');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
