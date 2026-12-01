(function initSyncConfig(globalScope) {
  const SYNC_SCHEMA_VERSION = 1;
  const SYNC_META_KEY = 'aihot_cfg_meta_v1';
  const SYNC_CHUNK_PREFIX = 'aihot_cfg_chunk_';
  const SYNC_CHUNK_MAX_BYTES = 7800;
  const SYNC_CHUNK_KEY_OVERHEAD_BYTES = 24;
  const SYNC_TOTAL_MAX_BYTES = 64 * 1024;
  const SYNC_MAX_CHUNKS = 12;
  const SYNC_DEBOUNCE_MS = 1500;
  const SYNC_STATE_STORAGE_KEY = 'configSyncState';

  const SYNC_CONFIG_KEYS = Object.freeze([
    'enabled',
    'interval',
    'feedMode',
    'watchOnly',
    'historyDays',
    'openPositionMode',
    'theme',
    'fontFamily',
    'fontSize',
    'watchRules'
  ]);

  const VALID_THEMES = new Set(['dark', 'green-dark', 'chrome-dark', 'slate-night']);
  const VALID_FONTS = new Set(['system', 'noto-serif', 'lxgw']);
  const VALID_FONT_SIZES = new Set(['small', 'medium', 'large', 'xlarge', 'xxlarge']);
  const VALID_OPEN_POSITION_MODES = new Set(['free', 'unread']);
  const DEFAULT_INTERVAL = 5;
  const VALID_INTERVALS = [2, 5, 15, 30, 60];
  const VALID_HISTORY_DAYS = [1, 2, 3, 5, 7];

  const DEFAULT_SYNC_CONFIG = Object.freeze({
    enabled: true,
    interval: DEFAULT_INTERVAL,
    feedMode: 'all',
    watchOnly: false,
    historyDays: 1,
    openPositionMode: 'free',
    theme: 'dark',
    fontFamily: 'system',
    fontSize: 'medium',
    watchRules: []
  });

  const DEFAULT_SYNC_STATE = Object.freeze({
    activeProvider: 'chrome-sync',
    enabled: true,
    localUpdatedAt: '',
    lastSyncAt: '',
    lastSyncedHash: '',
    pendingPush: false,
    lastError: ''
  });

  function getFeedStateApi() {
    if (globalScope && globalScope.FeedState) return globalScope.FeedState;
    if (typeof require === 'function') {
      try {
        return require('./feed-state.js');
      } catch (_e) {
        return null;
      }
    }
    return null;
  }

  function getWatchRulesApi() {
    if (globalScope && globalScope.WatchRules) return globalScope.WatchRules;
    if (typeof require === 'function') {
      try {
        return require('./watch-rules.js');
      } catch (_e) {
        return null;
      }
    }
    return null;
  }

  function normalizeFeedModeFallback(mode) {
    return mode === 'selected' ? 'selected' : 'all';
  }

  function normalizeHistoryDaysFallback(days) {
    const parsed = Number(days);
    if (!Number.isFinite(parsed)) return 1;
    return Math.min(Math.max(Math.round(parsed), 1), 7);
  }

  function snapToNearestOption(value, options, fallback) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    let best = options[0];
    let bestDiff = Math.abs(parsed - best);
    for (let i = 1; i < options.length; i++) {
      const diff = Math.abs(parsed - options[i]);
      if (diff < bestDiff) {
        best = options[i];
        bestDiff = diff;
      }
    }
    return best;
  }

  function normalizeInterval(interval) {
    return snapToNearestOption(interval, VALID_INTERVALS, DEFAULT_INTERVAL);
  }

  function normalizeSyncHistoryDays(days) {
    const feedState = getFeedStateApi();
    const base = feedState && typeof feedState.normalizeHistoryDays === 'function'
      ? feedState.normalizeHistoryDays(days)
      : normalizeHistoryDaysFallback(days);
    return snapToNearestOption(base, VALID_HISTORY_DAYS, 1);
  }

  function normalizeTheme(theme) {
    return VALID_THEMES.has(theme) ? theme : 'dark';
  }

  function normalizeFontFamily(font) {
    if (font === 'noto-sans') return 'system';
    return VALID_FONTS.has(font) ? font : 'system';
  }

  function normalizeFontSize(size) {
    if (size === 'default') return 'medium';
    return VALID_FONT_SIZES.has(size) ? size : 'medium';
  }

  function normalizeOpenPositionMode(mode) {
    return VALID_OPEN_POSITION_MODES.has(mode) ? mode : 'free';
  }

  function normalizeWatchRules(rules) {
    const watchRulesApi = getWatchRulesApi();
    if (watchRulesApi && typeof watchRulesApi.normalizeWatchRuleList === 'function') {
      return watchRulesApi.normalizeWatchRuleList(Array.isArray(rules) ? rules : []);
    }
    return Array.isArray(rules) ? rules : [];
  }

  function normalizeSyncSettings(raw = {}) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const feedState = getFeedStateApi();
    const normalizeFeedMode = feedState && typeof feedState.normalizeFeedMode === 'function'
      ? feedState.normalizeFeedMode
      : normalizeFeedModeFallback;
    const normalizeHistoryDays = feedState && typeof feedState.normalizeHistoryDays === 'function'
      ? feedState.normalizeHistoryDays
      : normalizeHistoryDaysFallback;

    return {
      enabled: source.enabled !== false,
      interval: normalizeInterval(source.interval),
      feedMode: normalizeFeedMode(source.feedMode),
      watchOnly: source.watchOnly === true,
      historyDays: normalizeSyncHistoryDays(source.historyDays),
      openPositionMode: normalizeOpenPositionMode(source.openPositionMode),
      theme: normalizeTheme(source.theme),
      fontFamily: normalizeFontFamily(source.fontFamily),
      fontSize: normalizeFontSize(source.fontSize),
      watchRules: normalizeWatchRules(source.watchRules)
    };
  }

  function normalizeIsoTimestamp(value, fallback = '') {
    if (typeof value !== 'string' || !value.trim()) return fallback;
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : fallback;
  }

  function normalizeSyncState(raw = {}) {
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      activeProvider: typeof source.activeProvider === 'string' && source.activeProvider.trim()
        ? source.activeProvider.trim()
        : DEFAULT_SYNC_STATE.activeProvider,
      enabled: source.enabled !== false,
      localUpdatedAt: normalizeIsoTimestamp(source.localUpdatedAt, ''),
      lastSyncAt: normalizeIsoTimestamp(source.lastSyncAt, ''),
      lastSyncedHash: typeof source.lastSyncedHash === 'string' ? source.lastSyncedHash : '',
      pendingPush: source.pendingPush === true,
      lastError: typeof source.lastError === 'string' ? source.lastError.slice(0, 300) : ''
    };
  }

  function canonicalizeSettingsForHash(settings) {
    const normalized = normalizeSyncSettings(settings);
    return JSON.stringify({
      enabled: normalized.enabled,
      interval: normalized.interval,
      feedMode: normalized.feedMode,
      watchOnly: normalized.watchOnly,
      historyDays: normalized.historyDays,
      openPositionMode: normalized.openPositionMode,
      theme: normalized.theme,
      fontFamily: normalized.fontFamily,
      fontSize: normalized.fontSize,
      watchRules: normalized.watchRules.map(rule => ({
        id: rule.id || '',
        source: rule.source || '',
        author: rule.author || '',
        keywords: Array.isArray(rule.keywords) ? rule.keywords : [],
        enabled: rule.enabled !== false
      }))
    });
  }

  function computeSettingsHash(settings) {
    const str = canonicalizeSettingsForHash(settings);
    let hash = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
  }

  function hasCustomSettings(raw = {}) {
    if (!raw || typeof raw !== 'object') return false;
    const hasAnyKey = SYNC_CONFIG_KEYS.some(key => Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined);
    if (!hasAnyKey) return false;
    return computeSettingsHash(raw) !== computeSettingsHash(DEFAULT_SYNC_CONFIG);
  }

  function buildConfigSnapshot(storageData = {}, options = {}) {
    const settings = normalizeSyncSettings(storageData);
    const updatedAt = normalizeIsoTimestamp(options.updatedAt, new Date().toISOString());
    const clientVersion = typeof options.clientVersion === 'string' && options.clientVersion.trim()
      ? options.clientVersion.trim()
      : '';
    return {
      schemaVersion: SYNC_SCHEMA_VERSION,
      updatedAt,
      clientVersion,
      settings
    };
  }

  function getUtf8ByteLength(text) {
    if (typeof TextEncoder === 'function') {
      return new TextEncoder().encode(String(text)).length;
    }
    if (typeof Buffer === 'function') {
      return Buffer.byteLength(String(text), 'utf8');
    }
    return unescape(encodeURIComponent(String(text))).length;
  }

  function parseConfigSnapshot(input) {
    let parsed = input;
    if (typeof input === 'string') {
      if (getUtf8ByteLength(input) > SYNC_TOTAL_MAX_BYTES * 2) {
        return { ok: false, error: '配置文件体积过大。' };
      }
      try {
        parsed = JSON.parse(input);
      } catch (_e) {
        return { ok: false, error: '配置文件不是有效的 JSON 格式。' };
      }
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: '配置文件格式无效。' };
    }

    const version = Number(parsed.schemaVersion);
    if (!Number.isInteger(version) || version < 1) {
      return { ok: false, error: '缺少有效的 schemaVersion 字段。' };
    }

    if (!parsed.settings || typeof parsed.settings !== 'object' || Array.isArray(parsed.settings)) {
      return { ok: false, error: '缺少有效的 settings 配置对象。' };
    }

    const hasKnownSetting = SYNC_CONFIG_KEYS.some(key => Object.prototype.hasOwnProperty.call(parsed.settings, key));
    if (!hasKnownSetting) {
      return { ok: false, error: '配置文件中不包含可识别的配置项。' };
    }

    const settings = normalizeSyncSettings(parsed.settings);
    const updatedAt = normalizeIsoTimestamp(parsed.updatedAt, new Date().toISOString());
    const clientVersion = typeof parsed.clientVersion === 'string' ? parsed.clientVersion.slice(0, 32) : '';

    return {
      ok: true,
      warning: version > SYNC_SCHEMA_VERSION ? '配置来自更高版本，已尽力兼容解析。' : '',
      snapshot: {
        schemaVersion: version,
        updatedAt,
        clientVersion,
        settings
      }
    };
  }

  function getJsonEncodedCharBytes(ch) {
    return getUtf8ByteLength(JSON.stringify(ch).slice(1, -1));
  }

  function splitUtf8String(text, maxEncodedBytes = SYNC_CHUNK_MAX_BYTES) {
    const str = String(text);
    const totalEncodedBytes = getUtf8ByteLength(JSON.stringify(str));
    if (totalEncodedBytes > SYNC_TOTAL_MAX_BYTES) {
      const error = new Error('配置体积超出浏览器同步上限，请使用导出备份。');
      error.code = 'QUOTA_EXCEEDED';
      throw error;
    }
    const maxBodyBytes = Math.max(256, maxEncodedBytes - SYNC_CHUNK_KEY_OVERHEAD_BYTES);
    if (totalEncodedBytes <= maxBodyBytes) return [str];

    const chunks = [];
    let current = '';
    let currentBytes = 2; // outer JSON quotes

    for (const ch of str) {
      const chBytes = getJsonEncodedCharBytes(ch);
      if (currentBytes + chBytes > maxBodyBytes && current.length > 0) {
        chunks.push(current);
        current = ch;
        currentBytes = 2 + chBytes;
      } else {
        current += ch;
        currentBytes += chBytes;
      }
    }
    if (current.length > 0) chunks.push(current);

    if (chunks.length > SYNC_MAX_CHUNKS) {
      const error = new Error('配置分片数量超出浏览器同步上限，请使用导出备份。');
      error.code = 'QUOTA_EXCEEDED';
      throw error;
    }
    return chunks;
  }

  function chunkSnapshotSettings(snapshot) {
    const normalized = buildConfigSnapshot(snapshot.settings || snapshot, {
      updatedAt: snapshot.updatedAt,
      clientVersion: snapshot.clientVersion
    });
    const serialized = JSON.stringify(normalized.settings);
    const chunks = splitUtf8String(serialized, SYNC_CHUNK_MAX_BYTES);
    const hash = computeSettingsHash(normalized.settings);
    const meta = {
      schemaVersion: normalized.schemaVersion,
      updatedAt: normalized.updatedAt,
      clientVersion: normalized.clientVersion,
      hash,
      chunkCount: chunks.length
    };
    const chunkMap = {};
    chunks.forEach((chunk, index) => {
      chunkMap[`${SYNC_CHUNK_PREFIX}${index}`] = chunk;
    });
    return { meta, chunkMap, hash, chunkCount: chunks.length };
  }

  function assembleSnapshotFromChunks(meta, storageMap) {
    if (!meta || typeof meta !== 'object') return null;
    const chunkCount = Number(meta.chunkCount);
    if (!Number.isInteger(chunkCount) || chunkCount < 1 || chunkCount > SYNC_MAX_CHUNKS) {
      return null;
    }
    let joined = '';
    for (let i = 0; i < chunkCount; i++) {
      const part = storageMap && storageMap[`${SYNC_CHUNK_PREFIX}${i}`];
      if (typeof part !== 'string') return null;
      joined += part;
    }
    let settings;
    try {
      settings = JSON.parse(joined);
    } catch (_e) {
      return null;
    }
    const parsed = parseConfigSnapshot({
      schemaVersion: meta.schemaVersion,
      updatedAt: meta.updatedAt,
      clientVersion: meta.clientVersion,
      settings
    });
    if (!parsed.ok) return null;
    const revision = computeSettingsHash(parsed.snapshot.settings);
    if (typeof meta.hash === 'string' && meta.hash && meta.hash !== revision) {
      return null;
    }
    return {
      snapshot: parsed.snapshot,
      revision
    };
  }

  function resolveInitialSyncAction({ localRaw = {}, localUpdatedAt = '', remoteSnapshot = null } = {}) {
    const localSettings = normalizeSyncSettings(localRaw);
    const localHash = computeSettingsHash(localSettings);
    const localCustom = hasCustomSettings(localRaw);

    if (!remoteSnapshot || !remoteSnapshot.settings) {
      return localCustom
        ? { action: 'push', reason: 'seed-remote', localHash }
        : { action: 'noop', reason: 'both-empty', localHash };
    }

    const remoteSettings = normalizeSyncSettings(remoteSnapshot.settings);
    const remoteHash = computeSettingsHash(remoteSettings);
    if (localHash === remoteHash) {
      return { action: 'noop', reason: 'in-sync', localHash, remoteHash };
    }

    if (!localCustom && !localUpdatedAt) {
      return { action: 'pull', reason: 'fresh-install', localHash, remoteHash };
    }

    const remoteMs = Date.parse(remoteSnapshot.updatedAt || '');
    const localMs = Date.parse(localUpdatedAt || '');
    if (Number.isFinite(localMs) && (!Number.isFinite(remoteMs) || localMs > remoteMs)) {
      return { action: 'push', reason: 'local-newer', localHash, remoteHash };
    }
    return { action: 'pull', reason: 'remote-newer', localHash, remoteHash };
  }

  function createChromeSyncProvider(storageSync) {
    function getStorage() {
      if (storageSync) return storageSync;
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.sync) {
        return chrome.storage.sync;
      }
      return null;
    }

    return {
      id: 'chrome-sync',
      label: '浏览器同步',
      requiresAuth: false,

      async getStatus() {
        const storage = getStorage();
        return {
          available: Boolean(storage),
          connected: Boolean(storage),
          accountLabel: ''
        };
      },

      async connect() {},

      async disconnect() {},

      async pull() {
        const storage = getStorage();
        if (!storage) return null;
        const metaResult = await storage.get(SYNC_META_KEY);
        const meta = metaResult && metaResult[SYNC_META_KEY];
        if (!meta || typeof meta !== 'object') return null;
        const chunkCount = Number(meta.chunkCount);
        if (!Number.isInteger(chunkCount) || chunkCount < 1 || chunkCount > SYNC_MAX_CHUNKS) {
          return null;
        }
        const chunkKeys = [];
        for (let i = 0; i < chunkCount; i++) {
          chunkKeys.push(`${SYNC_CHUNK_PREFIX}${i}`);
        }
        const chunkMap = await storage.get(chunkKeys);
        return assembleSnapshotFromChunks(meta, chunkMap);
      },

      async push(snapshot) {
        const storage = getStorage();
        if (!storage) {
          const error = new Error('当前环境不支持浏览器同步存储。');
          error.code = 'SYNC_UNAVAILABLE';
          throw error;
        }
        const existingMetaResult = await storage.get(SYNC_META_KEY);
        const existingMeta = existingMetaResult && existingMetaResult[SYNC_META_KEY];
        const previousChunkCount = existingMeta && Number.isInteger(existingMeta.chunkCount)
          ? existingMeta.chunkCount
          : 0;

        const { meta, chunkMap, hash, chunkCount } = chunkSnapshotSettings(snapshot);
        await storage.set({ ...chunkMap, [SYNC_META_KEY]: meta });

        if (previousChunkCount > chunkCount && typeof storage.remove === 'function') {
          const staleKeys = [];
          for (let i = chunkCount; i < previousChunkCount; i++) {
            staleKeys.push(`${SYNC_CHUNK_PREFIX}${i}`);
          }
          if (staleKeys.length > 0) {
            try {
              await storage.remove(staleKeys);
            } catch (_e) {
              // Stale chunk cleanup is best-effort and must not fail a committed push.
            }
          }
        }

        return { revision: hash, chunkCount };
      }
    };
  }

  function createProviderRegistry(initialProviders = []) {
    const providers = new Map();
    initialProviders.forEach(provider => {
      if (provider && provider.id) providers.set(provider.id, provider);
    });
    return {
      register(provider) {
        if (!provider || !provider.id) throw new Error('Invalid sync provider');
        providers.set(provider.id, provider);
      },
      get(id) {
        return providers.get(id) || null;
      },
      list() {
        return Array.from(providers.values());
      }
    };
  }

  const api = {
    SYNC_SCHEMA_VERSION,
    SYNC_CONFIG_KEYS,
    DEFAULT_SYNC_CONFIG,
    DEFAULT_SYNC_STATE,
    SYNC_META_KEY,
    SYNC_CHUNK_PREFIX,
    SYNC_CHUNK_MAX_BYTES,
    SYNC_TOTAL_MAX_BYTES,
    SYNC_MAX_CHUNKS,
    SYNC_DEBOUNCE_MS,
    SYNC_STATE_STORAGE_KEY,
    normalizeSyncSettings,
    normalizeSyncState,
    buildConfigSnapshot,
    parseConfigSnapshot,
    computeSettingsHash,
    hasCustomSettings,
    chunkSnapshotSettings,
    assembleSnapshotFromChunks,
    resolveInitialSyncAction,
    createChromeSyncProvider,
    createProviderRegistry
  };

  globalScope.SyncConfig = api;
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
