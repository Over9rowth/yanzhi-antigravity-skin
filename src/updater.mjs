/**
 * 砚纸研习 · YanZhi Study — Zero-Dependency Manifest & SHA-256 Auto-Updater
 * MIT License · Copyright (c) 2026 Over9rowth
 *
 * Uses Node.js >= 22 built-in fetch() & node:crypto (zero third-party deps,
 * zero GitHub API rate-limit usage, full SHA-256 integrity verification).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const REPO_SLUG = 'Over9rowth/yanzhi-antigravity-skin';
export const DEFAULT_BRANCH = 'main';
export const DEFAULT_INTERVAL_HOURS = 6;

export const TRACKED_FILES = [
  'cli.mjs',
  'config.json',
  'src/daemon.mjs',
  'src/updater.mjs',
  'src/runtime.js',
  'src/theme.css'
];

const OBSOLETE_FILES = ['src/i18n.json'];

const ALLOWED_SET = new Set(TRACKED_FILES);
const DAEMON_RESTART_FILES = new Set(['src/daemon.mjs', 'src/updater.mjs']);

export function getDefaultSources(repo = REPO_SLUG, branch = DEFAULT_BRANCH) {
  return [
    `https://raw.githubusercontent.com/${repo}/${branch}`,
    `https://cdn.jsdelivr.net/gh/${repo}@${branch}`
  ];
}

export function normalizeLfBuffer(buf) {
  return Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
}

export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(normalizeLfBuffer(buf)).digest('hex');
}

export function sha256File(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return sha256Buffer(fs.readFileSync(filePath));
  } catch {
    return null;
  }
}

export function parseSemver(ver) {
  const m = String(ver || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!m) return [0, 0, 0];
  return [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)];
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

export function bumpSemver(current, spec = 'patch') {
  const raw = String(spec || 'patch').trim();
  if (/^v?\d+\.\d+\.\d+$/.test(raw)) {
    return raw.replace(/^v/, '');
  }
  const [maj, min, pat] = parseSemver(current || '1.0.0');
  if (raw === 'major') return `${maj + 1}.0.0`;
  if (raw === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    return fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : fallback;
  } catch {
    return fallback;
  }
}

export function readLocalManifest(baseDir) {
  return readJsonSafe(path.join(baseDir, 'manifest.json'), null);
}

export function readUpdateState(baseDir) {
  return readJsonSafe(path.join(baseDir, 'update_state.json'), {});
}

export function writeUpdateState(baseDir, patch) {
  const statePath = path.join(baseDir, 'update_state.json');
  const next = { ...readUpdateState(baseDir), ...patch };
  try {
    fs.writeFileSync(statePath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  } catch {}
  return next;
}

export function mergeConfigPreservingUser(remoteDefaults, userConfig) {
  const base = remoteDefaults && typeof remoteDefaults === 'object' ? remoteDefaults : {};
  const user = userConfig && typeof userConfig === 'object' ? userConfig : {};
  const features = {
    ...(base.features || {}),
    ...(user.features || {})
  };
  delete features.i18n;
  return {
    ...base,
    ...user,
    features
  };
}

export function generateManifest(repoDir, { version, notes = '', repo = REPO_SLUG, branch = DEFAULT_BRANCH } = {}) {
  const prev = readLocalManifest(repoDir);
  const resolvedVersion = version
    ? bumpSemver(prev?.version || '1.0.0', version)
    : (prev?.version || '1.0.0');

  const files = {};
  for (const rel of TRACKED_FILES) {
    const abs = path.join(repoDir, ...rel.split('/'));
    if (!fs.existsSync(abs)) {
      throw new Error(`Missing tracked file: ${rel}`);
    }
    const buf = normalizeLfBuffer(fs.readFileSync(abs));
    files[rel] = {
      sha256: sha256Buffer(buf),
      bytes: buf.length
    };
  }

  const manifest = {
    schemaVersion: 1,
    name: repo.split('/')[1] || 'yanzhi-antigravity-skin',
    version: resolvedVersion,
    releasedAt: new Date().toISOString(),
    repo,
    branch,
    notes: notes || prev?.notes || '',
    files
  };

  fs.writeFileSync(path.join(repoDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

async function fetchBuffer(url, timeoutMs = 12000) {
  const res = await fetch(url, {
    headers: {
      'Cache-Control': 'no-cache',
      'User-Agent': 'YanZhi-Antigravity-Skin-Updater/1.0'
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  const ab = await res.arrayBuffer();
  return Buffer.from(ab);
}

function resolveSources(config, localManifest) {
  if (Array.isArray(config?.updateSources) && config.updateSources.length > 0) {
    return config.updateSources.map((s) => String(s).replace(/\/+$/, '')).filter(Boolean);
  }
  const repo = localManifest?.repo || REPO_SLUG;
  const branch = localManifest?.branch || DEFAULT_BRANCH;
  return getDefaultSources(repo, branch);
}

async function fetchRemoteManifest(sources, timeoutMs = 12000) {
  const errors = [];
  const bust = `?t=${Date.now()}`;
  for (const base of sources) {
    try {
      const buf = await fetchBuffer(`${base}/manifest.json${bust}`, timeoutMs);
      const parsed = JSON.parse(buf.toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || !parsed.version || !parsed.files || typeof parsed.files !== 'object') {
        throw new Error('Invalid manifest schema');
      }
      return { manifest: parsed, source: base };
    } catch (err) {
      errors.push(`${base}: ${err?.message || String(err)}`);
    }
  }
  throw new Error(`无法获取远程更新清单 (${errors.join(' | ')})`);
}

async function fetchFileFromSources(relPath, preferredSource, allSources, timeoutMs = 15000) {
  const ordered = [preferredSource, ...allSources.filter((s) => s !== preferredSource)];
  const bust = `?t=${Date.now()}`;
  const errors = [];
  for (const base of ordered) {
    try {
      return await fetchBuffer(`${base}/${relPath}${bust}`, timeoutMs);
    } catch (err) {
      errors.push(`${base}: ${err?.message || String(err)}`);
    }
  }
  throw new Error(`下载 ${relPath} 失败 (${errors.join(' | ')})`);
}

export function shouldRunScheduledCheck(installDir, config) {
  if (!config || config.enabled === false) return false;
  if (config.autoUpdate === false) return false;
  const intervalHours = Number(config.autoUpdateIntervalHours);
  const hours = Number.isFinite(intervalHours) ? Math.min(168, Math.max(0.5, intervalHours)) : DEFAULT_INTERVAL_HOURS;
  const state = readUpdateState(installDir);
  const last = state.lastCheckedAt ? Date.parse(state.lastCheckedAt) : 0;
  if (!Number.isFinite(last) || last <= 0) return true;
  return Date.now() - last >= hours * 3600 * 1000;
}

export async function checkAndApplyUpdate(installDir, {
  checkOnly = false,
  force = false,
  timeoutMs = 12000
} = {}) {
  const configPath = path.join(installDir, 'config.json');
  const config = readJsonSafe(configPath, {});
  const localManifest = readLocalManifest(installDir);
  const localVersion = localManifest?.version || '0.0.0';
  const sources = resolveSources(config, localManifest);
  const nowIso = new Date().toISOString();

  let remoteManifest;
  let source;
  try {
    const res = await fetchRemoteManifest(sources, timeoutMs);
    remoteManifest = res.manifest;
    source = res.source;
  } catch (err) {
    writeUpdateState(installDir, {
      lastCheckedAt: nowIso,
      lastError: err?.message || String(err)
    });
    return {
      ok: false,
      updated: false,
      localVersion,
      error: err?.message || String(err)
    };
  }

  const remoteVersion = String(remoteManifest.version);
  const cmp = compareSemver(remoteVersion, localVersion);
  const hasUpdate = force || cmp > 0;

  if (!hasUpdate || checkOnly) {
    writeUpdateState(installDir, {
      lastCheckedAt: nowIso,
      lastKnownRemoteVersion: remoteVersion,
      lastSource: source,
      lastError: null
    });
    return {
      ok: true,
      updated: false,
      updateAvailable: cmp > 0,
      localVersion,
      remoteVersion,
      source,
      notes: remoteManifest.notes || ''
    };
  }

  const stageDir = path.join(installDir, `.update-tmp-${Date.now()}`);
  const staged = [];
  try {
    const entries = Object.entries(remoteManifest.files);
    const toDownload = [];
    for (const [rel, meta] of entries) {
      if (!ALLOWED_SET.has(rel)) {
        throw new Error(`拒绝未知文件路径: ${rel}`);
      }
      if (!meta || typeof meta.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(meta.sha256)) {
        throw new Error(`文件哈希格式无效: ${rel}`);
      }
      const localAbs = path.join(installDir, ...rel.split('/'));
      const localHash = sha256File(localAbs);
      if (force || localHash !== meta.sha256.toLowerCase()) {
        toDownload.push({ rel, meta });
      }
    }

    fs.mkdirSync(stageDir, { recursive: true });
    for (const { rel, meta } of toDownload) {
      const rawBuf = await fetchFileFromSources(rel, source, sources, Math.max(timeoutMs, 15000));
      const buf = normalizeLfBuffer(rawBuf);
      const actualHash = sha256Buffer(buf);
      if (actualHash !== meta.sha256.toLowerCase()) {
        throw new Error(`SHA-256 校验失败: ${rel} (expected ${meta.sha256}, got ${actualHash})`);
      }
      if (typeof meta.bytes === 'number' && buf.length !== meta.bytes) {
        throw new Error(`文件字节数不匹配: ${rel} (expected ${meta.bytes}, got ${buf.length})`);
      }
      if (rel.endsWith('.json')) {
        JSON.parse(buf.toString('utf8'));
      }
      const stageFile = path.join(stageDir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(stageFile), { recursive: true });
      fs.writeFileSync(stageFile, buf);
      staged.push({ rel, buf });
    }

    const changedFiles = [];
    for (const { rel, buf } of staged) {
      const targetAbs = path.join(installDir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
      if (rel === 'config.json') {
        const remoteCfg = JSON.parse(buf.toString('utf8'));
        const existingCfg = readJsonSafe(targetAbs, {});
        const merged = mergeConfigPreservingUser(remoteCfg, existingCfg);
        fs.writeFileSync(targetAbs, JSON.stringify(merged, null, 2) + '\n', 'utf8');
      } else {
        const tmpTarget = `${targetAbs}.new`;
        fs.writeFileSync(tmpTarget, buf);
        try {
          fs.renameSync(tmpTarget, targetAbs);
        } catch {
          fs.copyFileSync(tmpTarget, targetAbs);
          try { fs.unlinkSync(tmpTarget); } catch {}
        }
      }
      changedFiles.push(rel);
    }

    for (const rel of OBSOLETE_FILES) {
      if (!remoteManifest.files[rel]) {
        const obsoleteAbs = path.join(installDir, ...rel.split('/'));
        try {
          if (fs.existsSync(obsoleteAbs)) fs.unlinkSync(obsoleteAbs);
        } catch {}
      }
    }

    fs.writeFileSync(
      path.join(installDir, 'manifest.json'),
      JSON.stringify(remoteManifest, null, 2) + '\n',
      'utf8'
    );

    const daemonRestartRequired = changedFiles.some((f) => DAEMON_RESTART_FILES.has(f));
    writeUpdateState(installDir, {
      lastCheckedAt: nowIso,
      lastUpdatedAt: nowIso,
      lastKnownRemoteVersion: remoteVersion,
      lastSource: source,
      lastChangedFiles: changedFiles,
      lastError: null
    });

    return {
      ok: true,
      updated: true,
      fromVersion: localVersion,
      toVersion: remoteVersion,
      changedFiles,
      daemonRestartRequired,
      source,
      notes: remoteManifest.notes || ''
    };
  } catch (err) {
    writeUpdateState(installDir, {
      lastCheckedAt: nowIso,
      lastError: err?.message || String(err)
    });
    return {
      ok: false,
      updated: false,
      localVersion,
      remoteVersion,
      error: err?.message || String(err)
    };
  } finally {
    try { fs.rmSync(stageDir, { recursive: true, force: true }); } catch {}
  }
}
