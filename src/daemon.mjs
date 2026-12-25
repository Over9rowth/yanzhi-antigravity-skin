#!/usr/bin/env node
/**
 * 砚纸研习 · YanZhi Study — Standalone Clean-Room CDP Daemon
 * MIT License · Copyright (c) 2026 Over9rowth
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { shouldRunScheduledCheck, checkAndApplyUpdate } from './updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');
const CONFIG_PATH = path.join(ROOT_DIR, 'config.json');
const PID_PATH = path.join(ROOT_DIR, 'daemon.pid');
const TOKEN_CACHE_PATH = path.join(ROOT_DIR, 'daily_tokens_cache.json');

const RUN_ONCE = process.argv.includes('--once');

let DatabaseSync = null;
try {
  const sqlite = await import('node:sqlite').catch(() => null);
  if (sqlite && typeof sqlite.DatabaseSync === 'function') {
    DatabaseSync = sqlite.DatabaseSync;
  }
} catch {
  DatabaseSync = null;
}

function readJsonSafe(p, fallback = {}) {
  try {
    return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fallback;
  } catch {
    return fallback;
  }
}

function readTextSafe(p, fallback = '') {
  try {
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : fallback;
  } catch {
    return fallback;
  }
}

function getFileSig(p) {
  try {
    if (!fs.existsSync(p)) return '0:0';
    const st = fs.statSync(p);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return '0:0';
  }
}

// ----------------------------------------------------------------------------
// 1. 轻量级 Protobuf Wire 解析与会话指标提取
// ----------------------------------------------------------------------------
function decodeProto(buf, depth = 0) {
  const fields = [];
  let i = 0;
  while (i < buf.length) {
    let key = 0;
    let shift = 0;
    let b;
    do {
      if (i >= buf.length) return null;
      b = buf[i++];
      key |= (b & 0x7f) << shift;
      shift += 7;
    } while (b >= 0x80 && shift < 35);

    const fn = key >>> 3;
    const wt = key & 7;
    if (fn === 0) return null;

    if (wt === 0) {
      let val = 0n;
      let s = 0n;
      do {
        if (i >= buf.length) return null;
        b = buf[i++];
        val |= BigInt(b & 0x7f) << s;
        s += 7n;
      } while (b >= 0x80 && s < 70n);
      fields.push({ fn, wt, num: Number(val) });
    } else if (wt === 1) {
      if (i + 8 > buf.length) return null;
      i += 8;
      fields.push({ fn, wt });
    } else if (wt === 2) {
      let len = 0;
      let s = 0;
      do {
        if (i >= buf.length) return null;
        b = buf[i++];
        len |= (b & 0x7f) << s;
        s += 7;
      } while (b >= 0x80 && s < 35);
      if (len < 0 || i + len > buf.length) return null;
      const sub = buf.subarray(i, i + len);
      i += len;
      const nested = depth < 3 ? decodeProto(sub, depth + 1) : null;
      fields.push({ fn, wt, buf: sub, nested });
    } else if (wt === 5) {
      if (i + 4 > buf.length) return null;
      i += 4;
      fields.push({ fn, wt });
    } else {
      return null;
    }
  }
  return fields;
}

function getDurationSec(nestedFields) {
  if (!Array.isArray(nestedFields)) return null;
  const sec = nestedFields.find((f) => f.fn === 1 && f.wt === 0)?.num || 0;
  const nano = nestedFields.find((f) => f.fn === 2 && f.wt === 0)?.num || 0;
  const total = sec + nano / 1e9;
  return total > 0 ? total : null;
}

function parseGenMetadataBlob(buf) {
  const top = decodeProto(buf);
  if (!top) return null;
  const wrap = top.find((f) => f.fn === 1 && f.nested);
  if (!wrap) return null;

  const usage = wrap.nested.find((f) => f.fn === 4 && f.nested)?.nested || [];
  const uMap = Object.create(null);
  for (const f of usage) {
    if (f.wt === 0) uMap[f.fn] = f.num;
  }

  const outputTokens = uMap[3] || 0;
  if (outputTokens <= 0) return null;

  const inputUncached = uMap[2] || 0;
  const inputCached = uMap[5] || 0;
  const visibleTokens = uMap[9] || 0;
  const thinkingTokens = uMap[10] || 0;

  const ctxGroup = wrap.nested
    .find((f) => f.fn === 9 && f.nested)
    ?.nested?.find((f) => f.fn === 10 && f.nested)?.nested || [];
  const ctxUsed = ctxGroup.find((f) => f.fn === 1 && f.wt === 0)?.num || 0;
  const ctxLimit = ctxGroup.find((f) => f.fn === 4 && f.wt === 0)?.num || 0;

  const ttftSec = getDurationSec(wrap.nested.find((f) => f.fn === 11 && f.nested)?.nested);
  const durationSec = getDurationSec(wrap.nested.find((f) => f.fn === 12 && f.nested)?.nested);
  const modelField = wrap.nested.find((f) => f.fn === 19 && f.wt === 2);
  const model = modelField ? modelField.buf.toString('utf8') : '';

  let lastStepIdx = null;
  for (const f of wrap.nested) {
    if (f.fn === 20 && f.nested) {
      const k = f.nested.find((x) => x.fn === 1 && x.wt === 2)?.buf?.toString('utf8');
      if (k === 'last_step_index') {
        const v = f.nested.find((x) => x.fn === 2 && x.wt === 2)?.buf?.toString('utf8');
        if (v && /^\d+$/.test(v)) lastStepIdx = parseInt(v, 10);
      }
    }
  }

  return {
    model,
    outputTokens,
    visibleTokens,
    thinkingTokens,
    inputUncached,
    inputCached,
    ctxUsed,
    ctxLimit,
    ttftSec,
    durationSec,
    lastStepIdx
  };
}

function parseStepTimestampMs(buf) {
  const top = decodeProto(buf, 0);
  if (!top) return null;
  const tsMsg = top.find((f) => f.fn === 1 && f.nested);
  if (!tsMsg) return null;
  const sec = tsMsg.nested.find((f) => f.fn === 1 && f.wt === 0)?.num || 0;
  return sec > 1700000000 && sec < 2100000000 ? sec * 1000 : null;
}

function formatLocalDate(tsMs) {
  const dt = new Date(tsMs);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function extractDbDailyTokens(dbPath, fallbackTs) {
  let db = null;
  const perDay = Object.create(null);
  const perDayModels = Object.create(null);
  const recentEvents = [];
  const cutoff8d = Date.now() - 8 * 86400 * 1000;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const stepTsMap = new Map();
    let latestStepTs = fallbackTs;
    for (const s of db.prepare('SELECT idx, metadata FROM steps').all()) {
      if (!s.metadata) continue;
      const ts = parseStepTimestampMs(Buffer.from(s.metadata));
      if (ts) {
        stepTsMap.set(s.idx, ts);
        latestStepTs = ts;
      }
    }
    const gms = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();
    for (const g of gms) {
      if (!g.data) continue;
      const parsed = parseGenMetadataBlob(Buffer.from(g.data));
      if (!parsed) continue;
      let ts = null;
      if (parsed.lastStepIdx != null) {
        if (stepTsMap.has(parsed.lastStepIdx)) {
          ts = stepTsMap.get(parsed.lastStepIdx);
        } else {
          for (let k = parsed.lastStepIdx; k >= 0; k--) {
            if (stepTsMap.has(k)) {
              ts = stepTsMap.get(k);
              break;
            }
          }
        }
      }
      if (!ts) ts = latestStepTs;
      const dateStr = formatLocalDate(ts);
      if (!perDay[dateStr]) perDay[dateStr] = [0, 0, 0, 0, 0, 0];
      const rec = perDay[dateStr];
      rec[0] += parsed.inputUncached;
      rec[1] += parsed.inputCached;
      rec[2] += parsed.outputTokens;
      rec[3] += parsed.thinkingTokens;
      rec[4] += parsed.visibleTokens;
      rec[5] += 1;

      const modelKey = (parsed.model || '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 64) || 'unknown';
      if (!perDayModels[dateStr]) perDayModels[dateStr] = Object.create(null);
      if (!perDayModels[dateStr][modelKey]) perDayModels[dateStr][modelKey] = [0, 0, 0, 0];
      const mRec = perDayModels[dateStr][modelKey];
      mRec[0] += parsed.inputUncached;
      mRec[1] += parsed.inputCached;
      mRec[2] += parsed.outputTokens;
      mRec[3] += 1;

      if (ts >= cutoff8d) {
        const isGemini = !/(claude|anthropic|gpt|openai|\bo1\b|\bo3\b)/i.test(modelKey);
        const netTokens = parsed.inputUncached + parsed.outputTokens;
        const totalTokens = netTokens + parsed.inputCached;
        recentEvents.push([Math.trunc(ts / 1000), netTokens, totalTokens, isGemini ? 1 : 0]);
      }
    }
    return { days: perDay, models: perDayModels, events: recentEvents };
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {}
  }
}

let dailyTokenCache = null;
let lastTokenScanAt = 0;
let cachedTokenStats = null;
let cachedTokenSig = '';

function queryDailyTokenStats(forceRefresh = false) {
  if (!DatabaseSync) return { stats: null, sig: 'no-sqlite' };
  const now = Date.now();
  if (!forceRefresh && cachedTokenStats && now - lastTokenScanAt < 8000) {
    return { stats: cachedTokenStats, sig: cachedTokenSig };
  }
  lastTokenScanAt = now;

  if (!dailyTokenCache) {
    const raw = readJsonSafe(TOKEN_CACHE_PATH, null);
    dailyTokenCache = raw && raw.v === 3 && typeof raw.files === 'object' ? raw : { v: 3, files: {} };
  }

  const convDir = path.join(os.homedir(), '.gemini', 'antigravity', 'conversations');
  if (!fs.existsSync(convDir)) return { stats: null, sig: 'no-dir' };

  let files = [];
  try {
    files = fs.readdirSync(convDir).filter((f) => f.endsWith('.db'));
  } catch {
    return { stats: cachedTokenStats, sig: cachedTokenSig };
  }

  const presentSet = new Set(files);
  let cacheDirty = false;

  for (const oldKey of Object.keys(dailyTokenCache.files)) {
    if (!presentSet.has(oldKey)) {
      delete dailyTokenCache.files[oldKey];
      cacheDirty = true;
    }
  }

  for (const file of files) {
    const fp = path.join(convDir, file);
    let st;
    try {
      st = fs.statSync(fp);
    } catch {
      continue;
    }
    const sig = `${Math.trunc(st.mtimeMs)}:${st.size}`;
    const existing = dailyTokenCache.files[file];
    if (existing && existing.sig === sig && existing.days && existing.models) continue;

    const extracted = extractDbDailyTokens(fp, st.mtimeMs);
    if (extracted) {
      dailyTokenCache.files[file] = { sig, days: extracted.days, models: extracted.models, events: extracted.events };
      cacheDirty = true;
    }
  }

  if (cacheDirty) {
    try {
      fs.writeFileSync(TOKEN_CACHE_PATH, JSON.stringify(dailyTokenCache), 'utf8');
    } catch {}
  }

  const totalsByDay = Object.create(null);
  const modelsByDay = Object.create(null);
  let grandTotal = 0;
  let totalCalls = 0;

  const cutoff5hSec = Math.trunc((now - 5 * 3600 * 1000) / 1000);
  const cutoff7dSec = Math.trunc((now - 7 * 86400 * 1000) / 1000);
  const rolling = {
    nowMs: now,
    gemini5hNet: 0,
    gemini5hTotal: 0,
    gemini5hCalls: 0,
    gemini7dNet: 0,
    gemini7dTotal: 0,
    gemini7dCalls: 0,
    all5hNet: 0,
    all7dNet: 0,
    oldest5hGeminiTsMs: 0
  };

  for (const entry of Object.values(dailyTokenCache.files)) {
    if (!entry || !entry.days) continue;
    if (Array.isArray(entry.events)) {
      for (const ev of entry.events) {
        if (!Array.isArray(ev) || ev.length < 4) continue;
        const tsSec = Number(ev[0]) || 0;
        const net = Number(ev[1]) || 0;
        const tot = Number(ev[2]) || 0;
        const isGem = Number(ev[3]) === 1;
        if (tsSec >= cutoff7dSec) {
          rolling.all7dNet += net;
          if (isGem) {
            rolling.gemini7dNet += net;
            rolling.gemini7dTotal += tot;
            rolling.gemini7dCalls += 1;
          }
        }
        if (tsSec >= cutoff5hSec) {
          rolling.all5hNet += net;
          if (isGem) {
            rolling.gemini5hNet += net;
            rolling.gemini5hTotal += tot;
            rolling.gemini5hCalls += 1;
            const tsMs = tsSec * 1000;
            if (!rolling.oldest5hGeminiTsMs || tsMs < rolling.oldest5hGeminiTsMs) {
              rolling.oldest5hGeminiTsMs = tsMs;
            }
          }
        }
      }
    }
    for (const [dateStr, arr] of Object.entries(entry.days)) {
      if (!Array.isArray(arr) || arr.length < 6) continue;
      if (!totalsByDay[dateStr]) totalsByDay[dateStr] = [0, 0, 0, 0, 0, 0];
      const dst = totalsByDay[dateStr];
      dst[0] += Number(arr[0]) || 0;
      dst[1] += Number(arr[1]) || 0;
      dst[2] += Number(arr[2]) || 0;
      dst[3] += Number(arr[3]) || 0;
      dst[4] += Number(arr[4]) || 0;
      dst[5] += Number(arr[5]) || 0;
    }
    if (entry.models) {
      for (const [dateStr, mMap] of Object.entries(entry.models)) {
        if (!mMap || typeof mMap !== 'object') continue;
        if (!modelsByDay[dateStr]) modelsByDay[dateStr] = Object.create(null);
        for (const [mKey, mArr] of Object.entries(mMap)) {
          if (!Array.isArray(mArr) || mArr.length < 4) continue;
          if (!modelsByDay[dateStr][mKey]) modelsByDay[dateStr][mKey] = [0, 0, 0, 0];
          const md = modelsByDay[dateStr][mKey];
          md[0] += Number(mArr[0]) || 0;
          md[1] += Number(mArr[1]) || 0;
          md[2] += Number(mArr[2]) || 0;
          md[3] += Number(mArr[3]) || 0;
        }
      }
    }
  }

  const sortedDates = Object.keys(totalsByDay).sort();
  const recentDates = sortedDates.slice(-365);
  const days = Object.create(null);
  const dayModels = Object.create(null);
  for (const d of recentDates) {
    const a = totalsByDay[d];
    const total = a[0] + a[1] + a[2];
    grandTotal += total;
    totalCalls += a[5];
    days[d] = [total, a[0], a[1], a[2], a[3], a[5]];

    const mRaw = modelsByDay[d];
    if (mRaw) {
      const mOut = Object.create(null);
      for (const [mk, mv] of Object.entries(mRaw)) {
        mOut[mk] = [mv[0] + mv[1] + mv[2], mv[0] + mv[2], mv[2], mv[3]];
      }
      dayModels[d] = mOut;
    }
  }

  const today = formatLocalDate(now);
  const sig = `${today}|v3|${recentDates.length}|${grandTotal}|${totalCalls}|${rolling.gemini5hCalls}|${rolling.gemini5hNet}|${rolling.gemini7dNet}`;
  cachedTokenSig = sig;
  cachedTokenStats = { today, grandTotal, totalCalls, days, dayModels, rolling };
  return { stats: cachedTokenStats, sig };
}

function queryConversationMetrics(cascadeId) {
  if (!DatabaseSync || !/^[0-9a-f-]{36}$/i.test(cascadeId || '')) {
    return null;
  }
  const dbPath = path.join(os.homedir(), '.gemini', 'antigravity', 'conversations', `${cascadeId}.db`);
  if (!fs.existsSync(dbPath)) return null;

  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx DESC LIMIT 80').all();
    let latest = null;
    let totalOutputTokens = 0;
    let turnCount = 0;

    for (const row of rows) {
      if (!row.data) continue;
      const parsed = parseGenMetadataBlob(Buffer.from(row.data));
      if (!parsed) continue;
      turnCount++;
      totalOutputTokens += parsed.outputTokens;
      if (!latest) latest = parsed;
    }

    if (!latest) return null;
    const totalIn = latest.inputUncached + latest.inputCached;
    const cacheHitPct = totalIn > 0 ? (latest.inputCached / totalIn) * 100 : null;
    const tokPerSec = latest.durationSec && latest.durationSec > 0 ? latest.outputTokens / latest.durationSec : null;

    return {
      cascadeId,
      model: latest.model,
      outputTokens: latest.outputTokens,
      visibleTokens: latest.visibleTokens,
      thinkingTokens: latest.thinkingTokens,
      inputUncached: latest.inputUncached,
      inputCached: latest.inputCached,
      cacheHitPct,
      ctxUsed: latest.ctxUsed,
      ctxLimit: latest.ctxLimit || 256000,
      ttftSec: latest.ttftSec,
      durationSec: latest.durationSec,
      tokPerSec,
      totalOutputTokens,
      turnCount
    };
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch {}
  }
}

// ----------------------------------------------------------------------------
// 2. CDP 端口发现与增量载荷构建
// ----------------------------------------------------------------------------
function resolveCdpPort() {
  const home = os.homedir();
  let portFile;
  if (process.platform === 'win32') {
    portFile = path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Antigravity', 'DevToolsActivePort');
  } else if (process.platform === 'darwin') {
    portFile = path.join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort');
  } else {
    portFile = path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Antigravity', 'DevToolsActivePort');
  }

  try {
    if (fs.existsSync(portFile)) {
      const firstLine = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/)[0];
      const p = parseInt(firstLine, 10);
      if (p > 0) return p;
    }
  } catch {}

  const argvPath = path.join(home, '.antigravity', 'argv.json');
  try {
    if (fs.existsSync(argvPath)) {
      const m = fs.readFileSync(argvPath, 'utf8').match(/"remote-debugging-port"\s*:\s*(\d+)/);
      if (m && parseInt(m[1], 10) > 0) return parseInt(m[1], 10);
    }
  } catch {}

  return 9222;
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 2000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
  });
}

let cachedSig = '';
let cachedScript = '';
let cachedVersion = '';

function isAntigravityTarget(t) {
  if (!t || t.type !== 'page' || !t.webSocketDebuggerUrl || !t.url) return false;
  const u = String(t.url);
  if (/^(devtools|data|about|blob|chrome|chrome-extension|edge):/i.test(u)) return false;
  return /^(https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)|file:\/\/|antigravity:\/\/|vscode-file:\/\/)/i.test(u);
}

function buildInjectBundle(forceRebuild = false) {
  const manifestPath = path.join(ROOT_DIR, 'manifest.json');
  const files = [
    CONFIG_PATH,
    manifestPath,
    path.join(SRC_DIR, 'theme.css'),
    path.join(SRC_DIR, 'runtime.js')
  ];
  const tokenRes = queryDailyTokenStats(forceRebuild);
  const sig = files.map(getFileSig).join('|') + '|' + tokenRes.sig;
  if (!forceRebuild && sig === cachedSig && cachedScript) {
    return { changed: false, script: cachedScript, version: cachedVersion };
  }

  const config = readJsonSafe(CONFIG_PATH, { enabled: true });
  const manifestVer = readJsonSafe(manifestPath, null)?.version || '1.3.0';
  const cssText = readTextSafe(path.join(SRC_DIR, 'theme.css'), '');
  const runtimeTpl = readTextSafe(path.join(SRC_DIR, 'runtime.js'), '');
  const tokenStats = tokenRes.stats;

  const digest = crypto
    .createHash('sha256')
    .update(cssText + runtimeTpl + JSON.stringify(config) + tokenRes.sig)
    .digest('hex')
    .slice(0, 8);
  const version = `yanzhi-${manifestVer}-${digest}`;
  const payload = {
    version,
    enabled: config.enabled !== false,
    config,
    cssText,
    tokenStats
  };

  cachedSig = sig;
  cachedVersion = version;
  cachedScript = runtimeTpl.replace('__YZ_BOOT__', () => JSON.stringify(payload));
  return { changed: true, script: cachedScript, version };
}

// ----------------------------------------------------------------------------
// 3. WebSocket CDP 会话池管理
// ----------------------------------------------------------------------------
const clients = new Map();

function sendCdp(ws, id, method, params = {}) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ id, method, params }));
  }
}

function attachTarget(target, script, version) {
  if (clients.has(target.id)) return;
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  const state = { id: target.id, ws, msgSeq: 1, injectedVersion: '' };
  clients.set(target.id, state);

  ws.addEventListener('open', () => {
    sendCdp(ws, state.msgSeq++, 'Runtime.enable');
    sendCdp(ws, state.msgSeq++, 'Runtime.addBinding', { name: '__yzMetricsQuery' });
    sendCdp(ws, state.msgSeq++, 'Runtime.evaluate', { expression: script, silent: true });
    state.injectedVersion = version;
  });

  ws.addEventListener('message', (ev) => {
    try {
      const msg = JSON.parse(String(ev.data));
      if (msg.method === 'Runtime.bindingCalled' && msg.params?.name === '__yzMetricsQuery') {
        const req = JSON.parse(msg.params.payload || '{}');
        if (req.wantDaily) {
          const fresh = queryDailyTokenStats(true);
          if (fresh.stats) {
            sendCdp(ws, state.msgSeq++, 'Runtime.evaluate', {
              expression: `window.__yzOnDailyTokensResult && window.__yzOnDailyTokensResult(${JSON.stringify(fresh.stats)})`,
              silent: true
            });
          }
        }
        const metrics = queryConversationMetrics(req.cascadeId);
        if (metrics) {
          sendCdp(ws, state.msgSeq++, 'Runtime.evaluate', {
            expression: `window.__yzOnMetricsResult && window.__yzOnMetricsResult(${JSON.stringify(metrics)})`,
            silent: true
          });
        }
      }
    } catch {}
  });

  const cleanup = () => {
    clients.delete(target.id);
  };
  ws.addEventListener('close', cleanup);
  ws.addEventListener('error', cleanup);
}

async function syncOnce(forceInject = false) {
  const port = resolveCdpPort();
  const { changed, script, version } = buildInjectBundle(forceInject);
  let targets = [];
  try {
    targets = await fetchJson(`http://127.0.0.1:${port}/json/list`);
  } catch {
    return { reachable: false, port, injected: 0 };
  }

  const pages = targets.filter(isAntigravityTarget);
  const activeIds = new Set(pages.map((p) => p.id));
  for (const [cid, state] of clients.entries()) {
    if (!activeIds.has(cid)) {
      try { state.ws.close(); } catch {}
      clients.delete(cid);
    }
  }

  for (const p of pages) {
    const existing = clients.get(p.id);
    if (!existing) {
      attachTarget(p, script, version);
    } else if (changed || forceInject || existing.injectedVersion !== version) {
      sendCdp(existing.ws, existing.msgSeq++, 'Runtime.evaluate', { expression: script, silent: true });
      existing.injectedVersion = version;
    }
  }
  return { reachable: true, port, pages: pages.length, version };
}

if (RUN_ONCE) {
  const res = await syncOnce(true);
  await new Promise((r) => setTimeout(r, 400));
  for (const c of clients.values()) {
    try { c.ws.close(); } catch {}
  }
  console.log(JSON.stringify(res));
  process.exit(0);
}

// ----------------------------------------------------------------------------
// 4. 单实例 PID 锁与守护轮询
// ----------------------------------------------------------------------------
try {
  if (fs.existsSync(PID_PATH)) {
    const oldPid = parseInt(fs.readFileSync(PID_PATH, 'utf8').trim(), 10);
    if (oldPid > 0 && oldPid !== process.pid) {
      try {
        process.kill(oldPid, 0);
        process.exit(0);
      } catch {}
    }
  }
  fs.writeFileSync(PID_PATH, String(process.pid), 'utf8');
} catch {}

function removePid() {
  try {
    if (fs.existsSync(PID_PATH) && fs.readFileSync(PID_PATH, 'utf8').trim() === String(process.pid)) {
      fs.unlinkSync(PID_PATH);
    }
  } catch {}
}
process.on('exit', removePid);
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

function cleanupLegacySessionHook() {
  try {
    const hookDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'yanzhi-skin-hook');
    if (fs.existsSync(hookDir)) {
      fs.rmSync(hookDir, { recursive: true, force: true });
    }
  } catch {}
}

cleanupLegacySessionHook();
await syncOnce(true);
setInterval(() => {
  syncOnce(false).catch(() => {});
}, 2000);

// ----------------------------------------------------------------------------
// 5. 后台静默自动热更新（按 config.autoUpdate 与冷却周期校验 manifest SHA-256）
// ----------------------------------------------------------------------------
let updateInFlight = false;
async function maybeAutoUpdate() {
  if (updateInFlight) return;
  const cfg = readJsonSafe(CONFIG_PATH, { enabled: true });
  if (!shouldRunScheduledCheck(ROOT_DIR, cfg)) return;
  updateInFlight = true;
  try {
    const res = await checkAndApplyUpdate(ROOT_DIR, { checkOnly: false, force: false });
    if (res && res.updated) {
      if (res.daemonRestartRequired) {
        removePid();
        const cliPath = path.join(ROOT_DIR, 'cli.mjs');
        if (fs.existsSync(cliPath)) {
          const child = spawn(process.execPath, ['--no-warnings', cliPath, 'restart-daemon'], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true
          });
          child.unref();
        }
        process.exit(0);
      } else {
        await syncOnce(true).catch(() => {});
      }
    }
  } catch {
    // 离线或网络异常时静默保留当前版本
  } finally {
    updateInFlight = false;
  }
}

setTimeout(() => {
  maybeAutoUpdate().catch(() => {});
}, 30 * 1000);

setInterval(() => {
  maybeAutoUpdate().catch(() => {});
}, 30 * 60 * 1000);
