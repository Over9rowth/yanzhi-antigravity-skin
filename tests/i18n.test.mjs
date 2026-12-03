import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const RUNTIME_SRC = fs.readFileSync(path.join(ROOT, 'src', 'runtime.js'), 'utf8');
const DICT = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'i18n.json'), 'utf8'));

function createMockDom({ htmlLang = 'en' } = {}) {
  const unescapeCss = (s) => s.replace(/\\(.)/g, '$1');

  function matchSimple(el, sel) {
    if (!el || el.nodeType !== 1) return false;
    let rest = sel.trim();
    if (!rest) return false;
    const tagM = rest.match(/^[a-zA-Z][\w-]*/);
    if (tagM) {
      if (el.tagName !== tagM[0].toUpperCase()) return false;
      rest = rest.slice(tagM[0].length);
    }
    const tokenRe = /#([\w-]+)|\.((?:\\.|[\w-])+)|\[([^\]=*^]+)(?:(\*|\^)?=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
    let matchedLen = 0;
    let m;
    while ((m = tokenRe.exec(rest)) !== null) {
      matchedLen += m[0].length;
      if (m[1]) {
        if (el.id !== m[1]) return false;
      } else if (m[2]) {
        if (!el.classList.contains(unescapeCss(m[2]))) return false;
      } else if (m[3]) {
        const attr = m[3];
        const op = m[4];
        const val = m[5] ?? m[6] ?? m[7];
        const actual = el.getAttribute(attr);
        if (actual === null) return false;
        if (val !== undefined) {
          if (op === '*') {
            if (!actual.includes(val)) return false;
          } else if (op === '^') {
            if (!actual.startsWith(val)) return false;
          } else if (actual !== val) {
            return false;
          }
        }
      }
    }
    return matchedLen === rest.length;
  }

  function matchSelector(el, selector) {
    const parts = selector.trim().split(/\s+/);
    if (!matchSimple(el, parts[parts.length - 1])) return false;
    let cur = el.parentElement;
    for (let i = parts.length - 2; i >= 0; i--) {
      let found = false;
      while (cur) {
        if (matchSimple(cur, parts[i])) {
          found = true;
          cur = cur.parentElement;
          break;
        }
        cur = cur.parentElement;
      }
      if (!found) return false;
    }
    return true;
  }

  function matchesAny(el, selectorList) {
    return selectorList.split(',').some((s) => matchSelector(el, s));
  }

  class MockText {
    constructor(value) {
      this.nodeType = 3;
      this.nodeValue = String(value);
      this.parentNode = null;
    }
    get parentElement() {
      return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
    }
    get isConnected() {
      let p = this.parentNode;
      while (p) {
        if (p === doc.documentElement) return true;
        p = p.parentNode;
      }
      return false;
    }
  }

  class MockElement {
    constructor(tag) {
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this.attrs = new Map();
      this.childNodes = [];
      this.parentNode = null;
      this._classes = new Set();
      this.style = {
        _props: new Map(),
        setProperty(k, v) { this._props.set(k, v); },
        getPropertyValue(k) { return this._props.get(k) || ''; },
        removeProperty(k) { this._props.delete(k); }
      };
      this.classList = {
        add: (...cs) => cs.forEach((c) => c && this._classes.add(c)),
        remove: (...cs) => cs.forEach((c) => this._classes.delete(c)),
        contains: (c) => this._classes.has(c),
        toggle: (c, force) => {
          const on = force === undefined ? !this._classes.has(c) : Boolean(force);
          if (on) this._classes.add(c);
          else this._classes.delete(c);
          return on;
        }
      };
    }
    get parentElement() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }
    get isConnected() {
      let p = this;
      while (p) {
        if (p === doc.documentElement) return true;
        p = p.parentNode;
      }
      return false;
    }
    get id() { return this.attrs.get('id') || ''; }
    set id(v) { this.attrs.set('id', String(v)); }
    get className() { return Array.from(this._classes).join(' '); }
    set className(v) { this._classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get textContent() { return this.childNodes.map((c) => (c.nodeType === 3 ? c.nodeValue : c.textContent)).join(''); }
    set textContent(v) {
      this.childNodes = [];
      if (v !== '') this.appendChild(new MockText(v));
    }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    setAttribute(k, v) {
      if (k === 'class') this.className = v;
      else this.attrs.set(k, String(v));
    }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    appendChild(child) {
      if (child.parentNode) {
        const idx = child.parentNode.childNodes.indexOf(child);
        if (idx >= 0) child.parentNode.childNodes.splice(idx, 1);
      }
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    }
    remove() {
      if (!this.parentNode) return;
      const idx = this.parentNode.childNodes.indexOf(this);
      if (idx >= 0) this.parentNode.childNodes.splice(idx, 1);
      this.parentNode = null;
    }
    closest(sel) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (matchesAny(cur, sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(sel) {
      const res = [];
      const walk = (n) => {
        for (const c of n.childNodes) {
          if (c.nodeType === 1) {
            if (matchesAny(c, sel)) res.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return res;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    addEventListener() {}
    removeEventListener() {}
  }

  const doc = {
    documentElement: new MockElement('html'),
    head: new MockElement('head'),
    body: new MockElement('body'),
    hidden: false,
    createElement: (tag) => new MockElement(tag),
    createTextNode: (v) => new MockText(v),
    getElementById(id) { return this.documentElement.querySelector(`#${id}`); },
    getElementsByTagName(t) { return this.documentElement.querySelectorAll(t); },
    querySelector(s) { return this.documentElement.querySelector(s); },
    querySelectorAll(s) { return this.documentElement.querySelectorAll(s); },
    addEventListener() {},
    removeEventListener() {},
    createTreeWalker(rootNode) {
      const nodes = [];
      const walk = (n) => {
        for (const c of n.childNodes || []) {
          if (c.nodeType === 3) nodes.push(c);
          else if (c.nodeType === 1) walk(c);
        }
      };
      walk(rootNode);
      let idx = -1;
      return {
        currentNode: null,
        nextNode() {
          idx++;
          if (idx >= nodes.length) return false;
          this.currentNode = nodes[idx];
          return true;
        }
      };
    }
  };
  doc.documentElement.lang = htmlLang;
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  class MockMutationObserver {
    constructor(cb) { this.cb = cb; this.connected = false; }
    observe() { this.connected = true; }
    disconnect() { this.connected = false; }
  }

  const storage = new Map();
  const win = {
    document: doc,
    NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: MockMutationObserver,
    ResizeObserver: MockMutationObserver,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v))
    },
    location: { pathname: '/' },
    navigator: {},
    performance: { now: () => Date.now() },
    getComputedStyle: () => ({ display: 'block', flexDirection: 'column', position: 'static' }),
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    queueMicrotask
  };
  win.window = win;
  win.top = win;
  return { win, doc };
}

function bootRuntime({ htmlLang = 'en', setupDom, features = {}, existingWinProps = {} } = {}) {
  const { win, doc } = createMockDom({ htmlLang });
  Object.assign(win, existingWinProps);
  if (setupDom) setupDom(doc);
  win.__YZ_BOOT__ = {
    version: '1.2.3-test',
    enabled: true,
    config: { mode: 'dark', features: { theme: false, metrics: false, toolbar: false, ...features } },
    cssText: '',
    dict: DICT
  };
  vm.runInNewContext(RUNTIME_SRC, win);
  return { win, doc, dbg: win.__yz_i18n_debug, state: win.__yz_state() };
}

test('lookupTranslation handles exact, lowerMap, v2.37 terms, dynamic rules & split prefixes', () => {
  const { dbg } = bootRuntime();
  assert.equal(dbg.lookupTranslation('Pinned Conversations'), '置顶对话');
  assert.equal(dbg.lookupTranslation('PINNED CONVERSATIONS'), '置顶对话');
  assert.equal(dbg.lookupTranslation('Swarm Mode'), '集群模式');
  assert.equal(dbg.lookupTranslation('MCP App'), 'MCP 应用');
  assert.equal(dbg.lookupTranslation('Git Worktree'), 'Git 工作树');
  assert.equal(dbg.lookupTranslation('Worked for 12s'), '已运行 12秒');
  assert.equal(dbg.lookupTranslation('Thought for 5s'), '已思考 5秒');
  assert.equal(dbg.lookupTranslation('24h ago'), '24小时前');
  assert.equal(dbg.lookupTranslation('Turn 2 of 5'), '第 2 / 5 轮');
  assert.equal(dbg.lookupTranslation('3 files changed'), '3 个文件已变更');
  assert.equal(dbg.lookupTranslation('Worked for '), '已运行 ');
  assert.equal(dbg.lookupTranslation('  Your Plan: '), '  当前方案： ');
  assert.equal(dbg.lookupTranslation('Close PreviewTab42', false), null);
  assert.equal(dbg.lookupTranslation('Close PreviewTab42', true), '关闭 PreviewTab42');
});

test('physical exclusion guards protect Markdown, user bubbles, code, KaTeX, breadcrumbs & sidebar titles while allowing toast notices', () => {
  const { doc } = bootRuntime({
    setupDom(d) {
      const mk = (tag, attrs, text) => {
        const el = d.createElement(tag);
        for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
        if (text !== undefined) el.appendChild(d.createTextNode(text));
        return el;
      };
      d.body.appendChild(mk('button', { 'data-testid': 'pinned-section-header', title: 'Tool Output' }, 'Pinned Conversations'));
      const md = mk('div', { 'data-markdown-root': 'true' });
      md.appendChild(mk('p', {}, 'Pinned Conversations'));
      d.body.appendChild(md);
      const userMsg = mk('div', { 'data-testid': 'user-message-content' });
      userMsg.appendChild(mk('span', {}, 'Swarm Mode'));
      d.body.appendChild(userMsg);
      const userStep = mk('div', { class: 'group/user-input-step' });
      userStep.appendChild(mk('span', {}, 'Git Worktree'));
      d.body.appendChild(userStep);
      d.body.appendChild(mk('code', {}, 'Swarm Mode'));
      d.body.appendChild(mk('var', {}, 'MCP App'));
      const katex = mk('span', { class: 'katex' });
      katex.appendChild(mk('span', {}, 'Overview'));
      d.body.appendChild(katex);
      const row = mk('div', { 'data-testid': 'conversation-row-sidebar' });
      row.appendChild(mk('a', { href: '/c/123' }, 'Swarm Mode'));
      d.body.appendChild(row);
      d.body.appendChild(mk('span', { 'data-testid': 'breadcrumb-segment' }, 'Git Worktree'));
      d.body.appendChild(mk('span', { 'data-testid': 'side-question-tab-header-name' }, 'MCP App'));
      const toast = mk('div', { 'data-testid': 'toast-notification' });
      const toastMd = mk('div', { 'data-markdown-root': 'true' });
      toastMd.appendChild(mk('span', {}, 'No more older messages'));
      toastMd.appendChild(mk('code', {}, 'Swarm Mode'));
      toast.appendChild(toastMd);
      d.body.appendChild(toast);
    }
  });

  assert.equal(doc.querySelector('[data-testid="pinned-section-header"]').textContent, '置顶对话');
  assert.equal(doc.querySelector('[data-testid="pinned-section-header"]').getAttribute('title'), '工具输出');
  assert.equal(doc.querySelector('[data-markdown-root] p').textContent, 'Pinned Conversations');
  assert.equal(doc.querySelector('[data-testid="user-message-content"] span').textContent, 'Swarm Mode');
  assert.equal(doc.querySelector('.group\\/user-input-step span').textContent, 'Git Worktree');
  assert.equal(doc.querySelector('code').textContent, 'Swarm Mode');
  assert.equal(doc.querySelector('var').textContent, 'MCP App');
  assert.equal(doc.querySelector('.katex span').textContent, 'Overview');
  assert.equal(doc.querySelector('[data-testid="conversation-row-sidebar"] a').textContent, 'Swarm Mode');
  assert.equal(doc.querySelector('[data-testid="breadcrumb-segment"]').textContent, 'Git Worktree');
  assert.equal(doc.querySelector('[data-testid="side-question-tab-header-name"]').textContent, 'MCP App');
  assert.equal(doc.querySelector('[data-testid="toast-notification"] span').textContent, '没有更早的消息');
  assert.equal(doc.querySelector('[data-testid="toast-notification"] code').textContent, 'Swarm Mode');
});

test('pruneDirtyRoots, lossless restoreTranslations & body theme observer stay active', () => {
  const { win, doc, dbg } = bootRuntime({
    setupDom(d) {
      const btn = d.createElement('button');
      btn.setAttribute('title', 'Tool Output');
      btn.appendChild(d.createTextNode('Pinned Conversations'));
      d.body.appendChild(btn);
    }
  });
  const btn = doc.querySelector('button');
  assert.equal(btn.textContent, '置顶对话');
  assert.equal(btn.getAttribute('title'), '工具输出');
  assert.ok(win.__yz_body_class_observer && win.__yz_body_class_observer.connected);
  assert.equal(doc.body.classList.contains('theme-dark'), true);

  const parent = doc.createElement('div');
  const child = doc.createElement('span');
  const detached = doc.createElement('div');
  parent.appendChild(child);
  doc.body.appendChild(parent);
  const pruned = dbg.pruneDirtyRoots(new Set([parent, child, detached]));
  assert.equal(pruned.length, 1);
  assert.equal(pruned[0], parent);

  dbg.restoreTranslations(doc.body);
  assert.equal(btn.textContent, 'Pinned Conversations');
  assert.equal(btn.getAttribute('title'), 'Tool Output');
  assert.equal(btn.hasAttribute('data-yz-orig-title'), false);
});

test('coexistence auto-yield detects native Chinese patch without false-triggering on skin hot-reload', () => {
  const nativeRun = bootRuntime({
    setupDom(d) {
      for (const [tid, txt] of [
        ['new-conversation-button', '新建对话'],
        ['settings-button', '设置'],
        ['pinned-section-header', 'Pinned Conversations']
      ]) {
        const el = d.createElement('button');
        el.setAttribute('data-testid', tid);
        el.appendChild(d.createTextNode(txt));
        d.body.appendChild(el);
      }
    }
  });
  assert.equal(nativeRun.state.i18nStatus, 'yielded-native');
  assert.equal(nativeRun.doc.querySelector('[data-testid="pinned-section-header"]').textContent, 'Pinned Conversations');

  const trackedOrigMap = new WeakMap();
  const hotReloadRun = bootRuntime({
    existingWinProps: { __yz_orig_map: trackedOrigMap },
    setupDom(d) {
      for (const [tid, orig, zh] of [
        ['new-conversation-button', 'New Conversation', '新建对话'],
        ['settings-button', 'Settings', '设置']
      ]) {
        const el = d.createElement('button');
        el.setAttribute('data-testid', tid);
        const tn = d.createTextNode(zh);
        trackedOrigMap.set(tn, { original: orig, translated: zh });
        el.appendChild(tn);
        d.body.appendChild(el);
      }
    }
  });
  assert.equal(hotReloadRun.state.i18nStatus, 'active');
});

test('performance: translating 1000 mixed nodes and WeakSet memoized re-scan stay fast', () => {
  const { doc, dbg } = bootRuntime();
  const wrap = doc.createElement('div');
  for (let i = 0; i < 500; i++) {
    const btn = doc.createElement('button');
    btn.appendChild(doc.createTextNode(i % 2 === 0 ? 'Pinned Conversations' : 'Worked for 12s'));
    wrap.appendChild(btn);
    const md = doc.createElement('div');
    md.setAttribute('data-markdown-root', 'true');
    md.appendChild(doc.createTextNode('Swarm Mode untouched paragraph'));
    wrap.appendChild(md);
  }
  doc.body.appendChild(wrap);

  const t0 = performance.now();
  dbg.translateSubtree(wrap);
  const firstMs = performance.now() - t0;

  const t1 = performance.now();
  dbg.translateSubtree(wrap);
  const secondMs = performance.now() - t1;

  assert.ok(firstMs < 150, `initial scan too slow: ${firstMs.toFixed(1)}ms`);
  assert.ok(secondMs < 40, `memoized rescan too slow: ${secondMs.toFixed(1)}ms`);
});
