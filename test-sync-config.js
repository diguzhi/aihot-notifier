/**
 * 配置同步模块与后台联动单元测试
 * 运行: node test-sync-config.js
 */

const fs = require('fs');
const vm = require('vm');
const syncConfig = require('./sync-config.js');
const watchRulesApi = require('./watch-rules.js');

let passed = 0;
let failed = 0;

function assert(condition, msg) {
  if (condition) {
    passed++;
    console.log(`  ✓ ${msg}`);
  } else {
    failed++;
    console.log(`  ✗ ${msg}`);
  }
}

function createMemoryStorageArea(initial = {}, options = {}) {
  const store = { ...initial };
  let setCalls = 0;
  return {
    _store: store,
    getSetCalls: () => setCalls,
    async get(keys) {
      if (keys == null) return { ...store };
      if (typeof keys === 'string') {
        return Object.prototype.hasOwnProperty.call(store, keys) ? { [keys]: store[keys] } : {};
      }
      if (Array.isArray(keys)) {
        const out = {};
        keys.forEach(k => {
          if (Object.prototype.hasOwnProperty.call(store, k)) out[k] = store[k];
        });
        return out;
      }
      const out = {};
      Object.keys(keys).forEach(k => {
        out[k] = Object.prototype.hasOwnProperty.call(store, k) ? store[k] : keys[k];
      });
      return out;
    },
    async set(obj) {
      setCalls++;
      if (options.enforceSyncQuota) {
        for (const [k, v] of Object.entries(obj)) {
          const itemBytes = Buffer.byteLength(k, 'utf8') + Buffer.byteLength(JSON.stringify(v), 'utf8');
          if (itemBytes > 8192) {
            throw new Error(`QUOTA_BYTES_PER_ITEM quota exceeded for ${k}: ${itemBytes} bytes`);
          }
        }
      }
      const changes = {};
      for (const [k, v] of Object.entries(obj)) {
        changes[k] = { oldValue: store[k], newValue: v };
        store[k] = v;
      }
      if (typeof options.onSet === 'function') {
        options.onSet(changes);
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      list.forEach(k => { delete store[k]; });
    }
  };
}

function loadBackgroundWithSync(initialLocal = {}, initialSync = {}) {
  const storageListeners = [];
  const localArea = createMemoryStorageArea(initialLocal, {
    onSet(changes) {
      setTimeout(() => {
        storageListeners.forEach(fn => fn(changes, 'local'));
      }, 0);
    }
  });
  const syncArea = createMemoryStorageArea(initialSync, {
    enforceSyncQuota: true,
    onSet(changes) {
      setTimeout(() => {
        storageListeners.forEach(fn => fn(changes, 'sync'));
      }, 0);
    }
  });
  const alarms = new Map();
  let badgeText = '';
  const messageListeners = [];

  const chromeMock = {
    storage: {
      local: localArea,
      sync: syncArea,
      onChanged: {
        addListener(fn) { storageListeners.push(fn); }
      }
    },
    alarms: {
      async clear(name) { alarms.delete(name); },
      async create(name, info) { alarms.set(name, info); },
      onAlarm: { addListener() {} }
    },
    action: {
      async setBadgeText({ text }) { badgeText = text; },
      async setBadgeBackgroundColor() {}
    },
    notifications: {
      create(_id, _opts, cb) { if (cb) cb(); },
      onClicked: { addListener() {} },
      onClosed: { addListener() {} }
    },
    tabs: {
      async create() { return { id: 1 }; }
    },
    runtime: {
      getManifest() { return { version: '1.3.0' }; },
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener(fn) { messageListeners.push(fn); } }
    }
  };

  const sandbox = {
    chrome: chromeMock,
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    Date,
    URL,
    TextEncoder,
    Buffer,
    fetch: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({ items: [], page: { hasMore: false, nextCursor: null } })
    }),
    importScripts(...files) {
      files.forEach(file => {
        const code = fs.readFileSync(file, 'utf8');
        vm.runInContext(code, ctx, { filename: file });
      });
    },
    module: { exports: {} },
    exports: {}
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  const ctx = vm.createContext(sandbox);
  const bgCode = fs.readFileSync('background.js', 'utf8');
  vm.runInContext(bgCode, ctx, { filename: 'background.js' });

  return {
    bg: sandbox.module.exports,
    localArea,
    syncArea,
    alarms,
    getBadgeText: () => badgeText,
    storageListeners,
    messageListeners
  };
}

async function runTests() {
  console.log('\n[1. 快照白名单与归一化]');
  const snapshot = syncConfig.buildConfigSnapshot({
    enabled: false,
    interval: 1,
    feedMode: 'invalid-mode',
    watchOnly: true,
    historyDays: 99,
    openPositionMode: 'bad',
    theme: 'unknown',
    fontFamily: 'noto-sans',
    fontSize: 'default',
    watchRules: [
      { id: 'r1', source: '公众号', author: '数字生命卡兹克', keywords: ['Claude', 'claude'], enabled: true },
      { id: 'r2', source: '', author: '', keywords: [] }
    ],
    history: [{ id: 'should-not-sync' }],
    readIds: ['should-not-sync'],
    apiFingerprintEtags: { a: 'b' }
  }, { updatedAt: '2026-12-01T02:00:00.000Z', clientVersion: '1.3.0' });

  assert(snapshot.schemaVersion === 1, '快照包含 schemaVersion=1');
  assert(Object.keys(snapshot.settings).length === 10, '快照严格白名单 10 个配置键');
  assert(!('history' in snapshot.settings) && !('readIds' in snapshot.settings), '快照不包含 history 或 readIds');
  assert(snapshot.settings.enabled === false, '保留 enabled=false');
  assert(snapshot.settings.interval === 5, '过小 interval 归一化到最小值 5');
  assert(syncConfig.buildConfigSnapshot({ interval: 2 }).settings.interval === 5, '旧版 2 分钟 interval 自动归一化到 5 分钟');
  assert(snapshot.settings.feedMode === 'all', '非法 feedMode 回退为 all');
  assert(snapshot.settings.watchOnly === true, '保留 watchOnly=true');
  assert(snapshot.settings.historyDays === 7, '过大 historyDays 归一化到 7');
  assert(snapshot.settings.openPositionMode === 'free', '非法 openPositionMode 回退为 free');
  assert(snapshot.settings.theme === 'dark', '非法 theme 回退为 dark');
  assert(snapshot.settings.fontFamily === 'system', '旧字体 noto-sans 迁移为 system');
  assert(snapshot.settings.fontSize === 'medium', '别名 default 归一化为 medium');
  assert(snapshot.settings.watchRules.length === 1, '空条件特关规则被归一化过滤');

  console.log('\n[2. JSON 快照解析与容错]');
  assert(!syncConfig.parseConfigSnapshot('{bad json').ok, '非法 JSON 返回校验失败');
  assert(!syncConfig.parseConfigSnapshot({ settings: { theme: 'dark' } }).ok, '缺少 schemaVersion 返回校验失败');
  assert(!syncConfig.parseConfigSnapshot({ schemaVersion: 1, settings: { foo: 1 } }).ok, '无已知配置项返回校验失败');
  const futureParsed = syncConfig.parseConfigSnapshot(JSON.stringify({
    schemaVersion: 2,
    updatedAt: '2026-12-01T03:00:00.000Z',
    settings: { theme: 'slate-night', interval: 15 }
  }));
  assert(futureParsed.ok && Boolean(futureParsed.warning), '更高 schemaVersion 兼容解析并给出提示');
  assert(futureParsed.snapshot.settings.theme === 'slate-night' && futureParsed.snapshot.settings.interval === 15, '高版本已知字段正确解析');

  console.log('\n[3. 内容哈希与默认态判定]');
  const hashA = syncConfig.computeSettingsHash({ theme: 'slate-night', interval: 15 });
  const hashB = syncConfig.computeSettingsHash({ interval: 15, theme: 'slate-night', extraIgnored: 123 });
  assert(hashA === hashB, '相同配置无论键顺序与无关字段均产生一致哈希');
  assert(!syncConfig.hasCustomSettings({}), '空存储判定为非自定义配置');
  assert(!syncConfig.hasCustomSettings(syncConfig.DEFAULT_SYNC_CONFIG), '全默认值判定为非自定义配置');
  assert(syncConfig.hasCustomSettings({ theme: 'green-dark' }), '修改任意项判定为自定义配置');

  console.log('\n[4. chrome-sync 分片、回收与配额保护]');
  const syncStorage = createMemoryStorageArea({}, { enforceSyncQuota: true });
  const chromeProvider = syncConfig.createChromeSyncProvider(syncStorage);
  const status = await chromeProvider.getStatus();
  assert(status.available && status.connected, 'chrome-sync 状态可用');

  const bigRules = [];
  for (let i = 0; i < 120; i++) {
    bigRules.push({
      id: `rule-${i}`,
      source: '公众号',
      author: `作者名称🚀_${i}`,
      keywords: [`人工智能前沿动态_${i}`, `模型发布解读_${i}`, `开源框架评测_${i}`],
      enabled: true
    });
  }
  const bigSnapshot = syncConfig.buildConfigSnapshot({ theme: 'chrome-dark', watchRules: bigRules }, { updatedAt: '2026-12-01T04:00:00.000Z' });
  const pushedBig = await chromeProvider.push(bigSnapshot);
  assert(pushedBig.chunkCount > 1, `大数据量自动分片写入（${pushedBig.chunkCount} 片）`);
  const pulledBig = await chromeProvider.pull();
  assert(pulledBig && pulledBig.snapshot.settings.watchRules.length === 120, '多分片含多字节中文与 Emoji 完整还原');
  assert(pulledBig.snapshot.settings.watchRules[10].author === '作者名称🚀_10', '分片边界未破坏多字节字符');

  const smallSnapshot = syncConfig.buildConfigSnapshot({ theme: 'dark', watchRules: [] }, { updatedAt: '2026-12-01T05:00:00.000Z' });
  const pushedSmall = await chromeProvider.push(smallSnapshot);
  assert(pushedSmall.chunkCount === 1, '配置缩小后回到单分片');
  assert(!(`${syncConfig.SYNC_CHUNK_PREFIX}1` in syncStorage._store), '缩容后自动清理多余旧分片');

  // Corrupt missing chunk test
  syncStorage._store[syncConfig.SYNC_META_KEY] = { ...syncStorage._store[syncConfig.SYNC_META_KEY], chunkCount: 3 };
  const brokenPull = await chromeProvider.pull();
  assert(brokenPull === null, '分片缺失时安全返回 null，不损坏本地配置');

  // Quota exceeded test (> 64KB)
  const hugeRules = [];
  for (let i = 0; i < 600; i++) {
    hugeRules.push({
      id: `huge-${i}`,
      source: '公众号',
      author: `超长作者名称用于触发上限_${i}`,
      keywords: [`超长关键词内容测试配额保护机制_${i}`, `第二段超长关键词内容测试_${i}`],
      enabled: true
    });
  }
  let quotaError = null;
  try {
    await chromeProvider.push(syncConfig.buildConfigSnapshot({ watchRules: hugeRules }));
  } catch (e) {
    quotaError = e;
  }
  assert(quotaError && quotaError.code === 'QUOTA_EXCEEDED', '超过 64KB 上限时抛出 QUOTA_EXCEEDED');

  console.log('\n[5. 首次同步决策与扩展注册表]');
  assert(
    syncConfig.resolveInitialSyncAction({ localRaw: { theme: 'slate-night' }, remoteSnapshot: null }).action === 'push',
    '1.3.0 老用户升级（本地有配置、云端为空）→ push'
  );
  assert(
    syncConfig.resolveInitialSyncAction({ localRaw: {}, remoteSnapshot: smallSnapshot }).action === 'noop',
    '本地为空且云端为默认配置 → noop'
  );
  const remoteCustom = syncConfig.buildConfigSnapshot({ theme: 'slate-night' }, { updatedAt: '2026-12-01T06:00:00.000Z' });
  assert(
    syncConfig.resolveInitialSyncAction({ localRaw: {}, remoteSnapshot: remoteCustom }).action === 'pull',
    '新设备首次安装（本地默认、云端有自定义配置）→ pull'
  );
  assert(
    syncConfig.resolveInitialSyncAction({
      localRaw: { theme: 'green-dark' },
      localUpdatedAt: '2026-12-01T07:00:00.000Z',
      remoteSnapshot: remoteCustom
    }).action === 'push',
    '双端冲突时本地更新更晚 → push'
  );
  assert(
    syncConfig.resolveInitialSyncAction({
      localRaw: { theme: 'green-dark' },
      localUpdatedAt: '2026-12-01T05:00:00.000Z',
      remoteSnapshot: remoteCustom
    }).action === 'pull',
    '双端冲突时远端更新更晚 → pull'
  );

  const registry = syncConfig.createProviderRegistry([chromeProvider]);
  registry.register({ id: 'google-drive', label: 'Google Drive', requiresAuth: true });
  assert(registry.list().length === 2 && Boolean(registry.get('google-drive')), 'SyncProvider 注册表支持后续平滑扩展新 Provider');

  console.log('\n[6. 真实 background.js 联动验证]');
  const remoteSeedStorage = createMemoryStorageArea();
  const seedProvider = syncConfig.createChromeSyncProvider(remoteSeedStorage);
  await seedProvider.push(syncConfig.buildConfigSnapshot({
    theme: 'slate-night',
    interval: 15,
    watchOnly: true,
    watchRules: [{ id: 'w1', source: 'X', author: 'Kling_ai', keywords: [], enabled: true }]
  }, { updatedAt: '2026-12-01T08:00:00.000Z' }));

  const env = loadBackgroundWithSync({
    history: [{ id: 'item-1', title: 'Kling Update', summary: 'test', source: 'X：Kling_ai', url: 'https://example.com/1', time: new Date().toISOString(), discoveredAt: new Date().toISOString() }],
    readIds: ['read-keep-1']
  }, remoteSeedStorage._store);

  const rec = await env.bg.reconcileConfigSyncForTest();
  assert(rec.ok && rec.action === 'pull', '后台启动对账自动拉取云端配置');
  assert(env.localArea._store.theme === 'slate-night' && env.localArea._store.interval === 15, '云端主题与轮询间隔已写入本地');
  assert(env.localArea._store.history.length === 1 && env.localArea._store.readIds[0] === 'read-keep-1', '拉取云端配置不清空本地 history 与 readIds');
  assert(env.alarms.get('aihot-poll')?.periodInMinutes === 15, 'interval 变更自动重建后台轮询 alarm');
  assert(env.getBadgeText() === '1', 'watchOnly 与 watchRules 联动更新角标');

  // Echo loop prevention: immediate push after pull must be skipped
  const echoPush = await env.bg.pushLocalConfigToSyncForTest();
  assert(echoPush.ok && echoPush.skipped && echoPush.reason === 'unchanged', '远端拉取应用后内容哈希一致，跳过回推防止回环');

  // Import invalid JSON does not corrupt local config
  const badImport = await env.bg.importConfigSnapshotForTest('not-json');
  assert(!badImport.ok && env.localArea._store.theme === 'slate-night', '导入非法 JSON 报错且不改动本地配置');

  // Import valid JSON updates local & pushes to sync
  const validImportJson = JSON.stringify(syncConfig.buildConfigSnapshot({
    theme: 'green-dark',
    interval: 30,
    fontSize: 'large',
    watchRules: []
  }, { updatedAt: '2026-12-01T09:00:00.000Z' }));
  const goodImport = await env.bg.importConfigSnapshotForTest(validImportJson);
  assert(goodImport.ok && env.localArea._store.theme === 'green-dark' && env.localArea._store.interval === 30, '导入合法 JSON 正确更新本地配置');
  assert(env.alarms.get('aihot-poll')?.periodInMinutes === 30, '导入新 interval 后同步重建 alarm');
  const afterImportRemote = await syncConfig.createChromeSyncProvider(env.syncArea).pull();
  assert(afterImportRemote && afterImportRemote.snapshot.settings.theme === 'green-dark', '导入成功后同步推送到 chrome.storage.sync');


  console.log('\n[7. 评审回归：P0 死锁、二次转义配额、哈希校验、重置默认态与异步 onChanged]');
  // Discrete option snapping (P2 #10)
  const snapped = syncConfig.normalizeSyncSettings({ interval: 10, historyDays: 4 });
  assert(snapped.interval === 5 && snapped.historyDays === 3, '非标准 interval/historyDays 自动吸附到 UI 合法档位');

  // Reset-to-default LWW (P1 #7)
  const resetDecision = syncConfig.resolveInitialSyncAction({
    localRaw: { ...syncConfig.DEFAULT_SYNC_CONFIG },
    localUpdatedAt: '2026-12-01T10:00:00.000Z',
    remoteSnapshot: remoteCustom
  });
  assert(resetDecision.action === 'push' && resetDecision.reason === 'local-newer', '用户主动重置回默认态且本地时间更新时推送默认态，不误判为新安装');

  // Atomic single set + meta.hash mismatch detection + non-fatal stale cleanup (P1 #4)
  const atomicStore = createMemoryStorageArea({}, { enforceSyncQuota: true });
  const atomicProvider = syncConfig.createChromeSyncProvider(atomicStore);
  const beforeCalls = atomicStore.getSetCalls();
  await atomicProvider.push(syncConfig.buildConfigSnapshot({ theme: 'slate-night', watchRules: [{ id: 'a1', source: 'X', author: 'A', keywords: ['"quoted"\\slash'], enabled: true }] }));
  assert(atomicStore.getSetCalls() - beforeCalls === 1, 'chrome-sync push 使用单次原子 storage.set 写入分片与元数据');
  // Tamper chunk without updating meta.hash
  atomicStore._store[`${syncConfig.SYNC_CHUNK_PREFIX}0`] = JSON.stringify({ ...syncConfig.DEFAULT_SYNC_CONFIG, theme: 'green-dark' });
  assert((await atomicProvider.pull()) === null, '分片内容与 meta.hash 不一致时安全返回 null');

  // Non-fatal stale chunk removal
  const flakyRemoveStore = createMemoryStorageArea({}, { enforceSyncQuota: true });
  flakyRemoveStore.remove = async () => { throw new Error('remove failed'); };
  const flakyProvider = syncConfig.createChromeSyncProvider(flakyRemoveStore);
  await flakyProvider.push(bigSnapshot);
  const shrinkRes = await flakyProvider.push(smallSnapshot);
  assert(Boolean(shrinkRes && shrinkRes.revision), '旧分片清理失败不导致已提交的 push 报错');

  // P0 Deadlock regression: feedMode change during reconcileConfigSync & importConfigSnapshot must resolve without hanging!
  const withTimeout = (promise, ms, label) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`TIMEOUT: ${label}`)), ms))
  ]);

  const remoteSelectedStorage = createMemoryStorageArea({}, { enforceSyncQuota: true });
  await syncConfig.createChromeSyncProvider(remoteSelectedStorage).push(syncConfig.buildConfigSnapshot({
    feedMode: 'selected',
    theme: 'chrome-dark',
    interval: 15
  }, { updatedAt: '2026-12-01T11:00:00.000Z' }));

  const deadlockEnv = loadBackgroundWithSync({
    feedMode: 'all',
    history: [{ id: 'keep-h1', title: 'Keep Me', summary: 's', source: 'S', url: 'https://example.com/k1', time: new Date().toISOString(), discoveredAt: new Date().toISOString() }],
    readIds: ['keep-h1']
  }, remoteSelectedStorage._store);

  const recFeed = await withTimeout(deadlockEnv.bg.reconcileConfigSyncForTest(), 2000, 'reconcile feedMode change');
  assert(recFeed.ok && recFeed.action === 'pull' && deadlockEnv.localArea._store.feedMode === 'selected', '远端 feedMode 变化对账无死锁并成功落地');
  assert(deadlockEnv.localArea._store.history.length >= 1 && deadlockEnv.localArea._store.readIds.includes('keep-h1'), '远端切换 feedMode 不清空本地 history 与 readIds');

  // Wait a tick for async onChanged listeners to fire and verify no echo pendingPush!
  await new Promise(r => setTimeout(r, 30));
  assert(deadlockEnv.localArea._store.configSyncState.pendingPush === false, '远端应用触发异步 onChanged 后不产生回环 pendingPush');

  // Import changing feedMode back to 'all' must also complete without deadlock
  const importBackJson = JSON.stringify(syncConfig.buildConfigSnapshot({
    feedMode: 'all',
    theme: 'dark',
    interval: 5
  }, { updatedAt: '2026-12-01T12:00:00.000Z' }));
  const impFeed = await withTimeout(deadlockEnv.bg.importConfigSnapshotForTest(importBackJson), 2000, 'import feedMode change');
  assert(impFeed.ok && deadlockEnv.localArea._store.feedMode === 'all', '导入 JSON 切换 feedMode 无死锁并成功落地');

  // Local edit sets pendingPush and flushPendingConfigSync recovers after simulated SW sleep
  await deadlockEnv.localArea.set({ theme: 'slate-night' });
  await new Promise(r => setTimeout(r, 30));
  assert(deadlockEnv.localArea._store.configSyncState.pendingPush === true, '本地配置变更通过异步 onChanged 标记 pendingPush=true');
  const flushed = await deadlockEnv.bg.flushPendingConfigSyncForTest();
  assert(flushed.ok && deadlockEnv.localArea._store.configSyncState.pendingPush === false, 'SW 唤醒/轮询补推成功并清除 pendingPush');
  const afterFlushRemote = await syncConfig.createChromeSyncProvider(deadlockEnv.syncArea).pull();
  assert(afterFlushRemote && afterFlushRemote.snapshot.settings.theme === 'slate-night', '补推后的最新配置已持久化到 chrome.storage.sync');


  console.log('\n[8. 二轮评审回归：LWW 补推防覆盖、布尔边界与 lastSyncAt 保留]');
  // Boolean values must not be snapped as 1/0 (P2 #3)
  const boolNorm = syncConfig.normalizeSyncSettings({ interval: true, historyDays: false });
  assert(boolNorm.interval === 5 && boolNorm.historyDays === 1, '布尔值 interval/historyDays 回退默认值而非吸附为数字');

  // Offline/disabled sync import must preserve prior lastSyncAt (P2 #2)
  const offlineEnv = loadBackgroundWithSync({
    configSyncState: {
      activeProvider: 'chrome-sync',
      enabled: false,
      lastSyncAt: '2026-12-01T01:00:00.000Z',
      lastSyncedHash: 'fnv1a-00000001'
    }
  });
  const offlineImp = await offlineEnv.bg.importConfigSnapshotForTest(validImportJson);
  assert(offlineImp.ok && offlineEnv.localArea._store.configSyncState.lastSyncAt === '2026-12-01T01:00:00.000Z', '关闭同步时导入配置保留既有 lastSyncAt');

  // P1 #1: flushPendingConfigSync must run LWW reconcile and NOT overwrite newer remote config!
  const newerRemoteStore = createMemoryStorageArea({}, { enforceSyncQuota: true });
  await syncConfig.createChromeSyncProvider(newerRemoteStore).push(syncConfig.buildConfigSnapshot({
    theme: 'chrome-dark',
    feedMode: 'selected',
    interval: 30
  }, { updatedAt: '2026-12-01T15:00:00.000Z' }));

  const lwwFlushEnv = loadBackgroundWithSync({
    theme: 'green-dark',
    feedMode: 'all',
    interval: 15,
    configSyncState: {
      activeProvider: 'chrome-sync',
      enabled: true,
      localUpdatedAt: '2026-12-01T14:00:00.000Z',
      pendingPush: true
    }
  }, newerRemoteStore._store);

  const lwwRes = await withTimeout(lwwFlushEnv.bg.flushPendingConfigSyncForTest(), 2000, 'lww flushPendingConfigSync');
  assert(lwwRes.ok && lwwRes.action === 'pull', 'SW 唤醒补推发现远端更新更晚时改为 pull 而非覆盖远端');
  assert(lwwFlushEnv.localArea._store.theme === 'chrome-dark' && lwwFlushEnv.localArea._store.feedMode === 'selected', '远端更新的配置已正确应用到本地且无死锁');
  assert(lwwFlushEnv.localArea._store.configSyncState.pendingPush === false, '对账拉取完成后清除 pendingPush');

  console.log('\n[9. 字节计长、转义与 8192B 压线分片边界验证]');
  assert(
    syncConfig.DEFAULT_SYNC_CONFIG_HASH === syncConfig.computeSettingsHash(syncConfig.DEFAULT_SYNC_CONFIG),
    '预计算 DEFAULT_SYNC_CONFIG_HASH 与实时哈希一致'
  );
  assert(typeof syncConfig.SYNC_CHUNK_PREFIX === 'string' && syncConfig.SYNC_CHUNK_PREFIX.length > 0, '导出 SYNC_CHUNK_PREFIX 常量');

  // Verify every ASCII code point 0x00..0x7F and representative Unicode / surrogate edge cases
  let allCodePointsMatch = true;
  for (let code = 0; code < 128; code++) {
    const ch = String.fromCharCode(code);
    const expectedUtf8 = Buffer.byteLength(ch, 'utf8');
    const expectedJson = Buffer.byteLength(JSON.stringify(ch), 'utf8');
    if (syncConfig.getUtf8ByteLength(ch) !== expectedUtf8 || syncConfig.getJsonEncodedStringBytes(ch) !== expectedJson) {
      allCodePointsMatch = false;
      break;
    }
  }
  assert(allCodePointsMatch, '全量 ASCII 0x00-0x7F（含控制字符/引号/反斜杠）UTF-8 与 JSON 字节计数与 V8 100% 一致');

  const unicodeEdgeSamples = [
    '',
    'ascii-only-123',
    '"quoted"\\backslash\b\f\n\r\t\x00\x01\x0b\x1f\x7f',
    '\u0080\u00e9\u07ff',
    '\u0800中文测试\u2028\u2029\uffff',
    '🚀🤖𠀀👨‍👩‍👧‍👦\ud800\udc00\udbff\udfff',
    '\ud800',
    '\udbff',
    '\udc00',
    '\udfff',
    '\ud800a',
    'a\ud800',
    '\udc00\ud800',
    '\ud800\ud800\udc00',
    '混合"\\"\n\x00中🚀\ud800x\udc00\ud83d\ude80尾'
  ];
  const allUnicodeMatch = unicodeEdgeSamples.every(sample => (
    syncConfig.getUtf8ByteLength(sample) === Buffer.byteLength(sample, 'utf8') &&
    syncConfig.getJsonEncodedStringBytes(sample) === Buffer.byteLength(JSON.stringify(sample), 'utf8')
  ));
  assert(allUnicodeMatch, '中英文/Emoji 代理对/孤立代理码元/控制字符/U+2028/U+2029 字节计数与真实 UTF-8/JSON 完全一致');

  // Exact 8192B boundary splitting with mixed escape chars, Chinese, emojis, lone surrogates
  const trickyUnit = 'A"\\\n\t\x00\x1f中é🚀\ud800x\udc00';
  const boundaryInput = trickyUnit.repeat(850); // ~31KB JSON encoded -> 4 chunks at 8192B limit
  const boundaryChunks = syncConfig.splitUtf8String(boundaryInput, 8192);
  assert(boundaryChunks.length >= 3, `混合特殊字符按 8192B 配额拆分为多分片（${boundaryChunks.length} 片）`);
  assert(boundaryChunks.join('') === boundaryInput, '8192B 边界分片拼接后与原字符串逐码元一致');

  let chunksExactAndWithin8192 = true;
  let noSplitValidSurrogatePair = true;
  for (let i = 0; i < boundaryChunks.length; i++) {
    const chunk = boundaryChunks[i];
    const key = `${syncConfig.SYNC_CHUNK_PREFIX}${i}`;
    const realJsonBytes = Buffer.byteLength(JSON.stringify(chunk), 'utf8');
    const calcJsonBytes = syncConfig.getJsonEncodedStringBytes(chunk);
    const totalItemBytes = Buffer.byteLength(key, 'utf8') + realJsonBytes;
    if (realJsonBytes !== calcJsonBytes || totalItemBytes > 8192) {
      chunksExactAndWithin8192 = false;
    }
    if (i > 0) {
      const prevLast = boundaryChunks[i - 1].charCodeAt(boundaryChunks[i - 1].length - 1);
      const currFirst = chunk.charCodeAt(0);
      if (prevLast >= 0xd800 && prevLast <= 0xdbff && currFirst >= 0xdc00 && currFirst <= 0xdfff) {
        noSplitValidSurrogatePair = false;
      }
    }
  }
  assert(chunksExactAndWithin8192, '每个分片真实 JSON UTF-8 字节数与新计长完全一致且严格 <= 8192B');
  assert(noSplitValidSurrogatePair, '分片边界绝不拆断合法 Emoji 代理对');

  // Exact boundary test: single chunk exactly at maxBodyBytes (8192 - 24 = 8168) vs +1 byte triggers split
  const exactOneChunk = 'a'.repeat(8166); // 2 quotes + 8166 = 8168 bytes
  assert(syncConfig.splitUtf8String(exactOneChunk, 8192).length === 1, '恰好压线 8168B（含引号）保持单分片');
  const overByOne = 'a'.repeat(8167); // 2 quotes + 8167 = 8169 bytes
  assert(syncConfig.splitUtf8String(overByOne, 8192).length === 2, '超出 8168B 1 字节立即切分为 2 片');

  // Surrogate pair sitting right on boundary (8164 + 2 = 8166, +4 emoji = 8170 > 8168) must move intact to chunk 2
  const emojiOnEdge = 'a'.repeat(8164) + '🚀' + 'b';
  const edgeEmojiChunks = syncConfig.splitUtf8String(emojiOnEdge, 8192);
  assert(
    edgeEmojiChunks.length === 2 && edgeEmojiChunks[0].length === 8164 && edgeEmojiChunks[1] === '🚀b',
    '压线 Emoji 代理对完整移入下一分片不被拆断'
  );

  // Full roundtrip with heavy quotes/backslashes/control chars/Chinese/Emoji through strict 8192B sync storage
  const trickyRules = [];
  for (let i = 0; i < 90; i++) {
    trickyRules.push({
      id: `tricky-${i}`,
      source: '公众号',
      author: `作者"${i}"\\斜杠🚀`,
      keywords: [`关键词\n换行\t制表_${i}`, `控制\x01\x1f字符"引号"_${i}`],
      enabled: true
    });
  }
  const trickyStore = createMemoryStorageArea({}, { enforceSyncQuota: true });
  const trickyProvider = syncConfig.createChromeSyncProvider(trickyStore);
  const trickySnap = syncConfig.buildConfigSnapshot({ theme: 'slate-night', watchRules: trickyRules }, { updatedAt: '2026-12-01T16:00:00.000Z' });
  const trickyPushed = await trickyProvider.push(trickySnap);
  const trickyPulled = await trickyProvider.pull();
  assert(
    trickyPushed.chunkCount > 1 && trickyPulled && trickyPulled.snapshot.settings.watchRules.length === 90 &&
    trickyPulled.snapshot.settings.watchRules[45].author === '作者"45"\\斜杠🚀',
    '高密度转义字符+控制字符+Emoji 多分片端到端写入与严格 8192B 配额还原一致'
  );

  console.log('\n[10. 分片级 sync.onChanged 真实拉取应用与 flushPendingConfigSync TOCTOU 防护]');
  const localInitialHash = syncConfig.computeSettingsHash({ theme: 'dark', watchRules: [] });
  const chunkEnv = loadBackgroundWithSync({
    canonicalHistoryVersion: 1,
    apiNormalizationVersion: 1,
    historyRetentionVersion: 1,
    theme: 'dark',
    watchRules: [],
    configSyncState: {
      activeProvider: 'chrome-sync',
      enabled: true,
      lastSyncedHash: localInitialHash,
      localUpdatedAt: '2026-12-01T10:00:00.000Z',
      pendingPush: false
    }
  }, trickyStore._store);
  assert(Boolean(chunkEnv.syncArea._store.aihot_cfg_chunk_1), '远端同步区存在多分片 key aihot_cfg_chunk_1');
  chunkEnv.storageListeners.forEach(fn => fn({
    aihot_cfg_chunk_1: { newValue: chunkEnv.syncArea._store.aihot_cfg_chunk_1 }
  }, 'sync'));
  let chunkApplied = false;
  for (let i = 0; i < 40; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    if (chunkEnv.localArea._store.theme === 'slate-night') {
      chunkApplied = true;
      break;
    }
  }
  assert(
    chunkApplied &&
    Array.isArray(chunkEnv.localArea._store.watchRules) &&
    chunkEnv.localArea._store.watchRules.length === 90 &&
    chunkEnv.localArea._store.configSyncState.lastSyncedHash === trickyPushed.revision,
    '仅触发 aihot_cfg_chunk_1 的 sync.onChanged 事件可真实拉取并完整应用远端多分片配置'
  );

  // TOCTOU race: concurrent remote sync updates local state while flushPendingConfigSync is pulling outside lock
  const baseRemoteStore = createMemoryStorageArea({}, { enforceSyncQuota: true });
  const basePushed = await syncConfig.createChromeSyncProvider(baseRemoteStore).push(syncConfig.buildConfigSnapshot({
    theme: 'dark',
    interval: 5
  }, { updatedAt: '2026-12-01T12:00:00.000Z' }));
  const toctouEnv = loadBackgroundWithSync({
    canonicalHistoryVersion: 1,
    apiNormalizationVersion: 1,
    historyRetentionVersion: 1,
    theme: 'green-dark',
    interval: 15,
    configSyncState: {
      activeProvider: 'chrome-sync',
      enabled: true,
      lastSyncedHash: basePushed.revision,
      localUpdatedAt: '2026-12-01T14:00:00.000Z',
      pendingPush: true
    }
  }, baseRemoteStore._store);
  const origSyncGet = toctouEnv.syncArea.get.bind(toctouEnv.syncArea);
  let toctouInjected = false;
  toctouEnv.syncArea.get = async (keys) => {
    const res = await origSyncGet(keys);
    if (!toctouInjected) {
      toctouInjected = true;
      // Simulate concurrent handleRemoteSyncChange committing newer remote config while pull() was outside lock.
      toctouEnv.localArea._store.theme = 'chrome-dark';
      toctouEnv.localArea._store.configSyncState = {
        ...toctouEnv.localArea._store.configSyncState,
        lastSyncedHash: 'fnv1a-concurrent-remote',
        localUpdatedAt: '2026-12-01T15:00:00.000Z',
        pendingPush: false
      };
    }
    return res;
  };
  const syncSetsBefore = toctouEnv.syncArea.getSetCalls();
  const toctouRes = await withTimeout(toctouEnv.bg.flushPendingConfigSyncForTest(), 2000, 'toctou flushPendingConfigSync');
  assert(
    toctouInjected &&
    toctouRes && toctouRes.ok === true && toctouRes.skipped === true &&
    toctouEnv.syncArea.getSetCalls() === syncSetsBefore &&
    toctouEnv.localArea._store.theme === 'chrome-dark',
    'flushPendingConfigSync 在 pull() 期间遭遇并发远端落地时复检跳过强推，不覆盖远端配置'
  );

  console.log('\n[11. 历史版本同步分片兼容校验 (v1.4.2 interval: 2 / 旧字体 / 损坏拦截)]');
  const computeLegacyHash = (settingsObj) => {
    const str = JSON.stringify({
      enabled: settingsObj.enabled,
      interval: settingsObj.interval,
      feedMode: settingsObj.feedMode,
      watchOnly: settingsObj.watchOnly,
      historyDays: settingsObj.historyDays,
      openPositionMode: settingsObj.openPositionMode,
      theme: settingsObj.theme,
      fontFamily: settingsObj.fontFamily,
      fontSize: settingsObj.fontSize,
      watchRules: (settingsObj.watchRules || []).map(rule => ({
        id: rule.id || '',
        source: rule.source || '',
        author: rule.author || '',
        keywords: Array.isArray(rule.keywords) ? rule.keywords : [],
        enabled: rule.enabled !== false
      }))
    });
    let hash = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
  };

  const legacyV142Settings = {
    enabled: true,
    interval: 2,
    feedMode: 'selected',
    watchOnly: false,
    historyDays: 3,
    openPositionMode: 'unread',
    theme: 'slate-night',
    fontFamily: 'system',
    fontSize: 'medium',
    watchRules: [{ id: 'wr-1', source: '公众号', author: 'Alice', keywords: ['agent'], enabled: true }]
  };
  const legacyV142Hash = computeLegacyHash(legacyV142Settings);
  const legacyV142Storage = createMemoryStorageArea({
    [syncConfig.SYNC_META_KEY]: {
      schemaVersion: 1,
      updatedAt: '2026-12-08T10:00:00.000Z',
      clientVersion: '1.4.2',
      hash: legacyV142Hash,
      chunkCount: 1
    },
    [`${syncConfig.SYNC_CHUNK_PREFIX}0`]: JSON.stringify(legacyV142Settings)
  });
  const legacyV142Pulled = await syncConfig.createChromeSyncProvider(legacyV142Storage).pull();
  assert(
    legacyV142Pulled &&
    legacyV142Pulled.snapshot.settings.interval === 5 &&
    legacyV142Pulled.snapshot.settings.theme === 'slate-night' &&
    legacyV142Pulled.snapshot.settings.watchRules.length === 1 &&
    legacyV142Pulled.snapshot.settings.watchRules[0].author === 'Alice' &&
    legacyV142Pulled.revision === syncConfig.computeSettingsHash(legacyV142Pulled.snapshot.settings),
    'v1.4.2 的 interval: 2 远端分片快照经 pull() 兼容还原并自动升级为 5 分钟，特关规则与外观完整保留'
  );

  const legacyAliasSettings = {
    ...legacyV142Settings,
    interval: 2,
    fontFamily: 'noto-sans',
    fontSize: 'default',
    theme: 'light'
  };
  const legacyAliasHash = computeLegacyHash(legacyAliasSettings);
  const legacyAliasAssembled = syncConfig.assembleSnapshotFromChunks({
    schemaVersion: 1,
    updatedAt: '2026-12-08T11:00:00.000Z',
    clientVersion: '1.2.0',
    hash: legacyAliasHash,
    chunkCount: 1
  }, {
    aihot_cfg_chunk_0: JSON.stringify(legacyAliasSettings)
  });
  assert(
    legacyAliasAssembled &&
    legacyAliasAssembled.snapshot.settings.interval === 5 &&
    legacyAliasAssembled.snapshot.settings.fontFamily === 'system' &&
    legacyAliasAssembled.snapshot.settings.fontSize === 'medium' &&
    legacyAliasAssembled.snapshot.settings.theme === 'dark',
    '更早版本的 fontFamily/fontSize/theme 旧值分片快照同样兼容迁移'
  );

  const tamperedAssembled = syncConfig.assembleSnapshotFromChunks({
    schemaVersion: 1,
    updatedAt: '2026-12-08T12:00:00.000Z',
    clientVersion: '1.4.2',
    hash: 'fnv1a-0000bad0',
    chunkCount: 1
  }, {
    aihot_cfg_chunk_0: JSON.stringify(legacyV142Settings)
  });
  assert(tamperedAssembled === null, '哈希同时不匹配归一化值与原始值的损坏分片仍被拒绝并返回 null');

  console.log(`\n总计: ${passed} 通过, ${failed} 失败`);
  if (failed > 0) process.exit(1);
}

runTests().catch(err => {
  console.error(err);
  process.exit(1);
});
