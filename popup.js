const enabledEl = document.getElementById('enabled');
const perfLog = window.__popupPerfLog || function () {};
perfLog('js-start');

new ResizeObserver(entries => {
  const r = entries[0].contentRect;
  perfLog('resize', { width: Math.round(r.width), height: Math.round(r.height) });
}).observe(document.documentElement);

new PerformanceObserver(list => {
  list.getEntries().forEach(e => perfLog('paint', {
    name: e.name,
    startTime: Number(e.startTime.toFixed(2))
  }));
}).observe({ type: 'paint', buffered: true });
const intervalEl = document.getElementById('interval');
const feedModeEl = document.getElementById('feedMode');
const themeEl = document.getElementById('theme');
const fontFamilyEl = document.getElementById('fontFamily');
const fontSizeEl = document.getElementById('fontSize');
const openPositionModeEl = document.getElementById('openPositionMode');
const historyDaysEl = document.getElementById('historyDays');
const watchOnlyEl = document.getElementById('watchOnly');
const jumpToUnreadBtn = document.getElementById('jumpToUnread');
const brandLink = document.getElementById('brandLink');
const markAllReadBtn = document.getElementById('markAllRead');
const scrollToTopBtn = document.getElementById('scrollToTop');
const scrollToBottomBtn = document.getElementById('scrollToBottom');
const pollBtn = document.getElementById('pollNow');
const settingsBtn = document.getElementById('settingsBtn');
const settingsPanel = document.getElementById('settingsPanel');
const settingsInnerEl = settingsPanel.querySelector('.settings-inner');
const historyList = document.getElementById('historyList');
const watchRulesList = document.getElementById('watchRulesList');
const browserSyncEnabledEl = document.getElementById('browserSyncEnabled');
const syncStatusTextEl = document.getElementById('syncStatusText');
const exportConfigBtn = document.getElementById('exportConfig');
const importConfigBtn = document.getElementById('importConfig');
const importConfigFileEl = document.getElementById('importConfigFile');
const syncConfigApi = globalThis.SyncConfig || {};
const watchSourceEl = document.getElementById('watchSource');
const watchAuthorEl = document.getElementById('watchAuthor');
const watchKeywordsEl = document.getElementById('watchKeywords');
const addWatchRuleBtn = document.getElementById('addWatchRule');
const popupStatusEl = document.getElementById('popupStatus');
const popupReliability = window.PopupReliability;
const { normalizeFeedMode, normalizeHistoryDays, projectHistory } = window.FeedState;
const { splitWatchKeywords, normalizeWatchRuleList, mergeWatchRuleInput, removeWatchRuleKeyword, getActiveWatchRuleIdSet } = window.WatchRules;
const { getSafeHttpsUrl, openHttpsUrl, runOpenItemMutation, removeOptimisticReadAliases, createConfigMutationController, createFeedModeSwitchController, createLatestWinsLoadController, createPopupInitializationController, createPopupStorageChangeHandler, createAllFeedContinuationStatusController, createSessionWatchPinTracker, formatRefreshErrorMessage, formatFeedModeErrorMessage, hasActiveWatchRuleMatch, moveWatchRule, captureWatchRuleActionFocus, restoreWatchRuleActionFocus, sortWatchItemsByRulePriority, buildHistoryRenderSignature, captureScrollAnchor, buildScrollPosition, restoreScrollAnchor, applyOptimisticReadState, runMarkAllReadMutation } = popupReliability;
const sessionWatchPinTracker = createSessionWatchPinTracker();
// 最近一次渲染是否处于「只看特关」，决定「全部已读」的标记范围与用户所见一致。
let renderedWatchOnly = false;

const CATEGORY_MAP = {
  'ai-models': { cls: 'cat-model', label: '模型' },
  'model': { cls: 'cat-model', label: '模型' },
  'ai-products': { cls: 'cat-products', label: '产品' },
  'industry': { cls: 'cat-industry', label: '行业' },
  'paper': { cls: 'cat-paper', label: '论文' },
  'tip': { cls: 'cat-tips', label: '技巧' },
  'tips': { cls: 'cat-tips', label: '技巧' },
  'opinion': { cls: 'cat-tips', label: '观点' }
};

const VALID_THEMES = new Set(['dark', 'green-dark', 'chrome-dark', 'slate-night']);
const VALID_FONT_SIZES = new Set(['small', 'medium', 'large', 'xlarge', 'xxlarge']);
const DEFAULT_INTERVAL = 5;
const MIN_INTERVAL = 5;
const DEFAULT_HISTORY_DAYS = 1;
const POPUP_META_CACHE_KEY = 'popupMetaCache';
const POPUP_PREVIEW_CACHE_KEY = 'popupPreviewCache';
const POPUP_CACHE_KEY = 'popupDataSnapshot';
const POPUP_SESSION_KEY = 'popupWarmSession';
const POPUP_SCROLL_KEY = 'popupScrollPosition';
const POPUP_CACHE_VERSION = 5;
const POPUP_PREVIEW_LIMIT = 40;
const POPUP_CACHE_TTL_MS = 30 * 60 * 1000;
const POPUP_SCROLL_TTL_MS = 30 * 60 * 1000;
const POPUP_SCROLL_SAVE_DELAY_MS = 200;
const RUNTIME_MESSAGE_TIMEOUT_MS = 10000;
const RUNTIME_NETWORK_MESSAGE_TIMEOUT_MS = 35000;
const RUNTIME_RETRY_DELAY_MS = 150;
const VIRTUAL_LIST_THRESHOLD = 40;
const VIRTUAL_OVERSCAN_ITEMS = 6;
const BUTTON_RESULT_CLASSES = ['is-result-accent', 'is-result-danger', 'is-result-ok'];
const buttonResultCleanups = new WeakMap();
// Refresh and feed-mode switching share one spinner; it stops only after every owner ends.
const buttonLoadingStates = new WeakMap();
const BUTTON_RESULT_MIN_MS = 600;
// The refresh result color covers the longest landing, so it never clears while the glyph still turns.
const REFRESH_RESULT_MIN_MS = 900;
const BUTTON_RESULT_MAX_MS = 1400;
const BUTTON_RESULT_TARGET_TOTAL_MS = 1800;
// Quadratic ease-out: starts at twice the average speed and decelerates at a constant rate.
const REFRESH_BRAKE_EASING = 'cubic-bezier(0.333, 0.667, 0.667, 1)';
// The two-arrow glyph looks the same every half-turn, so any multiple of 180deg is the rest pose.
const REFRESH_SYMMETRY_DEG = 180;
// Landings shorter than this would stop abruptly; the longest landing is (180 + 40)deg.
const REFRESH_MIN_BRAKE_DEG = 40;
const REFRESH_TURN_FALLBACK_MS = 720;
const refreshSpinners = new WeakMap();
const VALID_FONTS = new Set(['system', 'noto-serif', 'lxgw']);
const VALID_OPEN_POSITION_MODES = new Set(['free', 'unread']);

let cachedReadIds = new Set();
let unreadJumpTimer = 0;
let historyScrollFrameScheduled = false;
let pendingHistoryScrollTrusted = false;
let lastRenderSignature = '';
let scrollSaveTimer = 0;
let scrollPersistenceSuppressed = false;
let cachedHistoryScrollHeight = 0;
let deferredInitialScrollRestore = false;
let feedModeSwitchController = null;
let lastCommittedConfig = null;
const enqueuePopupMutation = popupReliability.createMutationQueue();

function safeStorageGet(key) {
  try {
    return localStorage.getItem(key);
  } catch (_e) {
    return null;
  }
}

function safeStorageSet(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (_e) {
    return false;
  }
}

function safeStorageRemove(key) {
  try {
    localStorage.removeItem(key);
    return true;
  } catch (_e) {
    return false;
  }
}

function isTransientSwWakeError(error) {
  const message = String(error?.message || error || '');
  return /Receiving end does not exist|Could not establish connection/i.test(message);
}

async function sendRuntimeMessageWithTimeout(message, timeoutMs = RUNTIME_MESSAGE_TIMEOUT_MS, options = {}) {
  const retry = options?.retry === true;
  const sendOnce = () => new Promise((resolve, reject) => {
    let settled = false;
    const timerId = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`Message timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    const finishResolve = response => {
      if (settled) return;
      settled = true;
      clearTimeout(timerId);
      resolve(response);
    };
    const finishReject = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timerId);
      reject(error);
    };
    try {
      Promise.resolve(chrome.runtime.sendMessage(message)).then(finishResolve, finishReject);
    } catch (error) {
      finishReject(error);
    }
  });

  try {
    return await sendOnce();
  } catch (error) {
    if (!retry || !isTransientSwWakeError(error)) throw error;
    await new Promise(resolve => setTimeout(resolve, RUNTIME_RETRY_DELAY_MS));
    return sendOnce();
  }
}

const popupStatusController = popupReliability.createPopupStatusController((message, kind) => {
  if (!popupStatusEl) return;
  popupStatusEl.textContent = message;
  popupStatusEl.classList.toggle('is-error', kind === 'error');
  popupStatusEl.classList.toggle('is-continuation', kind === 'continuation');
  if (kind !== 'error' || !message) {
    buttonResultCleanups.get(popupStatusEl)?.();
    popupStatusEl.classList.remove('is-error-flash');
  }
});

function flashPopupStatusError() {
  if (!popupStatusEl) return;
  buttonResultCleanups.get(popupStatusEl)?.();
  popupStatusEl.classList.remove('is-error-flash');
  void popupStatusEl.offsetWidth;
  popupStatusEl.classList.add('is-error-flash');
  removeClassAfterAnimation(popupStatusEl, 'is-error-flash');
}

function showPopupStatus(message, options = {}) {
  popupStatusController.show(message, options);
  if (options.source !== 'continuation' && message) {
    flashPopupStatusError();
  }
}

const allFeedContinuationStatusController = createAllFeedContinuationStatusController({
  // Background continuation is intentionally silent; only actionable errors use the status bar.
  showStatus: () => {}
});

function clearButtonResultFeedback(button) {
  buttonResultCleanups.get(button)?.();
  button.classList.remove(...BUTTON_RESULT_CLASSES, 'is-confirmed');
  button.style.removeProperty('--control-result-duration');
}

function prefersReducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function readMotionMs(element, name, fallbackMs) {
  const value = getComputedStyle(element).getPropertyValue(name).trim();
  const amount = parseFloat(value);
  if (!Number.isFinite(amount) || amount <= 0) return fallbackMs;
  return value.endsWith('ms') ? amount : amount * 1000;
}

// The refresh glyph is two 120deg arcs, each ending in a clockwise arrowhead, so it looks the same
// every half-turn. While loading it spins at a constant speed. To stop, it brakes at a constant rate
// from that speed onto the next half-turn, which renders the same as the rest pose; the shape never
// changes. Every hand-off starts the next rotation at the timeline time the outgoing angle was read at.
function createRefreshSpinner({ icon }, turnMs) {
  let rotation = null;
  let braking = false;
  let fromDeg = 0;
  let spanDeg = 0;

  const now = () => document.timeline?.currentTime ?? null;
  const currentDeg = () => {
    const progress = rotation?.effect?.getComputedTiming().progress;
    return Number.isFinite(progress) ? (fromDeg + progress * spanDeg) % 360 : 0;
  };
  const rotate = (startDeg, span, timing) => {
    const time = now();
    const next = icon.animate([
      { transform: `rotate(${startDeg}deg)` },
      { transform: `rotate(${startDeg + span}deg)` }
    ], timing);
    if (time !== null) next.startTime = time;
    // Start the next rotation before cancelling the old one so no frame shows the base style.
    rotation?.cancel();
    rotation = next;
    fromDeg = startDeg;
    spanDeg = span;
    return next;
  };

  return {
    spin() {
      if (rotation && !braking) return;
      braking = false;
      // A request during the landing resumes from the current angle instead of jumping back to 0deg.
      rotate(currentDeg() % REFRESH_SYMMETRY_DEG, 360, { duration: turnMs, iterations: Infinity, easing: 'linear' });
    },
    settle() {
      if (!rotation || braking) return;
      const startDeg = currentDeg();
      let targetDeg = Math.ceil(startDeg / REFRESH_SYMMETRY_DEG) * REFRESH_SYMMETRY_DEG;
      if (targetDeg - startDeg < REFRESH_MIN_BRAKE_DEG) targetDeg += REFRESH_SYMMETRY_DEG;
      const span = targetDeg - startDeg;
      braking = true;
      // Quadratic ease-out starts at twice its average speed, so this duration keeps the spin speed.
      const brake = rotate(startDeg, span, {
        duration: 2 * span * turnMs / 360,
        easing: REFRESH_BRAKE_EASING,
        fill: 'forwards'
      });
      brake.finished.then(() => {
        if (rotation !== brake) return;
        // The glyph rests on a half-turn, so dropping the transform back to 0deg is invisible.
        brake.cancel();
        rotation = null;
        braking = false;
      }, () => {});
    },
    stop() {
      rotation?.cancel();
      rotation = null;
      braking = false;
    },
    isTurning() {
      return Boolean(rotation);
    }
  };
}

function getRefreshSpinner(button) {
  if (refreshSpinners.has(button)) return refreshSpinners.get(button);
  const icon = button.querySelector('.refresh-icon');
  const spinner = icon && typeof icon.animate === 'function'
    ? createRefreshSpinner({ icon }, readMotionMs(button, '--motion-loading', REFRESH_TURN_FALLBACK_MS))
    : null;
  refreshSpinners.set(button, spinner);
  return spinner;
}

function startButtonSpin(button) {
  clearButtonResultFeedback(button);
  button.classList.add('is-loading');
  button.setAttribute('aria-busy', 'true');
  const spinner = getRefreshSpinner(button);
  if (!spinner) return Promise.resolve();
  if (prefersReducedMotion()) {
    spinner.stop();
    return Promise.resolve();
  }
  if (spinner.isTurning()) {
    // Resuming during a landing keeps turning without a pause; the glyph color is unchanged.
    spinner.spin();
    return Promise.resolve();
  }
  // The glyph sits on its own layer (will-change: transform). Chrome keeps whatever raster it
  // last made and only rotates it, so a repaint made while the glyph is turned (for example the
  // loading color) is reused after it lands and shows up to 1px off until the next repaint.
  // Paint the loading color at rest first, then start turning.
  return waitForNextPaint().then(() => {
    if (button.classList.contains('is-loading')) spinner.spin();
  });
}

function beginButtonLoading(button, owner) {
  let state = buttonLoadingStates.get(button);
  if (!state) {
    state = { owners: new Set(), startedAt: Date.now(), failed: false, spinReady: null };
    buttonLoadingStates.set(button, state);
    state.spinReady = startButtonSpin(button);
  }
  state.owners.add(owner);
  return state.spinReady || Promise.resolve();
}

function endButtonLoading(button, owner, ok) {
  const state = buttonLoadingStates.get(button);
  if (!state || !state.owners.delete(owner)) return;
  if (!ok) state.failed = true;
  if (state.owners.size > 0) return;
  buttonLoadingStates.delete(button);
  button.setAttribute('aria-busy', 'false');
  showButtonResult(button, state.failed ? 'is-result-danger' : 'is-result-accent', Date.now() - state.startedAt);
}

function finishButtonLoading(button) {
  if (!button.classList.contains('is-loading')) return;
  button.classList.remove('is-loading');
  const spinner = getRefreshSpinner(button);
  if (!spinner) return;
  if (prefersReducedMotion()) spinner.stop();
  else spinner.settle();
}

function waitForNextPaint() {
  return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

function logPerf(phase, fields = {}) {
  perfLog(phase, fields);
}

let settingsTraceSequence = 0;
let activeSettingsTrace = null;

function beginSettingsTrace(nextOpen) {
  const trace = {
    id: ++settingsTraceSequence,
    nextOpen: Boolean(nextOpen),
    startedAt: performance.now()
  };
  activeSettingsTrace = trace;
  logPerf('settings-click', {
    id: trace.id,
    nextOpen: trace.nextOpen,
    historyChildren: historyList?.children.length || 0
  });

  function logFrame(frame) {
    requestAnimationFrame(() => {
      if (activeSettingsTrace !== trace) return;
      logPerf('settings-frame', {
        id: trace.id,
        frame,
        sinceClickMs: Number((performance.now() - trace.startedAt).toFixed(2))
      });
      if (frame < 2) logFrame(frame + 1);
    });
  }
  logFrame(1);
}

function measureSettingsLayoutRead(target, read) {
  const startedAt = performance.now();
  const result = read();
  if (activeSettingsTrace) {
    logPerf('settings-layout-read', {
      id: activeSettingsTrace.id,
      target,
      durationMs: Number((performance.now() - startedAt).toFixed(2)),
      ...result
    });
  }
  return result;
}

function getButtonResultDuration(elapsedMs, minMs = BUTTON_RESULT_MIN_MS) {
  if (!Number.isFinite(elapsedMs)) return BUTTON_RESULT_MAX_MS;
  return Math.round(Math.max(
    minMs,
    Math.min(BUTTON_RESULT_MAX_MS, BUTTON_RESULT_TARGET_TOTAL_MS - elapsedMs)
  ));
}

function removeClassAfterAnimation(button, className, onCleanup) {
  buttonResultCleanups.get(button)?.();
  let cleaned = false;
  let cancel = null;
  const detach = () => {
    button.removeEventListener('animationend', cleanup);
    if (buttonResultCleanups.get(button) === cancel) buttonResultCleanups.delete(button);
  };
  const cleanup = event => {
    if (event?.target && event.target !== button) return;
    if (cleaned) return;
    cleaned = true;
    detach();
    button.classList.remove(className);
    if (onCleanup) onCleanup();
  };

  cancel = () => {
    cleaned = true;
    detach();
  };
  buttonResultCleanups.set(button, cancel);
  button.addEventListener('animationend', cleanup);
  requestAnimationFrame(() => {
    if (!cleaned && getComputedStyle(button).animationName === 'none') cleanup();
  });
}

function showButtonResult(button, className, elapsedMs) {
  finishButtonLoading(button);
  button.classList.remove(...BUTTON_RESULT_CLASSES);
  // Restart the result animation cleanly even when the same result class is reapplied in one frame.
  void button.offsetWidth;
  const minMs = refreshSpinners.get(button) ? REFRESH_RESULT_MIN_MS : BUTTON_RESULT_MIN_MS;
  button.style.setProperty('--control-result-duration', `${getButtonResultDuration(elapsedMs, minMs)}ms`);
  button.classList.add(className);
  const isMarkAllRead = button.id === 'markAllRead';
  // Keeps renderHistory from hiding the button (display:none) mid-animation, which would cancel
  // the animation without an animationend and leave the result class behind.
  if (isMarkAllRead) button.classList.add('is-confirmed');
  removeClassAfterAnimation(button, className, () => {
    button.style.removeProperty('--control-result-duration');
    if (!isMarkAllRead) return;
    button.classList.remove('is-confirmed');
    // Only hide mark-all-read button after animation if there are no unread items
    if (!hasAnyUnreadItem()) {
      button.classList.remove('visible');
    }
  });
}


function readPopupMetaCache(expectedMode) {
  try {
    const raw = safeStorageGet(POPUP_META_CACHE_KEY);
    if (!raw) return null;

    const cached = JSON.parse(raw);
    if (!cached || cached.version !== POPUP_CACHE_VERSION || !cached.data || typeof cached.data !== 'object') return null;
    if (cached.extensionVersion !== chrome.runtime.getManifest().version) return null;
    if (!cached.cachedAt || Date.now() - cached.cachedAt > POPUP_CACHE_TTL_MS) return null;
    const feedMode = normalizeFeedMode(cached.data.feedMode);
    if (expectedMode !== undefined && feedMode !== normalizeFeedMode(expectedMode)) return null;
    return {
      ...cached.data,
      feedMode
    };
  } catch (_e) {
    safeStorageRemove(POPUP_META_CACHE_KEY);
    return null;
  }
}

function readPopupPreviewCache(expectedMode, expectedWatchOnly) {
  try {
    const raw = safeStorageGet(POPUP_PREVIEW_CACHE_KEY);
    if (!raw) return null;

    const cached = JSON.parse(raw);
    if (!cached || cached.version !== POPUP_CACHE_VERSION || !Array.isArray(cached.items)) return null;
    if (cached.extensionVersion !== chrome.runtime.getManifest().version) return null;
    if (!cached.cachedAt || Date.now() - cached.cachedAt > POPUP_CACHE_TTL_MS) return null;
    const feedMode = normalizeFeedMode(cached.feedMode);
    if (expectedMode !== undefined && feedMode !== normalizeFeedMode(expectedMode)) return null;
    if (expectedWatchOnly !== undefined && Boolean(cached.watchOnly) !== Boolean(expectedWatchOnly)) return null;
    return cached.items;
  } catch (_e) {
    safeStorageRemove(POPUP_PREVIEW_CACHE_KEY);
    return null;
  }
}

function readPopupCache(expectedMode) {
  const meta = readPopupMetaCache(expectedMode);
  if (!meta) return null;
  const previewItems = readPopupPreviewCache(meta.feedMode, meta.watchOnly === true);
  if (previewItems === null) return null;
  return {
    ...meta,
    history: projectHistory(previewItems, meta.feedMode)
  };
}

async function readWarmPopupCache(expectedMode) {
  if (!chrome.storage.session) return null;

  try {
    const data = await chrome.storage.session.get(POPUP_SESSION_KEY);
    const session = data[POPUP_SESSION_KEY];
    if (!session || session.extensionVersion !== chrome.runtime.getManifest().version) return null;
    return readPopupCache(expectedMode);
  } catch (_e) {
    return null;
  }
}

async function markPopupSessionWarm() {
  if (!chrome.storage.session) return;

  try {
    await chrome.storage.session.set({
      [POPUP_SESSION_KEY]: {
        extensionVersion: chrome.runtime.getManifest().version,
        warmedAt: Date.now()
      }
    });
  } catch (_e) {
    // Session cache is an optimization only.
  }
}

function writePopupCache(partialData) {
  if (!partialData || typeof partialData !== 'object') return;
  try {
    const hasHistory = Object.prototype.hasOwnProperty.call(partialData, 'history');
    const { history: incomingHistory, ...metaPatch } = partialData;
    const previousMeta = readPopupMetaCache() || {};
    const nextMode = normalizeFeedMode(metaPatch.feedMode === undefined ? previousMeta.feedMode : metaPatch.feedMode);
    const nextWatchOnly = metaPatch.watchOnly === undefined
      ? previousMeta.watchOnly === true
      : metaPatch.watchOnly === true;
    const nextMeta = {
      ...previousMeta,
      ...metaPatch,
      feedMode: nextMode,
      watchOnly: nextWatchOnly
    };
    const now = Date.now();
    const extensionVersion = chrome.runtime.getManifest().version;
    safeStorageSet(POPUP_META_CACHE_KEY, JSON.stringify({
      version: POPUP_CACHE_VERSION,
      extensionVersion,
      cachedAt: now,
      data: nextMeta
    }));
    if (hasHistory) {
      const projected = Array.isArray(incomingHistory) ? projectHistory(incomingHistory, nextMode) : [];
      let previewSource = projected;
      if (nextWatchOnly) {
        const activeWatchRuleIds = getActiveWatchRuleIdSet(normalizeWatchRules(nextMeta.watchRules || []));
        previewSource = projected.filter(item => hasActiveWatchRuleMatch(item, activeWatchRuleIds));
      }
      const previewItems = previewSource.slice(0, POPUP_PREVIEW_LIMIT);
      safeStorageSet(POPUP_PREVIEW_CACHE_KEY, JSON.stringify({
        version: POPUP_CACHE_VERSION,
        extensionVersion,
        cachedAt: now,
        feedMode: nextMode,
        watchOnly: nextWatchOnly,
        items: previewItems
      }));
    } else if ((previousMeta.feedMode && previousMeta.feedMode !== nextMode) ||
               (previousMeta.watchOnly !== undefined && Boolean(previousMeta.watchOnly) !== nextWatchOnly)) {
      safeStorageRemove(POPUP_PREVIEW_CACHE_KEY);
    }
    if (safeStorageGet(POPUP_CACHE_KEY) !== null) {
      safeStorageRemove(POPUP_CACHE_KEY);
    }
  } catch (_e) {
    // Keep popup rendering fast even if localStorage is full or unavailable.
  }
}

function formatDateTime(isoStr) {
  const preParsedMs = arguments.length > 1 ? arguments[1] : NaN;
  const parsedMs = isoStr
    ? (Number.isFinite(preParsedMs) && preParsedMs > 0 ? preParsedMs : Date.parse(isoStr))
    : Date.now();
  if (!Number.isFinite(parsedMs)) return '';
  const d = formatDateTime._d || (formatDateTime._d = new Date(0));
  d.setTime(parsedMs);
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return `${month}/${day} ${hours}:${minutes}`;
}


const normalizeWatchRules = normalizeWatchRuleList;

function getWatchRuleLabel(rule) {
  const sourceText = rule.source ? `来源：${rule.source}` : '来源不限';
  const authorText = rule.author ? `作者：${rule.author}` : '作者不限';
  const keywordText = rule.keywords.length > 0 ? `关键词：${rule.keywords.join('、')}` : '关键词不限';
  return [sourceText, authorText, keywordText].join('；');
}

function updateWatchRulesScrollHint() {
  if (!watchRulesList) return;
  const hasScrollTail = watchRulesList.scrollHeight - watchRulesList.scrollTop - watchRulesList.clientHeight > 1;
  watchRulesList.classList.toggle('has-scroll-tail', hasScrollTail);
  watchRulesList.classList.toggle('has-scroll-head', watchRulesList.scrollTop > 1);
}

function updateSettingsScrollHint() {
  if (!settingsInnerEl) return;
  const metrics = measureSettingsLayoutRead('settings-inner', () => ({
    scrollHeight: settingsInnerEl.scrollHeight,
    scrollTop: settingsInnerEl.scrollTop,
    clientHeight: settingsInnerEl.clientHeight
  }));
  const hasScrollTail = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight > 1;
  settingsInnerEl.classList.toggle('has-scroll-tail', hasScrollTail);
}

function updateHistoryScrollControls(options = {}) {
  if (!historyList || !scrollToTopBtn || !scrollToBottomBtn) return;
  const metrics = measureSettingsLayoutRead('history-list', () => ({
    scrollHeight: options.readScrollHeight !== false || cachedHistoryScrollHeight <= 0
      ? historyList.scrollHeight
      : cachedHistoryScrollHeight,
    clientHeight: historyList.clientHeight,
    scrollTop: historyList.scrollTop
  }));
  if (options.readScrollHeight !== false || cachedHistoryScrollHeight <= 0) {
    cachedHistoryScrollHeight = metrics.scrollHeight;
  }
  const maxScrollTop = Math.max(metrics.scrollHeight - metrics.clientHeight, 0);
  const canScroll = maxScrollTop > 1;
  const scrollTop = Math.max(metrics.scrollTop, 0);
  scrollToTopBtn.classList.toggle('visible', canScroll && scrollTop > 1);
  scrollToBottomBtn.classList.toggle('visible', canScroll && maxScrollTop - scrollTop > 1);
}

function scrollHistoryTo(top, options = {}) {
  // Large grouped histories can expose compositor repaint gaps during smooth
  // scrolling; navigation buttons should jump directly to the requested edge.
  if (virtualListState.active && options.toBottom === true) {
    const MAX_BOTTOM_PASSES = 3;
    const count = virtualListState.entries.length;
    for (let pass = 0; pass < MAX_BOTTOM_PASSES; pass++) {
      const total = virtualListState.offsets[count];
      const maxTop = Math.max(Math.max(historyList.scrollHeight, total) - getVirtualViewportHeight(), 0);
      historyList.scrollTo({ top: maxTop, behavior: 'auto' });
      renderVirtualSlice(pass === 0);
      const measuredTotal = virtualListState.offsets[count];
      const nextMaxTop = Math.max(Math.max(historyList.scrollHeight, measuredTotal) - getVirtualViewportHeight(), 0);
      if (Math.abs(historyList.scrollTop - nextMaxTop) <= 1 && virtualListState.endIndex === count) break;
    }
    const finalTotal = virtualListState.offsets[count];
    const finalMaxTop = Math.max(Math.max(historyList.scrollHeight, finalTotal) - getVirtualViewportHeight(), 0);
    if (Math.abs(historyList.scrollTop - finalMaxTop) > 1) {
      historyList.scrollTo({ top: finalMaxTop, behavior: 'auto' });
    }
    renderVirtualSlice(false);
    refreshUnreadNavigatorFromDom();
    updateHistoryScrollControls();
    return;
  }

  historyList.scrollTo({ top, behavior: 'auto' });
  if (virtualListState.active) {
    renderVirtualSlice(true);
    if (top <= 0 && historyList.scrollTop !== 0) {
      historyList.scrollTo({ top: 0, behavior: 'auto' });
      renderVirtualSlice(false);
    }
    refreshUnreadNavigatorFromDom();
    updateHistoryScrollControls();
  }
}

function scrollHistoryToBottom() {
  scrollHistoryTo(historyList.scrollHeight, { toBottom: true });
}

let lastRenderedWatchRulesKey = '';

function renderWatchRules(rules, options = {}) {
  if (!watchRulesList) return;
  const capturedFocus = captureWatchRuleActionFocus(watchRulesList, document.activeElement);
  const normalized = normalizeWatchRules(rules);
  lastRenderedWatchRulesKey = JSON.stringify(normalized);
  if (normalized.length === 0) {
    watchRulesList.innerHTML = '';
    updateWatchRulesScrollHint();
    return;
  }
  watchRulesList.innerHTML = normalized.map((rule, ruleIndex) => {
    const ruleLabel = escapeHtml(getWatchRuleLabel(rule));
    const toggleAction = rule.enabled ? '停用' : '启用';
    return `
    <div class="watch-rule-card ${rule.enabled ? '' : 'disabled'} ${rule.id === options.movedRuleId ? 'is-moved' : ''}" data-rule-id="${escapeHtml(rule.id)}">
      <div class="watch-rule-content" title="${escapeHtml(getWatchRuleLabel(rule))}">
        <div class="watch-rule-head">
          <span class="watch-rule-source">${escapeHtml(rule.source || '任意来源')}</span>
          <span class="watch-rule-author">${escapeHtml(rule.author || '任意作者')}</span>
          <div class="watch-rule-actions">
            <button class="btn-mini watch-rule-btn" data-action="toggle" title="${toggleAction}" aria-label="${toggleAction} ${ruleLabel}">${rule.enabled ? '停' : '启'}</button>
            <button class="btn-mini watch-rule-btn" data-action="delete" title="删除" aria-label="删除 ${ruleLabel}">×</button>
            <span class="watch-rule-move-group">
              <button class="btn-mini watch-rule-btn watch-rule-move" data-action="move-up" title="上移" aria-label="上移 ${ruleLabel}" ${ruleIndex === 0 ? 'disabled' : ''}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 14 6-6 6 6"/></svg>
              </button>
              <button class="btn-mini watch-rule-btn watch-rule-move" data-action="move-down" title="下移" aria-label="下移 ${ruleLabel}" ${ruleIndex === normalized.length - 1 ? 'disabled' : ''}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 10 6 6 6-6"/></svg>
              </button>
            </span>
          </div>
        </div>
        ${rule.keywords.length > 0 ? `<div class="watch-keyword-tags">${rule.keywords.map((keyword, index) => `<span class="watch-keyword-tag"><span class="watch-keyword-text">${escapeHtml(keyword)}</span><button class="watch-keyword-remove" data-keyword-index="${index}" title="删除关键词" aria-label="删除关键词 ${escapeHtml(keyword)}">×</button></span>`).join('')}</div>` : ''}
      </div>
    </div>
  `;
  }).join('');
  const focusRuleId = options.focusRuleId || capturedFocus?.ruleId;
  const focusAction = options.focusAction || capturedFocus?.action;
  if (focusRuleId && focusAction) {
    restoreWatchRuleActionFocus(watchRulesList, focusRuleId, focusAction);
  }
  updateWatchRulesScrollHint();
  requestAnimationFrame(updateSettingsScrollHint);
}

async function saveWatchRules(rules, options = {}) {
  const normalized = normalizeWatchRules(rules);
  const response = await sendRuntimeMessageWithTimeout({ type: 'saveWatchRules', watchRules: normalized });
  if (!response?.ok) throw new Error(response?.error || 'Failed to save watch rules');
  renderWatchRules(normalized, options);
  if (options.scrollToEnd && watchRulesList) {
    watchRulesList.scrollTop = watchRulesList.scrollHeight;
  }
  updateWatchRulesScrollHint();
  requestAnimationFrame(updateSettingsScrollHint);
}

const DEFAULT_CATEGORY = Object.freeze({ cls: 'cat-default', label: '' });
const HTML_ESCAPE_RE = /[&<>"']/g;
const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

function renderItemHtml(item, isUnread, options = {}) {
  const cat = getCategory(item.category);
  const title = escapeHtml(item.title);
  const source = escapeHtml(item.source || '');
  const tagHtml = cat.label ? `<span class="cat-tag ${cat.cls}">${cat.label}</span>` : '';
  // Tag only items still matched by an enabled rule, consistent with pinning.
  const isWatch = options.isWatch === undefined ? item.watchMatched === true : options.isWatch === true;
  // 只看特关时每条都是特关，标签不再区分任何东西，故隐藏；watch-item 状态样式保留。
  const watchTagHtml = isWatch && options.showWatchTag !== false ? '<span class="watch-badge">特关</span>' : '';
  const summary = escapeHtml(item.summary || '');
  const summaryHtml = summary ? `<div class="item-summary">${summary}</div>` : '';
  const stateKey = options.stateKey !== undefined ? options.stateKey : getItemStateKey(item);
  const openUrl = options.openUrl !== undefined ? options.openUrl : getItemOpenUrl(item);
  const indexAttr = Number.isInteger(options.virtualIndex) ? ` data-vindex="${options.virtualIndex}"` : '';
  const lastCls = options.isLastItem ? ' is-last-item' : '';
  return `<div class="item ${isUnread ? 'unread' : 'read'} ${isWatch ? 'watch-item' : ''}${lastCls}" data-key="${escapeHtml(stateKey)}" data-url="${escapeHtml(openUrl)}"${options.watchPinned ? ' data-watch-pinned="true"' : ''}${indexAttr} role="link" tabindex="0">
    <div class="item-body">
      <div class="item-title">${title}</div>
      ${summaryHtml}
      <div class="item-meta">
        ${watchTagHtml}
        ${tagHtml}
        <span class="item-source">${source}</span>
        <span class="sep"></span>
        <span class="item-datetime">${formatDateTime(item.time, options.timeMs)}</span>
      </div>
    </div>
  </div>`;
}

function getCategory(category) {
  if (typeof category !== 'string' || !category) return DEFAULT_CATEGORY;
  if (Object.prototype.hasOwnProperty.call(CATEGORY_MAP, category)) return CATEGORY_MAP[category];
  return DEFAULT_CATEGORY;
}

function escapeHtml(str) {
  if (str === null || str === undefined || str === '') return '';
  return String(str).replace(HTML_ESCAPE_RE, ch => HTML_ESCAPE_MAP[ch]);
}

const SAFE_URL_CACHE_LIMIT = 4096;
const safeUrlCache = new Map();
const CANONICAL_FAST_HTTPS_RE = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\/[A-Za-z0-9\-._~!$&()*+,;=:@/?#%]*$/;

function getFastHttpsUrl(value) {
  if (typeof value !== 'string' || value.length <= 12) return '';
  if (!CANONICAL_FAST_HTTPS_RE.test(value)) return '';
  if (value.includes('/.')) return '';
  return value;
}

function getCachedSafeHttpsUrl(value) {
  if (typeof value !== 'string' || !value) return '';
  const fast = getFastHttpsUrl(value);
  if (fast) return fast;
  if (safeUrlCache.has(value)) return safeUrlCache.get(value);
  const normalized = getSafeHttpsUrl(value);
  if (safeUrlCache.size >= SAFE_URL_CACHE_LIMIT) safeUrlCache.clear();
  safeUrlCache.set(value, normalized);
  return normalized;
}

function getItemOpenUrl(item) {
  if (!item || typeof item !== 'object') return '';
  const raw = item.url || item.permalink || '';
  return getCachedSafeHttpsUrl(raw);
}

function getItemStateKey(item) {
  if (!item || typeof item !== 'object') return '';
  return String(item.id || item.permalink || item.url || '');
}

function normalizeTheme(theme) {
  return VALID_THEMES.has(theme) ? theme : 'dark';
}

function normalizeFontFamily(font) {
  if (font === 'noto-sans') return 'system';
  return VALID_FONTS.has(font) ? font : 'system';
}

function normalizeFontSize(size) {
  return VALID_FONT_SIZES.has(size) ? size : 'medium';
}

function normalizeOpenPositionMode(mode) {
  return VALID_OPEN_POSITION_MODES.has(mode) ? mode : 'free';
}

function getScrollContext(data = {}) {
  return {
    feedMode: normalizeFeedMode(data.feedMode),
    historyDays: normalizeHistoryDays(data.historyDays),
    watchOnly: data.watchOnly === true
  };
}

function getScrollDiagnostics(position = {}) {
  return {
    scrollTop: Number.isFinite(position.scrollTop) ? Math.round(position.scrollTop * 10) / 10 : null,
    anchorKey: String(position.anchorKey || '').slice(0, 120),
    anchorUrl: String(position.anchorUrl || '').slice(0, 120),
    offsetTop: Number.isFinite(position.offsetTop) ? Math.round(position.offsetTop * 10) / 10 : null,
    feedMode: position.feedMode || '',
    historyDays: Number(position.historyDays || 0),
    watchOnly: position.watchOnly === true
  };
}

function readScrollPosition() {
  try {
    const raw = safeStorageGet(POPUP_SCROLL_KEY);
    if (!raw) return null;
    const position = JSON.parse(raw);
    if (!position || !position.savedAt || Date.now() - position.savedAt > POPUP_SCROLL_TTL_MS) {
      safeStorageRemove(POPUP_SCROLL_KEY);
      return null;
    }
    return position;
  } catch (_e) {
    safeStorageRemove(POPUP_SCROLL_KEY);
    return null;
  }
}

function writeScrollPosition(data = {}, anchor = null) {
  if (normalizeOpenPositionMode(openPositionModeEl.value) !== 'free') return;
  const context = getScrollContext(data);
  const position = anchor
    ? { ...anchor, ...context, savedAt: Date.now() }
    : buildScrollPosition(historyList, context);
  try {
    if (safeStorageSet(POPUP_SCROLL_KEY, JSON.stringify(position))) {
      logPerf('scroll-save', getScrollDiagnostics(position));
    }
  } catch (_e) {
    // Scroll position is a convenience only.
  }
}

function clearScrollPosition() {
  if (scrollSaveTimer) {
    clearTimeout(scrollSaveTimer);
    scrollSaveTimer = 0;
  }
  safeStorageRemove(POPUP_SCROLL_KEY);
}

function scheduleScrollPositionWrite(data = {}) {
  if (scrollPersistenceSuppressed || normalizeOpenPositionMode(openPositionModeEl.value) !== 'free') return;
  if (scrollSaveTimer) clearTimeout(scrollSaveTimer);
  scrollSaveTimer = setTimeout(() => {
    scrollSaveTimer = 0;
    if (scrollPersistenceSuppressed) return;
    writeScrollPosition(data);
  }, POPUP_SCROLL_SAVE_DELAY_MS);
}

function suppressScrollPersistenceForFrames(frameCount = 3) {
  if (scrollSaveTimer) {
    clearTimeout(scrollSaveTimer);
    scrollSaveTimer = 0;
  }
  scrollPersistenceSuppressed = true;
  let remaining = Math.max(1, frameCount);
  const release = () => {
    if (--remaining > 0) {
      requestAnimationFrame(release);
      return;
    }
    scrollPersistenceSuppressed = false;
  };
  requestAnimationFrame(release);
}

function findRestoredAnchorOffsetTop(anchorKey, anchorUrl) {
  const items = historyList.querySelectorAll('.item');
  let el = null;
  if (anchorKey) {
    for (let i = 0; i < items.length; i++) {
      if (items[i]?.dataset?.key === anchorKey) {
        el = items[i];
        break;
      }
    }
  } else if (anchorUrl) {
    for (let i = 0; i < items.length; i++) {
      if (items[i]?.dataset?.url === anchorUrl) {
        el = items[i];
        break;
      }
    }
  }
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  return el.getBoundingClientRect().top - historyList.getBoundingClientRect().top;
}

function restoreScrollPosition(data, options = {}) {
  const position = readScrollPosition();
  const beforeScrollTop = historyList.scrollTop;
  if (!position) {
    logPerf('scroll-restore', { result: 'missing', beforeScrollTop });
    return false;
  }

  const context = getScrollContext(data);
  const watchOnlyMismatch = position.watchOnly !== undefined && Boolean(position.watchOnly) !== context.watchOnly;
  if (position.feedMode !== context.feedMode || position.historyDays !== context.historyDays || watchOnlyMismatch) {
    logPerf('scroll-restore', {
      result: 'context-mismatch',
      beforeScrollTop,
      currentFeedMode: context.feedMode,
      currentHistoryDays: context.historyDays,
      currentWatchOnly: context.watchOnly,
      ...getScrollDiagnostics(position)
    });
    return false;
  }

  // Content above the saved item can change between popup sessions.
  if ((position.anchorKey || position.anchorUrl) && Number.isFinite(position.offsetTop)) {
    if (restoreScrollAnchor(historyList, {
      scrollTop: position.scrollTop,
      anchorKey: position.anchorKey || '',
      anchorUrl: position.anchorUrl,
      offsetTop: position.offsetTop,
      anchorWasUnreadWatch: position.anchorWasUnreadWatch,
      anchorWasPinnedWatch: position.anchorWasPinnedWatch
    })) {
      if (options.isPreviewCache === true) {
        const actualOffsetTop = findRestoredAnchorOffsetTop(position.anchorKey, position.anchorUrl);
        if (actualOffsetTop !== null && Math.abs(actualOffsetTop - position.offsetTop) > 2) {
          // Warm preview hit bottom clamp before reaching the saved offset; finish restore on full storage.
          deferredInitialScrollRestore = true;
          logPerf('scroll-restore', {
            result: 'deferred-preview-clamped',
            beforeScrollTop,
            afterScrollTop: historyList.scrollTop,
            actualOffsetTop: Math.round(actualOffsetTop * 10) / 10,
            ...getScrollDiagnostics(position)
          });
          return true;
        }
      }
      logPerf('scroll-restore', {
        result: 'anchor',
        beforeScrollTop,
        afterScrollTop: historyList.scrollTop,
        ...getScrollDiagnostics(position)
      });
      return true;
    }
    if (options.isPreviewCache === true) {
      // Saved anchor is deeper than the warm preview slice; defer until full storage renders.
      deferredInitialScrollRestore = true;
      historyList.scrollTop = 0;
      logPerf('scroll-restore', { result: 'deferred-preview', beforeScrollTop, ...getScrollDiagnostics(position) });
      return true;
    }
  }

  if (options.isPreviewCache === true && Number.isFinite(position.scrollTop) && position.scrollTop > 0) {
    const maxPreviewScroll = Math.max((historyList.scrollHeight || 0) - (historyList.clientHeight || 0), 0);
    if (position.scrollTop > maxPreviewScroll) {
      deferredInitialScrollRestore = true;
      historyList.scrollTop = 0;
      logPerf('scroll-restore', { result: 'deferred-preview', beforeScrollTop, ...getScrollDiagnostics(position) });
      return true;
    }
  }

  if (Number.isFinite(position.scrollTop)) {
    historyList.scrollTop = Math.max(position.scrollTop, 0);
    if (virtualListState.active) renderVirtualSlice(true);
    logPerf('scroll-restore', {
      result: 'scroll-top',
      beforeScrollTop,
      afterScrollTop: historyList.scrollTop,
      ...getScrollDiagnostics(position)
    });
    return true;
  }

  logPerf('scroll-restore', { result: 'invalid', beforeScrollTop, ...getScrollDiagnostics(position) });
  return false;
}

function applyInitialPosition(data, options = {}) {
  deferredInitialScrollRestore = false;
  const mode = normalizeOpenPositionMode(data.openPositionMode);
  if (mode === 'free' && restoreScrollPosition(data, options)) return;
  if (options.isPreviewCache === true && !hasAnyUnreadItem()) {
    deferredInitialScrollRestore = true;
    return;
  }
  scrollToFirstUnread();
}

function getReadAllBefore(data) {
  return [data.readAllBefore, ...Object.values(data.readAllBeforeByMode || {})]
    .filter(value => value && Number.isFinite(Date.parse(value)))
    .reduce((latest, value) => !latest || Date.parse(value) > Date.parse(latest) ? value : latest, '');
}

function getItemTime(item) {
  if (!item || typeof item !== 'object') return 0;
  const raw = item.time || item.discoveredAt || '';
  if (!raw) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

function getUnreadReferenceTime(item, precomputedTimeMs) {
  if (!item || typeof item !== 'object') return 0;
  const itemTime = Number.isFinite(precomputedTimeMs) ? precomputedTimeMs : getItemTime(item);
  const discoveredRaw = item.discoveredAt || item.time || '';
  const discoveredAt = discoveredRaw === item.time && Number.isFinite(itemTime)
    ? itemTime
    : (discoveredRaw ? Date.parse(discoveredRaw) : NaN);
  // A future publication time cannot make an item newer than its discovery.
  const cappedItemTime = Number.isFinite(discoveredAt) && Number.isFinite(itemTime)
    ? Math.min(itemTime, discoveredAt)
    : itemTime;
  return Math.max(
    Number.isFinite(cappedItemTime) ? cappedItemTime : 0,
    Number.isFinite(discoveredAt) ? discoveredAt : 0
  );
}

function isWithinDisplayWindow(item, cutoff) {
  if (!item || typeof item !== 'object' || !item.time) return false;
  const publishedAt = Date.parse(item.time);
  return Number.isFinite(publishedAt) && publishedAt > cutoff;
}

function mergeReadIds(current = [], cached = []) {
  return [...new Set([...current, ...cached])];
}

function sameStringArray(a = [], b = []) {
  if (a.length !== b.length) return false;
  return a.every((value, index) => value === b[index]);
}

function reconcileCachedReadIds(data, cachedData) {
  if (!cachedData || !cachedData.readIds) return { data, changed: false };

  const mergedReadIds = mergeReadIds(data.readIds || [], cachedData.readIds || []);
  if (sameStringArray(mergedReadIds, data.readIds || [])) {
    return { data, changed: false };
  }

  return {
    data: {
      ...data,
      readIds: mergedReadIds
    },
    changed: true
  };
}

function normalizeReadAllBeforeData(data) {
  data.readAllBefore = getReadAllBefore(data);
  data.readAllBeforeByMode = {};
}

let appliedFontFamily = normalizeFontFamily(
  document.documentElement.getAttribute?.('data-font') || fontFamilyEl?.value
);
let appliedFontSize = normalizeFontSize(
  document.documentElement.getAttribute?.('data-size') || fontSizeEl?.value
);
let pendingTypographyRefreshFrame = 0;
let pendingTypographyAnchor = null;

function getCurrentTypographyKey() {
  const font = normalizeFontFamily(fontFamilyEl?.value || appliedFontFamily);
  const size = normalizeFontSize(fontSizeEl?.value || appliedFontSize);
  return `${font}|${size}`;
}

function scheduleTypographyVirtualRefresh(preAnchor) {
  if (preAnchor && !pendingTypographyAnchor) {
    pendingTypographyAnchor = preAnchor;
  }
  if (pendingTypographyRefreshFrame) return;
  pendingTypographyRefreshFrame = requestAnimationFrame(() => {
    pendingTypographyRefreshFrame = 0;
    const anchor = pendingTypographyAnchor;
    pendingTypographyAnchor = null;
    updateSourceTitles();
    if (virtualListState.active && virtualListState.typographyKey !== getCurrentTypographyKey()) {
      resetVirtualHeightsAndRefresh(anchor);
    }
  });
}

function applyTheme(theme) {
  theme = normalizeTheme(theme);
  document.documentElement.setAttribute('data-theme', theme);
  const themeBackgrounds = {
    'dark': '#111110',
    'green-dark': '#101610',
    'chrome-dark': '#13151a',
    'slate-night': '#0e181b'
  };
  document.documentElement.style.background = themeBackgrounds[theme] || '#111110';
  document.documentElement.style.colorScheme = 'dark';
  safeStorageSet('theme', theme);
}

function applyFontSize(size) {
  size = normalizeFontSize(size);
  appliedFontSize = size;
  document.documentElement.setAttribute('data-size', size);
  safeStorageSet('fontSize', size);
}

function applyFontFamily(font) {
  font = normalizeFontFamily(font);
  appliedFontFamily = font;
  document.documentElement.setAttribute('data-font', font);
  safeStorageSet('fontFamily', font);
}

function applyTypography(nextFont, nextSize) {
  const font = normalizeFontFamily(nextFont);
  const size = normalizeFontSize(nextSize);
  const changed = font !== appliedFontFamily || size !== appliedFontSize;
  // Capture anchor BEFORE mutating data-font / data-size so overscan reflow does not skew rects.
  const preAnchor = changed && virtualListState.active ? getVirtualScrollAnchorImpl() : null;
  applyFontFamily(font);
  applyFontSize(size);
  if (changed) {
    scheduleTypographyVirtualRefresh(preAnchor);
  }
}

function applyConfig(data, options = {}) {
  enabledEl.checked = data.enabled !== false;
  const interval = Math.max(Number(data.interval) || DEFAULT_INTERVAL, MIN_INTERVAL);
  intervalEl.value = String(interval);
  if (options.preserveFeedMode !== true) feedModeEl.value = normalizeFeedMode(data.feedMode);
  const theme = normalizeTheme(data.theme);
  themeEl.value = theme;
  applyTheme(theme);
  const font = normalizeFontFamily(data.fontFamily);
  const size = normalizeFontSize(data.fontSize);
  fontFamilyEl.value = font;
  fontSizeEl.value = size;
  applyTypography(font, size);
  openPositionModeEl.value = normalizeOpenPositionMode(data.openPositionMode);
  const days = normalizeHistoryDays(data.historyDays);
  historyDaysEl.value = String(days);
  watchOnlyEl.checked = data.watchOnly === true;
  if (options.skipUnchangedWatchRules !== true || JSON.stringify(normalizeWatchRules(data.watchRules || [])) !== lastRenderedWatchRulesKey) {
    renderWatchRules(data.watchRules || []);
  }
  if (Object.prototype.hasOwnProperty.call(data, 'configSyncState')) renderSyncState(data.configSyncState);
}

const VIRTUAL_FONT_SCALES = {
  small: 0.92,
  medium: 1,
  large: 1.07,
  xlarge: 1.15,
  xxlarge: 1.28
};

const virtualListState = {
  active: false,
  entries: [],
  showWatchTag: true,
  heights: new Float64Array(0),
  measured: new Uint8Array(0),
  offsets: new Float64Array(1),
  indexByKey: new Map(),
  indexByUrl: new Map(),
  mountedByKey: new Map(),
  topSpacerEl: null,
  bottomSpacerEl: null,
  typographyKey: '',
  startIndex: -1,
  endIndex: -1,
  resizeObserver: null,
  measureScheduled: false
};

let virtualItemParserEl = null;

function getVirtualFontScale() {
  const size = normalizeFontSize(fontSizeEl?.value);
  return VIRTUAL_FONT_SCALES[size] || 1;
}

function estimateVirtualItemHeight(item) {
  const scale = getVirtualFontScale();
  const titleLen = typeof item?.title === 'string' ? item.title.length : 0;
  const summaryLen = typeof item?.summary === 'string' ? item.summary.length : 0;
  const titleLines = Math.min(6, Math.max(1, Math.ceil(titleLen / 24)));
  const summaryLines = summaryLen > 0 ? Math.min(15, Math.max(1, Math.ceil(summaryLen / 26))) : 0;
  const baseHeight = 48 * scale;
  const titleHeight = titleLines * 22 * scale;
  const summaryHeight = summaryLines > 0 ? summaryLines * 22 * scale + 5 : 0;
  return Math.max(64, Math.round(baseHeight + titleHeight + summaryHeight));
}

function buildVirtualEntryStamp(entry, showWatchTag) {
  const item = entry.item || {};
  return `${entry.openUrl}\x1f${entry.isWatch ? 1 : 0}\x1f${showWatchTag ? 1 : 0}\x1f${item.category || ''}\x1f${item.time || ''}\x1f${item.source || ''}\x1f${item.title || ''}\x1f${item.summary || ''}`;
}

function rebuildVirtualOffsets(fromIndex = 0) {
  const { heights, offsets } = virtualListState;
  const start = Math.max(0, fromIndex);
  if (start === 0) offsets[0] = 0;
  for (let i = start; i < heights.length; i++) {
    offsets[i + 1] = offsets[i] + heights[i];
  }
}

function findVirtualIndexAtOffset(y) {
  const { offsets, entries } = virtualListState;
  const count = entries.length;
  if (count === 0 || y <= 0) return 0;
  if (y >= offsets[count]) return count - 1;
  let low = 0;
  let high = count - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid + 1] <= y) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

function getVirtualViewportHeight() {
  const h = Number(historyList?.clientHeight);
  return Number.isFinite(h) && h > 0 ? h : 562;
}

function ensureVirtualResizeObserver() {
  if (virtualListState.resizeObserver || typeof ResizeObserver !== 'function') return virtualListState.resizeObserver;
  try {
    virtualListState.resizeObserver = new ResizeObserver(resizeEntries => {
      if (!virtualListState.active || virtualListState.measureScheduled) return;
      if (Array.isArray(resizeEntries) && resizeEntries.length > 0) {
        let anyDelta = false;
        for (let i = 0; i < resizeEntries.length; i++) {
          const entry = resizeEntries[i];
          const idx = Number(entry?.target?.dataset?.vindex);
          if (!Number.isInteger(idx) || idx < 0 || idx >= virtualListState.entries.length) {
            anyDelta = true;
            break;
          }
          const blockSize = entry?.borderBoxSize?.[0]?.blockSize ?? entry?.contentRect?.height;
          if (!Number.isFinite(blockSize) || blockSize <= 0 || Math.abs(Math.round(blockSize) - virtualListState.heights[idx]) >= 1) {
            anyDelta = true;
            break;
          }
        }
        if (!anyDelta) return;
      }
      virtualListState.measureScheduled = true;
      requestAnimationFrame(() => {
        virtualListState.measureScheduled = false;
        if (virtualListState.active && measureMountedVirtualItems()) {
          updateHistoryScrollControls();
          refreshUnreadNavigatorFromDom();
        }
      });
    });
  } catch (_e) {
    virtualListState.resizeObserver = null;
  }
  return virtualListState.resizeObserver;
}

function disconnectVirtualResizeObserver() {
  if (virtualListState.resizeObserver && typeof virtualListState.resizeObserver.disconnect === 'function') {
    virtualListState.resizeObserver.disconnect();
  }
}

function ensureVirtualSpacers() {
  let { topSpacerEl, bottomSpacerEl } = virtualListState;
  const connected = topSpacerEl && bottomSpacerEl &&
    topSpacerEl.parentNode === historyList &&
    bottomSpacerEl.parentNode === historyList;
  if (connected) return;
  disconnectVirtualResizeObserver();
  virtualListState.mountedByKey.clear();
  historyList.innerHTML = '';
  topSpacerEl = document.createElement('div');
  topSpacerEl.className = 'virtual-spacer';
  topSpacerEl.dataset.spacer = 'top';
  bottomSpacerEl = document.createElement('div');
  bottomSpacerEl.className = 'virtual-spacer';
  bottomSpacerEl.dataset.spacer = 'bottom';
  historyList.appendChild(topSpacerEl);
  historyList.appendChild(bottomSpacerEl);
  virtualListState.topSpacerEl = topSpacerEl;
  virtualListState.bottomSpacerEl = bottomSpacerEl;
}

function createVirtualItemElement(entry, index, count, showWatchTag) {
  const html = renderItemHtml(entry.item, entry.isUnread, {
    watchPinned: entry.watchPinned,
    isWatch: entry.isWatch,
    showWatchTag,
    stateKey: entry.key,
    openUrl: entry.openUrl,
    timeMs: entry.timeMs,
    virtualIndex: index,
    isLastItem: index === count - 1
  });
  if (!virtualItemParserEl) virtualItemParserEl = document.createElement('div');
  virtualItemParserEl.innerHTML = html;
  const el = virtualItemParserEl.firstElementChild;
  if (el && typeof el.remove === 'function') el.remove();
  return el;
}

function syncReusedVirtualElement(el, entry, index, count) {
  if (!el) return;
  if (el.dataset) {
    const nextIndex = String(index);
    if (el.dataset.vindex !== nextIndex) el.dataset.vindex = nextIndex;
    if (entry.watchPinned) {
      if (el.dataset.watchPinned !== 'true') el.dataset.watchPinned = 'true';
    } else if (el.dataset.watchPinned !== undefined) {
      delete el.dataset.watchPinned;
    }
  }
  if (el.classList) {
    el.classList.toggle('is-last-item', index === count - 1);
    el.classList.toggle('unread', entry.isUnread);
    el.classList.toggle('read', !entry.isUnread);
  }
}

function measureMountedVirtualItems() {
  if (!virtualListState.active) return false;
  const mounted = historyList.querySelectorAll('.item[data-vindex]');
  if (!mounted || mounted.length === 0) return false;
  const { heights, measured, offsets, entries } = virtualListState;
  const scrollTop = Math.max(Number(historyList.scrollTop) || 0, 0);
  const firstVisible = findVirtualIndexAtOffset(scrollTop);
  let minChanged = entries.length;
  let scrollDelta = 0;

  for (let i = 0; i < mounted.length; i++) {
    const el = mounted[i];
    const idx = Number(el?.dataset?.vindex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= entries.length) continue;
    const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    const rawHeight = rect && Number.isFinite(rect.height) && rect.height > 0
      ? rect.height
      : (Number.isFinite(el.offsetHeight) && el.offsetHeight > 0 ? el.offsetHeight : 0);
    if (rawHeight <= 0) continue;
    const nextHeight = Math.round(rawHeight);
    if (Math.abs(nextHeight - heights[idx]) >= 1) {
      if (idx < firstVisible) scrollDelta += nextHeight - heights[idx];
      heights[idx] = nextHeight;
      if (idx < minChanged) minChanged = idx;
    }
    measured[idx] = 1;
  }

  if (minChanged >= entries.length) return false;
  rebuildVirtualOffsets(minChanged);
  const topSpacer = virtualListState.topSpacerEl || historyList.querySelector('.virtual-spacer[data-spacer="top"]');
  const bottomSpacer = virtualListState.bottomSpacerEl || historyList.querySelector('.virtual-spacer[data-spacer="bottom"]');
  const totalHeight = offsets[entries.length];
  if (topSpacer?.style) topSpacer.style.height = `${Math.round(offsets[virtualListState.startIndex])}px`;
  if (bottomSpacer?.style) bottomSpacer.style.height = `${Math.round(Math.max(totalHeight - offsets[virtualListState.endIndex], 0))}px`;
  if (scrollDelta !== 0) {
    historyList.scrollTop = Math.max(scrollTop + scrollDelta, 0);
  }
  cachedHistoryScrollHeight = totalHeight;
  return true;
}

function renderVirtualSlice(force = false) {
  if (!virtualListState.active) return false;
  const { entries, offsets, showWatchTag } = virtualListState;
  const count = entries.length;
  if (count === 0) return false;
  const scrollTop = Math.max(Number(historyList.scrollTop) || 0, 0);
  const viewportHeight = getVirtualViewportHeight();
  const firstVisible = findVirtualIndexAtOffset(scrollTop);
  const lastVisible = findVirtualIndexAtOffset(scrollTop + viewportHeight);
  const nextStart = Math.max(0, firstVisible - VIRTUAL_OVERSCAN_ITEMS);
  const nextEnd = Math.min(count, lastVisible + 1 + VIRTUAL_OVERSCAN_ITEMS);

  const spacersConnected = virtualListState.topSpacerEl?.parentNode === historyList &&
    virtualListState.bottomSpacerEl?.parentNode === historyList;
  if (!force && spacersConnected && nextStart === virtualListState.startIndex && nextEnd === virtualListState.endIndex) {
    return false;
  }

  ensureVirtualSpacers();
  const { topSpacerEl, bottomSpacerEl, mountedByKey } = virtualListState;
  const observer = ensureVirtualResizeObserver();
  const nextNodes = new Array(nextEnd - nextStart);
  const nextMountedByKey = new Map();
  const keepSet = new Set();
  const newlyMounted = [];

  for (let i = nextStart; i < nextEnd; i++) {
    const entry = entries[i];
    const existing = mountedByKey.get(entry.domKey);
    let el;
    if (existing && existing.parentNode === historyList && existing._virtualStamp === entry.contentStamp) {
      el = existing;
      syncReusedVirtualElement(el, entry, i, count);
    } else {
      el = createVirtualItemElement(entry, i, count, showWatchTag);
      if (el) el._virtualStamp = entry.contentStamp;
      newlyMounted.push(el);
    }
    nextNodes[i - nextStart] = el;
    nextMountedByKey.set(entry.domKey, el);
    keepSet.add(el);
  }

  mountedByKey.forEach(oldEl => {
    if (keepSet.has(oldEl)) return;
    if (observer && typeof observer.unobserve === 'function') {
      try { observer.unobserve(oldEl); } catch (_e) {}
    }
    if (oldEl && oldEl.parentNode === historyList) {
      historyList.removeChild(oldEl);
    }
  });

  let anchor = bottomSpacerEl;
  for (let k = nextNodes.length - 1; k >= 0; k--) {
    const node = nextNodes[k];
    if (!node) continue;
    if (node.parentNode !== historyList || node.nextSibling !== anchor) {
      historyList.insertBefore(node, anchor);
    }
    anchor = node;
  }

  const topHeight = Math.round(offsets[nextStart]);
  const bottomHeight = Math.round(Math.max(offsets[count] - offsets[nextEnd], 0));
  topSpacerEl.style.height = `${topHeight}px`;
  bottomSpacerEl.style.height = `${bottomHeight}px`;

  virtualListState.mountedByKey = nextMountedByKey;
  virtualListState.startIndex = nextStart;
  virtualListState.endIndex = nextEnd;
  cachedHistoryScrollHeight = offsets[count];
  measureMountedVirtualItems();

  if (observer && newlyMounted.length > 0) {
    for (let i = 0; i < newlyMounted.length; i++) {
      const el = newlyMounted[i];
      if (el && typeof el.nodeType === 'number') {
        try { observer.observe(el); } catch (_e) {}
      }
    }
  }
  return true;
}

function scrollToVirtualIndex(targetIdx, desiredTopOffset = 6, options = {}) {
  const { offsets } = virtualListState;
  const setScrollTop = value => {
    const clamped = Math.max(value, 0);
    if (options.useScrollTo && typeof historyList.scrollTo === 'function') {
      historyList.scrollTo({ top: clamped, behavior: 'auto' });
    } else {
      historyList.scrollTop = clamped;
    }
  };
  const estimatedTop = Math.max(offsets[targetIdx] - desiredTopOffset, 0);
  setScrollTop(estimatedTop);
  renderVirtualSlice(true);
  for (let pass = 0; pass < 2; pass++) {
    const mounted = historyList.querySelector(`.item[data-vindex="${targetIdx}"]`);
    if (!mounted || typeof mounted.getBoundingClientRect !== 'function') break;
    const listTop = historyList.getBoundingClientRect().top;
    const currentOffset = mounted.getBoundingClientRect().top - listTop;
    const targetTop = Math.max(historyList.scrollTop + currentOffset - desiredTopOffset, 0);
    if (Math.abs(targetTop - historyList.scrollTop) < 1) break;
    const beforeTop = historyList.scrollTop;
    setScrollTop(targetTop);
    if (Math.abs(historyList.scrollTop - beforeTop) < 1) break;
    renderVirtualSlice(false);
  }
  return historyList.querySelector(`.item[data-vindex="${targetIdx}"]`);
}

function getVirtualScrollAnchorImpl() {
  if (!virtualListState.active || virtualListState.entries.length === 0) return null;
  const scrollTop = Math.max(Number(historyList.scrollTop) || 0, 0);
  const idx = findVirtualIndexAtOffset(scrollTop);
  const entry = virtualListState.entries[idx];
  if (!entry) return null;
  let offsetTop = virtualListState.offsets[idx] - scrollTop;
  const mounted = historyList.querySelector(`.item[data-vindex="${idx}"]`);
  if (mounted && typeof mounted.getBoundingClientRect === 'function') {
    const listTop = historyList.getBoundingClientRect().top;
    offsetTop = mounted.getBoundingClientRect().top - listTop;
  }
  const anchorWasUnreadWatch = entry.isUnread && entry.isWatch;
  return {
    scrollTop,
    anchorKey: entry.key || '',
    anchorUrl: entry.openUrl || '',
    offsetTop,
    ...(anchorWasUnreadWatch ? { anchorWasUnreadWatch: true } : {}),
    ...(entry.watchPinned ? { anchorWasPinnedWatch: true } : {})
  };
}

function restoreVirtualScrollAnchorImpl(anchor, options = {}) {
  if (!virtualListState.active || !anchor) return false;
  const fallbackScrollTop = Number.isFinite(anchor.scrollTop) ? Math.max(anchor.scrollTop, 0) : 0;
  const maxJump = Number.isFinite(options.maxJump) ? Math.max(options.maxJump, 0) : Infinity;
  let idx = -1;
  if (anchor.anchorKey && virtualListState.indexByKey.has(anchor.anchorKey)) {
    idx = virtualListState.indexByKey.get(anchor.anchorKey);
  } else if (!anchor.anchorKey && anchor.anchorUrl && virtualListState.indexByUrl.has(anchor.anchorUrl)) {
    idx = virtualListState.indexByUrl.get(anchor.anchorUrl);
  }
  if (idx < 0 || (!anchor.anchorKey && !anchor.anchorUrl)) {
    historyList.scrollTop = fallbackScrollTop;
    renderVirtualSlice(true);
    return false;
  }

  const entry = virtualListState.entries[idx];
  if ((anchor.anchorWasUnreadWatch && !entry.isUnread) ||
      (anchor.anchorWasPinnedWatch && !entry.watchPinned)) {
    historyList.scrollTop = fallbackScrollTop;
    renderVirtualSlice(true);
    return false;
  }

  const desiredOffset = Number.isFinite(anchor.offsetTop) ? anchor.offsetTop : 0;
  const targetScrollTop = Math.max(virtualListState.offsets[idx] - desiredOffset, 0);
  if (Math.abs(targetScrollTop - fallbackScrollTop) > maxJump) {
    historyList.scrollTop = fallbackScrollTop;
    renderVirtualSlice(true);
    return false;
  }

  historyList.scrollTop = targetScrollTop;
  renderVirtualSlice(true);
  for (let pass = 0; pass < 2; pass++) {
    const mounted = historyList.querySelector(`.item[data-vindex="${idx}"]`);
    if (!mounted || typeof mounted.getBoundingClientRect !== 'function') break;
    const listTop = historyList.getBoundingClientRect().top;
    const currentOffset = mounted.getBoundingClientRect().top - listTop;
    const refined = Math.max(historyList.scrollTop + currentOffset - desiredOffset, 0);
    if (Math.abs(refined - historyList.scrollTop) < 1 || Math.abs(refined - fallbackScrollTop) > maxJump) break;
    const beforeTop = historyList.scrollTop;
    historyList.scrollTop = refined;
    if (Math.abs(historyList.scrollTop - beforeTop) < 1) break;
    renderVirtualSlice(false);
  }
  return true;
}

function activateVirtualList(entries, { showWatchTag, deferMount = false }) {
  const nextTypographyKey = getCurrentTypographyKey();
  const canReuseHeights = virtualListState.active &&
    virtualListState.typographyKey === nextTypographyKey &&
    virtualListState.entries.length > 0;
  const prevHeightsByKey = new Map();
  if (canReuseHeights) {
    for (let i = 0; i < virtualListState.entries.length; i++) {
      if (virtualListState.measured[i] === 1 && virtualListState.entries[i].key) {
        prevHeightsByKey.set(virtualListState.entries[i].key, virtualListState.heights[i]);
      }
    }
  }
  const count = entries.length;
  const heights = new Float64Array(count);
  const measured = new Uint8Array(count);
  const indexByKey = new Map();
  const indexByUrl = new Map();
  const seenDomKeys = new Set();
  for (let i = 0; i < count; i++) {
    const entry = entries[i];
    if (entry.key && !indexByKey.has(entry.key)) indexByKey.set(entry.key, i);
    if (entry.openUrl && !indexByUrl.has(entry.openUrl)) indexByUrl.set(entry.openUrl, i);
    if (entry.key && !seenDomKeys.has(entry.key)) {
      entry.domKey = entry.key;
      seenDomKeys.add(entry.key);
    } else {
      entry.domKey = `__idx_${i}`;
    }
    entry.contentStamp = buildVirtualEntryStamp(entry, showWatchTag);
    const cachedHeight = entry.key ? prevHeightsByKey.get(entry.key) : undefined;
    if (cachedHeight !== undefined) {
      heights[i] = cachedHeight;
      measured[i] = 1;
    } else {
      heights[i] = estimateVirtualItemHeight(entry.item);
    }
  }
  virtualListState.active = true;
  virtualListState.entries = entries;
  virtualListState.showWatchTag = showWatchTag;
  virtualListState.heights = heights;
  virtualListState.measured = measured;
  virtualListState.offsets = new Float64Array(count + 1);
  virtualListState.indexByKey = indexByKey;
  virtualListState.indexByUrl = indexByUrl;
  virtualListState.typographyKey = nextTypographyKey;
  virtualListState.startIndex = -1;
  virtualListState.endIndex = -1;
  rebuildVirtualOffsets(0);
  historyList.getVirtualScrollAnchor = getVirtualScrollAnchorImpl;
  historyList.restoreVirtualScrollAnchor = restoreVirtualScrollAnchorImpl;
  if (deferMount) {
    // Ensure the container scrollHeight covers the new virtual total before applyRenderPosition
    // sets scrollTop, otherwise browsers clamp scrollTop to the shorter pre-virtual height.
    const totalEstimated = Math.round(virtualListState.offsets[count]);
    const spacersConnected = virtualListState.topSpacerEl?.parentNode === historyList &&
      virtualListState.bottomSpacerEl?.parentNode === historyList;
    if (!spacersConnected) {
      ensureVirtualSpacers();
      virtualListState.topSpacerEl.style.height = '0px';
      virtualListState.bottomSpacerEl.style.height = `${totalEstimated}px`;
    } else if ((historyList.scrollHeight || 0) < totalEstimated) {
      const currentBottom = parseFloat(virtualListState.bottomSpacerEl.style.height) || 0;
      virtualListState.bottomSpacerEl.style.height = `${Math.round(currentBottom + (totalEstimated - (historyList.scrollHeight || 0)))}px`;
    }
    cachedHistoryScrollHeight = totalEstimated;
  } else {
    renderVirtualSlice(true);
  }
}

function deactivateVirtualList() {
  disconnectVirtualResizeObserver();
  virtualListState.active = false;
  virtualListState.entries = [];
  virtualListState.heights = new Float64Array(0);
  virtualListState.measured = new Uint8Array(0);
  virtualListState.offsets = new Float64Array(1);
  virtualListState.indexByKey.clear();
  virtualListState.indexByUrl.clear();
  virtualListState.mountedByKey.clear();
  virtualListState.topSpacerEl = null;
  virtualListState.bottomSpacerEl = null;
  virtualListState.typographyKey = '';
  virtualListState.startIndex = -1;
  virtualListState.endIndex = -1;
  historyList.getVirtualScrollAnchor = null;
  historyList.restoreVirtualScrollAnchor = null;
}

function resetVirtualHeightsAndRefresh(preAnchor = null) {
  if (!virtualListState.active) return;
  const anchor = preAnchor || getVirtualScrollAnchorImpl();
  const { entries, heights, measured } = virtualListState;
  for (let i = 0; i < entries.length; i++) {
    heights[i] = estimateVirtualItemHeight(entries[i].item);
    measured[i] = 0;
  }
  virtualListState.typographyKey = getCurrentTypographyKey();
  rebuildVirtualOffsets(0);
  if (anchor && (anchor.anchorKey || anchor.anchorUrl)) {
    restoreVirtualScrollAnchorImpl(anchor);
  } else {
    renderVirtualSlice(true);
  }
  refreshUnreadNavigatorFromDom();
  updateHistoryScrollControls();
}

function hasAnyUnreadItem() {
  if (virtualListState.active) {
    return virtualListState.entries.some(entry => entry.isUnread);
  }
  if (typeof historyList.querySelector === 'function') {
    return Boolean(historyList.querySelector('.item.unread'));
  }
  return historyList.querySelectorAll('.item.unread').length > 0;
}

function applyRenderPosition(data, options = {}) {
  if (options.scrollAnchor) {
    restoreScrollAnchor(historyList, options.scrollAnchor);
    return;
  }
  if (options.applyInitialPosition === true) applyInitialPosition(data, options);
}

function computeReadDigest(readAllBefore, readIdSet, unreadTotal, unreadBoundaryKey) {
  let hash = 0x811c9dc5;
  const mix = text => {
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      hash ^= s.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    hash ^= 0x1f;
    hash = Math.imul(hash, 0x01000193);
  };
  mix(readAllBefore);
  mix(readIdSet.size);
  mix(unreadTotal);
  mix(unreadBoundaryKey);
  return (hash >>> 0).toString(36);
}

function renderHistory(data, options = {}) {
  const skipUnchanged = options.skipUnchanged !== false;
  const rawHistory = projectHistory(data.history || [], data.feedMode);
  const readIds = Array.isArray(data.readIds) ? data.readIds : [];
  const readAllBefore = getReadAllBefore(data);
  const historyDays = normalizeHistoryDays(data.historyDays);
  const watchRules = normalizeWatchRules(data.watchRules || []);
  const activeWatchRuleIds = getActiveWatchRuleIdSet(watchRules);
  const watchOnly = data.watchOnly === true;
  renderedWatchOnly = watchOnly;
  const markAllReadLabel = watchOnly ? '特关全部已读' : '全部已读';
  markAllReadBtn.title = markAllReadLabel;
  markAllReadBtn.setAttribute('aria-label', markAllReadLabel);

  const readIdSet = new Set(readIds);
  cachedReadIds = readIdSet;
  const readAllBeforeTime = readAllBefore ? Date.parse(readAllBefore) : 0;

  const cutoff = Date.now() - historyDays * 24 * 60 * 60 * 1000;
  const windowHistory = rawHistory.filter(i => isWithinDisplayWindow(i, cutoff));
  // 只看特关：与后台角标、通知一致，只保留匹配启用中特关规则的条目。
  const history = watchOnly
    ? windowHistory.filter(item => hasActiveWatchRuleMatch(item, activeWatchRuleIds))
    : windowHistory;

  // Single-pass metadata computation: avoid repeated Date parsing, alias array allocation, and Set rebuilds.
  const metaByItem = new Map();
  let unread = 0;
  let firstUnreadKey = '';
  let lastUnreadKey = '';
  for (let i = 0; i < history.length; i++) {
    const item = history[i];
    const key = getItemStateKey(item);
    const timeMs = getItemTime(item);
    const isRead = isReadFast(item, readIdSet, readAllBeforeTime, timeMs);
    const isWatch = watchOnly ? true : hasActiveWatchRuleMatch(item, activeWatchRuleIds);
    metaByItem.set(item, { key, timeMs, isRead, isWatch });
    if (!isRead) {
      unread++;
      if (!firstUnreadKey) firstUnreadKey = key;
      lastUnreadKey = key;
    }
  }

  // Seed the session watch-pin tracker before the skip-unchanged guard. When a
  // later storage read has the same signature, currently-unread watch keys still
  // need to enter the session set so they remain pinned after becoming read.
  const pinnedWatch = sortWatchItemsByRulePriority(sessionWatchPinTracker
    .getPinnedItems(
      history,
      item => !metaByItem.get(item)?.isRead,
      item => metaByItem.get(item)?.key || getItemStateKey(item),
      {
        persistUnread: options.persistWatchPins !== false,
        isWatchMatch: item => metaByItem.get(item)?.isWatch === true
      }
    ), watchRules, item => metaByItem.get(item)?.timeMs ?? getItemTime(item));

  const pinnedKeys = new Set(pinnedWatch.map(item => metaByItem.get(item)?.key || getItemStateKey(item)));
  const useRevisionSignature = Number.isInteger(data.historyRevision);
  const signature = (watchOnly ? 'watch-only|' : '') + buildHistoryRenderSignature(
    history,
    historyDays,
    watchRules,
    item => metaByItem.get(item)?.isRead === true,
    useRevisionSignature ? {
      historyRevision: data.historyRevision,
      feedMode: normalizeFeedMode(data.feedMode),
      watchOnly,
      readDigest: computeReadDigest(readAllBefore, readIdSet, unread, `${firstUnreadKey}|${lastUnreadKey}`),
      pinnedKeys: [...pinnedKeys]
    } : null
  );
  logPerf('render-start', { items: history.length, cached: signature === lastRenderSignature });

  if (skipUnchanged && signature === lastRenderSignature) {
    applyRenderPosition(data, options);
    refreshUnreadNavigatorFromDom();
    updateHistoryScrollControls();
    logPerf('render-skip', { items: history.length });
    return;
  }

  if (history.length === 0) {
    deactivateVirtualList();
    let tip;
    if (watchOnly) {
      tip = watchRules.some(rule => rule.enabled)
        ? `当前${historyDays}天内没有特关内容`
        : '还没有启用的特关规则，可在设置的「特关」中添加';
    } else {
      tip = rawHistory.length > 0
        ? `当前${historyDays}天内无记录，记录会随轮询逐步积累`
        : '暂无内容，等待下一次推送';
    }
    historyList.innerHTML = `<div class="empty-state">${tip}</div>`;
    if (!markAllReadBtn.classList.contains('is-confirmed')) {
      markAllReadBtn.classList.remove('visible');
    }
    updateUnreadNavigator(0);
    updateBrandUnreadState([]);
    applyRenderPosition(data, options);
    updateHistoryScrollControls();
    lastRenderSignature = signature;
    logPerf('render-end', { items: 0, empty: true });
    return;
  }

  if (unread > 0) {
    markAllReadBtn.classList.add('visible');
  } else if (!markAllReadBtn.classList.contains('is-confirmed')) {
    // Only hide if not currently showing confirmation animation
    markAllReadBtn.classList.remove('visible');
  }

  const displayEntries = [];
  for (let i = 0; i < pinnedWatch.length; i++) {
    const item = pinnedWatch[i];
    const meta = metaByItem.get(item);
    displayEntries.push({
      item,
      key: meta.key,
      openUrl: getItemOpenUrl(item),
      isUnread: !meta.isRead,
      isWatch: true,
      watchPinned: true,
      timeMs: meta.timeMs
    });
  }
  for (let i = 0; i < history.length; i++) {
    const item = history[i];
    const meta = metaByItem.get(item);
    if (pinnedKeys.has(meta.key)) continue;
    displayEntries.push({
      item,
      key: meta.key,
      openUrl: getItemOpenUrl(item),
      isUnread: !meta.isRead,
      isWatch: meta.isWatch,
      watchPinned: false,
      timeMs: meta.timeMs
    });
  }

  if (displayEntries.length > VIRTUAL_LIST_THRESHOLD) {
    activateVirtualList(displayEntries, { showWatchTag: !watchOnly, deferMount: true });
  } else {
    deactivateVirtualList();
    const htmlParts = new Array(displayEntries.length);
    for (let i = 0; i < displayEntries.length; i++) {
      const entry = displayEntries[i];
      htmlParts[i] = renderItemHtml(entry.item, entry.isUnread, {
        watchPinned: entry.watchPinned,
        isWatch: entry.isWatch,
        showWatchTag: !watchOnly,
        stateKey: entry.key,
        openUrl: entry.openUrl,
        timeMs: entry.timeMs
      });
    }
    historyList.innerHTML = htmlParts.join('');
  }

  applyRenderPosition(data, options);
  if (virtualListState.active && virtualListState.startIndex < 0) {
    renderVirtualSlice(true);
  }
  refreshUnreadNavigatorFromDom();
  updateHistoryScrollControls();
  lastRenderSignature = signature;
  logPerf('render-end', { items: history.length, unread, virtual: virtualListState.active });
}

// 仅当来源在元信息行内被省略（overflow）时，才附加原生 title 悬浮展示完整来源；
// 未截断的来源不设 title，避免与可见文本重复弹出提示。按需在悬浮/聚焦时 O(1) 检测，避免全量回流。
function updateSourceTitle(el) {
  if (!el || typeof el.scrollWidth !== 'number' || typeof el.clientWidth !== 'number'
      || typeof el.setAttribute !== 'function' || typeof el.removeAttribute !== 'function') {
    return;
  }
  // 亚像素渲染下 scrollWidth 可能比 clientWidth 大 1px，留容差避免误判。
  if (el.scrollWidth > el.clientWidth + 1) {
    el.setAttribute('title', el.textContent);
  } else {
    el.removeAttribute('title');
  }
}

function updateSourceTitles() {
  const sources = historyList.querySelectorAll('.item-source[title]');
  sources.forEach(el => {
    if (el && typeof el.removeAttribute === 'function') {
      el.removeAttribute('title');
    }
  });
}

function handleSourceTitleHover(event) {
  const target = event?.target;
  let sourceEl = target?.closest?.('.item-source') || null;
  if (!sourceEl) {
    const itemEl = target?.closest?.('.item');
    if (itemEl && (event?.type === 'focusin' || target === itemEl)) {
      sourceEl = itemEl.querySelector?.('.item-source') || null;
    }
  }
  if (sourceEl) updateSourceTitle(sourceEl);
}

historyList.addEventListener('mouseover', handleSourceTitleHover, { passive: true });
historyList.addEventListener('focusin', handleSourceTitleHover, { passive: true });

function getItemOffsetTop(item) {
  if (!item) return 0;
  if (item.offsetParent === historyList) return Number(item.offsetTop) || 0;
  return Number(item.offsetTop) - Number(historyList.offsetTop || 0);
}

function scrollToFirstUnread() {
  if (virtualListState.active) {
    const idx = virtualListState.entries.findIndex(entry => entry.isUnread);
    if (idx < 0) return;
    scrollToVirtualIndex(idx, 6);
    refreshUnreadNavigatorFromDom();
    return;
  }
  const firstUnread = historyList.querySelector('.item.unread');
  if (!firstUnread) return;
  historyList.scrollTop = Math.max(getItemOffsetTop(firstUnread) - 6, 0);
}

function updateUnreadNavigator(count, hasVisibleUnread = false) {
  const unread = Math.max(Number(count) || 0, 0);
  if (!jumpToUnreadBtn) return;
  const isAvailable = unread > 0 && !hasVisibleUnread;
  jumpToUnreadBtn.classList.toggle('visible', isAvailable);
  jumpToUnreadBtn.setAttribute('aria-hidden', String(!isAvailable));
  jumpToUnreadBtn.tabIndex = isAvailable ? 0 : -1;
  jumpToUnreadBtn.title = '跳到未读';
  jumpToUnreadBtn.setAttribute('aria-label', '跳到未读');
}

function hasVisibleUnreadInList(unreadItems, listRect) {
  let low = 0;
  let high = unreadItems.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const rect = unreadItems[mid].getBoundingClientRect();
    if (rect.bottom <= listRect.top) {
      low = mid + 1;
    } else if (rect.top >= listRect.bottom) {
      high = mid - 1;
    } else {
      return true;
    }
  }
  return false;
}

function refreshUnreadNavigatorFromDom() {
  if (virtualListState.active) {
    const { entries, offsets } = virtualListState;
    const scrollTop = Math.max(Number(historyList.scrollTop) || 0, 0);
    const viewportBottom = scrollTop + getVirtualViewportHeight();
    let unreadTotal = 0;
    let hasVisibleUnread = false;
    for (let i = 0; i < entries.length; i++) {
      if (!entries[i].isUnread) continue;
      unreadTotal++;
      if (!hasVisibleUnread && offsets[i + 1] > scrollTop && offsets[i] < viewportBottom) {
        hasVisibleUnread = true;
      }
    }
    updateUnreadNavigator(unreadTotal, hasVisibleUnread);
    updateBrandUnreadState({ length: unreadTotal });
    return;
  }
  const unreadItems = Array.from(historyList.querySelectorAll('.item.unread'));
  const hasVisibleUnread = unreadItems.length > 0 && hasVisibleUnreadInList(unreadItems, historyList.getBoundingClientRect());
  updateUnreadNavigator(unreadItems.length, hasVisibleUnread);
  updateBrandUnreadState(unreadItems);
}

// Logo dot breathes while the list has any unread item; it rests once all are read.
// Stopping waits for the current breath to reach its rest frame (sped up so it takes at most
// BRAND_DOT_STOP_MAX_MS), because the 0%/100% keyframe equals the static dot.
const BRAND_DOT_STOP_MAX_MS = 600;
// ease-in-out keeps the first 10% of a breath within ~0.02 scale of the rest frame.
const BRAND_DOT_STOP_NEAR_REST_PROGRESS = 0.1;
let brandDotStopping = null;

function updateBrandUnreadState(unreadItems) {
  if (!brandLink || !brandLink.classList) return;
  const hasUnread = unreadItems.length > 0;
  if (hasUnread) {
    cancelBrandDotStop();
    brandLink.classList.add('has-unread');
    return;
  }
  if (!brandLink.classList.contains('has-unread') || brandDotStopping) return;

  const dot = typeof brandLink.querySelector === 'function' ? brandLink.querySelector('.brand-logo-dot') : null;
  const breath = dot && typeof dot.getAnimations === 'function' ? dot.getAnimations()[0] : null;
  const timing = breath?.effect?.getComputedTiming?.();
  if (!breath || !timing || !Number.isFinite(timing.duration) || timing.duration <= 0) {
    brandLink.classList.remove('has-unread');
    return;
  }
  // Just past the rest frame the dot is visually at rest; stop now rather than run a full breath.
  if ((timing.progress || 0) < BRAND_DOT_STOP_NEAR_REST_PROGRESS) {
    brandLink.classList.remove('has-unread');
    return;
  }

  const remainingMs = (1 - (timing.progress || 0)) * timing.duration;
  breath.updatePlaybackRate(Math.max(1, remainingMs / BRAND_DOT_STOP_MAX_MS));
  const onRest = () => {
    if (brandDotStopping?.dot !== dot) return;
    cancelBrandDotStop();
    brandLink.classList.remove('has-unread');
  };
  const fallbackTimer = setTimeout(onRest, BRAND_DOT_STOP_MAX_MS + 100);
  brandDotStopping = { dot, breath, onRest, fallbackTimer };
  dot.addEventListener('animationiteration', onRest);
}

function cancelBrandDotStop() {
  if (!brandDotStopping) return;
  const { dot, breath, onRest, fallbackTimer } = brandDotStopping;
  brandDotStopping = null;
  if (fallbackTimer) clearTimeout(fallbackTimer);
  dot.removeEventListener('animationiteration', onRest);
  breath.updatePlaybackRate(1);
}

function jumpToUnread() {
  if (virtualListState.active) {
    const { entries, offsets } = virtualListState;
    const scrollTop = Math.max(Number(historyList.scrollTop) || 0, 0);
    const viewportBottom = scrollTop + getVirtualViewportHeight();
    let firstUnreadIdx = -1;
    let nextUnreadIdx = -1;
    for (let i = 0; i < entries.length; i++) {
      if (!entries[i].isUnread) continue;
      if (firstUnreadIdx < 0) firstUnreadIdx = i;
      if (offsets[i + 1] > scrollTop && offsets[i] < viewportBottom) {
        refreshUnreadNavigatorFromDom();
        return null;
      }
      if (nextUnreadIdx < 0 && offsets[i] >= viewportBottom) {
        nextUnreadIdx = i;
      }
    }
    if (firstUnreadIdx < 0) {
      updateUnreadNavigator(0);
      return null;
    }
    const targetIdx = nextUnreadIdx >= 0 ? nextUnreadIdx : firstUnreadIdx;
    const targetEl = scrollToVirtualIndex(targetIdx, 6, { useScrollTo: true });
    refreshUnreadNavigatorFromDom();
    if (targetEl) {
      historyList.querySelectorAll('.item.is-jump-target').forEach(item => item.classList.remove('is-jump-target'));
      targetEl.classList.add('is-jump-target');
      if (typeof targetEl.focus === 'function') targetEl.focus({ preventScroll: true });
      if (unreadJumpTimer) clearTimeout(unreadJumpTimer);
      unreadJumpTimer = setTimeout(() => {
        targetEl.classList.remove('is-jump-target');
        unreadJumpTimer = 0;
      }, 750);
    }
    const entry = entries[targetIdx];
    return entry.key || entry.openUrl || null;
  }

  const unreadItems = Array.from(historyList.querySelectorAll('.item.unread'));
  if (unreadItems.length === 0) {
    updateUnreadNavigator(0);
    return null;
  }
  const listRect = historyList.getBoundingClientRect();
  if (hasVisibleUnreadInList(unreadItems, listRect)) {
    refreshUnreadNavigatorFromDom();
    return null;
  }
  let low = 0;
  let high = unreadItems.length - 1;
  let foundIdx = -1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (unreadItems[mid].getBoundingClientRect().top >= listRect.bottom) {
      foundIdx = mid;
      high = mid - 1;
    } else {
      low = mid + 1;
    }
  }
  const next = foundIdx >= 0 ? unreadItems[foundIdx] : unreadItems[0];
  const targetTop = Math.max(getItemOffsetTop(next) - 6, 0);
  if (typeof historyList.scrollTo === 'function') {
    historyList.scrollTo({ top: targetTop, behavior: 'auto' });
  } else {
    historyList.scrollTop = targetTop;
  }
  refreshUnreadNavigatorFromDom();
  historyList.querySelectorAll('.item.is-jump-target').forEach(item => item.classList.remove('is-jump-target'));
  next.classList.add('is-jump-target');
  // The navigator hides itself once an unread item is visible; move focus to the target
  // so keyboard and screen-reader users keep a reading position.
  if (typeof next.focus === 'function') next.focus({ preventScroll: true });
  if (unreadJumpTimer) clearTimeout(unreadJumpTimer);
  unreadJumpTimer = setTimeout(() => {
    next.classList.remove('is-jump-target');
    unreadJumpTimer = 0;
  }, 750);
  return next.dataset.key || next.dataset.url || null;
}

function cacheLoadedPopupData(data) {
  const feedMode = normalizeFeedMode(data.feedMode);
  writePopupCache({
    enabled: data.enabled,
    interval: data.interval,
    feedMode,
    theme: data.theme,
    fontFamily: normalizeFontFamily(data.fontFamily),
    fontSize: normalizeFontSize(data.fontSize),
    openPositionMode: normalizeOpenPositionMode(data.openPositionMode),
    historyDays: data.historyDays,
    history: projectHistory(data.history || [], feedMode),
    readIds: data.readIds || [],
    readAllBefore: data.readAllBefore || '',
    readAllBeforeByMode: data.readAllBeforeByMode || {},
    watchRules: data.watchRules || [],
    watchOnly: data.watchOnly === true,
    ...(Number.isInteger(data.historyRevision) ? { historyRevision: data.historyRevision } : {})
  });
}

function isReadFast(item, readIdSet, readAllBeforeTime, precomputedTimeMs) {
  if (!item || typeof item !== 'object') return false;
  if (readIdSet.size > 0) {
    const key = getItemStateKey(item);
    if ((key && readIdSet.has(key)) ||
        (item.id && readIdSet.has(String(item.id))) ||
        (item.permalink && readIdSet.has(String(item.permalink))) ||
        (item.url && readIdSet.has(String(item.url)))) {
      return true;
    }
  }
  if (readAllBeforeTime && getUnreadReferenceTime(item, precomputedTimeMs) <= readAllBeforeTime) return true;
  return false;
}

function normalizeConfigSnapshot(data = {}) {
  return {
    enabled: data.enabled !== false,
    interval: Math.max(Number(data.interval) || DEFAULT_INTERVAL, MIN_INTERVAL),
    theme: normalizeTheme(data.theme),
    fontFamily: normalizeFontFamily(data.fontFamily),
    fontSize: normalizeFontSize(data.fontSize),
    openPositionMode: normalizeOpenPositionMode(data.openPositionMode),
    historyDays: normalizeHistoryDays(data.historyDays),
    watchOnly: data.watchOnly === true
  };
}

function readConfigControls() {
  return normalizeConfigSnapshot({
    enabled: enabledEl.checked,
    interval: intervalEl.value,
    theme: themeEl.value,
    fontFamily: fontFamilyEl.value,
    fontSize: fontSizeEl.value,
    openPositionMode: openPositionModeEl.value,
    historyDays: historyDaysEl.value,
    watchOnly: watchOnlyEl.checked
  });
}

function applyConfigSnapshot(config) {
  enabledEl.checked = config.enabled;
  intervalEl.value = String(config.interval);
  themeEl.value = config.theme;
  fontFamilyEl.value = config.fontFamily;
  fontSizeEl.value = config.fontSize;
  openPositionModeEl.value = config.openPositionMode;
  historyDaysEl.value = String(config.historyDays);
  watchOnlyEl.checked = config.watchOnly === true;
  applyTheme(config.theme);
  applyTypography(config.fontFamily, config.fontSize);
  writePopupCache(config);
}

const configMutationController = createConfigMutationController({
  getCommitted: () => lastCommittedConfig,
  setCommitted: config => { lastCommittedConfig = { ...config }; },
  apply: applyConfigSnapshot,
  persist: config => chrome.storage.local.set(config),
  notify: () => sendRuntimeMessageWithTimeout({ type: 'configChanged' }, RUNTIME_MESSAGE_TIMEOUT_MS, { retry: true })
});

async function saveConfig(options = {}) {
  const config = readConfigControls();
  applyConfigSnapshot(config);
  if (config.openPositionMode === 'unread') clearScrollPosition();
  await configMutationController.save(config, options);
  showPopupStatus('');
  if (options.reloadHistory !== false) {
    loadHistory(undefined, { immediate: true }).catch(() => showPopupStatus('内容加载失败，请重试。'));
  }
}

function saveConfigWithStatus(options = {}) {
  return saveConfig(options).catch(error => {
    showPopupStatus(error.committed
      ? '设置已保存，但后台更新失败，请重试。'
      : '设置保存失败，请重试。');
    throw error;
  });
}

const POPUP_HISTORY_STORAGE_KEYS = [
  'enabled', 'interval', 'theme', 'fontFamily', 'fontSize',
  'history', 'historyRevision', 'readIds', 'readAllBefore', 'readAllBeforeByMode', 'historyDays',
  'feedMode', 'openPositionMode', 'watchRules', 'watchOnly', 'allFeedContinuation'
];

const POPUP_INITIAL_STORAGE_KEYS = [
  'enabled', 'interval', 'feedMode', 'theme', 'fontFamily', 'fontSize', 'openPositionMode', 'historyDays',
  'history', 'historyRevision', 'readIds', 'readAllBefore', 'readAllBeforeByMode', 'watchRules', 'watchOnly', 'configSyncState'
];

const historyLoadController = createLatestWinsLoadController({
  read: async mode => {
    const [data, cachedData] = await Promise.all([
      chrome.storage.local.get(POPUP_HISTORY_STORAGE_KEYS),
      readWarmPopupCache(mode)
    ]);
    const reconciled = reconcileCachedReadIds(data, cachedData);
    return {
      ...reconciled.data,
      committedFeedMode: normalizeFeedMode(data.feedMode)
    };
  },
  projectHistory,
  normalizeFeedMode,
  getSwitchRequestId: () => feedModeSwitchController?.getState().switchRequestId || 0,
  captureScrollAnchor: () => captureScrollAnchor(historyList),
  commit: (data, context) => {
    if (feedModeSwitchController) {
      feedModeSwitchController.observeCommittedMode(data.committedFeedMode);
      if (feedModeSwitchController.getState().pendingMode === null) feedModeEl.value = data.feedMode;
    }
    renderHistory(data, {
      applyInitialPosition: context.applyInitialPosition,
      skipUnchanged: !context.forceRender,
      scrollAnchor: context.scrollAnchor
    });
    if (context.source !== 'storage') showPopupStatus('');
    allFeedContinuationStatusController.update(data.allFeedContinuation);
    cacheLoadedPopupData(data);
  },
  onError: () => showPopupStatus('内容加载失败，请重试。')
});

function loadHistory(mode, options = {}) {
  const activeMode = normalizeFeedMode(mode || feedModeSwitchController?.getDisplayMode() || feedModeEl.value);
  const switchRequestId = options.switchRequestId === undefined
    ? (feedModeSwitchController?.getState().switchRequestId || 0)
    : options.switchRequestId;
  return historyLoadController.loadProjection(activeMode, { ...options, switchRequestId });
}

const popupStorageChangeHandler = createPopupStorageChangeHandler({
  getFeedMode: changes => {
    const state = feedModeSwitchController?.getState();
    if (state?.pendingMode) return state.pendingMode;
    if (changes.feedMode) return normalizeFeedMode(changes.feedMode.newValue);
    return feedModeSwitchController?.getDisplayMode() || feedModeEl.value;
  },
  getSwitchRequestId: () => feedModeSwitchController?.getState().switchRequestId || 0,
  updateContinuationStatus: continuation => allFeedContinuationStatusController.update(continuation),
  scheduleLoad: historyLoadController.scheduleLoad
});

if (chrome.storage && chrome.storage.onChanged && typeof chrome.storage.onChanged.addListener === 'function') {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName && areaName !== 'local') return;
    if (!changes) return;
    popupStorageChangeHandler(changes, 'local');
    if (changes.configSyncState) {
      renderSyncState(changes.configSyncState.newValue);
    }
    const syncKeys = syncConfigApi.SYNC_CONFIG_KEYS || [];
    const hasConfigChange = syncKeys.some(key => Object.prototype.hasOwnProperty.call(changes, key));
    if (hasConfigChange) {
      refreshPopupConfigFromStorage({ skipUnchangedWatchRules: true }).catch(() => {});
    }
  });
}

async function handleItemClick(e) {
  const item = e.target.closest('.item');
  if (!item) return;
  await openHistoryItem(item);
}

async function openHistoryItem(item) {
  const url = getSafeHttpsUrl(item.dataset.url);
  if (!url) {
    showPopupStatus('无法打开此条目：链接必须使用 HTTPS。');
    return;
  }
  const key = item.dataset.key || url;
  const scrollAnchor = captureScrollAnchor(historyList);
  const previousReadIds = new Set(cachedReadIds);
  const optimisticAliases = [key, url].filter(alias => alias && !previousReadIds.has(alias));
  const selector = `.item[data-key="${CSS.escape(key)}"], .item[data-url="${CSS.escape(url)}"]`;
  const elements = Array.from(document.querySelectorAll(selector));
  const previousUnread = new Map(elements.map(el => [el, el.classList.contains('unread')]));
  const previousVirtualUnreadKeys = new Set();
  const previousVirtualUnreadUrls = new Set();
  if (virtualListState.active) {
    for (let i = 0; i < virtualListState.entries.length; i++) {
      const entry = virtualListState.entries[i];
      if ((entry.key === key || entry.openUrl === url) && entry.isUnread) {
        if (entry.key) previousVirtualUnreadKeys.add(entry.key);
        else if (entry.openUrl) previousVirtualUnreadUrls.add(entry.openUrl);
      }
    }
  }

  const applyOptimistic = () => {
    if (!cachedReadIds.has(key)) {
      cachedReadIds.add(key);
      if (url !== key) cachedReadIds.add(url);
      writePopupCache({ readIds: [...cachedReadIds] });
      lastRenderSignature = '';
    }
    if (virtualListState.active) {
      previousVirtualUnreadKeys.forEach(entryKey => {
        const idx = virtualListState.indexByKey.get(entryKey);
        if (idx !== undefined && virtualListState.entries[idx]) {
          virtualListState.entries[idx].isUnread = false;
        }
      });
      if (previousVirtualUnreadUrls.size > 0) {
        for (let i = 0; i < virtualListState.entries.length; i++) {
          const entry = virtualListState.entries[i];
          if (!entry.key && previousVirtualUnreadUrls.has(entry.openUrl)) {
            entry.isUnread = false;
          }
        }
      }
    }
    elements.forEach(el => {
      el.classList.remove('unread');
      el.classList.add('read');
    });
    refreshUnreadNavigatorFromDom();
    if (hasAnyUnreadItem()) markAllReadBtn.classList.add('visible');
    else if (!markAllReadBtn.classList.contains('is-confirmed')) markAllReadBtn.classList.remove('visible');
  };
  const rollback = () => {
    cachedReadIds = removeOptimisticReadAliases(cachedReadIds, optimisticAliases, previousReadIds);
    writePopupCache({ readIds: [...cachedReadIds] });
    lastRenderSignature = '';
    if (virtualListState.active) {
      const restoreEntryUnread = entry => {
        if (!entry) return;
        entry.isUnread = true;
        const mountedEl = virtualListState.mountedByKey.get(entry.domKey);
        if (mountedEl?.classList) {
          mountedEl.classList.remove('read');
          mountedEl.classList.add('unread');
        }
      };
      previousVirtualUnreadKeys.forEach(entryKey => {
        const idx = virtualListState.indexByKey.get(entryKey);
        if (idx !== undefined) restoreEntryUnread(virtualListState.entries[idx]);
      });
      if (previousVirtualUnreadUrls.size > 0) {
        for (let i = 0; i < virtualListState.entries.length; i++) {
          const entry = virtualListState.entries[i];
          if (!entry.key && previousVirtualUnreadUrls.has(entry.openUrl)) {
            restoreEntryUnread(entry);
          }
        }
      }
    }
    const anyWasUnread = previousVirtualUnreadKeys.size > 0 || previousVirtualUnreadUrls.size > 0 || Array.from(previousUnread.values()).some(Boolean);
    let anyDetached = false;
    previousUnread.forEach((wasUnread, el) => {
      if (!wasUnread) return;
      if (el.isConnected === false) {
        anyDetached = true;
        return;
      }
      el.classList.remove('read');
      el.classList.add('unread');
    });
    if (anyDetached) {
      const liveMatches = Array.from(document.querySelectorAll(selector));
      if (liveMatches.length > 0) {
        liveMatches.forEach(el => {
          el.classList.remove('read');
          el.classList.add('unread');
        });
      } else if (virtualListState.active) {
        renderVirtualSlice(true);
      } else {
        loadHistory(undefined, { immediate: true, forceRender: true }).catch(() => {});
      }
    }
    if (anyWasUnread) {
      markAllReadBtn.classList.add('visible');
    }
    refreshUnreadNavigatorFromDom();
  };

  const result = await runOpenItemMutation({
    applyOptimistic,
    rollback,
    open: () => sendRuntimeMessageWithTimeout({ type: 'openItem', url, ids: [key, url] }),
    onFailure: reason => showPopupStatus(reason === 'unsafe-url'
      ? '无法打开此条目：链接必须使用 HTTPS。'
      : '打开条目失败，请重试。'),
    onPersistenceFailure: () => showPopupStatus('条目已打开，但已读状态更新失败，请重试。')
  });
  if (result?.ok !== false) {
    const scrollCtx = await chrome.storage.local.get(['feedMode', 'historyDays', 'watchOnly']);
    writeScrollPosition(
      {
        feedMode: normalizeFeedMode(scrollCtx.feedMode),
        historyDays: normalizeHistoryDays(scrollCtx.historyDays),
        watchOnly: scrollCtx.watchOnly === true
      },
      scrollAnchor
    );
  }

  return result;
}

// Event delegation for item clicks
historyList.addEventListener('click', handleItemClick);
historyList.addEventListener('keydown', async (e) => {
  const isOpenKey = e.key === 'Enter' || e.key === ' ';
  if (!isOpenKey) return;
  const item = e.target.closest('.item');
  if (!item) return;
  e.preventDefault();
  await openHistoryItem(item);
});

markAllReadBtn.addEventListener('click', async () => {
  markAllReadBtn.disabled = true;
  const feedbackStartedAt = Date.now();
  const scrollAnchor = captureScrollAnchor(historyList);
  const changedVirtualKeys = new Set();
  const changedVirtualUrls = new Set();
  if (virtualListState.active) {
    for (let i = 0; i < virtualListState.entries.length; i++) {
      const entry = virtualListState.entries[i];
      if (entry.isUnread) {
        if (entry.key) changedVirtualKeys.add(entry.key);
        else if (entry.openUrl) changedVirtualUrls.add(entry.openUrl);
        entry.isUnread = false;
      }
    }
  }
  const rollbackOptimisticReadState = applyOptimisticReadState(historyList.querySelectorAll('.item'), markAllReadBtn);
  const now = new Date().toISOString();
  refreshUnreadNavigatorFromDom();
  // The confirmation starts with the optimistic read state, not after the background commit,
  // so the list dimming and the button fade read as one step. A failed commit replaces it with
  // the danger result and rolls the rows back.
  showButtonResult(markAllReadBtn, 'is-result-accent', 0);
  try {
    await runMarkAllReadMutation({
      send: () => sendRuntimeMessageWithTimeout({
        type: 'markAllRead',
        readAllBefore: now,
        // 只看特关时只标记可见的特关条目，非特关只是被隐藏，保持原未读状态。
        ...(renderedWatchOnly ? { scope: 'watch' } : {})
      }),
      rollback: () => {
        if (virtualListState.active) {
          changedVirtualKeys.forEach(entryKey => {
            const idx = virtualListState.indexByKey.get(entryKey);
            if (idx !== undefined && virtualListState.entries[idx]) {
              virtualListState.entries[idx].isUnread = true;
            }
          });
          if (changedVirtualUrls.size > 0) {
            for (let i = 0; i < virtualListState.entries.length; i++) {
              const entry = virtualListState.entries[i];
              if (!entry.key && changedVirtualUrls.has(entry.openUrl)) {
                entry.isUnread = true;
              }
            }
          }
        }
        rollbackOptimisticReadState();
        if (virtualListState.active) renderVirtualSlice(true);
        restoreScrollAnchor(historyList, scrollAnchor);
      },
      reload: () => loadHistory(undefined, { immediate: true, forceRender: true, scrollAnchor }),
      onCommitted: () => {
        clearScrollPosition();
      },
      onFailure: ({ committed, recovered }) => {
        refreshUnreadNavigatorFromDom();
        if (committed && recovered) return;
        // The confirmation starts on click, so a slow commit can land after the button has
        // already faded and hidden. A hidden button never fires animationend, which would leave
        // the danger and is-confirmed classes behind; the commit stands, so only the status shows.
        if (!committed || markAllReadBtn.classList.contains('visible')) {
          showButtonResult(markAllReadBtn, 'is-result-danger', Date.now() - feedbackStartedAt);
        }
        showPopupStatus(committed
          ? '全部已读已生效，但列表刷新失败，请重试。'
          : '全部已读失败，请重试。');
      }
    });
  } finally {
    markAllReadBtn.disabled = false;
  }
});

const settingGroups = Array.from(settingsPanel.querySelectorAll('.setting-group'));
const settingsPanelController = popupReliability.createSettingsPanelController({
  panel: settingsPanel,
  trigger: settingsBtn,
  groups: settingGroups
});

function setSettingsOpen(isOpen, { focus = true } = {}) {
  settingsPanelController.setOpen(isOpen, { focus });
  // With reduced motion the panel has no height transition, so transitionend never refreshes
  // the list edge controls; refresh them after the layout change instead.
  if (!hasSettingsPanelTransition()) {
    requestAnimationFrame(() => updateHistoryScrollControls({ readScrollHeight: false }));
  }
}

function hasSettingsPanelTransition() {
  const durations = getComputedStyle(settingsPanel).transitionDuration || '';
  return durations.split(',').some(value => parseFloat(value) > 0);
}

settingsPanel.addEventListener('transitionrun', event => {
  if (event.propertyName !== 'grid-template-rows' || !activeSettingsTrace) return;
  logPerf('settings-transition-run', {
    id: activeSettingsTrace.id,
    nextOpen: activeSettingsTrace.nextOpen,
    elapsedMs: Number((performance.now() - activeSettingsTrace.startedAt).toFixed(2))
  });
});

settingsPanel.addEventListener('transitionend', event => {
  if (event.propertyName !== 'grid-template-rows') return;
  // The panel remains in normal document flow; only refresh edge controls
  // after its height transition has settled.
  requestAnimationFrame(() => updateHistoryScrollControls({ readScrollHeight: false }));
  if (!activeSettingsTrace) return;
  logPerf('settings-transition-end', {
    id: activeSettingsTrace.id,
    nextOpen: activeSettingsTrace.nextOpen,
    elapsedMs: Number((performance.now() - activeSettingsTrace.startedAt).toFixed(2))
  });
  activeSettingsTrace = null;
});

settingsBtn.addEventListener('click', () => {
  const nextOpen = !settingsPanel.classList.contains('open');
  beginSettingsTrace(nextOpen);
  setSettingsOpen(nextOpen);
  requestAnimationFrame(updateSettingsScrollHint);
});

settingGroups.forEach(group => {
  group.addEventListener('toggle', () => {
    if (!group.open) return;
    settingGroups.forEach(otherGroup => {
      if (otherGroup !== group) otherGroup.open = false;
    });
    if (group.dataset.settingGroup === 'watch') {
      requestAnimationFrame(updateWatchRulesScrollHint);
    }
    requestAnimationFrame(updateSettingsScrollHint);
  });
});

if (settingsInnerEl) {
  settingsInnerEl.addEventListener('scroll', updateSettingsScrollHint, { passive: true });
}

function formatSyncTimeLabel(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function renderSyncState(rawState) {
  const normalizeState = syncConfigApi.normalizeSyncState || (s => ({ enabled: s?.enabled !== false, lastSyncAt: s?.lastSyncAt || '', lastError: s?.lastError || '' }));
  const state = normalizeState(rawState);
  if (browserSyncEnabledEl) {
    browserSyncEnabledEl.checked = state.enabled !== false;
  }
  if (!syncStatusTextEl) return;
  syncStatusTextEl.classList.toggle('is-error', Boolean(state.lastError));
  if (!state.enabled) {
    syncStatusTextEl.textContent = '已关闭浏览器同步，配置仅保存在本地';
    return;
  }
  if (state.lastError) {
    syncStatusTextEl.textContent = `同步失败：${state.lastError}`;
    return;
  }
  const timeLabel = formatSyncTimeLabel(state.lastSyncAt);
  syncStatusTextEl.textContent = timeLabel
    ? `已同步 · ${timeLabel}`
    : '自动同步到当前浏览器账号';
}

function flashMiniButtonLabel(button, label, fallbackLabel, state = '') {
  if (!button) return;
  if (button._flashTimer) clearTimeout(button._flashTimer);
  button.textContent = label;
  button.classList.toggle('is-success', state === 'success');
  button.classList.toggle('is-fail', state === 'fail');
  button._flashTimer = setTimeout(() => {
    button._flashTimer = null;
    button.textContent = fallbackLabel;
    button.classList.remove('is-success', 'is-fail');
  }, 1500);
}

async function refreshPopupConfigFromStorage(options = {}) {
  const keys = syncConfigApi.SYNC_CONFIG_KEYS || [
    'enabled', 'interval', 'feedMode', 'watchOnly', 'historyDays',
    'openPositionMode', 'theme', 'fontFamily', 'fontSize', 'watchRules'
  ];
  const data = await chrome.storage.local.get([...keys, 'configSyncState']);
  const nextFeedMode = normalizeFeedMode(data.feedMode);
  const snapshot = normalizeConfigSnapshot(data);
  const acceptedConfig = configMutationController.observeCommitted(snapshot);
  const preserveFeedMode = feedModeSwitchController?.getState().pendingMode !== null;
  feedModeSwitchController.observeCommittedMode(nextFeedMode);
  if (acceptedConfig !== false) {
    applyConfig(data, {
      preserveFeedMode,
      skipUnchangedWatchRules: options.skipUnchangedWatchRules === true
    });
    writePopupCache(snapshot);
  }
  if (options.reloadHistory) {
    loadHistory(nextFeedMode, { immediate: true })
      .catch(() => showPopupStatus('内容加载失败，请重试。'));
  }
}

if (browserSyncEnabledEl) {
  browserSyncEnabledEl.addEventListener('change', async () => {
    const nextEnabled = browserSyncEnabledEl.checked;
    browserSyncEnabledEl.disabled = true;
    try {
      const response = await sendRuntimeMessageWithTimeout({ type: 'setBrowserSyncEnabled', enabled: nextEnabled });
      if (!response || !response.ok) throw new Error(response?.error || '同步设置保存失败');
      renderSyncState(response.syncState);
      if (response.reconciledAction === 'pull') {
        await refreshPopupConfigFromStorage({ reloadHistory: true, skipUnchangedWatchRules: true });
      }
      showPopupStatus('');
    } catch (_e) {
      browserSyncEnabledEl.checked = !nextEnabled;
      showPopupStatus('更新同步设置失败，请重试。');
    } finally {
      browserSyncEnabledEl.disabled = false;
    }
  });
}

if (exportConfigBtn) {
  exportConfigBtn.addEventListener('click', async () => {
    try {
      const keys = syncConfigApi.SYNC_CONFIG_KEYS || [
        'enabled', 'interval', 'feedMode', 'watchOnly', 'historyDays',
        'openPositionMode', 'theme', 'fontFamily', 'fontSize', 'watchRules'
      ];
      const data = await chrome.storage.local.get(keys);
      const clientVersion = chrome.runtime.getManifest?.().version || '';
      const snapshot = typeof syncConfigApi.buildConfigSnapshot === 'function'
        ? syncConfigApi.buildConfigSnapshot(data, { clientVersion })
        : { schemaVersion: 1, updatedAt: new Date().toISOString(), clientVersion, settings: data };
      const json = JSON.stringify(snapshot, null, 2);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const now = new Date();
      const pad = n => String(n).padStart(2, '0');
      const filename = `aihot-notifier-config-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.json`;
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      flashMiniButtonLabel(exportConfigBtn, '成功', '导出', 'success');
      showPopupStatus('');
    } catch (_e) {
      flashMiniButtonLabel(exportConfigBtn, '失败', '导出', 'fail');
      showPopupStatus('导出配置失败，请重试。');
    }
  });
}

if (importConfigBtn && importConfigFileEl) {
  importConfigBtn.addEventListener('click', () => {
    importConfigFileEl.value = '';
    importConfigFileEl.click();
  });

  importConfigFileEl.addEventListener('change', async () => {
    const file = importConfigFileEl.files && importConfigFileEl.files[0];
    importConfigFileEl.value = '';
    if (!file) return;
    const maxFileBytes = (syncConfigApi.SYNC_TOTAL_MAX_BYTES || 65536) * 2;
    if (typeof file.size === 'number' && file.size > maxFileBytes) {
      flashMiniButtonLabel(importConfigBtn, '失败', '导入', 'fail');
      showPopupStatus('配置文件体积过大。');
      return;
    }
    importConfigBtn.disabled = true;
    try {
      const text = await file.text();
      if (typeof syncConfigApi.parseConfigSnapshot === 'function') {
        const preview = syncConfigApi.parseConfigSnapshot(text);
        if (!preview.ok) {
          flashMiniButtonLabel(importConfigBtn, '失败', '导入', 'fail');
          showPopupStatus(preview.error || '配置文件无效。');
          return;
        }
      }
      const response = await sendRuntimeMessageWithTimeout({ type: 'importConfigSnapshot', raw: text });
      if (!response || !response.ok) {
        flashMiniButtonLabel(importConfigBtn, '失败', '导入', 'fail');
        showPopupStatus(response?.error || '导入配置失败，请检查文件格式。');
        return;
      }
      const prevFeedMode = normalizeFeedMode(feedModeEl.value);
      const prevHistoryDays = normalizeHistoryDays(historyDaysEl.value);
      const prevWatchOnly = watchOnlyEl.checked === true;
      const nextSettings = response.settings || {};
      const nextFeedMode = normalizeFeedMode(nextSettings.feedMode);
      const nextHistoryDays = normalizeHistoryDays(nextSettings.historyDays);
      const nextWatchOnly = nextSettings.watchOnly === true;
      configMutationController.observeCommitted(normalizeConfigSnapshot(nextSettings));
      feedModeSwitchController.observeCommittedMode(nextFeedMode);
      applyConfig({ ...nextSettings, configSyncState: response.syncState });
      if (nextSettings.openPositionMode === 'unread' ||
          nextFeedMode !== prevFeedMode ||
          nextHistoryDays !== prevHistoryDays ||
          nextWatchOnly !== prevWatchOnly) {
        clearScrollPosition();
      }
      flashMiniButtonLabel(importConfigBtn, '成功', '导入', 'success');
      const postImportStatus = response.syncError
        ? `配置已导入，但云同步失败：${response.syncError}`
        : (response.warning || '');
      loadHistory(nextFeedMode, { immediate: true })
        .then(() => {
          if (postImportStatus) showPopupStatus(postImportStatus);
        })
        .catch(() => showPopupStatus('配置已导入，但内容加载失败，请重试。'));
    } catch (_e) {
      flashMiniButtonLabel(importConfigBtn, '失败', '导入', 'fail');
      showPopupStatus('导入配置失败，请重试。');
    } finally {
      importConfigBtn.disabled = false;
    }
  });
}

document.getElementById('copyLogs').addEventListener('click', function() {
  const button = this;
  const log = window.__popupPerf && window.__popupPerf.snapshot ? window.__popupPerf.snapshot().join('\n') : '';
  const showLabel = label => {
    if (button._flashTimer) clearTimeout(button._flashTimer);
    button.textContent = label;
    button._flashTimer = setTimeout(() => {
      button._flashTimer = null;
      button.textContent = '拷贝';
    }, 1500);
  };
  Promise.resolve()
    .then(() => navigator.clipboard.writeText(log))
    .then(() => showLabel('成功'), () => {
      showLabel('失败');
      showPopupStatus('拷贝日志失败，请重试。');
    });
});


if (addWatchRuleBtn) {
  addWatchRuleBtn.addEventListener('click', async () => {
    const source = watchSourceEl.value.trim();
    const author = watchAuthorEl.value.trim();
    const keywords = splitWatchKeywords(watchKeywordsEl.value);
    if (!source && !author && keywords.length === 0) return;
    try {
      await enqueuePopupMutation(async () => {
        const { watchRules = [] } = await chrome.storage.local.get('watchRules');
        const { rules: nextRules, outcome, ruleId } = mergeWatchRuleInput(watchRules, { source, author, keywords });
        if (outcome === 'covered' || outcome === 'duplicate') {
          // Nothing to save: an enabled rule with the same source and author already covers this input.
          showPopupStatus(outcome === 'covered'
            ? '已有相同来源和作者、且不限关键词的规则，已覆盖这些关键词。'
            : '已有相同的特关规则。');
          return;
        }
        // Highlight the rule that absorbed the input (re-enabled or merged) instead of a
        // status message, which the storage-triggered reload would clear immediately.
        await saveWatchRules(nextRules, {
          scrollToEnd: outcome === 'added',
          movedRuleId: outcome === 'added' ? undefined : ruleId
        });
        if (outcome !== 'added') watchRulesList?.querySelector(`[data-rule-id="${CSS.escape(ruleId)}"]`)?.scrollIntoView?.({ block: 'nearest' });
        watchKeywordsEl.value = '';
      });
    } catch (_e) {
      showPopupStatus('保存特关规则失败，请重试。');
    }
  });
}

if (watchRulesList) {
  watchRulesList.addEventListener('scroll', updateWatchRulesScrollHint, { passive: true });
  watchRulesList.addEventListener('click', async (e) => {
    try {
      await enqueuePopupMutation(async () => {
        const keywordRemoveBtn = e.target.closest('.watch-keyword-remove');
        if (keywordRemoveBtn) {
          const card = keywordRemoveBtn.closest('.watch-rule-card');
          const ruleId = card?.dataset.ruleId;
          const keywordIndex = Number(keywordRemoveBtn.dataset.keywordIndex);
          if (!ruleId || !Number.isInteger(keywordIndex)) return;
          const { watchRules = [] } = await chrome.storage.local.get('watchRules');
          await saveWatchRules(removeWatchRuleKeyword(watchRules, ruleId, keywordIndex));
          return;
        }

        const button = e.target.closest('.watch-rule-btn');
        if (!button) return;
        const card = button.closest('.watch-rule-card');
        const ruleId = card?.dataset.ruleId;
        if (!ruleId) return;
        const { watchRules = [] } = await chrome.storage.local.get('watchRules');
        const rules = normalizeWatchRules(watchRules);
        const action = button.dataset.action;
        const nextRules = action === 'delete'
          ? rules.filter(rule => rule.id !== ruleId)
          : action === 'move-up'
            ? moveWatchRule(rules, ruleId, -1)
            : action === 'move-down'
              ? moveWatchRule(rules, ruleId, 1)
              : rules.map(rule => rule.id === ruleId ? { ...rule, enabled: !rule.enabled } : rule);
        const preservesFocus = action !== 'delete';
        const isMove = action === 'move-up' || action === 'move-down';
        await saveWatchRules(nextRules, {
          focusRuleId: preservesFocus ? ruleId : undefined,
          focusAction: preservesFocus ? action : undefined,
          movedRuleId: isMove ? ruleId : undefined
        });
      });
    } catch (_e) {
      showPopupStatus('更新特关规则失败，请重试。');
    }
  });
}

enabledEl.addEventListener('change', () => { void saveConfigWithStatus({ reloadHistory: false }).catch(() => {}); });
intervalEl.addEventListener('change', () => { void saveConfigWithStatus({ reloadHistory: false }).catch(() => {}); });
feedModeSwitchController = createFeedModeSwitchController({
  initialMode: normalizeFeedMode(readPopupMetaCache()?.feedMode || feedModeEl.value),
  normalizeFeedMode,
  setDisabled: disabled => { feedModeEl.disabled = disabled; },
  sendChange: feedMode => sendRuntimeMessageWithTimeout({ type: 'feedModeChanged', feedMode }, RUNTIME_NETWORK_MESSAGE_TIMEOUT_MS),
  loadProjection: loadHistory,
  readCommittedMode: async () => {
    const { feedMode } = await chrome.storage.local.get('feedMode');
    return feedMode;
  },
  getFailCount: async () => {
    const { failCount = 0 } = await chrome.storage.local.get('failCount');
    return failCount;
  },
  clearScrollPosition,
  rollback: async feedMode => {
    feedModeEl.value = feedMode;
  },
  onSuccess: async (failCount, context, feedMode) => {
    feedModeEl.value = feedMode;
    await context?.spinReady;
    endButtonLoading(pollBtn, 'feedMode', failCount === 0);
  },
  onFailure: async (context, error) => {
    await context?.spinReady;
    endButtonLoading(pollBtn, 'feedMode', false);
    showPopupStatus(formatFeedModeErrorMessage(error) || '切换内容源失败，已恢复原选择。');
  }
});

feedModeEl.addEventListener('change', async () => {
  const feedbackStartedAt = Date.now();
  const nextFeedMode = normalizeFeedMode(feedModeEl.value);
  const spinReady = beginButtonLoading(pollBtn, 'feedMode');
  await feedModeSwitchController.switchFeedMode(nextFeedMode, { startedAt: feedbackStartedAt, spinReady });
});
themeEl.addEventListener('change', () => { void saveConfigWithStatus({ notifyBackground: false, reloadHistory: false }).catch(() => {}); });
fontFamilyEl.addEventListener('change', () => {
  const preAnchor = virtualListState.active ? getVirtualScrollAnchorImpl() : null;
  void saveConfigWithStatus({ notifyBackground: false, reloadHistory: false }).catch(() => {});
  scheduleTypographyVirtualRefresh(preAnchor);
});
fontSizeEl.addEventListener('change', () => {
  const preAnchor = virtualListState.active ? getVirtualScrollAnchorImpl() : null;
  void saveConfigWithStatus({ notifyBackground: false, reloadHistory: false }).catch(() => {});
  scheduleTypographyVirtualRefresh(preAnchor);
});
openPositionModeEl.addEventListener('change', () => { void saveConfigWithStatus({ notifyBackground: false, reloadHistory: false }).catch(() => {}); });
historyDaysEl.addEventListener('change', () => {
  clearScrollPosition();
  void saveConfigWithStatus({ notifyBackground: false }).catch(() => {});
});
// 角标由后台监听 storage 中的 watchOnly 变化更新，无需额外通知。
watchOnlyEl.addEventListener('change', () => {
  clearScrollPosition();
  void saveConfigWithStatus({ notifyBackground: false }).catch(() => {});
});

historyList.addEventListener('scroll', event => {
  // Coalesce bursts of scroll events into one layout read per frame.
  pendingHistoryScrollTrusted = pendingHistoryScrollTrusted || event?.isTrusted === true;
  if (historyScrollFrameScheduled) return;
  historyScrollFrameScheduled = true;
  requestAnimationFrame(handleHistoryScrollFrame);
}, { passive: true });

function handleHistoryScrollFrame() {
  historyScrollFrameScheduled = false;
  const trusted = pendingHistoryScrollTrusted;
  pendingHistoryScrollTrusted = false;
  if (virtualListState.active) renderVirtualSlice(false);
  logPerf('scroll-event', {
    scrollTop: Math.round(historyList.scrollTop * 10) / 10,
    trusted,
    mode: normalizeOpenPositionMode(openPositionModeEl.value)
  });
  refreshUnreadNavigatorFromDom();
  updateHistoryScrollControls();
  const data = {
    feedMode: feedModeEl.value,
    historyDays: Number(historyDaysEl.value),
    watchOnly: watchOnlyEl.checked === true
  };
  scheduleScrollPositionWrite(data);
}

scrollToTopBtn.addEventListener('click', () => scrollHistoryTo(0));
scrollToBottomBtn.addEventListener('click', () => scrollHistoryToBottom());
jumpToUnreadBtn.addEventListener('click', jumpToUnread);

pollBtn.addEventListener('click', async () => {
  const pollStartedAt = performance.now();
  logPerf('poll-start', {
    feedMode: feedModeEl.value,
    watchOnly: watchOnlyEl.checked === true
  });
  // Save synchronously in case the popup closes before the request completes.
  writeScrollPosition({ feedMode: feedModeEl.value, historyDays: Number(historyDaysEl.value), watchOnly: watchOnlyEl.checked === true });
  const spinReady = beginButtonLoading(pollBtn, 'refresh');
  pollBtn.disabled = true;
  try {
    const response = await sendRuntimeMessageWithTimeout({ type: 'pollNow' }, RUNTIME_NETWORK_MESSAGE_TIMEOUT_MS);
    if (!response || response.ok === false) {
      const responseStatus = Number(response?.status);
      throw Object.assign(new Error(response?.error || 'manual poll failed'), {
        status: Number.isFinite(responseStatus) && responseStatus > 0 ? responseStatus : undefined,
        code: response?.code || '',
        requestId: response?.requestId || '',
        backoff: response?.backoff === true,
        partial: response?.partial === true,
        nextAllowedPollAt: response?.nextAllowedPollAt || ''
      });
    }
    const { failCount = 0 } = await chrome.storage.local.get('failCount');
    await loadHistory();
    // A skipped render may emit no scroll event; persist the current anchor explicitly.
    writeScrollPosition({ feedMode: feedModeEl.value, historyDays: Number(historyDaysEl.value), watchOnly: watchOnlyEl.checked === true });
    await spinReady;
    endButtonLoading(pollBtn, 'refresh', failCount === 0);
    logPerf('poll-end', {
      ok: true,
      durationMs: Number((performance.now() - pollStartedAt).toFixed(1)),
      failCount,
      feedMode: feedModeEl.value
    });
  } catch (e) {
    await spinReady;
    endButtonLoading(pollBtn, 'refresh', false);
    if (e?.partial === true) {
      await loadHistory(undefined, { immediate: true }).catch(() => {});
    }
    showPopupStatus(formatRefreshErrorMessage(e) || '刷新失败，请重试。');
    const diag = await chrome.storage.local.get(['failCount', 'nextAllowedPollAt', 'manualBackoffUntil', 'pollBackoffScope', 'lastCheck']).catch(() => ({}));
    logPerf('poll-end', {
      ok: false,
      durationMs: Number((performance.now() - pollStartedAt).toFixed(1)),
      error: String(e?.message || e || 'unknown error').slice(0, 300),
      status: Number.isFinite(e?.status) ? e.status : undefined,
      code: e?.code || undefined,
      requestId: e?.requestId || undefined,
      backoff: e?.backoff === true || undefined,
      partial: e?.partial === true || undefined,
      nextAllowedPollAt: e?.nextAllowedPollAt || diag.nextAllowedPollAt || undefined,
      autoBackoffUntil: diag.nextAllowedPollAt || undefined,
      manualBackoffUntil: diag.manualBackoffUntil || undefined,
      backoffScope: diag.pollBackoffScope || undefined,
      failCount: Number(diag.failCount || 0),
      lastCheck: diag.lastCheck || undefined,
      feedMode: feedModeEl.value
    });
  } finally {
    pollBtn.disabled = false;
  }
});

// Cold starts paint the skeleton; warm starts preview cached content while
// authoritative storage loads, without holding the popup on a loading state.
logPerf('init-start');
const popupInitializationController = createPopupInitializationController({
  getLoadVersion: historyLoadController.getVersion,
  getSwitchState: feedModeSwitchController.getState,
  normalizeFeedMode,
  readCommittedMode: async () => {
    const { feedMode } = await chrome.storage.local.get('feedMode');
    return feedMode;
  },
  readWarmCache: () => readWarmPopupCache(),
  readFullStorage: () => chrome.storage.local.get(POPUP_INITIAL_STORAGE_KEYS),
  onCacheResolved: cachedData => logPerf(cachedData ? 'cache-hit' : 'cache-miss'),
  applyCache: data => {
    applyConfig(data);
    feedModeSwitchController.observeCommittedMode(data.feedMode);
  },
  waitForPaint: waitForNextPaint,
  renderCache: data => {
    const beforeScrollTop = historyList.scrollTop;
    renderHistory(data, { applyInitialPosition: true, persistWatchPins: false, isPreviewCache: true });
    suppressScrollPersistenceForFrames();
    logPerf('scroll-render', { phase: 'cache', beforeScrollTop, afterScrollTop: historyList.scrollTop });
    logPerf('render-cache');
  },
  onStorageResolved: () => logPerf('storage-ready'),
  prepareStorage: (storageData, cachedData) => {
    const reconciled = reconcileCachedReadIds(storageData, cachedData);
    const data = reconciled.data;
    normalizeReadAllBeforeData(data);
    data.feedMode = normalizeFeedMode(data.feedMode);
    data.history = projectHistory(data.history || [], data.feedMode);
    return data;
  },
  applyStorage: data => {
    feedModeSwitchController.observeCommittedMode(data.feedMode);
    const acceptedConfig = configMutationController.observeCommitted(normalizeConfigSnapshot(data));
    if (acceptedConfig !== false) applyConfig(data);
    if (data.theme && data.theme !== normalizeTheme(data.theme)) {
      chrome.storage.local.set({ theme: 'dark' });
    }
    if (data.fontFamily && data.fontFamily !== normalizeFontFamily(data.fontFamily)) {
      chrome.storage.local.set({ fontFamily: 'system' });
    }
  },
  renderStorage: data => {
    const beforeScrollTop = historyList.scrollTop;
    const scrollAnchor = captureScrollAnchor(historyList);
    const effectiveAnchor = pendingTypographyAnchor || scrollAnchor;
    pendingTypographyAnchor = null;
    const shouldRestoreAnchor = !deferredInitialScrollRestore && Boolean(effectiveAnchor?.anchorKey || effectiveAnchor?.anchorUrl || scrollAnchor?.anchorKey || scrollAnchor?.anchorUrl);
    renderHistory(data, shouldRestoreAnchor
      ? { scrollAnchor: effectiveAnchor }
      : { applyInitialPosition: true });
    suppressScrollPersistenceForFrames();
    logPerf('scroll-render', {
      phase: 'storage',
      beforeScrollTop,
      afterScrollTop: historyList.scrollTop,
      anchor: getScrollDiagnostics(scrollAnchor || {})
    });
    logPerf('render-storage');
    cacheLoadedPopupData(data);
    markPopupSessionWarm();
  }
});
popupInitializationController.initialize()
  .catch(() => showPopupStatus('内容加载失败，请重试。'));
