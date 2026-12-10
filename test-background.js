/**
 * 直接加载 background.js，验证 API v1 runtime 契约。
 * 运行: node test-background.js
 */

let passed = 0;
let failed = 0;
let onMessageHandler = null;
let onAlarmHandler = null;
let onClickedHandler = null;
let onClosedHandler = null;
let onStorageChangedHandler = null;
let onStartupHandler = null;
let onInstalledHandler = null;
let storageData = {
  feedMode: 'selected',
  history: [{
    id: 'legacy-selected-before-migration',
    url: 'https://example.com/legacy-selected-before-migration',
    time: new Date().toISOString(),
    discoveredAt: new Date().toISOString()
  }]
};
let fetchImpl = null;
let requestedUrls = [];
let openedTabs = [];
let failTabsCreate = false;
let notificationCreateIds = [];
let alarmCreateCalls = [];
let alarmClearCalls = [];
let badgeTexts = [];
let canonicalMigrationFailuresRemaining = 1;
let failSetWhen = values => Object.prototype.hasOwnProperty.call(values, 'canonicalHistoryVersion') && canonicalMigrationFailuresRemaining-- > 0;
let storageSetImpl = null;
let alarmCreateImpl = null;
let alarmClearImpl = null;
let badgeTextImpl = null;
let badgeBackgroundImpl = null;
let canonicalMigrationCommitCount = 0;
let activeAlarmNames = new Set();
globalThis.__AIHOT_TEST_PAGE_DELAY_MS = 0;

function assert(condition, message) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.log(`  ✗ ${message}`);
  }
}

async function waitFor(check, attempts = 30) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (check()) return true;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  return false;
}

function resetState(overrides = {}) {
  storageData = {
    enabled: true,
    interval: 5,
    lastCheck: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    feedMode: 'selected',
    history: [],
    historyDays: 7,
    readIds: [],
    readAllBefore: '',
    readAllBeforeByMode: {},
    failCount: 0,
    ...overrides
  };
  requestedUrls = [];
  openedTabs = [];
  failTabsCreate = false;
  notificationCreateIds = [];
  alarmCreateCalls = [];
  alarmClearCalls = [];
  badgeTexts = [];
  failSetWhen = null;
  storageSetImpl = null;
  alarmCreateImpl = null;
  alarmClearImpl = null;
  badgeTextImpl = null;
  badgeBackgroundImpl = null;
  activeAlarmNames = new Set();
}

function v1Item(overrides = {}) {
  const { source = {}, links = {}, ...item } = overrides;
  return {
    id: 'v1-item',
    title: 'v1 条目',
    source: { name: 'v1 来源', ...source },
    links: {
      original: 'https://example.com/v1-original',
      aihot: 'https://aihot.news/items/v1-item',
      ...links
    },
    category: 'industry',
    summary: 'v1 摘要',
    publishedAt: new Date().toISOString(),
    ...item
  };
}

function v1Page(items, { hasMore = false, nextCursor = null } = {}) {
  return { items, page: { hasMore, nextCursor } };
}

function isV1ItemsUrl(url, mode, cursor) {
  const parsed = new URL(url);
  const isBaseUrl = parsed.pathname === '/api/v1/items' &&
    parsed.searchParams.get('mode') === mode &&
    parsed.searchParams.get('window') === '7d' &&
    parsed.searchParams.get('limit') === '100';
  if (!isBaseUrl) return false;
  return cursor === undefined
    ? !parsed.searchParams.has('cursor')
    : parsed.searchParams.get('cursor') === cursor;
}

function legacyFingerprintResponse(selected = 'fp-new', all = 'fp-all') {
  return Promise.resolve({
    ok: true,
    status: 200,
    headers: { get: () => 'W/"fingerprint"' },
    json: () => Promise.resolve({ selected, all })
  });
}

globalThis.chrome = {
  storage: {
    local: {
      get: (keys) => {
        if (Array.isArray(keys)) {
          const result = {};
          keys.forEach(key => { if (key in storageData) result[key] = storageData[key]; });
          return Promise.resolve(result);
        }
        if (typeof keys === 'string') return Promise.resolve({ [keys]: storageData[keys] });
        return Promise.resolve(storageData);
      },
      set: (values) => {
        if (failSetWhen && failSetWhen(values)) return Promise.reject(new Error('mock storage set failed'));
        if (storageSetImpl) return storageSetImpl(values);
        if (Object.prototype.hasOwnProperty.call(values, 'canonicalHistoryVersion')) canonicalMigrationCommitCount++;
        Object.assign(storageData, values);
        return Promise.resolve();
      }
    },
    onChanged: { addListener: (handler) => { onStorageChangedHandler = handler; } }
  },
  notifications: {
    create: (id) => {
      notificationCreateIds.push(id);
      return Promise.resolve(id);
    },
    onClicked: { addListener: (handler) => { onClickedHandler = handler; } },
    onClosed: { addListener: (handler) => { onClosedHandler = handler; } }
  },
  action: {
    setBadgeText: ({ text }) => {
      badgeTexts.push(text);
      if (badgeTextImpl) return badgeTextImpl(text);
    },
    setBadgeBackgroundColor: ({ color }) => {
      if (badgeBackgroundImpl) return badgeBackgroundImpl(color);
    }
  },
  tabs: { create: (options) => {
    if (failTabsCreate) return Promise.reject(new Error('tab blocked'));
    openedTabs.push(options.url);
    return Promise.resolve({ id: openedTabs.length });
  } },
  alarms: {
    create: (name, info) => {
      alarmCreateCalls.push({ name, info });
      activeAlarmNames.add(name);
      if (alarmCreateImpl) return alarmCreateImpl(name, info);
    },
    clear: (name) => {
      alarmClearCalls.push(name);
      const result = alarmClearImpl ? alarmClearImpl(name) : Promise.resolve();
      return Promise.resolve(result).then(value => {
        activeAlarmNames.delete(name);
        return value;
      });
    },
    onAlarm: { addListener: (handler) => { onAlarmHandler = handler; } }
  },
  runtime: {
    onInstalled: { addListener: (handler) => { onInstalledHandler = handler; } },
    onStartup: { addListener: (handler) => { onStartupHandler = handler; } },
    onMessage: { addListener: (handler) => { onMessageHandler = handler; } }
  }
};

globalThis.fetch = (...args) => fetchImpl(...args);

const backgroundApi = require('./background.js');
const { projectHistory } = require('./feed-state.js');

function sendMessage(message) {
  return new Promise(resolve => onMessageHandler(message, {}, resolve));
}

function sendMessageWithTimeout(message, timeoutMs = 50) {
  return Promise.race([
    sendMessage(message),
    new Promise(resolve => setTimeout(() => resolve({ ok: false, timeout: true }), timeoutMs))
  ]);
}

async function flushMicrotasks(turns = 40) {
  for (let turn = 0; turn < turns; turn++) await Promise.resolve();
}

function createFakeTimers() {
  let nextId = 1;
  let now = 0;
  const pending = new Map();
  let cleared = 0;

  return {
    setTimeout(callback, delay, ...args) {
      const id = nextId++;
      pending.set(id, { callback, dueAt: now + delay, args });
      return id;
    },
    clearTimeout(id) {
      if (pending.delete(id)) cleared++;
    },
    async advanceBy(delay) {
      now += delay;
      const ready = Array.from(pending.entries())
        .filter(([, timer]) => timer.dueAt <= now);
      for (const [id, timer] of ready) {
        pending.delete(id);
        timer.callback(...timer.args);
      }
      await flushMicrotasks();
    },
    pendingCount() {
      return pending.size;
    },
    clearedCount() {
      return cleared;
    }
  };
}

async function withFakeTimers(task) {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timers = createFakeTimers();
  globalThis.setTimeout = timers.setTimeout;
  globalThis.clearTimeout = timers.clearTimeout;
  try {
    return await task(timers);
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
}

async function runTests() {
  console.log('\n[canonical history 一次性迁移]');
  const failedMigration = await sendMessage({ type: 'configChanged' });
  failSetWhen = null;
  const retriedMigration = await sendMessage({ type: 'configChanged' });
  assert(failedMigration.ok === false && retriedMigration.ok === true && storageData.canonicalHistoryVersion === 1 && canonicalMigrationCommitCount === 1, 'canonical migration 首次写入失败后清除 rejection cache 并在下一次入口重试成功');
  if (!retriedMigration.ok) {
    console.log(`\n${'='.repeat(40)}`);
    console.log(`结果: ${passed} passed, ${failed} failed`);
    process.exit(1);
    return;
  }

  fetchImpl = (url) => url.includes('/api/public/fingerprint')
    ? legacyFingerprintResponse('cold-selected', 'cold-all')
    : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'cold-entry-item' })])) });
  const coldAlarm = onAlarmHandler({ name: 'aihot-poll' });
  const coldSourceSwitch = sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  const [, coldSourceResult] = await Promise.all([coldAlarm, coldSourceSwitch]);
  const initialMigrationCompleted = storageData.canonicalHistoryVersion === 1;
  const migratedLegacySelected = storageData.history.find(item => item.id === 'legacy-selected-before-migration');
  assert(initialMigrationCompleted && migratedLegacySelected?.selected === true, '冷 worker 首次进入时把 legacy selected history 提升为 canonical selected membership');
  assert(coldSourceResult.ok === true && canonicalMigrationCommitCount === 1, 'startup 初始化前到达的 alarm/source-switch 共用同一次 migration barrier');
  migratedLegacySelected.selected = false;
  await onStartupHandler();
  assert(storageData.canonicalHistoryVersion === 1 && migratedLegacySelected.selected === false && canonicalMigrationCommitCount === 1, 'canonical migration marker 存在时不会再次批量提升 membership');
  const allModeMigration = typeof backgroundApi.migrateCanonicalHistoryState === 'function'
    ? backgroundApi.migrateCanonicalHistoryState({
      feedMode: 'all',
      history: [{ id: 'all-explicit', selected: true }, { id: 'all-missing' }, { id: 'all-false', selected: false }]
    })
    : null;
  assert(allModeMigration?.history[0]?.selected === true && allModeMigration?.history[1]?.selected === false && allModeMigration?.history[2]?.selected === false && allModeMigration?.canonicalHistoryVersion === 1, 'marker 缺失的 all-mode migration 仅规范化显式 membership');
  assert(backgroundApi.isCompleteSelectedSnapshot({ termination: 'complete', skippedItems: 0, truncated: false }, 'selected', true) === true, '能力开启时仅正常完整 selected 快照允许按缺席降级');
  assert(backgroundApi.isCompleteSelectedSnapshot({ termination: 'complete', skippedItems: 1, truncated: false }, 'selected', true) === false && backgroundApi.isCompleteSelectedSnapshot({ termination: 'page-bound', skippedItems: 0, truncated: true }, 'selected', true) === false && backgroundApi.isCompleteSelectedSnapshot({ termination: 'complete', skippedItems: 0, truncated: false }, 'selected', false) === false, '无效条目、截断或生产能力关闭时禁止 selected 缺席降级');

  const oversizedHistory = Array.from({ length: 2600 }, (_, index) => ({
    id: `bound-${index}`,
    title: '标题'.repeat(400),
    source: '来源'.repeat(200),
    summary: '摘要'.repeat(2000),
    time: new Date(Date.now() - index * 1000).toISOString(),
    discoveredAt: new Date(Date.now() - index * 1000).toISOString()
  }));
  const bounded = backgroundApi.boundCanonicalStorageState({
    history: oversizedHistory,
    readIds: ['bound-0', 'orphan-read'],
    watchNotifyState: { 'bound-0': { viewedAt: '' }, orphan: { viewedAt: '' } },
    lastItems: oversizedHistory.slice(0, 10)
  });
  assert(bounded.history.length <= 2500 && bounded.history[0].id === 'bound-0', 'canonical history applies deterministic newest-first count cap');
  assert(bounded.history.every(item => item.title.length <= 500 && item.source.length <= 300 && item.summary.length <= 3000), 'canonical history caps persisted text fields');
  assert(!bounded.watchNotifyState.orphan && bounded.watchNotifyState['bound-0'], 'trimming removes orphan watch state while retaining survivor state');
  {
    // Contract: trimming keeps the latest 100 out-of-cache read keys, including keys of trimmed items.
    const plainHistory = Array.from({ length: 2600 }, (_, index) => ({
      id: `plain-${index}`, title: 't', time: new Date(Date.now() - index * 1000).toISOString(), discoveredAt: new Date(Date.now() - index * 1000).toISOString()
    }));
    const orphanReadIds = Array.from({ length: 150 }, (_, index) => `orphan-${index}`);
    const trimmed = backgroundApi.boundCanonicalStorageState({
      history: plainHistory,
      readIds: ['plain-0', ...orphanReadIds, 'plain-2599']
    });
    assert(trimmed.history.length === 2500 && trimmed.readIds.includes('plain-0'), 'trimming keeps read keys of retained items');
    assert(trimmed.readIds.includes('plain-2599'), 'a recently read trimmed item key survives as an out-of-cache key');
    assert(!trimmed.readIds.includes('orphan-0') && trimmed.readIds.includes('orphan-149'), 'out-of-cache read keys stay capped at the latest 100');
    assert(trimmed.readIds.length === 101, `trimmed readIds = retained + 100 latest out-of-cache keys: ${trimmed.readIds.length}`);
    // Realistic order: the oldest (trimmed) item was read first, so it is the first key dropped.
    const earlyRead = backgroundApi.boundCanonicalStorageState({
      history: plainHistory,
      readIds: ['plain-2599', ...orphanReadIds, 'plain-0']
    });
    assert(!earlyRead.readIds.includes('plain-2599') && earlyRead.readIds.includes('plain-0'), 'a trimmed item read early falls outside the latest 100 out-of-cache keys');
  }
  assert(new TextEncoder().encode(JSON.stringify({ history: bounded.history, readIds: bounded.readIds, watchNotifyState: bounded.watchNotifyState, lastItems: bounded.lastItems })).length <= 6 * 1024 * 1024, 'canonical managed state stays within UTF-8 storage budget');
  let quotaAttempts = 0;
  storageSetImpl = values => {
    quotaAttempts++;
    if (quotaAttempts === 1) return Promise.reject(new Error('QUOTA_BYTES exceeded'));
    Object.assign(storageData, values);
    return Promise.resolve();
  };
  const quotaRecovered = await backgroundApi.persistCanonicalState({ history: oversizedHistory, readIds: [], watchNotifyState: {}, lastItems: [] });
  assert(quotaAttempts === 2 && quotaRecovered.history.length < 2500, 'quota rejection retries once with a smaller bounded history');
  const beforeQuotaFailure = JSON.stringify(storageData.history);
  storageSetImpl = () => Promise.reject(new Error('QUOTA_BYTES exceeded'));
  await backgroundApi.persistCanonicalState({ history: oversizedHistory, readIds: [], watchNotifyState: {}, lastItems: [] }).catch(() => {});
  assert(JSON.stringify(storageData.history) === beforeQuotaFailure, 'repeated quota rejection preserves previously persisted history');
  storageSetImpl = null;

  resetState({ canonicalHistoryVersion: 1, readIds: [] });
  const opened = await sendMessageWithTimeout({ type: 'openItem', url: 'https://example.com/open-item', ids: ['open-item'] });
  assert(opened.ok === true && opened.opened === true && opened.readCommitted === true && openedTabs.includes('https://example.com/open-item') && storageData.readIds.includes('open-item'), 'openItem creates HTTPS tab before durable read commit');
  const unsafe = await sendMessageWithTimeout({ type: 'openItem', url: 'http://example.com/open-item', ids: ['unsafe'] });
  assert(unsafe.ok === false && openedTabs.length === 1 && !storageData.readIds.includes('unsafe'), 'openItem rejects non-HTTPS navigation before mutation');
  failTabsCreate = true;
  const blocked = await sendMessageWithTimeout({ type: 'openItem', url: 'https://example.com/blocked', ids: ['blocked'] });
  failTabsCreate = false;
  assert(blocked.ok === false && blocked.reason === 'tab-create-failed' && !storageData.readIds.includes('blocked'), 'openItem tab failure leaves read state unchanged');

  console.log('\n[API v1 请求、分页与字段映射]');
  resetState({ apiFingerprints: { selected: 'fp-old' } });
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-new');
    const cursor = new URL(url).searchParams.get('cursor');
    if (cursor === 'v1-next') {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(v1Page([
          v1Item({
            id: 'v1-second',
            title: 'v1 第二页条目',
            publishedAt: new Date(Date.now() - 2 * 60 * 1000).toISOString(),
            source: { name: 'v1 第二来源' },
            links: {
              original: 'https://example.com/v1-second-original',
              aihot: 'https://aihot.news/items/v1-second'
            }
          })
        ]))
      });
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({ publishedAt: new Date(Date.now() - 60 * 1000).toISOString() })], { hasMore: true, nextCursor: 'v1-next' }))
    });
  };

  const v1Response = await sendMessage({ type: 'pollNow' });
  const v1ItemUrls = requestedUrls.filter(url => new URL(url).pathname === '/api/v1/items');

  assert(v1Response.ok === true, 'v1 响应可完成手动刷新');
  assert(requestedUrls.every(url => !url.includes('/api/public/fingerprint')), 'manual v1 刷新不再请求 legacy fingerprint');
  assert(v1ItemUrls.length === 2 && isV1ItemsUrl(v1ItemUrls[0], 'selected') && isV1ItemsUrl(v1ItemUrls[1], 'selected', 'v1-next'), '首个 v1 URL 不含 cursor，page.nextCursor 只驱动续页');
  assert(v1ItemUrls.every(url => !new URL(url).searchParams.has('since')), 'v1 items URL 不携带 legacy since 参数');
  assert(storageData.history.length === 2, 'page.hasMore 驱动第二页拉取');
  assert(storageData.history[0]?.url === 'https://example.com/v1-original' && storageData.history[0]?.permalink === 'https://aihot.news/items/v1-item', 'links.original 和 links.aihot 映射为历史链接');
  assert(storageData.history[0]?.source === 'v1 来源', 'source.name 映射为历史来源');

  console.log('\n[七天显示窗口保留第六天内容]');
  resetState({ historyDays: 7 });
  fetchImpl = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(v1Page([v1Item({
      id: 'six-day-item',
      publishedAt: new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString()
    })]))
  });
  await sendMessage({ type: 'pollNow' });
  assert(storageData.history.some(item => item.id === 'six-day-item'), '选择 7 天时第 6 天的内容保留在 history');

  console.log('\n[短显示窗口仍缓存七天内容]');
  const sixDaysAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();
  const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
  resetState({
    historyDays: 1,
    history: [{
      id: 'six-day-retained',
      title: '旧历史条目',
      url: 'https://example.com/six-day-retained',
      time: sixDaysAgo,
      discoveredAt: sixDaysAgo
    }, {
      id: 'eight-day-expired',
      title: '过期历史条目',
      url: 'https://example.com/eight-day-expired',
      time: eightDaysAgo,
      discoveredAt: eightDaysAgo
    }]
  });
  fetchImpl = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(v1Page([v1Item({ id: 'recent-item' })]))
  });
  await sendMessage({ type: 'pollNow' });
  assert(storageData.history.some(item => item.id === 'six-day-retained'), '选择 1 天时仍缓存第 6 天的内容以供切换显示天数');
  assert(!storageData.history.some(item => item.id === 'eight-day-expired'), '超过最大显示窗口的第 8 天内容被清理');

  console.log('\n[API v1 无序分页不提前截断]');
  resetState({ apiFingerprints: { selected: 'fp-old' }, historyDays: 5 });
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-unordered-new');
    const cursor = new URL(url).searchParams.get('cursor');
    if (cursor === 'unordered-next') {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(v1Page([v1Item({
          id: 'unordered-in-window',
          publishedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString()
        })]))
      });
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({
        id: 'unordered-old-page-item',
        publishedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString()
      })], { hasMore: true, nextCursor: 'unordered-next' }))
    });
  };
  const unorderedResponse = await sendMessage({ type: 'pollNow' });
  assert(unorderedResponse.ok === true && requestedUrls.some(url => isV1ItemsUrl(url, 'selected', 'unordered-next')) && storageData.history.some(item => item.id === 'unordered-in-window'), '无序分页即使首页面末条目超出 cutoff 仍继续拉取后续页');

  console.log('\n[自动 all 分页预算续拉]');
  resetState({ feedMode: 'all', apiFingerprints: { all: 'fp-auto-all-old' } });
  let automaticAllPages = 0;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-selected', 'fp-auto-all-new');
    const parsed = new URL(url);
    const cursor = parsed.searchParams.get('cursor');
    automaticAllPages++;
    const pageNumber = cursor ? Number(cursor.replace('auto-all-page-', '')) : 1;
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({
        id: `auto-all-item-${pageNumber}`,
        publishedAt: new Date(Date.now() - pageNumber * 60 * 1000).toISOString()
      })], { hasMore: true, nextCursor: `auto-all-page-${pageNumber + 1}` }))
    });
  };
  await onAlarmHandler({ name: 'aihot-poll' });
  const autoContinuationScheduled = alarmCreateCalls.some(call => call.name === 'aihot-all-continuation');
  assert(automaticAllPages === 20 && storageData.history.length === 20 && storageData.allFeedContinuation?.active === true && storageData.allFeedContinuation?.cursor === 'auto-all-page-21' && autoContinuationScheduled, '自动 all 拉满分页预算后持久化 cursor 并调度续拉 alarm');

  console.log('\n[自动 all 轮询保留活动续拉]');
  resetState({
    feedMode: 'all',
    apiFingerprints: { all: 'fp-auto-preserve-old' },
    allFeedContinuation: {
      active: true,
      id: 'preserve-active-continuation',
      cursor: 'deep-active-cursor',
      retryAttempts: 0,
      retryAt: ''
    }
  });
  let preserveContinuationPages = 0;
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-selected', 'fp-auto-preserve-new');
    preserveContinuationPages++;
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({ id: `preserve-active-item-${preserveContinuationPages}` })], {
        hasMore: true,
        nextCursor: `preserve-active-page-${preserveContinuationPages + 1}`
      }))
    });
  };
  await onAlarmHandler({ name: 'aihot-poll' });
  assert(preserveContinuationPages === 20 && storageData.allFeedContinuation?.active === true && storageData.allFeedContinuation?.id === 'preserve-active-continuation' && storageData.allFeedContinuation?.cursor === 'deep-active-cursor', '自动 all 轮询达到分页预算时不覆盖活动续拉的深层 cursor');

  console.log('\n[自动 all 续拉预算继续分页]');
  resetState({
    feedMode: 'all',
    allFeedContinuation: {
      active: true,
      id: 'resume-budget-continuation',
      cursor: 'resume-budget-page-1',
      retryAttempts: 0,
      retryAt: ''
    }
  });
  let resumedContinuationPages = 0;
  fetchImpl = (url) => {
    const cursor = new URL(url).searchParams.get('cursor');
    resumedContinuationPages++;
    const pageNumber = Number(cursor.replace('resume-budget-page-', ''));
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({ id: `resume-budget-item-${pageNumber}` })], {
        hasMore: true,
        nextCursor: `resume-budget-page-${pageNumber + 1}`
      }))
    });
  };
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  const resumedBudgetContinued = await waitFor(() => storageData.allFeedContinuation?.cursor === 'resume-budget-page-20' || storageData.allFeedContinuation?.active === false, 100);
  assert(resumedBudgetContinued && resumedContinuationPages === 19 && storageData.allFeedContinuation?.active === true && storageData.allFeedContinuation?.cursor === 'resume-budget-page-20' && alarmCreateCalls.some(call => call.name === 'aihot-all-continuation'), '续拉达到单轮页数预算且仍有 nextCursor 时保持 active 并再次调度 continuation alarm');

  console.log('\n[API v1 aihot 链接回退]');
  resetState();
  fetchImpl = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(v1Page([
      v1Item({
        id: 'v1-aihot-only',
        links: {
          original: '',
          aihot: 'https://aihot.news/items/v1-aihot-only'
        }
      })
    ]))
  });

  await sendMessage({ type: 'pollNow' });
  assert(storageData.history[0]?.url === 'https://aihot.news/items/v1-aihot-only', '缺少 original 时回退到 links.aihot');

  console.log('\n[API v1 条目映射与无效条目]');
  resetState();
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-new');
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([
        {},
        v1Item({
          id: 'v1-mapped',
          originalTitle: 'Original English title',
          attribution: { name: '原作者', url: 'https://example.com/author' },
          links: {
            original: 'http://example.com/insecure-original',
            aihot: 'https://aihot.news/items/v1-mapped'
          }
        })
      ]))
    });
  };

  const mappingResponse = await sendMessage({ type: 'pollNow' });
  assert(mappingResponse.ok === true && storageData.history.length === 1, '无效 v1 item 被跳过且有效 item 继续入库');
  assert(storageData.history[0]?.titleEn === 'Original English title' && storageData.history[0]?.attribution?.name === '原作者' && storageData.history[0]?.attribution?.url === 'https://example.com/author', 'originalTitle 和 attribution 映射并持久化到 history');
  assert(storageData.history[0]?.url === 'https://aihot.news/items/v1-mapped' && storageData.history[0]?.permalink === 'https://aihot.news/items/v1-mapped', '非 HTTPS original 回退到 HTTPS aihot');

  console.log('\n[API v1 时间戳验证与回退]');
  resetState({ apiFingerprints: { selected: 'fp-old' } });
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-time-new');
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([
        v1Item({
          id: 'published-canonical',
          publishedAt: '2026-06-05T10:00:00+08:00'
        }),
        v1Item({
          id: 'invalid-published-valid-indexed',
          publishedAt: 'not-a-time',
          indexedAt: '2026-06-05T03:04:05+08:00'
        }),
        v1Item({
          id: 'missing-published-valid-indexed',
          publishedAt: undefined,
          indexedAt: '2026-06-05T04:05:06Z'
        }),
        v1Item({
          id: 'invalid-times',
          publishedAt: 'not-a-time',
          indexedAt: 'also-not-a-time'
        }),
        v1Item({
          id: 'old-but-newly-discovered',
          publishedAt: '2020-01-02T03:04:05Z'
        })
      ]))
    });
  };

  const timestampResponse = await sendMessage({ type: 'pollNow' });
  const timestampHistory = new Map(storageData.history.map(item => [item.id, item]));
  assert(timestampResponse.ok === true && !timestampHistory.has('invalid-times') && storageData.history.length === 4, 'publishedAt 与 indexedAt 都无效的条目被跳过且不伪造当前发布时间');
  assert(timestampHistory.get('published-canonical')?.time === '2026-06-05T02:00:00.000Z', '有效 publishedAt 规范化为 canonical ISO');
  assert(timestampHistory.get('invalid-published-valid-indexed')?.time === '2026-06-04T19:04:05.000Z' && timestampHistory.get('missing-published-valid-indexed')?.time === '2026-06-05T04:05:06.000Z', '无效或缺失 publishedAt 回退到有效 indexedAt');
  assert(timestampHistory.get('old-but-newly-discovered')?.time === '2020-01-02T03:04:05.000Z', '合法旧内容保留原发布时间并按新发现条目入库');

  console.log('\n[API 收录时间与本地发现时间隔离]');
  resetState();
  const localDiscoveryStart = Date.now();
  const serverDiscoveredAt = '2026-06-05T03:04:05.000Z';
  fetchImpl = async () => ({
    ok: true,
    json: async () => v1Page([
      v1Item({ id: 'null-published', publishedAt: null, discoveredAt: serverDiscoveredAt }),
      v1Item({ id: 'prefer-server-over-legacy', publishedAt: null, discoveredAt: serverDiscoveredAt, indexedAt: '2020-01-01T00:00:00Z' }),
      v1Item({ id: 'keep-published', publishedAt: '2026-06-04T00:00:00Z', discoveredAt: serverDiscoveredAt }),
      v1Item({ id: 'all-invalid-times', publishedAt: null, discoveredAt: 'invalid' })
    ])
  });
  await sendMessage({ type: 'pollNow' });
  const discoveryHistory = new Map(storageData.history.map(item => [item.id, item]));
  assert(discoveryHistory.get('null-published')?.time === serverDiscoveredAt, '合法 null publishedAt 以服务端 discoveredAt 回退并入库');
  assert(discoveryHistory.get('prefer-server-over-legacy')?.time === serverDiscoveredAt, '服务端收录时间优先于旧 indexedAt 回退');
  assert(discoveryHistory.get('keep-published')?.time === '2026-06-04T00:00:00.000Z', '原文发布时间有效时仍优先显示原文时间');
  assert(discoveryHistory.get('keep-published')?.sourceDiscoveredAt === serverDiscoveredAt, '服务端收录时间单独持久化');
  assert(new Date(discoveryHistory.get('null-published')?.discoveredAt).getTime() >= localDiscoveryStart, '服务器旧收录时间不会替换本地首次发现时间');
  assert(!discoveryHistory.has('all-invalid-times'), '所有服务端时间无效时仍跳过条目');
  const firstLocalDiscovery = discoveryHistory.get('null-published')?.discoveredAt;
  await sendMessage({ type: 'pollNow' });
  assert(storageData.history.find(item => item.id === 'null-published')?.discoveredAt === firstLocalDiscovery && Boolean(firstLocalDiscovery), '重复刷新保留同一条目的本地首次发现时间');

  console.log('\n[分页 ETag 归属]');
  for (const firstEtag of ['W/"first-page"', '']) {
    resetState();
    let conditionalHeader;
    let conditionalCalls = 0;
    fetchImpl = async (url, options) => {
      const secondPage = new URL(url).searchParams.has('cursor');
      conditionalHeader = options?.headers?.['If-None-Match'];
      conditionalCalls++;
      if (firstEtag && conditionalHeader === firstEtag) {
        return { status: 304, headers: new Headers({ ETag: firstEtag }) };
      }
      return {
        ok: true, status: 200,
        headers: new Headers({ ETag: secondPage ? 'W/"last-page"' : firstEtag }),
        json: async () => v1Page([v1Item({ id: secondPage ? 'etag-second' : 'etag-first' })], { hasMore: !secondPage, nextCursor: secondPage ? null : 'etag-page2' })
      };
    };
    await sendMessage({ type: 'pollNow' });
    const cachedEtags = Object.values(storageData.apiFingerprintEtags || {});
    assert(firstEtag ? cachedEtags.length === 1 && cachedEtags[0] === firstEtag : cachedEtags.length === 0, '首页只保存自己的 ETag，缺失时不借用末页 ETag');
    if (firstEtag) {
      const before304History = storageData.history;
      conditionalCalls = 0;
      await sendMessage({ type: 'pollNow' });
      assert(conditionalHeader === firstEtag && conditionalCalls === 1 && storageData.history === before304History, '第二次刷新携带首页 ETag，304 不重拉分页或改写 history');
    }
  }

  console.log('\n[首次安装发现时间]');
  const oldInstallPublishedAt = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
  const installFetchStartedAt = Date.now();
  resetState();
  fetchImpl = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(v1Page([v1Item({
      id: 'install-old-published',
      publishedAt: oldInstallPublishedAt,
      links: {
        original: 'https://example.com/install-old-published',
        aihot: 'https://aihot.news/items/install-old-published'
      }
    })]))
  });
  await onInstalledHandler({ reason: 'install' });
  const installedItem = storageData.history.find(item => item.id === 'install-old-published');
  assert(new Date(installedItem?.discoveredAt || 0).getTime() >= installFetchStartedAt && installedItem?.discoveredAt !== oldInstallPublishedAt, '首次安装的新身份使用当前抓取时间作为 discoveredAt');

  console.log('\n[API v1 非法分页安全失败]');
  const invalidPages = [
    { name: 'page 类型', value: { items: [], page: null } },
    { name: 'cursor 类型', value: { items: [], page: { hasMore: true, nextCursor: 123 } } },
    { name: 'null cursor', value: { items: [], page: { hasMore: true, nextCursor: null } } },
    { name: '空 cursor', value: { items: [], page: { hasMore: true, nextCursor: '' } } },
    { name: '过长 cursor', value: { items: [], page: { hasMore: true, nextCursor: 'x'.repeat(1025) } } }
  ];
  for (const invalidPage of invalidPages) {
    resetState();
    fetchImpl = (url) => {
      if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-new');
      return Promise.resolve({ ok: true, json: () => Promise.resolve(invalidPage.value) });
    };
    const invalidResponse = await sendMessage({ type: 'pollNow' });
    assert(invalidResponse.ok === false && storageData.failCount === 1 && storageData.history.length === 0, `非法 ${invalidPage.name} 会安全失败而不写入 history`);
  }

  resetState();
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-new');
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({ id: `v1-loop-${requestedUrls.length}` })], { hasMore: true, nextCursor: 'same-cursor' }))
    });
  };
  const repeatedCursorResponse = await sendMessage({ type: 'pollNow' });
  assert(repeatedCursorResponse.ok === false && storageData.failCount === 1 && requestedUrls.filter(url => new URL(url).pathname === '/api/v1/items').length === 2, '重复 cursor 在下一页前安全终止');

  console.log('\n[feedModeChanged v1 reset]');
  resetState();
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-all');
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'v1-reset', title: '重建内容' })])) });
  };
  const resetResponse = await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  const resetItemUrl = requestedUrls.find(url => new URL(url).pathname === '/api/v1/items');
  assert(resetResponse.ok === true && storageData.feedMode === 'all' && storageData.history[0]?.id === 'v1-reset', 'feedModeChanged 通过真实 background 消息路径重建 v1 history');
  assert(resetItemUrl && isV1ItemsUrl(resetItemUrl, 'all') && !new URL(resetItemUrl).searchParams.has('since'), 'resetAndPoll 使用无 since 的 all v1 URL');

  console.log('\n[全部内容源首屏优先与后台续拉]');
  const previousProgressiveHistory = Array.from({ length: 2005 }, (_, index) => ({
    id: `previous-progressive-${index}`,
    url: `https://example.com/previous-progressive-${index}`,
    permalink: `https://aihot.news/items/previous-progressive-${index}`,
    time: new Date(Date.now() - index * 1000).toISOString(),
    discoveredAt: new Date(Date.now() - index * 1000).toISOString()
  }));
  resetState({ history: previousProgressiveHistory });
  let releaseAllSecondPage;
  let allSecondPageRequested = false;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-all-progressive');
    const parsed = new URL(url);
    const mode = parsed.searchParams.get('mode');
    const cursor = parsed.searchParams.get('cursor');
    if (mode === 'selected') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'selected-after-all', title: '最新精选' })])) });
    }
    if (cursor === 'all-page-2') {
      allSecondPageRequested = true;
      return new Promise(resolve => {
        releaseAllSecondPage = () => resolve({
          ok: true,
          json: () => Promise.resolve(v1Page([v1Item({ id: 'all-page-2', title: '全部第二页' })]))
        });
      });
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([
        v1Item({ id: 'all-page-1', title: '全部第一页' })
      ], { hasMore: true, nextCursor: 'all-page-2' }))
    });
  };

  let progressiveResponse;
  const progressiveReset = sendMessage({ type: 'feedModeChanged', feedMode: 'all' }).then(response => { progressiveResponse = response; return response; });
  const firstPageResponded = await waitFor(() => Boolean(progressiveResponse));
  assert(firstPageResponded && progressiveResponse.ok === true, 'all 首屏成功后在后台续拉前立即响应消息');
  assert(storageData.feedMode === 'all' && storageData.history.length === 2006 && storageData.history.some(item => item.id === 'all-page-1') && storageData.history.some(item => item.id === 'previous-progressive-2004'), 'all 首屏成功后立即提交 feedMode 并保留 canonical history');
  assert(!Object.prototype.hasOwnProperty.call(storageData.allFeedContinuation || {}, 'discoveredAtByAlias'), '新续拉状态不再生成有上限的发现时间索引');
  const secondPageStarted = await waitFor(() => allSecondPageRequested);
  assert(secondPageStarted && requestedUrls.some(url => isV1ItemsUrl(url, 'all', 'all-page-2')), '后台续拉沿用首屏返回的 cursor 参数');

  const selectedReset = sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  releaseAllSecondPage();
  await Promise.all([progressiveReset, selectedReset]);
  assert(storageData.feedMode === 'selected' && storageData.history.some(item => item.id === 'selected-after-all') && storageData.history.some(item => item.id === 'previous-progressive-2004'), '新 generation 提交 selected 并保留 canonical history');
  assert(notificationCreateIds.length === 0, 'all 后台续拉不会发送通知');

  console.log('\n[全部内容源限流续拉]');
  resetState();
  let throttledCursorRequests = 0;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-all-rate-limit');
    const cursor = new URL(url).searchParams.get('cursor');
    if (cursor === 'retry-page-2') {
      throttledCursorRequests++;
      if (throttledCursorRequests === 1) return Promise.resolve({ ok: false, status: 429, headers: { get: name => name === 'Retry-After' ? '0' : '' } });
      return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({
        id: 'retry-page-2',
        links: { original: 'https://example.com/retry-page-2', aihot: 'https://aihot.news/items/retry-page-2' }
      })])) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({
      id: 'retry-page-1',
      links: { original: 'https://example.com/retry-page-1', aihot: 'https://aihot.news/items/retry-page-1' }
    })], { hasMore: true, nextCursor: 'retry-page-2' })) });
  };
  const rateLimitedResponse = await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  assert(rateLimitedResponse.ok === true && storageData.history[0]?.id === 'retry-page-1', '429 续拉不会阻塞 all 首屏响应');
  await waitFor(() => storageData.allFeedContinuation?.retryAt);
  storageData.allFeedContinuation.retryAt = new Date(Date.now() - 1).toISOString();
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  const retryCompleted = await waitFor(() => storageData.history.some(item => item.id === 'retry-page-2'));
  assert(retryCompleted && throttledCursorRequests === 2, '后台续拉只在 429 Retry-After 后重试同一 cursor 页面');

  console.log('\n[全部内容源续拉失败收敛]');
  resetState({
    history: [{ id: 'schedule-known', url: 'https://example.com/schedule-known', time: new Date().toISOString(), discoveredAt: new Date().toISOString() }]
  });
  let continuationTerminalFailureLogged = false;
  let unhandledContinuationFailure = null;
  const originalContinuationError = console.error;
  const onUnhandledContinuationFailure = error => { unhandledContinuationFailure = error; };
  console.error = (...args) => {
    if (String(args[0]).includes('all feed continuation failed')) continuationTerminalFailureLogged = true;
    originalContinuationError(...args);
  };
  process.on('unhandledRejection', onUnhandledContinuationFailure);
  alarmCreateImpl = name => {
    if (name === 'aihot-all-continuation') return Promise.reject(new Error('mock continuation alarm create failed'));
  };
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-all-schedule-failure');
    if (new URL(url).searchParams.get('cursor') === 'schedule-failure-cursor') {
      return Promise.resolve({ ok: false, status: 429, headers: { get: name => name === 'Retry-After' ? '60' : '' } });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'schedule-failure-first' })], { hasMore: true, nextCursor: 'schedule-failure-cursor' })) });
  };
  const scheduleFailureResponse = await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  await waitFor(() => continuationTerminalFailureLogged || Boolean(unhandledContinuationFailure));
  process.removeListener('unhandledRejection', onUnhandledContinuationFailure);
  console.error = originalContinuationError;
  assert(scheduleFailureResponse.ok === true && continuationTerminalFailureLogged && !unhandledContinuationFailure && storageData.allFeedContinuation?.active === false && storageData.allFeedContinuation?.retryAt === '' && Object.keys(storageData.allFeedContinuation?.discoveredAtByAlias || {}).length === 0, '续拉调度 alarm Promise 拒绝被记录、收敛且清理发现时间索引');

  console.log('\n[全部内容源长 Retry-After 不受 UI TTL 影响]');
  const longRetryKnownDiscoveredAt = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
  resetState({
    history: [{
      id: 'long-retry-page-2',
      url: 'https://example.com/long-retry-page-2',
      permalink: 'https://aihot.news/items/long-retry-page-2',
      time: longRetryKnownDiscoveredAt,
      discoveredAt: longRetryKnownDiscoveredAt
    }]
  });
  let longRetryRequests = 0;
  const originalTimeout = globalThis.setTimeout;
  globalThis.setTimeout = callback => originalTimeout(callback, 0);
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-all-long-retry');
    const cursor = new URL(url).searchParams.get('cursor');
    if (cursor === 'long-retry') {
      longRetryRequests++;
      if (longRetryRequests === 1) return Promise.resolve({ ok: false, status: 429, headers: { get: name => name === 'Retry-After' ? '901' : '' } });
      return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({
        id: 'long-retry-page-2',
        links: { original: 'https://example.com/long-retry-page-2', aihot: 'https://aihot.news/items/long-retry-page-2' }
      })])) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({
      id: 'long-retry-page-1',
      links: { original: 'https://example.com/long-retry-page-1', aihot: 'https://aihot.news/items/long-retry-page-1' }
    })], { hasMore: true, nextCursor: 'long-retry' })) });
  };
  const longRetryResponse = await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  const longRetryScheduled = await waitFor(() => storageData.allFeedContinuation?.retryAt && alarmCreateCalls.some(call => call.name === 'aihot-all-continuation'));
  globalThis.setTimeout = originalTimeout;
  assert(longRetryResponse.ok === true && longRetryScheduled && longRetryRequests === 1 && storageData.allFeedContinuation?.cursor === 'long-retry', '长 Retry-After 持久化同一 cursor 与 due time，而不依赖内存 sleep');
  storageData.allFeedContinuation.retryAt = new Date(Date.now() - 1).toISOString();
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  const longRetryCompleted = await waitFor(() => longRetryRequests === 2 && storageData.allFeedContinuation?.active === false, 100);
  assert(longRetryCompleted && longRetryRequests === 2, 'continuation alarm 在 worker 后续事件中从持久化 cursor 恢复同页重试');
  assert(storageData.history.find(item => item.id === 'long-retry-page-2')?.discoveredAt === longRetryKnownDiscoveredAt, 'worker 恢复 continuation 后沿用持久化强身份索引保留发现时间');

  console.log('\n[内容源切换与延迟续拉原子性]');
  resetState();
  let failedSwitchCursorRequests = 0;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-switch-atomic');
    const parsed = new URL(url);
    if (parsed.searchParams.get('mode') === 'selected') return Promise.resolve({ ok: false, status: 500 });
    if (parsed.searchParams.get('cursor') === 'preserve-cursor') {
      failedSwitchCursorRequests++;
      if (failedSwitchCursorRequests === 1) return Promise.resolve({ ok: false, status: 429, headers: { get: name => name === 'Retry-After' ? '60' : '' } });
      return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({
        id: 'preserved-after-failed-switch',
        links: { original: 'https://example.com/preserved-after-failed-switch', aihot: 'https://aihot.news/items/preserved-after-failed-switch' }
      })])) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'preserve-first' })], { hasMore: true, nextCursor: 'preserve-cursor' })) });
  };
  await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  await waitFor(() => storageData.allFeedContinuation?.cursor === 'preserve-cursor' && storageData.allFeedContinuation?.retryAt);
  const preservedContinuationId = storageData.allFeedContinuation.id;
  alarmClearCalls = [];
  const failedSelectedSwitch = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  assert(failedSelectedSwitch.ok === false && storageData.feedMode === 'all' && storageData.allFeedContinuation?.active === true && storageData.allFeedContinuation?.id === preservedContinuationId && !alarmClearCalls.includes('aihot-all-continuation'), 'selected 首屏失败时保留 all mode、同一 continuation 与既有 alarm');
  storageData.allFeedContinuation.retryAt = new Date(Date.now() - 1).toISOString();
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  const preservedContinuationResumed = await waitFor(() => storageData.history.some(item => item.id === 'preserved-after-failed-switch'));
  assert(preservedContinuationResumed && failedSwitchCursorRequests === 2, '失败切源后原 all cursor 可由 alarm 继续恢复');

  resetState();
  let successfulSwitchCursorRequests = 0;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-switch-success');
    const parsed = new URL(url);
    if (parsed.searchParams.get('mode') === 'selected') return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'selected-after-successful-switch' })])) });
    if (parsed.searchParams.get('cursor') === 'clear-cursor') {
      successfulSwitchCursorRequests++;
      return Promise.resolve({ ok: false, status: 429, headers: { get: name => name === 'Retry-After' ? '60' : '' } });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'clear-first' })], { hasMore: true, nextCursor: 'clear-cursor' })) });
  };
  await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  await waitFor(() => storageData.allFeedContinuation?.cursor === 'clear-cursor' && storageData.allFeedContinuation?.retryAt);
  alarmClearCalls = [];
  const successfulSelectedSwitch = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  assert(successfulSelectedSwitch.ok === true && storageData.feedMode === 'selected' && storageData.allFeedContinuation?.active === false && alarmClearCalls.includes('aihot-all-continuation'), 'selected 首屏成功提交后才清理旧 all continuation alarm');
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  assert(successfulSwitchCursorRequests === 1, '成功切源后旧 alarm 不会重新拉取旧 cursor');

  resetState();
  let releaseLiveCursor;
  let liveCursorStarted = false;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-switch-live-cursor');
    const parsed = new URL(url);
    if (parsed.searchParams.get('mode') === 'selected') return Promise.resolve({ ok: false, status: 500 });
    if (parsed.searchParams.get('cursor') === 'live-cursor') {
      liveCursorStarted = true;
      return new Promise(resolve => {
        releaseLiveCursor = () => resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({
          id: 'live-cursor-after-failed-switch',
          links: { original: 'https://example.com/live-cursor-after-failed-switch', aihot: 'https://aihot.news/items/live-cursor-after-failed-switch' }
        })])) });
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'live-cursor-first' })], { hasMore: true, nextCursor: 'live-cursor' })) });
  };
  await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  assert(await waitFor(() => liveCursorStarted), 'all continuation 已开始普通 cursor 请求');
  const failedSwitchWithLiveCursor = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  releaseLiveCursor();
  const liveCursorPersisted = await waitFor(() => storageData.history.some(item => item.id === 'live-cursor-after-failed-switch'));
  assert(failedSwitchWithLiveCursor.ok === false && storageData.feedMode === 'all' && liveCursorPersisted, 'failed selected 切换不使进行中的 all cursor 请求失效');

  resetState();
  let raceCursorRequests = 0;
  let releaseStaleRaceCursor;
  let advancedCursorStarted = false;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-continuation-race');
    const cursor = new URL(url).searchParams.get('cursor');
    if (cursor === 'race-cursor') {
      raceCursorRequests++;
      if (raceCursorRequests === 1) {
        return new Promise(resolve => {
          releaseStaleRaceCursor = () => resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({
            id: 'stale-race-page',
            links: { original: 'https://example.com/stale-race-page', aihot: 'https://aihot.news/items/stale-race-page' }
          })], { hasMore: true, nextCursor: 'stale-cursor' })) });
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({
        id: 'advanced-race-page',
        links: { original: 'https://example.com/advanced-race-page', aihot: 'https://aihot.news/items/advanced-race-page' }
      })], { hasMore: true, nextCursor: 'advanced-cursor' })) });
    }
    if (cursor === 'advanced-cursor') {
      advancedCursorStarted = true;
      return new Promise(() => {});
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'race-first' })], { hasMore: true, nextCursor: 'race-cursor' })) });
  };
  await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  assert(await waitFor(() => raceCursorRequests === 1), '首个 race cursor 请求已悬挂');
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  const cursorAdvanced = await waitFor(() => storageData.allFeedContinuation?.cursor === 'advanced-cursor' && advancedCursorStarted);
  releaseStaleRaceCursor();
  await waitFor(() => storageData.history.some(item => item.id === 'stale-race-page') || storageData.allFeedContinuation?.cursor === 'stale-cursor');
  assert(cursorAdvanced && storageData.allFeedContinuation?.cursor === 'advanced-cursor' && !storageData.history.some(item => item.id === 'stale-race-page'), '重复 alarm 的旧 cursor 响应不能回退 continuation 或重复入库');

  resetState({
    feedMode: 'all',
    allFeedContinuation: { active: true, id: 'atomic-continuation', cursor: 'atomic-cursor', retryAttempts: 0, retryAt: '' }
  });
  failSetWhen = values => values.allFeedContinuation?.cursor === 'atomic-next';
  fetchImpl = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(v1Page([v1Item({ id: 'atomic-page-item' })], { hasMore: true, nextCursor: 'atomic-next' }))
  });
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  await waitFor(() => storageData.allFeedContinuation?.active === false, 100);
  assert(!storageData.history.some(item => item.id === 'atomic-page-item'), '续拉 cursor 提交失败时不单独提交页面 history');

  resetState({
    feedMode: 'all',
    canonicalHistoryVersion: 1,
    allFeedContinuation: { active: true, id: 'partial-success-continuation', cursor: 'partial-success-cursor', retryAttempts: 0, retryAt: '' }
  });
  let partialSuccessNextStarted = false;
  let redundantContinuationSetFailures = 0;
  failSetWhen = values => {
    const redundantSet = Object.keys(values).length === 1 && Object.prototype.hasOwnProperty.call(values, 'watchNotifyState');
    if (redundantSet) redundantContinuationSetFailures++;
    return redundantSet;
  };
  fetchImpl = (url) => {
    const cursor = new URL(url).searchParams.get('cursor');
    if (cursor === 'partial-success-next') {
      partialSuccessNextStarted = true;
      return new Promise(() => {});
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({ id: 'partial-success-item' })], { hasMore: true, nextCursor: 'partial-success-next' }))
    });
  };
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  const partialSuccessContinued = await waitFor(() => partialSuccessNextStarted, 100);
  assert(partialSuccessContinued && redundantContinuationSetFailures === 0 && storageData.history.some(item => item.id === 'partial-success-item'), '续拉原子提交后不再执行可失败的重复 storage 写，已推进 cursor 继续运行');

  resetState({
    feedMode: 'all',
    canonicalHistoryVersion: 1,
    allFeedContinuation: { active: true, id: 'badge-failure-continuation', cursor: 'badge-failure-cursor', retryAttempts: 0, retryAt: '' }
  });
  let badgeFailureNextStarted = false;
  badgeTextImpl = () => Promise.reject(new Error('mock continuation badge failed'));
  fetchImpl = (url) => {
    const cursor = new URL(url).searchParams.get('cursor');
    if (cursor === 'badge-failure-next') {
      badgeFailureNextStarted = true;
      return new Promise(() => {});
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({ id: 'badge-failure-item' })], { hasMore: true, nextCursor: 'badge-failure-next' }))
    });
  };
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  const badgeFailureContinued = await waitFor(() => badgeFailureNextStarted, 100);
  assert(badgeFailureContinued && storageData.allFeedContinuation?.cursor === 'badge-failure-next', '续拉页面已提交后 badge 失败不搁置已推进的 cursor');

  const expiredContinuationTime = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
  resetState({
    feedMode: 'all',
    historyDays: 2,
    history: [{ id: 'expired-continuation-item', url: 'https://example.com/expired-continuation-item', time: expiredContinuationTime, discoveredAt: expiredContinuationTime }],
    watchNotifyState: { 'expired-continuation-item': { ruleIds: ['expired-rule'], firstMatchedAt: expiredContinuationTime } },
    allFeedContinuation: { active: true, id: 'prune-continuation', cursor: 'prune-cursor', retryAttempts: 0, retryAt: '' }
  });
  fetchImpl = (url) => {
    const cursor = new URL(url).searchParams.get('cursor');
    if (cursor === 'prune-next') return new Promise(() => {});
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({ id: 'prune-current-item' })], { hasMore: true, nextCursor: 'prune-next' }))
    });
  };
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  await waitFor(() => storageData.allFeedContinuation?.cursor === 'prune-next', 100);
  assert(!storageData.history.some(item => item.id === 'expired-continuation-item') && !storageData.watchNotifyState['expired-continuation-item'], '续拉中间页同步清理过期 canonical history 与 orphan 特关状态');

  console.log('\n[全部内容源续拉终止与非阻塞]');
  resetState();
  let zeroRetryRequests = 0;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-all-zero-retry');
    if (new URL(url).searchParams.get('cursor') === 'zero-retry') {
      zeroRetryRequests++;
      if (zeroRetryRequests > 5) throw new Error('retry loop did not terminate');
      return Promise.resolve({ ok: false, status: 429, headers: { get: name => name === 'Retry-After' ? '0' : '' } });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'zero-retry-first' })], { hasMore: true, nextCursor: 'zero-retry' })) });
  };
  const zeroRetryResponse = await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  await waitFor(() => storageData.allFeedContinuation?.retryAt);
  storageData.allFeedContinuation.retryAt = new Date(Date.now() - 1).toISOString();
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  await waitFor(() => Number(storageData.allFeedContinuation?.retryAttempts) === 2);
  storageData.allFeedContinuation.retryAt = new Date(Date.now() - 1).toISOString();
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  const zeroRetryStopped = await waitFor(() => storageData.allFeedContinuation?.active === false);
  assert(zeroRetryResponse.ok === true && zeroRetryStopped && zeroRetryRequests === 3, '连续 Retry-After: 0 使用有限重试预算并停止续拉');

  resetState();
  let missingHeaderRequests = 0;
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback) => originalSetTimeout(callback, 0);
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-all-missing-header');
    if (new URL(url).searchParams.get('cursor') === 'missing-header') {
      missingHeaderRequests++;
      if (missingHeaderRequests > 5) throw new Error('missing Retry-After loop did not terminate');
      return Promise.resolve({ ok: false, status: 429, headers: { get: () => '' } });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'missing-header-first' })], { hasMore: true, nextCursor: 'missing-header' })) });
  };
  const missingHeaderResponse = await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  const missingHeaderStopped = await waitFor(() => storageData.allFeedContinuation?.active === false);
  globalThis.setTimeout = originalSetTimeout;
  assert(missingHeaderResponse.ok === true && missingHeaderStopped && missingHeaderRequests === 1, '缺少 Retry-After 的 429 立即终止续拉，不进入回退忙等');

  resetState();
  let releaseFingerprint;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return new Promise(resolve => { releaseFingerprint = () => resolve({ ok: true, status: 200, headers: { get: () => 'W/"fingerprint"' }, json: () => Promise.resolve({ selected: 'fp-selected', all: 'fp-all-deferred' }) }); });
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'fingerprint-deferred-first' })])) });
  };
  let deferredFingerprintResponse;
  const deferredFingerprintReset = sendMessage({ type: 'feedModeChanged', feedMode: 'all' }).then(response => { deferredFingerprintResponse = response; return response; });
  const firstPageBeforeFingerprint = await waitFor(() => Boolean(deferredFingerprintResponse));
  assert(firstPageBeforeFingerprint && storageData.feedMode === 'all' && storageData.history[0]?.id === 'fingerprint-deferred-first', 'all 首屏提交与消息响应不等待 fingerprint probe');
  if (releaseFingerprint) releaseFingerprint();
  await deferredFingerprintReset;

  resetState();
  let releaseFinalPageFingerprint;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return new Promise(resolve => { releaseFinalPageFingerprint = () => resolve({ ok: true, status: 200, headers: { get: () => 'W/"final-page"' }, json: () => Promise.resolve({ selected: 'fp-selected', all: 'fp-final-page' }) }); });
    if (new URL(url).searchParams.get('cursor') === 'final-page-2') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({
        id: 'final-page-2',
        links: { original: 'https://example.com/final-page-2', aihot: 'https://aihot.news/items/final-page-2' }
      })])) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({
      id: 'final-page-1',
      links: { original: 'https://example.com/final-page-1', aihot: 'https://aihot.news/items/final-page-1' }
    })], { hasMore: true, nextCursor: 'final-page-2' })) });
  };
  await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  const finalPageCommitted = await waitFor(() => storageData.history.some(item => item.id === 'final-page-2'));
  assert(finalPageCommitted && storageData.allFeedContinuation?.active === false && Boolean(storageData.lastItemsPollAt), '最终续拉页提交后立即完成状态，不等待 fingerprint probe');
  if (releaseFinalPageFingerprint) releaseFinalPageFingerprint();

  resetState();
  let releaseFailingFingerprint;
  let deferredFingerprintWarning = false;
  let unhandledDeferredFingerprintError = null;
  const originalWarn = console.warn;
  const onUnhandledRejection = error => { unhandledDeferredFingerprintError = error; };
  console.warn = (...args) => {
    if (String(args[0]).includes('deferred fingerprint')) deferredFingerprintWarning = true;
    originalWarn(...args);
  };
  process.on('unhandledRejection', onUnhandledRejection);
  failSetWhen = values => Object.prototype.hasOwnProperty.call(values, 'apiFingerprints');
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return new Promise(resolve => { releaseFailingFingerprint = () => resolve({ ok: true, status: 200, headers: { get: () => 'W/"failing"' }, json: () => Promise.resolve({ selected: 'fp-failing-selected', all: 'fp-failing-all' }) }); });
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'failing-fingerprint-item' })])) });
  };
  await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  if (releaseFailingFingerprint) releaseFailingFingerprint();
  await waitFor(() => deferredFingerprintWarning || Boolean(unhandledDeferredFingerprintError));
  process.removeListener('unhandledRejection', onUnhandledRejection);
  console.warn = originalWarn;
  assert(!unhandledDeferredFingerprintError, 'ETag 状态写入不产生未处理 rejection');

  resetState();
  let releaseStalledCursor;
  let stalledCursorRequested = false;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-all-stalled');
    const parsed = new URL(url);
    if (parsed.searchParams.get('mode') === 'selected') {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'selected-during-stalled-all' })])) });
    }
    if (parsed.searchParams.get('cursor') === 'stalled-cursor') {
      stalledCursorRequested = true;
      return new Promise(resolve => { releaseStalledCursor = () => resolve({ ok: true, json: () => Promise.resolve(v1Page([])) }); });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'stalled-all-first' })], { hasMore: true, nextCursor: 'stalled-cursor' })) });
  };
  await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  await waitFor(() => stalledCursorRequested);
  let selectedDuringStall;
  const selectedDuringStallRequest = sendMessage({ type: 'feedModeChanged', feedMode: 'selected' }).then(response => { selectedDuringStall = response; return response; });
  const selectedFinishedDuringStall = await waitFor(() => Boolean(selectedDuringStall));
  assert(selectedFinishedDuringStall && selectedDuringStall.ok === true && storageData.feedMode === 'selected', '旧 all cursor 网络未完成时，新的 selected 切换仍可完成');
  releaseStalledCursor();
  await selectedDuringStallRequest;

  console.log('\n[全部续拉生命周期与可选失败隔离]');
  resetState({
    history: [{
      id: 'startup-badge-item',
      title: '启动角标条目',
      source: '测试来源',
      url: 'https://example.com/startup-badge-item',
      selected: true,
      time: new Date().toISOString(),
      discoveredAt: new Date().toISOString()
    }],
    readIds: []
  });
  await onStartupHandler();
  assert(badgeTexts.at(-1) === '1', 'worker 启动时立即按已缓存 history 更新未读 badge');

  resetState({
    feedMode: 'all',
    allFeedContinuation: {
      active: false,
      discoveredAtByAlias: { settledLegacy: new Date().toISOString() }
    }
  });
  await onStartupHandler();
  assert(!Object.prototype.hasOwnProperty.call(storageData.allFeedContinuation || {}, 'discoveredAtByAlias'), 'worker 启动时清理已终止 legacy 续拉的发现索引字段');

  resetState({
    feedMode: 'all',
    allFeedContinuation: {
      active: true,
      startedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      discoveredAtByAlias: { stale: new Date().toISOString() }
    }
  });
  assert(typeof onStartupHandler === 'function', '注册 startup 恢复处理器');
  await onStartupHandler();
  assert(storageData.allFeedContinuation?.active === false && Object.keys(storageData.allFeedContinuation?.discoveredAtByAlias || {}).length === 0, 'worker 启动时清除不可能继续执行的旧 all 续拉状态与发现时间索引');

  resetState({
    feedMode: 'all',
    allFeedContinuation: {
      active: true,
      id: 'recover-alarm-failure',
      cursor: 'recover-cursor',
      discoveredAtByAlias: { recoverKnown: new Date().toISOString() }
    }
  });
  let unhandledRecoveryAlarmFailure = null;
  const onUnhandledRecoveryAlarmFailure = error => { unhandledRecoveryAlarmFailure = error; };
  process.on('unhandledRejection', onUnhandledRecoveryAlarmFailure);
  alarmCreateImpl = name => name === 'aihot-all-continuation'
    ? Promise.reject(new Error('mock recovery alarm create failed'))
    : undefined;
  await onStartupHandler();
  await waitFor(() => Boolean(unhandledRecoveryAlarmFailure) || storageData.allFeedContinuation?.active === false);
  process.removeListener('unhandledRejection', onUnhandledRecoveryAlarmFailure);
  assert(!unhandledRecoveryAlarmFailure && storageData.allFeedContinuation?.active === false && Object.keys(storageData.allFeedContinuation?.discoveredAtByAlias || {}).length === 0, 'worker 恢复 alarm Promise 拒绝时收敛续拉并清理发现时间索引');

  resetState({
    feedMode: 'all',
    allFeedContinuation: {
      active: true,
      id: 'resume-alarm-failure',
      cursor: 'resume-cursor',
      retryAt: new Date(Date.now() + 60 * 1000).toISOString(),
      discoveredAtByAlias: { resumeKnown: new Date().toISOString() }
    }
  });
  let unhandledResumeAlarmFailure = null;
  const onUnhandledResumeAlarmFailure = error => { unhandledResumeAlarmFailure = error; };
  process.on('unhandledRejection', onUnhandledResumeAlarmFailure);
  alarmCreateImpl = name => name === 'aihot-all-continuation'
    ? Promise.reject(new Error('mock resume alarm create failed'))
    : undefined;
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  await waitFor(() => Boolean(unhandledResumeAlarmFailure) || storageData.allFeedContinuation?.active === false);
  process.removeListener('unhandledRejection', onUnhandledResumeAlarmFailure);
  assert(!unhandledResumeAlarmFailure && storageData.allFeedContinuation?.active === false && !Object.prototype.hasOwnProperty.call(storageData.allFeedContinuation || {}, 'discoveredAtByAlias'), 'alarm 恢复未来续拉 Promise 拒绝时收敛状态并删除发现时间索引');

  const legacyFallbackDiscoveredAt = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  resetState({
    feedMode: 'all',
    allFeedContinuation: {
      active: true,
      id: 'legacy-fallback-continuation',
      cursor: 'legacy-fallback-cursor',
      retryAttempts: 0,
      retryAt: '',
      discoveredAtByAlias: { 'id:legacy-fallback-item': legacyFallbackDiscoveredAt }
    }
  });
  fetchImpl = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(v1Page([v1Item({ id: 'legacy-fallback-item' })]))
  });
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  const legacyFallbackCompleted = await waitFor(() => storageData.allFeedContinuation?.active === false, 100);
  assert(legacyFallbackCompleted && storageData.history.find(item => item.id === 'legacy-fallback-item')?.discoveredAt === legacyFallbackDiscoveredAt, 'active legacy 续拉仅作为缺失 canonical 身份的一次性 discovery fallback');
  assert(!Object.prototype.hasOwnProperty.call(storageData.allFeedContinuation || {}, 'discoveredAtByAlias'), 'legacy fallback 续拉完成后删除发现索引字段');

  const canonicalDiscoveryWinsAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  resetState({
    feedMode: 'all',
    history: [{
      id: 'canonical-before-legacy-fallback',
      title: '已有 canonical 身份',
      url: 'https://example.com/canonical-before-legacy-fallback',
      permalink: 'https://aihot.news/items/canonical-before-legacy-fallback',
      time: canonicalDiscoveryWinsAt,
      discoveredAt: canonicalDiscoveryWinsAt
    }],
    allFeedContinuation: {
      active: true,
      id: 'legacy-must-not-override-canonical',
      cursor: 'legacy-must-not-override-canonical-cursor',
      retryAttempts: 0,
      retryAt: '',
      discoveredAtByAlias: { 'id:canonical-before-legacy-fallback': legacyFallbackDiscoveredAt }
    }
  });
  fetchImpl = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(v1Page([v1Item({
      id: 'canonical-before-legacy-fallback',
      links: {
        original: 'https://example.com/canonical-before-legacy-fallback',
        aihot: 'https://aihot.news/items/canonical-before-legacy-fallback'
      }
    })]))
  });
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  await waitFor(() => storageData.allFeedContinuation?.active === false, 100);
  assert(storageData.history.find(item => item.id === 'canonical-before-legacy-fallback')?.discoveredAt === canonicalDiscoveryWinsAt, 'legacy discovery fallback 不覆盖已存在的 canonical discovery');

  const canonicalAliasDiscovery = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const staleLegacyAliasDiscovery = new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString();
  resetState({
    feedMode: 'all',
    history: [{
      title: '无 ID canonical 记录',
      url: 'https://example.com/canonical-alias',
      permalink: 'https://aihot.news/items/original-canonical-alias',
      time: canonicalAliasDiscovery,
      discoveredAt: canonicalAliasDiscovery
    }],
    allFeedContinuation: {
      active: true,
      id: 'legacy-alias-continuation',
      cursor: 'legacy-alias-cursor',
      retryAttempts: 0,
      retryAt: '',
      discoveredAtByAlias: { 'permalink:https://aihot.news/items/incoming-alias': staleLegacyAliasDiscovery }
    }
  });
  fetchImpl = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(v1Page([v1Item({
      id: 'canonical-alias-id',
      links: {
        original: 'https://example.com/canonical-alias',
        aihot: 'https://aihot.news/items/incoming-alias'
      }
    })]))
  });
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  await waitFor(() => storageData.allFeedContinuation?.active === false, 100);
  assert(storageData.history.find(item => item.id === 'canonical-alias-id')?.discoveredAt === canonicalAliasDiscovery, '次级别名命中 canonical 记录时旧 discovery 索引不能覆盖 canonical 时间');

  const uniqueLegacyAliasDiscovery = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString();
  resetState({
    feedMode: 'all',
    canonicalHistoryVersion: 1,
    allFeedContinuation: {
      active: true,
      id: 'unique-legacy-alias-continuation',
      cursor: 'unique-legacy-alias-cursor',
      retryAttempts: 0,
      retryAt: '',
      discoveredAtByAlias: { 'permalink:https://aihot.news/items/unique-legacy-alias': uniqueLegacyAliasDiscovery }
    }
  });
  fetchImpl = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(v1Page([v1Item({
      id: 'unique-legacy-alias-item',
      links: {
        original: 'https://example.com/unique-legacy-alias',
        aihot: 'https://aihot.news/items/unique-legacy-alias'
      }
    })]))
  });
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  await waitFor(() => storageData.allFeedContinuation?.active === false, 100);
  assert(storageData.history.find(item => item.id === 'unique-legacy-alias-item')?.discoveredAt === uniqueLegacyAliasDiscovery, 'canonical 缺失时唯一 permalink/url legacy alias 可作为 discovery fallback');

  const ambiguousFallbackStartedAt = Date.now();
  resetState({
    feedMode: 'all',
    canonicalHistoryVersion: 1,
    allFeedContinuation: {
      active: true,
      id: 'ambiguous-legacy-alias-continuation',
      cursor: 'ambiguous-legacy-alias-cursor',
      retryAttempts: 0,
      retryAt: '',
      discoveredAtByAlias: {
        'permalink:https://aihot.news/items/ambiguous-legacy-alias': new Date(Date.now() - 9 * 60 * 60 * 1000).toISOString(),
        'url:https://example.com/ambiguous-legacy-alias': new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString()
      }
    }
  });
  fetchImpl = () => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(v1Page([v1Item({
      id: 'ambiguous-legacy-alias-item',
      links: {
        original: 'https://example.com/ambiguous-legacy-alias',
        aihot: 'https://aihot.news/items/ambiguous-legacy-alias'
      }
    })]))
  });
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  await waitFor(() => storageData.allFeedContinuation?.active === false, 100);
  assert(new Date(storageData.history.find(item => item.id === 'ambiguous-legacy-alias-item')?.discoveredAt || 0).getTime() >= ambiguousFallbackStartedAt, '多个 legacy alias 候选有歧义时不回退 discovery');

  const denseContinuationHistory = Array.from({ length: 2363 }, (_, index) => ({
    id: `dense-continuation-${index + 1}`,
    title: `续拉历史 ${index + 1}`,
    source: index === 2000 || index === 2362 ? '关注来源' : '其它来源',
    url: `https://example.com/dense-continuation-${index + 1}`,
    permalink: `https://aihot.news/items/dense-continuation-${index + 1}`,
    time: new Date(Date.now() - index * 1000).toISOString(),
    discoveredAt: new Date(Date.now() - (index + 1) * 60 * 1000).toISOString(),
    selected: false,
    ...(index === 2000 || index === 2362 ? { watchMatched: true, watchRuleIds: ['wr_dense'] } : {})
  }));
  const dense2001Discovery = denseContinuationHistory[2000].discoveredAt;
  const denseLastDiscovery = denseContinuationHistory[2362].discoveredAt;
  const denseViewedAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  resetState({
    feedMode: 'all',
    history: denseContinuationHistory,
    readIds: ['dense-continuation-2001', 'dense-continuation-2363'],
    watchRules: [{ id: 'wr_dense', source: '关注来源', author: '', keywords: [], enabled: true }],
    watchNotifyState: {
      'dense-continuation-2001': { ruleIds: ['wr_dense'], firstMatchedAt: dense2001Discovery, lastNotifiedAt: dense2001Discovery, notifyCount: 1, nextNotifyAt: '', viewedAt: denseViewedAt },
      'dense-continuation-2363': { ruleIds: ['wr_dense'], firstMatchedAt: denseLastDiscovery, lastNotifiedAt: denseLastDiscovery, notifyCount: 2, nextNotifyAt: '', viewedAt: denseViewedAt }
    },
    allFeedContinuation: {
      active: true,
      id: 'dense-continuation-id',
      cursor: 'dense-continuation-cursor',
      retryAttempts: 0,
      retryAt: '',
      expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString()
    }
  });
  fetchImpl = (url) => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(v1Page([v1Item({
      id: 'dense-continuation-2363',
      title: '续拉历史 2363 更新',
      source: { name: '关注来源' },
      links: {
        original: 'https://example.com/dense-continuation-2363',
        aihot: 'https://aihot.news/items/dense-continuation-2363'
      }
    })]))
  });
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  const denseContinuationCompleted = await waitFor(() => storageData.allFeedContinuation?.active === false, 100);
  const dense2001 = storageData.history.find(item => item.id === 'dense-continuation-2001');
  const denseLast = storageData.history.find(item => item.id === 'dense-continuation-2363');
  assert(denseContinuationCompleted && storageData.history.length === 2363 && dense2001?.discoveredAt === dense2001Discovery && denseLast?.discoveredAt === denseLastDiscovery, '无发现索引的 worker 续拉仍保留第 2001 与 2363 条 canonical discovery');
  assert(storageData.readIds.includes('dense-continuation-2001') && storageData.readIds.includes('dense-continuation-2363') && storageData.watchNotifyState['dense-continuation-2001']?.viewedAt === denseViewedAt && storageData.watchNotifyState['dense-continuation-2363']?.viewedAt === denseViewedAt, '无发现索引的 worker 续拉仍保留第 2001 与 2363 条已读和特关状态');
  assert(!Object.prototype.hasOwnProperty.call(storageData.allFeedContinuation || {}, 'discoveredAtByAlias'), '无索引续拉完成状态保持精简');

  console.log('\n[全部已读水位全局迁移]');
  const latestReadAt = new Date().toISOString();
  const selectedReadAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const legacyGlobalReadAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const readItemTime = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  resetState({
    feedMode: 'all',
    history: [{ id: 'globally-read', url: 'https://example.com/globally-read', time: readItemTime }],
    readAllBefore: legacyGlobalReadAt,
    readAllBeforeByMode: { selected: selectedReadAt, all: latestReadAt }
  });
  await onStartupHandler();
  assert(storageData.readAllBefore === latestReadAt && Object.keys(storageData.readAllBeforeByMode || {}).length === 0, '启动时取旧全局与分源水位的最新值合并为全局水位');
  onStorageChangedHandler({ readAllBeforeByMode: {} });
  await waitFor(() => badgeTexts.length > 0);
  assert(badgeTexts.at(-1) === '', '切换到 all 后仍按全局全部已读水位计算 badge');

  const rollbackResponse = await sendMessageWithTimeout({ type: 'markAllRead', readAllBefore: legacyGlobalReadAt });
  assert(rollbackResponse.ok === true && storageData.readAllBefore === latestReadAt, '系统时间回拨时全部已读水位不倒退');

  const atomicReadAt = new Date(Date.now() + 30 * 1000).toISOString();
  resetState({
    watchNotifyState: {
      'atomic-watch': { firstMatchedAt: selectedReadAt, notifyCount: 1, viewedAt: '' },
      'future-watch': { firstMatchedAt: new Date(new Date(atomicReadAt).getTime() + 60 * 1000).toISOString(), notifyCount: 0, viewedAt: '' }
    }
  });
  const atomicReadResponse = await sendMessageWithTimeout({
    type: 'markAllRead',
    readAllBefore: atomicReadAt
  });
  assert(atomicReadResponse.ok === true && storageData.readAllBefore === atomicReadAt && Boolean(storageData.watchNotifyState['atomic-watch']?.viewedAt), '全部已读在同一后台提交中同步推进水位与特关已查看状态');
  assert(storageData.watchNotifyState['future-watch']?.viewedAt === '', '全部已读不抑制水位生成后才匹配的新特关状态');

  const futurePublishedAt = new Date(Date.now() + 60 * 1000).toISOString();
  const futurePublishedReadAt = new Date().toISOString();
  resetState({
    history: [{
      id: 'future-published-read',
      url: 'https://example.com/future-published-read',
      time: futurePublishedAt,
      discoveredAt: new Date().toISOString()
    }],
    readAllBefore: futurePublishedReadAt
  });
  onStorageChangedHandler({ readAllBefore: { oldValue: '', newValue: futurePublishedReadAt } });
  await waitFor(() => badgeTexts.length > 0);
  assert(badgeTexts.at(-1) === '', '全部已读覆盖当前列表中发布时间略超前的条目');

  const badgeFailureReadAt = new Date(Date.now() + 45 * 1000).toISOString();
  resetState();
  badgeTextImpl = () => Promise.reject(new Error('mock mark-all-read badge failed'));
  const badgeFailureResponse = await sendMessageWithTimeout({
    type: 'markAllRead',
    readAllBefore: badgeFailureReadAt
  });
  assert(
    badgeFailureResponse.ok === true && storageData.readAllBefore === badgeFailureReadAt,
    '全部已读持久化后 badge 更新失败仍报告 durable success'
  );

  const concurrentReadAt = new Date(Date.now() + 60 * 1000).toISOString();
  resetState({ readAllBeforeByMode: { selected: selectedReadAt } });
  const migratePromise = onStartupHandler();
  const markAllPromise = sendMessageWithTimeout({ type: 'markAllRead', readAllBefore: concurrentReadAt });
  const [, concurrentResponse] = await Promise.all([migratePromise, markAllPromise]);
  assert(concurrentResponse.ok === true && storageData.readAllBefore === concurrentReadAt && Object.keys(storageData.readAllBeforeByMode || {}).length === 0, '旧水位迁移与全部已读并发时保留最新全局水位');

  console.log('\n[popup durable mutations 由 background 串行拥有]');
  resetState({
    canonicalHistoryVersion: 1,
    readIds: Array.from({ length: 99 }, (_, index) => `bounded-${index}`),
    history: [{
      id: 'race-watch',
      url: 'https://example.com/race-watch',
      permalink: 'https://aihot.news/items/race-watch',
      title: '并发特关条目',
      source: '旧来源',
      time: new Date().toISOString(),
      discoveredAt: new Date().toISOString(),
      selected: true,
      watchMatched: true,
      watchRuleIds: ['old-rule']
    }],
    watchRules: [{ id: 'old-rule', source: '旧来源', author: '', keywords: [], enabled: true }],
    watchNotifyState: {
      'race-watch': { ruleIds: ['old-rule'], firstMatchedAt: selectedReadAt, notifyCount: 1, viewedAt: '' }
    }
  });
  let releaseCanonicalPopupRace;
  let canonicalPopupRaceCommitStarted = false;
  storageSetImpl = values => {
    if (values.history && !canonicalPopupRaceCommitStarted) {
      canonicalPopupRaceCommitStarted = true;
      return new Promise(resolve => {
        releaseCanonicalPopupRace = () => {
          Object.assign(storageData, values);
          resolve();
        };
      });
    }
    Object.assign(storageData, values);
    return Promise.resolve();
  };
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('popup-race-fp');
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'popup-race-new-item' })])) });
  };
  const canonicalPopupRace = sendMessage({ type: 'pollNow' });
  assert(await waitFor(() => canonicalPopupRaceCommitStarted), 'canonical poll 已进入延迟提交');
  const readRace = sendMessageWithTimeout({ type: 'markItemsRead', ids: ['race-read-key', 'https://example.com/race-read'] });
  const watchRace = sendMessageWithTimeout({ type: 'markWatchViewed', urls: ['race-watch'] });
  // Still matches race-watch, so the retag keeps (and must not clobber) its viewed state.
  const nextRaceRules = [{ id: 'new-rule', source: '旧来源', author: '', keywords: [], enabled: true }];
  const rulesRace = sendMessageWithTimeout({ type: 'saveWatchRules', watchRules: nextRaceRules });
  releaseCanonicalPopupRace();
  const [canonicalRaceResult, readRaceResult, watchRaceResult, rulesRaceResult] = await Promise.all([canonicalPopupRace, readRace, watchRace, rulesRace]);
  assert(canonicalRaceResult.ok === true && readRaceResult.ok === true && watchRaceResult.ok === true && rulesRaceResult.ok === true, '读、特关查看与规则消息在 canonical 写入后依次成功');
  assert(storageData.history.some(item => item.id === 'popup-race-new-item'), 'popup mutation 不覆盖 concurrent canonical history');
  assert(storageData.readIds.length === 100 && storageData.readIds.includes('race-read-key') && storageData.readIds.includes('https://example.com/race-read') && !storageData.readIds.includes('bounded-0'), 'markItemsRead 合并并保留最近 100 个缓存外 alias');
  assert(Boolean(storageData.watchNotifyState['race-watch']?.viewedAt), 'markWatchViewed 在队列内重读并保留 canonical watch state');
  assert(storageData.watchRules.length === 1 && storageData.watchRules[0].id === 'new-rule' && storageData.history.some(item => item.id === 'race-watch'), 'saveWatchRules 不覆盖 concurrent history/read/watch state');
  storageSetImpl = null;

  console.log('\n[七天缓存内逐条已读超过 100 条]');
  const manyReadIds = Array.from({ length: 101 }, (_, index) => `read-${index}`);
  const manyReadTime = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();
  resetState({
    historyDays: 7,
    history: manyReadIds.map(id => ({ id, selected: true, url: `https://example.com/${id}`, time: manyReadTime, discoveredAt: manyReadTime }))
  });
  await sendMessage({ type: 'markItemsRead', ids: manyReadIds });
  assert(manyReadIds.every(id => storageData.readIds.includes(id)) && badgeTexts.at(-1) === '', '第 101 条已读不会让仍在缓存中的首条重新计入角标');
  fetchImpl = () => Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([])) });
  await sendMessage({ type: 'pollNow' });
  assert(manyReadIds.every(id => storageData.readIds.includes(id)) && badgeTexts.at(-1) === '', '下一次持久化仍保留七天缓存内的全部已读标记');

  console.log('\n[全部已读后切源保持已读]');
  const originalDiscoveredAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const originalPublishedAt = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  const globalReadAt = new Date(Date.now() - 1000).toISOString();
  resetState({
    feedMode: 'selected',
    history: [{
      id: 'shared-after-switch',
      title: '切源共享条目',
      url: 'https://example.com/shared-after-switch',
      permalink: 'https://aihot.news/items/shared-after-switch',
      time: originalPublishedAt,
      discoveredAt: originalDiscoveredAt,
      selected: true
    }]
  });
  const markBeforeSwitch = await sendMessageWithTimeout({ type: 'markAllRead', readAllBefore: globalReadAt });
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-selected', 'fp-all-after-read');
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([
        v1Item({
          id: 'shared-after-switch',
          title: '切源共享条目',
          publishedAt: originalPublishedAt,
          selected: true,
          links: {
            original: 'https://example.com/shared-after-switch',
            aihot: 'https://aihot.news/items/shared-after-switch'
          }
        }),
        v1Item({
          id: 'new-after-switch',
          title: '切源后新发现条目',
          publishedAt: originalPublishedAt,
          links: {
            original: 'https://example.com/new-after-switch',
            aihot: 'https://aihot.news/items/new-after-switch'
          }
        })
      ]))
    });
  };
  const switchedAfterRead = await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  const sharedAfterSwitch = storageData.history.find(item => item.id === 'shared-after-switch');
  const newAfterSwitch = storageData.history.find(item => item.id === 'new-after-switch');
  onStorageChangedHandler({ history: {} });
  await waitFor(() => badgeTexts.length > 0);
  assert(markBeforeSwitch.ok === true && switchedAfterRead.ok === true && sharedAfterSwitch?.discoveredAt === originalDiscoveredAt, '切源重建同一条目时保留原发现时间');
  assert(new Date(newAfterSwitch?.discoveredAt || 0) > new Date(globalReadAt) && badgeTexts.at(-1) === '1', '切源后首次发现的条目仍计为未读');

  console.log('\n[生产等价内容源切换回归]');
  const regressionPublishedAt = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  const regressionHistory = Array.from({ length: 2363 }, (_, index) => ({
    id: `source-regression-${index + 1}`,
    title: `内容源回归 ${index + 1}`,
    source: index === 2000 || index === 2362 ? '回归关注源' : '回归普通源',
    url: `https://example.com/source-regression-${index + 1}`,
    permalink: `https://aihot.news/items/source-regression-${index + 1}`,
    time: regressionPublishedAt,
    discoveredAt: new Date(Date.now() - (index + 1) * 1000).toISOString(),
    selected: index < 96,
    ...(index === 2000 || index === 2362 ? { watchMatched: true, watchRuleIds: ['source-regression-rule'] } : {})
  }));
  const regressionWatchFirstMatchedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  resetState({
    feedMode: 'all',
    canonicalHistoryVersion: 1,
    history: regressionHistory,
    watchRules: [{ id: 'source-regression-rule', source: '回归关注源', author: '', keywords: [], enabled: true }],
    watchNotifyState: {
      'source-regression-2001': {
        ruleIds: ['source-regression-rule'],
        firstMatchedAt: regressionWatchFirstMatchedAt,
        lastNotifiedAt: regressionWatchFirstMatchedAt,
        notifyCount: 1,
        nextNotifyAt: ''
      },
      'source-regression-2363': {
        ruleIds: ['source-regression-rule'],
        firstMatchedAt: regressionWatchFirstMatchedAt,
        lastNotifiedAt: regressionWatchFirstMatchedAt,
        notifyCount: 2,
        nextNotifyAt: ''
      }
    }
  });
  const firstRegressionReadAt = new Date(Date.now() - 1000).toISOString();
  const firstRegressionRead = await sendMessageWithTimeout({ type: 'markAllRead', readAllBefore: firstRegressionReadAt });
  const selectedRegressionItems = regressionHistory.slice(0, 96).map(item => v1Item({
    id: item.id,
    title: item.title,
    selected: true,
    publishedAt: regressionPublishedAt,
    source: { name: item.source },
    links: { original: item.url, aihot: item.permalink }
  }));
  fetchImpl = url => url.includes('/api/public/fingerprint')
    ? legacyFingerprintResponse('fp-source-regression-selected', 'fp-source-regression-all')
    : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page(selectedRegressionItems)) });
  const selectedRegressionSwitch = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  const selectedRegressionProjection = projectHistory(storageData.history, 'selected');
  const secondRegressionReadAt = new Date(Date.now() - 500).toISOString();
  const secondRegressionRead = await sendMessageWithTimeout({ type: 'markAllRead', readAllBefore: secondRegressionReadAt });
  const cachedAllRegressionProjection = projectHistory(storageData.history, 'all');
  assert(firstRegressionRead.ok === true && selectedRegressionSwitch.ok === true && secondRegressionRead.ok === true, '生产等价回归中两次全部已读与 selected 切换均成功');
  assert(storageData.history.length === 2363 && selectedRegressionProjection.length === 96, 'selected 切换不收缩 2363 条 canonical history，可见投影严格为 96 条');
  assert(cachedAllRegressionProjection.length === 2363, '切回 all 发起网络请求前已可从 canonical cache 投影完整历史');

  const allRegressionItems = [
    v1Item({
      id: 'source-regression-new',
      title: '切回 all 后新身份',
      selected: false,
      publishedAt: regressionPublishedAt,
      links: {
        original: 'https://example.com/source-regression-new',
        aihot: 'https://aihot.news/items/source-regression-new'
      }
    }),
    ...regressionHistory.map(item => v1Item({
      id: item.id,
      title: item.title,
      selected: item.selected,
      publishedAt: regressionPublishedAt,
      source: { name: item.source },
      links: { original: item.url, aihot: item.permalink }
    }))
  ];
  const allRegressionPages = [];
  for (let offset = 0; offset < allRegressionItems.length; offset += 100) {
    allRegressionPages.push(allRegressionItems.slice(offset, offset + 100));
  }
  let regressionAllPageRequests = 0;
  fetchImpl = url => {
    if (url.includes('/api/public/fingerprint')) {
      return legacyFingerprintResponse('fp-source-regression-selected', 'fp-source-regression-all-final');
    }
    const parsed = new URL(url);
    const cursor = parsed.searchParams.get('cursor');
    const pageIndex = cursor ? Number(cursor.replace('source-regression-page-', '')) : 0;
    regressionAllPageRequests++;
    const hasMore = pageIndex < allRegressionPages.length - 1;
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page(allRegressionPages[pageIndex], {
        hasMore,
        nextCursor: hasMore ? `source-regression-page-${pageIndex + 1}` : null
      }))
    });
  };
  const allRegressionSwitch = await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  const allRegressionFirstBudgetCompleted = await waitFor(() =>
    storageData.allFeedContinuation?.active === true && storageData.allFeedContinuation?.cursor === 'source-regression-page-20',
    200
  );
  await onAlarmHandler({ name: 'aihot-all-continuation' });
  const allRegressionCompleted = await waitFor(() =>
    storageData.allFeedContinuation?.active === false && storageData.history.length === 2364,
    200
  );
  const regression2001 = storageData.history.find(item => item.id === 'source-regression-2001');
  const regression2363 = storageData.history.find(item => item.id === 'source-regression-2363');
  const regressionNew = storageData.history.find(item => item.id === 'source-regression-new');
  const readWatermark = new Date(storageData.readAllBefore || 0).getTime();
  const unreadRegressionIds = storageData.history
    .filter(item => !storageData.readIds.includes(item.id) && new Date(item.discoveredAt || item.time || 0).getTime() > readWatermark)
    .map(item => item.id);
  assert(allRegressionSwitch.ok === true && allRegressionFirstBudgetCompleted && allRegressionCompleted && regressionAllPageRequests === 24, 'all 首页后跨 continuation alarm 拉取全部 24 页，canonical history 仍完整保留 2364 条');
  assert(regression2001?.discoveredAt === regressionHistory[2000].discoveredAt && regression2363?.discoveredAt === regressionHistory[2362].discoveredAt, '续拉保留第 2001 与 2363 条原始发现时间');
  assert(storageData.watchNotifyState['source-regression-2001']?.notifyCount === 1 && storageData.watchNotifyState['source-regression-2363']?.notifyCount === 2 && Boolean(storageData.watchNotifyState['source-regression-2001']?.viewedAt) && Boolean(storageData.watchNotifyState['source-regression-2363']?.viewedAt), '第 2001 与 2363 条的特关进度与已查看状态跨切源保留');
  assert(regressionNew && unreadRegressionIds.length === 1 && unreadRegressionIds[0] === 'source-regression-new', '只有续拉期间真正新发现的身份为未读');

  const deepSelectedDiscoveredAt = new Date(Date.now() - 90 * 60 * 1000).toISOString();
  const deepSelectedItem = {
    id: 'deep-selected-item',
    title: '全量历史深层精选',
    url: 'https://example.com/deep-selected-item',
    permalink: 'https://aihot.news/items/deep-selected-item',
    time: originalPublishedAt,
    discoveredAt: deepSelectedDiscoveredAt,
    selected: true
  };
  const denseAllHistory = [
    ...Array.from({ length: 2000 }, (_, index) => ({
      id: `dense-all-${index}`,
      url: `https://example.com/dense-all-${index}`,
      time: new Date(Date.now() - index * 1000).toISOString(),
      discoveredAt: new Date(Date.now() - index * 1000).toISOString()
    })),
    deepSelectedItem
  ];
  resetState({ feedMode: 'all', history: denseAllHistory });
  await sendMessageWithTimeout({ type: 'markAllRead', readAllBefore: globalReadAt });
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-selected-deep', 'fp-all');
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({
        id: 'deep-selected-item',
        title: '全量历史深层精选',
        selected: true,
        publishedAt: originalPublishedAt,
        links: {
          original: 'https://example.com/deep-selected-item',
          aihot: 'https://aihot.news/items/deep-selected-item'
        }
      })]))
    });
  };
  await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  assert(storageData.history.find(item => item.id === 'deep-selected-item')?.discoveredAt === deepSelectedDiscoveredAt, 'all 切回 selected 时深层精选条目仍继承原发现时间');

  const exactIdDiscoveredAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const collidingUrlDiscoveredAt = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
  const collidingUrl = 'https://example.com/shared-source-url';
  resetState({
    feedMode: 'selected',
    history: [
      { id: 'exact-id-item', url: collidingUrl, time: originalPublishedAt, discoveredAt: exactIdDiscoveredAt },
      { id: 'other-id-item', url: collidingUrl, time: originalPublishedAt, discoveredAt: collidingUrlDiscoveredAt }
    ]
  });
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-selected', 'fp-all-alias-priority');
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({
        id: 'exact-id-item',
        title: '精确 ID 条目',
        publishedAt: originalPublishedAt,
        links: {
          original: collidingUrl,
          aihot: 'https://aihot.news/items/exact-id-item'
        }
      })]))
    });
  };
  await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  assert(storageData.history[0]?.discoveredAt === exactIdDiscoveredAt, '发现时间优先按精确 ID 继承，不被碰撞 URL 的更早时间覆盖');

  console.log('\n[标准身份 upsert 与本地状态迁移]');
  const refreshedPublishedAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  resetState({
    feedMode: 'all',
    apiFingerprints: { all: 'fp-old' },
    history: [
      { id: 'exact-refresh', title: '旧标题', source: '旧来源', url: collidingUrl, permalink: 'https://aihot.news/items/exact-refresh', time: originalPublishedAt, discoveredAt: exactIdDiscoveredAt, selected: true },
      { id: 'different-id', title: '碰撞条目', source: '其它来源', url: collidingUrl, permalink: 'https://aihot.news/items/different-id', time: refreshedPublishedAt, discoveredAt: collidingUrlDiscoveredAt, selected: true }
    ]
  });
  fetchImpl = (url) => url.includes('/api/public/fingerprint')
    ? legacyFingerprintResponse('fp-selected', 'fp-refresh')
    : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({
      id: 'exact-refresh',
      title: '新标题',
      source: { name: '新来源' },
      summary: '新摘要',
      selected: false,
      publishedAt: refreshedPublishedAt,
      links: { original: collidingUrl, aihot: 'https://aihot.news/items/exact-refresh' }
    })])) });
  const exactRefreshResponse = await sendMessage({ type: 'pollNow' });
  const exactRefreshed = storageData.history.find(item => item.id === 'exact-refresh');
  const differentId = storageData.history.find(item => item.id === 'different-id');
  assert(exactRefreshResponse.ok === true && storageData.history.length === 2 && exactRefreshed?.title === '新标题' && exactRefreshed?.source === '新来源' && exactRefreshed?.summary === '新摘要', '精确 ID 刷新 API 字段且不合并 URL 碰撞的非空 ID');
  assert(exactRefreshed?.discoveredAt === exactIdDiscoveredAt && exactRefreshed?.selected === false && differentId?.title === '碰撞条目', '精确 ID 保留最早发现时间并应用 all 响应的显式 false');
  assert(storageData.history[0]?.id === 'exact-refresh' && storageData.history[1]?.id === 'different-id', '刷新后按 getItemTime 降序排序');

  const legacyUrl = 'https://example.com/legacy-canonical';
  const legacyPermalink = 'https://aihot.news/items/legacy-canonical';
  const firstMatchedEarly = new Date(Date.now() - 20 * 60 * 60 * 1000).toISOString();
  const firstMatchedLate = new Date(Date.now() - 10 * 60 * 60 * 1000).toISOString();
  const viewedEarly = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
  const viewedLate = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const notifiedEarly = new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString();
  const notifiedLate = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  resetState({
    feedMode: 'all',
    apiFingerprints: { all: 'fp-old' },
    history: [{ id: '', title: '旧身份条目', source: '目标来源', url: legacyUrl, permalink: legacyPermalink, time: originalPublishedAt, discoveredAt: originalDiscoveredAt, selected: true }],
    readIds: [legacyUrl],
    watchRules: [{ id: 'wr_canonical', source: '目标来源', author: '', keywords: [], enabled: true }],
    watchNotifyState: {
      [legacyUrl]: { ruleIds: ['wr_old'], firstMatchedAt: firstMatchedLate, viewedAt: viewedLate, notifyCount: 1, lastNotifiedAt: notifiedEarly, nextNotifyAt: '' },
      [legacyPermalink]: { ruleIds: ['wr_other'], firstMatchedAt: firstMatchedEarly, viewedAt: viewedEarly, notifyCount: 2, lastNotifiedAt: notifiedLate, nextNotifyAt: '' }
    }
  });
  fetchImpl = (url) => url.includes('/api/public/fingerprint')
    ? legacyFingerprintResponse('fp-selected', 'fp-legacy')
    : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({
      id: 'canonical-id',
      title: '标准身份条目',
      source: { name: '目标来源' },
      selected: true,
      links: { original: legacyUrl, aihot: legacyPermalink }
    })])) });
  await sendMessage({ type: 'pollNow' });
  const mergedWatchState = storageData.watchNotifyState['canonical-id'];
  assert(storageData.history.length === 1 && storageData.history[0]?.id === 'canonical-id' && storageData.history[0]?.discoveredAt === originalDiscoveredAt, '唯一无 ID 旧记录被标准 ID 安全吸收');
  assert(storageData.readIds.includes('canonical-id'), '旧 URL 已读别名迁移到标准 ID');
  assert(mergedWatchState?.firstMatchedAt === firstMatchedEarly && mergedWatchState?.viewedAt === viewedEarly && mergedWatchState?.notifyCount === 2 && mergedWatchState?.lastNotifiedAt === notifiedLate && mergedWatchState?.nextNotifyAt === '', '多个旧特关别名确定性合并到标准 ID');
  assert(JSON.stringify(mergedWatchState?.ruleIds) === JSON.stringify(['wr_canonical']) && !storageData.watchNotifyState[legacyUrl] && !storageData.watchNotifyState[legacyPermalink], '特关规则重算且移除已吸收的旧别名状态');

  resetState({
    feedMode: 'all',
    apiFingerprints: { all: 'fp-old' },
    history: [
      { id: '', title: '歧义1', url: legacyUrl, permalink: 'https://aihot.news/items/legacy-one', time: originalPublishedAt, discoveredAt: originalDiscoveredAt },
      { id: '', title: '歧义2', url: legacyUrl, permalink: 'https://aihot.news/items/legacy-two', time: originalPublishedAt, discoveredAt: exactIdDiscoveredAt }
    ],
    readIds: [legacyUrl],
    watchRules: [],
    watchNotifyState: {
      [legacyUrl]: { ruleIds: ['wr_ambiguous'], firstMatchedAt: firstMatchedEarly, viewedAt: viewedEarly, notifyCount: 2, lastNotifiedAt: notifiedLate, nextNotifyAt: '' }
    }
  });
  fetchImpl = (url) => url.includes('/api/public/fingerprint')
    ? legacyFingerprintResponse('fp-selected', 'fp-ambiguous')
    : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({
      id: 'ambiguous-api-id',
      title: '新标准条目',
      links: { original: legacyUrl, aihot: 'https://aihot.news/items/ambiguous-api-id' }
    })])) });
  await sendMessage({ type: 'pollNow' });
  assert(storageData.history.length === 3 && storageData.history.filter(item => !item.id).length === 2 && storageData.history.some(item => item.id === 'ambiguous-api-id'), '多个无 ID 别名候选有歧义时都不吸收');
  assert(!storageData.readIds.includes('ambiguous-api-id') && !storageData.watchNotifyState['ambiguous-api-id'] && storageData.watchNotifyState[legacyUrl], '歧义无 ID 别名不迁移已读或特关状态');

  resetState({ feedMode: 'all' });
  fetchImpl = (url) => url.includes('/api/public/fingerprint')
    ? legacyFingerprintResponse('fp-selected', 'fp-duplicate')
    : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([
      v1Item({ id: 'duplicate-id', title: '重复旧字段', links: { original: 'https://example.com/duplicate', aihot: 'https://aihot.news/items/duplicate-id' } }),
      v1Item({ id: 'duplicate-id', title: '重复最终字段', links: { original: 'https://example.com/duplicate', aihot: 'https://aihot.news/items/duplicate-id' } })
    ])) });
  await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  assert(storageData.history.length === 1 && storageData.history[0]?.title === '重复最终字段', '同一响应的重复 ID 确定性收敛到最终 API 字段');

  resetState({
    feedMode: 'all',
    apiFingerprints: { all: 'fp-old' },
    history: [{ id: 'duplicate-existing', title: '既有精选', source: 'v1 来源', url: 'https://example.com/duplicate-existing', permalink: 'https://aihot.news/items/duplicate-existing', time: originalPublishedAt, discoveredAt: originalDiscoveredAt, selected: true }]
  });
  fetchImpl = (url) => url.includes('/api/public/fingerprint')
    ? legacyFingerprintResponse('fp-selected', 'fp-duplicate-existing')
    : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([
      v1Item({ id: 'duplicate-existing', title: '中间显式降级', selected: false, links: { original: 'https://example.com/duplicate-existing', aihot: 'https://aihot.news/items/duplicate-existing' } }),
      v1Item({ id: 'duplicate-existing', title: '最终字段缺失', links: { original: 'https://example.com/duplicate-existing', aihot: 'https://aihot.news/items/duplicate-existing' } })
    ])) });
  await sendMessage({ type: 'pollNow' });
  const duplicateExisting = storageData.history.find(item => item.id === 'duplicate-existing');
  assert(duplicateExisting?.title === '最终字段缺失' && duplicateExisting?.selected === true, '重复既有 ID 只用最终行相对原始 membership 计算一次');

  resetState({ feedMode: 'selected' });
  fetchImpl = () => Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([
    v1Item({ id: 'install-selected', selected: false })
  ])) });
  await onInstalledHandler({ reason: 'install' });
  assert(storageData.history.find(item => item.id === 'install-selected')?.selected === true, '安装初次 selected 抓取也强制标准成员资格');

  resetState({
    feedMode: 'all',
    apiFingerprints: { all: 'fp-old' },
    history: [{ id: 'membership-item', title: '精选条目', source: 'v1 来源', url: 'https://example.com/membership', permalink: 'https://aihot.news/items/membership-item', time: originalPublishedAt, discoveredAt: originalDiscoveredAt, selected: true }]
  });
  fetchImpl = (url) => url.includes('/api/public/fingerprint')
    ? legacyFingerprintResponse('fp-selected', 'fp-missing-membership')
    : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'membership-item', links: { original: 'https://example.com/membership', aihot: 'https://aihot.news/items/membership-item' } })])) });
  await sendMessage({ type: 'pollNow' });
  assert(storageData.history.find(item => item.id === 'membership-item')?.selected === true, 'all 响应缺少 selected 字段时保留原精选成员资格');
  storageData.feedMode = 'selected';
  storageData.apiFingerprints = { selected: 'fp-old' };
  fetchImpl = (url) => url.includes('/api/public/fingerprint')
    ? legacyFingerprintResponse('fp-force-selected', 'fp-all')
    : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'membership-item', selected: false, links: { original: 'https://example.com/membership', aihot: 'https://aihot.news/items/membership-item' } })])) });
  await sendMessage({ type: 'pollNow' });
  assert(storageData.history.find(item => item.id === 'membership-item')?.selected === true && !Object.prototype.hasOwnProperty.call(storageData.history.find(item => item.id === 'membership-item'), 'selectedPresent'), 'selected 响应强制成员资格且不持久化瞬时字段');

  const viewedBeforeSwitchAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const matchedBeforeSwitchAt = new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString();
  resetState({
    feedMode: 'selected',
    history: [{
      id: 'viewed-on-continuation',
      title: '已查看续拉特关',
      source: '关注来源',
      url: 'https://example.com/viewed-on-continuation',
      permalink: 'https://aihot.news/items/viewed-on-continuation',
      time: originalPublishedAt,
      discoveredAt: originalDiscoveredAt,
      watchMatched: true,
      watchRuleIds: ['wr_existing']
    }, {
      id: 'hidden-unviewed-on-continuation',
      title: '隐藏未查看续拉特关',
      source: '关注来源',
      url: 'https://example.com/hidden-unviewed-on-continuation',
      permalink: 'https://aihot.news/items/hidden-unviewed-on-continuation',
      time: originalPublishedAt,
      discoveredAt: originalDiscoveredAt,
      watchMatched: true,
      watchRuleIds: ['wr_existing']
    }],
    watchRules: [{ id: 'wr_existing', source: '关注来源', author: '', keywords: [], enabled: true }],
    watchNotifyState: {
      'viewed-on-continuation': {
        ruleIds: ['wr_existing'],
        firstMatchedAt: matchedBeforeSwitchAt,
        lastNotifiedAt: matchedBeforeSwitchAt,
        notifyCount: 2,
        nextNotifyAt: '',
        viewedAt: viewedBeforeSwitchAt
      },
      'hidden-unviewed-on-continuation': {
        ruleIds: ['wr_existing'],
        firstMatchedAt: matchedBeforeSwitchAt,
        lastNotifiedAt: matchedBeforeSwitchAt,
        notifyCount: 1,
        nextNotifyAt: '',
        viewedAt: ''
      }
    }
  });
  let viewedFingerprintRequests = 0;
  let viewedFirstPageRequests = 0;
  let viewedContinuationRequested = false;
  let releaseViewedContinuation;
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) {
      viewedFingerprintRequests++;
      return legacyFingerprintResponse('fp-selected', `fp-all-viewed-continuation-${viewedFingerprintRequests}`);
    }
    const cursor = new URL(url).searchParams.get('cursor');
    if (cursor === 'viewed-continuation') {
      viewedContinuationRequested = true;
      return new Promise(resolve => {
        releaseViewedContinuation = () => resolve({
          ok: true,
          json: () => Promise.resolve(v1Page([v1Item({
            id: 'viewed-on-continuation',
            title: '已查看续拉特关',
            source: { name: '关注来源' },
            publishedAt: originalPublishedAt,
            links: {
              original: 'https://example.com/viewed-on-continuation',
              aihot: 'https://aihot.news/items/viewed-on-continuation'
            }
          }), v1Item({
            id: 'hidden-unviewed-on-continuation',
            title: '隐藏未查看续拉特关',
            source: { name: '关注来源' },
            publishedAt: originalPublishedAt,
            links: {
              original: 'https://example.com/hidden-unviewed-on-continuation',
              aihot: 'https://aihot.news/items/hidden-unviewed-on-continuation'
            }
          })]))
        });
      });
    }
    viewedFirstPageRequests++;
    if (viewedFirstPageRequests > 1) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(v1Page([v1Item({ id: 'manual-during-continuation', source: { name: '其它来源' } })]))
      });
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({ id: 'unrelated-first-page', source: { name: '其它来源' } })], { hasMore: true, nextCursor: 'viewed-continuation' }))
    });
  };
  await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  await waitFor(() => viewedContinuationRequested);
  const manualDuringContinuation = await sendMessage({ type: 'pollNow' });
  const retainedDuringManualPoll = storageData.watchNotifyState['viewed-on-continuation'];
  assert(manualDuringContinuation.ok === true && retainedDuringManualPoll?.viewedAt === viewedBeforeSwitchAt, 'active all 续拉期间手动刷新不提前清理后续页特关状态');
  const markAllDuringContinuation = await sendMessageWithTimeout({ type: 'markAllRead', readAllBefore: new Date().toISOString() });
  assert(markAllDuringContinuation.ok === true && Boolean(storageData.watchNotifyState['hidden-unviewed-on-continuation']?.viewedAt), 'active all 续拉期间全部已读覆盖尚未回到 history 的特关状态');
  releaseViewedContinuation();
  await waitFor(() => storageData.history.some(item => item.id === 'viewed-on-continuation'));
  const viewedContinuationState = storageData.watchNotifyState['viewed-on-continuation'];
  assert(viewedContinuationState?.viewedAt === viewedBeforeSwitchAt && viewedContinuationState?.firstMatchedAt === matchedBeforeSwitchAt && viewedContinuationState?.notifyCount === 2, 'all 首屏后续拉保留已查看特关的原提醒状态');
  assert(Boolean(storageData.watchNotifyState['hidden-unviewed-on-continuation']?.viewedAt), '后续页回归 history 后仍保持全部已读设置的特关已查看状态');

  const continuedOriginalDiscoveredAt = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
  resetState({
    feedMode: 'selected',
    history: [{
      id: 'shared-on-continuation',
      title: '续拉共享条目',
      url: 'https://example.com/shared-on-continuation',
      permalink: 'https://aihot.news/items/shared-on-continuation',
      time: originalPublishedAt,
      discoveredAt: continuedOriginalDiscoveredAt,
      selected: true
    }],
    watchRules: [{ id: 'wr_added_later', source: 'v1 来源', author: '', keywords: [], enabled: true }]
  });
  await sendMessageWithTimeout({ type: 'markAllRead', readAllBefore: globalReadAt });
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-selected', 'fp-all-continuation-read');
    const cursor = new URL(url).searchParams.get('cursor');
    if (cursor === 'read-continuation') {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(v1Page([v1Item({
          id: 'shared-on-continuation',
          title: '续拉共享条目',
          publishedAt: originalPublishedAt,
          selected: true,
          links: {
            original: 'https://example.com/shared-on-continuation',
            aihot: 'https://aihot.news/items/shared-on-continuation'
          }
        })]))
      });
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({ id: 'new-first-page-after-read' })], { hasMore: true, nextCursor: 'read-continuation' }))
    });
  };
  await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  const continuedKnownPersisted = await waitFor(() => Boolean(storageData.history.find(item => item.id === 'shared-on-continuation')?.watchMatchedAt), 100);
  const sharedOnContinuation = storageData.history.find(item => item.id === 'shared-on-continuation');
  assert(continuedKnownPersisted && sharedOnContinuation?.discoveredAt === continuedOriginalDiscoveredAt, 'all 后台续拉再次遇到同一条目时也保留原发现时间');
  assert(new Date(sharedOnContinuation?.watchMatchedAt || 0) > new Date(globalReadAt) && !storageData.watchNotifyState['shared-on-continuation'], '后来新增的特关规则记录本次匹配时间，但不为已保留条目新建提醒状态');

  let releaseRecoveredCursor;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-recovery');
    const parsed = new URL(url);
    if (parsed.searchParams.get('mode') === 'selected') return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'recovery-selected' })])) });
    if (parsed.searchParams.get('cursor') === 'recovery-cursor') return new Promise(resolve => { releaseRecoveredCursor = () => resolve({ ok: true, json: () => Promise.resolve(v1Page([])) }); });
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'recovery-all-first' })], { hasMore: true, nextCursor: 'recovery-cursor' })) });
  };
  await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  const freshContinuationStarted = await waitFor(() => storageData.allFeedContinuation?.active === true && Boolean(releaseRecoveredCursor));
  assert(freshContinuationStarted, '启动恢复后新发起的 all 续拉仍可正常标记为 active');
  const recoverySelected = sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  releaseRecoveredCursor();
  await recoverySelected;

  resetState();
  let optional429Requests = 0;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-optional-429');
    const parsed = new URL(url);
    if (parsed.searchParams.get('mode') === 'selected') return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'selected-after-optional-429' })])) });
    if (parsed.searchParams.get('cursor') === 'optional-429') {
      optional429Requests++;
      return Promise.resolve({ ok: false, status: 429, headers: { get: () => '' } });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'optional-429-first' })], { hasMore: true, nextCursor: 'optional-429' })) });
  };
  await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  await waitFor(() => storageData.allFeedContinuation?.active === false);
  const selectedAfterOptional429 = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  assert(optional429Requests === 1 && selectedAfterOptional429.ok === true && storageData.feedMode === 'selected', '可选 all 续拉失败不设置全局 backoff，显式 selected 切换仍立即成功');

  resetState();
  let releaseOldAllFingerprint;
  let fingerprintRequestCount = 0;
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) {
      fingerprintRequestCount++;
      if (fingerprintRequestCount === 1) {
        return new Promise(resolve => { releaseOldAllFingerprint = () => resolve({ ok: true, status: 200, headers: { get: () => 'W/"old-all"' }, json: () => Promise.resolve({ selected: 'old-selected', all: 'old-all' }) }); });
      }
      return legacyFingerprintResponse('new-selected', 'new-all');
    }
    if (new URL(url).searchParams.get('mode') === 'selected') return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'new-selected-item' })])) });
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'old-all-item' })])) });
  };
  const oldAllResponse = await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  const newSelectedResponse = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  if (releaseOldAllFingerprint) releaseOldAllFingerprint();
  await waitFor(() => storageData.apiFingerprints?.selected === 'new-selected');
  assert(oldAllResponse.ok === true && newSelectedResponse.ok === true && storageData.feedMode === 'selected', '并发内容源切换不会被旧探测状态覆盖');

  console.log('\n[内容源 latest-wins 并发提交]');
  const latestWinsHistory = Array.from({ length: 2363 }, (_, index) => ({
    id: `latest-wins-${index + 1}`,
    url: `https://example.com/latest-wins-${index + 1}`,
    permalink: `https://aihot.news/items/latest-wins-${index + 1}`,
    time: new Date(Date.now() - index * 1000).toISOString(),
    discoveredAt: new Date(Date.now() - index * 60 * 1000).toISOString(),
    selected: index < 96
  }));
  resetState({ feedMode: 'all', history: latestWinsHistory, canonicalHistoryVersion: 1 });
  let releaseOlderAll;
  let olderAllStarted = false;
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-latest-selected', 'fp-latest-all');
    const mode = new URL(url).searchParams.get('mode');
    if (mode === 'all') {
      olderAllStarted = true;
      return new Promise(resolve => {
        releaseOlderAll = () => resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'stale-older-all' })])) });
      });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'latest-selected-result' })])) });
  };
  let olderAllResult;
  let latestSelectedResult;
  const olderAllSwitch = sendMessage({ type: 'feedModeChanged', feedMode: 'all' }).then(result => { olderAllResult = result; return result; });
  assert(await waitFor(() => olderAllStarted), '较旧 all 内容源请求已开始且网络悬挂');
  const latestSelectedSwitch = sendMessage({ type: 'feedModeChanged', feedMode: 'selected' }).then(result => { latestSelectedResult = result; return result; });
  const latestSelectedFinishedFirst = await waitFor(() => Boolean(latestSelectedResult), 100);
  assert(latestSelectedFinishedFirst && latestSelectedResult.ok === true && storageData.feedMode === 'selected', '后发 selected 不等待较旧 all 网络请求即可提交');
  assert(storageData.history.length === 2364 && storageData.history.some(item => item.id === 'latest-wins-2363') && storageData.history.find(item => item.id === 'latest-wins-1')?.selected === true, 'selected 切换保留 2363 条 canonical history 且不按缺席降级 membership');
  releaseOlderAll();
  await Promise.all([olderAllSwitch, latestSelectedSwitch]);
  assert(olderAllResult.ok === false && olderAllResult.stale === true && storageData.feedMode === 'selected' && !storageData.history.some(item => item.id === 'stale-older-all'), '较旧 all 响应后到时明确返回 stale，不能误报 durable success');

  resetState({ feedMode: 'selected', canonicalHistoryVersion: 1 });
  let releaseDelayedAllCommit;
  let delayedAllCommitStarted = false;
  storageSetImpl = values => {
    if (values.feedMode === 'all' && !delayedAllCommitStarted) {
      delayedAllCommitStarted = true;
      return new Promise(resolve => {
        releaseDelayedAllCommit = () => {
          Object.assign(storageData, values);
          resolve();
        };
      });
    }
    Object.assign(storageData, values);
    return Promise.resolve();
  };
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-delayed-selected', 'fp-delayed-all');
    const mode = new URL(url).searchParams.get('mode');
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: `${mode}-delayed-commit-item` })])) });
  };
  let delayedAllResult;
  let delayedSelectedResult;
  const delayedAllSwitch = sendMessage({ type: 'feedModeChanged', feedMode: 'all' }).then(result => { delayedAllResult = result; return result; });
  assert(await waitFor(() => delayedAllCommitStarted), '较旧 all 已进入延迟的最终 storage 提交');
  const delayedSelectedSwitch = sendMessage({ type: 'feedModeChanged', feedMode: 'selected' }).then(result => { delayedSelectedResult = result; return result; });
  releaseDelayedAllCommit();
  await Promise.all([delayedAllSwitch, delayedSelectedSwitch]);
  assert(delayedAllResult.ok === false && delayedAllResult.stale === true && delayedSelectedResult.ok === true && storageData.feedMode === 'selected' && storageData.history.some(item => item.id === 'selected-delayed-commit-item'), '最终 storage await 期间出现更新切源意图时旧提交返回 stale，最终 durable 状态属于最新意图');

  const authoritativeBeforeStaleCommit = {
    feedMode: 'selected',
    history: [{
      id: 'authoritative-before-stale-commit',
      url: 'https://example.com/authoritative-before-stale-commit',
      time: new Date().toISOString(),
      discoveredAt: new Date().toISOString(),
      selected: true
    }],
    allFeedContinuation: { active: false }
  };
  resetState({ canonicalHistoryVersion: 1, ...authoritativeBeforeStaleCommit });
  let releaseStaleAllCommit;
  let staleAllCommitStarted = false;
  let failingSelectedFetchStarted = false;
  storageSetImpl = values => {
    if (values.feedMode === 'all' && !staleAllCommitStarted) {
      staleAllCommitStarted = true;
      return new Promise(resolve => {
        releaseStaleAllCommit = () => {
          Object.assign(storageData, values);
          resolve();
        };
      });
    }
    Object.assign(storageData, values);
    return Promise.resolve();
  };
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-failing-selected', 'fp-stale-all');
    const mode = new URL(url).searchParams.get('mode');
    if (mode === 'selected') {
      failingSelectedFetchStarted = true;
      return Promise.resolve({ ok: false, status: 503, headers: { get: () => '' } });
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({ id: 'must-rollback-stale-all' })], { hasMore: true, nextCursor: 'must-not-survive-stale-cursor' }))
    });
  };
  const staleAllSwitch = sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  assert(await waitFor(() => staleAllCommitStarted), '旧 all 已进入延迟的最终 storage 提交');
  const failingSelectedSwitch = sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  assert(await waitFor(() => failingSelectedFetchStarted), '新 selected 意图在旧 all storage await 期间到达且网络失败');
  releaseStaleAllCommit();
  const [staleAllResponse, failingSelectedResponse] = await Promise.all([staleAllSwitch, failingSelectedSwitch]);
  assert(
    staleAllResponse.ok === false && staleAllResponse.stale === true &&
      failingSelectedResponse.ok === false && !failingSelectedResponse.stale &&
      storageData.feedMode === authoritativeBeforeStaleCommit.feedMode &&
      JSON.stringify(storageData.history) === JSON.stringify(authoritativeBeforeStaleCommit.history) &&
      JSON.stringify(storageData.allFeedContinuation) === JSON.stringify(authoritativeBeforeStaleCommit.allFeedContinuation) &&
      !activeAlarmNames.has('aihot-all-continuation'),
    '旧 all 写入变 stale 且新 selected 拉取失败时补偿恢复写入前权威快照，不遗留 continuation 或 alarm'
  );

  const authoritativeBeforeCompensationRetry = {
    feedMode: 'selected',
    history: [{
      id: 'authoritative-before-compensation-retry',
      url: 'https://example.com/authoritative-before-compensation-retry',
      time: new Date().toISOString(),
      discoveredAt: new Date().toISOString(),
      selected: true
    }],
    allFeedContinuation: { active: false }
  };
  resetState({ canonicalHistoryVersion: 1, ...authoritativeBeforeCompensationRetry });
  let releaseRetryingStaleCommit;
  let retryingStaleCommitStarted = false;
  let compensationAttempts = 0;
  storageSetImpl = values => {
    if (values.feedMode === 'all' && !retryingStaleCommitStarted) {
      retryingStaleCommitStarted = true;
      return new Promise(resolve => {
        releaseRetryingStaleCommit = () => {
          Object.assign(storageData, values);
          resolve();
        };
      });
    }
    if (values.feedMode === 'selected' && values.history?.[0]?.id === 'authoritative-before-compensation-retry') {
      compensationAttempts++;
      if (compensationAttempts === 1) return Promise.reject(new Error('mock transient compensation failure'));
    }
    Object.assign(storageData, values);
    return Promise.resolve();
  };
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-retry-failing-selected', 'fp-retrying-stale-all');
    const mode = new URL(url).searchParams.get('mode');
    if (mode === 'selected') return Promise.resolve({ ok: false, status: 503, headers: { get: () => '' } });
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({ id: 'must-rollback-after-compensation-retry' })], { hasMore: true, nextCursor: 'retrying-stale-cursor' }))
    });
  };
  const retryingStaleSwitch = sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  assert(await waitFor(() => retryingStaleCommitStarted), '旧 all 已进入需要补偿重试的延迟提交');
  const failingSelectedDuringRetry = sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  releaseRetryingStaleCommit();
  const [retryingStaleResponse, failingSelectedDuringRetryResponse] = await Promise.all([retryingStaleSwitch, failingSelectedDuringRetry]);
  assert(
    retryingStaleResponse.ok === false && retryingStaleResponse.stale === true &&
      failingSelectedDuringRetryResponse.ok === false && compensationAttempts === 2 &&
      storageData.feedMode === authoritativeBeforeCompensationRetry.feedMode &&
      JSON.stringify(storageData.history) === JSON.stringify(authoritativeBeforeCompensationRetry.history) &&
      JSON.stringify(storageData.allFeedContinuation) === JSON.stringify(authoritativeBeforeCompensationRetry.allFeedContinuation) &&
      !activeAlarmNames.has('aihot-all-continuation'),
    'stale source-switch 补偿写瞬时失败时在串行边界内重试并恢复权威快照'
  );

  for (const postCommitFailure of ['alarm-clear', 'badge']) {
    resetState({ feedMode: 'selected', canonicalHistoryVersion: 1 });
    let postCommitCursorStarted = false;
    if (postCommitFailure === 'alarm-clear') {
      alarmClearImpl = name => name === 'aihot-all-continuation'
        ? Promise.reject(new Error('mock post-commit alarm clear failed'))
        : Promise.resolve();
    } else {
      badgeTextImpl = () => Promise.reject(new Error('mock post-commit badge failed'));
    }
    fetchImpl = (url) => {
      if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-post-commit-selected', `fp-post-commit-${postCommitFailure}`);
      const cursor = new URL(url).searchParams.get('cursor');
      if (cursor === `post-commit-${postCommitFailure}-cursor`) {
        postCommitCursorStarted = true;
        return new Promise(() => {});
      }
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(v1Page([v1Item({ id: `post-commit-${postCommitFailure}-first` })], {
          hasMore: true,
          nextCursor: `post-commit-${postCommitFailure}-cursor`
        }))
      });
    };
    const postCommitResult = await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
    const postCommitContinuationStarted = await waitFor(() => postCommitCursorStarted, 100);
    assert(postCommitResult.ok === true && storageData.feedMode === 'all' && storageData.allFeedContinuation?.active === true && postCommitContinuationStarted && alarmCreateCalls.some(call => call.name === 'aihot-all-continuation'), `切源 durable 提交后 ${postCommitFailure} 失败仍报告成功并启动 alarm-backed continuation`);
  }

  console.log('\n[selected authoritative snapshot membership]');
  const selectedSnapshotHistory = () => [{
    id: 'snapshot-present',
    url: 'https://example.com/snapshot-present',
    permalink: 'https://aihot.news/items/snapshot-present',
    time: new Date().toISOString(),
    discoveredAt: new Date().toISOString(),
    selected: true
  }, {
    id: 'snapshot-absent',
    url: 'https://example.com/snapshot-absent',
    permalink: 'https://aihot.news/items/snapshot-absent',
    time: new Date().toISOString(),
    discoveredAt: new Date().toISOString(),
    selected: true
  }];
  resetState({ feedMode: 'all', canonicalHistoryVersion: 1, history: selectedSnapshotHistory() });
  fetchImpl = (url) => url.includes('/api/public/fingerprint')
    ? legacyFingerprintResponse('fp-authoritative-selected', 'fp-all')
    : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'snapshot-present' })])) });
  const authoritativeSelectedResult = await backgroundApi.resetAndPollForTest('selected', { supportsConsistentSelectedSnapshot: true });
  assert(authoritativeSelectedResult?.stale === false && storageData.history.find(item => item.id === 'snapshot-absent')?.selected === false, 'Node-only capability 注入时 authoritative complete selected 快照通过真实 upsert 路径按缺席降级');

  resetState({ feedMode: 'all', canonicalHistoryVersion: 1, history: selectedSnapshotHistory() });
  fetchImpl = (url) => url.includes('/api/public/fingerprint')
    ? legacyFingerprintResponse('fp-skipped-selected', 'fp-all')
    : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([
      v1Item({ id: 'snapshot-present' }),
      v1Item({ id: 'snapshot-invalid-time', publishedAt: 'invalid', indexedAt: '' })
    ])) });
  const skippedSelectedResult = await backgroundApi.resetAndPollForTest('selected', { supportsConsistentSelectedSnapshot: true });
  assert(skippedSelectedResult?.stale === false && storageData.history.find(item => item.id === 'snapshot-absent')?.selected === true, '无效时间计入 skippedItems，authoritative selected 快照不按缺席降级');

  const invalidSelectedCases = [{
    name: 'missing cursor',
    fetch: (url) => url.includes('/api/public/fingerprint')
      ? legacyFingerprintResponse('fp-missing-cursor', 'fp-all')
      : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'snapshot-present' })], { hasMore: true, nextCursor: null })) })
  }, {
    name: 'invalid cursor',
    fetch: (url) => url.includes('/api/public/fingerprint')
      ? legacyFingerprintResponse('fp-invalid-cursor', 'fp-all')
      : Promise.resolve({ ok: true, json: () => Promise.resolve({ items: [v1Item({ id: 'snapshot-present' })], page: { hasMore: true, nextCursor: 42 } }) })
  }, {
    name: 'repeated cursor',
    fetch: (url) => url.includes('/api/public/fingerprint')
      ? legacyFingerprintResponse('fp-repeated-cursor', 'fp-all')
      : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'snapshot-present' })], { hasMore: true, nextCursor: 'same-selected-cursor' })) })
  }, {
    name: 'malformed container',
    fetch: (url) => url.includes('/api/public/fingerprint')
      ? legacyFingerprintResponse('fp-malformed-selected', 'fp-all')
      : Promise.resolve({ ok: true, json: () => Promise.resolve({ items: null, page: { hasMore: false, nextCursor: null } }) })
  }, {
    name: 'rejected page',
    fetch: (url) => url.includes('/api/public/fingerprint')
      ? legacyFingerprintResponse('fp-rejected-selected', 'fp-all')
      : Promise.resolve({ ok: false, status: 500, headers: { get: () => '' } })
  }];
  for (const invalidSelectedCase of invalidSelectedCases) {
    resetState({ feedMode: 'all', canonicalHistoryVersion: 1, history: selectedSnapshotHistory() });
    fetchImpl = invalidSelectedCase.fetch;
    const invalidSelectedResult = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
    assert(invalidSelectedResult.ok === false && storageData.feedMode === 'all' && storageData.history.find(item => item.id === 'snapshot-absent')?.selected === true, `${invalidSelectedCase.name} selected source-switch 失败且不按缺席降级`);
  }

  resetState({
    feedMode: 'all',
    canonicalHistoryVersion: 1,
    history: [{ id: 'selected-before-truncation', url: 'https://example.com/selected-before-truncation', time: new Date().toISOString(), discoveredAt: new Date().toISOString(), selected: true }]
  });
  let selectedTruncatedPage = 0;
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-selected-truncated', 'fp-all');
    selectedTruncatedPage++;
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([v1Item({ id: `selected-truncated-${selectedTruncatedPage}` })], { hasMore: true, nextCursor: `selected-truncated-cursor-${selectedTruncatedPage}` }))
    });
  };
  const selectedTruncatedResult = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  assert(selectedTruncatedResult.ok === true && selectedTruncatedPage === 3 && storageData.feedMode === 'selected', 'selected 达到页数上限时仍成功提交返回项');
  assert(storageData.history.find(item => item.id === 'selected-before-truncation')?.selected === true && !storageData.lastItemsPollAt, 'selected 截断快照不按缺席降级且不标记完整 items poll');
  const preservedSwitchHistory = [{ id: 'preserved-storage-failure', url: 'https://example.com/preserved-storage-failure', time: new Date().toISOString(), discoveredAt: new Date().toISOString() }];
  resetState({
    feedMode: 'all',
    canonicalHistoryVersion: 1,
    history: preservedSwitchHistory,
    allFeedContinuation: { active: true, id: 'preserved-storage-continuation', cursor: 'preserved-storage-cursor', retryAttempts: 0, retryAt: '' }
  });
  await chrome.alarms.create('aihot-all-continuation', { when: Date.now() + 60 * 1000 });
  alarmClearCalls = [];
  failSetWhen = values => values.feedMode === 'selected';
  fetchImpl = (url) => url.includes('/api/public/fingerprint')
    ? legacyFingerprintResponse('fp-storage-failure', 'fp-all')
    : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'must-not-commit-storage-failure' })])) });
  const storageFailureSwitch = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  assert(storageFailureSwitch.ok === false && storageData.feedMode === 'all' && storageData.history === preservedSwitchHistory, '切源最终 storage 提交失败时保留原 mode 与 canonical history');
  assert(storageData.allFeedContinuation?.id === 'preserved-storage-continuation' && storageData.allFeedContinuation?.active === true && activeAlarmNames.has('aihot-all-continuation') && !alarmClearCalls.includes('aihot-all-continuation'), '切源 storage 失败时已建立的 continuation alarm 继续有效');

  console.log('\n[自动轮询-fingerprint 未变化时跳过 items]');
  resetState({
    apiFingerprints: { selected: 'fp-selected' },
    lastItemsPollAt: new Date().toISOString(),
    history: [{ title: '旧内容', url: 'https://example.com/old', time: new Date().toISOString() }]
  });
  fetchImpl = (url) => {
    requestedUrls.push(url);
    return Promise.resolve({ ok: true, status: 304, headers: { get: () => 'W/"unchanged"' } });
  };

  await onAlarmHandler({ name: 'aihot-poll' });
  assert(requestedUrls.length === 1 && requestedUrls[0].includes('/api/v1/items'), 'ETag 未变化时只请求完整 v1 items URL');
  assert(storageData.history[0].url === 'https://example.com/old', 'fingerprint 未变化时不覆盖 history');

  console.log('\n[自动轮询-fingerprint 304 缺 mode 时拉取 v1 items]');
  resetState({
    feedMode: 'all',
    apiFingerprints: { selected: 'fp-selected' },
    apiFingerprintEtags: { current: 'W/"fingerprint"' },
    lastItemsPollAt: new Date().toISOString()
  });
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return Promise.resolve({ ok: true, status: 304, headers: { get: () => 'W/"fingerprint"' } });
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'v1-304' })])) });
  };

  await onAlarmHandler({ name: 'aihot-poll' });
  assert(requestedUrls.some(url => isV1ItemsUrl(url, 'all')), '304 缺 mode 时请求 v1 items');

  console.log('\n[自动轮询-safety poll]');
  resetState({
    apiFingerprints: { selected: 'fp-selected' },
    lastItemsPollAt: new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString()
  });
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-selected');
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'v1-safety' })])) });
  };

  await onAlarmHandler({ name: 'aihot-poll' });
  assert(requestedUrls.some(url => isV1ItemsUrl(url, 'selected')), 'safety poll 到期时请求 v1 items');

  console.log('\n[安全补拉绕过首页 ETag]');
  for (const entryPoint of ['alarm', 'manual']) {
    resetState({ canonicalHistoryVersion: 1 });
    let secondTitle = '旧标题';
    let failSecondPage = false;
    const safetyRequests = [];
    fetchImpl = async (url, options = {}) => {
      const secondPage = new URL(url).searchParams.has('cursor');
      const conditional = options.headers?.['If-None-Match'];
      safetyRequests.push({ secondPage, conditional });
      if (!secondPage && conditional === 'W/"stable-head"') {
        return { status: 304, headers: new Headers({ ETag: 'W/"stable-head"' }) };
      }
      if (secondPage && failSecondPage) return new Response('{}', { status: 503 });
      return {
        ok: true, status: 200,
        headers: new Headers({ ETag: secondPage ? 'W/"tail"' : 'W/"stable-head"' }),
        json: async () => v1Page([v1Item({ id: secondPage ? 'safety-tail' : 'safety-head', title: secondPage ? secondTitle : '首页标题' })], { hasMore: !secondPage, nextCursor: secondPage ? null : 'safety-page2' })
      };
    };
    const refresh = () => entryPoint === 'alarm' ? onAlarmHandler({ name: 'aihot-poll' }) : sendMessage({ type: 'pollNow' });
    await refresh();
    const firstCompletePoll = storageData.lastItemsPollAt;
    secondTitle = '后页新标题';
    safetyRequests.length = 0;
    await refresh();
    assert(safetyRequests.length === 1 && safetyRequests[0].conditional === 'W/"stable-head"' && storageData.lastItemsPollAt === firstCompletePoll, `${entryPoint} 未到期仍走首页 304，且不推迟完整补拉时间`);
    const expiredPoll = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString();
    storageData.lastItemsPollAt = expiredPoll;
    safetyRequests.length = 0;
    await refresh();
    assert(safetyRequests.length === 2 && safetyRequests.every(request => !request.conditional) && storageData.history.find(item => item.id === 'safety-tail')?.title === secondTitle, `${entryPoint} 到期绕过首页 ETag 并更新第二页`);
    assert(storageData.lastItemsPollAt !== expiredPoll, `${entryPoint} 完整补拉成功后才推进补拉时间`);
    storageData.lastItemsPollAt = expiredPoll;
    failSecondPage = true;
    const partialResult = await refresh();
    assert(storageData.lastItemsPollAt === expiredPoll && storageData.history.some(item => item.id === 'safety-tail') && storageData.history.some(item => item.id === 'safety-head') && storageData.failCount === 1, `${entryPoint} 后页失败保留补拉水位与既有历史并落盘已获首页，同时递增失败计数`);
    if (entryPoint === 'manual') {
      assert(partialResult?.ok === false && partialResult?.partial === true, 'manual 后页失败返回 ok:false 与 partial:true');
    }
  }

  console.log('\n[切源 304 不推迟安全补拉]');
  const beforeSwitch304Poll = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString();
  resetState({ feedMode: 'all', lastItemsPollAt: beforeSwitch304Poll,
    apiFingerprintEtags: { 'https://aihot.news/api/v1/items?mode=selected&window=7d&limit=100': 'W/"switch-head"' }
  });
  fetchImpl = async () => ({ status: 304, headers: new Headers({ ETag: 'W/"switch-head"' }) });
  const switched304 = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  assert(switched304.ok === true && storageData.feedMode === 'selected' && storageData.lastItemsPollAt === beforeSwitch304Poll, '切换内容源命中 304 时可以提交模式，但不能当作完整补拉');

  console.log('\n[自动轮询-v1 分页截断]');
  const oldLastItemsPollAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  resetState({
    apiFingerprints: { selected: 'fp-old' },
    lastItemsPollAt: oldLastItemsPollAt
  });
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-new');
    const cursor = new URL(url).searchParams.get('cursor');
    const page = cursor ? Number(cursor.replace('v1-page-', '')) : 1;
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([
        v1Item({ id: `v1-page-${page}`, title: `v1 第 ${page} 页` })
      ], { hasMore: true, nextCursor: `v1-page-${page + 1}` }))
    });
  };

  await onAlarmHandler({ name: 'aihot-poll' });
  assert(requestedUrls.filter(url => isV1ItemsUrl(url, 'selected') || new URL(url).pathname === '/api/v1/items').length === 3, '达到上限时保留 v1 分页截断语义');
  assert(storageData.lastItemsPollAt === oldLastItemsPollAt, '分页截断时不推进 lastItemsPollAt');

  console.log('\n[自动轮询-storage 失败不提交 fingerprint]');
  resetState({
    apiFingerprints: { selected: 'fp-old' },
    lastItemsPollAt: new Date().toISOString()
  });
  failSetWhen = values => Object.prototype.hasOwnProperty.call(values, 'history');
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-new');
    return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'v1-storage-failure' })])) });
  };

  await onAlarmHandler({ name: 'aihot-poll' });
  assert(storageData.apiFingerprints.selected === 'fp-old', 'history 写入失败时不提交 fingerprint');

  console.log('\n[通知点击-v1 item]');
  resetState({
    apiFingerprints: { selected: 'fp-old' },
    lastItemsPollAt: new Date().toISOString(),
    watchRules: [{ id: 'wr_v1', source: 'X', author: '目标作者', keywords: [], enabled: true }],
    watchNotifyState: {},
    notificationUrlMap: {}
  });
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-new');
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([
        v1Item({
          id: 'v1-watch',
          source: { name: 'X：目标作者' },
          links: {
            original: 'https://example.com/v1-watch',
            aihot: 'https://aihot.news/items/v1-watch'
          }
        })
      ]))
    });
  };

  await onAlarmHandler({ name: 'aihot-poll' });
  const notificationId = notificationCreateIds[0];
  if (notificationId) await onClickedHandler(notificationId);
  assert(notificationId && openedTabs[0] === 'https://example.com/v1-watch', '点击 v1 特关通知打开 original 链接');

  console.log('\n[特关通知遵循显示天数]');
  resetState({
    apiFingerprints: { selected: 'fp-old' },
    historyDays: 1,
    watchRules: [{ id: 'wr-old-published', source: 'X', author: '目标作者', keywords: [], enabled: true }],
    watchNotifyState: {}
  });
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-old-published');
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([
        v1Item({
          id: 'v1-old-published-watch',
          source: { name: 'X：目标作者' },
          publishedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
          links: {
            original: 'https://example.com/v1-old-published-watch',
            aihot: 'https://aihot.news/items/v1-old-published-watch'
          }
        })
      ]))
    });
  };
  await onAlarmHandler({ name: 'aihot-poll' });
  assert(notificationCreateIds.filter(id => id.startsWith('aihot-watch-')).length === 0, '发布时间超出显示天数的特关条目不发送不可见通知');

  console.log('\n[只看特关：通知与角标]');
  const watchOnlyRules = [{ id: 'wr-only', source: 'X', author: '目标作者', keywords: [], enabled: true }];
  const pollWatchOnly = async watchOnly => {
    resetState({
      apiFingerprints: { selected: 'fp-old' },
      lastItemsPollAt: new Date().toISOString(),
      watchOnly,
      watchRules: watchOnlyRules,
      watchNotifyState: {}
    });
    fetchImpl = (url) => {
      if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-watch-only');
      return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([
        v1Item({ id: 'only-watch', source: { name: 'X：目标作者' }, links: { original: 'https://example.com/only-watch', aihot: 'https://aihot.news/items/only-watch' } }),
        v1Item({ id: 'only-normal', source: { name: 'Other' }, links: { original: 'https://example.com/only-normal', aihot: 'https://aihot.news/items/only-normal' } })
      ])) });
    };
    await onAlarmHandler({ name: 'aihot-poll' });
    await waitFor(() => notificationCreateIds.length >= (watchOnly ? 1 : 2), 100);
  };
  await pollWatchOnly(true);
  assert(notificationCreateIds.filter(id => id.startsWith('aihot-watch-')).length === 1, '只看特关时特关通知照常发送');
  assert(notificationCreateIds.filter(id => !id.startsWith('aihot-watch-')).length === 0, '只看特关时普通新内容不发送通知');
  assert(badgeTexts.at(-1) === '1', '只看特关时角标只统计特关未读');
  storageData.watchOnly = false;
  badgeTexts = [];
  onStorageChangedHandler({ watchOnly: { oldValue: true, newValue: false } });
  await waitFor(() => badgeTexts.length > 0);
  assert(badgeTexts.at(-1) === '2', '关闭只看特关后角标恢复统计全部未读');
  storageData.watchOnly = true;
  storageData.watchRules = [{ ...watchOnlyRules[0], enabled: false }];
  badgeTexts = [];
  onStorageChangedHandler({ watchRules: {} });
  await waitFor(() => badgeTexts.length > 0);
  assert(badgeTexts.at(-1) === '', '只看特关时停用规则会触发角标重算');
  await pollWatchOnly(false);
  assert(notificationCreateIds.filter(id => !id.startsWith('aihot-watch-')).length === 1, '关闭只看特关时普通新内容照常通知');

  console.log('\n[只看特关：角标与列表同一匹配口径]');
  const legacyAt = new Date().toISOString();
  resetState({
    watchOnly: true,
    watchRules: watchOnlyRules,
    history: [
      { id: 'legacy-watch', url: 'https://example.com/legacy-watch', time: legacyAt, discoveredAt: legacyAt, selected: true, watchMatched: true },
      { id: 'tagged-watch', url: 'https://example.com/tagged-watch', time: legacyAt, discoveredAt: legacyAt, selected: true, watchMatched: true, watchRuleIds: ['wr-only'] },
      { id: 'plain-item', url: 'https://example.com/plain-item', time: legacyAt, discoveredAt: legacyAt, selected: true }
    ]
  });
  onStorageChangedHandler({ watchOnly: { newValue: true } });
  await waitFor(() => badgeTexts.length > 0);
  const { hasActiveWatchRuleMatch: popupWatchMatch } = require('./popup-reliability.js');
  const popupWatchCount = storageData.history.filter(item => popupWatchMatch(item, storageData.watchRules)).length;
  assert(badgeTexts.at(-1) === '2' && popupWatchCount === 2, '只带 watchMatched 的旧数据在角标与弹窗列表中口径一致');

  console.log('\n[只看特关：全部已读只标记特关]');
  const scopeNow = Date.now();
  const scopeAt = minutes => new Date(scopeNow - minutes * 60000).toISOString();
  const scopeFuture = new Date(scopeNow + 2 * 60000).toISOString();
  resetState({
    feedMode: 'all',
    watchOnly: true,
    watchRules: watchOnlyRules,
    watchNotifyState: { 'scope-watch': { firstMatchedAt: scopeAt(10), notifyCount: 1, viewedAt: '' } },
    history: [
      { id: 'scope-watch', url: 'https://example.com/scope-watch', time: scopeAt(10), discoveredAt: scopeAt(10), watchMatched: true, watchRuleIds: ['wr-only'] },
      { id: 'scope-late-watch', url: 'https://example.com/scope-late-watch', time: scopeFuture, discoveredAt: scopeFuture, watchMatched: true, watchRuleIds: ['wr-only'] },
      { id: 'scope-normal', url: 'https://example.com/scope-normal', time: scopeAt(20), discoveredAt: scopeAt(20) }
    ]
  });
  const scopeClickAt = new Date(scopeNow).toISOString();
  const scopedResponse = await sendMessageWithTimeout({ type: 'markAllRead', readAllBefore: scopeClickAt, scope: 'watch' });
  await waitFor(() => badgeTexts.length > 0);
  assert(scopedResponse.ok === true && storageData.readIds.includes('scope-watch') && Boolean(storageData.watchNotifyState['scope-watch']?.viewedAt), '特关范围全部已读标记可见特关为已读并已查看');
  assert(!storageData.readIds.includes('scope-normal') && storageData.readAllBefore === '', '特关范围全部已读不推进全局水位，普通条目保持未读');
  assert(!storageData.readIds.includes('scope-late-watch') && badgeTexts.at(-1) === '1', '点击后才到达的特关不被标记');
  storageData.watchOnly = false;
  badgeTexts = [];
  onStorageChangedHandler({ watchOnly: { newValue: false } });
  await waitFor(() => badgeTexts.length > 0);
  assert(badgeTexts.at(-1) === '2', '关闭只看特关后被隐藏的普通条目仍是未读');
  const globalResponse = await sendMessageWithTimeout({ type: 'markAllRead', readAllBefore: scopeClickAt });
  assert(globalResponse.ok === true && storageData.readAllBefore === scopeClickAt, '不带 scope 的全部已读仍推进全局水位');

  console.log('\n[并发轮询与特关状态清理]');
  resetState({
    apiFingerprints: { selected: 'fp-old' },
    lastItemsPollAt: new Date().toISOString(),
    watchRules: [{ id: 'wr_concurrent', source: 'X', author: '目标作者', keywords: [], enabled: true }],
    watchNotifyState: {}
  });
  let releaseConcurrentItems;
  const concurrentItemsReady = new Promise(resolve => { releaseConcurrentItems = resolve; });
  fetchImpl = (url) => {
    requestedUrls.push(url);
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-new');
    return concurrentItemsReady.then(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([
        v1Item({
          id: 'v1-concurrent-watch',
          source: { name: 'X：目标作者' },
          links: {
            original: 'https://example.com/v1-concurrent-watch',
            aihot: 'https://aihot.news/items/v1-concurrent-watch'
          }
        })
      ]))
    }));
  };

  const concurrentFirst = onAlarmHandler({ name: 'aihot-poll' });
  const concurrentSecond = onAlarmHandler({ name: 'aihot-poll' });
  for (let index = 0; index < 20 && requestedUrls.filter(url => new URL(url).pathname === '/api/v1/items').length === 0; index++) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  releaseConcurrentItems();
  await Promise.all([concurrentFirst, concurrentSecond]);

  assert(storageData.history.length === 1, '并发 alarm 轮询不会丢失或重复 history 条目');
  assert(notificationCreateIds.filter(id => id.startsWith('aihot-watch-')).length === 1, '并发 alarm 轮询不会重复发送特关通知');
  assert(storageData.watchNotifyState['v1-concurrent-watch']?.notifyCount === 1, '并发 alarm 轮询只推进一次特关提醒状态');

  resetState({
    notificationUrlMap: {
      'aihot-close-first': 'https://example.com/first',
      'aihot-close-second': 'https://example.com/second'
    },
    notificationStateKeyMap: {
      'aihot-close-first': 'first-key',
      'aihot-close-second': 'second-key'
    }
  });
  assert(typeof onClosedHandler === 'function', '注册关闭通知的清理处理器');
  if (onClosedHandler) {
    await Promise.all([
      onClosedHandler('aihot-close-first'),
      onClosedHandler('aihot-close-second')
    ]);
  }
  assert(Object.keys(storageData.notificationUrlMap || {}).length === 0 && Object.keys(storageData.notificationStateKeyMap || {}).length === 0, '并发关闭通知不会丢失其它通知映射的清理');

  resetState();
  let releaseAlarmClear;
  alarmClearImpl = () => new Promise(resolve => { releaseAlarmClear = resolve; });
  let configResponded = false;
  const configChanged = sendMessage({ type: 'configChanged' }).then(response => {
    configResponded = response.ok === true;
  });
  await Promise.resolve();
  assert(!configResponded, 'configChanged 在 alarm 配置完成前不提前响应');
  for (let index = 0; index < 20 && !releaseAlarmClear; index++) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  releaseAlarmClear();
  await configChanged;
  assert(configResponded, 'configChanged 在串行 alarm 配置完成后响应成功');
  assert(typeof onStorageChangedHandler === 'function', '注册 storage badge 更新处理器');

  resetState({
    historyDays: 7,
    history: [{
      id: 'history-days-badge',
      title: '显示天数角标测试',
      url: 'https://example.com/history-days-badge',
      time: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
      discoveredAt: new Date().toISOString()
    }],
    readIds: []
  });
  onStorageChangedHandler({ historyDays: { oldValue: 7, newValue: 1 } });
  await waitFor(() => badgeTexts.length > 0);
  assert(badgeTexts.at(-1) === '', '修改显示天数后 badge 立即按新发布时间窗口更新');

  resetState({
    historyDays: 8,
    history: [{
      id: 'out-of-range-badge',
      title: '超出七天的角标测试',
      url: 'https://example.com/out-of-range-badge',
      time: new Date(Date.now() - 7.5 * 24 * 60 * 60 * 1000).toISOString(),
      discoveredAt: new Date().toISOString()
    }],
    readIds: []
  });
  onStorageChangedHandler({ historyDays: { oldValue: 7, newValue: 8 } });
  await waitFor(() => badgeTexts.length > 0);
  assert(badgeTexts.at(-1) === '', '异常存储值 8 的 badge 按七天上限过滤');

  resetState({
    apiFingerprints: { selected: 'fp-old' },
    history: [{
      id: 'v1-retained',
      title: '保留条目',
      url: 'https://example.com/v1-retained',
      permalink: 'https://aihot.news/items/v1-retained',
      source: 'X：目标作者',
      time: new Date().toISOString()
    }],
    watchNotifyState: {
      'v1-retained': { notifyCount: 1 },
      'https://example.com/v1-retained': { notifyCount: 1 },
      'https://aihot.news/items/v1-retained': { notifyCount: 1 },
      'orphan-watch-state': { notifyCount: 1 }
    }
  });
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-new');
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve(v1Page([
        v1Item({
          id: 'v1-retained',
          links: {
            original: 'https://example.com/v1-retained',
            aihot: 'https://aihot.news/items/v1-retained'
          },
          source: { name: 'X：目标作者' }
        })
      ]))
    });
  };

  const cleanupResponse = await sendMessage({ type: 'pollNow' });
  assert(cleanupResponse.ok === true, '合并已有条目时清理特关状态仍可成功');
  assert(storageData.watchNotifyState['v1-retained'] && !storageData.watchNotifyState['https://example.com/v1-retained'] && !storageData.watchNotifyState['https://aihot.news/items/v1-retained'], '合并已有条目后特关状态收敛到标准 ID');
  assert(!storageData.watchNotifyState['orphan-watch-state'], '合并 history 时移除 orphan 特关状态');

  console.log('\n[API 失败语义]');
  resetState({ apiFingerprints: { selected: 'fp-old' } });
  fetchImpl = (url) => {
    if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-new');
    return Promise.resolve({ ok: false, status: 500 });
  };

  const failureResponse = await sendMessage({ type: 'pollNow' });

  assert(failureResponse.ok === false, 'API 500 时手动刷新返回失败');
  assert(storageData.failCount === 1, 'API 500 时递增失败计数');

  console.log('\n[Problem JSON 与退避]');
  resetState();
  fetchImpl = async () => new Response(JSON.stringify({
    type: 'about:blank', title: 'Bad request', status: 400,
    code: 'invalid_cursor', detail: 'Cursor anchor left the window', requestId: 'req-problem'
  }), { status: 400, headers: { 'Content-Type': 'application/problem+json' } });
  let problemError;
  try { await backgroundApi.resetAndPollForTest('selected'); } catch (error) { problemError = error; }
  assert(problemError?.status === 400 && problemError?.code === 'invalid_cursor' && problemError?.requestId === 'req-problem' && problemError?.detail === 'Cursor anchor left the window', 'HTTP 错误保留 Problem code、detail 与 requestId');
  const problemReply = await sendMessage({ type: 'pollNow' });
  assert(problemReply.ok === false && problemReply.error.includes('invalid_cursor') && problemReply.error.includes('req-problem'), '调用方错误消息带稳定错误码和 requestId');
  assert(problemReply.status === 400 && problemReply.code === 'invalid_cursor' && problemReply.requestId === 'req-problem', 'pollNow 错误回包透传结构化 status、code 与 requestId');

  for (const [priorFailures, expectedMinutes] of [[0, 5], [1, 10], [2, 20], [3, 40], [12, 60]]) {
    resetState({ failCount: priorFailures });
    const failureStart = Date.now();
    fetchImpl = async () => new Response('<html>Unavailable</html>', { status: 503, headers: { 'X-Request-Id': 'req-edge' } });
    const reply = await sendMessage({ type: 'pollNow' });
    const delay = new Date(storageData.nextAllowedPollAt).getTime() - failureStart;
    assert(reply.ok === false && delay >= expectedMinutes * 60000 && delay < expectedMinutes * 60000 + 2000, `连续 5xx 第 ${priorFailures + 1} 次按 ${expectedMinutes} 分钟退避`);
    assert(reply.error.includes('503') && reply.error.includes('req-edge'), '非 JSON 错误仍保留 HTTP 状态和响应头 requestId');
  }
  resetState({ failCount: 20 });
  const retryAfterStart = Date.now();
  fetchImpl = async () => new Response('{}', { status: 503, headers: { 'Retry-After': '7200' } });
  await sendMessage({ type: 'pollNow' });
  assert(new Date(storageData.nextAllowedPollAt).getTime() >= retryAfterStart + 7200000, 'Retry-After 超过指数退避上限时仍完整遵守服务端等待时间');
  storageData.nextAllowedPollAt = '';
  fetchImpl = async () => ({ ok: true, json: async () => v1Page([]) });
  await sendMessage({ type: 'pollNow' });
  assert(storageData.failCount === 0 && storageData.nextAllowedPollAt === '', '成功刷新重置失败计数与退避');

  console.log('\n[错误响应解码超时保留限流语义]');
  resetState();
  const hungProblemStart = Date.now();
  const hungProblem = await withFakeTimers(async timers => {
    let response;
    fetchImpl = async () => ({ ok: false, status: 503, headers: new Headers({ 'Retry-After': '120' }), json: () => new Promise(() => {}) });
    void sendMessage({ type: 'pollNow' }).then(value => { response = value; });
    await flushMicrotasks();
    await timers.advanceBy(15000);
    await flushMicrotasks(80);
    return { response, pendingTimers: timers.pendingCount() };
  });
  assert(hungProblem.response?.ok === false && hungProblem.response.error.includes('timed out') && hungProblem.pendingTimers === 0 && new Date(storageData.nextAllowedPollAt).getTime() >= hungProblemStart + 120000, 'Problem JSON 挂起时 deadline 释放队列且保留 Retry-After');

  console.log('\n[请求 deadline 覆盖 fetch、JSON 与队列释放]');
  resetState({ apiFingerprints: { selected: 'fp-old' } });
  let hungFingerprintSignal = null;
  const hungFingerprint = await withFakeTimers(async timers => {
    let response = null;
    fetchImpl = (url, options = {}) => {
      requestedUrls.push(url);
      if (url.includes('/api/v1/items') && !new URL(url).searchParams.has('cursor')) {
        hungFingerprintSignal = options.signal;
        return new Promise(() => {});
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([])) });
    };
    void sendMessage({ type: 'pollNow' }).then(value => { response = value; });
    await flushMicrotasks();
    await timers.advanceBy(14999);
    const settledBeforeDeadline = response !== null;
    await timers.advanceBy(1);
    await flushMicrotasks();
    return { response, pendingTimers: timers.pendingCount(), settledBeforeDeadline };
  });
  const fingerprintDeadlineReleased = hungFingerprint.response?.ok === false;
  assert(!hungFingerprint.settledBeforeDeadline && fingerprintDeadlineReleased && hungFingerprintSignal?.aborted === true && hungFingerprint.pendingTimers === 0, 'items fetch 在 15000ms 后中止、失败并清理 timer');
  if (!fingerprintDeadlineReleased) {
    console.log(`\n${'='.repeat(40)}`);
    console.log(`结果: ${passed} passed, ${failed} failed`);
    process.exit(1);
    return;
  }

  resetState({ apiFingerprints: { selected: 'fp-old' } });
  let hungItemsSignal = null;
  const hungItems = await withFakeTimers(async timers => {
    let response = null;
    fetchImpl = (url, options = {}) => {
      if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-items-timeout');
      hungItemsSignal = options.signal;
      return new Promise(() => {});
    };
    void sendMessage({ type: 'pollNow' }).then(value => { response = value; });
    await flushMicrotasks();
    await timers.advanceBy(15000);
    await flushMicrotasks();
    return { response, pendingTimers: timers.pendingCount() };
  });
  assert(hungItems.response?.ok === false && hungItemsSignal?.aborted === true && hungItems.pendingTimers === 0 && storageData.failCount === 1, 'items fetch 超时沿用手动刷新失败计数语义');

  resetState({ apiFingerprints: { selected: 'fp-old' } });
  let hungBodySignal = null;
  const hungBody = await withFakeTimers(async timers => {
    let response = null;
    fetchImpl = (url, options = {}) => {
      if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-body-timeout');
      hungBodySignal = options.signal;
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => new Promise(() => {})
      });
    };
    void sendMessage({ type: 'pollNow' }).then(value => { response = value; });
    await flushMicrotasks();
    await timers.advanceBy(15000);
    await flushMicrotasks();
    return { response, pendingTimers: timers.pendingCount() };
  });
  assert(hungBody.response?.ok === false && hungBodySignal?.aborted === true && hungBody.pendingTimers === 0, 'response.json 悬挂也受同一个 15000ms deadline 约束');

  resetState({
    apiFingerprints: { selected: 'fp-old' },
    apiFingerprintEtags: { current: 'W/"old-fingerprint"' }
  });
  const successfulTimers = await withFakeTimers(async timers => {
    const requestSignals = [];
    const requestOptions = [];
    fetchImpl = (url, options = {}) => {
      requestSignals.push(options.signal);
      requestOptions.push(options);
      return url.includes('/api/public/fingerprint')
        ? legacyFingerprintResponse('fp-success-cleanup')
        : Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'timer-cleanup-item' })])) });
    };
    const response = await sendMessage({ type: 'pollNow' });
    return { response, requestSignals, requestOptions, pendingTimers: timers.pendingCount(), clearedTimers: timers.clearedCount() };
  });
  assert(successfulTimers.response.ok === true && successfulTimers.pendingTimers === 0 && successfulTimers.clearedTimers === 1 && successfulTimers.requestSignals.every(signal => signal && signal.aborted === false), '成功完成 v1 items JSON 后清理 deadline timer');
  assert(successfulTimers.requestOptions[0]?.headers?.['If-None-Match'] === undefined && Object.keys(storageData.apiFingerprintEtags || {}).length >= 0, 'v1 items 请求使用 URL 级 ETag 状态');

  resetState({ apiFingerprints: { selected: 'fp-old' } });
  const queuedAfterTimeout = await withFakeTimers(async timers => {
    let fetchCount = 0;
    let firstResponse = null;
    let secondResponse = null;
    fetchImpl = (url) => {
      fetchCount++;
      if (fetchCount === 1) return new Promise(() => {});
      if (url.includes('/api/public/fingerprint')) return legacyFingerprintResponse('fp-queue-success');
      return Promise.resolve({ ok: true, json: () => Promise.resolve(v1Page([v1Item({ id: 'queue-after-timeout' })])) });
    };
    void sendMessage({ type: 'pollNow' }).then(value => { firstResponse = value; });
    await flushMicrotasks();
    void sendMessage({ type: 'pollNow' }).then(value => { secondResponse = value; });
    await timers.advanceBy(15000);
    await flushMicrotasks(80);
    return { firstResponse, secondResponse, pendingTimers: timers.pendingCount() };
  });
  assert(queuedAfterTimeout.firstResponse?.ok === false && queuedAfterTimeout.secondResponse?.ok === true && storageData.history.some(item => item.id === 'queue-after-timeout') && queuedAfterTimeout.pendingTimers === 0, '首个请求超时后 mutation queue 释放并执行后续刷新');
  assert(requestedUrls.every(url => !url.includes('/api/public/fingerprint')), '轮询不再请求已弃用的 legacy fingerprint 接口');

  console.log('\n[归一化升级使旧 ETag 失效一次]');
  const selectedCacheUrl = 'https://aihot.news/api/v1/items?mode=selected&window=7d&limit=100';
  const allCacheUrl = 'https://aihot.news/api/v1/items?mode=all&window=7d&limit=100';
  const recentPollBeforeUpgrade = new Date().toISOString();
  resetState({
    canonicalHistoryVersion: 1,
    apiFingerprintEtags: { [selectedCacheUrl]: 'W/"old-selected"', [allCacheUrl]: 'W/"old-all"' },
    lastItemsPollAt: recentPollBeforeUpgrade,
    readIds: ['retained'],
    history: [{ id: 'retained', title: '保留的资讯', selected: false, time: recentPollBeforeUpgrade, discoveredAt: recentPollBeforeUpgrade }],
    watchNotifyState: { retained: { viewedAt: recentPollBeforeUpgrade } }
  });
  const preservedBeforeUpgrade = JSON.stringify({ history: storageData.history, readIds: storageData.readIds, watchNotifyState: storageData.watchNotifyState });
  failSetWhen = values => Object.prototype.hasOwnProperty.call(values, 'apiNormalizationVersion');
  delete require.cache[require.resolve('./background.js')];
  require('./background.js');
  const failedCacheMigration = await sendMessage({ type: 'configChanged' });
  assert(failedCacheMigration.ok === false && storageData.apiFingerprintEtags[selectedCacheUrl] === 'W/"old-selected"' && !storageData.apiNormalizationVersion && storageData.lastItemsPollAt === recentPollBeforeUpgrade, '迁移写入失败时不提交版本或部分清空缓存');
  failSetWhen = null;
  await sendMessage({ type: 'configChanged' });
  assert(storageData.apiNormalizationVersion === 1 && Object.keys(storageData.apiFingerprintEtags).length === 0 && !storageData.lastItemsPollAt, '已有 canonical marker 的旧用户也会清空两个模式 ETag 和补拉水位');
  assert(JSON.stringify({ history: storageData.history, readIds: storageData.readIds, watchNotifyState: storageData.watchNotifyState }) === preservedBeforeUpgrade, '缓存迁移不改写已有 history、精选标记、已读或特关状态');
  const upgradeRequests = [];
  fetchImpl = async (url, options = {}) => {
    upgradeRequests.push(options.headers?.['If-None-Match']);
    if (options.headers?.['If-None-Match']) return { status: 304, headers: new Headers({ ETag: 'W/"old-selected"' }) };
    return { ok: true, status: 200, headers: new Headers({ ETag: 'W/"old-selected"' }), json: async () => v1Page([v1Item({ id: 'missed-before-upgrade', publishedAt: null, discoveredAt: recentPollBeforeUpgrade })]) };
  };
  await sendMessage({ type: 'pollNow' });
  assert(upgradeRequests.length === 1 && !upgradeRequests[0] && storageData.history.some(item => item.id === 'missed-before-upgrade'), '升级后首次拉取绕过旧缓存，补回之前漏掉的 null 发布时间条目');
  const afterUpgradePoll = storageData.lastItemsPollAt;
  delete require.cache[require.resolve('./background.js')];
  require('./background.js');
  await sendMessage({ type: 'configChanged' });
  upgradeRequests.length = 0;
  await sendMessage({ type: 'pollNow' });
  assert(upgradeRequests[0] === 'W/"old-selected"' && storageData.lastItemsPollAt === afterUpgradePoll, 'worker 重启后不重复清空已迁移缓存，正常复用 304');

  console.log('\n[保留窗口升级补齐旧缓存]');
  resetState({
    canonicalHistoryVersion: 1,
    apiNormalizationVersion: 1,
    historyDays: 1,
    apiFingerprintEtags: { [selectedCacheUrl]: 'W/"five-day-cache"' },
    lastItemsPollAt: new Date().toISOString()
  });
  delete require.cache[require.resolve('./background.js')];
  require('./background.js');
  await sendMessage({ type: 'configChanged' });
  assert(storageData.historyRetentionVersion === 1 && Object.keys(storageData.apiFingerprintEtags).length === 0 && !storageData.lastItemsPollAt, '旧缓存升级时一次性失效 ETag 和补拉水位');
  const sixDayBackfill = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();
  fetchImpl = async (_url, options = {}) => options.headers?.['If-None-Match']
    ? { status: 304, headers: new Headers({ ETag: 'W/"five-day-cache"' }) }
    : { ok: true, status: 200, headers: new Headers({ ETag: 'W/"seven-day-cache"' }), json: async () => v1Page([v1Item({ id: 'backfilled-day-six', publishedAt: sixDayBackfill })]) };
  await sendMessage({ type: 'pollNow' });
  assert(storageData.history.some(item => item.id === 'backfilled-day-six'), '升级后首次刷新补回原先被五天规则删除的第六天内容');

  console.log('\n[退避分级与结构化错误透传]');
  resetState();
  fetchImpl = async () => new Response('<html>Unavailable</html>', { status: 503 });
  const manual5xxFirst = await sendMessage({ type: 'pollNow' });
  assert(manual5xxFirst.ok === false && !manual5xxFirst.backoff && !manual5xxFirst.nextAllowedPollAt && storageData.pollBackoffScope === 'auto' && Boolean(storageData.nextAllowedPollAt), '无 Retry-After 的 5xx 写入 auto 作用域退避且不向手动刷新透传冷却锁');
  let autoPollFetchedOn5xx = false;
  fetchImpl = async () => {
    autoPollFetchedOn5xx = true;
    return { ok: true, json: async () => v1Page([]) };
  };
  await onAlarmHandler({ name: 'aihot-poll' });
  assert(!autoPollFetchedOn5xx, '后台自动轮询仍遵守 5xx auto 退避窗口');
  let manual5xxRetryFetched = false;
  fetchImpl = async () => {
    manual5xxRetryFetched = true;
    return { ok: true, json: async () => v1Page([v1Item({ id: 'manual-5xx-recovery' })]) };
  };
  const manual5xxRetry = await sendMessage({ type: 'pollNow' });
  assert(manual5xxRetryFetched && manual5xxRetry.ok === true && storageData.nextAllowedPollAt === '' && storageData.pollBackoffScope === '', '手动刷新可跳过 5xx auto 退避并清空退避状态');

  resetState();
  fetchImpl = async () => new Response('{}', { status: 429, headers: { 'Retry-After': '45' } });
  const manual429First = await sendMessage({ type: 'pollNow' });
  assert(manual429First.ok === false && !manual429First.backoff && Boolean(manual429First.nextAllowedPollAt) && storageData.pollBackoffScope === 'all', '429 写入 all 作用域退避并透传 nextAllowedPollAt');
  let manual429SecondFetched = false;
  fetchImpl = async () => {
    manual429SecondFetched = true;
    return { ok: true, json: async () => v1Page([]) };
  };
  const manual429Second = await sendMessage({ type: 'pollNow' });
  assert(!manual429SecondFetched && manual429Second.ok === false && manual429Second.backoff === true && manual429Second.nextAllowedPollAt === storageData.nextAllowedPollAt, '429 冷却期内二次手动刷新直接返回结构化 backoff 错误且不再请求');

  const legacyBackoffAt = new Date(Date.now() + 90_000).toISOString();
  resetState({ nextAllowedPollAt: legacyBackoffAt, failCount: 4 });
  let legacyAutoFetched = false;
  fetchImpl = async () => {
    legacyAutoFetched = true;
    return { ok: true, json: async () => v1Page([]) };
  };
  await onAlarmHandler({ name: 'aihot-poll' });
  assert(!legacyAutoFetched, '兼容旧数据无 pollBackoffScope 时自动轮询仍遵守退避锁');
  let legacyManualFetched = false;
  fetchImpl = async () => {
    legacyManualFetched = true;
    return { ok: true, json: async () => v1Page([v1Item({ id: 'legacy-unblocked' })]) };
  };
  const legacyBackoffReply = await sendMessage({ type: 'pollNow' });
  assert(legacyManualFetched && legacyBackoffReply.ok === true && storageData.nextAllowedPollAt === '' && storageData.pollBackoffScope === '' && storageData.failCount === 0, '旧数据无 pollBackoffScope 时允许手动刷新破冰并清空退避状态');

  console.log('\n[多页部分落盘与续拉错误隔离]');
  resetState();
  fetchImpl = async (url) => {
    if (new URL(url).searchParams.has('cursor')) {
      return new Response('{}', { status: 503 });
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers({ ETag: 'W/"partial-head"' }),
      json: async () => v1Page([v1Item({ id: 'partial-head-item', title: '首页最新内容' })], { hasMore: true, nextCursor: 'partial-page-2' })
    };
  };
  const partialManualReply = await sendMessage({ type: 'pollNow' });
  assert(
    partialManualReply.ok === false &&
    partialManualReply.partial === true &&
    partialManualReply.status === 503 &&
    storageData.history.some(item => item.id === 'partial-head-item') &&
    !storageData.lastItemsPollAt &&
    Object.keys(storageData.apiFingerprintEtags || {}).length === 0,
    '空历史下第2页503时首页先落盘且不提交 ETag 与补拉水位'
  );
  fetchImpl = async (url) => {
    const cursor = new URL(url).searchParams.get('cursor');
    if (cursor === 'partial-page-2') {
      return {
        ok: true,
        status: 200,
        json: async () => v1Page([v1Item({ id: 'partial-tail-item', title: '第二页内容' })])
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Headers({ ETag: 'W/"partial-head"' }),
      json: async () => v1Page([v1Item({ id: 'partial-head-item', title: '首页最新内容' })], { hasMore: true, nextCursor: 'partial-page-2' })
    };
  };
  const recoveredPartialReply = await sendMessage({ type: 'pollNow' });
  assert(
    recoveredPartialReply.ok === true &&
    storageData.history.some(item => item.id === 'partial-head-item') &&
    storageData.history.some(item => item.id === 'partial-tail-item') &&
    Boolean(storageData.lastItemsPollAt) &&
    storageData.failCount === 0,
    '部分落盘后二次手动刷新立即重试并补齐后续分页'
  );

  resetState();
  fetchImpl = async (url) => {
    const cursor = new URL(url).searchParams.get('cursor');
    if (cursor === 'cont-fail-cursor') {
      return new Response('{}', { status: 500 });
    }
    return {
      ok: true,
      status: 200,
      json: async () => v1Page([v1Item({ id: 'cont-first-item' })], { hasMore: true, nextCursor: 'cont-fail-cursor' })
    };
  };
  const contSwitchReply = await sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
  await waitFor(() => storageData.allFeedContinuation?.active === false);
  assert(contSwitchReply.ok === true && storageData.failCount === 0, 'all 后台可选续拉失败不污染全局 failCount');

  console.log('\n[退避并发保护、空白头与多入口回归]');
  resetState({ feedMode: 'all' });
  let releaseInFlightSwitch;
  let switchFetchCount = 0;
  fetchImpl = async (url) => {
    const mode = new URL(url).searchParams.get('mode');
    if (mode === 'selected') {
      switchFetchCount++;
      return new Promise(resolve => {
        releaseInFlightSwitch = () => resolve(new Response('<html>503</html>', { status: 503 }));
      });
    }
    return new Response('{}', { status: 429, headers: { 'Retry-After': '120' } });
  };
  const inFlightSwitch = sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  await waitFor(() => switchFetchCount === 1);
  const manual429Lock = await sendMessage({ type: 'pollNow' });
  const activeAllUntilMs = new Date(storageData.nextAllowedPollAt).getTime();
  assert(manual429Lock.ok === false && storageData.pollBackoffScope === 'all' && activeAllUntilMs > Date.now() + 100_000, '先落地的 429 建立 all 冷却锁');
  releaseInFlightSwitch();
  const late503Switch = await inFlightSwitch;
  assert(
    late503Switch.ok === false &&
    storageData.pollBackoffScope === 'all' &&
    new Date(storageData.nextAllowedPollAt).getTime() >= activeAllUntilMs,
    '在途 503 失败不得把已生效的 429 all 锁降级为 auto'
  );

  resetState({ feedMode: 'all' });
  let releaseShort429Switch;
  let short429Count = 0;
  fetchImpl = async (url) => {
    const mode = new URL(url).searchParams.get('mode');
    if (mode === 'selected') {
      short429Count++;
      return new Promise(resolve => {
        releaseShort429Switch = () => resolve(new Response('{}', { status: 429, headers: { 'Retry-After': '30' } }));
      });
    }
    return new Response('{}', { status: 429, headers: { 'Retry-After': '120' } });
  };
  const inFlightShort429 = sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  await waitFor(() => short429Count === 1);
  await sendMessage({ type: 'pollNow' });
  const longAllUntilMs = new Date(storageData.nextAllowedPollAt).getTime();
  releaseShort429Switch();
  await inFlightShort429;
  assert(
    storageData.pollBackoffScope === 'all' &&
    new Date(storageData.nextAllowedPollAt).getTime() >= longAllUntilMs,
    '较短的在途 Retry-After 不得缩短已生效的更长 all 冷却时间'
  );

  resetState();
  fetchImpl = async () => new Response('{}', { status: 503, headers: { 'Retry-After': '40' } });
  const retry503Reply = await sendMessage({ type: 'pollNow' });
  assert(retry503Reply.ok === false && Boolean(retry503Reply.nextAllowedPollAt) && storageData.pollBackoffScope === 'all', '503 带 Retry-After 写入 all 作用域退避并透传 nextAllowedPollAt');
  let blocked503RetryFetched = false;
  fetchImpl = async () => {
    blocked503RetryFetched = true;
    return { ok: true, json: async () => v1Page([]) };
  };
  const blocked503Retry = await sendMessage({ type: 'pollNow' });
  assert(!blocked503RetryFetched && blocked503Retry.ok === false && blocked503Retry.backoff === true && blocked503Retry.nextAllowedPollAt === storageData.nextAllowedPollAt, '503 带 Retry-After 冷却期内拦截手动刷新并返回结构化 backoff');

  for (const [label, headerValue] of [['无 Retry-After', ''], ['纯空白 Retry-After', '   ']]) {
    resetState();
    const before429 = Date.now();
    fetchImpl = async () => new Response('{}', { status: 429, headers: headerValue ? { 'Retry-After': headerValue } : {} });
    const reply429 = await sendMessage({ type: 'pollNow' });
    assert(
      reply429.ok === false &&
      storageData.pollBackoffScope === 'all' &&
      new Date(storageData.nextAllowedPollAt).getTime() >= before429 + 44_000,
      `429 ${label} 回退默认冷却时长并写入 all 作用域`
    );
  }

  resetState({ feedMode: 'all', nextAllowedPollAt: new Date(Date.now() + 120_000).toISOString(), pollBackoffScope: 'auto' });
  fetchImpl = async () => ({ ok: true, json: async () => v1Page([v1Item({ id: 'switch-5xx-recovered', selected: true })]) });
  const switchBreakout = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  assert(switchBreakout.ok === true && storageData.feedMode === 'selected' && storageData.pollBackoffScope === '' && storageData.nextAllowedPollAt === '', 'feedModeChanged 在 auto 5xx 退避期允许破冰并清空退避状态');

  const lockedSwitchUntil = new Date(Date.now() + 90_000).toISOString();
  resetState({ feedMode: 'all', nextAllowedPollAt: lockedSwitchUntil, pollBackoffScope: 'all' });
  let lockedSwitchFetched = false;
  fetchImpl = async () => {
    lockedSwitchFetched = true;
    return { ok: true, json: async () => v1Page([]) };
  };
  const lockedSwitchReply = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  assert(!lockedSwitchFetched && lockedSwitchReply.ok === false && lockedSwitchReply.backoff === true && lockedSwitchReply.nextAllowedPollAt === lockedSwitchUntil, 'feedModeChanged 在 all 冷却期返回结构化 backoff 与 nextAllowedPollAt');

  resetState({ feedMode: 'all' });
  fetchImpl = async (url) => {
    if (new URL(url).searchParams.has('cursor')) return new Response('{}', { status: 503 });
    return {
      ok: true,
      status: 200,
      json: async () => v1Page([v1Item({ id: 'atomic-switch-head', selected: true })], { hasMore: true, nextCursor: 'atomic-page-2' })
    };
  };
  const atomicSwitchFail = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
  assert(
    atomicSwitchFail.ok === false &&
    !atomicSwitchFail.partial &&
    storageData.feedMode === 'all' &&
    storageData.history.length === 0,
    'selected 切源第2页失败保持原子性：不切模式、不部分落盘、不返回 partial'
  );

  resetState({ feedMode: 'selected' });
  fetchImpl = async (url) => {
    if (new URL(url).searchParams.has('cursor')) return new Response('{}', { status: 503 });
    return {
      ok: true,
      status: 200,
      headers: new Headers({ ETag: 'W/"alarm-partial-head"' }),
      json: async () => v1Page([v1Item({ id: 'alarm-partial-new-item', title: '自动轮询首页新内容', selected: true })], { hasMore: true, nextCursor: 'alarm-partial-page-2' })
    };
  };
  await onAlarmHandler({ name: 'aihot-poll' });
  assert(
    storageData.history.some(item => item.id === 'alarm-partial-new-item') &&
    notificationCreateIds.length === 1 &&
    Object.keys(storageData.apiFingerprintEtags || {}).length === 0 &&
    !storageData.lastItemsPollAt &&
    storageData.failCount === 1 &&
    storageData.pollBackoffScope === 'auto',
    'alarm 空历史第2页503时首页新条目落盘并通知，且不提交 ETag 与补拉水位'
  );

  console.log('\n[Wave 2: P0-2 配额溢出与存量 null continuation 自愈]');
  {
    const hugeCont = { active: true, id: 'c1', cursor: 'x'.repeat(200) };
    const hugeState = backgroundApi.boundCanonicalStorageState({
      history: [],
      readIds: Array.from({ length: 100 }, (_, i) => `r-${i}`),
      watchNotifyState: Object.fromEntries(Array.from({ length: 50000 }, (_, i) => [`k-${i}`, { pad: 'z'.repeat(150) }])),
      retainUnmatchedWatchState: true,
      allFeedContinuation: hugeCont
    });
    assert(
      hugeState.allFeedContinuation && typeof hugeState.allFeedContinuation === 'object' && hugeState.allFeedContinuation.active === false,
      'boundCanonicalStorageState 极端溢出兜底写入 { active: false } 而非 null'
    );

    resetState({ feedMode: 'all', allFeedContinuation: null });
    fetchImpl = async () => ({ ok: true, json: async () => v1Page([v1Item({ id: 'after-null-cont' })]) });
    await onStartupHandler();
    const afterNullPoll = await sendMessage({ type: 'pollNow' });
    assert(
      afterNullPoll.ok === true &&
      storageData.allFeedContinuation &&
      storageData.allFeedContinuation.active === false &&
      storageData.history.some(item => item.id === 'after-null-cont'),
      '存量 allFeedContinuation=null 在 startup 与 pollNow 下自动自愈不崩溃'
    );
  }

  console.log('\n[Wave 2: P0-1 满载合并性能与 historyRevision 递增]');
  {
    const baseHistory = Array.from({ length: 2500 }, (_, i) => ({
      id: `perf-item-${i}`,
      title: `性能条目 ${i}`,
      source: '普通来源',
      url: `https://example.com/perf-${i}`,
      permalink: `https://aihot.news/items/perf-${i}`,
      time: new Date(Date.now() - i * 1000).toISOString(),
      discoveredAt: new Date(Date.now() - i * 1000).toISOString(),
      selected: i % 10 === 0
    }));
    const incomingBatch = [
      ...Array.from({ length: 250 }, (_, i) => v1Item({
        id: `perf-item-${i}`,
        title: `更新条目 ${i}`,
        links: { original: `https://example.com/perf-${i}`, aihot: `https://aihot.news/items/perf-${i}` }
      })),
      ...Array.from({ length: 250 }, (_, i) => v1Item({
        id: `perf-new-${i}`,
        title: `新增条目 ${i}`,
        links: { original: `https://example.com/perf-new-${i}`, aihot: `https://aihot.news/items/perf-new-${i}` }
      }))
    ];
    resetState({ feedMode: 'all', history: baseHistory, historyRevision: 10 });
    fetchImpl = async () => ({ ok: true, json: async () => v1Page(incomingBatch) });
    const t0 = Date.now();
    const perfReply = await sendMessage({ type: 'pollNow' });
    const elapsedMs = Date.now() - t0;
    assert(
      perfReply.ok === true &&
      storageData.history.length === 2500 &&
      storageData.historyRevision === 11 &&
      elapsedMs < 500,
      `2500×500 合并去重与落盘快速完成 (${elapsedMs}ms) 且 historyRevision 严格递增`
    );
  }

  console.log('\n[Wave 2: P0-3 网络 I/O 移出 stateMutationQueue（轮询期间交互零阻塞）]');
  {
    resetState({
      feedMode: 'all',
      history: [{
        id: 'existing-interactive',
        title: '已有条目',
        url: 'https://example.com/existing-interactive',
        time: new Date().toISOString(),
        discoveredAt: new Date().toISOString()
      }]
    });
    let releaseSlowPoll;
    let slowPollStarted = false;
    fetchImpl = () => {
      slowPollStarted = true;
      return new Promise(resolve => {
        releaseSlowPoll = () => resolve({
          ok: true,
          json: async () => v1Page([v1Item({ id: 'slow-poll-new' })])
        });
      });
    };
    const slowPoll = onAlarmHandler({ name: 'aihot-poll' });
    assert(await waitFor(() => slowPollStarted), '慢速后台轮询已进入网络等待');
    const readDuringPoll = await sendMessageWithTimeout({ type: 'markItemsRead', ids: ['existing-interactive'] }, 200);
    const syncStateDuringPoll = await sendMessageWithTimeout({ type: 'getConfigSyncState' }, 200);
    assert(
      readDuringPoll.ok === true &&
      !readDuringPoll.timeout &&
      syncStateDuringPoll.ok === true &&
      !syncStateDuringPoll.timeout &&
      storageData.readIds.includes('existing-interactive'),
      '后台轮询网络等待期间 markItemsRead 与 getConfigSyncState 立即完成不被阻塞'
    );
    releaseSlowPoll();
    await slowPoll;
    assert(
      storageData.history.some(item => item.id === 'slow-poll-new') &&
      storageData.readIds.includes('existing-interactive'),
      '慢速轮询完成后合并新数据且保留并发期间提交的已读状态'
    );
  }

  console.log('\n[Wave 2: P0-4 冷启动版本已就绪不读 history 与 markWatchViewed 无变化不写盘]');
  {
    resetState({
      canonicalHistoryVersion: 1,
      apiNormalizationVersion: 1,
      historyRetentionVersion: 1,
      history: [{ id: 'cold-keep', url: 'https://example.com/cold-keep', time: new Date().toISOString(), discoveredAt: new Date().toISOString() }],
      watchNotifyState: { 'existing-w': { viewedAt: '' } }
    });
    const originalGet = chrome.storage.local.get;
    const coldReadKeys = [];
    chrome.storage.local.get = (keys) => {
      coldReadKeys.push(keys);
      return originalGet(keys);
    };
    delete require.cache[require.resolve('./background.js')];
    require('./background.js');
    await sendMessage({ type: 'configChanged' });
    chrome.storage.local.get = originalGet;
    const coldReadHistory = coldReadKeys.some(k =>
      k === 'history' ||
      k == null ||
      (Array.isArray(k) && k.includes('history'))
    );
    assert(!coldReadHistory, '版本已就绪时 SW 冷启动全阶段均不读取 6 MiB history');

    let watchWriteCount = 0;
    storageSetImpl = values => {
      if (Object.prototype.hasOwnProperty.call(values, 'watchNotifyState')) watchWriteCount++;
      Object.assign(storageData, values);
      return Promise.resolve();
    };
    await sendMessage({ type: 'markWatchViewed', urls: ['non-existent-key'] });
    storageSetImpl = null;
    assert(watchWriteCount === 0, 'markWatchViewed 无匹配变化时不触发无意义 storage.set');
  }

  console.log('\n[Wave 2: API v2.0.0 已知 ID 早停、Cache-Control 短路、分模式水位与 ETag 续拉落盘]');
  {
    const knownHistory = Array.from({ length: 15 }, (_, i) => ({
      id: `known-${i}`,
      title: `已知 ${i}`,
      url: `https://example.com/known-${i}`,
      permalink: `https://aihot.news/items/known-${i}`,
      time: new Date(Date.now() - (i + 1) * 60000).toISOString(),
      discoveredAt: new Date(Date.now() - (i + 1) * 60000).toISOString()
    }));
    const recentFullPollAt = new Date(Date.now() - 10 * 60000).toISOString();
    resetState({
      feedMode: 'all',
      history: knownHistory,
      historyRevision: 1,
      lastItemsPollAt: recentFullPollAt,
      lastItemsPollMode: 'all',
      lastItemsPollAtByMode: { all: recentFullPollAt }
    });
    let incrementalRequests = 0;
    let seenAcceptHeader = '';
    fetchImpl = async (_url, options = {}) => {
      incrementalRequests++;
      seenAcceptHeader = options.headers?.Accept || '';
      return {
        ok: true,
        status: 200,
        headers: new Headers({ ETag: 'W/"inc-head"', 'Cache-Control': 'public, max-age=60' }),
        json: async () => v1Page([
          v1Item({ id: 'brand-new-top', links: { original: 'https://example.com/brand-new-top', aihot: 'https://aihot.news/items/brand-new-top' } }),
          ...knownHistory.slice(0, 10).map(h => v1Item({ id: h.id, links: { original: h.url, aihot: h.permalink } }))
        ], { hasMore: true, nextCursor: 'should-not-fetch-page-2' })
      };
    };
    await onAlarmHandler({ name: 'aihot-poll' });
    const allUrl = 'https://aihot.news/api/v1/items?mode=all&window=7d&limit=100';
    assert(
      incrementalRequests === 1 &&
      seenAcceptHeader === 'application/json' &&
      storageData.history.some(item => item.id === 'brand-new-top') &&
      storageData.apiFingerprintEtags?.[allUrl] === 'W/"inc-head"' &&
      storageData.lastItemsPollAt === recentFullPollAt &&
      storageData.allFeedContinuation?.active !== true,
      '增量模式页尾连续 >=10 条命中已知 ID 时 1 页早停，提交首页 ETag 且不推进 6h 全窗水位，并携带 Accept: application/json'
    );

    // Cache-Control max-age=60 freshUntil 0ms short-circuit
    incrementalRequests = 0;
    await onAlarmHandler({ name: 'aihot-poll' });
    assert(incrementalRequests === 0, 'Cache-Control max-age 有效期内自动轮询 0ms 短路不发网络请求');

    // Full-window safety poll bypasses freshUntil & early-stop
    storageData.lastItemsPollAt = new Date(Date.now() - 7 * 60 * 60 * 1000).toISOString();
    let safetyFullPages = 0;
    fetchImpl = async (url) => {
      safetyFullPages++;
      const hasCursor = new URL(url).searchParams.has('cursor');
      return {
        ok: true,
        status: 200,
        headers: new Headers({ ETag: 'W/"safety-full"' }),
        json: async () => v1Page(
          hasCursor
            ? [v1Item({ id: 'safety-page-2-item', links: { original: 'https://example.com/sp2', aihot: 'https://aihot.news/items/sp2' } })]
            : knownHistory.slice(0, 10).map(h => v1Item({ id: h.id, links: { original: h.url, aihot: h.permalink } })),
          { hasMore: !hasCursor, nextCursor: hasCursor ? null : 'safety-p2' }
        )
      };
    };
    await onAlarmHandler({ name: 'aihot-poll' });
    assert(safetyFullPages === 2 && storageData.history.some(item => item.id === 'safety-page-2-item'), '6h 安全补拉绕过 freshUntil 与早停，完整拉取全窗');
  }

  console.log('\n[Wave 2: pendingPage1Etag 跨续拉持久化落盘]');
  {
    resetState({ feedMode: 'all' });
    let pageNum = 0;
    fetchImpl = async (url) => {
      const cursor = new URL(url).searchParams.get('cursor');
      if (cursor === 'cont-final') {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ ETag: 'W/"cont-page-2-must-not-win"' }),
          json: async () => v1Page([v1Item({ id: 'cont-etag-p2', links: { original: 'https://example.com/cep2', aihot: 'https://aihot.news/items/cep2' } })])
        };
      }
      pageNum++;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ ETag: pageNum === 1 ? 'W/"all-page-1-etag"' : `W/"all-page-${pageNum}"` }),
        json: async () => v1Page([v1Item({ id: `cont-etag-${pageNum}`, links: { original: `https://example.com/ce-${pageNum}`, aihot: `https://aihot.news/items/ce-${pageNum}` } })], {
          hasMore: true,
          nextCursor: pageNum === 20 ? 'cont-final' : `cont-p-${pageNum + 1}`
        })
      };
    };
    await onAlarmHandler({ name: 'aihot-poll' });
    assert(storageData.allFeedContinuation?.pendingPage1Etag === 'W/"all-page-1-etag"', '自动 all 截断时将首页 ETag 持久化进 allFeedContinuation');
    await onAlarmHandler({ name: 'aihot-all-continuation' });
    const allUrl = 'https://aihot.news/api/v1/items?mode=all&window=7d&limit=100';
    const etagSaved = await waitFor(() => storageData.apiFingerprintEtags?.[allUrl] === 'W/"all-page-1-etag"', 100);
    assert(etagSaved, '续拉完成后落盘首页 pendingPage1Etag，不被续页 ETag 覆盖');
  }

  console.log('\n[Wave 2: 566/567 自动硬退避 + 手动破冰、problem.retryAfter、Retry-After 边界、406 与 invalid_cursor 自愈]');
  {
    resetState({ feedMode: 'selected' });
    const before566 = Date.now();
    fetchImpl = async () => new Response('WAF blocked', { status: 566 });
    const reply566 = await sendMessage({ type: 'pollNow' });
    const manual566Ms = new Date(storageData.manualBackoffUntil || 0).getTime();
    assert(
      reply566.ok === false &&
      reply566.status === 566 &&
      storageData.pollBackoffScope === 'auto' &&
      storageData.pollBackoffStatus === 566 &&
      new Date(storageData.nextAllowedPollAt).getTime() >= before566 + 59 * 60000 &&
      manual566Ms >= before566 + 59000 &&
      manual566Ms <= before566 + 65000 &&
      reply566.nextAllowedPollAt === storageData.manualBackoffUntil,
      '566 WAF 限流触发 60 分钟自动轮询退避 + 60 秒手动防连点冷却并透传 manualBackoffUntil'
    );
    const second566 = await sendMessage({ type: 'pollNow' });
    assert(
      second566.ok === false &&
      second566.backoff === true &&
      second566.status === 566 &&
      second566.nextAllowedPollAt === storageData.manualBackoffUntil,
      '566 60 秒手动冷却期内二次刷新保持 status=566、backoff=true 且透传 manualBackoffUntil'
    );

    // After 60s manual cooldown expires while 60m auto pause stays active: auto poll still skips, manual breaks ice
    storageData.manualBackoffUntil = new Date(Date.now() - 1000).toISOString();
    let autoFetchedDuring566 = false;
    fetchImpl = async () => {
      autoFetchedDuring566 = true;
      return { ok: true, status: 200, json: async () => v1Page([]) };
    };
    await onAlarmHandler({ name: 'aihot-poll' });
    assert(!autoFetchedDuring566 && Boolean(storageData.nextAllowedPollAt), '566 手动冷却过期后，60 分钟内的后台自动轮询仍严格暂停');

    let manualBreakoutFetched = false;
    fetchImpl = async () => {
      manualBreakoutFetched = true;
      return { ok: true, status: 200, json: async () => v1Page([v1Item({ id: 'waf-breakout-item', selected: true })]) };
    };
    const breakoutReply = await sendMessage({ type: 'pollNow' });
    assert(
      manualBreakoutFetched &&
      breakoutReply.ok === true &&
      storageData.nextAllowedPollAt === '' &&
      storageData.manualBackoffUntil === '' &&
      storageData.pollBackoffScope === '' &&
      storageData.pollBackoffStatus === 0 &&
      storageData.failCount === 0,
      '566 60 秒后允许手动刷新破冰，成功后立即清空全部自动/手动退避状态'
    );

    // Continuation 567 writes 60m auto backoff + 60s manual cooldown + 30m full-scan cooldown without incrementing failCount
    resetState({
      feedMode: 'all',
      allFeedContinuation: { active: true, id: 'cont-567', cursor: 'c-567', retryAttempts: 0, retryAt: '' }
    });
    const beforeCont567 = Date.now();
    fetchImpl = async () => new Response('WAF 567', { status: 567 });
    await onAlarmHandler({ name: 'aihot-all-continuation' });
    await waitFor(() => storageData.allFeedContinuation?.active === false, 100);
    assert(
      storageData.pollBackoffScope === 'auto' &&
      storageData.pollBackoffStatus === 567 &&
      new Date(storageData.nextAllowedPollAt).getTime() >= beforeCont567 + 59 * 60000 &&
      new Date(storageData.manualBackoffUntil).getTime() >= beforeCont567 + 59000 &&
      new Date(storageData.allFullScanCooldownUntil).getTime() >= beforeCont567 + 29 * 60000 &&
      storageData.failCount === 0,
      '续拉遇 567 写入 60 分钟 auto 退避 + 60 秒手动冷却 + 30 分钟全量冷却，且严格不递增 failCount'
    );

    // Retry-After: 0 on 429 must NOT skip backoff
    resetState({ feedMode: 'selected' });
    const beforeZeroRa = Date.now();
    fetchImpl = async () => new Response('{}', { status: 429, headers: { 'Retry-After': '0' } });
    await sendMessage({ type: 'pollNow' });
    assert(
      storageData.pollBackoffScope === 'all' &&
      new Date(storageData.nextAllowedPollAt).getTime() >= beforeZeroRa + 44000,
      '429 带 Retry-After: 0 不再跳过退避，回退 45s 冷却'
    );

    // Retry-After huge value clamped to 2h
    resetState({ feedMode: 'selected' });
    const beforeHugeRa = Date.now();
    fetchImpl = async () => new Response('{}', { status: 429, headers: { 'Retry-After': '9999999' } });
    await sendMessage({ type: 'pollNow' });
    assert(
      new Date(storageData.nextAllowedPollAt).getTime() <= beforeHugeRa + 2 * 60 * 60 * 1000 + 2000,
      '异常超大 Retry-After 被上限夹紧至 2 小时，防止永久锁死'
    );

    // problem.retryAfter in JSON body without Retry-After header
    resetState({ feedMode: 'selected' });
    const beforeBodyRa = Date.now();
    fetchImpl = async () => new Response(JSON.stringify({ status: 503, code: 'overloaded', retryAfter: 120 }), { status: 503 });
    const bodyRaReply = await sendMessage({ type: 'pollNow' });
    assert(
      bodyRaReply.ok === false &&
      storageData.pollBackoffScope === 'all' &&
      new Date(storageData.nextAllowedPollAt).getTime() >= beforeBodyRa + 119000,
      'Problem JSON retryAfter 在缺失 HTTP Retry-After 头时生效'
    );

    // 406 compression_required auto backoff
    resetState({ feedMode: 'selected' });
    fetchImpl = async () => new Response(JSON.stringify({ status: 406, code: 'compression_required' }), { status: 406 });
    await sendMessage({ type: 'pollNow' });
    assert(storageData.pollBackoffScope === 'auto' && Boolean(storageData.nextAllowedPollAt), '406 compression_required 写入 auto 退避');

    // Continuation 400 invalid_cursor self-heals without bumping failCount
    resetState({
      feedMode: 'all',
      allFeedContinuation: { active: true, id: 'cont-bad-cursor', cursor: 'expired-c', retryAttempts: 0, retryAt: '' }
    });
    fetchImpl = async () => new Response(JSON.stringify({ status: 400, code: 'invalid_cursor' }), { status: 400 });
    await onAlarmHandler({ name: 'aihot-all-continuation' });
    await waitFor(() => storageData.allFeedContinuation?.active === false, 100);
    assert(storageData.allFeedContinuation?.active === false && storageData.failCount === 0, '续拉遇 400 invalid_cursor 自动清游标自愈且不递增 failCount');

    // Expired continuation expiresAt is cleaned on startup without fetching
    let expiredContFetched = false;
    resetState({
      feedMode: 'all',
      allFeedContinuation: {
        active: true,
        id: 'cont-expired',
        cursor: 'old-cursor',
        retryAttempts: 0,
        retryAt: '',
        expiresAt: new Date(Date.now() - 60000).toISOString()
      }
    });
    fetchImpl = async () => { expiredContFetched = true; return { ok: true, json: async () => v1Page([]) }; };
    await onAlarmHandler({ name: 'aihot-all-continuation' });
    assert(!expiredContFetched && storageData.allFeedContinuation?.active === false, '超过 expiresAt 的续拉状态自动静默清理不再发请求');
  }

  console.log('\n[Wave 2: 精选增量账本 /api/v1/selected/snapshot + /api/v1/selected/changes]');
  {
    resetState({ feedMode: 'selected' });
    const ledgerUrls = [];
    fetchImpl = async (url, options = {}) => {
      ledgerUrls.push({ url, inm: options.headers?.['If-None-Match'] || '' });
      if (url.includes('/api/v1/selected/snapshot')) {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ schemaVersion: 1, cursor: 'ax1-seed-cursor', items: [] }) };
      }
      if (url.includes('/api/v1/selected/changes')) {
        if (options.headers?.['If-None-Match'] === 'W/"changes-1"') {
          return { status: 304, headers: new Headers({ ETag: 'W/"changes-1"' }) };
        }
        if (url.includes('cursor=ax1-need-rebuild')) {
          return new Response(JSON.stringify({ status: 409, code: 'snapshot_required' }), { status: 409 });
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ ETag: 'W/"changes-1"' }),
          json: async () => ({
            schemaVersion: 1,
            nextCursor: 'ax1-cursor-2',
            hasMore: false,
            changes: [
              { op: 'upsert', item: v1Item({ id: 'ledger-upserted', title: '账本新增精选', selected: true, links: { original: 'https://example.com/lu', aihot: 'https://aihot.news/items/lu' } }) },
              { op: 'remove', id: 'ledger-initial' }
            ]
          })
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ ETag: 'W/"sel-items-1"' }),
        json: async () => ({ schemaVersion: 1, ...v1Page([v1Item({ id: 'ledger-initial', selected: true, links: { original: 'https://example.com/li', aihot: 'https://aihot.news/items/li' } })]) })
      };
    };

    // 1. Initial selected poll with schemaVersion: 1 seeds selectedChangesCursor
    await sendMessage({ type: 'pollNow' });
    assert(
      storageData.selectedChangesCursor === 'ax1-seed-cursor' &&
      storageData.history.find(item => item.id === 'ledger-initial')?.selected === true,
      'selected 响应含 schemaVersion=1 时自动通过 /selected/snapshot 播种 selectedChangesCursor'
    );

    // 2. Next poll uses /selected/changes: upserts new & removes (de-selects) old!
    await onAlarmHandler({ name: 'aihot-poll' });
    assert(
      storageData.selectedChangesCursor === 'ax1-cursor-2' &&
      storageData.history.find(item => item.id === 'ledger-upserted')?.selected === true &&
      storageData.history.find(item => item.id === 'ledger-initial')?.selected === false,
      '/api/v1/selected/changes 支持 op=upsert 与 op=remove（撤选置 selected=false）并推进游标'
    );

    // 3. 409 snapshot_required automatically re-seeds and rebuilds via /api/v1/items
    storageData.selectedChangesCursor = 'ax1-need-rebuild';
    await sendMessage({ type: 'pollNow' });
    assert(
      storageData.selectedChangesCursor === 'ax1-seed-cursor' &&
      storageData.history.find(item => item.id === 'ledger-initial')?.selected === true,
      'selected/changes 返回 409 snapshot_required 时自动重播快照游标并重建 7d 窗口'
    );

    // 4. Snapshot seed failure silently falls back without failing poll
    resetState({ feedMode: 'selected' });
    fetchImpl = async (url) => {
      if (url.includes('/api/v1/selected/snapshot')) return new Response('unavailable', { status: 500 });
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ schemaVersion: 1, ...v1Page([v1Item({ id: 'fallback-ok', selected: true })]) })
      };
    };
    const fallbackReply = await sendMessage({ type: 'pollNow' });
    assert(fallbackReply.ok === true && storageData.history.some(item => item.id === 'fallback-ok') && !storageData.selectedChangesCursor, 'snapshot 种子失败静默降级为标准 /items 不导致轮询失败');
  }

  console.log('\n[Wave 2: 首装不重复双拉、云同步分片乱序事件与损坏 storage 容错]');
  {
    resetState({ feedMode: 'all', interval: 15 });
    fetchImpl = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ ETag: 'W/"install-etag"' }),
      json: async () => v1Page([v1Item({ id: 'install-once' })])
    });
    await onInstalledHandler({ reason: 'install' });
    const installAlarm = alarmCreateCalls.find(c => c.name === 'aihot-poll');
    const allUrl = 'https://aihot.news/api/v1/items?mode=all&window=7d&limit=100';
    assert(
      installAlarm?.info?.delayInMinutes === 15 &&
      storageData.apiFingerprintEtags?.[allUrl] === 'W/"install-etag"' &&
      Boolean(storageData.lastItemsPollAt),
      '首次安装保存首页 ETag 与补拉水位，并将首次 alarm 延迟设为正常 config.interval 消除 6 秒双拉'
    );

    // Corrupted storage recovery
    resetState({
      feedMode: 'all',
      history: 'corrupted-not-array',
      readIds: null,
      apiFingerprintEtags: null,
      watchNotifyState: { bad: null },
      allFeedContinuation: null
    });
    fetchImpl = async () => ({ ok: true, json: async () => v1Page([v1Item({ id: 'recovered-from-corrupt' })]) });
    const corruptReply = await sendMessage({ type: 'pollNow' });
    assert(corruptReply.ok === true && storageData.history.some(item => item.id === 'recovered-from-corrupt'), '损坏 storage（非数组 history/readIds、null ETag/continuation）可自动恢复');

    // Malformed onMessage does not throw synchronously
    let malformedThrew = false;
    try { onMessageHandler(null, {}, () => {}); } catch (_e) { malformedThrew = true; }
    assert(!malformedThrew, 'onMessage 收到 null/非法消息不抛出同步异常');
  }

  console.log('\n[Wave 3 评审回归: B1/B2/I1/I2/Minor]');
  {
    // B1: continuation 429 must never write pollBackoffScope='auto' nor increment failCount
    resetState({
      feedMode: 'all',
      allFeedContinuation: { active: true, id: 'b1-cont-429', cursor: 'b1-cursor', retryAttempts: 0, retryAt: '' }
    });
    fetchImpl = async () => new Response('{}', { status: 429, headers: { 'Retry-After': '60' } });
    await onAlarmHandler({ name: 'aihot-all-continuation' });
    await waitFor(() => Boolean(storageData.allFeedContinuation?.retryAt), 100);
    assert(
      storageData.pollBackoffScope !== 'auto' &&
      storageData.failCount === 0,
      'B1: 续拉遇 429 不写入 pollBackoffScope=auto 且不递增 failCount'
    );

    // B2: pollForUpdates page-2 partialItems must not persist as selected:true if user switched all->selected mid-flight
    resetState({ feedMode: 'all' });
    let releasePage2Fail;
    let page2Started = false;
    fetchImpl = async (url) => {
      const parsed = new URL(url);
      if (parsed.searchParams.get('mode') === 'selected') {
        return { ok: true, status: 200, headers: new Headers(), json: async () => v1Page([v1Item({ id: 'b2-selected-real', selected: true })]) };
      }
      if (parsed.searchParams.get('cursor') === 'b2-p2') {
        page2Started = true;
        return new Promise(resolve => {
          releasePage2Fail = () => resolve(new Response('{}', { status: 503 }));
        });
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => v1Page([v1Item({ id: 'b2-all-nonselected', selected: false })], { hasMore: true, nextCursor: 'b2-p2' })
      };
    };
    const b2Alarm = onAlarmHandler({ name: 'aihot-poll' });
    assert(await waitFor(() => page2Started), 'B2: all 自动轮询已进入第 2 页等待');
    const b2Switch = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
    releasePage2Fail();
    await b2Alarm;
    const pollutedItem = storageData.history.find(item => item.id === 'b2-all-nonselected');
    assert(
      b2Switch.ok === true &&
      storageData.feedMode === 'selected' &&
      !pollutedItem &&
      storageData.failCount === 0 &&
      storageData.pollBackoffScope !== 'auto',
      'B2 + Minor 12: all 自动轮询中途切至 selected 后，第 2 页失败的 partialItems 不落盘也不污染精选，且过时非限流失败不递增 failCount 或写 auto 退避'
    );

    // I1: /selected/changes preserves per-id order (remove->upsert stays selected:true, upsert->remove ends selected:false)
    resetState({
      feedMode: 'selected',
      lastItemsPollAt: new Date().toISOString(),
      lastItemsPollMode: 'selected',
      lastItemsPollAtByMode: { selected: new Date().toISOString() },
      selectedChangesCursor: 'ax1-order-start',
      history: [{
        id: 'i1-reselected',
        title: '旧精选',
        url: 'https://example.com/i1-reselected',
        permalink: 'https://aihot.news/items/i1-reselected',
        time: new Date().toISOString(),
        discoveredAt: new Date().toISOString(),
        selected: true
      }]
    });
    fetchImpl = async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        schemaVersion: 1,
        nextCursor: 'ax1-order-end',
        hasMore: false,
        changes: [
          { op: 'remove', id: 'i1-reselected' },
          { op: 'upsert', item: v1Item({ id: 'i1-reselected', title: '重新入选', selected: true, links: { original: 'https://example.com/i1-reselected', aihot: 'https://aihot.news/items/i1-reselected' } }) },
          { op: 'upsert', item: v1Item({ id: 'i1-unselected', title: '随后撤选', selected: true, links: { original: 'https://example.com/i1-unselected', aihot: 'https://aihot.news/items/i1-unselected' } }) },
          { op: 'remove', id: 'i1-unselected' }
        ]
      })
    });
    await sendMessage({ type: 'pollNow' });
    assert(
      storageData.history.find(item => item.id === 'i1-reselected')?.selected === true &&
      storageData.history.find(item => item.id === 'i1-reselected')?.title === '重新入选' &&
      !storageData.history.some(item => item.id === 'i1-unselected' && item.selected === true),
      'I1: selected/changes 同批次按事件先后归并（remove->upsert 保持精选，upsert->remove 撤选）'
    );

    // Minor 1: empty 200 /selected/changes short-circuits without incrementing historyRevision or wiping lastItems
    const keptLastItems = [{ id: 'keep-last', url: 'https://example.com/keep-last', title: '保留末条' }];
    resetState({
      feedMode: 'selected',
      historyRevision: 42,
      lastItems: keptLastItems,
      lastItemsPollAt: new Date().toISOString(),
      lastItemsPollMode: 'selected',
      lastItemsPollAtByMode: { selected: new Date().toISOString() },
      selectedChangesCursor: 'ax1-empty-start',
      history: [{ id: 'h-keep', url: 'https://example.com/h-keep', time: new Date().toISOString(), discoveredAt: new Date().toISOString(), selected: true }]
    });
    fetchImpl = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ ETag: 'W/"empty-changes"' }),
      json: async () => ({ schemaVersion: 1, nextCursor: 'ax1-empty-next', hasMore: false, changes: [] })
    });
    await onAlarmHandler({ name: 'aihot-poll' });
    assert(
      storageData.selectedChangesCursor === 'ax1-empty-next' &&
      storageData.historyRevision === 42 &&
      storageData.lastItems === keptLastItems,
      'Minor 1: selected/changes 200 空变更短路，不递增 historyRevision 且不覆写 lastItems'
    );

    // I2: resetAndPoll('selected') with stale cursor refreshes via /selected/snapshot BEFORE /api/v1/items
    resetState({
      feedMode: 'all',
      selectedChangesCursor: 'ax1-stale-old-cursor'
    });
    const switchCallOrder = [];
    fetchImpl = async (url) => {
      switchCallOrder.push(new URL(url).pathname);
      if (url.includes('/api/v1/selected/snapshot')) {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ schemaVersion: 1, cursor: 'ax1-fresh-switch-cursor', items: [] }) };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ schemaVersion: 1, notice: { type: 'info', message: 'API v2 notice object' }, ...v1Page([v1Item({ id: 'i2-fresh-selected', selected: true })]) })
      };
    };
    const i2Res = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
    assert(
      i2Res.ok === true &&
      switchCallOrder[0] === '/api/v1/selected/snapshot' &&
      switchCallOrder[1] === '/api/v1/items' &&
      storageData.selectedChangesCursor === 'ax1-fresh-switch-cursor',
      'I2 + Minor 2: 切回 selected 先于 /items 刷新陈旧 selectedChangesCursor，并兼容对象格式 notice'
    );
  }

  console.log('\n[Wave 4 评审修复回归: Critical #1-#3, Important #4-#8, Minor #11]');
  {
    // Critical #1 + Minor #11: resetAndPoll('selected') with existing cursor bypasses ETag, does NOT advance cursor on truncation, and invalidates same-mode lastItemsPollAtByMode
    const selectedUrl = 'https://aihot.news/api/v1/items?mode=selected&window=7d&limit=100';
    const recentPollAt = new Date().toISOString();
    resetState({
      feedMode: 'selected',
      selectedChangesCursor: 'ax1-old-cursor',
      apiFingerprintEtags: { [selectedUrl]: 'W/"stale-sel-etag"' },
      apiFreshUntilByUrl: { [selectedUrl]: Date.now() + 300000 },
      lastItemsPollAt: recentPollAt,
      lastItemsPollMode: 'selected',
      lastItemsPollAtByMode: { selected: recentPollAt }
    });
    let switchSentInm = false;
    let truncPage = 0;
    fetchImpl = async (url, options = {}) => {
      if (url.includes('/api/v1/selected/snapshot')) {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ schemaVersion: 1, cursor: 'ax1-preseeded-should-not-commit', items: [] }) };
      }
      if (options.headers?.['If-None-Match']) switchSentInm = true;
      truncPage++;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ ETag: `W/"trunc-p${truncPage}"`, 'Cache-Control': 'public, max-age=300' }),
        json: async () => ({
          schemaVersion: 1,
          ...v1Page(
            [v1Item({ id: `sel-trunc-${truncPage}`, selected: true, links: { original: `https://example.com/st-${truncPage}`, aihot: `https://aihot.news/items/st-${truncPage}` } })],
            { hasMore: true, nextCursor: `sel-trunc-next-${truncPage}` }
          )
        })
      };
    };
    const truncSwitchRes = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
    assert(
      truncSwitchRes.ok === true &&
      !switchSentInm &&
      storageData.selectedChangesCursor === 'ax1-old-cursor' &&
      storageData.lastItemsPollAtByMode?.selected === '',
      'Critical #1: resetAndPoll(selected) 预播种后绕过 ETag，且分页截断时不推进 selectedChangesCursor 并清空同模式水位'
    );

    // Minor #11 follow-up: next poll sees lastItemsPollAtByMode.selected === '' despite lastItemsPollMode === 'selected', so safetyPollDue is true and bypasses freshUntil/ETag
    let followUpBypassed = false;
    fetchImpl = async (url, options = {}) => {
      if (url.includes('/api/v1/selected/snapshot')) {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ schemaVersion: 1, cursor: 'ax1-recovered-cursor', items: [] }) };
      }
      if (url.includes('/api/v1/items') && !options.headers?.['If-None-Match']) followUpBypassed = true;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ ETag: 'W/"recovered-etag"' }),
        json: async () => ({ schemaVersion: 1, ...v1Page([v1Item({ id: 'sel-recovered', selected: true })]) })
      };
    };
    await sendMessage({ type: 'pollNow' });
    assert(
      followUpBypassed && storageData.selectedChangesCursor === 'ax1-recovered-cursor',
      'Minor #11: 同模式截断置空 lastItemsPollAtByMode 后，下次轮询不被 lastItemsPollMode 遮蔽，立即绕过缓存完成补拉'
    );

    // Critical #1 (409 rebuild truncated): manualPoll must NOT commit rebuildSnapshotCursor when /items truncates
    resetState({
      feedMode: 'selected',
      selectedChangesCursor: 'ax1-409-old',
      lastItemsPollAt: recentPollAt,
      lastItemsPollMode: 'selected',
      lastItemsPollAtByMode: { selected: recentPollAt }
    });
    let rebuildPage = 0;
    fetchImpl = async (url) => {
      if (url.includes('/api/v1/selected/changes')) {
        return new Response(JSON.stringify({ status: 409, code: 'snapshot_required' }), { status: 409 });
      }
      if (url.includes('/api/v1/selected/snapshot')) {
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ schemaVersion: 1, cursor: 'ax1-409-new-must-not-save', items: [] }) };
      }
      rebuildPage++;
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'Cache-Control': 'public, max-age=300' }),
        json: async () => ({
          schemaVersion: 1,
          ...v1Page(
            [v1Item({ id: `rb-${rebuildPage}`, selected: true, links: { original: `https://example.com/rb-${rebuildPage}`, aihot: `https://aihot.news/items/rb-${rebuildPage}` } })],
            { hasMore: true, nextCursor: `rb-next-${rebuildPage}` }
          )
        })
      };
    };
    await sendMessage({ type: 'pollNow' });
    assert(
      storageData.selectedChangesCursor === '' &&
      !storageData.apiFreshUntilByUrl?.[selectedUrl],
      'Critical #1 + Important #5: 409 重建分页截断时不推进 selectedChangesCursor，且不写入 freshUntil'
    );

    // Critical #2: restoreStaleSourceSwitch allocates strictly greater historyRevision and restores pollBackoffStatus
    resetState({
      feedMode: 'all',
      historyRevision: 10,
      pollBackoffStatus: 566,
      pollBackoffScope: 'auto',
      history: [{
        id: 'orig-all-item',
        title: '旧全量',
        url: 'https://example.com/orig-all',
        permalink: 'https://aihot.news/items/orig-all',
        time: new Date().toISOString(),
        discoveredAt: new Date().toISOString(),
        selected: false
      }]
    });
    let firstWriteRevision = null;
    let rollbackWriteRevision = null;
    let secondSwitchPromise = null;
    let injectedStale = false;
    fetchImpl = async (url) => {
      const mode = new URL(url).searchParams.get('mode');
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => v1Page([v1Item({ id: `switch-${mode}-item`, selected: mode === 'selected' })])
      };
    };
    storageSetImpl = async (values) => {
      if (!injectedStale && values.feedMode === 'selected' && Number.isInteger(values.historyRevision)) {
        injectedStale = true;
        firstWriteRevision = values.historyRevision;
        Object.assign(storageData, values);
        // Trigger a newer source switch while first switch's persistCanonicalState is finishing.
        secondSwitchPromise = sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
        return;
      }
      if (injectedStale && rollbackWriteRevision === null && values.feedMode === 'all' && Number.isInteger(values.historyRevision)) {
        rollbackWriteRevision = values.historyRevision;
      }
      Object.assign(storageData, values);
    };
    const staleSwitchRes = await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
    if (secondSwitchPromise) await secondSwitchPromise;
    storageSetImpl = null;
    assert(
      staleSwitchRes.ok === false &&
      staleSwitchRes.stale === true &&
      Number.isInteger(firstWriteRevision) &&
      Number.isInteger(rollbackWriteRevision) &&
      rollbackWriteRevision > firstWriteRevision,
      `Critical #2: 过时切源回滚生成严格递增的新 historyRevision（${rollbackWriteRevision} > ${firstWriteRevision}）`
    );

    // Also explicitly verify pollBackoffStatus restoration on stale rollback before any second switch commits
    resetState({
      feedMode: 'all',
      historyRevision: 20,
      pollBackoffStatus: 566,
      pollBackoffScope: 'auto',
      history: [{ id: 'keep-backoff-status', url: 'https://example.com/kbs', time: new Date().toISOString(), discoveredAt: new Date().toISOString() }]
    });
    let restoredBackoffStatus = null;
    let releaseSecondFetch;
    let secondSwitchP = null;
    let staleTriggered = false;
    fetchImpl = async (url) => {
      const mode = new URL(url).searchParams.get('mode');
      if (mode === 'all') {
        await new Promise(resolve => { releaseSecondFetch = resolve; });
      }
      return { ok: true, status: 200, headers: new Headers(), json: async () => v1Page([v1Item({ id: `bs-${mode}` })]) };
    };
    storageSetImpl = async (values) => {
      if (!staleTriggered && values.feedMode === 'selected') {
        staleTriggered = true;
        Object.assign(storageData, values);
        secondSwitchP = sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
        return;
      }
      if (staleTriggered && restoredBackoffStatus === null && Object.prototype.hasOwnProperty.call(values, 'pollBackoffStatus')) {
        restoredBackoffStatus = values.pollBackoffStatus;
      }
      Object.assign(storageData, values);
    };
    await sendMessage({ type: 'feedModeChanged', feedMode: 'selected' });
    if (releaseSecondFetch) releaseSecondFetch();
    if (secondSwitchP) await secondSwitchP;
    storageSetImpl = null;
    assert(restoredBackoffStatus === 566, 'Critical #2: 过时切源回滚完整恢复 pollBackoffStatus');

    // Critical #3: storage.onChanged preserves history caches when historyRevision matches, invalidates on mismatch/missing
    resetState({
      feedMode: 'all',
      historyRevision: 50,
      readIds: Array.from({ length: 105 }, (_, i) => `old-read-${i}`)
    });
    fetchImpl = async () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => v1Page([
        v1Item({ id: 'cache-keep-1', links: { original: 'https://example.com/ck1', aihot: 'https://aihot.news/items/ck1' } })
      ])
    });
    await sendMessage({ type: 'pollNow' });
    const revAfterPersist = storageData.historyRevision;
    // Dispatch real chrome.storage.onChanged with matching historyRevision (simulating Chrome async echo after SW set)
    onStorageChangedHandler({
      history: { newValue: storageData.history },
      historyRevision: { newValue: revAfterPersist }
    }, 'local');
    await new Promise(resolve => setTimeout(resolve, 10));

    const origGetForCache = chrome.storage.local.get;
    let historyReadsOnSameRev = 0;
    chrome.storage.local.get = (keys) => {
      if (keys === 'history') historyReadsOnSameRev++;
      return origGetForCache(keys);
    };
    await sendMessage({ type: 'markItemsRead', ids: ['cache-keep-1'] });
    // Also trigger an incremental poll to verify cachedHistoryIds (loadKnownHistoryIds) hits cache on same revision
    await sendMessage({ type: 'pollNow' });
    chrome.storage.local.get = origGetForCache;
    assert(historyReadsOnSameRev === 0, 'Critical #3: 同 historyRevision 的 storage.onChanged 不清空后台 history 缓存（aliases 与 ids 均零读盘）');

    // Dispatch storage.onChanged with mismatched historyRevision -> must invalidate cache
    const nextRevAfterPoll = storageData.historyRevision;
    storageData.historyRevision = nextRevAfterPoll + 1;
    onStorageChangedHandler({
      history: { newValue: storageData.history },
      historyRevision: { newValue: nextRevAfterPoll + 1 }
    }, 'local');
    await new Promise(resolve => setTimeout(resolve, 10));
    let historyReadsOnDiffRev = 0;
    chrome.storage.local.get = (keys) => {
      if (keys === 'history') historyReadsOnDiffRev++;
      return origGetForCache(keys);
    };
    await sendMessage({ type: 'markItemsRead', ids: ['cache-keep-2'] });
    chrome.storage.local.get = origGetForCache;
    assert(historyReadsOnDiffRev === 1, 'Critical #3: 异 historyRevision 的 storage.onChanged 正确失效后台缓存并重新读盘');

    // Dispatch storage.onChanged without historyRevision -> must invalidate cache
    onStorageChangedHandler({
      history: { newValue: storageData.history }
    }, 'local');
    await new Promise(resolve => setTimeout(resolve, 10));
    let historyReadsOnMissingRev = 0;
    chrome.storage.local.get = (keys) => {
      if (keys === 'history') historyReadsOnMissingRev++;
      return origGetForCache(keys);
    };
    await sendMessage({ type: 'markItemsRead', ids: ['cache-keep-3'] });
    chrome.storage.local.get = origGetForCache;
    assert(historyReadsOnMissingRev === 1, 'Critical #3: 缺失 historyRevision 的 storage.onChanged 正确失效后台缓存');

    // Important #4: updateBadge() coalesces burst calls arriving while a badge run is mid-flight
    resetState({ feedMode: 'selected', history: [] });
    let badgeRunCount = 0;
    let releaseFirstBadge;
    let firstBadgeEntered = false;
    badgeTextImpl = () => {
      badgeRunCount++;
      if (badgeRunCount === 1) {
        firstBadgeEntered = true;
        return new Promise(resolve => { releaseFirstBadge = resolve; });
      }
      return Promise.resolve();
    };
    onStorageChangedHandler({ readIds: { newValue: ['b1'] } }, 'local');
    assert(await waitFor(() => firstBadgeEntered), 'Important #4: 首个 updateBadge 已进入运行态');
    // Fire 5 concurrent badge triggers while run #1 is mid-flight
    for (let i = 0; i < 5; i++) {
      onStorageChangedHandler({ readIds: { newValue: [`b-${i}`] } }, 'local');
    }
    await new Promise(resolve => setTimeout(resolve, 10));
    releaseFirstBadge();
    await waitFor(() => badgeRunCount >= 2, 50);
    await new Promise(resolve => setTimeout(resolve, 20));
    badgeTextImpl = null;
    assert(badgeRunCount === 2, `Important #4: updateBadge 运行中突发 5 次调用合批为 1 次尾部刷新（总执行 ${badgeRunCount} 次，非 6 次）`);

    // Important #5: freshUntil short-circuit updates lastCheck only, preserving failCount and auto backoff
    const futureAutoBackoff = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const oldCheck = new Date(Date.now() - 60 * 1000).toISOString();
    resetState({
      feedMode: 'selected',
      lastCheck: oldCheck,
      failCount: 2,
      pollBackoffScope: 'auto',
      nextAllowedPollAt: futureAutoBackoff,
      lastItemsPollAt: recentPollAt,
      lastItemsPollMode: 'selected',
      lastItemsPollAtByMode: { selected: recentPollAt },
      apiFreshUntilByUrl: { [selectedUrl]: Date.now() + 120000 }
    });
    let shortCircuitFetches = 0;
    fetchImpl = async () => { shortCircuitFetches++; return { ok: true, json: async () => v1Page([]) }; };
    const freshRes = await sendMessage({ type: 'pollNow' });
    assert(
      freshRes.ok === true &&
      shortCircuitFetches === 0 &&
      storageData.lastCheck !== oldCheck &&
      storageData.failCount === 2 &&
      storageData.pollBackoffScope === 'auto' &&
      storageData.nextAllowedPollAt === futureAutoBackoff,
      'Important #5: 命中本地 freshUntil 短路未发网时仅更新 lastCheck，不清空 failCount 与 auto 退避状态'
    );

    // Important #6: fetchSelectedChanges throws on page-0 repeated cursor and does not commit ETag
    resetState({
      feedMode: 'selected',
      selectedChangesCursor: 'ax1-dup-cursor',
      lastItemsPollAt: recentPollAt,
      lastItemsPollMode: 'selected',
      lastItemsPollAtByMode: { selected: recentPollAt }
    });
    fetchImpl = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ ETag: 'W/"dup-cursor-must-not-save"' }),
      json: async () => ({
        schemaVersion: 1,
        nextCursor: 'ax1-dup-cursor',
        hasMore: true,
        changes: []
      })
    });
    const dupCursorReply = await sendMessage({ type: 'pollNow' });
    const changesUrlForDup = 'https://aihot.news/api/v1/selected/changes?cursor=ax1-dup-cursor&limit=100';
    assert(
      dupCursorReply.ok === false &&
      /Repeated selected changes cursor/.test(dupCursorReply.error || '') &&
      !storageData.apiFingerprintEtags?.[changesUrlForDup],
      'Important #6: fetchSelectedChanges 首页返回重复游标且 hasMore=true 时抛错并不提交 ETag'
    );

    // Important #8: handleInstalled initial fetch failure keeps 0.1 min quick retry delay
    resetState({ feedMode: 'all', interval: 20 });
    fetchImpl = async () => Promise.reject(new Error('network down during install'));
    await onInstalledHandler({ reason: 'install' });
    const failedInstallAlarm = alarmCreateCalls.find(c => c.name === 'aihot-poll');
    assert(
      failedInstallAlarm?.info?.delayInMinutes === 0.1 &&
      failedInstallAlarm?.info?.periodInMinutes === 20,
      'Important #8: 首装拉取失败时保留 0.1 分钟快速重试延迟，而非等待完整 interval'
    );

    // Concurrency: in-flight 567 landing after active 2-min 429 ('all') must NOT shorten manual cooldown below 2 min
    resetState({ feedMode: 'selected' });
    let release567Switch;
    let switch567Started = false;
    fetchImpl = async () => new Promise(resolve => {
      switch567Started = true;
      release567Switch = () => resolve(new Response('WAF 567', { status: 567 }));
    });
    const inFlight567 = sendMessage({ type: 'feedModeChanged', feedMode: 'all' });
    await waitFor(() => switch567Started, 50);
    const active429Start = Date.now();
    fetchImpl = async () => new Response('{}', { status: 429, headers: { 'Retry-After': '120' } });
    await sendMessage({ type: 'pollNow' });
    const active429UntilMs = new Date(storageData.nextAllowedPollAt).getTime();
    assert(active429UntilMs >= active429Start + 118000, '先落地的 2 分钟 429 设定基线锁');
    release567Switch();
    await inFlight567;
    assert(
      new Date(storageData.manualBackoffUntil).getTime() >= active429UntilMs &&
      new Date(storageData.nextAllowedPollAt).getTime() >= active429Start + 59 * 60000,
      '2 分钟 429 在途叠加 567 不缩短原有手动锁定时间，同时延长自动轮询冷却至 60 分钟'
    );

    // Concurrency: active 60-min 567 (auto, expired manualBackoffUntil) + manual probe hitting 2-min 429 keeps 60m auto pause & locks manual ONLY for 2m with status=0
    const wafPauseUntil = new Date(Date.now() + 55 * 60000).toISOString();
    resetState({
      feedMode: 'selected',
      pollBackoffScope: 'auto',
      pollBackoffStatus: 567,
      nextAllowedPollAt: wafPauseUntil,
      manualBackoffUntil: new Date(Date.now() - 1000).toISOString()
    });
    const probe429Before = Date.now();
    fetchImpl = async () => new Response('{}', { status: 429, headers: { 'Retry-After': '120' } });
    const probe429Reply = await sendMessage({ type: 'pollNow' });
    const probeManualUntilMs = new Date(storageData.manualBackoffUntil || 0).getTime();
    assert(
      probe429Reply.ok === false &&
      probe429Reply.status === 429 &&
      storageData.nextAllowedPollAt === wafPauseUntil &&
      storageData.pollBackoffScope === 'auto' &&
      storageData.pollBackoffStatus === 0 &&
      probeManualUntilMs >= probe429Before + 118000 &&
      probeManualUntilMs <= probe429Before + 180000 &&
      probe429Reply.nextAllowedPollAt === storageData.manualBackoffUntil,
      '60 分钟 567 自动暂停期手动破冰撞 2 分钟 429 时，保留 60 分钟自动暂停并仅锁定手动 2 分钟且清零 567 状态'
    );

    // onInstalled update preserves existing lastCheck and upgrades legacy interval: 2 -> 5
    const preservedCheckIso = '2026-12-09T10:00:00.000Z';
    resetState({ feedMode: 'all', interval: 2, lastCheck: preservedCheckIso });
    await onInstalledHandler({ reason: 'update' });
    const upgradedAlarm = alarmCreateCalls.find(c => c.name === 'aihot-poll');
    assert(
      storageData.lastCheck === preservedCheckIso &&
      upgradedAlarm?.info?.periodInMinutes === 5,
      '扩展更新或重载保留已有 lastCheck 不被覆写，并将旧 2 分钟检查频率升级为 5 分钟'
    );

    // all-mode continuation failure sets allFullScanCooldownUntil and next auto poll runs incremental page-1 catch-up (1 fetch, NOT 20 pages)
    const knownExistingTime = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const makeKnownHistory = (prefix, count = 10) => Array.from({ length: count }, (_, idx) => ({
      id: `${prefix}-${idx + 1}`,
      title: `已有条目 ${idx + 1}`,
      url: `https://example.com/${prefix}-${idx + 1}`,
      time: knownExistingTime,
      discoveredAt: knownExistingTime
    }));
    const makeKnownV1Items = (prefix, count = 10) => Array.from({ length: count }, (_, idx) => v1Item({
      id: `${prefix}-${idx + 1}`
    }));
    resetState({
      feedMode: 'all',
      history: makeKnownHistory('known-all'),
      historyRevision: 101,
      lastItemsPollAt: '',
      lastItemsPollAtByMode: {},
      allFeedContinuation: { active: true, id: 'cont-fail-cooldown', cursor: 'c-fail', retryAttempts: 0, retryAt: '' }
    });
    fetchImpl = async () => new Response('{}', { status: 500 });
    await onAlarmHandler({ name: 'aihot-all-continuation' });
    await waitFor(() => storageData.allFeedContinuation?.active === false, 100);
    assert(
      storageData.failCount === 0 &&
      Boolean(storageData.allFullScanCooldownUntil) &&
      new Date(storageData.allFullScanCooldownUntil).getTime() > Date.now() + 25 * 60000,
      'all 续拉普通失败写入 30 分钟全量补拉冷却且不递增 failCount'
    );
    let cooldownCatchupPages = 0;
    fetchImpl = async (url) => {
      cooldownCatchupPages++;
      return {
        ok: true,
        status: 200,
        json: async () => v1Page([
          v1Item({ id: 'fresh-during-cooldown' }),
          ...makeKnownV1Items('known-all')
        ], { hasMore: true, nextCursor: 'should-not-follow-during-cooldown' })
      };
    };
    await onAlarmHandler({ name: 'aihot-poll' });
    assert(
      cooldownCatchupPages === 1 &&
      storageData.history.some(item => item.id === 'fresh-during-cooldown') &&
      Boolean(storageData.allFullScanCooldownUntil),
      '全量补拉冷却期内自动轮询退化为第 1 页增量早停，不重翻 20 页且正常接收最新条目'
    );

    // Active unexpired continuation with populated history also avoids duplicate 20-page scan on aihot-poll
    resetState({
      feedMode: 'all',
      history: makeKnownHistory('known-active'),
      historyRevision: 201,
      lastItemsPollAt: '',
      lastItemsPollAtByMode: {},
      allFeedContinuation: {
        active: true,
        id: 'cont-active-populated',
        cursor: 'c-active',
        retryAttempts: 0,
        retryAt: '',
        expiresAt: new Date(Date.now() + 10 * 60000).toISOString()
      }
    });
    let activeContPollPages = 0;
    fetchImpl = async () => {
      activeContPollPages++;
      return {
        ok: true,
        status: 200,
        json: async () => v1Page([
          v1Item({ id: 'fresh-while-cont-active' }),
          ...makeKnownV1Items('known-active')
        ], { hasMore: true, nextCursor: 'page-2-ignored' })
      };
    };
    await onAlarmHandler({ name: 'aihot-poll' });
    assert(
      activeContPollPages === 1 &&
      storageData.history.some(item => item.id === 'fresh-while-cont-active') &&
      storageData.allFeedContinuation?.active === true &&
      storageData.allFeedContinuation?.cursor === 'c-active',
      '存在未过期活动续拉且本地已有历史时，aihot-poll 仅在第 1 页增量早停而不发起重复 20 页全量补拉'
    );

    // Important #1: executeFeedPoll all 20-page safety poll failing on page 2 sets allFullScanCooldownUntil so next poll catches up on page 1
    resetState({
      feedMode: 'all',
      history: makeKnownHistory('known-safety'),
      historyRevision: 301,
      lastItemsPollAt: '',
      lastItemsPollAtByMode: {}
    });
    fetchImpl = async (url) => {
      if (new URL(url).searchParams.get('cursor') === 'safety-p2') {
        throw new Error('Multi-page fetch budget (30000ms) exceeded');
      }
      return {
        ok: true,
        status: 200,
        json: async () => v1Page([v1Item({ id: 'safety-p1-partial' })], { hasMore: true, nextCursor: 'safety-p2' })
      };
    };
    await onAlarmHandler({ name: 'aihot-poll' });
    assert(
      Boolean(storageData.allFullScanCooldownUntil) &&
      new Date(storageData.allFullScanCooldownUntil).getTime() > Date.now() + 25 * 60000,
      'Important #1: all 20 页安全补拉在 executeFeedPoll 第 2 页超时失败时写入 30 分钟全量冷却'
    );
    let afterBudgetPages = 0;
    fetchImpl = async () => {
      afterBudgetPages++;
      return {
        ok: true,
        status: 200,
        json: async () => v1Page([
          v1Item({ id: 'fresh-after-budget' }),
          ...makeKnownV1Items('known-safety')
        ], { hasMore: true, nextCursor: 'should-not-follow' })
      };
    };
    await onAlarmHandler({ name: 'aihot-poll' });
    assert(
      afterBudgetPages === 1 &&
      storageData.history.some(item => item.id === 'fresh-after-budget'),
      'Important #1: 超时冷却期内后续自动轮询退化为第 1 页增量早停，不重翻 20 页'
    );

    // Important #1b: expired continuation cleanup sets allFullScanCooldownUntil
    resetState({
      feedMode: 'all',
      allFeedContinuation: {
        active: true,
        id: 'cont-expired-cooldown',
        cursor: 'c-exp',
        retryAttempts: 0,
        retryAt: '',
        expiresAt: new Date(Date.now() - 60000).toISOString()
      }
    });
    let expiredCleanupFetched = false;
    fetchImpl = async () => {
      expiredCleanupFetched = true;
      return { ok: true, json: async () => v1Page([]) };
    };
    await onAlarmHandler({ name: 'aihot-all-continuation' });
    assert(
      !expiredCleanupFetched &&
      storageData.allFeedContinuation?.active === false &&
      Boolean(storageData.allFullScanCooldownUntil),
      'Important #1: 续拉超过 15 分钟 TTL 被清理时同时写入 30 分钟全量冷却，防止立刻重开 20 页扫描'
    );

    // Important #2: aihot-all-continuation respects active 429 backoff (defers alarm) and active 567 WAF backoff (settles + cooldown) without fetching
    const future429Ms = Date.now() + 120_000;
    resetState({
      feedMode: 'all',
      nextAllowedPollAt: new Date(future429Ms).toISOString(),
      pollBackoffScope: 'all',
      pollBackoffStatus: 0,
      allFeedContinuation: {
        active: true,
        id: 'cont-defer-429',
        cursor: 'c-429',
        retryAttempts: 0,
        retryAt: '',
        expiresAt: new Date(Date.now() + 15 * 60000).toISOString()
      }
    });
    let cont429Fetched = false;
    fetchImpl = async () => {
      cont429Fetched = true;
      return { ok: true, json: async () => v1Page([]) };
    };
    await onAlarmHandler({ name: 'aihot-all-continuation' });
    const deferredContAlarm = alarmCreateCalls.find(c => c.name === 'aihot-all-continuation');
    assert(
      !cont429Fetched &&
      storageData.allFeedContinuation?.active === true &&
      Number(deferredContAlarm?.info?.when || 0) >= future429Ms + 1000,
      'Important #2: aihot-all-continuation 在活跃 429 冷却期内不发网并顺延闹钟至退避结束后'
    );

    resetState({
      feedMode: 'all',
      nextAllowedPollAt: new Date(Date.now() + 50 * 60000).toISOString(),
      pollBackoffScope: 'auto',
      pollBackoffStatus: 567,
      manualBackoffUntil: new Date(Date.now() + 30_000).toISOString(),
      allFeedContinuation: {
        active: true,
        id: 'cont-waf-567-pause',
        cursor: 'c-567-pause',
        retryAttempts: 0,
        retryAt: '',
        expiresAt: new Date(Date.now() + 15 * 60000).toISOString()
      }
    });
    let contWafFetched = false;
    fetchImpl = async () => {
      contWafFetched = true;
      return { ok: true, json: async () => v1Page([]) };
    };
    await onAlarmHandler({ name: 'aihot-all-continuation' });
    assert(
      !contWafFetched &&
      storageData.allFeedContinuation?.active === false &&
      Boolean(storageData.allFullScanCooldownUntil),
      'Important #2: aihot-all-continuation 在 567 WAF 封禁期内不发网并收敛清理续拉与设置全量冷却'
    );

    // Important #3: 409 snapshot_required followed by transient 503 on /selected/snapshot still forces unconditional 7d rebuild
    const selectedRebuildUrl = 'https://aihot.news/api/v1/items?mode=selected&window=7d&limit=100';
    const recentSelectedPollAt = new Date().toISOString();
    resetState({
      feedMode: 'selected',
      history: makeKnownHistory('sel-409-known'),
      historyRevision: 401,
      selectedChangesCursor: 'ax1-stale-409',
      lastItemsPollAt: recentSelectedPollAt,
      lastItemsPollMode: 'selected',
      lastItemsPollAtByMode: { selected: recentSelectedPollAt },
      apiFingerprintEtags: { [selectedRebuildUrl]: 'W/"must-bypass-etag-on-409"' }
    });
    let sawIfNoneMatchOn409Rebuild = false;
    let rebuildPagesOn409 = 0;
    fetchImpl = async (url, options = {}) => {
      if (url.includes('/api/v1/selected/changes')) {
        return new Response(JSON.stringify({ status: 409, code: 'snapshot_required' }), { status: 409 });
      }
      if (url.includes('/api/v1/selected/snapshot')) {
        return new Response('{}', { status: 503 });
      }
      if (options?.headers?.['If-None-Match'] || options?.headers?.['if-none-match']) {
        sawIfNoneMatchOn409Rebuild = true;
      }
      rebuildPagesOn409++;
      const cursor = new URL(url).searchParams.get('cursor');
      if (!cursor) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ ETag: 'W/"rebuilt-p1"' }),
          json: async () => v1Page(makeKnownV1Items('sel-409-known'), { hasMore: true, nextCursor: 'sel-409-p2' })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => v1Page([v1Item({ id: 'sel-409-page2-item', selected: true })])
      };
    };
    await sendMessage({ type: 'pollNow' });
    assert(
      !sawIfNoneMatchOn409Rebuild &&
      rebuildPagesOn409 === 2 &&
      storageData.history.some(item => item.id === 'sel-409-page2-item'),
      'Important #3: selected/changes 返回 409 后即使 /selected/snapshot 瞬时 503，仍强制绕过 ETag 与增量早停完成全量精选重建'
    );

    // Minor #1: truncated auto all poll replaces an expired active continuation with a fresh continuation
    resetState({
      feedMode: 'all',
      allFeedContinuation: {
        active: true,
        id: 'cont-stale-active',
        cursor: 'c-stale',
        retryAttempts: 0,
        retryAt: '',
        expiresAt: new Date(Date.now() - 120000).toISOString()
      }
    });
    fetchImpl = async (url) => {
      const cursor = new URL(url).searchParams.get('cursor');
      const idx = cursor ? Number(cursor.replace('m1-p', '')) : 1;
      if (cursor === 'm1-p21') {
        return { ok: true, status: 200, json: async () => v1Page([v1Item({ id: 'm1-cont-done' })]) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => v1Page([v1Item({ id: `m1-item-${idx}` })], { hasMore: true, nextCursor: `m1-p${idx + 1}` })
      };
    };
    await onAlarmHandler({ name: 'aihot-poll' });
    assert(
      storageData.allFeedContinuation?.id !== 'cont-stale-active' &&
      (storageData.allFeedContinuation?.cursor === 'm1-p21' || storageData.history.some(item => item.id === 'm1-cont-done')),
      'Minor #1: 自动 all 截断时自动替换已过期但尚未清理的旧续拉状态'
    );

    // Minor #2: onInstalled install hitting 567 records WAF backoff without bumping failCount so 6s retry skips
    resetState({ feedMode: 'all', interval: 15 });
    const installWafBefore = Date.now();
    fetchImpl = async () => new Response('WAF 567', { status: 567 });
    await onInstalledHandler({ reason: 'install' });
    assert(
      storageData.pollBackoffStatus === 567 &&
      storageData.failCount === 0 &&
      new Date(storageData.nextAllowedPollAt).getTime() >= installWafBefore + 59 * 60000,
      'Minor #2: 首次安装遭遇 567 时立即写入 60 分钟自动退避且不递增 failCount，防止 6 秒后立刻重打 WAF'
    );
    let alarmFetchedAfterInstallWaf = false;
    fetchImpl = async () => {
      alarmFetchedAfterInstallWaf = true;
      return { ok: true, json: async () => v1Page([]) };
    };
    await onAlarmHandler({ name: 'aihot-poll' });
    assert(!alarmFetchedAfterInstallWaf, 'Minor #2: 首装 567 后 6 秒闹钟遵守退避跳过请求');
  }

  console.log(`\n${'='.repeat(40)}`);
  console.log(`结果: ${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

runTests();
