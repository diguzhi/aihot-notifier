/**
 * Popup reliability helpers
 * 运行: node test-popup-reliability.js
 */

const assert = require('assert');
const {
  createMutationQueue,
  createPopupStatusController,
  formatRefreshErrorMessage,
  formatFeedModeErrorMessage,
  createSettingsPanelController,
  createFeedModeSwitchController,
  createLatestWinsLoadController,
  createPopupInitializationController,
  createAllFeedContinuationStatusController,
  createPopupStorageChangeHandler,
  createSessionWatchPinTracker,
  hasActiveWatchRuleMatch,
  captureWatchRuleActionFocus,
  restoreWatchRuleActionFocus,
  captureScrollAnchor,
  buildScrollPosition,
  restoreScrollAnchor,
  applyOptimisticReadState,
  runMarkAllReadMutation,
  runOpenItemMutation,
  createConfigMutationController,
  removeOptimisticReadAliases,
  moveWatchRule,
  sortWatchItemsByRulePriority,
  buildHistoryRenderSignature,
  getSafeHttpsUrl,
  openHttpsUrl
} = require('./popup-reliability.js');

async function waitFor(check) {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (check()) return;
    await Promise.resolve();
  }
  throw new Error('Timed out waiting for test condition');
}

function testPopupStatusControllerKeepsErrorsVisible() {
  const states = [];
  const status = createPopupStatusController((message, kind) => states.push({ message, kind }));
  status.show('正在补充更多内容…', { source: 'continuation' });
  status.show('刷新失败，请重试。');
  status.show('', { source: 'continuation' });
  assert.deepStrictEqual(states.at(-1), { message: '刷新失败，请重试。', kind: 'error' }, '续拉结束不会覆盖较新的错误提示');
  status.show('');
  assert.deepStrictEqual(states.at(-1), { message: '', kind: '' }, '成功状态可清除旧错误');
}

function testFormatRefreshErrorMessage() {
  const now = 1_700_000_000_000;
  assert.strictEqual(
    formatRefreshErrorMessage({ backoff: true, nextAllowedPollAt: new Date(now + 44_200).toISOString() }, now),
    '刷新冷却中，请 45 秒后再试。',
    '不足一分钟的冷却提示按向上取整秒数展示'
  );
  assert.strictEqual(
    formatRefreshErrorMessage({ backoff: true, nextAllowedPollAt: new Date(now + 59_000).toISOString() }, now),
    '刷新冷却中，请 59 秒后再试。',
    '59 秒边界仍按秒数展示'
  );
  assert.strictEqual(
    formatRefreshErrorMessage({ backoff: true, nextAllowedPollAt: new Date(now + 60_000).toISOString() }, now),
    '刷新冷却中，请 1 分钟后再试。',
    '60 秒边界切换为 1 分钟展示'
  );
  assert.strictEqual(
    formatRefreshErrorMessage({ backoff: true, nextAllowedPollAt: new Date(now + 61_000).toISOString() }, now),
    '刷新冷却中，请 2 分钟后再试。',
    '61 秒边界按向上取整 2 分钟展示'
  );
  assert.strictEqual(
    formatRefreshErrorMessage({ backoff: true, nextAllowedPollAt: new Date(now + 90_000).toISOString() }, now),
    '刷新冷却中，请 2 分钟后再试。',
    '超过一分钟的冷却提示按向上取整分钟数展示'
  );
  assert.strictEqual(
    formatRefreshErrorMessage({ backoff: true, nextAllowedPollAt: new Date(now - 1000).toISOString() }, now),
    '刷新冷却中，请稍后再试。',
    '冷却时间戳已过期或缺失时回退为通用冷却文案'
  );
  assert.strictEqual(
    formatRefreshErrorMessage({ backoff: false, nextAllowedPollAt: new Date(now + 45_000).toISOString() }, now),
    '刷新失败，请 45 秒后再试。',
    '首次触发限流失败时直接告知需要等待的时间'
  );
  assert.strictEqual(
    formatRefreshErrorMessage({ partial: true }, now),
    '已更新最新内容，部分历史加载失败。',
    '部分分页落盘时告知用户已更新最新内容'
  );
  assert.strictEqual(
    formatRefreshErrorMessage({ partial: true, nextAllowedPollAt: new Date(now + 45_000).toISOString() }, now),
    '已更新最新内容，其余分页请 45 秒后再试。',
    '部分分页落盘且触发限流时提示其余分页等待时间'
  );
  assert.strictEqual(
    formatRefreshErrorMessage(new Error('network error'), now),
    '刷新失败，请重试。',
    '普通失败沿用常规重试提示'
  );
  assert.strictEqual(
    formatFeedModeErrorMessage({ backoff: true, nextAllowedPollAt: new Date(now + 45_000).toISOString() }, now),
    '刷新冷却中，请 45 秒后再试，已恢复原选择。',
    '切源遇到冷却时提示剩余秒数与恢复原选择'
  );
  assert.strictEqual(
    formatFeedModeErrorMessage({ backoff: true }, now),
    '刷新冷却中，请稍后再试，已恢复原选择。',
    '切源遇到无时间戳冷却时提示稍后再试与恢复原选择'
  );
  assert.strictEqual(
    formatFeedModeErrorMessage({ backoff: false, nextAllowedPollAt: new Date(now + 45_000).toISOString() }, now),
    '切换内容源失败，请 45 秒后再试，已恢复原选择。',
    '切源首次触发限流时提示等待时间与恢复原选择'
  );
  assert.strictEqual(
    formatFeedModeErrorMessage(new Error('network failed'), now),
    '切换内容源失败，已恢复原选择。',
    '切源普通失败沿用常规回滚提示'
  );
  assert.strictEqual(
    formatRefreshErrorMessage({ status: 566, backoff: true, nextAllowedPollAt: new Date(now + 3600_000).toISOString() }, now),
    '触发站点频率限制，请 60 分钟后再试。',
    'HTTP 566 限流返回清晰中文频率限制提示'
  );
  assert.strictEqual(
    formatRefreshErrorMessage({ status: 567, partial: true, nextAllowedPollAt: new Date(now + 1800_000).toISOString() }, now),
    '已更新最新内容，触发站点频率限制，其余分页请 30 分钟后再试。',
    'HTTP 567 部分分页落盘提示其余分页频率限制等待时间'
  );
  assert.strictEqual(
    formatFeedModeErrorMessage({ status: 566, backoff: true, nextAllowedPollAt: new Date(now + 1200_000).toISOString() }, now),
    '触发站点频率限制，请 20 分钟后再试，已恢复原选择。',
    '切源触发 HTTP 566 提示频率限制并已恢复原选择'
  );
}

function testSettingsPanelControllerFocusAndInertState() {
  const frames = [];
  const classes = new Set();
  const focused = [];
  const panel = {
    classList: {
      contains(name) { return classes.has(name); },
      toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); }
    },
    toggleAttribute(name, enabled) { this[name] = enabled; }
  };
  const trigger = {
    attrs: {},
    setAttribute(name, value) { this.attrs[name] = value; },
    focus() { focused.push('trigger'); }
  };
  const title = { focus() { focused.push('summary'); } };
  const groups = [{ open: true, querySelector: selector => selector === '.setting-group-title' ? title : null }];
  const controller = createSettingsPanelController({ panel, trigger, groups, requestFrame: callback => frames.push(callback) });

  controller.setOpen(true);
  assert(classes.has('open'), 'opening settings adds the open state');
  assert.strictEqual(panel.inert, false, 'opening settings removes inert');
  assert.strictEqual(trigger.attrs['aria-expanded'], 'true', 'opening settings exposes expanded state');
  assert.strictEqual(groups[0].open, false, 'opening settings collapses groups');
  assert.deepStrictEqual(focused, [], 'opening does not focus before a rendering opportunity');
  frames.shift()();
  assert.deepStrictEqual(focused, [], 'the first frame leaves room for painting');
  frames.shift()();
  assert.deepStrictEqual(focused, ['summary'], 'the second frame focuses the first summary');

  controller.setOpen(false);
  assert(!classes.has('open'), 'closing settings removes the open state');
  assert.strictEqual(panel.inert, true, 'closing settings restores inert');
  assert.strictEqual(trigger.attrs['aria-expanded'], 'false', 'closing settings exposes collapsed state');
  assert.deepStrictEqual(focused, ['summary', 'trigger'], 'closing settings returns focus to the trigger');
  for (let i = 0; i < 5; i++) {
    controller.toggle({ focus: false });
    const expected = i % 2 === 0;
    assert.strictEqual(classes.has('open'), expected);
    assert.strictEqual(panel.inert, !expected);
    assert.strictEqual(trigger.attrs['aria-expanded'], String(expected));
  }
}

function testSettingsPanelControllerDropsDeferredFocusAfterCloseReopen() {
  const callbacks = [];
  const focused = [];
  const panel = { classList: { contains: () => false, toggle() {} }, toggleAttribute() {} };
  const trigger = { setAttribute() {}, focus: () => focused.push('trigger') };
  const title = { focus: () => focused.push('title') };
  const groups = [{ open: false, querySelector: () => title }];
  const controller = createSettingsPanelController({ panel, trigger, groups, requestFrame: cb => callbacks.push(cb) });
  controller.setOpen(true);
  controller.setOpen(false);
  controller.setOpen(true);
  callbacks[0]();
  assert.deepStrictEqual(focused, ['trigger'], 'deferred focus from a closed settings panel is discarded');
  callbacks[1]();
  assert.deepStrictEqual(focused, ['trigger'], 'reopening still waits for the second frame');
  callbacks[2]();
  assert.deepStrictEqual(focused, ['trigger', 'title'], 'the latest reopen receives focus once');
  controller.setOpen(true);
  callbacks[3]();
  controller.setOpen(false);
  callbacks[4]();
  assert.deepStrictEqual(focused, ['trigger', 'title', 'trigger'], 'closing between frames cancels focus');
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createFakeTimers() {
  let nextId = 0;
  const timers = new Map();
  return {
    timers,
    setTimer(callback, delay) {
      const id = ++nextId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    runOnly() {
      assert.strictEqual(timers.size, 1, 'exactly one trailing timer is pending');
      const [id, timer] = timers.entries().next().value;
      timers.delete(id);
      timer.callback();
    }
  };
}

async function testMutationQueue() {
  const enqueue = createMutationQueue();
  const events = [];
  let releaseFirst;
  const first = enqueue(async () => {
    events.push('first:start');
    await new Promise(resolve => { releaseFirst = resolve; });
    events.push('first:end');
  });
  const second = enqueue(async () => events.push('second'));

  await waitFor(() => releaseFirst);
  assert.deepStrictEqual(events, ['first:start'], 'queue must not start the second mutation early');
  releaseFirst();
  await Promise.all([first, second]);
  assert.deepStrictEqual(events, ['first:start', 'first:end', 'second'], 'queue preserves mutation order');
}

async function testFeedModeOptimisticProjectionAndLatestWins() {
  const requests = [];
  const projections = [];
  const successes = [];
  const rollbacks = [];
  const disabledStates = [];
  const controller = createFeedModeSwitchController({
    initialMode: 'selected',
    setDisabled: value => disabledStates.push(value),
    sendChange: mode => new Promise(resolve => requests.push({ mode, resolve })),
    loadProjection: (mode, options) => {
      projections.push({ mode, ...options });
      return Promise.resolve();
    },
    readCommittedMode: async () => 'selected',
    getFailCount: async () => 0,
    clearScrollPosition: () => {},
    rollback: async mode => rollbacks.push(mode),
    onSuccess: (_failCount, _context, mode) => successes.push(mode),
    onFailure: () => {}
  });

  const first = controller.switchFeedMode('all');
  assert.deepStrictEqual(projections[0], { mode: 'all', immediate: true, switchRequestId: 1 }, 'pending mode projects immediately before network completion');
  assert.strictEqual(requests[0].mode, 'all', 'source change starts without waiting for projection completion');
  assert.deepStrictEqual(controller.getState(), { committedMode: 'selected', pendingMode: 'all', switchRequestId: 1 }, 'controller owns committed and pending mode state');

  const second = controller.switchFeedMode('selected');
  assert.strictEqual(requests.length, 2, 'newer switch does not wait behind older network request');
  requests[0].resolve({ ok: true });
  await Promise.resolve();
  assert.deepStrictEqual(successes, [], 'stale completion cannot update controls, cache, or status');
  requests[1].resolve({ ok: true });
  await Promise.all([first, second]);
  assert.deepStrictEqual(successes, ['selected'], 'only the latest source selection reports success');
  assert.deepStrictEqual(rollbacks, [], 'successful latest selection does not roll back');
  assert.strictEqual(disabledStates.at(-1), false, 'latest request restores the selector');
  assert.deepStrictEqual(controller.getState(), { committedMode: 'selected', pendingMode: null, switchRequestId: 2 }, 'latest success becomes the committed mode');

  const failedRollbacks = [];
  const failedProjections = [];
  const failureEvents = [];
  const backoffUntil = new Date(Date.now() + 45_000).toISOString();
  const failingController = createFeedModeSwitchController({
    initialMode: 'selected',
    setDisabled: () => {},
    sendChange: async () => ({ ok: false, error: 'paused', status: 429, backoff: true, nextAllowedPollAt: backoffUntil }),
    loadProjection: async (mode, options) => failedProjections.push({ mode, ...options }),
    readCommittedMode: async () => 'selected',
    getFailCount: async () => 0,
    clearScrollPosition: () => {},
    rollback: async mode => failedRollbacks.push(mode),
    onSuccess: () => assert.fail('failed switch must not report success'),
    onFailure: (context, error) => failureEvents.push({ context, error })
  });
  await failingController.switchFeedMode('all', { tag: 'switch-ctx' });
  assert.deepStrictEqual(failedRollbacks, ['selected'], 'failed switch rereads authoritative mode and rolls back UI/cache only');
  assert.deepStrictEqual(failedProjections.map(entry => entry.mode), ['all', 'selected'], 'failure replaces optimistic projection with authoritative projection');
  assert.strictEqual(failureEvents.length, 1);
  assert.strictEqual(failureEvents[0].context.tag, 'switch-ctx');
  assert.strictEqual(failureEvents[0].error.backoff, true, 'feed mode failure forwards structured backoff flag');
  assert.strictEqual(failureEvents[0].error.nextAllowedPollAt, backoffUntil, 'feed mode failure forwards nextAllowedPollAt');
  assert.strictEqual(failureEvents[0].error.status, 429, 'feed mode failure forwards positive HTTP status');
}

async function testStaleSwitchCannotInvalidateNewOptimisticLoad() {
  const requests = [];
  const projections = [];
  const controller = createFeedModeSwitchController({
    initialMode: 'selected',
    setDisabled: () => {},
    sendChange: mode => new Promise(resolve => requests.push({ mode, resolve })),
    loadProjection: mode => {
      const deferred = createDeferred();
      projections.push({ mode, deferred });
      return deferred.promise;
    },
    readCommittedMode: async () => 'selected',
    getFailCount: async () => 0,
    clearScrollPosition: () => {},
    rollback: async () => {},
    onSuccess: () => {},
    onFailure: () => {}
  });

  const first = controller.switchFeedMode('all');
  requests[0].resolve({ ok: true });
  await Promise.resolve();
  const second = controller.switchFeedMode('selected');
  projections[0].deferred.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepStrictEqual(
    projections.map(entry => entry.mode),
    ['all', 'selected'],
    'stale switch must stop after its deferred optimistic projection and must not start another load'
  );

  requests[1].resolve({ ok: true });
  projections[1].deferred.resolve();
  await waitFor(() => projections.length === 3);
  projections[2].deferred.resolve();
  await Promise.all([first, second]);
}

async function testPendingModeStorageChanges() {
  const requests = [];
  const scheduled = [];
  const controller = createFeedModeSwitchController({
    initialMode: 'selected',
    setDisabled: () => {},
    sendChange: mode => new Promise(resolve => requests.push({ mode, resolve })),
    loadProjection: async () => {},
    readCommittedMode: async () => 'selected',
    getFailCount: async () => 0,
    clearScrollPosition: () => {},
    rollback: async () => {},
    onSuccess: () => {},
    onFailure: () => {}
  });
  const handleStorageChange = createPopupStorageChangeHandler({
    getFeedMode: controller.getDisplayMode,
    getSwitchRequestId: () => controller.getState().switchRequestId,
    scheduleLoad: (changes, mode, switchRequestId) => scheduled.push({ changes, mode, switchRequestId })
  });

  const switching = controller.switchFeedMode('all');
  handleStorageChange({ history: { newValue: [] }, feedMode: { newValue: 'selected' } }, 'local');
  assert.strictEqual(scheduled[0].mode, 'all', 'storage changes keep rendering the pending mode during a switch');
  assert.strictEqual(scheduled[0].switchRequestId, 1, 'storage load is fenced by the active switch request');
  handleStorageChange({ watchRules: { newValue: [{ id: 'high' }] } }, 'local');
  assert.strictEqual(scheduled.length, 2, '特关顺序变化触发资讯列表重新渲染');
  requests[0].resolve({ ok: true });
  await switching;
}

async function testLatestWinsLoadCoalescing() {
  const fakeTimers = createFakeTimers();
  const commits = [];
  let reads = 0;
  let switchRequestId = 0;
  const controller = createLatestWinsLoadController({
    read: async () => {
      reads++;
      return { history: [{ id: 'selected', selected: true }, { id: 'all-only', selected: false }] };
    },
    commit: (data, context) => commits.push({ data, context }),
    projectHistory: (history, mode) => mode === 'all' ? history : history.filter(item => item.selected === true),
    normalizeFeedMode: mode => mode === 'all' ? 'all' : 'selected',
    getSwitchRequestId: () => switchRequestId,
    setTimer: fakeTimers.setTimer,
    clearTimer: fakeTimers.clearTimer,
    debounceMs: 25
  });

  controller.scheduleLoad({ history: {} }, 'selected', 0);
  controller.scheduleLoad({ readIds: {} }, 'selected', 0);
  controller.scheduleLoad({ allFeedContinuation: {} }, 'selected', 0);
  assert.strictEqual(fakeTimers.timers.size, 1, 'relevant storage burst coalesces to one trailing load');
  fakeTimers.runOnly();
  await waitFor(() => commits.length === 1);
  assert.strictEqual(reads, 1, 'coalesced storage burst performs one durable read');
  assert.deepStrictEqual(commits[0].data.history.map(item => item.id), ['selected'], 'load projects canonical history before commit callbacks');
  assert.strictEqual(commits[0].data.feedMode, 'selected', 'committed cache data carries its matching normalized mode');
  assert.strictEqual(commits[0].context.source, 'storage', 'scheduled storage loads mark commit source as storage');

  controller.scheduleLoad({ historyDays: {} }, 'selected', 0);
  assert.strictEqual(fakeTimers.timers.size, 1, 'ordinary change schedules a timer');
  await controller.loadProjection('all', { immediate: true, switchRequestId: 0 });
  assert.strictEqual(fakeTimers.timers.size, 0, 'immediate source projection cancels the pending debounce');
  assert.strictEqual(commits[1].context.source, 'direct', 'direct loadProjection marks commit source as direct');

  const scrollAnchor = { scrollTop: 80, anchorUrl: 'first-visible', offsetTop: 18 };
  await controller.loadProjection('selected', { immediate: true, forceRender: true, scrollAnchor, switchRequestId: 0 });
  assert.strictEqual(commits.at(-1).context.forceRender, true, 'forced reload preserves the explicit forceRender intent for rollback commits');
  assert.deepStrictEqual(commits.at(-1).context.scrollAnchor, scrollAnchor, 'load commits preserve the scroll anchor for rerender restoration');
}

async function testLatestWinsLoadDropsStaleReads() {
  const reads = [];
  const commits = [];
  let switchRequestId = 4;
  const controller = createLatestWinsLoadController({
    read: () => {
      const deferred = createDeferred();
      reads.push(deferred);
      return deferred.promise;
    },
    commit: (data, context) => commits.push({ data, context }),
    projectHistory: history => history,
    normalizeFeedMode: mode => mode === 'all' ? 'all' : 'selected',
    getSwitchRequestId: () => switchRequestId
  });

  const first = controller.loadProjection('selected', { immediate: true, switchRequestId: 4 });
  const second = controller.loadProjection('all', { immediate: true, switchRequestId: 4 });
  reads[1].resolve({ history: [{ id: 'newer' }] });
  await second;
  reads[0].resolve({ history: [{ id: 'older' }] });
  await first;
  assert.deepStrictEqual(commits.map(entry => entry.data.history[0].id), ['newer'], 'older load completion performs zero observable callbacks');

  const fenced = controller.loadProjection('all', { immediate: true, switchRequestId: 4 });
  switchRequestId = 5;
  reads[2].resolve({ history: [{ id: 'wrong-switch' }] });
  await fenced;
  assert.deepStrictEqual(commits.map(entry => entry.data.history[0].id), ['newer'], 'load captured by a stale switch request performs zero callbacks');
}

async function testOrdinaryLoadCapturesLatestScrollAnchor() {
  const deferred = createDeferred();
  const commits = [];
  let currentAnchor = { scrollTop: 80, anchorUrl: 'before-read', offsetTop: 18 };
  const controller = createLatestWinsLoadController({
    read: () => deferred.promise,
    commit: (data, context) => commits.push({ data, context }),
    projectHistory: history => history,
    normalizeFeedMode: mode => mode === 'all' ? 'all' : 'selected',
    getSwitchRequestId: () => 0,
    captureScrollAnchor: () => currentAnchor
  });

  const loading = controller.loadProjection('selected', { switchRequestId: 0 });
  currentAnchor = { scrollTop: 120, anchorUrl: 'latest-visible', offsetTop: 7 };
  deferred.resolve({ history: [{ id: 'authoritative' }] });
  await loading;

  assert.deepStrictEqual(
    commits[0].context.scrollAnchor,
    currentAnchor,
    'ordinary commits capture the latest visible scroll anchor immediately before rendering'
  );
}

async function testOrdinaryLoadWithoutAnchorAppliesInitialPosition() {
  const commits = [];
  const controller = createLatestWinsLoadController({
    read: async () => ({ history: [{ id: 'authoritative' }] }),
    commit: (data, context) => commits.push({ data, context }),
    projectHistory: history => history,
    normalizeFeedMode: mode => mode === 'all' ? 'all' : 'selected',
    getSwitchRequestId: () => 0,
    captureScrollAnchor: () => null
  });

  await controller.loadProjection('selected', { switchRequestId: 0 });

  assert.strictEqual(commits[0].context.scrollAnchor, null, 'cold skeleton does not create an empty scroll anchor');
  assert.strictEqual(commits[0].context.applyInitialPosition, true, 'first real render applies the configured initial position when no item anchor exists');
}

async function testForcedRenderSurvivesCoalescedStorageLoad() {
  const fakeTimers = createFakeTimers();
  const reads = [];
  const commits = [];
  const scrollAnchor = { scrollTop: 80, anchorUrl: 'first-visible', offsetTop: 18 };
  const controller = createLatestWinsLoadController({
    read: () => {
      const deferred = createDeferred();
      reads.push(deferred);
      return deferred.promise;
    },
    commit: (data, context) => commits.push({ data, context }),
    projectHistory: history => history,
    normalizeFeedMode: mode => mode === 'all' ? 'all' : 'selected',
    getSwitchRequestId: () => 0,
    setTimer: fakeTimers.setTimer,
    clearTimer: fakeTimers.clearTimer,
    debounceMs: 25
  });

  const forcedLoad = controller.loadProjection('selected', {
    forceRender: true,
    scrollAnchor,
    switchRequestId: 0
  });
  await waitFor(() => reads.length === 1);
  controller.scheduleLoad({ readAllBefore: {} }, 'selected', 0);
  reads[0].resolve({ history: [{ id: 'same-authoritative-state' }] });
  assert.deepStrictEqual(await forcedLoad, { stale: true }, 'storage scheduling supersedes the in-flight forced read');
  assert.strictEqual(commits.length, 0, 'superseded forced reads do not commit stale data');

  fakeTimers.runOnly();
  await waitFor(() => reads.length === 2);
  reads[1].resolve({ history: [{ id: 'same-authoritative-state' }] });
  await waitFor(() => commits.length === 1);
  assert.strictEqual(commits[0].context.forceRender, true, 'the latest coalesced storage load retains the pending forced render');
  assert.deepStrictEqual(commits[0].context.scrollAnchor, scrollAnchor, 'the latest coalesced storage load retains the pending scroll anchor');
}

async function testForcedRenderIntentClearsAfterReadFailure() {
  const commits = [];
  let reads = 0;
  const controller = createLatestWinsLoadController({
    read: async () => {
      reads++;
      if (reads === 1) throw new Error('storage unavailable');
      return { history: [{ id: 'authoritative' }] };
    },
    commit: (data, context) => commits.push({ data, context }),
    projectHistory: history => history,
    normalizeFeedMode: mode => mode === 'all' ? 'all' : 'selected',
    getSwitchRequestId: () => 0
  });

  await assert.rejects(
    controller.loadProjection('selected', {
      forceRender: true,
      scrollAnchor: { scrollTop: 80, anchorUrl: 'old', offsetTop: 18 },
      switchRequestId: 0
    }),
    /storage unavailable/
  );
  await controller.loadProjection('selected', { switchRequestId: 0 });
  assert.strictEqual(commits[0].context.forceRender, false, 'a failed forced read does not poison the next ordinary load');
  assert.strictEqual(commits[0].context.scrollAnchor, null, 'a failed forced read does not reuse an expired scroll anchor');
}

async function testStaleInitializationCannotOverwriteCommittedMode() {
  let loadVersion = 0;
  const fullStorage = createDeferred();
  const scheduledModes = [];
  const feedController = createFeedModeSwitchController({
    initialMode: 'selected',
    setDisabled: () => {},
    sendChange: async () => ({ ok: true }),
    loadProjection: async () => {},
    readCommittedMode: async () => 'selected',
    getFailCount: async () => 0,
    clearScrollPosition: () => {},
    rollback: async () => {},
    onSuccess: () => {},
    onFailure: () => {}
  });
  const initializer = createPopupInitializationController({
    getLoadVersion: () => loadVersion,
    getSwitchState: feedController.getState,
    normalizeFeedMode: mode => mode === 'all' ? 'all' : 'selected',
    readCommittedMode: async () => 'selected',
    readWarmCache: async () => null,
    readFullStorage: () => fullStorage.promise,
    prepareStorage: data => data,
    applyCache: () => assert.fail('stale init must not apply cache state'),
    renderCache: () => assert.fail('stale init must not render cache state'),
    applyStorage: data => feedController.observeCommittedMode(data.feedMode),
    renderStorage: () => assert.fail('stale init must not render storage state'),
    waitForPaint: async () => {}
  });

  const initializing = initializer.initialize();
  loadVersion++;
  feedController.observeCommittedMode('all');
  fullStorage.resolve({ feedMode: 'selected', history: [{ id: 'stale-selected' }] });
  const result = await initializing;
  const handleStorageChange = createPopupStorageChangeHandler({
    getFeedMode: feedController.getDisplayMode,
    getSwitchRequestId: () => feedController.getState().switchRequestId,
    scheduleLoad: (_changes, mode) => scheduledModes.push(mode)
  });
  handleStorageChange({ history: { newValue: [] } }, 'local');

  assert.strictEqual(result.stale, true, 'older initialization exits stale after a newer load version commits');
  assert.strictEqual(feedController.getState().committedMode, 'all', 'stale full snapshot cannot overwrite the newer committed mode');
  assert.deepStrictEqual(scheduledModes, ['all'], 'later history-only storage changes continue projecting the newer committed mode');
}

async function testWarmCacheRendersBeforeFullStorage() {
  const fullStorage = createDeferred();
  const calls = [];
  let initializeSettled = false;
  const initializer = createPopupInitializationController({
    getLoadVersion: () => 0,
    getSwitchState: () => ({ switchRequestId: 0, pendingMode: null }),
    normalizeFeedMode: mode => mode === 'all' ? 'all' : 'selected',
    readCommittedMode: () => {
      calls.push('read-mode');
      return Promise.resolve('all');
    },
    readWarmCache: () => {
      calls.push('read-cache');
      return Promise.resolve({ feedMode: 'all', history: [{ id: 'cached-all' }] });
    },
    readFullStorage: () => {
      calls.push('read-full');
      return fullStorage.promise;
    },
    prepareStorage: data => data,
    applyCache: data => calls.push(`apply-cache:${data.history[0].id}`),
    renderCache: data => calls.push(`render-cache:${data.history[0].id}`),
    applyStorage: data => calls.push(`apply-storage:${data.history[0].id}`),
    renderStorage: data => calls.push(`render-storage:${data.history[0].id}`),
    waitForPaint: async () => calls.push('paint')
  });

  const initializing = initializer.initialize().then(result => {
    initializeSettled = true;
    return result;
  });
  assert.deepStrictEqual(calls.slice(0, 3), ['read-mode', 'read-cache', 'read-full'], 'mode, warm cache, and full storage reads start concurrently');
  await waitFor(() => calls.includes('render-cache:cached-all'));
  assert.strictEqual(initializeSettled, false, 'matching warm cache renders while full history read remains pending');
  fullStorage.resolve({ feedMode: 'all', history: [{ id: 'stored-all' }] });
  const result = await initializing;
  assert.strictEqual(result.stale, false, 'current initialization completes after full storage arrives');
  assert(calls.indexOf('render-cache:cached-all') < calls.indexOf('apply-storage:stored-all'), 'warm cache render precedes full storage application');
}

async function testSafeOpenReadOrdering() {
  assert.strictEqual(getSafeHttpsUrl('https://example.com/a'), 'https://example.com/a');
  assert.strictEqual(getSafeHttpsUrl('http://example.com/a'), '');
  assert.strictEqual(getSafeHttpsUrl('javascript:alert(1)'), '');

  const events = [];
  const opened = await openHttpsUrl(
    'https://example.com/a',
    async () => events.push('tab'),
    async () => events.push('read')
  );
  assert.deepStrictEqual(events, ['tab', 'read'], 'read state changes only after tab creation succeeds');
  assert.strictEqual(opened.ok, true);

  const failed = await openHttpsUrl(
    'https://example.com/a',
    async () => { throw new Error('blocked'); },
    async () => events.push('unexpected-read')
  );
  assert.strictEqual(failed.ok, false);
  assert(!events.includes('unexpected-read'), 'tab creation failure does not submit read state');
}

async function testOpenItemMutationRollsBackOnlyTabFailure() {
  const events = [];
  const result = await runOpenItemMutation({
    open: async () => ({ ok: false, reason: 'tab-create-failed' }),
    applyOptimistic: () => events.push('optimistic'),
    rollback: () => events.push('rollback'),
    onFailure: reason => events.push(`failure:${reason}`)
  });
  assert.deepStrictEqual(events, ['optimistic', 'rollback', 'failure:tab-create-failed'], 'tab creation failure restores optimistic item state');
  assert.strictEqual(result.ok, false);

  const persistenceEvents = [];
  const persistenceResult = await runOpenItemMutation({
    open: async () => ({ ok: true, opened: true, readCommitted: false, error: 'storage down' }),
    applyOptimistic: () => persistenceEvents.push('optimistic'),
    rollback: () => persistenceEvents.push('rollback'),
    onPersistenceFailure: () => persistenceEvents.push('persistence-failure')
  });
  assert.deepStrictEqual(persistenceEvents, ['optimistic', 'persistence-failure'], 'opened tab with read persistence failure keeps optimistic state');
  assert.strictEqual(persistenceResult.opened, true);
}

function testConcurrentOpenRollbackPreservesNewerOptimisticRead() {
  const baseline = new Set();
  const current = new Set(['item-a', 'item-b']);
  const restored = removeOptimisticReadAliases(current, ['item-a'], baseline);
  assert.deepStrictEqual([...restored], ['item-b'], 'failed open rollback removes only aliases added by that operation');
}

async function testConfigMutationControllerLatestSafeRollback() {
  let committed = { theme: 'dark' };
  const applied = [];
  let failPersist = false;
  let notifyResult = { ok: true };
  const controller = createConfigMutationController({
    getCommitted: () => committed,
    setCommitted: value => { committed = value; },
    apply: value => applied.push({ ...value }),
    persist: async value => { if (failPersist) throw new Error('write failed'); return value; },
    notify: async () => notifyResult
  });
  failPersist = true;
  await assert.rejects(controller.save({ theme: 'green-dark' }), /write failed/);
  assert.deepStrictEqual(applied.at(-1), { theme: 'dark' }, 'failed config write restores the last committed controls');
  assert.strictEqual(controller.observeCommitted({ theme: 'slate-night' }), true, 'failed persist clears pendingLocalIntent so subsequent remote sync is accepted');
  assert.deepStrictEqual(committed, { theme: 'slate-night' }, 'remote sync update commits cleanly after prior persist failure');
  failPersist = false;
  notifyResult = { ok: false, error: 'alarm failed' };
  await assert.rejects(controller.save({ theme: 'chrome-dark' }), /alarm failed/);
  assert.deepStrictEqual(committed, { theme: 'chrome-dark' }, 'configChanged failure does not roll back a durable config commit');
}

async function testConfigMutationControllerFencesStaleInitialSnapshot() {
  let committed = { theme: 'dark' };
  const applied = [];
  let release;
  const persistGate = new Promise(resolve => { release = resolve; });
  const controller = createConfigMutationController({
    getCommitted: () => committed,
    setCommitted: value => { committed = value; },
    apply: value => applied.push({ ...value }),
    persist: async () => persistGate
  });
  const save = controller.save({ theme: 'light' });
  controller.observeCommitted({ theme: 'dark' });
  assert.deepStrictEqual(committed, { theme: 'dark' }, 'stale initialization snapshot does not replace the committed baseline');
  release();
  await save;
  assert.deepStrictEqual(committed, { theme: 'light' }, 'local save commits the requested config');
  controller.observeCommitted({ theme: 'dark' });
  assert.deepStrictEqual(committed, { theme: 'light' }, 'late stale snapshot remains fenced after save completes');
  controller.observeCommitted({ theme: 'light' });
  assert.deepStrictEqual(committed, { theme: 'light' }, 'matching committed snapshot clears the fence');
  assert.deepStrictEqual(applied.at(-1), { theme: 'light' });
}

async function testPopupHistoryRenderOwnership() {
  const scheduled = [];
  const handleStorageChange = createPopupStorageChangeHandler({
    getFeedMode: () => 'all',
    getSwitchRequestId: () => 7,
    scheduleLoad: (changes, mode, requestId) => scheduled.push({ changes, mode, requestId })
  });
  handleStorageChange({
    history: { newValue: [] },
    allFeedContinuation: { newValue: { active: false } }
  }, 'local');
  assert.strictEqual(scheduled.length, 1, '同一 storage 事件中的 relevant keys schedule one coalesced load');
  assert.strictEqual(scheduled[0].mode, 'all', 'storage load uses the controller display mode');
  handleStorageChange({ theme: { newValue: 'dark' } }, 'local');
  assert.strictEqual(scheduled.length, 1, 'irrelevant storage changes do not rebuild history');
}

async function testActiveContinuationDefersIntermediateHistoryRenders() {
  const scheduled = [];
  const continuationStatuses = [];
  const handleStorageChange = createPopupStorageChangeHandler({
    getFeedMode: () => 'all',
    getSwitchRequestId: () => 9,
    updateContinuationStatus: status => continuationStatuses.push(status),
    scheduleLoad: (changes, mode, requestId) => scheduled.push({ changes, mode, requestId })
  });

  for (let page = 1; page <= 20; page++) {
    handleStorageChange({
      history: { newValue: Array.from({ length: page * 100 }) },
      allFeedContinuation: { newValue: { active: true, cursor: `page-${page}` } }
    }, 'local');
  }
  assert.strictEqual(scheduled.length, 0, 'active continuation pages do not trigger one full popup rebuild per page');
  assert.strictEqual(continuationStatuses.length, 20, 'active continuation progress still updates without rebuilding history');

  handleStorageChange({
    history: { newValue: Array.from({ length: 2000 }) },
    readIds: { newValue: ['read-during-continuation'] },
    allFeedContinuation: { newValue: { active: true, cursor: 'page-20' } }
  }, 'local');
  assert.strictEqual(scheduled.length, 1, 'read-state changes remain immediately renderable during continuation');

  handleStorageChange({
    history: { newValue: Array.from({ length: 2363 }) },
    allFeedContinuation: { newValue: { active: false } }
  }, 'local');
  assert.strictEqual(scheduled.length, 2, 'terminal continuation commit schedules one final canonical render');
}

async function testContinuationStatusExpiryTimer() {
  let now = 1_000;
  let nextTimerId = 0;
  const timers = new Map();
  const statuses = [];
  const controller = createAllFeedContinuationStatusController({
    now: () => now,
    setTimer: (callback, delay) => {
      const id = ++nextTimerId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimer: id => timers.delete(id),
    showStatus: value => statuses.push(value)
  });

  controller.update({ active: true, expiresAt: new Date(1_500).toISOString() });
  const firstTimer = timers.get(1);
  assert.deepStrictEqual(statuses, ['正在补充更多内容…'], 'active 状态立即显示提示');
  assert.strictEqual(firstTimer.delay, 500, '提示计时器精确等待至 expiresAt');

  now = 1_200;
  controller.update({ active: true, expiresAt: new Date(2_000).toISOString() });
  const secondTimer = timers.get(2);
  assert(!timers.has(1) && secondTimer, '新状态会取消旧到期计时器');
  firstTimer.callback();
  assert.deepStrictEqual(statuses, ['正在补充更多内容…', '正在补充更多内容…'], '已取消的旧计时器不会清除较新的提示');

  now = 2_000;
  secondTimer.callback();
  assert.deepStrictEqual(statuses, ['正在补充更多内容…', '正在补充更多内容…', ''], 'expiresAt 到期时无需 storage 事件即可清除提示');
}

function createFakeScrollItem(url, top, bottom, key = url, classes = ['item']) {
  return {
    dataset: { key, url },
    classList: {
      contains: value => classes.includes(value)
    },
    getBoundingClientRect: () => ({ top, bottom })
  };
}

function testScrollAnchorCaptureAndRestore() {
  const firstHidden = createFakeScrollItem('first-hidden', 40, 90);
  const firstVisible = createFakeScrollItem('first-visible', 118, 160);
  const scroller = {
    scrollTop: 80,
    getBoundingClientRect: () => ({ top: 100 }),
    querySelectorAll: () => [firstHidden, firstVisible]
  };

  const anchor = captureScrollAnchor(scroller);
  assert.deepStrictEqual(anchor, {
    scrollTop: 80,
    anchorKey: 'first-visible',
    anchorUrl: 'first-visible',
    offsetTop: 18
  }, 'captures the first visible item and its relative offset before optimistic list updates');

  const movedVisible = createFakeScrollItem('first-visible', 155, 197);
  scroller.querySelectorAll = () => [movedVisible];
  assert.strictEqual(restoreScrollAnchor(scroller, anchor), true, 'restores the same item after the list is rerendered');
  assert.strictEqual(scroller.scrollTop, 117, 'restoring preserves the captured relative offset');

  scroller.scrollTop = 80;
  assert.strictEqual(restoreScrollAnchor(scroller, anchor, { maxJump: 20 }), false, 'falls back when anchor restoration would jump too far');
  assert.strictEqual(scroller.scrollTop, 80, 'large anchor jumps preserve the original scrollTop');

  const duplicateHidden = createFakeScrollItem('duplicate-url', 40, 90, 'duplicate-first');
  const duplicateVisible = createFakeScrollItem('duplicate-url', 118, 160, 'duplicate-second');
  scroller.scrollTop = 80;
  scroller.querySelectorAll = () => [duplicateHidden, duplicateVisible];
  const duplicateAnchor = captureScrollAnchor(scroller);
  const duplicateFirstAfterRender = createFakeScrollItem('duplicate-url', 110, 152, 'duplicate-first');
  const duplicateSecondAfterRender = createFakeScrollItem('duplicate-url', 155, 197, 'duplicate-second');
  scroller.querySelectorAll = () => [duplicateFirstAfterRender, duplicateSecondAfterRender];
  assert.strictEqual(restoreScrollAnchor(scroller, duplicateAnchor), true, 'stable item key disambiguates duplicate URLs');
  assert.strictEqual(scroller.scrollTop, 117, 'duplicate URL restoration follows the originally visible item');

  scroller.querySelectorAll = () => [];
  assert.strictEqual(captureScrollAnchor(scroller), null, 'a skeleton or empty state does not produce a truthy empty anchor');
}

function testWatchAnchorFallsBackToViewportAfterReadTransition() {
  const unreadWatch = createFakeScrollItem('watch-url', 118, 160, 'watch-id', ['item', 'watch-item', 'unread']);
  const scroller = {
    scrollTop: 80,
    getBoundingClientRect: () => ({ top: 100 }),
    querySelectorAll: () => [unreadWatch]
  };
  const anchor = captureScrollAnchor(scroller);
  assert.strictEqual(anchor.anchorWasUnreadWatch, true, 'captures that the viewport anchor was an unread watch item');

  const readWatch = createFakeScrollItem('watch-url', 500, 542, 'watch-id', ['item', 'watch-item', 'read']);
  scroller.querySelectorAll = () => [readWatch];
  assert.strictEqual(restoreScrollAnchor(scroller, anchor), false, 'does not follow a watch anchor after it leaves the unread pinned group');
  assert.strictEqual(scroller.scrollTop, 80, 'watch anchor transition falls back to the saved viewport scrollTop');
}

function testPersistedScrollPositionKeepsStableAnchorKey() {
  const visible = createFakeScrollItem('duplicate-url', 118, 160, 'stable-item-id');
  const scroller = {
    scrollTop: 80,
    getBoundingClientRect: () => ({ top: 100 }),
    querySelectorAll: () => [visible]
  };

  const position = buildScrollPosition(scroller, { feedMode: 'all', historyDays: 2 }, 1234);
  assert.deepStrictEqual(position, {
    feedMode: 'all',
    historyDays: 2,
    scrollTop: 80,
    anchorKey: 'stable-item-id',
    anchorUrl: 'duplicate-url',
    offsetTop: 18,
    savedAt: 1234
  }, 'persisted scroll position stores the stable anchor key and viewport offset');
}

function createFakeClassList(initialClasses) {
  const classes = new Set(initialClasses);
  return {
    add: value => classes.add(value),
    contains: value => classes.has(value),
    remove: value => classes.delete(value)
  };
}

function testOptimisticReadStateRollback() {
  const unreadItem = { classList: createFakeClassList(['item', 'unread']) };
  const alreadyReadItem = { classList: createFakeClassList(['item', 'read']) };
  const markAllButton = { classList: createFakeClassList(['visible']) };
  const rollback = applyOptimisticReadState([unreadItem, alreadyReadItem], markAllButton);

  assert(unreadItem.classList.contains('read') && !unreadItem.classList.contains('unread'), 'optimistic state immediately marks unread items as read');
  assert(alreadyReadItem.classList.contains('read'), 'optimistic state leaves already-read items unchanged');
  assert(markAllButton.classList.contains('visible'), 'optimistic state keeps the mark-all button visible during confirmation');

  rollback();
  assert(unreadItem.classList.contains('unread') && !unreadItem.classList.contains('read'), 'rollback restores only items changed by the optimistic state');
  assert(alreadyReadItem.classList.contains('read') && !alreadyReadItem.classList.contains('unread'), 'rollback does not turn previously read items unread');
  assert(markAllButton.classList.contains('visible'), 'rollback restores the mark-all button when unread items were reverted');
}

function testSessionWatchPinsStayStableAcrossReadTransitions() {
  assert.strictEqual(typeof createSessionWatchPinTracker, 'function', 'session watch pin tracker is exported');
  const history = [
    { id: 'watch-old', watchMatched: true },
    { id: 'ordinary', watchMatched: false }
  ];
  const getKey = item => item.id;
  const tracker = createSessionWatchPinTracker();

  assert.deepStrictEqual(
    tracker.getPinnedItems(history, item => item.id === 'watch-old', getKey).map(getKey),
    ['watch-old'],
    'unread watch items become pinned in the current popup session'
  );
  assert.deepStrictEqual(
    tracker.getPinnedItems(history, () => false, getKey).map(getKey),
    ['watch-old'],
    'items pinned while unread stay pinned after becoming read in the same popup session'
  );

  const freshTracker = createSessionWatchPinTracker();
  assert.deepStrictEqual(
    freshTracker.getPinnedItems(history, () => false, getKey),
    [],
    'already-read watch items are not pinned in a new popup session'
  );
  const previewTracker = createSessionWatchPinTracker();
  assert.deepStrictEqual(
    previewTracker.getPinnedItems(history, item => item.id === 'watch-old', getKey, { persistUnread: false }).map(getKey),
    ['watch-old'],
    'warm cache can preview unread watch items in the pinned group'
  );
  assert.deepStrictEqual(
    previewTracker.getPinnedItems(history, () => false, getKey),
    [],
    'warm cache preview does not persist stale unread state into the popup session'
  );
  assert.deepStrictEqual(
    tracker.getPinnedItems([{ ...history[0], watchMatched: false }], () => false, getKey),
    [],
    'items stop being pinned when they are no longer watch matches'
  );

  let activeRules = [{ id: 'active', enabled: true }];
  const isActiveWatchMatch = item => hasActiveWatchRuleMatch(item, activeRules);
  const activeRuleTracker = createSessionWatchPinTracker();
  const activeMatch = { id: 'active-match', watchMatched: true, watchRuleIds: ['active'] };
  assert.deepStrictEqual(
    activeRuleTracker.getPinnedItems(
      [activeMatch],
      () => true,
      getKey,
      { isWatchMatch: isActiveWatchMatch }
    ).map(getKey),
    ['active-match'],
    'matching an enabled rule pins an unread item'
  );
  activeRules = [{ id: 'active', enabled: false }];
  assert.deepStrictEqual(
    activeRuleTracker.getPinnedItems(
      [activeMatch],
      () => false,
      getKey,
      { isWatchMatch: isActiveWatchMatch }
    ),
    [],
    'disabling the only matching rule removes the session pin'
  );
  assert.strictEqual(
    hasActiveWatchRuleMatch({ id: 'legacy', watchMatched: true }, activeRules),
    true,
    'legacy watch matches without rule ids remain compatible'
  );
}

function testWatchRuleOrderingHelpers() {
  const rules = [
    { id: 'high', enabled: true },
    { id: 'middle', enabled: true },
    { id: 'low', enabled: true }
  ];
  assert.deepStrictEqual(moveWatchRule(rules, 'middle', -1).map(rule => rule.id), ['middle', 'high', 'low'], '上移与前一条规则交换');
  assert.deepStrictEqual(moveWatchRule(rules, 'middle', 1).map(rule => rule.id), ['high', 'low', 'middle'], '下移与后一条规则交换');
  assert.deepStrictEqual(moveWatchRule(rules, 'high', -1).map(rule => rule.id), ['high', 'middle', 'low'], '首条规则上移保持不变');
  assert.deepStrictEqual(moveWatchRule(rules, 'low', 1).map(rule => rule.id), ['high', 'middle', 'low'], '末条规则下移保持不变');

  const items = [
    { id: 'low-new', watchRuleIds: ['low'], time: '2026-09-20T12:00:00Z' },
    { id: 'high-old', watchRuleIds: ['high'], time: '2026-09-20T09:00:00Z' },
    { id: 'multi', watchRuleIds: ['low', 'high'], time: '2026-09-20T08:00:00Z' },
    { id: 'high-new', watchRuleIds: ['high'], time: '2026-09-20T11:00:00Z' }
  ];
  assert.deepStrictEqual(
    sortWatchItemsByRulePriority(items, rules, item => new Date(item.time).getTime()).map(item => item.id),
    ['high-new', 'high-old', 'multi', 'low-new'],
    '特关消息按命中规则最高优先级排序，同优先级按时间倒序'
  );
}

function testWatchRuleFocusRestoration() {
  const focused = [];
  const createButton = (action, disabled = false) => ({
    dataset: { action },
    disabled,
    focus: options => focused.push({ action, options })
  });
  const moveDown = createButton('move-down');
  const moveUp = createButton('move-up');
  const toggle = createButton('toggle');
  const card = {
    dataset: { ruleId: 'rule-1' },
    querySelector(selector) {
      if (selector === '[data-action="move-down"]:not(:disabled)') return moveDown;
      if (selector === '.watch-rule-move:not(:disabled)') return moveUp;
      if (selector === '[data-action="toggle"]') return toggle;
      return null;
    }
  };
  const activeButton = {
    dataset: { action: 'move-down' },
    closest: selector => selector === '.watch-rule-btn' ? activeButton : card
  };
  const container = {
    contains: element => element === activeButton,
    querySelectorAll: () => [card]
  };

  assert.deepStrictEqual(
    captureWatchRuleActionFocus(container, activeButton),
    { ruleId: 'rule-1', action: 'move-down' },
    '后续 storage 重渲染前捕获当前规则按钮焦点'
  );
  assert.strictEqual(captureWatchRuleActionFocus(container, null), null, '没有活动按钮时不制造焦点状态');

  assert.strictEqual(restoreWatchRuleActionFocus(container, 'rule-1', 'move-down'), true, '排序后恢复到同一规则的同向移动按钮');
  assert.deepStrictEqual(focused, [{ action: 'move-down', options: { preventScroll: true } }], '恢复焦点时不改变规则列表滚动位置');

  focused.length = 0;
  moveDown.disabled = true;
  card.querySelector = selector => {
    if (selector === '[data-action="move-down"]:not(:disabled)') return null;
    if (selector === '.watch-rule-move:not(:disabled)') return moveUp;
    if (selector === '[data-action="toggle"]') return toggle;
    return null;
  };
  assert.strictEqual(restoreWatchRuleActionFocus(container, 'rule-1', 'move-down'), true, '到达边界后聚焦仍可用的反向移动按钮');
  assert.strictEqual(focused[0].action, 'move-up', '边界焦点回退到反向移动按钮');
  assert.strictEqual(restoreWatchRuleActionFocus(container, 'missing', 'move-down'), false, '规则已删除时不尝试恢复失效焦点');
}

function testHistoryRenderSignatureIncludesWatchRuleMembership() {
  assert.strictEqual(typeof buildHistoryRenderSignature, 'function', 'history render signature helper is exported');
  const item = {
    id: 'item-1',
    url: 'https://example.com/item-1',
    time: '2026-09-20T12:00:00Z',
    title: 'AI news',
    watchMatched: true,
    watchRuleIds: ['low']
  };
  const args = [1, [{ id: 'high', enabled: true }, { id: 'low', enabled: true }], () => false];
  const lowOnly = buildHistoryRenderSignature([item], ...args);
  const highAndLow = buildHistoryRenderSignature([{ ...item, watchRuleIds: ['low', 'high'] }], ...args);
  const sameMembershipDifferentOrder = buildHistoryRenderSignature([{ ...item, watchRuleIds: ['high', 'low'] }], ...args);
  const legacyWithoutRuleIds = buildHistoryRenderSignature([{ ...item, watchRuleIds: undefined }], ...args);
  const explicitNoMatches = buildHistoryRenderSignature([{ ...item, watchRuleIds: [] }], ...args);

  assert.notStrictEqual(lowOnly, highAndLow, 'changing matched watch-rule membership invalidates the cached render');
  assert.strictEqual(highAndLow, sameMembershipDifferentOrder, 'watch-rule membership order does not cause a redundant render');
  assert.notStrictEqual(legacyWithoutRuleIds, explicitNoMatches, 'legacy fallback and an explicit empty match set produce different renders');

  const longSummary = '摘'.repeat(3000);
  const withSummary = buildHistoryRenderSignature([{ ...item, summary: longSummary }], ...args);
  const editedSummary = buildHistoryRenderSignature([{ ...item, summary: `${longSummary}改` }], ...args);
  const editedTitle = buildHistoryRenderSignature([{ ...item, title: 'AI news!' }], ...args);
  const movedField = buildHistoryRenderSignature([{ ...item, title: 'AI', source: ' news' }], ...args);
  assert.ok(!withSummary.includes(longSummary.slice(0, 50)), 'signature does not embed full summary text');
  assert.ok(withSummary.length < 400, `signature stays small for long summaries: ${withSummary.length}`);
  assert.notStrictEqual(withSummary, editedSummary, 'summary edits still invalidate the cached render');
  assert.notStrictEqual(lowOnly, editedTitle, 'title edits still invalidate the cached render');
  assert.notStrictEqual(lowOnly, movedField, 'text moved between fields invalidates the cached render');
}

async function testMarkAllReadMutationSeparatesCommitAndReloadFailure() {
  const failedEvents = [];
  await runMarkAllReadMutation({
    send: async () => ({ ok: false, error: 'rejected' }),
    reload: async () => failedEvents.push('reload'),
    rollback: () => failedEvents.push('rollback'),
    onFailure: ({ committed }) => failedEvents.push(`failure:${committed}`)
  });
  assert.deepStrictEqual(failedEvents, ['rollback', 'reload', 'failure:false'], 'mutation failure rolls back before authoritative reload');

  const refreshEvents = [];
  await runMarkAllReadMutation({
    send: async () => ({ ok: true }),
    onCommitted: () => refreshEvents.push('committed'),
    reload: async () => {
      refreshEvents.push('reload');
      throw new Error('read failed');
    },
    rollback: () => refreshEvents.push('rollback'),
    onFailure: ({ committed }) => refreshEvents.push(`failure:${committed}`)
  });
  assert.deepStrictEqual(refreshEvents, ['committed', 'reload', 'reload', 'failure:true'], 'post-commit reload failure never rolls back the durable success');
}

async function testInitializationRecoversWhenFeedModeDriftsBetweenReads() {
  const rendered = [];
  const initializer = createPopupInitializationController({
    getLoadVersion: () => 0,
    getSwitchState: () => ({ switchRequestId: 0, pendingMode: null }),
    normalizeFeedMode: mode => mode === 'all' ? 'all' : 'selected',
    readCommittedMode: async () => 'selected',
    readWarmCache: async () => null,
    readFullStorage: async () => ({ feedMode: 'all', history: [{ id: 'authoritative-all' }] }),
    prepareStorage: (storageData, cachedData) => ({ ...storageData, hadCache: Boolean(cachedData) }),
    applyCache: () => {},
    renderCache: () => {},
    applyStorage: (data, mode) => rendered.push(`apply:${mode}`),
    renderStorage: (data, mode) => rendered.push(`render:${mode}:${data.history[0].id}:cache=${data.hadCache}`),
    waitForPaint: async () => rendered.push('paint')
  });
  const result = await initializer.initialize();
  assert.strictEqual(result.stale, false, 'concurrent mode drift without newer load still renders authoritative storage');
  assert.deepStrictEqual(
    rendered,
    ['apply:all', 'paint', 'render:all:authoritative-all:cache=false'],
    'does not stay stuck on skeleton when feedMode changed between mode read and full storage read'
  );
}

function testCaptureScrollAnchorUsesBinarySearch() {
  let rectReads = 0;
  const items = Array.from({ length: 2500 }, (_, i) => ({
    dataset: { key: `item-${i}`, url: `https://example.com/${i}` },
    classList: { contains: () => false },
    getBoundingClientRect() {
      rectReads++;
      return { top: i * 100 - 180025, bottom: (i + 1) * 100 - 180025 };
    }
  }));
  const scroller = {
    scrollTop: 180025,
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => items
  };
  const anchor = captureScrollAnchor(scroller);
  assert.strictEqual(anchor.anchorKey, 'item-1800', 'binary search finds the exact first visible item');
  assert.ok(rectReads <= 20, `expected O(log N) rect reads <= 20 for 2500 items, got ${rectReads}`);
}

function testHistoryRenderSignatureRevisionFastPath() {
  const history = [
    { id: 'item-1', url: 'https://example.com/1', time: '2026-09-20T12:00:00Z', summary: '长'.repeat(3000) },
    { id: 'item-2', url: 'https://example.com/2', time: '2026-09-20T11:00:00Z', summary: '摘'.repeat(3000) }
  ];
  const rules = [{ id: 'r1', enabled: true }];
  const sig1 = buildHistoryRenderSignature(history, 1, rules, () => false, {
    historyRevision: 10,
    feedMode: 'all',
    watchOnly: false,
    readDigest: 'abc',
    pinnedKeys: ['item-1']
  });
  const sig2 = buildHistoryRenderSignature(history, 1, rules, () => false, {
    historyRevision: 11,
    feedMode: 'all',
    watchOnly: false,
    readDigest: 'abc',
    pinnedKeys: ['item-1']
  });
  const sigReadChanged = buildHistoryRenderSignature(history, 1, rules, () => false, {
    historyRevision: 10,
    feedMode: 'all',
    watchOnly: false,
    readDigest: 'def',
    pinnedKeys: ['item-1']
  });
  assert.notStrictEqual(sig1, sig2, 'incrementing historyRevision invalidates fast signature');
  assert.notStrictEqual(sig1, sigReadChanged, 'changing readDigest invalidates fast signature');
  assert.ok(sig1.length < 300, 'revision signature stays O(1) compact regardless of history size');
}

(async () => {
  testPopupStatusControllerKeepsErrorsVisible();
  testFormatRefreshErrorMessage();
  testSettingsPanelControllerFocusAndInertState();
  testSettingsPanelControllerDropsDeferredFocusAfterCloseReopen();
  await testMutationQueue();
  await testFeedModeOptimisticProjectionAndLatestWins();
  await testStaleSwitchCannotInvalidateNewOptimisticLoad();
  await testPendingModeStorageChanges();
  await testLatestWinsLoadCoalescing();
  await testLatestWinsLoadDropsStaleReads();
  await testOrdinaryLoadCapturesLatestScrollAnchor();
  await testOrdinaryLoadWithoutAnchorAppliesInitialPosition();
  await testForcedRenderSurvivesCoalescedStorageLoad();
  await testForcedRenderIntentClearsAfterReadFailure();
  await testStaleInitializationCannotOverwriteCommittedMode();
  await testWarmCacheRendersBeforeFullStorage();
  await testSafeOpenReadOrdering();
  await testOpenItemMutationRollsBackOnlyTabFailure();
  testConcurrentOpenRollbackPreservesNewerOptimisticRead();
  await testConfigMutationControllerLatestSafeRollback();
  await testConfigMutationControllerFencesStaleInitialSnapshot();
  await testPopupHistoryRenderOwnership();
  await testActiveContinuationDefersIntermediateHistoryRenders();
  await testContinuationStatusExpiryTimer();
  testScrollAnchorCaptureAndRestore();
  testWatchAnchorFallsBackToViewportAfterReadTransition();
  testPersistedScrollPositionKeepsStableAnchorKey();
  testOptimisticReadStateRollback();
  testSessionWatchPinsStayStableAcrossReadTransitions();
  testWatchRuleOrderingHelpers();
  testWatchRuleFocusRestoration();
  testHistoryRenderSignatureIncludesWatchRuleMembership();
  await testMarkAllReadMutationSeparatesCommitAndReloadFailure();
  await testInitializationRecoversWhenFeedModeDriftsBetweenReads();
  testCaptureScrollAnchorUsesBinarySearch();
  testHistoryRenderSignatureRevisionFastPath();
  console.log('结果: popup reliability tests passed');
})().catch(error => {
  console.error(error);
  process.exit(1);
});
