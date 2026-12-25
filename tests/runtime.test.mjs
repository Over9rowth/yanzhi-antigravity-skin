/**
 * 砚纸研习 · YanZhi Study — Runtime & Packaging Sanity Tests (Zero Dependencies, Node built-in test runner)
 * Run: node --test tests/runtime.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { TRACKED_FILES, mergeConfigPreservingUser } from '../src/updater.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function extractFunc(src, name) {
  const idx = src.indexOf(`function ${name}(`);
  assert.ok(idx !== -1, `Missing function ${name}`);
  let i = src.indexOf('{', idx);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(idx, i + 1);
    }
  }
  throw new Error(`Unclosed function ${name}`);
}

test('No custom i18n dictionary or engine remains', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'src', 'i18n.json')), false);
  assert.equal(TRACKED_FILES.includes('src/i18n.json'), false);
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
  assert.equal('i18n' in (cfg.features || {}), false);
  const merged = mergeConfigPreservingUser(cfg, { features: { i18n: true, theme: false } });
  assert.equal('i18n' in merged.features, false);
  assert.equal(merged.features.theme, false);
  const runtime = fs.readFileSync(path.join(ROOT, 'src', 'runtime.js'), 'utf8');
  assert.equal(runtime.includes('lookupTranslation'), false);
  assert.equal(runtime.includes('DYNAMIC_RULES'), false);
});

test('Effort normalization and tiers support both official Chinese and English labels', () => {
  const runtime = fs.readFileSync(path.join(ROOT, 'src', 'runtime.js'), 'utf8');
  const code = [
    extractFunc(runtime, 'normalizeEffortKey'),
    extractFunc(runtime, 'effortTierFromKey'),
    extractFunc(runtime, 'parseOrchPlannerText'),
    '({ normalizeEffortKey, effortTierFromKey, parseOrchPlannerText })'
  ].join('\n');
  const { normalizeEffortKey, effortTierFromKey, parseOrchPlannerText } = vm.runInNewContext(code);

  assert.equal(normalizeEffortKey(' 低 '), 'low');
  assert.equal(normalizeEffortKey('中'), 'medium');
  assert.equal(normalizeEffortKey('高'), 'high');
  assert.equal(normalizeEffortKey(' 极高 '), 'xhigh');
  assert.equal(normalizeEffortKey('超高'), 'xhigh');
  assert.equal(normalizeEffortKey('最大'), 'max');
  assert.equal(normalizeEffortKey('Extra High'), 'xhigh');

  assert.equal(effortTierFromKey('低'), 0);
  assert.equal(effortTierFromKey('中'), 1);
  assert.equal(effortTierFromKey('高'), 2);
  assert.equal(effortTierFromKey('极高'), 3);
  assert.equal(effortTierFromKey('最大'), 3);
  assert.equal(effortTierFromKey('XHigh'), 3);
  assert.equal(effortTierFromKey('unknown'), null);

  assert.deepEqual({ ...parseOrchPlannerText('Gemini Neon 极高') }, { base: 'Gemini Neon', effortKey: 'xhigh' });
  assert.deepEqual({ ...parseOrchPlannerText('Gemini Carbon 高') }, { base: 'Gemini Carbon', effortKey: 'high' });
  assert.deepEqual({ ...parseOrchPlannerText('Gemini Neon Extra High') }, { base: 'Gemini Neon', effortKey: 'xhigh' });
});

test('Quota duration and percentage parsers handle official EN/ZH formats', () => {
  const runtime = fs.readFileSync(path.join(ROOT, 'src', 'runtime.js'), 'utf8');
  const code = [
    extractFunc(runtime, 'parseDurationToMs'),
    extractFunc(runtime, 'extractPercentFromBlock'),
    '({ parseDurationToMs, extractPercentFromBlock })'
  ].join('\n');
  const { parseDurationToMs, extractPercentFromBlock } = vm.runInNewContext(code);

  assert.equal(parseDurationToMs('Weekly limit 39% left Resets in 4d 12h'), (4 * 86400 + 12 * 3600) * 1000);
  assert.equal(parseDurationToMs('5h limit 剩余 66% 重置于 2小时34分'), (2 * 3600 + 34 * 60) * 1000);
  assert.equal(parseDurationToMs('每周限额 剩余 33% 4天11小时后重置'), (4 * 86400 + 11 * 3600) * 1000);
  assert.equal(extractPercentFromBlock('Weekly limit 剩余 39%'), 39);
  assert.equal(extractPercentFromBlock('5h limit 64% left'), 64);
  assert.equal(extractPercentFromBlock('已用 64%'), 36);
});

test('CDP target filter accepts local Antigravity pages and rejects external browser tabs', () => {
  const daemon = fs.readFileSync(path.join(ROOT, 'src', 'daemon.mjs'), 'utf8');
  const fnCode = extractFunc(daemon, 'isAntigravityTarget') + '\nisAntigravityTarget;';
  const isAntigravityTarget = vm.runInNewContext(fnCode);

  assert.equal(isAntigravityTarget({ type: 'page', webSocketDebuggerUrl: 'ws://1', url: 'http://127.0.0.1:49291/?project=outside' }), true);
  assert.equal(isAntigravityTarget({ type: 'page', webSocketDebuggerUrl: 'ws://1', url: 'http://localhost:51000/c/abc' }), true);
  assert.equal(isAntigravityTarget({ type: 'page', webSocketDebuggerUrl: 'ws://1', url: 'https://guides.weeklyaiops.com/antigravity/' }), false);
  assert.equal(isAntigravityTarget({ type: 'page', webSocketDebuggerUrl: 'ws://1', url: 'devtools://devtools/bundled/inspector.html' }), false);
  assert.equal(isAntigravityTarget({ type: 'page', webSocketDebuggerUrl: 'ws://1', url: 'data:text/html,<html></html>' }), false);
});

test('CSS braces are balanced', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src', 'theme.css'), 'utf8');
  const opens = (css.match(/\{/g) || []).length;
  const closes = (css.match(/\}/g) || []).length;
  assert.equal(opens, closes, `CSS brace mismatch: ${opens} vs ${closes}`);
});
