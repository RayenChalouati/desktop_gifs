const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../extension/src/content.js'), 'utf8');

function makeNode(tag, props = {}) {
  const node = {
    nodeType: 1, tagName: String(tag).toUpperCase(), localName: String(tag).toLowerCase(),
    style: {}, dataset: {}, children: [], parentNode: null, className: '',
    textContent: '', innerHTML: '', src: '', alt: '', title: '', id: '',
    hidden: false, attributes: {}, _listeners: {}, isConnected: true,
    disabled: false,
    after(other) { if (!this.parentNode) return; const p = this.parentNode; const idx = p.children.indexOf(this); other.parentNode = p; p.children.splice(idx + 1, 0, other); },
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
    closest(sel) { return null; },
    getClientRects() { return [1]; },
    click() { this._clicked = (this._clicked || 0) + 1; },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) { return queryAll(this, sel); },
  };
  Object.assign(node, props);
  if (props.id) node.attributes.id = props.id;
  return node;
}

function matches(node, sel) {
  if (!node || node.nodeType !== 1) return false;
  return sel.split(',').map(s => s.trim()).filter(Boolean).some(part => matchesOne(node, part));
}
function matchesOne(node, part) {
  let base = part.trim();
  const nots = [];
  base = base.replace(/:not\(([^)]+)\)/g, (_, inner) => { nots.push(inner.trim()); return ''; });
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
    const name = k.startsWith('data-') ? k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()) : null;
    if (!node.hasAttribute(k) && !(name && Object.prototype.hasOwnProperty.call(node.dataset, name))) return false;
  }
  for (const n of nots) { if (matches(node, n)) return false; }
  return true;
}
function queryAll(root, sel) {
  const out = [];
  const walk = (n) => { for (const c of (n.children || [])) { if (matches(c, sel)) out.push(c); walk(c); } };
  walk(root);
  return out;
}
function makeTextNode(data) { return { nodeType: 3, data, parentNode: null }; }
function installTreeWalker(document) {
  document.createTreeWalker = (root) => {
    const nodes = [];
    const walk = (n) => { for (const c of (n.children || [])) { if (c.nodeType === 3) nodes.push(c); else walk(c); } };
    walk(root);
    let i = -1;
    return { nextNode() { i++; return nodes[i] || null; } };
  };
  global.NodeFilter = { SHOW_TEXT: 4 };
}

function loadContent() {
  const body = makeNode('body');
  const documentElement = makeNode('html', { children: [body] });
  body.parentNode = documentElement;
  const listeners = {};
  const document = {
    readyState: 'loading', documentElement, body,
    querySelectorAll(sel) { return queryAll(documentElement, sel); },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    createElement(tag) { return makeNode(tag); },
    createTextNode(text) { return makeTextNode(text); },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    dispatchEvent() {},
    execCommand() { return false; },
    createRange() {
      return {
        _start: null, _end: null,
        selectNodeContents(el) { this._el = el; },
        setStart(node, offset) { this._startNode = node; this._startOffset = offset; },
        setEnd(node, offset) { this._endNode = node; this._endOffset = offset; },
        collapse() {},
      };
    },
    createTreeWalker(root) {
      const nodes = [];
      const walk = (n) => { for (const c of (n.children || [])) { if (c.nodeType === 3) nodes.push(c); else walk(c); } };
      walk(root);
      let i = -1;
      return { nextNode() { i++; return nodes[i] || null; } };
    },
  };
  installTreeWalker(document);

  const winListeners = {};
  const sent = [];
  const window = {
    location: { origin: 'https://www.youtube.com', href: 'https://www.youtube.com/watch?v=abc', search: '?v=abc', pathname: '/watch' },
    addEventListener(type, fn) { (winListeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { winListeners[type] = (winListeners[type] || []).filter(f => f !== fn); },
    dispatchEvent(ev) { (winListeners[ev.type] || []).forEach(fn => fn(ev)); },
    postMessage(msg) { sent.push(msg); },
    innerWidth: 1200, innerHeight: 800,
    getSelection() {
      return {
        removeAllRanges() {},
        addRange() {},
      };
    },
  };
  window.window = window;

  const chrome = {
    runtime: { id: 'test-ext', getURL: (p) => `chrome-extension://test/${p}`, sendMessage: async () => ({ ok: true, gifs: [] }), onMessage: { addListener() {} } },
    storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {}, removeListener() {} } },
  };
  class MutationObserver { constructor(cb){ this.cb=cb; this.active=false; } observe(){ this.active=true; } disconnect(){ this.active=false; } }
  const ctx = vm.createContext({
    window, document, chrome, MutationObserver, NodeFilter: global.NodeFilter,
    location: window.location, navigator: { userAgent: 'test' },
    console, setTimeout: (fn) => { fn(); return 1; }, clearTimeout() {},
    requestAnimationFrame: (fn) => fn(),
    getSelection: () => window.getSelection(),
    URL, URLSearchParams,
    HTMLElement: Object, Element: Object, Node: Object,
    Event: class Event { constructor(t){ this.type=t; } },
    CustomEvent: class CustomEvent { constructor(t, o){ this.type=t; this.detail=o?.detail; } },
    InputEvent: class InputEvent { constructor(t, o){ this.type=t; this.data=o?.data; this.inputType=o?.inputType; } },
    AbortController, Promise,
    crypto: { getRandomValues(arr) { for (let i = 0; i < arr.length; i++) arr[i] = i + 1; return arr; } },
    globalThis: null,
  });
  ctx.globalThis = ctx;

  let hookApi = null;
  ctx.globalThis.__GCFY_TEST_HOOK__ = (api) => { hookApi = api; };
  vm.runInContext(source, ctx);
  return { ctx, document, window, chrome, hook: hookApi, sent, winListeners, body, documentElement };
}

function setupBox() {
  const box = makeNode('ytd-commentbox');
  const footer = makeNode('div'); footer.id = 'footer'; footer.attributes.id = 'footer';
  const editor = makeNode('div'); editor.id = 'contenteditable-root'; editor.attributes.id = 'contenteditable-root'; editor.textContent = 'hello';
  editor.focus = () => {};
  // editor needs append/contains for marker operations
  const submitBtn = makeNode('button');
  submitBtn.disabled = false;
  const submitWrap = makeNode('div'); submitWrap.id = 'submit-button'; submitWrap.attributes.id = 'submit-button';
  // make '#submit-button button' findable by our simple queryAll: we need a descendant with tag button under #submit-button
  submitWrap.appendChild(submitBtn);
  footer.appendChild(editor);
  footer.appendChild(submitWrap);
  box.appendChild(footer);
  box.querySelector = (sel) => {
    if (sel === '#contenteditable-root') return editor;
    if (sel === '#submit-button button') return submitBtn;
    if (sel === '#footer') return footer;
    return null;
  };
  return { box, editor, submitBtn, footer };
}

test('fallback posts tenor URL as plain text when native post fails with "Nothing was posted"', async () => {
  const env = loadContent();
  const { hook, window, sent } = env;
  const { box, editor, submitBtn } = setupBox();

  const att = {
    gif: { id: '12345678901234567', title: 'Test', preview: 'https://media.tenor.com/abc123DEF45AAAAC/test.gif', width: 220, height: 124, contentRating: 'G' },
    chip: makeNode('div'),
    status: makeNode('div'),
    observer: { disconnect() {} },
    posting: false,
    greyed: [],
  };
  hook.attachments.set(box, att);

  // Intercept postMessage to simulate the page hook responses.
  window.postMessage = (msg) => {
    sent.push(msg);
    if (msg && msg.gcfy === 'to-main' && msg.type === 'arm') {
      window.dispatchEvent({ type: 'message', source: window, origin: window.location.origin, data: { gcfy: 'to-content', type: 'armed', nonce: msg.nonce } });
      window.dispatchEvent({ type: 'message', source: window, origin: window.location.origin, data: { gcfy: 'to-content', type: 'seen', nonce: msg.nonce } });
      window.dispatchEvent({ type: 'message', source: window, origin: window.location.origin, data: { gcfy: 'to-content', type: 'result', nonce: msg.nonce, ok: false, error: 'YouTube turned this GIF comment down. Nothing was posted.' } });
    }
  };

  await hook.post(box);

  // One click for the native attempt, one for the fallback plain-text post.
  assert.equal(submitBtn._clicked, 2);
  // Attachment should be removed after fallback submit.
  assert.equal(hook.attachments.has(box), false);
  // Editor should contain the tenor URL (fallback text) and not the marker.
  const text = editor.textContent + (editor.children || []).map(c => c.data || c.textContent || '').join('');
  assert.match(text, /https:\/\/media\.tenor\.com\/abc123DEF45AAAAC\/test\.gif/);
  assert.doesNotMatch(text, /\[\[gif:/);

  const timing = hook.getLastPostTiming();
  assert.ok(timing);
  assert.equal(timing.path, 'fallback');
  assert.equal(typeof timing.resultMs, 'number');
  assert.equal(typeof timing.fallbackMs, 'number');
  assert.equal(typeof timing.totalMs, 'number');
  assert.ok(timing.totalMs >= 0);
});

test('no fallback on uncertain outcome (prevents duplicate comments)', async () => {
  const env = loadContent();
  const { hook, window, sent } = env;
  const { box, editor, submitBtn } = setupBox();

  const att = {
    gif: { id: '12345678901234567', title: 'Test', preview: 'https://media.tenor.com/abc123DEF45AAAAC/test.gif', width: 220, height: 124, contentRating: 'G' },
    chip: makeNode('div'),
    status: makeNode('div'),
    observer: { disconnect() {} },
    posting: false,
    greyed: [],
  };
  hook.attachments.set(box, att);

  window.postMessage = (msg) => {
    sent.push(msg);
    if (msg && msg.gcfy === 'to-main' && msg.type === 'arm') {
      window.dispatchEvent({ type: 'message', source: window, origin: window.location.origin, data: { gcfy: 'to-content', type: 'armed', nonce: msg.nonce } });
      window.dispatchEvent({ type: 'message', source: window, origin: window.location.origin, data: { gcfy: 'to-content', type: 'seen', nonce: msg.nonce } });
      window.dispatchEvent({ type: 'message', source: window, origin: window.location.origin, data: { gcfy: 'to-content', type: 'result', nonce: msg.nonce, ok: false, error: 'YouTube did not confirm this GIF comment (HTTP 200). Check the comments before trying again.' } });
    }
  };

  await hook.post(box);

  // Only the native attempt click; no fallback click (would risk duplicate).
  assert.equal(submitBtn._clicked || 0, 1);
  // Attachment remains so user can see error.
  assert.equal(hook.attachments.has(box), true);
  assert.equal(att.status.textContent.includes('Check the comments before trying again'), true);

  const timing = hook.getLastPostTiming();
  assert.ok(timing);
  assert.equal(timing.path, 'native');
  assert.equal(timing.fallbackMs, null);
  assert.equal(typeof timing.resultMs, 'number');
});
