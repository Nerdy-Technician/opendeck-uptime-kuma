'use strict';
/*
 * Uptime Kuma plugin for OpenDeck / Stream Deck (OpenAction + Stream Deck SDK v2 protocol).
 *
 * Reads Uptime Kuma's Prometheus /metrics endpoint, authenticating with an API key
 * (HTTP Basic auth: empty username, API key as password). Read-only by design.
 *
 * Zero dependencies: includes a tiny WebSocket client so it runs on any Node >= 14.
 */

const net = require('net');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { URL } = require('url');

const UUID_MONITOR = 'dev.nerdytech.uptimekuma.monitor';
const UUID_SUMMARY = 'dev.nerdytech.uptimekuma.summary';

// ---------------------------------------------------------------- launch args
const argv = {};
for (let i = 2; i < process.argv.length; i += 2) argv[process.argv[i].replace(/^-+/, '')] = process.argv[i + 1];
const PORT = Number(argv.port);
const PLUGIN_UUID = argv.pluginUUID;
const REGISTER_EVENT = argv.registerEvent || 'registerPlugin';

// ------------------------------------------------------- minimal WebSocket client
function wsFrame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.from([0x80 | opcode, 0x80 | len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  const mask = crypto.randomBytes(4);
  const body = Buffer.alloc(len);
  for (let i = 0; i < len; i++) body[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([head, mask, body]);
}

function openSocket(port, { onopen, onmessage, onclose }) {
  const sock = net.connect(port, '127.0.0.1');
  const key = crypto.randomBytes(16).toString('base64');
  let buf = Buffer.alloc(0);
  let upgraded = false;
  let fragOp = 0;
  let frags = [];

  const api = {
    send(text) {
      if (!sock.destroyed) sock.write(wsFrame(0x1, Buffer.from(text, 'utf8')));
    },
    close() {
      sock.destroy();
    },
  };

  function parseFrames() {
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const op = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        off = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (buf.length < off + maskLen + len) return;
      let payload = buf.slice(off + maskLen, off + maskLen + len);
      if (masked) {
        const m = buf.slice(off, off + 4);
        payload = Buffer.from(payload.map((b, i) => b ^ m[i % 4]));
      }
      buf = buf.slice(off + maskLen + len);

      if (op === 0x8) { sock.destroy(); return; }
      if (op === 0x9) { if (!sock.destroyed) sock.write(wsFrame(0xA, payload)); continue; }
      if (op === 0xA) continue;
      if (op === 0x1 || op === 0x2) {
        if (fin) { if (op === 0x1) onmessage(payload.toString('utf8')); }
        else { fragOp = op; frags = [payload]; }
      } else if (op === 0x0) {
        frags.push(payload);
        if (fin) {
          if (fragOp === 0x1) onmessage(Buffer.concat(frags).toString('utf8'));
          frags = [];
        }
      }
    }
  }

  sock.on('connect', () => {
    sock.write(
      `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\n` +
        `Connection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
    );
  });
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    if (!upgraded) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      const head = buf.slice(0, end).toString('latin1');
      if (!/^HTTP\/1\.1 101/.test(head)) { console.error('WebSocket upgrade failed:', head.split('\r\n')[0]); sock.destroy(); return; }
      upgraded = true;
      buf = buf.slice(end + 4);
      onopen();
    }
    parseFrames();
  });
  sock.on('close', onclose);
  sock.on('error', (e) => console.error('socket error:', e.message));
  return api;
}

// ------------------------------------------------------------------ key renderer
const render_ = require('./render.js');
const HIST_LEN = render_.HIST_LEN;

// ---------------------------------------------------------------- Kuma metrics
const STATUS = { 0: 'down', 1: 'up', 2: 'pending', 3: 'maint' };
const COLORS = { up: '#1f9d55', down: '#d93636', pending: '#e08a00', maint: '#2f6fd1', na: '#555b66', err: '#3b3f47', flash: '#7a1212' };

function httpGet(urlStr, headers, insecure, timeoutMs) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(urlStr); } catch (e) { const err = new Error('Invalid URL'); err.code = 'EBADURL'; return reject(err); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') { const err = new Error('Invalid URL'); err.code = 'EBADURL'; return reject(err); }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method: 'GET', headers, rejectUnauthorized: !insecure, timeout: timeoutMs }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => { const err = new Error('Timeout'); err.code = 'ETIMEDOUT'; req.destroy(err); });
    req.on('error', reject);
    req.end();
  });
}

function unescapeLabel(v) {
  return v.replace(/\\(["\\n])/g, (_, c) => (c === 'n' ? '\n' : c));
}

function parseMetrics(text) {
  const monitors = new Map();
  const lineRe = /^(monitor_status|monitor_response_time|monitor_cert_days_remaining)\{(.*)\}\s+(-?[0-9.eE+-]+|NaN)\s*$/;
  for (const line of text.split('\n')) {
    const m = lineRe.exec(line);
    if (!m) continue;
    const labels = {};
    const labelRe = /(\w+)="((?:[^"\\]|\\.)*)"/g;
    let lm;
    while ((lm = labelRe.exec(m[2]))) labels[lm[1]] = unescapeLabel(lm[2]);
    if (labels.monitor_name === undefined) continue;
    const e = monitors.get(labels.monitor_name) || { name: labels.monitor_name, type: labels.monitor_type, url: labels.monitor_url };
    const v = Number(m[3]);
    if (m[1] === 'monitor_status') e.status = Number.isNaN(v) ? undefined : v;
    else if (m[1] === 'monitor_response_time') e.ping = Number.isNaN(v) || v < 0 ? undefined : v;
    else e.cert = Number.isNaN(v) ? undefined : v;
    monitors.set(labels.monitor_name, e);
  }
  return monitors;
}

function classifyError(e) {
  const code = e && e.code;
  if (code === 'EAUTH') return { short: 'AUTH', long: 'Authentication failed: check the API key.' };
  if (code === 'ENOTFOUND404') return { short: 'URL', long: '/metrics not found: check the base URL.' };
  if (code === 'EBADURL') return { short: 'URL', long: 'Invalid base URL (include http:// or https://).' };
  if (code === 'ENOTCONF') return { short: 'SETUP', long: 'Not configured yet: enter the base URL.' };
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS/.test(String(code))) return { short: 'TLS', long: 'TLS certificate error: enable "Allow self-signed certificate" if this is expected.' };
  if (code === 'ETIMEDOUT') return { short: 'TIMEOUT', long: 'Timed out reaching Uptime Kuma.' };
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === 'EHOSTUNREACH' || code === 'ECONNRESET') return { short: 'OFFLINE', long: "Can't reach Uptime Kuma (" + code + ')' };
  return { short: 'ERROR', long: (e && e.message) || 'Unknown error' };
}

// ----------------------------------------------------------------------- state
let ws = null;
let globalLoaded = false;
let globalSettings = { baseUrl: '', apiKey: '', interval: 30, insecure: false, hostText: false };
const contexts = new Map(); // context -> { action, settings, last }
let piTarget = null; // { action, context } of the most recent Property Inspector
let cache = { at: 0, ok: false, error: null, monitors: new Map() };
let timer = null;
let inflight = null;
const histories = new Map(); // monitor name -> recent statuses
let flashPhase = false;
let flashTimer = null;
const FLASH_MS = 8000;

function send(obj) { if (ws) ws.send(JSON.stringify(obj)); }
function log(msg) { console.log(msg); send({ event: 'logMessage', payload: { message: String(msg) } }); }

function baseUrl() { return String(globalSettings.baseUrl || '').trim().replace(/\/+$/, ''); }
function intervalMs() { return Math.min(3600, Math.max(10, Number(globalSettings.interval) || 30)) * 1000; }

async function fetchOnce() {
  const base = baseUrl();
  if (!base) { const e = new Error('not configured'); e.code = 'ENOTCONF'; throw e; }
  const headers = { 'User-Agent': 'opendeck-uptime-kuma/0.1' };
  const key = String(globalSettings.apiKey || '').trim();
  if (key) headers.Authorization = 'Basic ' + Buffer.from(':' + key).toString('base64');
  const res = await httpGet(base + '/metrics', headers, !!globalSettings.insecure, 8000);
  if (res.status === 401 || res.status === 403) { const e = new Error('auth'); e.code = 'EAUTH'; throw e; }
  if (res.status === 404) { const e = new Error('404'); e.code = 'ENOTFOUND404'; throw e; }
  if (res.status !== 200) { const e = new Error('HTTP ' + res.status); e.code = 'EHTTP'; throw e; }
  return parseMetrics(res.body);
}

function pollNow() {
  if (inflight) return inflight;
  clearTimeout(timer);
  inflight = (async () => {
    try {
      const monitors = await fetchOnce();
      cache = { at: Date.now(), ok: true, error: null, monitors };
      recordHistory(monitors);
    } catch (e) {
      const c = classifyError(e);
      if (c.short !== 'SETUP') log('Uptime Kuma poll failed: ' + c.long);
      cache = { at: Date.now(), ok: false, error: c, monitors: new Map() };
    } finally {
      inflight = null;
      renderAll();
      pushStatusToPI();
      if (contexts.size > 0) timer = setTimeout(pollNow, intervalMs());
    }
  })();
  return inflight;
}

// -------------------------------------------------------------------- rendering
function short(s, n) { s = String(s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

function matchesFilter(name, filter) {
  const parts = String(filter || '').split(',').map((p) => p.trim().toLowerCase()).filter(Boolean);
  if (parts.length === 0) return true;
  const n = name.toLowerCase();
  return parts.some((p) => n.includes(p));
}

function summarize(filter, monitors) {
  let up = 0, down = 0, pending = 0, maint = 0;
  const problems = [];
  for (const m of monitors.values()) {
    if (m.status === undefined || !matchesFilter(m.name, filter)) continue;
    if (m.status === 1) up++;
    else if (m.status === 0) { down++; problems.push(m); }
    else if (m.status === 2) { pending++; problems.push(m); }
    else if (m.status === 3) maint++;
  }
  problems.sort((a, b) => a.status - b.status || a.name.localeCompare(b.name));
  const total = up + down + pending + maint;
  const state = total === 0 ? -1 : down > 0 ? 0 : pending > 0 ? 2 : 1;
  return { up, down, pending, maint, total, state, problems };
}

function pushHist(arr, v) {
  arr.push(v);
  if (arr.length > HIST_LEN) arr.shift();
}

function recordHistory(monitors) {
  for (const [name, m] of monitors) {
    if (!histories.has(name)) histories.set(name, []);
    pushHist(histories.get(name), m.status === undefined ? -1 : m.status);
  }
  for (const [name, arr] of histories) {
    if (!monitors.has(name)) pushHist(arr, -1);
    if (arr.length >= HIST_LEN && arr.every((v) => v === -1)) histories.delete(name);
  }
  for (const ctx of contexts.values()) {
    if (ctx.action !== UUID_SUMMARY) continue;
    if (!ctx.hist) ctx.hist = [];
    pushHist(ctx.hist, summarize(ctx.settings.filter, monitors).state);
  }
}

const ERR_CAPTION = { AUTH: 'CHECK API KEY', URL: 'CHECK URL', TLS: 'CERT ERROR', TIMEOUT: 'NO RESPONSE', OFFLINE: 'UNREACHABLE', ERROR: 'SEE LOG' };
const STATUS_ICON = { up: 'up', down: 'down', pending: 'pending', maint: 'maint', na: 'na' };

function setupSpec() {
  return { color: COLORS.err, icon: 'na', name: 'UPTIME KUMA', value: 'SET UP', caption: 'OPEN KEY SETTINGS', title: 'Set up\nin key\nsettings' };
}
function errorSpec(name, title) {
  const e = cache.error;
  return { color: COLORS.err, icon: 'err', name, value: e.short, caption: ERR_CAPTION[e.short] || '', title: title + '\n' + e.short };
}

function describeMonitor(ctx) {
  const s = ctx.settings;
  const name = String(s.monitor || '').trim();
  const label = String(s.label || '').trim() || name;
  const nm = short(label, 16);
  if (!baseUrl()) return setupSpec();
  if (!name) return { color: COLORS.na, icon: 'na', name: 'MONITOR', value: 'PICK ONE', caption: 'IN KEY SETTINGS', title: 'Pick a\nmonitor' };
  if (!cache.at) return { color: COLORS.na, icon: 'na', name: label, value: '...', caption: 'LOADING', title: nm + '\n…' };
  if (!cache.ok) return errorSpec(label, nm);
  const hist = histories.get(name);
  const m = cache.monitors.get(name);
  if (!m || m.status === undefined) return { color: COLORS.na, icon: 'na', name: label, value: 'N/A', caption: 'NO DATA', title: nm + '\nN/A', hist };
  const st = STATUS[m.status] || 'na';
  const down = m.status === 0 ? 1 : 0;
  const views = ['status'];
  if (m.ping !== undefined) views.push('ping');
  if (m.cert !== undefined) views.push('cert');
  const view = views[(ctx.view || 0) % views.length];
  if (view === 'ping') {
    const ms = Math.round(m.ping);
    return { color: COLORS[st], icon: 'ping', name: label, value: ms + ' MS', caption: 'PING', title: nm + '\n' + ms + ' ms\nping', down, hist };
  }
  if (view === 'cert') {
    const days = Math.floor(m.cert);
    const color = days < 7 ? COLORS.down : days < 21 ? COLORS.pending : COLORS.up;
    return { color, icon: 'cert', name: label, value: days + ' DAYS', caption: 'TLS CERT', title: nm + '\n' + days + ' days\nTLS cert', down, hist };
  }
  const text = { up: 'UP', down: 'DOWN', pending: 'PENDING', maint: 'MAINT', na: 'N/A' }[st];
  const ping = st === 'up' && m.ping !== undefined ? Math.round(m.ping) + ' ms' : '';
  return { color: COLORS[st], icon: STATUS_ICON[st], name: label, value: text, caption: ping, title: nm + '\n' + text + (ping ? '\n' + ping : ''), down, hist };
}

function describeSummary(ctx) {
  const s = ctx.settings;
  const label = String(s.filter || '').trim() || 'KUMA';
  if (!baseUrl()) return setupSpec();
  if (!cache.at) return { color: COLORS.na, icon: 'na', name: label, value: '...', caption: 'LOADING', title: 'Kuma\n…' };
  if (!cache.ok) return errorSpec(label, 'Kuma');
  const sm = summarize(s.filter, cache.monitors);
  const hist = ctx.hist;
  if (sm.total === 0) return { color: COLORS.na, icon: 'na', name: label, value: 'NONE', caption: 'NO MONITORS', title: 'Kuma\nno monitors', hist };
  const view = sm.problems.length ? (ctx.view || 0) % (sm.problems.length + 1) : 0;
  if (view > 0) {
    const p = sm.problems[view - 1];
    const st = STATUS[p.status];
    const text = st === 'down' ? 'DOWN' : 'PENDING';
    return { color: COLORS[st], icon: STATUS_ICON[st], name: p.name, value: text, caption: '', title: short(p.name, 16) + '\n' + text, down: sm.down, hist };
  }
  if (sm.down > 0) return { color: COLORS.down, icon: 'down', name: label, value: sm.down + ' DOWN', caption: 'OF ' + sm.total, title: sm.down + ' DOWN\nof ' + sm.total, down: sm.down, hist };
  if (sm.pending > 0) return { color: COLORS.pending, icon: 'pending', name: label, value: sm.pending + ' PENDING', caption: 'OF ' + sm.total, title: sm.pending + ' PENDING\nof ' + sm.total, down: 0, hist };
  const ok = sm.up + sm.maint;
  return { color: COLORS.up, icon: 'up', name: label, value: 'ALL UP', caption: ok + ' / ' + sm.total, title: 'ALL UP\n' + ok + '/' + sm.total, down: 0, hist };
}

function startFlash(context, ctx) {
  ctx.flashUntil = Date.now() + FLASH_MS;
  send({ event: 'showAlert', context });
  if (flashTimer) return;
  flashTimer = setInterval(() => {
    flashPhase = !flashPhase;
    const now = Date.now();
    let any = false;
    for (const x of contexts.values()) if (x.flashUntil && now < x.flashUntil) any = true;
    renderAll();
    if (!any) {
      clearInterval(flashTimer);
      flashTimer = null;
      flashPhase = false;
      renderAll();
    }
  }, 500);
}

function clearCtxTimers(context) {
  const ctx = contexts.get(context);
  if (!ctx) return;
  clearTimeout(ctx.viewTimer);
  clearTimeout(ctx.pressTimer);
}

function render(context) {
  const ctx = contexts.get(context);
  if (!ctx) return;
  const d = ctx.action === UUID_SUMMARY ? describeSummary(ctx) : describeMonitor(ctx);
  if (d.down !== undefined) {
    if (ctx.prevDown !== undefined && d.down > ctx.prevDown && ctx.settings.flash !== false) startFlash(context, ctx);
    ctx.prevDown = d.down;
  }
  let color = d.color;
  if (ctx.flashUntil && Date.now() < ctx.flashUntil) { if (flashPhase) color = COLORS.flash; }
  else ctx.flashUntil = 0;
  const hostText = !!globalSettings.hostText;
  const sig = [color, hostText ? 'h' : 'i', d.icon, d.name, d.value, d.caption, d.title, d.hist ? d.hist.join(',') : ''].join('|');
  if (ctx.last === sig) return;
  ctx.last = sig;
  const spec = { color, icon: d.icon, name: d.name, value: d.value, caption: d.caption, hist: d.hist, minimal: hostText };
  send({ event: 'setImage', context, payload: { image: render_.keyPngDataUri(spec), target: 0 } });
  send({ event: 'setTitle', context, payload: { title: hostText ? d.title : '', target: 0 } });
}
function renderAll() { for (const c of contexts.keys()) render(c); }

// ------------------------------------------------------------ Property Inspector
function pushStatusToPI() {
  if (!piTarget) return;
  send({
    event: 'sendToPropertyInspector',
    action: piTarget.action,
    context: piTarget.context,
    payload: {
      cmd: 'status',
      ok: cache.ok,
      polled: !!cache.at,
      message: cache.ok ? 'Connected. ' + cache.monitors.size + ' monitor(s) found.' : cache.error ? cache.error.long : 'Not checked yet.',
      monitors: cache.ok ? [...cache.monitors.keys()].sort((a, b) => a.localeCompare(b)) : [],
    },
  });
}

// -------------------------------------------------------------- event handling
function applyGlobal(s) {
  globalSettings = Object.assign({ baseUrl: '', apiKey: '', interval: 30, insecure: false, hostText: false }, s || {});
  globalLoaded = true;
  if (contexts.size > 0) pollNow();
}

function handle(msg) {
  switch (msg.event) {
    case 'didReceiveGlobalSettings':
      applyGlobal(msg.payload && msg.payload.settings);
      break;
    case 'willAppear': {
      contexts.set(msg.context, { action: msg.action, settings: (msg.payload && msg.payload.settings) || {}, last: null });
      render(msg.context);
      if (globalLoaded) { if (!cache.at || Date.now() - cache.at > 5000) pollNow(); else if (!timer) timer = setTimeout(pollNow, intervalMs()); }
      break;
    }
    case 'willDisappear':
      clearCtxTimers(msg.context);
      contexts.delete(msg.context);
      if (contexts.size === 0) {
        clearTimeout(timer);
        timer = null;
      }
      break;
    case 'didReceiveSettings': {
      const ctx = contexts.get(msg.context);
      if (ctx) { ctx.settings = (msg.payload && msg.payload.settings) || {}; render(msg.context); }
      break;
    }
    case 'keyDown': {
      const ctx = contexts.get(msg.context);
      const s = (ctx && ctx.settings) || {};
      const mode = s.onPress || 'open';
      if (mode === 'cycle' && ctx) {
        // short press cycles the info shown, long press opens the dashboard (handled on keyUp)
        ctx.longFired = false;
        clearTimeout(ctx.pressTimer);
        ctx.pressTimer = setTimeout(() => {
          ctx.longFired = true;
          if (baseUrl()) send({ event: 'openUrl', payload: { url: baseUrl() + '/dashboard' } });
        }, 600);
      } else if (mode === 'open' && baseUrl()) {
        send({ event: 'openUrl', payload: { url: baseUrl() + '/dashboard' } });
      } else {
        pollNow().then(() => send({ event: cache.ok ? 'showOk' : 'showAlert', context: msg.context }));
      }
      break;
    }
    case 'keyUp': {
      const ctx = contexts.get(msg.context);
      if (ctx && ctx.pressTimer) {
        clearTimeout(ctx.pressTimer);
        ctx.pressTimer = null;
        if (!ctx.longFired) {
          ctx.view = (ctx.view || 0) + 1;
          clearTimeout(ctx.viewTimer);
          ctx.viewTimer = setTimeout(() => { ctx.view = 0; render(msg.context); }, 8000);
          render(msg.context);
        }
      }
      break;
    }
    case 'propertyInspectorDidAppear':
      piTarget = { action: msg.action, context: msg.context };
      pushStatusToPI();
      break;
    case 'propertyInspectorDidDisappear':
      if (piTarget && piTarget.context === msg.context) piTarget = null;
      break;
    case 'sendToPlugin': {
      piTarget = { action: msg.action, context: msg.context };
      const cmd = msg.payload && msg.payload.cmd;
      if (cmd === 'reload') send({ event: 'getGlobalSettings', context: PLUGIN_UUID });
      else if (cmd === 'test') pollNow();
      else pushStatusToPI();
      break;
    }
    default:
      break;
  }
}

// ----------------------------------------------------------------------- start
if (!PORT || !PLUGIN_UUID) {
  console.error('Usage: node plugin.js -port <port> -pluginUUID <uuid> -registerEvent <event> -info <json>');
  process.exit(1);
}

ws = openSocket(PORT, {
  onopen() {
    send({ event: REGISTER_EVENT, uuid: PLUGIN_UUID });
    send({ event: 'getGlobalSettings', context: PLUGIN_UUID });
    log('Uptime Kuma plugin started');
  },
  onmessage(text) {
    let msg;
    try { msg = JSON.parse(text); } catch (e) { return; }
    try { handle(msg); } catch (e) { console.error('handler error:', e); }
  },
  onclose() { process.exit(0); },
});
