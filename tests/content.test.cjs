const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../extension/src/content.js'), 'utf8');

function makeNode(tag, props = {}) {
  const node = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    localName: String(tag).toLowerCase(),
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    className: '',
    textContent: '',
    innerHTML: '',
    src: '',
    alt: '',
    title: '',
    id: '',
    hidden: false,
    attributes: {},
    _listeners: {},
    isConnected: true,
    after(other) {
      if (!this.parentNode) return;
      const p = this.parentNode;
      const idx = p.children.indexOf(this);
      other.parentNode = p;
      p.children.splice(idx + 1, 0, other);
    },
    append(...nodes) { for (const n of nodes) this.appendChild(n); },
    appendChild(n) { n.parentNode = this; this.children.push(n); return n; },
    remove() { if (!this.parentNode) return; const p = this.parentNode; p.children = p.children.filter(c => c !== this); this.parentNode = null; },
    removeChild(n) { this.children = this.children.filter(c => c !== n); n.parentNode = null; return n; },
    replaceChild(newN, oldN) { const i = this.children.indexOf(oldN); if (i >= 0) { newN.parentNode = this; this.children[i] = newN; oldN.parentNode = null; } },
    insertBefore(newN, ref) { const i = this.children.indexOf(ref); if (i < 0) return this.appendChild(newN); newN.parentNode = this; this.children.splice(i, 0, newN); return newN; },
    setAttribute(k, v) { this.attributes[k] = String(v); if (k.startsWith('data-')) { const name = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()); this.dataset[name] = String(v); } if (k === 'id') this.id = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; },
    toggleAttribute(k, force) { const on = force === undefined ? !this.hasAttribute(k) : !!force; if (on) this.setAttribute(k, ''); else this.removeAttribute(k); return on; },
    removeAttribute(k) { delete this.attributes[k]; if (k.startsWith('data-')) { const name = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()); delete this.dataset[name]; } },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); },
    addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn); },
    dispatchEvent() { return true; },
    focus() {},
    closest() { return null; },
    getClientRects() { return [1]; },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) { return queryAll(this, sel); },
  };
  Object.assign(node, props);
  // keep dataset/id in sync
  if (props.id) node.attributes.id = props.id;
  return node;
}
function nCompat(target, c) { return c === target; }

function matches(node, sel) {
  if (!node || node.nodeType !== 1) return false;
  const parts = sel.split(',').map(s => s.trim()).filter(Boolean);
  return parts.some(part => matchesOne(node, part));
}
function matchesOne(node, part) {
  // very small selector support for what our code uses
  const simple = part.trim();
  // handle :not(...)
  let base = simple;
  const nots = [];
  base = base.replace(/:not\(([^)]+)\)/g, (_, inner) => { nots.push(inner.trim()); return ''; });
  // attribute selectors like [data-gcfy-tenor]
  const attrs = [];
  base = base.replace(/\[([^\]]+)\]/g, (_, inner) => { attrs.push(inner.trim()); return ''; });
  let ok = false;
  if (base === '' || base === '*') ok = true;
  else if (base.startsWith('.')) ok = (node.className || '').split(/\s+/).includes(base.slice(1));
  else if (base.startsWith('#')) ok = node.id === base.slice(1);
  else ok = node.localName === base.toLowerCase() || node.tagName === base.toUpperCase();
  if (!ok) return false;
  for (const a of attrs) {
    const [k] = a.split('=');
    if (!node.hasAttribute(k) && !(k.startsWith('data-') && Object.prototype.hasOwnProperty.call(node.dataset, k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())))) return false;
  }
  for (const n of nots) {
    if (matches(node, n)) return false;
  }
  return true;
}
function queryAll(root, sel) {
  const out = [];
  const walk = (n) => {
    for (const c of (n.children || [])) {
      if (matches(c, sel)) out.push(c);
      walk(c);
    }
  };
  walk(root);
  return out;
}

function makeTextNode(data) {
  return { nodeType: 3, data, parentNode: null };
}

function installTreeWalker(document) {
  document.createTreeWalker = (root, whatToShow) => {
    const nodes = [];
    const walk = (n) => {
      for (const c of (n.children || [])) {
        if (c.nodeType === 3) nodes.push(c);
        else walk(c);
      }
    };
    walk(root);
    let i = -1;
    return { nextNode() { i++; return nodes[i] || null; } };
  };
  // NodeFilter constant
  global.NodeFilter = { SHOW_TEXT: 4 };
}

function buildEnv() {
  const listeners = {};
  const body = makeNode('body');
  const documentElement = makeNode('html', { children: [body] });
  body.parentNode = documentElement;
  const document = {
    readyState: 'loading',
    documentElement,
    body,
    querySelectorAll(sel) { return queryAll(documentElement, sel); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    createElement(tag) { return makeNode(tag); },
    createTextNode(text) { return makeTextNode(text); },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    dispatchEvent() { return true; },
  };
  installTreeWalker(document);

  const windowListeners = {};
  const window = {
    location: { origin: 'https://www.youtube.com', href: 'https://www.youtube.com/watch?v=abc', search: '?v=abc', pathname: '/watch' },
    addEventListener(type, fn) { (windowListeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { windowListeners[type] = (windowListeners[type] || []).filter(f => f !== fn); },
    postMessage() {},
    innerWidth: 1200,
    innerHeight: 800,
    getSelection() { return { removeAllRanges() {}, addRange() {} }; },
  };
  window.window = window;

  const chrome = {
    runtime: {
      id: 'test-ext',
      getURL: (p) => `chrome-extension://test/${p}`,
      sendMessage: async () => ({ ok: true, gifs: [] }),
      onMessage: { addListener() {} },
    },
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener() {}, removeListener() {} },
    },
  };

  class MutationObserver {
    constructor(cb) { this.cb = cb; this._active = false; }
    observe() { this._active = true; }
    disconnect() { this._active = false; }
    trigger() { if (this._active) this.cb([]); }
  }

  const gcfyState = { hook: null };
  const ctx = vm.createContext({
    window, document, chrome, MutationObserver, NodeFilter: global.NodeFilter,
    location: window.location, navigator: { userAgent: 'test' },
    console, setTimeout, clearTimeout, requestAnimationFrame: (fn) => fn(),
    getSelection: () => window.getSelection(),
    URL, URLSearchParams,
    HTMLElement: Object, Element: Object, Node: Object,
    Event: class Event { constructor(t){ this.type=t; } },
    CustomEvent: class CustomEvent { constructor(t, o){ this.type=t; this.detail=o?.detail; } },
    InputEvent: class InputEvent { constructor(t, o){ this.type=t; this.data=o?.data; this.inputType=o?.inputType; } },
    AbortController,
    globalThis: null,
  });
  // provide globalThis inside vm
  ctx.globalThis = ctx;
  return { ctx, document, window, chrome, documentElement, body };
}

function loadContent() {
  const env = buildEnv();
  let hookApi = null;
  env.ctx.globalThis.__GCFY_TEST_HOOK__ = (api) => { hookApi = api; };
  vm.runInContext(source, env.ctx);
  return { ...env, hook: hookApi };
}

function makeComment(text, opts = {}) {
  // Build a minimal ytd-comment-renderer structure
  const renderer = makeNode(opts.viewModel ? 'ytd-comment-view-model' : 'ytd-comment-renderer');
  const body = makeNode('div');
  body.id = 'comment-content';
  const contentText = makeNode('yt-formatted-string');
  contentText.id = 'content-text';
  contentText.textContent = text;
  // also provide a single text node child for TreeWalker
  const tn = makeTextNode(text);
  tn.parentNode = contentText;
  contentText.children.push(tn);
  body.appendChild(contentText);
  renderer.appendChild(body);
  // make after() work relative to parent
  return { renderer, contentText };
}

test('tenorUrlFromComment extracts a plain media tenor URL', () => {
  const { hook, document, documentElement } = loadContent();
  const { renderer } = makeComment('https://media.tenor.com/abc123DEF45AAAAC/test.gif');
  documentElement.children.push(renderer); renderer.parentNode = documentElement;
  const url = hook.tenorUrlFromComment(renderer);
  assert.equal(url, 'https://media.tenor.com/abc123DEF45AAAAC/test.gif');
});

test('tenorUrlFromComment extracts bare tenor path', () => {
  const { hook, documentElement } = loadContent();
  const { renderer } = makeComment('abc123DEF45AA/hello.gif');
  documentElement.children.push(renderer); renderer.parentNode = documentElement;
  const url = hook.tenorUrlFromComment(renderer);
  assert.equal(url, 'https://media.tenor.com/abc123DEF45AA/hello.gif');
});

test('tenorUrlFromComment returns null for ordinary comments', () => {
  const { hook, documentElement } = loadContent();
  const { renderer } = makeComment('this is a normal comment with no gifs');
  documentElement.children.push(renderer); renderer.parentNode = documentElement;
  assert.equal(hook.tenorUrlFromComment(renderer), null);
});

test('decorateTenorComments injects a GIF and hides the URL text', () => {
  const { hook, document, documentElement } = loadContent();
  const { renderer, contentText } = makeComment('https://media.tenor.com/abc123DEF45AAAAC/test.gif');
  documentElement.children.push(renderer); renderer.parentNode = documentElement;
  hook.decorateTenorComments();
  assert.equal(renderer.dataset.gcfyTenor, '1');
  const gif = renderer.querySelector('.gcfy-comment-gif');
  assert.ok(gif);
  const img = gif.querySelector('img');
  assert.ok(img);
  assert.equal(img.src, 'https://media.tenor.com/abc123DEF45AAAAC/test.gif');
  assert.equal(contentText.style.display, 'none');
});

test('decorateTenorComments does not duplicate rendering on repeated scans', () => {
  const { hook, documentElement } = loadContent();
  const { renderer } = makeComment('https://media.tenor.com/abc123DEF45AAAAC/test.gif');
  documentElement.children.push(renderer); renderer.parentNode = documentElement;
  hook.decorateTenorComments();
  hook.decorateTenorComments();
  hook.decorateTenorComments();
  const gifs = renderer.querySelectorAll('.gcfy-comment-gif');
  assert.equal(gifs.length, 1);
});

test('ordinary comments remain unaffected', () => {
  const { hook, documentElement } = loadContent();
  const { renderer, contentText } = makeComment('Just a normal comment :)');
  documentElement.children.push(renderer); renderer.parentNode = documentElement;
  hook.decorateTenorComments();
  assert.equal(renderer.dataset.gcfyTenor, undefined);
  assert.equal(renderer.querySelectorAll('.gcfy-comment-gif').length, 0);
  assert.notEqual(contentText.style.display, 'none');
  assert.equal(contentText.textContent, 'Just a normal comment :)');
});

function visibleText(el) {
  let out = '';
  const walk = (n) => {
    for (const c of (n.children || [])) {
      if (c.nodeType === 3) out += c.data;
      else if (c.nodeType === 1) {
        if (c.style && c.style.display === 'none') continue;
        walk(c);
      }
    }
  };
  walk(el);
  return out;
}

test('comment with text and tenor URL keeps text and hides only the URL', () => {
  const { hook, documentElement } = loadContent();
  const { renderer, contentText } = makeComment('lol look at this https://media.tenor.com/abc123DEF45AAAAC/test.gif');
  documentElement.children.push(renderer); renderer.parentNode = documentElement;
  hook.decorateTenorComments();
  const gif = renderer.querySelector('.gcfy-comment-gif');
  assert.ok(gif);
  // text element should not be fully hidden when there is other text
  assert.notEqual(contentText.style.display, 'none');
  // the URL should have been removed/hidden from visible text nodes
  const visible = visibleText(contentText);
  assert.equal(visible.includes('media.tenor.com'), false);
  assert.match(visible, /lol look at this/);
});

test('dynamically loaded comments are rendered when scan runs', () => {
  const { hook, documentElement } = loadContent();
  // first scan with no comments
  hook.scan();
  // later a comment appears (as if YouTube loaded it dynamically)
  const { renderer } = makeComment('https://media.tenor.com/abc123DEF45AAAAC/test.gif');
  documentElement.children.push(renderer); renderer.parentNode = documentElement;
  // scan again (mutation observer would trigger this)
  hook.scan();
  assert.equal(renderer.dataset.gcfyTenor, '1');
  assert.equal(renderer.querySelectorAll('.gcfy-comment-gif').length, 1);
});

test('injectTenorGif does not inject twice for same URL', () => {
  const { hook, documentElement } = loadContent();
  const { renderer } = makeComment('https://media.tenor.com/abc123DEF45AAAAC/test.gif');
  documentElement.children.push(renderer); renderer.parentNode = documentElement;
  hook.injectTenorGif(renderer, 'https://media.tenor.com/abc123DEF45AAAAC/test.gif');
  hook.injectTenorGif(renderer, 'https://media.tenor.com/abc123DEF45AAAAC/test.gif');
  assert.equal(renderer.querySelectorAll('.gcfy-comment-gif').length, 1);
});

test('recycled comment node is re-rendered for new content', () => {
  const { hook, documentElement } = loadContent();
  const { renderer, contentText } = makeComment('https://media.tenor.com/abc123DEF45AAAAC/one.gif');
  documentElement.children.push(renderer); renderer.parentNode = documentElement;
  hook.decorateTenorComments();
  assert.equal(renderer.dataset.gcfyTenorUrl, 'https://media.tenor.com/abc123DEF45AAAAC/one.gif');

  // Simulate YouTube recycling the node with different content
  contentText.textContent = 'plain comment now';
  contentText.children = [{ nodeType: 3, data: 'plain comment now', parentNode: contentText }];
  // old gif element is still there (as YouTube might leave DOM oddities), but URL no longer present
  hook.decorateTenorComments();
  assert.equal(renderer.dataset.gcfyTenor, undefined);
  assert.equal(renderer.querySelectorAll('.gcfy-comment-gif').length, 0);
  assert.equal(contentText.style.display, '');
});

test('redirect YouTube link to tenor media is extracted and rendered (refresh case)', () => {
  const { hook, documentElement } = loadContent();
  // Simulate a fresh page load comment where YouTube wrapped the URL in a redirect link
  const renderer = makeNode('ytd-comment-renderer');
  const body = makeNode('div');
  const contentText = makeNode('yt-formatted-string');
  contentText.id = 'content-text';
  const a = makeNode('a');
  a.href = 'https://www.youtube.com/redirect?event=comments&q=https%3A%2F%2Fmedia.tenor.com%2Fabc123DEF45AAAAC%2Ftest.gif&redir_token=xyz';
  a.textContent = 'https://media.tenor.com/abc123DEF45AAAAC/test.gif';
  a.children = [{ nodeType: 3, data: a.textContent, parentNode: a }];
  contentText.appendChild(a);
  body.appendChild(contentText);
  renderer.appendChild(body);
  documentElement.children.push(renderer); renderer.parentNode = documentElement;

  hook.scan();

  assert.equal(renderer.dataset.gcfyTenor, '1');
  const gif = renderer.querySelector('.gcfy-comment-gif');
  assert.ok(gif);
  const img = gif.querySelector('img');
  assert.equal(img.src, 'https://media.tenor.com/abc123DEF45AAAAC/test.gif');
});

test('multiple GIF comments and replies are rendered', () => {
  const { hook, documentElement } = loadContent();
  const r1 = makeComment('https://media.tenor.com/aaa111BBB22CCC33/one.gif').renderer;
  const r2 = makeComment('https://media.tenor.com/ddd444EEE55FFF66/two.gif', { viewModel: true }).renderer;
  documentElement.children.push(r1); r1.parentNode = documentElement;
  documentElement.children.push(r2); r2.parentNode = documentElement;
  hook.scan();
  assert.equal(r1.querySelectorAll('.gcfy-comment-gif').length, 1);
  assert.equal(r2.querySelectorAll('.gcfy-comment-gif').length, 1);
  assert.equal(r1.dataset.gcfyTenor, '1');
  assert.equal(r2.dataset.gcfyTenor, '1');
});

test('fresh load scan renders existing comments (simulated refresh)', () => {
  // Simulate refresh: DOM already has comment, then script scans.
  const { hook, documentElement } = loadContent();
  const { renderer } = makeComment('https://media.tenor.com/abc123DEF45AAAAC/test.gif');
  documentElement.children.push(renderer); renderer.parentNode = documentElement;
  // scan() was already called by loadContent(); run again to be explicit
  hook.scan();
  assert.equal(renderer.dataset.gcfyTenor, '1');
  assert.equal(renderer.querySelectorAll('.gcfy-comment-gif').length, 1);
});

test('numeric tenor ID comment is resolved via background check', async () => {
  const { ctx, document, documentElement } = buildEnv();
  let hookApi = null;
  ctx.globalThis.__GCFY_TEST_HOOK__ = (api) => { hookApi = api; };
  ctx.chrome.runtime.sendMessage = async (msg) => {
    if (msg.type === 'check' && msg.id === '12345678901234567') {
      return { ok: true, gifs: [{ id: msg.id, preview: 'https://media.tenor.com/abc123DEF45AAAAC/fromid.gif', title: 'x', width: 1, height: 1 }] };
    }
    return { ok: true, gifs: [] };
  };
  vm.runInContext(source, ctx);

  const { renderer } = makeComment('12345678901234567');
  documentElement.children.push(renderer); renderer.parentNode = documentElement;
  hookApi.scan();
  // allow async sendMessage resolution
  await new Promise(r => setTimeout(r, 0));
  assert.equal(renderer.querySelectorAll('.gcfy-comment-gif').length, 1);
});

test('pending numeric ID resolution does not inject into recycled/changed comment', async () => {
  const env = buildEnv();
  let hookApi = null;
  env.ctx.globalThis.__GCFY_TEST_HOOK__ = (api) => { hookApi = api; };

  let resolveReply;
  env.ctx.chrome.runtime.sendMessage = (msg) => {
    if (msg.type === 'check') {
      return new Promise((resolve) => { resolveReply = resolve; });
    }
    return Promise.resolve({ ok: true, gifs: [] });
  };
  vm.runInContext(source, env.ctx);

  const { renderer, contentText } = makeComment('12345678901234567');
  env.documentElement.children.push(renderer); renderer.parentNode = env.documentElement;
  hookApi.scan();
  assert.equal(renderer.dataset.gcfyTenorPending, '1');

  // Simulate recycle/content change before reply arrives
  contentText.textContent = 'some other comment';
  contentText.children = [{ nodeType: 3, data: 'some other comment', parentNode: contentText }];

  resolveReply({ ok: true, gifs: [{ id: '12345678901234567', preview: 'https://media.tenor.com/abc123DEF45AAAAC/fromid.gif', title: 'x', width: 1, height: 1 }] });
  await new Promise(r => setTimeout(r, 0));

  assert.equal(renderer.querySelectorAll('.gcfy-comment-gif').length, 0);
  assert.notEqual(renderer.dataset.gcfyTenor, '1');
});
