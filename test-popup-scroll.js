/**
 * Popup refresh/reopen & dynamic virtual list regression tests.
 * Run with: node test-popup-scroll.js
 * Executes the real popup script with in-memory Chrome APIs, real DOM tree ops,
 * variable-height geometry, scroll clamping, and async scroll event dispatch.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const scrollKey = 'popupScrollPosition';
const popupSource = fs.readFileSync(path.join(__dirname, 'popup.js'), 'utf8');
const popupLogSource = fs.readFileSync(path.join(__dirname, 'popup-log.js'), 'utf8');

function createClassList(initial = []) {
  const active = new Set(initial.filter(Boolean));
  return {
    active,
    add(...values) { values.forEach(v => { if (v) active.add(v); }); },
    remove(...values) { values.forEach(v => active.delete(v)); },
    contains(value) { return active.has(value); },
    toggle(value, force) {
      if (force === undefined) {
        if (active.has(value)) { active.delete(value); return false; }
        active.add(value);
        return true;
      }
      if (force) active.add(value);
      else active.delete(value);
      return Boolean(force);
    }
  };
}

function createElement(tagName = 'div') {
  const listeners = new Map();
  const attrs = new Map();
  const classList = createClassList();
  return {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    value: '',
    checked: false,
    disabled: false,
    scrollTop: 0,
    scrollHeight: 1000,
    clientHeight: 200,
    offsetTop: 0,
    children: [],
    dataset: {},
    classList,
    style: { setProperty() {}, removeProperty() {} },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
    removeAttribute(name) { attrs.delete(name); },
    hasAttribute(name) { return attrs.has(name); },
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () => ({ top: 0, bottom: 200, height: 200 }),
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(listener);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatch(type, event = { isTrusted: true }) {
      const list = listeners.get(type) || [];
      let last;
      for (const fn of list) {
        last = fn({ type, isTrusted: true, ...event });
      }
      return last;
    }
  };
}

function unescapeHtml(text) {
  return String(text || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '&gt;')
    .replace(/&amp;/g, '&')
    .replace(/&gt;/g, '>');
}

function createPopup(savedStorage = new Map(), options = {}) {
  const elements = new Map();
  const getElement = id => {
    if (!elements.has(id)) elements.set(id, createElement());
    return elements.get(id);
  };
  const docEl = createElement('html');
  docEl.setAttribute('data-font', 'system');
  docEl.setAttribute('data-size', 'medium');
  docEl.setAttribute('data-theme', 'dark');

  const viewportHeight = Number.isFinite(options.viewportHeight) ? options.viewportHeight : 200;
  const clampScrollTop = options.clampScrollTop === true;
  const measureItemHeight = typeof options.measureItemHeight === 'function'
    ? options.measureItemHeight
    : () => 100;
  const measureSourceOverflow = typeof options.measureSourceOverflow === 'function'
    ? options.measureSourceOverflow
    : () => false;

  const list = getElement('historyList');
  list.clientHeight = viewportHeight;
  const activeElement = { current: null };
  const pendingScrollEvents = [];
  const resizeObservers = [];

  let _scrollTop = 0;
  function getNodeHeight(node) {
    if (!node) return 0;
    if (node.classList?.contains('virtual-spacer')) {
      return parseFloat(node.style?.height) || 0;
    }
    if (node.classList?.contains('item')) {
      return measureItemHeight(node, docEl);
    }
    return 0;
  }

  function computeScrollHeight() {
    let total = 0;
    for (const child of list.children) {
      total += getNodeHeight(child);
    }
    return total;
  }

  function computeChildTop(target) {
    let top = 0;
    for (const child of list.children) {
      if (child === target) return top;
      top += getNodeHeight(child);
    }
    return top;
  }

  function syncListLinks() {
    for (let i = 0; i < list.children.length; i++) {
      const child = list.children[i];
      child.parentNode = list;
      child.isConnected = true;
      child.nextSibling = list.children[i + 1] || null;
      child.previousSibling = list.children[i - 1] || null;
    }
  }

  function clampTop(value) {
    const num = Number(value) || 0;
    const maxTop = Math.max(computeScrollHeight() - list.clientHeight, 0);
    return Math.max(0, Math.min(num, maxTop));
  }

  Object.defineProperty(list, 'scrollTop', {
    get() { return _scrollTop; },
    set(v) {
      _scrollTop = clampScrollTop ? clampTop(v) : Number(v) || 0;
    }
  });

  Object.defineProperty(list, 'scrollHeight', {
    get() { return computeScrollHeight(); },
    set() {}
  });

  list.getBoundingClientRect = () => ({ top: 0, bottom: list.clientHeight, height: list.clientHeight });

  list.scrollTo = ({ top, behavior }) => {
    const prev = _scrollTop;
    _scrollTop = clampTop(top);
    list.lastScrollBehavior = behavior;
    if (_scrollTop !== prev) {
      pendingScrollEvents.push({ isTrusted: false });
    }
  };

  function makeDomElement(tag) {
    const el = createElement(tag);
    el.parentNode = null;
    el.nextSibling = null;
    el.previousSibling = null;
    el.isConnected = false;
    el.style = { height: '', setProperty() {}, removeProperty() {} };
    Object.defineProperty(el, 'className', {
      get() { return [...el.classList.active].join(' '); },
      set(val) {
        el.classList.active.clear();
        String(val || '').split(/\s+/).filter(Boolean).forEach(c => el.classList.active.add(c));
      }
    });
    el.remove = () => {
      if (el.parentNode === list) {
        list.removeChild(el);
      } else if (el.parentNode && Array.isArray(el.parentNode.children)) {
        const idx = el.parentNode.children.indexOf(el);
        if (idx >= 0) el.parentNode.children.splice(idx, 1);
        el.parentNode = null;
        el.isConnected = false;
      }
    };
    el.focus = opts => {
      activeElement.current = el;
      el.lastFocusOptions = opts;
    };
    el.closest = sel => {
      if (sel === '.item' && el.classList.contains('item')) return el;
      if (sel === '.item-source' && el.classList.contains('item-source')) return el;
      if (el.parentNode && typeof el.parentNode.closest === 'function') {
        return el.parentNode.closest(sel);
      }
      return null;
    };
    return el;
  }

  function parseItemElementsFromHtml(html) {
    const nodes = [];
    const itemRe = /<div class="(item [^"]*)" data-key="([^"]*)" data-url="([^"]*)"(?: data-watch-pinned="([^"]*)")?(?: data-vindex="(\d+)")?[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/g;
    let match;
    while ((match = itemRe.exec(html)) !== null) {
      const [, classes, rawKey, rawUrl, watchPinned, vindex, inner] = match;
      const itemEl = makeDomElement('div');
      itemEl.className = classes;
      itemEl.dataset = {
        key: unescapeHtml(rawKey),
        url: unescapeHtml(rawUrl),
        ...(watchPinned !== undefined ? { watchPinned } : {}),
        ...(vindex !== undefined ? { vindex } : {})
      };
      const titleMatch = inner.match(/<div class="item-title">([\s\S]*?)<\/div>/);
      const summaryMatch = inner.match(/<div class="item-summary">([\s\S]*?)<\/div>/);
      const sourceMatch = inner.match(/<span class="item-source">([\s\S]*?)<\/span>/);
      itemEl._title = titleMatch ? unescapeHtml(titleMatch[1]) : '';
      itemEl._summary = summaryMatch ? unescapeHtml(summaryMatch[1]) : '';
      const sourceText = sourceMatch ? unescapeHtml(sourceMatch[1]) : '';

      const sourceEl = makeDomElement('span');
      sourceEl.className = 'item-source';
      sourceEl.textContent = sourceText;
      sourceEl.parentNode = itemEl;
      Object.defineProperty(sourceEl, 'scrollWidth', {
        get() { return measureSourceOverflow(sourceEl, itemEl, docEl) ? 240 : 80; }
      });
      Object.defineProperty(sourceEl, 'clientWidth', {
        get() { return 120; }
      });
      itemEl._sourceEl = sourceEl;
      itemEl.querySelector = sel => sel === '.item-source' ? sourceEl : null;

      Object.defineProperty(itemEl, 'offsetHeight', {
        get() { return getNodeHeight(itemEl); }
      });
      Object.defineProperty(itemEl, 'offsetTop', {
        get() { return computeChildTop(itemEl) + list.offsetTop; }
      });
      itemEl.getBoundingClientRect = () => {
        const h = getNodeHeight(itemEl);
        const top = computeChildTop(itemEl) - _scrollTop;
        return { top, bottom: top + h, height: h };
      };
      nodes.push(itemEl);
    }
    return nodes;
  }

  list.appendChild = node => {
    if (node.parentNode === list) {
      const idx = list.children.indexOf(node);
      if (idx >= 0) list.children.splice(idx, 1);
    }
    list.children.push(node);
    syncListLinks();
    return node;
  };

  list.insertBefore = (node, refNode) => {
    if (node.parentNode === list) {
      const oldIdx = list.children.indexOf(node);
      if (oldIdx >= 0) list.children.splice(oldIdx, 1);
    }
    if (!refNode) {
      list.children.push(node);
    } else {
      const refIdx = list.children.indexOf(refNode);
      if (refIdx < 0) list.children.push(node);
      else list.children.splice(refIdx, 0, node);
    }
    syncListLinks();
    return node;
  };

  list.removeChild = node => {
    const idx = list.children.indexOf(node);
    if (idx >= 0) list.children.splice(idx, 1);
    node.parentNode = null;
    node.nextSibling = null;
    node.previousSibling = null;
    node.isConnected = false;
    if (activeElement.current === node) {
      activeElement.current = null;
    }
    syncListLinks();
    return node;
  };

  Object.defineProperty(list, 'innerHTML', {
    get() { return ''; },
    set(html) {
      list.children.forEach(c => {
        c.parentNode = null;
        c.nextSibling = null;
        c.previousSibling = null;
        c.isConnected = false;
        if (activeElement.current === c) activeElement.current = null;
      });
      list.children = [];
      if (!html) return;
      const topMatch = html.match(/data-spacer="top"[^>]*style="height:(\d+)px"/);
      const bottomMatch = html.match(/data-spacer="bottom"[^>]*style="height:(\d+)px"/);
      if (topMatch) {
        const sp = makeDomElement('div');
        sp.className = 'virtual-spacer';
        sp.dataset.spacer = 'top';
        sp.style.height = `${topMatch[1]}px`;
        list.children.push(sp);
      }
      const parsedItems = parseItemElementsFromHtml(html);
      for (const item of parsedItems) list.children.push(item);
      if (bottomMatch) {
        const sp = makeDomElement('div');
        sp.className = 'virtual-spacer';
        sp.dataset.spacer = 'bottom';
        sp.style.height = `${bottomMatch[1]}px`;
        list.children.push(sp);
      }
      syncListLinks();
    }
  });

  function getItems() {
    return list.children.filter(c => c.classList?.contains('item'));
  }

  function matchCompoundItemSelector(selector) {
    if (!selector) return [];
    if (selector === '.item') return getItems();
    if (selector === '.item.unread') return getItems().filter(i => i.classList.contains('unread'));
    if (selector === '.item.is-jump-target') return getItems().filter(i => i.classList.contains('is-jump-target'));
    if (selector === '.item[data-vindex]') return getItems().filter(i => i.dataset.vindex !== undefined);
    if (selector === '.item-source[title]') {
      return getItems().map(i => i._sourceEl).filter(s => s && s.hasAttribute('title'));
    }
    const parts = selector.split(',').map(s => s.trim());
    const matched = new Set();
    for (const part of parts) {
      const keyM = part.match(/^\.item\[data-key="([^"]*)"\]$/);
      if (keyM) {
        getItems().filter(i => i.dataset.key === keyM[1]).forEach(i => matched.add(i));
        continue;
      }
      const urlM = part.match(/^\.item\[data-url="([^"]*)"\]$/);
      if (urlM) {
        getItems().filter(i => i.dataset.url === urlM[1]).forEach(i => matched.add(i));
        continue;
      }
      const vM = part.match(/^\.item\[data-vindex="(\d+)"\]$/);
      if (vM) {
        getItems().filter(i => i.dataset.vindex === vM[1]).forEach(i => matched.add(i));
        continue;
      }
    }
    return [...matched];
  }

  list.querySelectorAll = selector => matchCompoundItemSelector(selector);
  list.querySelector = selector => {
    if (selector === '.virtual-spacer[data-spacer="top"]') {
      return list.children.find(c => c.classList?.contains('virtual-spacer') && c.dataset.spacer === 'top') || null;
    }
    if (selector === '.virtual-spacer[data-spacer="bottom"]') {
      return list.children.find(c => c.classList?.contains('virtual-spacer') && c.dataset.spacer === 'bottom') || null;
    }
    return matchCompoundItemSelector(selector)[0] || null;
  };

  getElement('feedMode').value = 'all';
  getElement('historyDays').value = '1';
  getElement('openPositionMode').value = 'free';
  getElement('fontFamily').value = 'system';
  getElement('fontSize').value = 'medium';
  getElement('theme').value = 'dark';
  const data = {
    enabled: true, interval: 5, theme: 'slate-night', fontFamily: 'noto-serif', fontSize: 'large',
    feedMode: 'all', historyDays: 1, openPositionMode: 'free', readIds: [], watchRules: [], watchOnly: false,
    history: Array.from({ length: 10 }, (_, index) => ({
      id: `item-${index}`, url: `https://example.com/${index}`, title: `Item ${index}`,
      time: new Date(Date.now() - index * 60000).toISOString()
    }))
  };
  let booting = true;
  const timers = new Map();
  const frames = [];
  let timerId = 0;
  const chrome = {
    runtime: {
      getManifest: () => ({ version: 'test' }),
      sendMessage: async () => ({ ok: true })
    },
    storage: {
      local: {
        get: async keys => {
          if (booting) return new Promise(() => {});
          const requested = Array.isArray(keys) ? keys : Object.keys(data);
          return Object.fromEntries(requested.filter(key => key in data).map(key => [key, data[key]]));
        },
        set: async patch => {
          Object.assign(data, patch);
        }
      },
      onChanged: { addListener() {} }
    }
  };
  const exportedDownloads = [];
  const UrlCtor = class extends URL {};
  UrlCtor.createObjectURL = () => 'blob:mock-config';
  UrlCtor.revokeObjectURL = () => {};

  const localStorageApi = options.localStorage || {
    getItem: key => savedStorage.get(key) ?? null,
    setItem: (key, value) => savedStorage.set(key, value),
    removeItem: key => savedStorage.delete(key)
  };

  const sandbox = vm.createContext({
    console, URL: UrlCtor, Blob, chrome, performance,
    CSS: { escape: value => String(value) },
    window: {
      PopupReliability: require('./popup-reliability.js'),
      FeedState: require('./feed-state.js'),
      WatchRules: require('./watch-rules.js')
    },
    document: {
      getElementById: getElement,
      documentElement: docEl,
      body: { appendChild() {} },
      createElement: tag => {
        if (tag === 'a') {
          return {
            tagName: 'A',
            href: '',
            download: '',
            click() { exportedDownloads.push({ href: this.href, download: this.download }); },
            remove() {}
          };
        }
        const el = makeDomElement(tag);
        let parsedChild = null;
        Object.defineProperty(el, 'innerHTML', {
          get() { return ''; },
          set(html) {
            parsedChild = parseItemElementsFromHtml(html)[0] || null;
          }
        });
        Object.defineProperty(el, 'firstElementChild', {
          get() { return parsedChild; }
        });
        return el;
      },
      querySelectorAll: selector => matchCompoundItemSelector(selector)
    },
    localStorage: localStorageApi,
    ResizeObserver: class {
      constructor(cb) {
        this.cb = cb;
        this.observed = new Set();
        resizeObservers.push(this);
      }
      observe(target) { this.observed.add(target); }
      unobserve(target) { this.observed.delete(target); }
      disconnect() { this.observed.clear(); }
      trigger(entries) { this.cb(entries); }
    },
    PerformanceObserver: class { observe() {} },
    getComputedStyle: () => ({ animationName: 'none', transitionDuration: '0s', getPropertyValue: () => '' }),
    requestAnimationFrame: callback => { frames.push(callback); return frames.length; },
    setTimeout: (callback, delay) => { timers.set(++timerId, { callback, delay }); return timerId; },
    clearTimeout: id => timers.delete(id)
  });
  vm.runInContext(popupSource, sandbox, { filename: 'popup.js' });
  booting = false;
  if (options.skipInitialRender !== true) {
    sandbox.renderHistory(data);
  }
  return {
    sandbox, data, list, docEl, chrome, savedStorage, getElement, exportedDownloads, resizeObservers,
    activeElement: () => activeElement.current,
    frameCount: () => frames.length,
    flushFrames: () => frames.splice(0).forEach(callback => callback()),
    flushScrollEvents: () => {
      const queued = pendingScrollEvents.splice(0);
      queued.forEach(ev => list.dispatch('scroll', ev));
      frames.splice(0).forEach(callback => callback());
    },
    scroll: () => { list.dispatch('scroll'); frames.splice(0).forEach(callback => callback()); },
    save: () => sandbox.writeScrollPosition(data),
    refresh: () => getElement('pollNow').dispatch('click'),
    position: () => JSON.parse(savedStorage.get(scrollKey) || 'null'),
    flushTimers: () => {
      const entries = [...timers.values()];
      timers.clear();
      entries.forEach(({ callback }) => callback());
    }
  };
}

function makeVariableHeightMeasurer(baseHeightByKey) {
  const sizeScale = { small: 0.9, medium: 1, large: 1.12, xlarge: 1.25, xxlarge: 1.45 };
  const fontScale = { system: 1, 'noto-serif': 1.06, lxgw: 1.1 };
  return (el, docEl) => {
    const base = baseHeightByKey(el.dataset.key, el);
    const s = sizeScale[docEl.getAttribute('data-size')] || 1;
    const f = fontScale[docEl.getAttribute('data-font')] || 1;
    return Math.round(base * s * f);
  };
}

test('refresh without new items preserves the saved position for reopening', async () => {
  const popup = createPopup();
  popup.list.scrollTop = 125;
  popup.save();
  await popup.refresh();
  const reopened = createPopup(popup.savedStorage);
  reopened.sandbox.applyInitialPosition(reopened.data);
  assert.equal(reopened.list.scrollTop, 125);
});

test('stored historyDays above seven renders only the seven-day window', () => {
  const popup = createPopup();
  popup.data.historyDays = 8;
  popup.data.history = [{
    id: 'day-six', url: 'https://example.com/day-six', title: 'Day six',
    time: new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString()
  }, {
    id: 'day-eight', url: 'https://example.com/day-eight', title: 'Day eight',
    time: new Date(Date.now() - 7.5 * 24 * 60 * 60 * 1000).toISOString()
  }];
  popup.sandbox.applyConfig(popup.data);
  popup.sandbox.renderHistory(popup.data);
  assert.equal(popup.getElement('historyDays').value, '7');
  assert.deepEqual(popup.list.querySelectorAll('.item').map(item => item.dataset.key), ['day-six']);
});

test('warm cache reconciliation keeps more than 100 retained read keys', () => {
  const popup = createPopup();
  const readIds = Array.from({ length: 101 }, (_, index) => `read-${index}`);
  const result = popup.sandbox.reconcileCachedReadIds({ readIds }, { readIds: ['read-100'] });
  assert.equal(result.data.readIds.length, 101);
  assert.equal(result.data.readIds[0], 'read-0');
});

test('refresh keeps non-default font and size in the warm popup cache', async () => {
  const popup = createPopup();
  popup.sandbox.writePopupCache({
    enabled: true,
    interval: 5,
    theme: 'slate-night',
    fontFamily: 'noto-serif',
    fontSize: 'large',
    feedMode: 'all',
    historyDays: 1,
    history: popup.data.history
  });

  await popup.sandbox.loadHistory();

  const cached = popup.sandbox.readPopupCache();
  assert.equal(cached.fontFamily, 'noto-serif');
  assert.equal(cached.fontSize, 'large');
  assert.equal(cached.theme, 'slate-night');
  assert.equal(cached.interval, 5);
});

test('refresh saves immediately even while the scroll debounce and request are pending', async () => {
  const popup = createPopup();
  popup.list.scrollTop = 125;
  popup.scroll();
  let finish;
  popup.chrome.runtime.sendMessage = () => new Promise(resolve => { finish = resolve; });
  const refresh = popup.refresh();
  const snapshot = popup.position();
  finish({ ok: true });
  await refresh;
  assert.equal(snapshot?.scrollTop, 125);
  assert.equal(snapshot?.anchorKey, 'item-1');
});

test('refresh persists the latest reading position after inserted items shift the list', async () => {
  const popup = createPopup();
  popup.list.scrollTop = 125;
  popup.save();
  let finish;
  popup.chrome.runtime.sendMessage = () => new Promise(resolve => { finish = resolve; });
  const refresh = popup.refresh();
  popup.list.scrollTop = 325;
  popup.scroll();
  popup.data.history.unshift({
    id: 'new-item', url: 'https://example.com/new', title: 'New item', time: new Date().toISOString()
  });
  finish({ ok: true });
  await refresh;
  assert.equal(popup.list.scrollTop, 425);
  assert.equal(popup.position()?.scrollTop, 425);
  assert.equal(popup.position()?.anchorKey, 'item-3');
  assert.equal(popup.position()?.offsetTop, -25);
  popup.flushTimers();
  assert.equal(popup.position()?.scrollTop, 425, 'the pending scroll save keeps the refreshed position');
});

test('reopening follows the saved item when content above it changes', () => {
  const popup = createPopup();
  popup.list.scrollTop = 125;
  popup.save();
  popup.data.history.unshift({
    id: 'new-item', url: 'https://example.com/new', title: 'New item', time: new Date().toISOString()
  });
  const reopened = createPopup(popup.savedStorage);
  reopened.sandbox.renderHistory(popup.data, { applyInitialPosition: true });
  assert.equal(reopened.list.scrollTop, 225);
});

test('legacy positions and removed anchors fall back to the saved pixel offset', () => {
  const popup = createPopup();
  for (const anchor of [{}, { anchorKey: 'removed', anchorUrl: 'https://example.com/removed', offsetTop: -25 }]) {
    popup.savedStorage.set(scrollKey, JSON.stringify({
      feedMode: 'all', historyDays: 1, scrollTop: 125, savedAt: Date.now(), ...anchor
    }));
    popup.list.scrollTop = 0;
    assert.equal(popup.sandbox.restoreScrollPosition(popup.data), true);
    assert.equal(popup.list.scrollTop, 125);
  }
});

test('unread positioning and failed refresh keep their existing behavior', async () => {
  const popup = createPopup();
  popup.getElement('openPositionMode').value = 'unread';
  popup.list.scrollTop = 125;
  await popup.refresh();
  assert.equal(popup.position(), null);
  popup.getElement('openPositionMode').value = 'free';
  popup.save();
  popup.chrome.runtime.sendMessage = async () => ({ ok: false });
  await popup.refresh();
  assert.equal(popup.position()?.scrollTop, 125);
  assert.equal(popup.getElement('pollNow').disabled, false);
  assert.equal(popup.getElement('popupStatus').textContent, '刷新失败，请重试。');
});

test('unread jump locates the first unread once and does not advance on repeated clicks', () => {
  const popup = createPopup();
  popup.data.readIds = ['item-0', 'item-2', 'item-3', 'item-4', 'item-5', 'item-6', 'item-7', 'item-8', 'item-9'];
  popup.sandbox.renderHistory(popup.data);

  popup.list.scrollTop = 500;
  assert.equal(popup.sandbox.jumpToUnread(), 'item-1');
  assert.equal(popup.list.scrollTop, 94);
  assert.equal(popup.list.lastScrollBehavior, 'auto');
  assert.equal(popup.sandbox.jumpToUnread(), null);
  assert.equal(popup.list.scrollTop, 94);
  assert.equal(popup.data.readIds.includes('item-1'), false);
});

test('unread jump uses instant scrolling', () => {
  const popup = createPopup();
  popup.data.readIds = ['item-0', 'item-2', 'item-3', 'item-4', 'item-5', 'item-6', 'item-7', 'item-8', 'item-9'];
  popup.sandbox.renderHistory(popup.data);
  popup.list.scrollTop = 500;
  popup.sandbox.jumpToUnread();
  assert.equal(popup.list.lastScrollBehavior, 'auto');
});

test('unread jump moves keyboard focus to the target item without re-scrolling', () => {
  const popup = createPopup();
  popup.data.readIds = ['item-0', 'item-2', 'item-3', 'item-4', 'item-5', 'item-6', 'item-7', 'item-8', 'item-9'];
  popup.sandbox.renderHistory(popup.data);
  popup.list.scrollTop = 500;
  popup.sandbox.jumpToUnread();
  const target = popup.activeElement();
  assert.equal(target?.dataset.key, 'item-1');
  assert.equal(target.lastFocusOptions?.preventScroll, true);
  assert.equal(popup.getElement('jumpToUnread').classList.contains('visible'), false);
});

test('unread navigator hides while any unread is visible', () => {
  const popup = createPopup();
  popup.data.readIds = ['item-0', 'item-2', 'item-3', 'item-5', 'item-6', 'item-7', 'item-8', 'item-9'];
  popup.sandbox.renderHistory(popup.data);
  const button = popup.getElement('jumpToUnread');
  assert.equal(button.classList.contains('visible'), false);

  popup.list.scrollTop = 200;
  popup.scroll();
  assert.equal(button.classList.contains('visible'), true);
  popup.list.scrollTop = 300;
  popup.scroll();
  assert.equal(button.classList.contains('visible'), false);
});

test('unread jump advances from the current position and wraps', () => {
  const popup = createPopup();
  popup.data.readIds = ['item-0', 'item-2', 'item-3', 'item-5', 'item-6', 'item-7', 'item-8', 'item-9'];
  popup.sandbox.renderHistory(popup.data);

  popup.list.scrollTop = 200;
  popup.scroll();
  assert.equal(popup.sandbox.jumpToUnread(), 'item-4');
  assert.equal(popup.list.scrollTop, 394);

  popup.list.scrollTop = 900;
  popup.scroll();
  assert.equal(popup.sandbox.jumpToUnread(), 'item-1');
  assert.equal(popup.list.scrollTop, 94);
});

test('persisted unread watch anchors do not jump when they leave the pinned group', () => {
  const popup = createPopup();
  popup.data.history[8].watchMatched = true;
  popup.sandbox.renderHistory(popup.data);
  popup.list.scrollTop = 25;
  popup.save();
  assert.equal(popup.position().anchorKey, 'item-8');
  const reopened = createPopup(popup.savedStorage);
  reopened.sandbox.renderHistory({ ...popup.data, readIds: ['item-8'] }, { applyInitialPosition: true });
  assert.equal(reopened.list.scrollTop, 25);
});

test('refreshing after a watch item is read does not follow its old session pin on reopen', async () => {
  const popup = createPopup();
  popup.data.history[8].watchMatched = true;
  popup.sandbox.renderHistory(popup.data);
  popup.list.scrollTop = 25;
  popup.data.readIds = ['item-8'];
  popup.sandbox.renderHistory(popup.data);
  await popup.refresh();
  assert.equal(popup.position().anchorKey, 'item-8');
  const reopened = createPopup(popup.savedStorage);
  reopened.sandbox.renderHistory(popup.data, { applyInitialPosition: true });
  assert.equal(reopened.list.scrollTop, 25);
});

test('a burst of scroll events is handled once per animation frame', () => {
  const popup = createPopup();
  popup.data.readIds = ['item-0', 'item-2', 'item-3', 'item-5', 'item-6', 'item-7', 'item-8', 'item-9'];
  popup.sandbox.renderHistory(popup.data);
  popup.flushFrames();
  const button = popup.getElement('jumpToUnread');
  popup.list.scrollTop = 200;
  for (let index = 0; index < 5; index++) popup.list.dispatch('scroll');
  assert.equal(popup.frameCount(), 1);
  assert.equal(button.classList.contains('visible'), false);
  popup.flushFrames();
  assert.equal(button.classList.contains('visible'), true);
});

test('watch rule list toggles symmetric head and tail fades with its scroll position', () => {
  const popup = createPopup();
  const list = popup.getElement('watchRulesList');
  Object.assign(list, { scrollHeight: 600, clientHeight: 168 });
  const fades = () => [list.classList.contains('has-scroll-head'), list.classList.contains('has-scroll-tail')];
  list.scrollTop = 0;
  list.dispatch('scroll');
  assert.deepEqual(fades(), [false, true]);
  list.scrollTop = 200;
  list.dispatch('scroll');
  assert.deepEqual(fades(), [true, true]);
  list.scrollTop = 432;
  list.dispatch('scroll');
  assert.deepEqual(fades(), [true, false]);
});

test('optimistic openHistoryItem keeps more than 100 readIds in split meta cache without touching preview cache', async () => {
  const popup = createPopup();
  popup.data.readIds = Array.from({ length: 120 }, (_, i) => `old-read-${i}`);
  popup.sandbox.writePopupCache({ ...popup.data, history: popup.data.history });
  const previewBefore = popup.sandbox.localStorage.getItem('popupPreviewCache');
  popup.sandbox.renderHistory(popup.data);
  const firstItem = popup.list.querySelectorAll('.item')[0];
  await popup.sandbox.openHistoryItem(firstItem);
  const metaSnapshot = JSON.parse(popup.sandbox.localStorage.getItem('popupMetaCache'));
  assert.ok(metaSnapshot.data.readIds.length >= 121, `expected >= 121 readIds, got ${metaSnapshot.data.readIds.length}`);
  assert.ok(metaSnapshot.data.readIds.includes('old-read-0'));
  assert.ok(metaSnapshot.data.readIds.includes(firstItem.dataset.key));
  assert.equal(popup.sandbox.localStorage.getItem('popupPreviewCache'), previewBefore, 'clicking an item does not re-serialize preview history');
  assert.equal(popup.sandbox.localStorage.getItem('popupDataSnapshot'), null, 'legacy monolithic cache key is cleaned up');
});

test('2500-item dynamic virtual list bounds DOM nodes and supports scroll, jump, anchor restore, open, and markAllRead', async () => {
  const popup = createPopup();
  const now = Date.now();
  const items2500 = Array.from({ length: 2500 }, (_, i) => ({
    id: `v-${i}`,
    url: `https://example.com/v/${i}`,
    title: `Virtual item ${i}`,
    summary: `Summary for item ${i}`,
    source: 'X：Test (@test)',
    time: new Date(now - i * 1000).toISOString()
  }));
  popup.data.history = items2500;
  popup.data.historyRevision = 1;
  popup.data.readIds = items2500.filter((_, i) => i !== 1800).map(item => item.id);
  popup.sandbox.renderHistory(popup.data);

  const mountedCount = popup.list.querySelectorAll('.item').length;
  assert.ok(mountedCount > 0 && mountedCount <= 30, `expected <= 30 mounted DOM nodes for 2500 items, got ${mountedCount}`);

  const jumpedKey = popup.sandbox.jumpToUnread();
  assert.equal(jumpedKey, 'v-1800');
  assert.equal(popup.activeElement()?.dataset.key, 'v-1800');
  assert.equal(popup.getElement('jumpToUnread').classList.contains('visible'), false);

  popup.list.scrollTop += 20;
  popup.scroll();
  popup.save();
  assert.equal(popup.position()?.anchorKey, 'v-1800');
  const reopened = createPopup(popup.savedStorage);
  reopened.data.history = items2500;
  reopened.data.readIds = popup.data.readIds;
  reopened.sandbox.renderHistory(reopened.data, { applyInitialPosition: true });
  const restoredAnchor = reopened.sandbox.window.PopupReliability.captureScrollAnchor(reopened.list);
  assert.equal(restoredAnchor?.anchorKey, 'v-1800');

  const targetEl = reopened.list.querySelectorAll('.item').find(el => el.dataset.key === 'v-1800');
  assert.ok(targetEl, 'restored virtual anchor is mounted in DOM');
  await reopened.sandbox.openHistoryItem(targetEl);
  assert.equal(targetEl.classList.contains('read'), true);
  assert.equal(reopened.sandbox.hasAnyUnreadItem(), false, 'virtual entry state updated on openHistoryItem');

  reopened.data.readIds = [];
  reopened.data.historyRevision = 2;
  reopened.sandbox.renderHistory(reopened.data);
  assert.equal(reopened.sandbox.hasAnyUnreadItem(), true);
  reopened.chrome.runtime.sendMessage = async () => ({ ok: false, error: 'boom' });
  await reopened.getElement('markAllRead').dispatch('click');
  assert.equal(reopened.sandbox.hasAnyUnreadItem(), true, 'failed markAllRead restores virtual unread state');

  reopened.sandbox.cacheLoadedPopupData(reopened.data);
  const preview = JSON.parse(reopened.sandbox.localStorage.getItem('popupPreviewCache'));
  assert.equal(preview.items.length, 40, 'preview cache is strictly capped at 40 items');

  reopened.getElement('scrollToBottom').dispatch('click');
  const tailKeys = reopened.list.querySelectorAll('.item').map(el => el.dataset.key);
  assert.ok(tailKeys.includes('v-2499'), 'scrollToBottom mounts the final virtual item');
});

test('Critical #1: incremental virtual DOM reuse preserves focused element, mousedown target, and jump highlight across scroll', () => {
  const heightFn = makeVariableHeightMeasurer(key => {
    const idx = Number(String(key).split('-')[1]) || 0;
    return 70 + (idx % 5) * 55;
  });
  const popup = createPopup(new Map(), { viewportHeight: 562, clampScrollTop: true, measureItemHeight: heightFn });
  const now = Date.now();
  popup.data.history = Array.from({ length: 120 }, (_, i) => ({
    id: `inc-${i}`,
    url: `https://example.com/inc/${i}`,
    title: `Title ${i}`,
    summary: i % 2 === 0 ? 'Long summary '.repeat(12) : 'Short',
    time: new Date(now - i * 1000).toISOString()
  }));
  popup.data.readIds = popup.data.history.filter((_, i) => i !== 60).map(x => x.id);
  popup.sandbox.renderHistory(popup.data);

  // Focus item inc-3, then scroll across multiple item boundaries while inc-3 remains in window
  const el3 = popup.list.querySelectorAll('.item').find(el => el.dataset.key === 'inc-3');
  assert.ok(el3);
  el3.focus();
  const topSpacerBefore = popup.list.querySelector('.virtual-spacer[data-spacer="top"]');
  const bottomSpacerBefore = popup.list.querySelector('.virtual-spacer[data-spacer="bottom"]');

  popup.list.scrollTop = 320;
  popup.scroll();

  const el3After = popup.list.querySelectorAll('.item').find(el => el.dataset.key === 'inc-3');
  assert.equal(el3After, el3, 'scrolling across item boundaries reuses the exact DOM instance');
  assert.equal(el3After.isConnected, true);
  assert.equal(popup.activeElement(), el3, 'keyboard focus stays on the reused DOM element');
  assert.equal(popup.list.querySelector('.virtual-spacer[data-spacer="top"]'), topSpacerBefore, 'top spacer is preserved');
  assert.equal(popup.list.querySelector('.virtual-spacer[data-spacer="bottom"]'), bottomSpacerBefore, 'bottom spacer is preserved');

  // jumpToUnread + async scroll event must preserve both focus and .is-jump-target
  assert.equal(popup.sandbox.jumpToUnread(), 'inc-60');
  const jumpTarget = popup.list.querySelectorAll('.item').find(el => el.dataset.key === 'inc-60');
  assert.ok(jumpTarget);
  assert.equal(jumpTarget.classList.contains('is-jump-target'), true);
  assert.equal(popup.activeElement(), jumpTarget);

  popup.flushScrollEvents();
  const jumpTargetAfterScroll = popup.list.querySelectorAll('.item').find(el => el.dataset.key === 'inc-60');
  assert.equal(jumpTargetAfterScroll, jumpTarget, 'async scroll after jumpToUnread reuses target node');
  assert.equal(jumpTargetAfterScroll.classList.contains('is-jump-target'), true, 'jump highlight survives async scroll');
  assert.equal(popup.activeElement(), jumpTarget, 'focus survives async scroll after jumpToUnread');
});

test('Critical #2: scrollToBottom converges to true bottom for both tall-tail and short-tail variable heights', () => {
  const now = Date.now();
  // Case A: tail items are much taller (340px) than estimate (~100px)
  const tallTailPopup = createPopup(new Map(), {
    viewportHeight: 562,
    clampScrollTop: true,
    measureItemHeight: key => {
      const idx = Number(String(key.dataset.key).split('-')[1]) || 0;
      return idx >= 170 ? 340 : 90;
    }
  });
  tallTailPopup.data.history = Array.from({ length: 200 }, (_, i) => ({
    id: `tall-${i}`,
    url: `https://example.com/tall/${i}`,
    title: `Tall tail ${i}`,
    summary: 'Short text',
    time: new Date(now - i * 1000).toISOString()
  }));
  tallTailPopup.sandbox.renderHistory(tallTailPopup.data);
  tallTailPopup.getElement('scrollToBottom').dispatch('click');
  const maxTall = Math.max(0, tallTailPopup.list.scrollHeight - tallTailPopup.list.clientHeight);
  assert.ok(Math.abs(tallTailPopup.list.scrollTop - maxTall) <= 1, `tall tail must reach true bottom (${tallTailPopup.list.scrollTop} vs ${maxTall})`);
  const lastTallEl = tallTailPopup.list.querySelectorAll('.item').find(el => el.dataset.key === 'tall-199');
  assert.ok(lastTallEl, 'final tall item is mounted');
  assert.ok(Math.abs(lastTallEl.getBoundingClientRect().bottom - 562) <= 2, 'final tall item aligns with viewport bottom');

  // Case B: tail items are much shorter (64px) than long-summary estimate (~320px)
  const shortTailPopup = createPopup(new Map(), {
    viewportHeight: 562,
    clampScrollTop: true,
    measureItemHeight: () => 64
  });
  shortTailPopup.data.history = Array.from({ length: 200 }, (_, i) => ({
    id: `short-${i}`,
    url: `https://example.com/short/${i}`,
    title: 'A very long title '.repeat(5),
    summary: 'Very long summary text '.repeat(16),
    time: new Date(now - i * 1000).toISOString()
  }));
  shortTailPopup.sandbox.renderHistory(shortTailPopup.data);
  shortTailPopup.getElement('scrollToBottom').dispatch('click');
  const maxShort = Math.max(0, shortTailPopup.list.scrollHeight - shortTailPopup.list.clientHeight);
  assert.ok(Math.abs(shortTailPopup.list.scrollTop - maxShort) <= 1, `short tail must reach true bottom (${shortTailPopup.list.scrollTop} vs ${maxShort})`);
  const topSpacer = shortTailPopup.list.querySelector('.virtual-spacer[data-spacer="top"]');
  const topSpacerPx = parseFloat(topSpacer.style.height) || 0;
  assert.ok(topSpacerPx <= shortTailPopup.list.scrollTop + 1, `no blank top spacer exposed (${topSpacerPx} <= ${shortTailPopup.list.scrollTop})`);
  const mountedItems = shortTailPopup.list.querySelectorAll('.item');
  assert.ok(mountedItems.some(el => el.getBoundingClientRect().top <= 1 && el.getBoundingClientRect().bottom > 0), 'viewport top is covered by a mounted item');
});

test('Critical #3: scrollToFirstUnread and jumpToUnread calibrate accurately to 6px top offset under variable heights', () => {
  const heightFn = makeVariableHeightMeasurer(key => {
    const idx = Number(String(key).split('-')[1]) || 0;
    // Deliberately make idx-1 very tall (330px) while idx is short (64px) so estimate error would clip idx off-screen without calibration
    if (idx === 119 || idx === 179) return 330;
    if (idx === 120 || idx === 180) return 64;
    return 64 + (idx % 4) * 75;
  });
  const popup = createPopup(new Map(), { viewportHeight: 562, clampScrollTop: true, measureItemHeight: heightFn });
  const now = Date.now();
  popup.data.history = Array.from({ length: 220 }, (_, i) => ({
    id: `var-${i}`,
    url: `https://example.com/var/${i}`,
    title: `Item ${i}`,
    summary: 'Medium text',
    time: new Date(now - i * 1000).toISOString()
  }));
  popup.data.openPositionMode = 'unread';
  popup.data.readIds = popup.data.history.filter((_, i) => i !== 120 && i !== 180).map(x => x.id);

  // Initial scrollToFirstUnread -> var-120 at top = 6px
  popup.sandbox.renderHistory(popup.data, { applyInitialPosition: true });
  const firstUnreadEl = popup.list.querySelectorAll('.item').find(el => el.dataset.key === 'var-120');
  assert.ok(firstUnreadEl, 'first unread item is mounted');
  const firstTop = firstUnreadEl.getBoundingClientRect().top;
  assert.ok(Math.abs(firstTop - 6) <= 1, `scrollToFirstUnread calibrated target to 6px, got ${firstTop}`);
  assert.equal(popup.getElement('jumpToUnread').classList.contains('visible'), false);

  // Scroll to top where no unread is visible, then jumpToUnread -> var-120; scroll past 120, then jumpToUnread -> var-180
  popup.list.scrollTop = 0;
  popup.scroll();
  assert.equal(popup.getElement('jumpToUnread').classList.contains('visible'), true);
  assert.equal(popup.sandbox.jumpToUnread(), 'var-120');
  const jumped120 = popup.list.querySelectorAll('.item').find(el => el.dataset.key === 'var-120');
  assert.ok(Math.abs(jumped120.getBoundingClientRect().top - 6) <= 1, `jumpToUnread calibrated var-120 to 6px, got ${jumped120.getBoundingClientRect().top}`);
  assert.equal(popup.getElement('jumpToUnread').classList.contains('visible'), false);

  // Scroll between var-120 and var-180
  popup.list.scrollTop = popup.list.scrollTop + 700;
  popup.scroll();
  assert.equal(popup.getElement('jumpToUnread').classList.contains('visible'), true);
  assert.equal(popup.sandbox.jumpToUnread(), 'var-180');
  const jumped180 = popup.list.querySelectorAll('.item').find(el => el.dataset.key === 'var-180');
  assert.ok(jumped180);
  assert.ok(Math.abs(jumped180.getBoundingClientRect().top - 6) <= 1, `jumpToUnread calibrated var-180 to 6px, got ${jumped180.getBoundingClientRect().top}`);
  assert.equal(popup.getElement('jumpToUnread').classList.contains('visible'), false);
});

test('Critical #4: readPopupCache returns null when popupPreviewCache is missing or corrupted', () => {
  const popup = createPopup();
  popup.sandbox.writePopupCache({ ...popup.data, history: popup.data.history });
  assert.ok(popup.sandbox.readPopupCache(), 'valid meta + preview returns warm cache');

  popup.savedStorage.delete('popupPreviewCache');
  assert.equal(popup.sandbox.readPopupCache(), null, 'missing preview cache returns null instead of empty history');

  popup.savedStorage.set('popupPreviewCache', '{broken json');
  assert.equal(popup.sandbox.readPopupCache(), null, 'corrupted preview cache returns null instead of empty history');
  assert.equal(popup.savedStorage.has('popupPreviewCache'), false, 'corrupted preview cache is cleaned up');
});

test('Critical #5: virtual openHistoryItem and markAllRead rollback by stable key under concurrent reload', async () => {
  const popup = createPopup(new Map(), { viewportHeight: 562, clampScrollTop: true });
  const now = Date.now();
  const baseItems = Array.from({ length: 80 }, (_, i) => ({
    id: `k-${i}`,
    url: `https://example.com/k/${i}`,
    title: `Key item ${i}`,
    time: new Date(now - (i + 10) * 1000).toISOString()
  }));
  popup.data.history = baseItems;
  popup.data.historyRevision = 1;
  // k-0..k-4 read, k-5 unread, rest read
  popup.data.readIds = baseItems.filter((_, i) => i !== 5).map(x => x.id);
  popup.sandbox.renderHistory(popup.data);

  const el5 = popup.list.querySelectorAll('.item').find(el => el.dataset.key === 'k-5');
  assert.ok(el5);
  let finishOpen;
  popup.chrome.runtime.sendMessage = () => new Promise(resolve => { finishOpen = resolve; });

  const openPromise = popup.sandbox.openHistoryItem(el5);
  // While openItem IPC is in flight, a background poll prepends 3 already-read items, shifting k-5 from index 5 to index 8
  const prepended = Array.from({ length: 3 }, (_, i) => ({
    id: `prep-${i}`,
    url: `https://example.com/prep/${i}`,
    title: `Prep ${i}`,
    time: new Date(now - i * 1000).toISOString()
  }));
  popup.data.history = [...prepended, ...baseItems];
  popup.data.readIds = [...popup.data.readIds, ...prepended.map(x => x.id), 'k-5'];
  popup.data.historyRevision = 2;
  popup.sandbox.renderHistory(popup.data);

  // Now fail openItem -> rollback must restore k-5 (at index 8), NOT k-2 (now sitting at old index 5)!
  finishOpen({ ok: false, reason: 'tab-create-failed' });
  await openPromise;

  const entries = vm.runInContext('virtualListState.entries', popup.sandbox);
  assert.equal(entries[5].key, 'k-2');
  assert.equal(entries[5].isUnread, false, 'unrelated item shifted into old index 5 must remain read');
  assert.equal(entries[8].key, 'k-5');
  assert.equal(entries[8].isUnread, true, 'original target key k-5 is restored to unread at its new index');

  // Same guarantee for markAllRead rollback under concurrent prepend
  let finishMarkAll;
  popup.chrome.runtime.sendMessage = () => new Promise(resolve => { finishMarkAll = resolve; });
  popup.chrome.storage.local.get = async () => { throw new Error('reload failed'); };
  const markPromise = popup.getElement('markAllRead').dispatch('click');

  const extraRead = { id: 'extra-read', url: 'https://example.com/extra-read', title: 'Extra', time: new Date(now + 1000).toISOString() };
  popup.data.history = [extraRead, ...popup.data.history];
  popup.data.readIds = [...popup.data.readIds, 'extra-read'];
  popup.data.historyRevision = 3;
  popup.sandbox.renderHistory(popup.data);

  finishMarkAll({ ok: false, error: 'boom' });
  await markPromise;

  const entriesAfterMark = vm.runInContext('virtualListState.entries', popup.sandbox);
  const extraEntry = entriesAfterMark.find(e => e.key === 'extra-read');
  const k5Entry = entriesAfterMark.find(e => e.key === 'k-5');
  const k2Entry = entriesAfterMark.find(e => e.key === 'k-2');
  assert.equal(extraEntry.isUnread, false, 'concurrently prepended read item is not corrupted');
  assert.equal(k2Entry.isUnread, false, 'previously read item k-2 is not corrupted');
  assert.equal(k5Entry.isUnread, true, 'previously unread k-5 is restored by stable key');
});

test('Important #1: getItemOpenUrl matches getSafeHttpsUrl normalization and clicks match dataset.url', async () => {
  const popup = createPopup();
  const safe = popup.sandbox.window.PopupReliability.getSafeHttpsUrl;
  const cases = [
    'https://example.com',
    'https://Example.COM/Path?a=1',
    'https://example.com/a/../b',
    'https://example.com:443/test',
    'https://example.com/a?q=it\'s',
    'https:///',
    'https://:80',
    'https://example.com/normal/path-123_ok?x=1&y=2#top',
    'http://insecure.example.com/a'
  ];
  for (const raw of cases) {
    assert.equal(popup.sandbox.getItemOpenUrl({ url: raw }), safe(raw), `normalized URL mismatch for ${raw}`);
  }

  popup.data.history = [{
    id: 'root-url',
    url: 'https://Example.COM',
    title: 'Root URL without trailing slash',
    time: new Date().toISOString()
  }];
  popup.sandbox.renderHistory(popup.data);
  const el = popup.list.querySelectorAll('.item')[0];
  assert.equal(el.dataset.url, 'https://example.com/', 'rendered data-url is canonicalized');
  await popup.sandbox.openHistoryItem(el);
  assert.equal(el.classList.contains('read'), true);
});

test('Important #2: typography changes via change event, sync, rollback, and activateVirtualList preserve anchor and discard stale heights', async () => {
  const heightFn = makeVariableHeightMeasurer(key => {
    const idx = Number(String(key).split('-')[1]) || 0;
    return 80 + (idx % 4) * 55;
  });
  const popup = createPopup(new Map(), { viewportHeight: 562, clampScrollTop: true, measureItemHeight: heightFn });
  const now = Date.now();
  popup.data.fontFamily = 'system';
  popup.data.fontSize = 'medium';
  popup.data.history = Array.from({ length: 120 }, (_, i) => ({
    id: `typo-${i}`,
    url: `https://example.com/typo/${i}`,
    title: `Typography item ${i}`,
    summary: `Summary ${i}`,
    time: new Date(now - i * 1000).toISOString()
  }));
  popup.sandbox.applyConfig(popup.data);
  popup.sandbox.renderHistory(popup.data);
  popup.flushFrames();

  // Scroll deep into list
  popup.list.scrollTop = 7500;
  popup.scroll();
  const anchorBefore = popup.sandbox.window.PopupReliability.captureScrollAnchor(popup.list);
  assert.ok(anchorBefore?.anchorKey);

  // Dispatch real fontSizeEl.change (which synchronously mutates data-size, shifting overscan heights immediately!)
  popup.getElement('fontSize').value = 'xxlarge';
  popup.getElement('fontSize').dispatch('change');
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  popup.flushFrames();

  const anchorAfterSize = popup.sandbox.window.PopupReliability.captureScrollAnchor(popup.list);
  assert.equal(anchorAfterSize?.anchorKey, anchorBefore.anchorKey, 'fontSize change preserves pre-mutation anchor');
  assert.ok(Math.abs(anchorAfterSize.offsetTop - anchorBefore.offsetTop) <= 2, 'offsetTop stays aligned after fontSize change');

  // Observe local commit (as chrome.storage.onChanged does), then cloud sync updates typography
  await popup.sandbox.refreshPopupConfigFromStorage({ skipUnchangedWatchRules: true });
  popup.data.fontFamily = 'lxgw';
  popup.data.fontSize = 'small';
  await popup.sandbox.refreshPopupConfigFromStorage({ skipUnchangedWatchRules: true });
  popup.flushFrames();
  const anchorAfterSync = popup.sandbox.window.PopupReliability.captureScrollAnchor(popup.list);
  assert.equal(anchorAfterSync?.anchorKey, anchorBefore.anchorKey, 'sync typography update preserves anchor');

  // Persistence failure rollback via applyConfigSnapshot restores previous typography and virtual heights
  const committedHeightBeforeFail = vm.runInContext('virtualListState.heights[0]', popup.sandbox);
  popup.chrome.storage.local.set = async () => { throw new Error('quota failed'); };
  popup.getElement('fontSize').value = 'xxlarge';
  popup.getElement('fontSize').dispatch('change');
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  popup.flushFrames();
  assert.equal(popup.docEl.getAttribute('data-size'), 'small', 'failed persistence rolls back data-size');
  assert.equal(vm.runInContext('virtualListState.typographyKey', popup.sandbox), 'lxgw|small');
  assert.ok(Math.abs(vm.runInContext('virtualListState.heights[0]', popup.sandbox) - committedHeightBeforeFail) <= 2);

  // activateVirtualList must drop prevHeightsByKey when typographyKey changed
  const staleHeight = vm.runInContext('virtualListState.heights[0]', popup.sandbox);
  popup.getElement('fontSize').value = 'xxlarge';
  popup.docEl.setAttribute('data-size', 'xxlarge');
  popup.data.historyRevision = 99;
  popup.sandbox.renderHistory(popup.data, { skipUnchanged: false });
  const newHeight0 = vm.runInContext('virtualListState.heights[0]', popup.sandbox);
  assert.notEqual(newHeight0, staleHeight, 'activateVirtualList discards stale measured heights when typographyKey changes');
});

test('Important #3: watchOnly preview caches matching watch items past #40, and clamped free-scroll preview defers restore', () => {
  const popup = createPopup(new Map(), { viewportHeight: 562, clampScrollTop: true });
  const now = Date.now();
  const rules = [{ id: 'rule-1', source: 'X', author: 'VIP', keywords: [], enabled: true }];
  const allItems = Array.from({ length: 80 }, (_, i) => ({
    id: `w-${i}`,
    url: `https://example.com/w/${i}`,
    title: `Item ${i}`,
    source: i >= 50 ? 'X：VIP (@vip)' : 'Other',
    watchMatched: i >= 50,
    watchRuleIds: i >= 50 ? ['rule-1'] : [],
    time: new Date(now - i * 1000).toISOString()
  }));

  // Save watchOnly=true warm cache -> preview must capture matching watch items past #40
  popup.sandbox.cacheLoadedPopupData({
    ...popup.data,
    watchOnly: true,
    watchRules: rules,
    history: allItems
  });
  const cachedWatch = popup.sandbox.readPopupCache('all');
  assert.ok(cachedWatch, 'watchOnly warm cache hits');
  assert.equal(cachedWatch.history.length, 30, 'watchOnly preview contains the 30 matching watch items');
  assert.equal(cachedWatch.history[0].id, 'w-50');

  // Mismatched watchOnly in preview cache must miss (return null)
  const metaRaw = JSON.parse(popup.savedStorage.get('popupMetaCache'));
  metaRaw.data.watchOnly = false;
  popup.savedStorage.set('popupMetaCache', JSON.stringify(metaRaw));
  assert.equal(popup.sandbox.readPopupCache('all'), null, 'mismatched watchOnly between meta and preview misses cleanly');

  // Clamped free-scroll anchor near item #38 in 40-item preview defers restore until full storage arrives
  const scrollPopup = createPopup(new Map(), { viewportHeight: 562, clampScrollTop: true });
  const fullItems = Array.from({ length: 80 }, (_, i) => ({
    id: `c-${i}`,
    url: `https://example.com/c/${i}`,
    title: `Clamp item ${i}`,
    time: new Date(now - i * 1000).toISOString()
  }));
  scrollPopup.data.openPositionMode = 'free';
  scrollPopup.data.watchOnly = false;
  scrollPopup.data.history = fullItems;
  scrollPopup.sandbox.renderHistory(scrollPopup.data);

  // Scroll to c-38 and align it at offsetTop = -10, then save position
  scrollPopup.sandbox.scrollToVirtualIndex(38, -10);
  scrollPopup.save();
  assert.equal(scrollPopup.position()?.anchorKey, 'c-38');

  // Reopen with 40-item preview (total 4000px, maxScrollTop = 3438px -> c-38 clamped far below -10)
  const reopened = createPopup(scrollPopup.savedStorage, { viewportHeight: 562, clampScrollTop: true });
  reopened.data.openPositionMode = 'free';
  reopened.data.history = fullItems.slice(0, 40);
  reopened.sandbox.renderHistory(reopened.data, { applyInitialPosition: true, persistWatchPins: false, isPreviewCache: true });
  assert.equal(vm.runInContext('deferredInitialScrollRestore', reopened.sandbox), true, 'clamped preview anchor marks deferredInitialScrollRestore=true');

  // Authoritative storage render completes exact restore to c-38 at -10
  reopened.data.history = fullItems;
  reopened.sandbox.renderHistory(reopened.data, { applyInitialPosition: true });
  const finalAnchor = reopened.sandbox.window.PopupReliability.captureScrollAnchor(reopened.list);
  assert.equal(finalAnchor?.anchorKey, 'c-38');
  assert.ok(Math.abs(finalAnchor.offsetTop - (-10)) <= 1, `full storage restores exact offsetTop=-10, got ${finalAnchor.offsetTop}`);
});

test('Important #4: sendRuntimeMessageWithTimeout only retries when retry:true and never retries side-effecting messages by default', async () => {
  const popup = createPopup();
  let attempts = 0;
  popup.chrome.runtime.sendMessage = async () => {
    attempts++;
    if (attempts === 1) throw new Error('Could not establish connection. Receiving end does not exist.');
    return { ok: true };
  };
  const retryPromise = popup.sandbox.sendRuntimeMessageWithTimeout({ type: 'configChanged' }, 500, { retry: true });
  await new Promise(resolve => setImmediate(resolve));
  popup.flushTimers();
  const retryResult = await retryPromise;
  assert.equal(attempts, 2, 'explicit retry:true retries once after transient SW wake error');
  assert.equal(retryResult.ok, true);

  // Non-idempotent side-effecting messages must NOT retry by default
  for (const type of ['openItem', 'pollNow', 'feedModeChanged', 'importConfigSnapshot']) {
    let sideEffectAttempts = 0;
    popup.chrome.runtime.sendMessage = async () => {
      sideEffectAttempts++;
      throw new Error('Could not establish connection. Receiving end does not exist.');
    };
    await assert.rejects(
      popup.sandbox.sendRuntimeMessageWithTimeout({ type }, 500),
      /Receiving end does not exist/
    );
    assert.equal(sideEffectAttempts, 1, `${type} must not auto-retry by default`);
  }

  // Timeout unblocks hanging request
  popup.chrome.runtime.sendMessage = () => new Promise(() => {});
  const timeoutPromise = popup.sandbox.sendRuntimeMessageWithTimeout({ type: 'pollNow' }, 50);
  popup.flushTimers();
  await assert.rejects(timeoutPromise, /Message timed out after 50ms/);
});

test('Important #5: focusin on .item updates truncated .item-source title', () => {
  const popup = createPopup(new Map(), {
    measureSourceOverflow: (_sourceEl, itemEl) => itemEl.dataset.key === 'item-0'
  });
  popup.data.history[0].source = 'Very Long Truncated Source Name';
  popup.data.history[1].source = 'Short';
  popup.sandbox.renderHistory(popup.data);

  const items = popup.list.querySelectorAll('.item');
  popup.list.dispatch('focusin', { target: items[0] });
  assert.equal(items[0]._sourceEl.getAttribute('title'), 'Very Long Truncated Source Name', 'focusin sets title on overflowing source');

  popup.list.dispatch('focusin', { target: items[1] });
  assert.equal(items[1]._sourceEl.getAttribute('title'), null, 'focusin does not set title on non-overflowing source');
});

test('Important #6: localStorage failures do not crash scroll, cache, or appearance helpers', () => {
  const throwingStorage = {
    getItem() { throw new Error('SecurityError'); },
    setItem() { throw new Error('QuotaExceededError'); },
    removeItem() { throw new Error('SecurityError'); }
  };
  const popup = createPopup(new Map(), { localStorage: throwingStorage });
  assert.doesNotThrow(() => popup.sandbox.readScrollPosition());
  assert.doesNotThrow(() => popup.sandbox.clearScrollPosition());
  assert.doesNotThrow(() => popup.sandbox.writeScrollPosition(popup.data));
  assert.doesNotThrow(() => popup.sandbox.applyTheme('slate-night'));
  assert.doesNotThrow(() => popup.sandbox.applyFontSize('large'));
  assert.doesNotThrow(() => popup.sandbox.applyFontFamily('lxgw'));
  assert.doesNotThrow(() => popup.sandbox.writePopupCache({ ...popup.data }));
  assert.equal(popup.sandbox.readPopupCache(), null);
});

test('virtual <-> non-virtual (>40 <-> <=40) transitions and ResizeObserver filtering work cleanly', () => {
  const popup = createPopup(new Map(), { viewportHeight: 562, clampScrollTop: true });
  const now = Date.now();
  const makeItems = n => Array.from({ length: n }, (_, i) => ({
    id: `sw-${i}`,
    url: `https://example.com/sw/${i}`,
    title: `Switch item ${i}`,
    time: new Date(now - i * 1000).toISOString()
  }));

  // >40 -> virtual active
  popup.data.history = makeItems(60);
  popup.data.historyRevision = 1;
  popup.sandbox.renderHistory(popup.data);
  assert.equal(vm.runInContext('virtualListState.active', popup.sandbox), true);
  assert.ok(popup.list.querySelector('.virtual-spacer[data-spacer="top"]'));

  // ResizeObserver callback with unchanged height should not schedule a rAF
  const virtualRo = popup.resizeObservers[popup.resizeObservers.length - 1];
  const firstMounted = popup.list.querySelectorAll('.item[data-vindex]')[0];
  popup.flushFrames();
  virtualRo.trigger([{ target: firstMounted, contentRect: { height: 100 } }]);
  assert.equal(popup.frameCount(), 0, 'unchanged ResizeObserver entry skips scheduling rAF');

  // <=40 -> virtual deactivated, no spacers left
  popup.data.history = makeItems(20);
  popup.data.historyRevision = 2;
  popup.sandbox.renderHistory(popup.data);
  assert.equal(vm.runInContext('virtualListState.active', popup.sandbox), false);
  assert.equal(popup.list.querySelector('.virtual-spacer[data-spacer="top"]'), null);
  assert.equal(popup.list.querySelectorAll('.item').length, 20);

  // Back to >40 -> virtual re-activated cleanly
  popup.data.history = makeItems(55);
  popup.data.historyRevision = 3;
  popup.sandbox.renderHistory(popup.data);
  assert.equal(vm.runInContext('virtualListState.active', popup.sandbox), true);
  assert.ok(popup.list.querySelector('.virtual-spacer[data-spacer="top"]'));
  assert.ok(popup.list.querySelectorAll('.item').length <= 30);
});

test('Minor #2: popup-log seals bootLogs chronologically and caches localStorage debug flag', () => {
  let getItemCalls = 0;
  let now = 10;
  const consoleLines = [];
  const ctx = vm.createContext({
    window: {},
    chrome: { runtime: { getManifest: () => ({ version: '1.0.0' }) } },
    performance: { now: () => (now += 5) },
    localStorage: {
      getItem(k) {
        if (k === 'popupPerfDebug') getItemCalls++;
        return '0';
      }
    },
    console: { log: line => consoleLines.push(line) }
  });
  vm.runInContext(popupLogSource, ctx, { filename: 'popup-log.js' });
  const log = ctx.window.__popupPerfLog;
  log('init-start');
  log('scroll-event', { edge: true });
  log('settings-click');
  log('poll-start');

  assert.equal(getItemCalls, 1, 'localStorage popupPerfDebug is read only once at boot');
  const snapshot = ctx.window.__popupPerf.snapshot();
  const times = snapshot.map(line => JSON.parse(line.replace(/^\[POPUP\]\[perf\] /, '')).t);
  for (let i = 1; i < times.length; i++) {
    assert.ok(times[i] >= times[i - 1], `snapshot timestamps must be monotonic: ${times.join(', ')}`);
  }
  assert.equal(consoleLines.length, 0);
  ctx.window.__popupPerfDebug = true;
  log('after-debug-on');
  assert.equal(consoleLines.length, 1, 'window.__popupPerfDebug dynamic override still enables console output');
});

test('warm preview in unread mode defers initial scroll when all preview items are read and unread lies past item 40', () => {
  const popup = createPopup();
  const now = Date.now();
  const allItems = Array.from({ length: 80 }, (_, i) => ({
    id: `u-${i}`,
    url: `https://example.com/u/${i}`,
    title: `Item ${i}`,
    time: new Date(now - i * 1000).toISOString()
  }));
  const readIds = allItems.slice(0, 55).map(item => item.id);
  const previewData = {
    ...popup.data,
    openPositionMode: 'unread',
    history: allItems.slice(0, 40),
    readIds
  };
  const fullData = {
    ...popup.data,
    openPositionMode: 'unread',
    history: allItems,
    readIds
  };

  popup.sandbox.renderHistory(previewData, { applyInitialPosition: true, persistWatchPins: false, isPreviewCache: true });
  assert.equal(popup.list.scrollTop, 0, 'preview stays at top when no unread is in first 40');

  const anchor = popup.sandbox.window.PopupReliability.captureScrollAnchor(popup.list);
  assert.equal(anchor?.anchorKey, 'u-0');
  const shouldRestore = !vm.runInContext('deferredInitialScrollRestore', popup.sandbox);
  assert.equal(shouldRestore, false, 'preview with no unread marks deferredInitialScrollRestore=true');
  popup.sandbox.renderHistory(fullData, shouldRestore ? { scrollAnchor: anchor } : { applyInitialPosition: true });
  assert.ok(popup.list.scrollTop > 4000, `expected jump to unread u-55 in full storage, got scrollTop=${popup.list.scrollTop}`);
  const mountedKeys = popup.list.querySelectorAll('.item').map(el => el.dataset.key);
  assert.ok(mountedKeys.includes('u-55'), 'unread item past #40 is mounted and visible after full storage render');
});

test('browserSyncEnabled toggle and exportConfig succeed without ReferenceError', async () => {
  const popup = createPopup();
  const syncSwitch = popup.getElement('browserSyncEnabled');
  const exportBtn = popup.getElement('exportConfig');
  const statusEl = popup.getElement('popupStatus');

  popup.chrome.runtime.sendMessage = async msg => {
    if (msg.type === 'setBrowserSyncEnabled') {
      return { ok: true, syncState: { enabled: msg.enabled, lastSyncAt: new Date().toISOString(), lastError: '' } };
    }
    return { ok: true };
  };
  syncSwitch.checked = false;
  await syncSwitch.dispatch('change');
  assert.equal(syncSwitch.checked, false, 'browserSyncEnabled switch stays toggled after success');
  assert.equal(statusEl.textContent, '', 'browserSyncEnabled success clears status without throwing');

  await exportBtn.dispatch('click');
  assert.equal(popup.exportedDownloads.length, 1, 'exportConfig triggers file download');
  assert.equal(exportBtn.textContent, '成功', 'exportConfig shows success label');
  assert.equal(statusEl.textContent, '', 'exportConfig success does not overwrite with error');
});

test('watchOnly change invalidates scroll context across views', () => {
  const popup = createPopup();
  popup.data.watchOnly = false;
  popup.list.scrollTop = 250;
  popup.save();
  assert.equal(popup.position()?.watchOnly, false);

  popup.list.scrollTop = 0;
  const restored = popup.sandbox.restoreScrollPosition({ ...popup.data, watchOnly: true });
  assert.equal(restored, false, 'mismatched watchOnly rejects saved scroll offset');
  assert.equal(popup.list.scrollTop, 0);
});

test('corrupted history items, non-string fields, and prototype category keys do not crash renderHistory', () => {
  const popup = createPopup();
  popup.data.history = [
    null,
    undefined,
    'corrupted-string',
    {
      id: 12345,
      url: 'https://example.com/safe',
      title: 98765,
      summary: { bad: true },
      source: ['array-source'],
      category: 'toString',
      time: new Date().toISOString()
    }
  ];
  assert.doesNotThrow(() => popup.sandbox.renderHistory(popup.data));
  assert.equal(popup.list.querySelectorAll('.item').length, 1);
  assert.equal(popup.list.querySelectorAll('.item')[0].dataset.key, '12345');

  popup.data.history = { notAnArray: true };
  assert.doesNotThrow(() => popup.sandbox.renderHistory(popup.data));
});

test('openHistoryItem rollback recovers when previous DOM nodes were detached by storage reload', async () => {
  const popup = createPopup();
  popup.sandbox.renderHistory(popup.data);
  const firstItem = popup.list.querySelectorAll('.item')[0];
  firstItem.isConnected = false;
  const replacementItem = {
    dataset: { key: 'item-0', url: 'https://example.com/0' },
    classList: createClassList(['item', 'read'])
  };
  let callCount = 0;
  popup.sandbox.document.querySelectorAll = selector => {
    if (selector === '.item.unread') return popup.list.querySelectorAll('.item.unread');
    callCount++;
    return callCount === 1 ? [firstItem] : [replacementItem];
  };
  popup.chrome.runtime.sendMessage = async () => ({ ok: false, reason: 'tab-create-failed' });
  await popup.sandbox.openHistoryItem(firstItem);
  assert.equal(replacementItem.classList.contains('unread'), true, 'rollback re-queries live DOM node when original element was detached');
  assert.equal(popup.position(), null, 'failed openHistoryItem does not overwrite scroll position');
});
