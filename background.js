const feedState = typeof importScripts === 'function'
  ? (importScripts('feed-state.js'), globalThis.FeedState)
  : require('./feed-state.js');
const { normalizeFeedMode, normalizeHistoryDays, projectHistory } = feedState;
const watchRulesApi = typeof importScripts === 'function'
  ? (importScripts('watch-rules.js'), globalThis.WatchRules)
  : require('./watch-rules.js');
const {
  normalizeWatchRuleList,
  getEnabledWatchRules,
  matchWatchRules,
  getWatchAuthorLabel,
  hasActiveWatchMatch,
  getActiveWatchRuleIdSet,
  compileWatchRules
} = watchRulesApi;
const syncConfigApi = typeof importScripts === 'function'
  ? (importScripts('sync-config.js'), globalThis.SyncConfig)
  : require('./sync-config.js');
const {
  SYNC_CONFIG_KEYS,
  SYNC_META_KEY,
  SYNC_CHUNK_PREFIX,
  SYNC_DEBOUNCE_MS,
  SYNC_STATE_STORAGE_KEY,
  normalizeSyncSettings,
  normalizeSyncState,
  buildConfigSnapshot,
  parseConfigSnapshot,
  computeSettingsHash,
  resolveInitialSyncAction,
  createChromeSyncProvider,
  createProviderRegistry,
  getUtf8ByteLength
} = syncConfigApi;

const API_BASE = 'https://aihot.news/api/v1/items';
const API_SELECTED_SNAPSHOT_BASE = 'https://aihot.news/api/v1/selected/snapshot';
const API_SELECTED_CHANGES_BASE = 'https://aihot.news/api/v1/selected/changes';
const API_WINDOW = '7d';
const API_LIMIT = 100;
const MAX_CURSOR_LENGTH = 1024;
const REQUEST_TIMEOUT_MS = 15000;
const MANUAL_POLL_BUDGET_MS = 20000;
const AUTO_POLL_BUDGET_MS = 30000;
const ALARM_NAME = 'aihot-poll';
const ALL_CONTINUATION_ALARM_NAME = 'aihot-all-continuation';
const CONFIG_SYNC_ALARM_NAME = 'aihot-config-sync';
const CONFIG_SYNC_ALARM_DELAY_MS = 30 * 1000;
const DEFAULT_INTERVAL = 5;
const MIN_INTERVAL = 5;
const DEFAULT_HISTORY_DAYS = 1;
const MAX_HISTORY_DAYS = 7;
const BADGE_COLOR = '#e2231a';
const MAX_WATCH_NOTIFICATIONS_PER_CYCLE = 3;
const MAX_PENDING_NOTIFICATIONS = 100;
const MAX_PENDING_NOTIFICATIONS_PER_POLL = 1;
const SELECTED_MAX_PAGES = 3;
const SELECTED_CHANGES_MAX_PAGES = 10;
const ALL_MAX_PAGES = 20;
const MANUAL_MAX_PAGES = 3;
const ALL_CONTINUATION_MAX_429_RETRIES = 2;
const ALL_CONTINUATION_STATUS_TTL_MS = 15 * 60 * 1000;
const CONTINUATION_COMMIT_BATCH_PAGES = 3;
const CONTINUATION_PAGE_DELAY_MS = 150;
const RETRY_AFTER_FALLBACK_MS = 45 * 1000;
const MIN_RETRY_AFTER_MS = 1000;
const MAX_RETRY_AFTER_MS = 2 * 60 * 60 * 1000;
const WAF_BAN_BACKOFF_MS = 60 * 60 * 1000;
const WAF_MANUAL_COOLDOWN_MS = 60 * 1000;
const TEMPORARY_FAILURE_BACKOFF_MS = 5 * 60 * 1000;
const MAX_FAILURE_BACKOFF_MS = 60 * 60 * 1000;
const MAX_CACHE_CONTROL_MAX_AGE_SECONDS = 300;
const ITEMS_SAFETY_POLL_MS = 6 * 60 * 60 * 1000;
const ALL_FULL_SCAN_RETRY_COOLDOWN_MS = 30 * 60 * 1000;
const INCREMENTAL_CONSECUTIVE_KNOWN_STOP = 10;
const NOTIFICATION_META_MAX_ENTRIES = 200;
const NOTIFICATION_META_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Watch items notify once, as soon as they are first matched. Later reminders were removed.
const WATCH_REMINDER_DELAYS = [0];
const CANONICAL_HISTORY_VERSION = 1;
const API_NORMALIZATION_VERSION = 1;
const HISTORY_RETENTION_VERSION = 1;
const MAX_HISTORY_ENTRIES = 2500;
const MAX_MANAGED_STORAGE_BYTES = 6 * 1024 * 1024;
const MAX_TITLE_LENGTH = 500;
const MAX_SOURCE_LENGTH = 300;
const MAX_SUMMARY_LENGTH = 3000;
// Gated off until the API guarantees a consistent, un-paginated selected snapshot.
// While false, isCompleteSelectedSnapshot() always returns false in production, so the
// completeSelectedSnapshot de-selection branch in upsertCanonicalItems is unreachable
// outside tests (which pass capabilities explicitly). Do not enable without that guarantee:
// a truncated snapshot would wrongly de-select items missing from the partial page.
const SUPPORTS_CONSISTENT_SELECTED_SNAPSHOT = false;
const SOURCE_SWITCH_STORAGE_KEYS = [
  'history',
  'historyRevision',
  'readIds',
  'lastItems',
  'watchNotifyState',
  'feedMode',
  'allFeedContinuation',
  'lastCheck',
  'failCount',
  'nextAllowedPollAt',
  'manualBackoffUntil',
  'pollBackoffScope',
  'pollBackoffStatus',
  'allFullScanCooldownUntil',
  'lastItemsPollAt',
  'lastItemsPollMode',
  'lastItemsPollAtByMode',
  'selectedChangesCursor'
];
let notificationCounter = 0;
let stateMutationQueue = Promise.resolve();
let pollQueue = Promise.resolve();
let badgeUpdateQueue = Promise.resolve();
let queuedBadgePromise = null;
let feedModeGeneration = 0;
let sourceSwitchGeneration = 0;
let activeSourceSwitchController = null;
let canonicalHistoryMigrationPromise = null;
let currentHistoryRevision = null;
let cachedHistoryAliases = null;
let cachedHistoryIds = null;
let activeAutoPollPromise = null;
const activeContinuations = new Map();
let warnedSchemaVersion = false;
let warnedDeprecation = false;
let wakeInitPromise = null;
const SHARED_TEXT_ENCODER = typeof TextEncoder === 'function' ? new TextEncoder() : null;

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function asPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function normalizeContinuation(raw) {
  return asPlainObject(raw);
}

function runStateMutation(task) {
  const operation = stateMutationQueue.then(task, task);
  stateMutationQueue = operation.catch(() => {});
  return operation;
}

function runPollTask(task) {
  const operation = pollQueue.then(task, task);
  pollQueue = operation.catch(() => {});
  return operation;
}

function nextHistoryRevision(previousRevision) {
  const base = Number.isInteger(previousRevision) && previousRevision >= 0
    ? previousRevision
    : (Number.isInteger(currentHistoryRevision) && currentHistoryRevision >= 0 ? currentHistoryRevision : 0);
  currentHistoryRevision = base + 1;
  return currentHistoryRevision;
}

function buildHistoryAliasSet(history) {
  const aliases = new Set();
  const list = asArray(history);
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    if (item.id) aliases.add(item.id);
    if (item.permalink) aliases.add(item.permalink);
    if (item.url) aliases.add(item.url);
  }
  return aliases;
}

function buildHistoryIdSet(history) {
  const ids = new Set();
  const list = asArray(history);
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item && typeof item === 'object' && typeof item.id === 'string' && item.id) {
      ids.add(item.id);
    }
  }
  return ids;
}

function updateHistoryCaches(history, revision) {
  if (Number.isInteger(revision) && revision >= 0) {
    cachedHistoryAliases = { revision, aliases: buildHistoryAliasSet(history) };
    cachedHistoryIds = { revision, ids: buildHistoryIdSet(history) };
  } else {
    cachedHistoryAliases = null;
    cachedHistoryIds = null;
  }
}

function invalidateHistoryCaches() {
  cachedHistoryAliases = null;
  cachedHistoryIds = null;
}

function hasAnyReadAlias(item, readIdSet) {
  if (!item || !readIdSet || readIdSet.size === 0) return false;
  if (item.id && readIdSet.has(item.id)) return true;
  if (item.permalink && readIdSet.has(item.permalink)) return true;
  if (item.url && readIdSet.has(item.url)) return true;
  return false;
}

function migrateCanonicalHistoryState(data = {}) {
  const mode = normalizeFeedMode(data.feedMode);
  return {
    history: asArray(data.history).map(item => ({
      ...item,
      selected: mode === 'selected' ? true : item?.selected === true
    })),
    canonicalHistoryVersion: CANONICAL_HISTORY_VERSION
  };
}

function ensureCanonicalHistoryMigration() {
  if (!canonicalHistoryMigrationPromise) {
    const migration = runStateMutation(async () => {
      // Only read tiny version markers on cold SW start; avoid deserializing up to 6 MiB history when already migrated.
      const versions = await chrome.storage.local.get([
        'canonicalHistoryVersion',
        'apiNormalizationVersion',
        'historyRetentionVersion'
      ]);
      const needsCanonicalMigration = Number(versions.canonicalHistoryVersion || 0) < CANONICAL_HISTORY_VERSION;
      const needsApiNormReset = Number(versions.apiNormalizationVersion || 0) < API_NORMALIZATION_VERSION;
      const needsRetentionReset = Number(versions.historyRetentionVersion || 0) < HISTORY_RETENTION_VERSION;
      if (!needsCanonicalMigration && !needsApiNormReset && !needsRetentionReset) return;

      let updates = {};
      if (needsCanonicalMigration) {
        const data = await chrome.storage.local.get(['history', 'feedMode', 'historyRevision']);
        updates = migrateCanonicalHistoryState(data);
        updates.historyRevision = nextHistoryRevision(data.historyRevision);
      }
      if (needsApiNormReset) {
        // Old ETags can hide items discarded by the previous normalizer.
        Object.assign(updates, {
          apiNormalizationVersion: API_NORMALIZATION_VERSION,
          apiFingerprintEtags: {},
          apiFreshUntilByUrl: {},
          lastItemsPollAt: '',
          lastItemsPollMode: '',
          lastItemsPollAtByMode: {},
          selectedChangesCursor: ''
        });
      }
      if (needsRetentionReset) {
        Object.assign(updates, {
          historyRetentionVersion: HISTORY_RETENTION_VERSION,
          apiFingerprintEtags: {},
          apiFreshUntilByUrl: {},
          lastItemsPollAt: '',
          lastItemsPollMode: '',
          lastItemsPollAtByMode: {},
          selectedChangesCursor: ''
        });
      }
      if (Object.keys(updates).length > 0) {
        await chrome.storage.local.set(updates);
        if (updates.history) updateHistoryCaches(updates.history, updates.historyRevision);
      }
    });
    canonicalHistoryMigrationPromise = migration;
    void migration.catch(() => {
      if (canonicalHistoryMigrationPromise === migration) canonicalHistoryMigrationPromise = null;
    });
  }
  return canonicalHistoryMigrationPromise;
}

function runMigratedStateMutation(task) {
  return ensureCanonicalHistoryMigration().then(() => runStateMutation(task));
}

function truncatePersistedValue(value, key = '') {
  if (typeof value === 'string') {
    const limit = key === 'title' ? MAX_TITLE_LENGTH
      : key === 'source' ? MAX_SOURCE_LENGTH
      : key === 'summary' ? MAX_SUMMARY_LENGTH
      : 4096;
    return value.length <= limit ? value : value.slice(0, limit);
  }
  if (Array.isArray(value)) {
    let changed = false;
    let out = null;
    for (let i = 0; i < value.length; i++) {
      const next = truncatePersistedValue(value[i], key);
      if (next !== value[i]) {
        if (!changed) {
          changed = true;
          out = value.slice(0, i);
        }
      }
      if (changed) out.push(next);
    }
    return changed ? out : value;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    let changed = false;
    let out = null;
    for (let i = 0; i < keys.length; i++) {
      const childKey = keys[i];
      const childValue = value[childKey];
      const next = truncatePersistedValue(childValue, childKey);
      if (next !== childValue) {
        if (!changed) {
          changed = true;
          out = {};
          for (let j = 0; j < i; j++) out[keys[j]] = value[keys[j]];
        }
      }
      if (changed) out[childKey] = next;
    }
    return changed ? out : value;
  }
  return value;
}

function serializeManagedStorageState(state) {
  return JSON.stringify({
    history: asArray(state.history),
    readIds: asArray(state.readIds),
    watchNotifyState: asPlainObject(state.watchNotifyState),
    lastItems: asArray(state.lastItems),
    allFeedContinuation: state.allFeedContinuation ?? null
  });
}

function computeUtf8Bytes(text) {
  if (SHARED_TEXT_ENCODER && text.length > 65536) {
    return SHARED_TEXT_ENCODER.encode(text).length;
  }
  if (typeof getUtf8ByteLength === 'function') return getUtf8ByteLength(text);
  return SHARED_TEXT_ENCODER ? SHARED_TEXT_ENCODER.encode(text).length : text.length;
}

function checkManagedStorageBudget(state) {
  const json = serializeManagedStorageState(state);
  // Every UTF-16 code unit encodes to at most 3 UTF-8 bytes (surrogate pairs are 2 units -> 4 bytes <= 6).
  if (json.length * 3 <= MAX_MANAGED_STORAGE_BYTES) {
    return { exceeded: false, bytes: 0 };
  }
  const bytes = computeUtf8Bytes(json);
  return { exceeded: bytes > MAX_MANAGED_STORAGE_BYTES, bytes };
}

function retainReadIdsForHistory(readIds, history, keepUnmatched = true, prebuiltAliases = null) {
  const raw = asArray(readIds);
  const seen = new Set();
  const aliases = [];
  for (let i = 0; i < raw.length; i++) {
    const value = raw[i];
    if (typeof value === 'string' && !seen.has(value)) {
      seen.add(value);
      aliases.push(value);
    }
  }
  const retainedAliases = prebuiltAliases || buildHistoryAliasSet(history);
  let unmatchedSet = null;
  if (keepUnmatched) {
    const unmatchedList = [];
    for (let i = 0; i < aliases.length; i++) {
      if (!retainedAliases.has(aliases[i])) unmatchedList.push(aliases[i]);
    }
    unmatchedSet = new Set(unmatchedList.length > 100 ? unmatchedList.slice(-100) : unmatchedList);
  }
  const result = [];
  for (let i = 0; i < aliases.length; i++) {
    const alias = aliases[i];
    if (retainedAliases.has(alias) || (unmatchedSet && unmatchedSet.has(alias))) {
      result.push(alias);
    }
  }
  return result;
}

function sortHistoryDesc(history) {
  const list = asArray(history);
  const len = list.length;
  if (len <= 1) return list.slice();
  // Compute timestamps once (Schwartzian transform) and fast-exit if already sorted descending.
  const times = new Array(len);
  let sorted = true;
  let prevTime = Infinity;
  for (let i = 0; i < len; i++) {
    const t = getItemTime(list[i]);
    const numeric = Number.isFinite(t) ? t : 0;
    times[i] = numeric;
    if (numeric > prevTime) sorted = false;
    prevTime = numeric;
  }
  if (sorted) return list.slice();
  const order = new Array(len);
  for (let i = 0; i < len; i++) order[i] = i;
  order.sort((a, b) => times[b] - times[a]);
  const out = new Array(len);
  for (let i = 0; i < len; i++) out[i] = list[order[i]];
  return out;
}

function boundCanonicalStorageState(state = {}) {
  const rawHistory = asArray(state.history);
  const truncatedHistory = new Array(rawHistory.length);
  for (let i = 0; i < rawHistory.length; i++) {
    truncatedHistory[i] = truncatePersistedValue(rawHistory[i]);
  }
  const sortedHistory = sortHistoryDesc(truncatedHistory);
  let history = sortedHistory.length > MAX_HISTORY_ENTRIES
    ? sortedHistory.slice(0, MAX_HISTORY_ENTRIES)
    : sortedHistory;

  const rawWatchState = asPlainObject(state.watchNotifyState);
  const rawLastItems = asArray(state.lastItems);
  const boundedContinuation = state.allFeedContinuation == null
    ? state.allFeedContinuation
    : truncatePersistedValue(state.allFeedContinuation, 'allFeedContinuation');

  const buildState = () => {
    // Trimmed items fall into the bounded out-of-cache set (latest 100 keys by first-read
    // order), matching the documented contract. 100 short keys are negligible in the budget.
    const retainedAliases = buildHistoryAliasSet(history);
    const readIds = retainReadIdsForHistory(state.readIds, history, true, retainedAliases);
    let watchNotifyState;
    if (state.retainUnmatchedWatchState) {
      watchNotifyState = { ...rawWatchState };
    } else {
      watchNotifyState = {};
      const watchKeys = Object.keys(rawWatchState);
      for (let i = 0; i < watchKeys.length; i++) {
        const key = watchKeys[i];
        if (retainedAliases.has(key)) watchNotifyState[key] = rawWatchState[key];
      }
    }
    const lastItems = [];
    for (let i = 0; i < rawLastItems.length && lastItems.length < 5; i++) {
      const item = rawLastItems[i];
      if (hasAnyReadAlias(item, retainedAliases)) lastItems.push(item);
    }
    return { history, readIds, watchNotifyState, lastItems, allFeedContinuation: boundedContinuation };
  };

  let bounded = buildState();
  let budget = checkManagedStorageBudget(bounded);
  while (budget.exceeded && history.length > 0) {
    const removeCount = Math.max(1, Math.ceil(history.length * (1 - (MAX_MANAGED_STORAGE_BYTES / budget.bytes))));
    history.splice(Math.max(0, history.length - removeCount), removeCount);
    bounded = buildState();
    budget = checkManagedStorageBudget(bounded);
  }
  if (budget.exceeded) {
    bounded.allFeedContinuation = { active: false };
    bounded.watchNotifyState = {};
    bounded.lastItems = [];
    bounded.readIds = [];
  }
  return bounded;
}

function isQuotaStorageError(error) {
  return /quota|QUOTA_BYTES|bytes/i.test(String(error?.message || error || ''));
}

async function persistCanonicalState(updates = {}) {
  // retainUnmatchedWatchState / previousHistoryRevision are internal hints only; never persist them.
  const {
    retainUnmatchedWatchState: _retainHint,
    previousHistoryRevision,
    ...storedUpdates
  } = updates;
  const bounded = boundCanonicalStorageState(updates);
  const revision = nextHistoryRevision(previousHistoryRevision);
  const payload = {
    ...storedUpdates,
    history: bounded.history,
    historyRevision: revision,
    readIds: bounded.readIds,
    watchNotifyState: bounded.watchNotifyState,
    ...(Object.prototype.hasOwnProperty.call(updates, 'allFeedContinuation') ? { allFeedContinuation: bounded.allFeedContinuation } : {}),
    ...(Object.prototype.hasOwnProperty.call(updates, 'lastItems') ? { lastItems: bounded.lastItems } : {})
  };
  try {
    await chrome.storage.local.set(payload);
    updateHistoryCaches(payload.history, revision);
    return payload;
  } catch (error) {
    if (!isQuotaStorageError(error) || bounded.history.length <= 1) throw error;
    const retryState = boundCanonicalStorageState({
      ...bounded,
      retainUnmatchedWatchState: updates.retainUnmatchedWatchState === true,
      history: bounded.history.slice(0, Math.max(1, Math.floor(bounded.history.length / 2)))
    });
    const retryRevision = nextHistoryRevision(revision);
    const retryPayload = {
      ...storedUpdates,
      history: retryState.history,
      historyRevision: retryRevision,
      readIds: retryState.readIds,
      watchNotifyState: retryState.watchNotifyState,
      ...(Object.prototype.hasOwnProperty.call(updates, 'allFeedContinuation') ? { allFeedContinuation: retryState.allFeedContinuation } : {}),
      ...(Object.prototype.hasOwnProperty.call(updates, 'lastItems') ? { lastItems: retryState.lastItems } : {})
    };
    await chrome.storage.local.set(retryPayload);
    updateHistoryCaches(retryPayload.history, retryRevision);
    return retryPayload;
  }
}

async function getConfig() {
  const data = await chrome.storage.local.get(['enabled', 'interval', 'lastCheck', 'feedMode']);
  return {
    enabled: data.enabled !== false,
    interval: Math.max(Number(data.interval) || DEFAULT_INTERVAL, MIN_INTERVAL),
    lastCheck: data.lastCheck || new Date().toISOString(),
    feedMode: normalizeFeedMode(data.feedMode)
  };
}

function getApiUrl(mode) {
  return `${API_BASE}?mode=${encodeURIComponent(normalizeFeedMode(mode))}&window=${API_WINDOW}&limit=${API_LIMIT}`;
}

function getSelectedSnapshotUrl() {
  return `${API_SELECTED_SNAPSHOT_BASE}?fields=default&limit=1`;
}

function getSelectedChangesUrl(cursor) {
  return `${API_SELECTED_CHANGES_BASE}?cursor=${encodeURIComponent(cursor)}&limit=${API_LIMIT}`;
}

function getMaxPages(mode) {
  return normalizeFeedMode(mode) === 'all' ? ALL_MAX_PAGES : SELECTED_MAX_PAGES;
}

function sleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getResponseHeader(response, name) {
  if (!response || !response.headers) return '';
  if (typeof response.headers.get === 'function') return response.headers.get(name) || '';
  return response.headers[name] || response.headers[name.toLowerCase()] || '';
}

function parseCacheControlMaxAgeSeconds(response) {
  const header = getResponseHeader(response, 'Cache-Control').trim();
  if (!header) return 0;
  const lower = header.toLowerCase();
  if (lower.includes('no-store') || lower.includes('no-cache')) return 0;
  const maxAgeMatch = lower.match(/(?:^|[,\s])max-age\s*=\s*(\d+)/);
  const sMaxAgeMatch = lower.match(/(?:^|[,\s])s-maxage\s*=\s*(\d+)/);
  const raw = maxAgeMatch ? Number(maxAgeMatch[1]) : (sMaxAgeMatch ? Number(sMaxAgeMatch[1]) : 0);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(raw, MAX_CACHE_CONTROL_MAX_AGE_SECONDS);
}

function clampRetryAfterMs(ms) {
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, ms));
}

function getBackoffDetails(errorOrResponse, status, failureCount = 1) {
  const response = errorOrResponse && typeof errorOrResponse === 'object' && errorOrResponse.response
    ? errorOrResponse.response
    : errorOrResponse;
  const effectiveStatus = status || (typeof errorOrResponse === 'number' ? errorOrResponse : (errorOrResponse?.status || response?.status || 0));

  if (effectiveStatus === 566 || effectiveStatus === 567) {
    return { ms: WAF_BAN_BACKOFF_MS, enforceManual: false, manualMs: WAF_MANUAL_COOLDOWN_MS };
  }

  const retryAfter = getResponseHeader(response, 'Retry-After').trim();
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      return { ms: clampRetryAfterMs(seconds * 1000), enforceManual: true };
    }
    const dateMs = new Date(retryAfter).getTime();
    const diff = dateMs - Date.now();
    if (Number.isFinite(diff) && diff > 0) {
      return { ms: clampRetryAfterMs(diff), enforceManual: true };
    }
  }

  const problemRetryAfter = Number(errorOrResponse?.retryAfter);
  if (Number.isFinite(problemRetryAfter) && problemRetryAfter > 0) {
    return { ms: clampRetryAfterMs(problemRetryAfter * 1000), enforceManual: true };
  }

  if (effectiveStatus === 429) return { ms: RETRY_AFTER_FALLBACK_MS, enforceManual: true };
  if (effectiveStatus === 406) {
    console.warn('[AI HOT] API returned 406 compression_required; check network proxy Accept-Encoding handling');
    return { ms: TEMPORARY_FAILURE_BACKOFF_MS, enforceManual: false };
  }
  if (effectiveStatus >= 500 && effectiveStatus < 600) {
    const exponent = Math.min(4, Math.max(0, Number(failureCount) - 1 || 0));
    return {
      ms: Math.min(MAX_FAILURE_BACKOFF_MS, TEMPORARY_FAILURE_BACKOFF_MS * (2 ** exponent)),
      enforceManual: false
    };
  }
  return { ms: 0, enforceManual: false };
}

function getRetryAfterMs(errorOrResponse, status, failureCount = 1) {
  return getBackoffDetails(errorOrResponse, status, failureCount).ms;
}

async function applyPollBackoff(ms, enforceManual, status = 0, manualMs = 0) {
  if (!Number.isFinite(ms) || ms <= 0) {
    return { nextAllowedPollAt: '', enforceManual: false, manualBackoffUntil: '' };
  }
  const {
    nextAllowedPollAt: existingUntil = '',
    pollBackoffScope: existingScope = '',
    pollBackoffStatus: existingStatus = 0,
    manualBackoffUntil: existingManualUntil = ''
  } = await chrome.storage.local.get([
    'nextAllowedPollAt',
    'pollBackoffScope',
    'pollBackoffStatus',
    'manualBackoffUntil'
  ]);
  const now = Date.now();
  const existingMs = new Date(existingUntil || 0).getTime();
  const hasActiveBackoff = Number.isFinite(existingMs) && existingMs > now;
  const hasActiveAllLock = existingScope === 'all' && hasActiveBackoff;
  const existingManualMs = new Date(existingManualUntil || 0).getTime();
  const hasActiveManualCooldown = Number.isFinite(existingManualMs) && existingManualMs > now;
  const isWafStatus = status === 566 || status === 567;

  if (hasActiveAllLock && !enforceManual && !isWafStatus) {
    return { nextAllowedPollAt: existingUntil, enforceManual: false, manualBackoffUntil: '' };
  }

  if (enforceManual && hasActiveBackoff && !hasActiveAllLock && existingMs > now + ms) {
    const manualFloorMs = Math.max(hasActiveManualCooldown ? existingManualMs : 0, now + ms);
    const manualBackoffUntil = new Date(manualFloorMs).toISOString();
    await chrome.storage.local.set({
      nextAllowedPollAt: existingUntil,
      pollBackoffScope: 'auto',
      pollBackoffStatus: 0,
      manualBackoffUntil
    });
    return { nextAllowedPollAt: existingUntil, enforceManual: true, manualBackoffUntil };
  }

  const finalMs = hasActiveBackoff ? Math.max(existingMs, now + ms) : now + ms;
  const nextAllowedPollAt = new Date(finalMs).toISOString();
  let nextManualUntil = '';
  if (Number.isFinite(manualMs) && manualMs > 0) {
    const floorMs = Math.max(
      hasActiveManualCooldown ? existingManualMs : 0,
      hasActiveAllLock ? existingMs : 0,
      now + manualMs
    );
    nextManualUntil = new Date(floorMs).toISOString();
  } else if (hasActiveManualCooldown) {
    nextManualUntil = existingManualUntil;
  }

  const nextScope = enforceManual ? 'all' : 'auto';
  const nextStatus = isWafStatus
    ? status
    : (!enforceManual && nextManualUntil && (existingStatus === 566 || existingStatus === 567) ? existingStatus : 0);
  await chrome.storage.local.set({
    nextAllowedPollAt,
    pollBackoffScope: nextScope,
    pollBackoffStatus: nextStatus,
    manualBackoffUntil: nextManualUntil
  });
  return { nextAllowedPollAt, enforceManual, manualBackoffUntil: nextManualUntil };
}

async function recordBackoffWithoutFailCount(errorOrResponse, forceScope = '') {
  const status = typeof errorOrResponse === 'number'
    ? errorOrResponse
    : (errorOrResponse?.status || errorOrResponse?.response?.status || 0);
  const details = getBackoffDetails(errorOrResponse, status, 1);
  if (details.ms <= 0) return { nextAllowedPollAt: '', enforceManual: false, manualBackoffUntil: '' };
  const enforceManual = forceScope === 'all'
    ? true
    : forceScope === 'auto'
      ? false
      : details.enforceManual;
  return applyPollBackoff(details.ms, enforceManual, status, details.manualMs || 0);
}

async function recordApiFailure(errorOrResponse) {
  const status = typeof errorOrResponse === 'number'
    ? errorOrResponse
    : (errorOrResponse?.status || errorOrResponse?.response?.status || 0);
  const failureCount = await incrementFailCount();
  const { ms, enforceManual, manualMs = 0 } = getBackoffDetails(errorOrResponse, status, failureCount);
  return applyPollBackoff(ms, enforceManual, status, manualMs);
}

function getItemOpenUrl(item) {
  return item && (item.url || item.permalink || '');
}

function getSafeHttpsUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' ? parsed.href : '';
  } catch (_e) {
    return '';
  }
}

function getItemStateKey(item) {
  return item && (item.id || item.permalink || item.url || '');
}

function getItemAliases(itemOrKey) {
  if (!itemOrKey) return [];
  if (typeof itemOrKey === 'string') return [itemOrKey].filter(Boolean);
  return [getItemStateKey(itemOrKey), itemOrKey.id, itemOrKey.permalink, itemOrKey.url]
    .filter(Boolean)
    .filter((value, index, arr) => arr.indexOf(value) === index);
}

function getDiscoveredAtAliases(item) {
  if (!item) return [];
  return [
    item.id ? `id:${item.id}` : '',
    item.permalink ? `permalink:${item.permalink}` : '',
    item.url ? `url:${item.url}` : ''
  ].filter(Boolean);
}

function getLegacyDiscoveredAtFallback(item, discoveredAtByAlias, fallback) {
  const exactId = item?.id ? discoveredAtByAlias?.[`id:${item.id}`] : '';
  if (exactId && Number.isFinite(new Date(exactId).getTime())) return exactId;
  const aliasMatches = getDiscoveredAtAliases(item)
    .filter(alias => !alias.startsWith('id:'))
    .map(alias => discoveredAtByAlias?.[alias])
    .filter(value => value && Number.isFinite(new Date(value).getTime()));
  return aliasMatches.length === 1 ? aliasMatches[0] : fallback;
}

function getLastItemsPollAtForMode(data, mode) {
  const normalizedMode = normalizeFeedMode(mode);
  const byMode = asPlainObject(data?.lastItemsPollAtByMode);
  if (Object.prototype.hasOwnProperty.call(byMode, normalizedMode) && byMode[normalizedMode] === '') {
    return '';
  }
  if (data?.lastItemsPollMode === normalizedMode) {
    return typeof data.lastItemsPollAt === 'string' ? data.lastItemsPollAt : '';
  }
  if (Object.prototype.hasOwnProperty.call(byMode, normalizedMode)) {
    return typeof byMode[normalizedMode] === 'string' ? byMode[normalizedMode] : '';
  }
  if (data?.lastItemsPollMode) {
    return '';
  }
  return typeof data?.lastItemsPollAt === 'string' ? data.lastItemsPollAt : '';
}

function isSafetyItemsPollDue(lastItemsPollAt) {
  const last = new Date(lastItemsPollAt || 0).getTime();
  return !last || Date.now() - last >= ITEMS_SAFETY_POLL_MS;
}

function pruneManagedUrlMap(map, extraAllowedUrl = '') {
  const allowed = new Set([getApiUrl('selected'), getApiUrl('all')]);
  if (extraAllowedUrl) allowed.add(extraAllowedUrl);
  const result = {};
  const entries = Object.entries(asPlainObject(map));
  for (let i = 0; i < entries.length; i++) {
    const [key, value] = entries[i];
    if (allowed.has(key) || key.startsWith(`${API_SELECTED_CHANGES_BASE}?`)) {
      result[key] = value;
    }
  }
  // Keep at most 2 selected/changes keys to prevent unbounded growth across cursors.
  const changeKeys = Object.keys(result).filter(key => key.startsWith(`${API_SELECTED_CHANGES_BASE}?`));
  if (changeKeys.length > 2) {
    const keepKey = extraAllowedUrl && extraAllowedUrl.startsWith(`${API_SELECTED_CHANGES_BASE}?`) ? extraAllowedUrl : changeKeys[changeKeys.length - 1];
    changeKeys.forEach(key => { if (key !== keepKey) delete result[key]; });
  }
  return result;
}

async function saveFingerprintProbe(probe) {
  if (!probe) return;
  const data = {};
  if (probe.etagUrl) {
    const stored = await chrome.storage.local.get(['apiFingerprintEtags', 'apiFreshUntilByUrl']);
    const nextEtags = pruneManagedUrlMap(stored.apiFingerprintEtags, probe.etagUrl);
    if (probe.etag) nextEtags[probe.etagUrl] = probe.etag;
    else delete nextEtags[probe.etagUrl];
    data.apiFingerprintEtags = nextEtags;
    if (Number.isFinite(probe.freshUntil) && probe.freshUntil > Date.now()) {
      const nextFresh = pruneManagedUrlMap(stored.apiFreshUntilByUrl, probe.etagUrl);
      nextFresh[probe.etagUrl] = probe.freshUntil;
      data.apiFreshUntilByUrl = nextFresh;
    }
  }
  if (Object.keys(data).length > 0) await chrome.storage.local.set(data);
}

async function saveFreshUntil(url, freshUntil) {
  if (!url || !Number.isFinite(freshUntil) || freshUntil <= Date.now()) return;
  const stored = await chrome.storage.local.get('apiFreshUntilByUrl');
  const nextFresh = pruneManagedUrlMap(stored.apiFreshUntilByUrl, url);
  nextFresh[url] = freshUntil;
  await chrome.storage.local.set({ apiFreshUntilByUrl: nextFresh });
}

async function withRequestDeadline(url, options, handleResponse, timeoutMs = REQUEST_TIMEOUT_MS, externalSignal = null) {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timeoutId;
  let response;
  const effectiveTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : REQUEST_TIMEOUT_MS;
  let onExternalAbort = null;
  if (externalSignal && controller) {
    if (externalSignal.aborted) {
      controller.abort();
    } else if (typeof externalSignal.addEventListener === 'function') {
      onExternalAbort = () => controller.abort();
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const deadline = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      const error = new Error(`Request timed out after ${effectiveTimeoutMs}ms`);
      // Keep HTTP failure semantics even if decoding the error body stalls.
      if (response?.status >= 400) Object.assign(error, { response, status: response.status });
      reject(error);
      controller?.abort();
    }, effectiveTimeoutMs);
  });

  try {
    const fetchOpts = { ...(options || {}) };
    if (controller) fetchOpts.signal = controller.signal;
    const request = fetch(url, fetchOpts)
      .then(res => {
        response = res;
        return handleResponse(res);
      });
    return await Promise.race([request, deadline]);
  } finally {
    clearTimeout(timeoutId);
    if (externalSignal && onExternalAbort && typeof externalSignal.removeEventListener === 'function') {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function fetchItemsPageWithOptions(url, options, timeoutMs = REQUEST_TIMEOUT_MS, externalSignal = null) {
  const mergedOptions = {
    ...(options || {}),
    headers: {
      Accept: 'application/json',
      ...(options?.headers || {})
    }
  };
  return withRequestDeadline(url, mergedOptions, async res => {
    const maxAgeSeconds = parseCacheControlMaxAgeSeconds(res);
    const freshUntil = maxAgeSeconds > 0 ? Date.now() + maxAgeSeconds * 1000 : 0;
    if (!warnedDeprecation) {
      const etagHeader = getResponseHeader(res, 'ETag');
      const deprecation = getResponseHeader(res, 'Deprecation');
      const sunset = getResponseHeader(res, 'Sunset');
      const realDeprecation = deprecation && deprecation !== etagHeader ? deprecation : '';
      const realSunset = sunset && sunset !== etagHeader ? sunset : '';
      if (realDeprecation || realSunset) {
        warnedDeprecation = true;
        console.warn(`[AI HOT] API deprecation header detected: Deprecation=${realDeprecation} Sunset=${realSunset}`);
      }
    }
    if (res.status === 304) return { notModified: true, etag: getResponseHeader(res, 'ETag'), freshUntil, json: null };
    if (!res.ok) {
      let problem;
      try {
        problem = await res.json();
      } catch (_error) {
        // Edge failures can return HTML, an empty body, or malformed JSON.
      }
      const code = typeof problem?.code === 'string' ? problem.code.slice(0, 200) : '';
      const detail = typeof problem?.detail === 'string' ? problem.detail.slice(0, 2000) : '';
      const requestId = (typeof problem?.requestId === 'string' && problem.requestId
        ? problem.requestId : getResponseHeader(res, 'X-Request-Id')).slice(0, 200);
      const rawRetryAfter = Number(problem?.retryAfter);
      const retryAfter = Number.isFinite(rawRetryAfter) && rawRetryAfter > 0 ? rawRetryAfter : undefined;
      const message = `API returned ${res.status}${code ? ` (${code})` : ''}${requestId ? ` [requestId: ${requestId}]` : ''}`;
      throw Object.assign(new Error(message), {
        response: res,
        status: res.status,
        code,
        detail,
        requestId,
        ...(retryAfter !== undefined ? { retryAfter } : {})
      });
    }
    return { notModified: false, etag: getResponseHeader(res, 'ETag'), freshUntil, json: await res.json() };
  }, timeoutMs, externalSignal);
}

const fetchItemsPage = (url, timeoutMs, externalSignal) => fetchItemsPageWithOptions(url, undefined, timeoutMs, externalSignal);

function isHttpsUrl(value) {
  try {
    return new URL(value).protocol === 'https:';
  } catch (_e) {
    return false;
  }
}

function normalizeAttribution(attribution) {
  if (!attribution || typeof attribution !== 'object') return null;
  const name = typeof attribution.name === 'string' ? attribution.name : '';
  const url = typeof attribution.url === 'string' ? attribution.url : '';
  return name || url ? { name, url } : null;
}

function normalizeTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : '';
}

function normalizeV1Item(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  if (typeof item.id !== 'string' || !item.id || typeof item.title !== 'string' || !item.title) return null;
  if (!item.source || typeof item.source !== 'object' || typeof item.source.name !== 'string' || !item.source.name) return null;
  if (!item.links || typeof item.links !== 'object') return null;

  const original = typeof item.links.original === 'string' ? item.links.original : '';
  const permalink = typeof item.links.aihot === 'string' ? item.links.aihot : '';
  const url = isHttpsUrl(original) ? original : (isHttpsUrl(permalink) ? permalink : '');
  if (!url) return null;
  const indexedAt = normalizeTimestamp(item.indexedAt);
  const sourceDiscoveredAt = normalizeTimestamp(item.discoveredAt);
  const publishedAt = normalizeTimestamp(item.publishedAt);
  if (!publishedAt && !sourceDiscoveredAt && !indexedAt) return null;

  return {
    id: item.id,
    title: item.title,
    summary: typeof item.summary === 'string' ? item.summary : '',
    category: typeof item.category === 'string' ? item.category : '',
    score: item.score ?? null,
    publishedAt,
    indexedAt,
    sourceDiscoveredAt,
    selectedPresent: Object.prototype.hasOwnProperty.call(item, 'selected'),
    selected: item.selected === true,
    source: item.source.name,
    url,
    permalink,
    titleEn: typeof item.originalTitle === 'string' ? item.originalTitle : '',
    attribution: normalizeAttribution(item.attribution)
  };
}

function getV1Page(json) {
  if (!json || typeof json !== 'object' || Array.isArray(json) || !Array.isArray(json.items)) {
    throw new Error('Invalid API items response');
  }
  if (!json.page || typeof json.page !== 'object' || Array.isArray(json.page) || typeof json.page.hasMore !== 'boolean') {
    throw new Error('Invalid API page response');
  }
  if (json.schemaVersion !== undefined && Number(json.schemaVersion) !== 1 && !warnedSchemaVersion) {
    warnedSchemaVersion = true;
    console.warn(`[AI HOT] Unexpected API schemaVersion: ${json.schemaVersion}`);
  }
  const noticeMessage = typeof json.notice === 'string'
    ? json.notice
    : (json.notice && typeof json.notice === 'object' && typeof json.notice.message === 'string' ? json.notice.message : '');
  if (noticeMessage && !warnedDeprecation) {
    warnedDeprecation = true;
    console.warn(`[AI HOT] API notice: ${noticeMessage.slice(0, 300)}`);
  }

  const nextCursor = json.page.nextCursor;
  if (nextCursor !== null && nextCursor !== undefined && typeof nextCursor !== 'string') {
    throw new Error('Invalid API cursor');
  }
  if (typeof nextCursor === 'string' && nextCursor.length > MAX_CURSOR_LENGTH) {
    throw new Error('API cursor is too long');
  }
  if (json.page.hasMore && !nextCursor) throw new Error('Missing API cursor');

  return {
    items: json.items,
    hasMore: json.page.hasMore,
    nextCursor: nextCursor || '',
    schemaVersion: Number.isFinite(Number(json.schemaVersion)) ? Number(json.schemaVersion) : 0
  };
}

function hasCaughtUpToKnownIds(items, knownIds) {
  if (!knownIds || knownIds.size === 0 || !Array.isArray(items) || items.length === 0) return false;
  let newCount = 0;
  let trailingKnown = 0;
  for (let i = 0; i < items.length; i++) {
    const id = items[i]?.id;
    if (id && knownIds.has(id)) {
      trailingKnown++;
    } else {
      newCount++;
      trailingKnown = 0;
    }
  }
  return newCount === 0 || trailingKnown >= INCREMENTAL_CONSECUTIVE_KNOWN_STOP;
}

async function fetchItems({
  mode,
  cutoff = -Infinity,
  maxPages = getMaxPages(mode),
  baseUrl = '',
  supportsMonotonicOrder = false,
  bypassEtag = false,
  knownIds = null,
  incremental = false,
  totalBudgetMs = 0,
  signal = null
}) {
  const normalizedMode = normalizeFeedMode(mode);
  const allItems = [];
  let cursor = null;
  let truncated = false;
  let nextCursor = '';
  let skippedItems = 0;
  let etag = '';
  let freshUntil = 0;
  let schemaVersion = 0;
  let termination = 'page-bound';
  const seenCursors = new Set();
  const budgetDeadlineAt = Number.isFinite(totalBudgetMs) && totalBudgetMs > 0 ? Date.now() + totalBudgetMs : 0;

  for (let page = 0; page < maxPages; page++) {
    let pageTimeoutMs = REQUEST_TIMEOUT_MS;
    if (budgetDeadlineAt > 0) {
      const remaining = budgetDeadlineAt - Date.now();
      if (remaining <= 0) {
        if (allItems.length > 0) {
          const budgetErr = new Error(`Multi-page fetch budget (${totalBudgetMs}ms) exceeded`);
          budgetErr.partialItems = allItems;
          throw budgetErr;
        }
        throw new Error(`Multi-page fetch budget (${totalBudgetMs}ms) exceeded`);
      }
      pageTimeoutMs = Math.min(REQUEST_TIMEOUT_MS, remaining);
    }

    let url = baseUrl || getApiUrl(normalizedMode);
    if (cursor) url += `&cursor=${encodeURIComponent(cursor)}`;

    const storedEtags = page === 0 ? asPlainObject((await chrome.storage.local.get('apiFingerprintEtags')).apiFingerprintEtags) : {};
    const requestOptions = page === 0 && !bypassEtag && storedEtags[url]
      ? { headers: { 'If-None-Match': storedEtags[url] } }
      : undefined;
    let pageResult;
    try {
      pageResult = await fetchItemsPageWithOptions(url, requestOptions, pageTimeoutMs, signal);
    } catch (error) {
      if (page > 0 && allItems.length > 0 && error && typeof error === 'object') {
        error.partialItems = allItems;
      }
      throw error;
    }
    if (pageResult.notModified) {
      allItems.notModified = true;
      etag = pageResult.etag || storedEtags[url] || '';
      freshUntil = pageResult.freshUntil || 0;
      break;
    }
    if (page === 0) {
      etag = pageResult.etag || '';
      freshUntil = pageResult.freshUntil || 0;
    }
    const response = getV1Page(pageResult.json);
    if (page === 0) schemaVersion = response.schemaVersion || 0;
    const items = [];
    for (let i = 0; i < response.items.length; i++) {
      const normalized = normalizeV1Item(response.items[i]);
      if (normalized) items.push(normalized);
      else skippedItems++;
    }
    allItems.push(...items);

    if (!response.hasMore) {
      termination = 'complete';
      break;
    }
    if (incremental === true && hasCaughtUpToKnownIds(items, knownIds)) {
      termination = 'caught-up';
      truncated = false;
      nextCursor = '';
      break;
    }
    const oldest = items[items.length - 1];
    if (supportsMonotonicOrder === true && oldest && new Date(getNormalizedItemTime(oldest)).getTime() < cutoff) {
      termination = 'cutoff';
      truncated = true;
      nextCursor = response.nextCursor;
      break;
    }
    if (page === maxPages - 1) {
      truncated = true;
      nextCursor = response.nextCursor;
      break;
    }
    if (seenCursors.has(response.nextCursor)) throw new Error('Repeated API cursor');
    seenCursors.add(response.nextCursor);
    cursor = response.nextCursor;
  }

  allItems.truncated = truncated;
  allItems.nextCursor = nextCursor;
  allItems.skippedItems = skippedItems;
  allItems.termination = termination;
  allItems.etag = etag;
  allItems.freshUntil = freshUntil;
  allItems.schemaVersion = schemaVersion;
  return allItems;
}

async function fetchSelectedSnapshotCursor(signal = null) {
  try {
    const pageResult = await fetchItemsPageWithOptions(getSelectedSnapshotUrl(), undefined, REQUEST_TIMEOUT_MS, signal);
    const cursor = pageResult?.json?.cursor;
    if (typeof cursor === 'string' && cursor.length > 0 && cursor.length <= MAX_CURSOR_LENGTH) {
      return cursor;
    }
    return '';
  } catch (_e) {
    // Silent fallback to standard /api/v1/items?mode=selected when snapshot endpoint is unavailable.
    return '';
  }
}

async function fetchSelectedChanges({ cursor, totalBudgetMs = AUTO_POLL_BUDGET_MS, signal = null }) {
  const upsertById = new Map();
  const removedIdSet = new Set();
  let currentCursor = cursor;
  let etag = '';
  let etagUrl = '';
  let freshUntil = 0;
  let hasMore = false;
  let notModified = false;
  const seenCursors = new Set();
  if (currentCursor) seenCursors.add(currentCursor);
  const budgetDeadlineAt = Number.isFinite(totalBudgetMs) && totalBudgetMs > 0 ? Date.now() + totalBudgetMs : 0;

  for (let page = 0; page < SELECTED_CHANGES_MAX_PAGES && currentCursor; page++) {
    let pageTimeoutMs = REQUEST_TIMEOUT_MS;
    if (budgetDeadlineAt > 0) {
      const remaining = budgetDeadlineAt - Date.now();
      if (remaining <= 0) {
        hasMore = true;
        break;
      }
      pageTimeoutMs = Math.min(REQUEST_TIMEOUT_MS, remaining);
    }

    const url = getSelectedChangesUrl(currentCursor);
    const storedEtags = page === 0 ? asPlainObject((await chrome.storage.local.get('apiFingerprintEtags')).apiFingerprintEtags) : {};
    const requestOptions = page === 0 && storedEtags[url]
      ? { headers: { 'If-None-Match': storedEtags[url] } }
      : undefined;

    let pageResult;
    try {
      pageResult = await fetchItemsPageWithOptions(url, requestOptions, pageTimeoutMs, signal);
    } catch (error) {
      if (error?.status === 409) {
        return { snapshotRequired: true, notModified: false, upserts: [], removedIds: [], nextCursor: '', hasMore: false };
      }
      throw error;
    }

    if (pageResult.notModified) {
      notModified = true;
      etag = pageResult.etag || storedEtags[url] || '';
      etagUrl = url;
      freshUntil = pageResult.freshUntil || 0;
      break;
    }

    const json = pageResult.json;
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      throw new Error('Invalid selected changes response');
    }
    const rawChanges = Array.isArray(json.changes) ? json.changes
      : (Array.isArray(json.events) ? json.events : null);
    if (!rawChanges) {
      throw new Error('Invalid selected changes list');
    }

    if (page === 0) {
      etag = pageResult.etag || '';
      etagUrl = url;
      freshUntil = pageResult.freshUntil || 0;
    }

    // Preserve event order per id: later ops supersede earlier ops within the same batch.
    for (let i = 0; i < rawChanges.length; i++) {
      const change = rawChanges[i];
      if (!change || typeof change !== 'object') continue;
      if (change.op === 'remove') {
        const removeId = typeof change.id === 'string' && change.id
          ? change.id
          : (typeof change.itemId === 'string' && change.itemId
            ? change.itemId
            : (typeof change.item?.id === 'string' ? change.item.id : ''));
        if (removeId) {
          upsertById.delete(removeId);
          removedIdSet.add(removeId);
        }
      } else if (change.op === 'upsert') {
        const normalized = normalizeV1Item(change.item || change);
        if (normalized) {
          normalized.selected = true;
          normalized.selectedPresent = true;
          removedIdSet.delete(normalized.id);
          upsertById.set(normalized.id, normalized);
        }
      }
    }

    const next = typeof json.nextCursor === 'string' && json.nextCursor
      ? json.nextCursor
      : (typeof json.page?.nextCursor === 'string' && json.page.nextCursor
        ? json.page.nextCursor
        : (typeof json.cursor === 'string' && json.cursor ? json.cursor : currentCursor));
    const pageHasMore = typeof json.hasMore === 'boolean'
      ? json.hasMore
      : (typeof json.page?.hasMore === 'boolean' ? json.page.hasMore : false);

    if (!pageHasMore) {
      currentCursor = next;
      hasMore = false;
      break;
    }
    if (seenCursors.has(next)) {
      throw new Error('Repeated selected changes cursor');
    }
    seenCursors.add(next);
    currentCursor = next;
    if (page === SELECTED_CHANGES_MAX_PAGES - 1) {
      hasMore = true;
      break;
    }
  }

  return {
    snapshotRequired: false,
    notModified,
    upserts: Array.from(upsertById.values()),
    removedIds: Array.from(removedIdSet),
    nextCursor: currentCursor,
    hasMore,
    etag,
    etagUrl,
    freshUntil
  };
}

function isCompleteSelectedSnapshot(items, mode, supportsConsistentSnapshot = SUPPORTS_CONSISTENT_SELECTED_SNAPSHOT) {
  return supportsConsistentSnapshot === true &&
    normalizeFeedMode(mode) === 'selected' &&
    items?.termination === 'complete' &&
    Number(items?.skippedItems || 0) === 0 &&
    items?.truncated !== true;
}

function getActiveWatchMatchIds(historyItem, watchRulesOrSet) {
  if (!historyItem || !historyItem.watchMatched || !Array.isArray(historyItem.watchRuleIds) || historyItem.watchRuleIds.length === 0) {
    return [];
  }
  const activeRuleIds = watchRulesOrSet instanceof Set
    ? watchRulesOrSet
    : getActiveWatchRuleIdSet(watchRulesOrSet);
  return historyItem.watchRuleIds.filter(ruleId => activeRuleIds.has(String(ruleId)));
}

function getNextWatchNotifyAt(firstMatchedAt, notifyCount, referenceNow) {
  const first = new Date(firstMatchedAt).getTime();
  if (!first) return '';
  if (notifyCount < WATCH_REMINDER_DELAYS.length) {
    return new Date(first + WATCH_REMINDER_DELAYS[notifyCount]).toISOString();
  }
  return '';
}

function isWatchViewed(state) {
  return Boolean(state && state.viewedAt);
}

function buildWatchStateForItem(existingState, item, ruleIds, now) {
  const current = asPlainObject(existingState);
  const firstMatchedAt = current.firstMatchedAt || now;
  const notifyCount = Number(current.notifyCount || 0);
  return {
    ruleIds: Array.from(new Set([...asArray(current.ruleIds), ...ruleIds])),
    firstMatchedAt,
    lastNotifiedAt: current.lastNotifiedAt || '',
    notifyCount,
    nextNotifyAt: current.nextNotifyAt || getNextWatchNotifyAt(firstMatchedAt, notifyCount, now),
    viewedAt: current.viewedAt || ''
  };
}

function shouldNotifyWatchState(state, nowMs) {
  if (!state || typeof state !== 'object' || isWatchViewed(state)) return false;
  // Items first matched outside the display window are tagged silently.
  if (state.suppressedAt) return false;
  // Stored states from the old 8h/24h schedule may still carry a future nextNotifyAt.
  if (Number(state.notifyCount || 0) >= WATCH_REMINDER_DELAYS.length) return false;
  const nextNotifyAt = Object.prototype.hasOwnProperty.call(state, 'nextNotifyAt') ? state.nextNotifyAt : state.firstMatchedAt;
  const next = new Date(nextNotifyAt || 0).getTime();
  return next > 0 && next <= nowMs;
}

function advanceWatchNotifyState(state, now) {
  const notifyCount = Number(state.notifyCount || 0) + 1;
  return {
    ...state,
    lastNotifiedAt: now,
    notifyCount,
    nextNotifyAt: getNextWatchNotifyAt(state.firstMatchedAt || now, notifyCount, now)
  };
}

function getWatchNotificationTitle(item) {
  return `特关：${getWatchAuthorLabel(item.source) || '特关'}`;
}

function pruneNotificationMetaMap(rawMap, nowMs = Date.now()) {
  const source = asPlainObject(rawMap);
  const cutoff = nowMs - NOTIFICATION_META_TTL_MS;
  const entries = Object.entries(source).filter(([, entry]) => {
    if (!entry || typeof entry !== 'object') return false;
    const createdAt = Number(entry.createdAt || 0);
    return !createdAt || createdAt >= cutoff;
  });
  if (entries.length > NOTIFICATION_META_MAX_ENTRIES) {
    entries.sort((a, b) => Number(a[1].createdAt || 0) - Number(b[1].createdAt || 0));
    entries.splice(0, entries.length - NOTIFICATION_META_MAX_ENTRIES);
  }
  return Object.fromEntries(entries);
}

async function rememberNotificationMeta(id, url, stateKey = '') {
  if (!url && !stateKey) return;
  const stored = await chrome.storage.local.get('notificationMetaMap');
  const nowMs = Date.now();
  const nextMap = pruneNotificationMetaMap(stored.notificationMetaMap, nowMs);
  nextMap[id] = {
    url: url || '',
    stateKey: stateKey || '',
    createdAt: nowMs
  };
  const keys = Object.keys(nextMap);
  if (keys.length > NOTIFICATION_META_MAX_ENTRIES) {
    delete nextMap[keys[0]];
  }
  await chrome.storage.local.set({ notificationMetaMap: nextMap });
}

async function forgetNotificationUrl(id) {
  const stored = await chrome.storage.local.get(['notificationMetaMap', 'notificationUrlMap', 'notificationStateKeyMap']);
  const metaMap = asPlainObject(stored.notificationMetaMap);
  const urlMap = asPlainObject(stored.notificationUrlMap);
  const stateKeyMap = asPlainObject(stored.notificationStateKeyMap);
  const hasMeta = Object.prototype.hasOwnProperty.call(metaMap, id);
  const hasLegacyUrl = Object.prototype.hasOwnProperty.call(urlMap, id);
  const hasLegacyKey = Object.prototype.hasOwnProperty.call(stateKeyMap, id);
  if (!hasMeta && !hasLegacyUrl && !hasLegacyKey) return;
  const updates = {};
  if (hasMeta) {
    const nextMeta = { ...metaMap };
    delete nextMeta[id];
    updates.notificationMetaMap = nextMeta;
  }
  if (hasLegacyUrl) {
    const nextUrl = { ...urlMap };
    delete nextUrl[id];
    updates.notificationUrlMap = nextUrl;
  }
  if (hasLegacyKey) {
    const nextStateKey = { ...stateKeyMap };
    delete nextStateKey[id];
    updates.notificationStateKeyMap = nextStateKey;
  }
  await chrome.storage.local.set(updates);
}

function getNotificationId(prefix) {
  notificationCounter = (notificationCounter + 1) % Number.MAX_SAFE_INTEGER;
  const randomPart = globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${notificationCounter}`;
  return `${prefix}-${randomPart}`;
}

async function createNotification(id, options, url, stateKey = '') {
  try {
    await rememberNotificationMeta(id, url, stateKey);
    await chrome.notifications.create(id, options);
  } catch (e) {
    await forgetNotificationUrl(id).catch(() => {});
    throw e;
  }
}

async function flushPendingNotifications(cycle = { sent: 0 }) {
  const { pendingNotifications = [] } = await chrome.storage.local.get('pendingNotifications');
  if (!Array.isArray(pendingNotifications) || pendingNotifications.length === 0) return;
  const queue = pendingNotifications.slice();

  while (queue.length > 0 && cycle.sent < MAX_PENDING_NOTIFICATIONS_PER_POLL) {
    const pending = queue[0];
    try {
      await createNotification(pending.id, pending.options, pending.url, pending.stateKey || '');
      queue.shift();
      await chrome.storage.local.set({ pendingNotifications: queue });
      cycle.sent++;
    } catch (e) {
      console.warn('[AI HOT] pending notification delivery failed:', e);
      return;
    }
  }
}

async function enqueueNotification(id, options, url, count, cycle, stateKey = '') {
  const { pendingNotifications = [] } = await chrome.storage.local.get('pendingNotifications');
  const next = Array.isArray(pendingNotifications) ? [...pendingNotifications] : [];
  const pending = { id, options, url, count, ...(stateKey ? { stateKey } : {}) };
  if (next.length < MAX_PENDING_NOTIFICATIONS) {
    next.push(pending);
  } else {
    const summary = next[next.length - 1];
    summary.count = Number(summary.count || 1) + count;
    summary.options = {
      ...summary.options,
      title: `AI HOT 有 ${summary.count} 条新内容`,
      message: options.message,
      contextMessage: options.contextMessage
    };
    summary.url = url;
    if (stateKey) summary.stateKey = stateKey;
  }
  await chrome.storage.local.set({ pendingNotifications: next });
  await flushPendingNotifications(cycle);
}

function findWatchState(watchNotifyState, item) {
  const map = asPlainObject(watchNotifyState);
  if (item && typeof item === 'object') {
    if (item.id && map[item.id]) return { key: item.id, state: map[item.id] };
    if (item.permalink && map[item.permalink]) return { key: item.permalink, state: map[item.permalink] };
    if (item.url && map[item.url]) return { key: item.url, state: map[item.url] };
    return { key: getItemStateKey(item), state: null };
  }
  const aliases = getItemAliases(item);
  const key = aliases.find(alias => map[alias]);
  return {
    key: key || getItemStateKey(item),
    state: key ? map[key] : null
  };
}

async function persistWatchNotificationProgress(committed, watchNotifyState, lastItems = committed.lastItems) {
  const fastPayload = { watchNotifyState: { ...watchNotifyState } };
  try {
    await chrome.storage.local.set(fastPayload);
    return { ...committed, watchNotifyState: fastPayload.watchNotifyState };
  } catch (e) {
    if (isQuotaStorageError(e)) {
      // Quota recovery trims history to make room and drops watch state for removed items.
      const trimmedHistory = asArray(committed.history).length > 1
        ? asArray(committed.history).slice(0, Math.max(1, Math.floor(asArray(committed.history).length / 2)))
        : asArray(committed.history);
      const saved = await persistCanonicalState({
        history: trimmedHistory,
        readIds: asArray(committed.readIds),
        watchNotifyState,
        previousHistoryRevision: committed.historyRevision,
        ...(lastItems ? { lastItems: asArray(lastItems).slice(0, 5) } : {})
      });
      Object.keys(watchNotifyState).forEach(key => { delete watchNotifyState[key]; });
      Object.assign(watchNotifyState, saved.watchNotifyState);
      return saved;
    }
    // Retry transient non-quota write once without sending the notification again.
    await chrome.storage.local.set(fastPayload);
    return { ...committed, watchNotifyState: fastPayload.watchNotifyState };
  }
}

async function sendWatchNotifications(items, watchNotifyState, now, limit, persistProgress, cycle = { attempted: new Set(), sent: 0 }) {
  if (!Number.isFinite(limit) || limit <= 0) return [];
  const nowMs = new Date(now).getTime();
  const dueItems = items
    .filter(item => !cycle.attempted.has(getItemStateKey(item)) && shouldNotifyWatchState(findWatchState(watchNotifyState, item).state, nowMs))
    .sort((a, b) => getItemTime(b) - getItemTime(a))
    .slice(0, Math.min(Math.floor(limit), getCycleWatchNotificationBudget(cycle.sent)));
  const notified = [];

  for (let index = 0; index < dueItems.length; index++) {
    const item = dueItems[index];
    const { key, state } = findWatchState(watchNotifyState, item);
    if (!shouldNotifyWatchState(state, nowMs)) continue;
    cycle.attempted.add(getItemStateKey(item));
    try {
      await createNotification(getNotificationId('aihot-watch'), {
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: getWatchNotificationTitle(item),
        message: item.title,
        contextMessage: item.source || ''
      }, getItemOpenUrl(item), key);
    } catch (e) {
      console.warn('[AI HOT] watch notification failed:', e);
      continue;
    }
    cycle.sent++;
    notified.push(item);
    watchNotifyState[key] = advanceWatchNotifyState(state, now);
    await runPostCommitSideEffect('watch notification progress', () => persistProgress(notified));
  }

  return notified;
}

async function markWatchViewed(urls, options = {}) {
  const list = Array.isArray(urls) ? urls : [urls];
  const filtered = [...new Set(list.flatMap(getItemAliases).filter(Boolean))];
  if (filtered.length === 0) return;
  const stored = await chrome.storage.local.get('watchNotifyState');
  const watchNotifyState = { ...asPlainObject(stored.watchNotifyState) };
  const now = new Date().toISOString();
  let changed = false;
  for (let i = 0; i < filtered.length; i++) {
    const alias = filtered[i];
    const current = watchNotifyState[alias];
    if (current && typeof current === 'object' && !current.viewedAt) {
      watchNotifyState[alias] = { ...current, viewedAt: now };
      changed = true;
    }
  }
  if (changed) {
    await chrome.storage.local.set({ watchNotifyState });
  }
  if (options.skipBadge !== true) await runPostCommitSideEffect('watch viewed badge update', updateBadge);
}

async function markItemsRead(ids, options = {}) {
  const aliases = [...new Set((Array.isArray(ids) ? ids : [ids]).flatMap(getItemAliases).filter(Boolean))];
  const stored = await chrome.storage.local.get(['readIds', 'historyRevision', 'watchNotifyState']);
  const readIds = asArray(stored.readIds);
  const merged = [...new Set([...readIds, ...aliases])];
  let bounded;
  if (merged.length <= 100) {
    bounded = merged.filter(value => typeof value === 'string');
  } else if (
    cachedHistoryAliases &&
    Number.isInteger(stored.historyRevision) &&
    cachedHistoryAliases.revision === stored.historyRevision
  ) {
    bounded = retainReadIdsForHistory(merged, null, true, cachedHistoryAliases.aliases);
  } else {
    const { history = [] } = await chrome.storage.local.get('history');
    const safeHistory = asArray(history);
    const aliasSet = buildHistoryAliasSet(safeHistory);
    if (Number.isInteger(stored.historyRevision)) {
      cachedHistoryAliases = { revision: stored.historyRevision, aliases: aliasSet };
    }
    bounded = retainReadIdsForHistory(merged, safeHistory, true, aliasSet);
  }

  const updates = { readIds: bounded };
  const watchNotifyState = asPlainObject(stored.watchNotifyState);
  let watchChanged = false;
  let nextWatchNotifyState = null;
  if (aliases.length > 0 && Object.keys(watchNotifyState).length > 0) {
    const now = new Date().toISOString();
    for (let i = 0; i < aliases.length; i++) {
      const alias = aliases[i];
      const current = watchNotifyState[alias];
      if (current && typeof current === 'object' && !current.viewedAt) {
        if (!nextWatchNotifyState) nextWatchNotifyState = { ...watchNotifyState };
        nextWatchNotifyState[alias] = { ...current, viewedAt: now };
        watchChanged = true;
      }
    }
  }
  if (watchChanged && nextWatchNotifyState) {
    updates.watchNotifyState = nextWatchNotifyState;
  }

  await chrome.storage.local.set(updates);
  if (options.skipBadge !== true) await runPostCommitSideEffect('mark-read badge update', updateBadge);
  return bounded;
}

// 只看特关时的「全部已读」：只标记当前可见、点击前已有的特关未读条目，不推进全局 readAllBefore，
// 被过滤掉的普通条目保持原未读状态。可见口径与 updateBadgeInternal 一致。
async function markWatchItemsReadBefore(candidate) {
  const candidateTime = new Date(candidate).getTime();
  const data = await chrome.storage.local.get(['history', 'readIds', 'readAllBefore', 'readAllBeforeByMode', 'historyDays', 'feedMode', 'watchRules', 'watchNotifyState']);
  const history = asArray(data.history);
  const readIds = asArray(data.readIds);
  const historyDays = data.historyDays ?? DEFAULT_HISTORY_DAYS;
  const feedMode = data.feedMode;
  const watchRules = asArray(data.watchRules);
  const readIdSet = new Set(readIds);
  const readAllBefore = getReadAllBefore(data);
  const readAllBeforeTime = readAllBefore ? Date.parse(readAllBefore) : 0;
  const cutoff = Date.now() - normalizeHistoryDays(historyDays) * 24 * 60 * 60 * 1000;
  const activeWatchRuleIds = getActiveWatchRuleIdSet(normalizeWatchRuleList(watchRules));
  const targets = projectHistory(history, feedMode).filter(item => {
    if (!isWithinDisplayWindow(item, cutoff) || !hasActiveWatchMatch(item, activeWatchRuleIds)) return false;
    const referenceTime = getUnreadReferenceTime(item);
    // 点击之后才到达的条目不在用户确认范围内。
    if (referenceTime > candidateTime) return false;
    if (hasAnyReadAlias(item, readIdSet)) return false;
    return !(readAllBeforeTime && referenceTime <= readAllBeforeTime);
  });
  if (targets.length === 0) return 0;

  const aliases = [...new Set(targets.flatMap(getItemAliases))];
  const watchNotifyState = { ...asPlainObject(data.watchNotifyState) };
  for (let i = 0; i < aliases.length; i++) {
    const alias = aliases[i];
    if (watchNotifyState[alias] && typeof watchNotifyState[alias] === 'object') {
      watchNotifyState[alias] = { ...watchNotifyState[alias], viewedAt: watchNotifyState[alias].viewedAt || candidate };
    }
  }
  // 已读与特关已查看同次写入，避免只成功一半。
  await chrome.storage.local.set({
    readIds: retainReadIdsForHistory([...new Set([...readIds, ...aliases])], history),
    watchNotifyState
  });
  return targets.length;
}

async function openItem(urlValue, ids) {
  const url = getSafeHttpsUrl(urlValue);
  if (!url) return { ok: false, reason: 'unsafe-url' };
  try {
    await chrome.tabs.create({ url });
  } catch (_e) {
    return { ok: false, reason: 'tab-create-failed' };
  }

  const aliases = [...new Set([...(Array.isArray(ids) ? ids : [ids]), url].flatMap(getItemAliases).filter(Boolean))];
  try {
    await runMigratedStateMutation(async () => {
      await markItemsRead(aliases, { skipBadge: true });
      await runPostCommitSideEffect('open-item badge update', updateBadge);
    });
    return { ok: true, opened: true, readCommitted: true };
  } catch (error) {
    return { ok: true, opened: true, readCommitted: false, error: error.message || 'read persistence failed' };
  }
}

function retagHistoryForWatchRules(history, watchNotifyState, watchRules, now) {
  const nextWatchNotifyState = { ...asPlainObject(watchNotifyState) };
  const compiledRules = compileWatchRules(watchRules);
  let changed = false;
  const nextHistory = asArray(history).map(item => {
    if (!item || typeof item !== 'object') return item;
    const ruleIds = compiledRules.match(item).map(rule => rule.id);
    if (ruleIds.length === 0) {
      if (!item.watchMatched && !Object.prototype.hasOwnProperty.call(item, 'watchRuleIds')) return item;
      // No longer matched: drop the tag and any pending notice for this item.
      const { watchMatched, watchRuleIds, watchMatchedAt, ...rest } = item;
      getItemAliases(item).forEach(alias => { delete nextWatchNotifyState[alias]; });
      changed = true;
      return rest;
    }
    const previous = Array.isArray(item.watchRuleIds) ? item.watchRuleIds : [];
    if (item.watchMatched === true && previous.length === ruleIds.length && ruleIds.every(id => previous.includes(id))) return item;
    const { key, state } = findWatchState(nextWatchNotifyState, item);
    if (state) nextWatchNotifyState[key] = { ...state, ruleIds };
    changed = true;
    // Cached items matched by a rule edit are tagged and pinned, but never notified.
    return { ...item, watchMatched: true, watchRuleIds: ruleIds, watchMatchedAt: item.watchMatched === true && item.watchMatchedAt ? item.watchMatchedAt : now };
  });
  return { history: nextHistory, watchNotifyState: nextWatchNotifyState, changed };
}

async function saveWatchRules(rules) {
  const stored = await chrome.storage.local.get(['watchRules', 'history', 'historyRevision', 'readIds', 'watchNotifyState']);
  const storedWatchRules = asArray(stored.watchRules);
  const history = asArray(stored.history);
  const readIds = asArray(stored.readIds);
  const watchNotifyState = asPlainObject(stored.watchNotifyState);
  const watchRules = normalizeWatchRuleList(Array.isArray(rules) ? rules : storedWatchRules);
  const retagged = retagHistoryForWatchRules(history, watchNotifyState, watchRules, new Date().toISOString());
  if (retagged.changed) {
    // Reordering or toggling rules usually leaves tags unchanged; only rewrite history when needed,
    // and keep the rewrite inside the shared storage budget.
    await persistCanonicalState({
      watchRules,
      history: retagged.history,
      readIds,
      watchNotifyState: retagged.watchNotifyState,
      retainUnmatchedWatchState: true,
      previousHistoryRevision: stored.historyRevision
    });
  } else {
    await chrome.storage.local.set({ watchRules });
  }
  await runPostCommitSideEffect('watch rules badge update', updateBadge);
  return watchRules;
}

async function assertNotInBackoff() {
  const {
    nextAllowedPollAt = '',
    pollBackoffScope = '',
    pollBackoffStatus = 0,
    manualBackoffUntil = ''
  } = await chrome.storage.local.get([
    'nextAllowedPollAt',
    'pollBackoffScope',
    'pollBackoffStatus',
    'manualBackoffUntil'
  ]);
  const now = Date.now();
  const allLockMs = pollBackoffScope === 'all' && nextAllowedPollAt ? new Date(nextAllowedPollAt).getTime() : 0;
  const manualMs = manualBackoffUntil ? new Date(manualBackoffUntil).getTime() : 0;
  const effectiveMs = Math.max(
    Number.isFinite(allLockMs) && allLockMs > now ? allLockMs : 0,
    Number.isFinite(manualMs) && manualMs > now ? manualMs : 0
  );
  if (effectiveMs > now) {
    const untilIso = effectiveMs === allLockMs ? nextAllowedPollAt : manualBackoffUntil;
    const extra = { backoff: true, nextAllowedPollAt: untilIso };
    if (pollBackoffStatus === 566 || pollBackoffStatus === 567) extra.status = pollBackoffStatus;
    throw Object.assign(new Error(`polling paused until ${untilIso}`), extra);
  }
}

async function commitSuccessfulItemsPoll(data = {}) {
  const { now: providedNow, mode: providedMode, ...rest } = data;
  const now = providedNow || new Date().toISOString();
  const updates = {
    ...rest,
    lastCheck: now,
    lastItemsPollAt: now,
    failCount: 0,
    nextAllowedPollAt: '',
    manualBackoffUntil: '',
    pollBackoffScope: '',
    pollBackoffStatus: 0
  };
  if (providedMode) {
    const normalizedMode = normalizeFeedMode(providedMode);
    const stored = await chrome.storage.local.get('lastItemsPollAtByMode');
    const byMode = { ...asPlainObject(stored.lastItemsPollAtByMode), [normalizedMode]: now };
    updates.lastItemsPollMode = normalizedMode;
    updates.lastItemsPollAtByMode = byMode;
    if (normalizedMode === 'all') {
      updates.allFullScanCooldownUntil = '';
    }
  }
  await chrome.storage.local.set(updates);
}

function earliestIso(values) {
  return (values || [])
    .filter(value => value && Number.isFinite(new Date(value).getTime()))
    .sort((a, b) => new Date(a) - new Date(b))[0] || '';
}

function latestIso(values) {
  return (values || [])
    .filter(value => value && Number.isFinite(new Date(value).getTime()))
    .sort((a, b) => new Date(b) - new Date(a))[0] || '';
}

function mergeCanonicalItem(existing, incoming, { mode, discoveredAt }) {
  const knownDiscovery = earliestIso([existing?.discoveredAt, incoming.discoveredAt]) || discoveredAt;
  const selected = normalizeFeedMode(mode) === 'selected'
    ? true
    : incoming.selectedPresent ? incoming.selected === true : existing?.selected === true;
  const { selectedPresent, ...serverFields } = incoming;
  return { ...existing, ...serverFields, discoveredAt: knownDiscovery, selected };
}

function mergeWatchStates(states, item, watchRulesOrCompiled, precomputedMatches = null) {
  const valid = (states || []).filter(state => state && typeof state === 'object');
  if (valid.length === 0) return null;
  const firstMatchedAt = earliestIso(valid.map(state => state.firstMatchedAt));
  const viewedAt = earliestIso(valid.map(state => state.viewedAt));
  const notifyCount = Math.max(0, ...valid.map(state => Number(state.notifyCount || 0)));
  const lastNotifiedAt = latestIso(valid.map(state => state.lastNotifiedAt));
  const suppressedAt = earliestIso(valid.map(state => state.suppressedAt));
  const matches = Array.isArray(precomputedMatches)
    ? precomputedMatches
    : (watchRulesOrCompiled && typeof watchRulesOrCompiled.match === 'function'
      ? watchRulesOrCompiled.match(item)
      : matchWatchRules(item, watchRulesOrCompiled));
  return {
    ruleIds: matches.map(rule => rule.id),
    firstMatchedAt,
    viewedAt,
    notifyCount,
    lastNotifiedAt,
    ...(suppressedAt ? { suppressedAt } : {}),
    nextNotifyAt: viewedAt || suppressedAt ? '' : getNextWatchNotifyAt(firstMatchedAt, notifyCount, lastNotifiedAt)
  };
}

function coalesceApiItems(items) {
  const coalesced = [];
  const indexById = new Map();
  const list = asArray(items);
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (item?.id && indexById.has(item.id)) {
      coalesced[indexById.get(item.id)] = item;
      continue;
    }
    if (item?.id) indexById.set(item.id, coalesced.length);
    coalesced.push(item);
  }
  return coalesced;
}

function collectUniqueItemAliases(item, out) {
  if (!item || typeof item !== 'object') return;
  const key = item.id || item.permalink || item.url || '';
  if (key) out.add(key);
  if (item.id) out.add(item.id);
  if (item.permalink) out.add(item.permalink);
  if (item.url) out.add(item.url);
}

function upsertCanonicalItems(state, items, options = {}) {
  const mode = normalizeFeedMode(options.mode);
  const discoveredAt = options.discoveredAt || new Date().toISOString();
  const matchedAt = options.matchedAt || (typeof discoveredAt === 'string' ? discoveredAt : new Date().toISOString());
  const historyDays = normalizeHistoryDays(options.historyDays);
  const displayCutoff = Date.now() - historyDays * 24 * 60 * 60 * 1000;
  const rawHistory = asArray(state.history);
  const history = [];
  for (let i = 0; i < rawHistory.length; i++) {
    if (rawHistory[i] && typeof rawHistory[i] === 'object') history.push(rawHistory[i]);
  }
  const readIds = new Set(asArray(state.readIds));
  const watchRules = asArray(state.watchRules);
  const compiledWatchRules = compileWatchRules(watchRules);
  const watchNotifyState = { ...asPlainObject(state.watchNotifyState) };
  const discoveredAtByAlias = options.discoveredAtByAlias || null;
  const inserted = [];
  const updated = [];
  const newlyMatched = [];
  const insertedIndexByKey = new Map();
  const returnedCanonicalByKey = new Map();

  // Build O(1) lookup indexes once before merging incoming items (O(N) instead of O(K*N)).
  const indexById = new Map();
  const indexesByIdentityAlias = new Map();
  const aliasCount = new Map();

  const addIndexEntry = (index, entry) => {
    if (!entry || typeof entry !== 'object') return;
    if (entry.id && !indexById.has(entry.id)) {
      indexById.set(entry.id, index);
    }
    const perm = entry.permalink;
    const url = entry.url;
    if (perm) {
      let set = indexesByIdentityAlias.get(perm);
      if (!set) { set = new Set(); indexesByIdentityAlias.set(perm, set); }
      set.add(index);
    }
    if (url && url !== perm) {
      let set = indexesByIdentityAlias.get(url);
      if (!set) { set = new Set(); indexesByIdentityAlias.set(url, set); }
      set.add(index);
    }
    const uniqueAliases = new Set();
    collectUniqueItemAliases(entry, uniqueAliases);
    uniqueAliases.forEach(alias => {
      aliasCount.set(alias, (aliasCount.get(alias) || 0) + 1);
    });
  };

  const removeIndexEntry = (index, entry) => {
    if (!entry || typeof entry !== 'object') return;
    if (entry.id && indexById.get(entry.id) === index) {
      indexById.delete(entry.id);
    }
    const perm = entry.permalink;
    const url = entry.url;
    if (perm) {
      const set = indexesByIdentityAlias.get(perm);
      if (set) {
        set.delete(index);
        if (set.size === 0) indexesByIdentityAlias.delete(perm);
      }
    }
    if (url && url !== perm) {
      const set = indexesByIdentityAlias.get(url);
      if (set) {
        set.delete(index);
        if (set.size === 0) indexesByIdentityAlias.delete(url);
      }
    }
    const uniqueAliases = new Set();
    collectUniqueItemAliases(entry, uniqueAliases);
    uniqueAliases.forEach(alias => {
      const next = (aliasCount.get(alias) || 0) - 1;
      if (next <= 0) aliasCount.delete(alias);
      else aliasCount.set(alias, next);
    });
  };

  for (let i = 0; i < history.length; i++) {
    addIndexEntry(i, history[i]);
  }

  const findCanonicalMatchIndexed = item => {
    const exactIndex = item.id && indexById.has(item.id) ? indexById.get(item.id) : -1;
    const candidateIndexes = new Set();
    if (item.permalink) {
      const set = indexesByIdentityAlias.get(item.permalink);
      if (set) set.forEach(idx => candidateIndexes.add(idx));
    }
    if (item.url) {
      const set = indexesByIdentityAlias.get(item.url);
      if (set) set.forEach(idx => candidateIndexes.add(idx));
    }

    if (exactIndex >= 0) {
      let conflictingId = false;
      const legacyCandidates = [];
      candidateIndexes.forEach(idx => {
        if (idx === exactIndex) return;
        const candidate = history[idx];
        if (!candidate) return;
        if (candidate.id) conflictingId = true;
        else legacyCandidates.push(idx);
      });
      return {
        index: exactIndex,
        legacyIndexes: !conflictingId && legacyCandidates.length === 1 ? legacyCandidates : []
      };
    }

    if (candidateIndexes.size === 1) {
      let onlyIndex = -1;
      candidateIndexes.forEach(idx => { onlyIndex = idx; });
      if (onlyIndex >= 0 && history[onlyIndex] && !history[onlyIndex].id) {
        return { index: onlyIndex, legacyIndexes: [] };
      }
    }
    return { index: -1, legacyIndexes: [] };
  };

  const getSafeCanonicalAliasesIndexed = (canonicalIndexes, canonical) => {
    const aliases = new Set();
    const absorbedCounts = new Map();
    if (canonical?.id) aliases.add(canonical.id);
    collectUniqueItemAliases(canonical, aliases);
    for (let i = 0; i < canonicalIndexes.length; i++) {
      const entry = history[canonicalIndexes[i]];
      if (!entry) continue;
      const entryAliases = new Set();
      collectUniqueItemAliases(entry, entryAliases);
      entryAliases.forEach(alias => {
        aliases.add(alias);
        absorbedCounts.set(alias, (absorbedCounts.get(alias) || 0) + 1);
      });
    }
    const safe = [];
    aliases.forEach(alias => {
      if (alias === canonical?.id) {
        safe.push(alias);
      } else if ((aliasCount.get(alias) || 0) <= (absorbedCounts.get(alias) || 0)) {
        safe.push(alias);
      }
    });
    return safe;
  };

  const coalesced = coalesceApiItems(items);
  for (let idx = 0; idx < coalesced.length; idx++) {
    const item = coalesced[idx];
    const match = findCanonicalMatchIndexed(item);
    const isInserted = match.index < 0;
    const canonicalIndexes = isInserted ? [] : [match.index, ...match.legacyIndexes];
    const existing = isInserted ? null : history[match.index];
    const absorbed = [];
    for (let i = 0; i < canonicalIndexes.length; i++) {
      const candidate = history[canonicalIndexes[i]];
      if (candidate) absorbed.push(candidate);
    }
    let itemDiscoveredAt;
    if (typeof discoveredAt === 'function') {
      itemDiscoveredAt = discoveredAt(item);
    } else if (!isInserted) {
      itemDiscoveredAt = earliestIso(absorbed.map(candidate => candidate.discoveredAt)) || discoveredAt;
    } else if (discoveredAtByAlias) {
      itemDiscoveredAt = getLegacyDiscoveredAtFallback(item, discoveredAtByAlias, discoveredAt);
    } else {
      itemDiscoveredAt = discoveredAt;
    }
    const watchMatches = compiledWatchRules.match(item);
    const incomingEntry = {
      ...toHistoryEntry(item, itemDiscoveredAt, watchMatches, matchedAt),
      selectedPresent: item.selectedPresent
    };
    const existingForMerge = existing
      ? { ...existing, discoveredAt: earliestIso(absorbed.map(candidate => candidate.discoveredAt)) || existing.discoveredAt }
      : null;
    const canonical = mergeCanonicalItem(existingForMerge, incomingEntry, { mode, discoveredAt: itemDiscoveredAt });
    if (watchMatches.length === 0) {
      delete canonical.watchMatched;
      delete canonical.watchRuleIds;
      delete canonical.watchMatchedAt;
    }
    const priorMatchIds = existing?.watchRuleIds?.length ? new Set(existing.watchRuleIds) : null;
    const isNewlyMatched = !isInserted && watchMatches.length > 0 &&
      (!priorMatchIds || watchMatches.some(rule => !priorMatchIds.has(rule.id)));
    const safeAliases = getSafeCanonicalAliasesIndexed(canonicalIndexes, canonical);
    const priorWatchStates = [];
    for (let i = 0; i < safeAliases.length; i++) {
      const st = watchNotifyState[safeAliases[i]];
      if (st) priorWatchStates.push(st);
    }
    const canonicalKey = getItemStateKey(canonical);

    if (priorWatchStates.length > 0) {
      watchNotifyState[canonicalKey] = mergeWatchStates(priorWatchStates, canonical, compiledWatchRules, watchMatches);
    } else if (isInserted && watchMatches.length > 0) {
      const nextWatchState = buildWatchStateForItem(null, canonical, watchMatches.map(rule => rule.id), matchedAt);
      // Out-of-window items must not notify later when the user widens historyDays.
      watchNotifyState[canonicalKey] = isWithinDisplayWindow(canonical, displayCutoff)
        ? nextWatchState
        : { ...nextWatchState, nextNotifyAt: '', suppressedAt: matchedAt };
    }

    if (canonical.id && safeAliases.some(alias => readIds.has(alias))) readIds.add(canonical.id);
    for (let i = 0; i < safeAliases.length; i++) {
      const alias = safeAliases[i];
      if (alias !== canonicalKey) delete watchNotifyState[alias];
    }

    if (isInserted) {
      const newIndex = history.length;
      history.push(canonical);
      addIndexEntry(newIndex, canonical);
      insertedIndexByKey.set(canonicalKey, inserted.length);
      inserted.push(canonical);
    } else {
      removeIndexEntry(match.index, history[match.index]);
      for (let i = 0; i < match.legacyIndexes.length; i++) {
        const legacyIdx = match.legacyIndexes[i];
        removeIndexEntry(legacyIdx, history[legacyIdx]);
        history[legacyIdx] = null;
      }
      history[match.index] = canonical;
      addIndexEntry(match.index, canonical);
      if (insertedIndexByKey.has(canonicalKey)) {
        inserted[insertedIndexByKey.get(canonicalKey)] = canonical;
      } else if (isNewlyMatched) {
        newlyMatched.push(canonical);
      } else {
        updated.push(canonical);
      }
    }
    returnedCanonicalByKey.set(canonicalKey, canonical);
  }

  // Apply explicit selected removals from /api/v1/selected/changes (op: 'remove').
  const removedSelectedIds = asArray(options.removedSelectedIds);
  if (removedSelectedIds.length > 0) {
    for (let i = 0; i < removedSelectedIds.length; i++) {
      const removedId = removedSelectedIds[i];
      if (!removedId || !indexById.has(removedId)) continue;
      const targetIdx = indexById.get(removedId);
      const target = history[targetIdx];
      if (target && target.selected === true) {
        history[targetIdx] = { ...target, selected: false };
      }
    }
  }

  const returnedCanonicalItems = Array.from(returnedCanonicalByKey.values());

  if (mode === 'selected' && options.completeSelectedSnapshot === true) {
    const returnedIds = new Set(returnedCanonicalItems.map(item => item.id).filter(Boolean));
    for (let i = 0; i < history.length; i++) {
      const item = history[i];
      if (item && item.id && !returnedIds.has(item.id)) item.selected = false;
    }
  }

  // Cache the widest selectable window so reducing historyDays does not discard
  // items that should reappear when the user expands the display window.
  const cutoff = Date.now() - MAX_HISTORY_DAYS * 24 * 60 * 60 * 1000;
  const retainedHistory = [];
  const agedOut = [];
  for (let i = 0; i < history.length; i++) {
    const item = history[i];
    if (!item) continue;
    if (isWithinHistoryWindow(item, cutoff)) {
      retainedHistory.push(item);
    } else {
      agedOut.push(item);
    }
  }
  if (agedOut.length > 0) {
    const retainedAliases = buildHistoryAliasSet(retainedHistory);
    for (let i = 0; i < agedOut.length; i++) {
      const item = agedOut[i];
      // Explicitly prune watch state of aged-out items without deleting aliases shared by retained items.
      if (item.id && !retainedAliases.has(item.id)) delete watchNotifyState[item.id];
      if (item.permalink && !retainedAliases.has(item.permalink)) delete watchNotifyState[item.permalink];
      if (item.url && !retainedAliases.has(item.url)) delete watchNotifyState[item.url];
    }
  }

  const sortedHistory = sortHistoryDesc(retainedHistory);
  const retainedWatchNotifyState = options.retainUnmatchedWatchState
    ? watchNotifyState
    : pruneWatchNotifyState(sortedHistory, watchNotifyState);

  if (options.skipBound === true) {
    return {
      history: sortedHistory,
      readIds: Array.from(readIds),
      watchNotifyState: retainedWatchNotifyState,
      inserted,
      updated,
      newlyMatched
    };
  }

  const bounded = boundCanonicalStorageState({
    history: sortedHistory,
    readIds: Array.from(readIds),
    watchNotifyState: retainedWatchNotifyState,
    lastItems: inserted,
    retainUnmatchedWatchState: options.retainUnmatchedWatchState === true
  });
  const retainedAliases = buildHistoryAliasSet(bounded.history);
  const retainedInserted = inserted.filter(item => hasAnyReadAlias(item, retainedAliases));

  return {
    history: bounded.history,
    readIds: bounded.readIds,
    watchNotifyState: bounded.watchNotifyState,
    inserted: retainedInserted,
    updated: updated.filter(item => hasAnyReadAlias(item, retainedAliases)),
    newlyMatched: newlyMatched.filter(item => hasAnyReadAlias(item, retainedAliases))
  };
}

function pruneWatchNotifyState(history, watchNotifyState) {
  const retainedAliases = buildHistoryAliasSet(history);
  const source = asPlainObject(watchNotifyState);
  const result = {};
  const keys = Object.keys(source);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (retainedAliases.has(key)) result[key] = source[key];
  }
  return result;
}

async function getPrunedStoredWatchNotifyState() {
  const { history = [], watchNotifyState = {} } = await chrome.storage.local.get(['history', 'watchNotifyState']);
  return pruneWatchNotifyState(history, watchNotifyState);
}

function getNormalizedItemTime(item) {
  return normalizeTimestamp(item.publishedAt) || normalizeTimestamp(item.sourceDiscoveredAt) || normalizeTimestamp(item.indexedAt);
}

function getCycleWatchNotificationBudget(used = 0) {
  if (!Number.isFinite(used)) return 0;
  return Math.max(MAX_WATCH_NOTIFICATIONS_PER_CYCLE - Math.max(0, Math.floor(used)), 0);
}

async function clearNotificationUrlOnClosed(notificationId) {
  if (notificationId && notificationId.startsWith('aihot-')) {
    await forgetNotificationUrl(notificationId);
  }
}

if (chrome.notifications.onClosed && chrome.notifications.onClosed.addListener) {
  chrome.notifications.onClosed.addListener((notificationId) => {
    return runMigratedStateMutation(() => clearNotificationUrlOnClosed(notificationId))
      .catch(e => console.warn('[AI HOT] failed to forget closed notification:', e));
  });
}


function getReadAllBefore(data) {
  return [data.readAllBefore, ...Object.values(asPlainObject(data.readAllBeforeByMode))]
    .filter(value => value && Number.isFinite(Date.parse(value)))
    .reduce((latest, value) => !latest || Date.parse(value) > Date.parse(latest) ? value : latest, '');
}

async function advanceReadAllBefore(candidate = '', markWatchViewed = false) {
  const data = await chrome.storage.local.get(['readAllBefore', 'readAllBeforeByMode', 'watchNotifyState']);
  const readAllBefore = getReadAllBefore({
    ...data,
    readAllBeforeByMode: {
      ...asPlainObject(data.readAllBeforeByMode),
      candidate
    }
  });
  const updates = {};
  if (readAllBefore !== (data.readAllBefore || '') || Object.keys(asPlainObject(data.readAllBeforeByMode)).length > 0) {
    updates.readAllBefore = readAllBefore;
    updates.readAllBeforeByMode = {};
  }

  if (markWatchViewed) {
    const watchNotifyState = { ...asPlainObject(data.watchNotifyState) };
    const candidateTime = Date.parse(candidate);
    Object.keys(watchNotifyState).forEach(alias => {
      const entry = watchNotifyState[alias];
      if (!entry || typeof entry !== 'object') return;
      const firstMatchedTime = Date.parse(entry.firstMatchedAt || '') || 0;
      if (firstMatchedTime > candidateTime) return;
      watchNotifyState[alias] = { ...entry, viewedAt: entry.viewedAt || candidate };
    });
    updates.watchNotifyState = watchNotifyState;
  }

  if (Object.keys(updates).length > 0) await chrome.storage.local.set(updates);
  return readAllBefore;
}

function getItemTime(item) {
  if (!item) return 0;
  const raw = item.time || item.discoveredAt;
  if (!raw) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

function getUnreadReferenceTime(item) {
  if (!item) return 0;
  // When discoveredAt is valid, Math.max(Math.min(itemTime, discoveredAt), discoveredAt) === discoveredAt.
  const discoveredAt = item.discoveredAt ? Date.parse(item.discoveredAt) : NaN;
  if (Number.isFinite(discoveredAt) && discoveredAt >= 0) return discoveredAt;
  const itemTime = item.time ? Date.parse(item.time) : NaN;
  return Number.isFinite(itemTime) && itemTime > 0 ? itemTime : 0;
}

function isWithinHistoryWindow(item, cutoff) {
  return getUnreadReferenceTime(item) > cutoff;
}

function isWithinDisplayWindow(item, cutoff) {
  if (!item?.time) return false;
  const publishedAt = Date.parse(item.time);
  return Number.isFinite(publishedAt) && publishedAt > cutoff;
}

function buildDiscoveryDelta(inserted, {
  historyDays = DEFAULT_HISTORY_DAYS,
  readIds = [],
  readAllBefore = '',
  readAllBeforeByMode = {}
} = {}) {
  const cutoff = Date.now() - normalizeHistoryDays(historyDays) * 24 * 60 * 60 * 1000;
  const readIdSet = new Set(asArray(readIds));
  const readAllBeforeStr = getReadAllBefore({ readAllBefore, readAllBeforeByMode });
  const readAllBeforeTime = readAllBeforeStr ? Date.parse(readAllBeforeStr) : NaN;
  const visibleInserted = inserted.filter(item => isWithinDisplayWindow(item, cutoff));
  const visibleUnreadInserted = visibleInserted.filter(item => {
    if (hasAnyReadAlias(item, readIdSet)) return false;
    return !Number.isFinite(readAllBeforeTime) || getUnreadReferenceTime(item) > readAllBeforeTime;
  });
  return {
    inserted,
    visibleInserted,
    visibleUnreadInserted,
    watchInserted: visibleUnreadInserted.filter(item => item.watchMatched === true),
    normalInserted: inserted.filter(item => item.watchMatched !== true),
    normalVisibleUnreadInserted: visibleUnreadInserted.filter(item => item.watchMatched !== true)
  };
}

function toHistoryEntry(item, discoveredAt, watchMatches = [], watchMatchedAt = discoveredAt) {
  const normalizedTime = getNormalizedItemTime(item);
  const entry = {
    title: item.title,
    id: item.id || '',
    titleEn: item.titleEn || item.title_en || item.originalTitle || '',
    url: getItemOpenUrl(item),
    permalink: item.permalink || item.url || '',
    source: item.source || '',
    category: item.category || '',
    summary: item.summary || '',
    score: item.score ?? null,
    selected: item.selected === true,
    attribution: item.attribution || null,
    sourceDiscoveredAt: normalizeTimestamp(item.sourceDiscoveredAt),
    time: normalizedTime,
    discoveredAt
  };
  if (watchMatches.length > 0) {
    entry.watchMatched = true;
    entry.watchRuleIds = watchMatches.map(rule => rule.id);
    entry.watchMatchedAt = watchMatchedAt;
  }
  return entry;
}

async function migrateReadAllBefore() {
  await advanceReadAllBefore();
}

async function loadKnownHistoryIds(storedRevision) {
  if (
    cachedHistoryIds &&
    Number.isInteger(storedRevision) &&
    cachedHistoryIds.revision === storedRevision
  ) {
    return cachedHistoryIds.ids;
  }
  const { history = [] } = await chrome.storage.local.get('history');
  const ids = buildHistoryIdSet(history);
  if (Number.isInteger(storedRevision)) {
    cachedHistoryIds = { revision: storedRevision, ids };
  }
  return ids;
}

function buildPollSuccessReset(now = new Date().toISOString()) {
  return {
    lastCheck: now,
    failCount: 0,
    nextAllowedPollAt: '',
    manualBackoffUntil: '',
    pollBackoffScope: '',
    pollBackoffStatus: 0
  };
}

async function executeFeedPoll({ isAuto, mode, meta, watchCycle, notificationCycle }) {
  const startGeneration = feedModeGeneration;
  const now = new Date().toISOString();
  const modeLastItemsPollAt = getLastItemsPollAtForMode(meta, mode);
  const safetyPollDue = isSafetyItemsPollDue(modeLastItemsPollAt);
  const activeAllCont = mode === 'all' ? normalizeContinuation(meta.allFeedContinuation) : { active: false };
  const hasActiveAllContinuation = activeAllCont.active === true && !isContinuationExpired(activeAllCont);
  const fullScanCooldownMs = mode === 'all' && meta.allFullScanCooldownUntil
    ? Date.parse(meta.allFullScanCooldownUntil)
    : 0;
  const inAllFullScanCooldown = Number.isFinite(fullScanCooldownMs) && fullScanCooldownMs > Date.now();
  const deferAllFullScan = mode === 'all' && (hasActiveAllContinuation || inAllFullScanCooldown);
  const effectiveSafetyPollDue = safetyPollDue && !deferAllFullScan;
  const selectedChangesCursor = mode === 'selected' && typeof meta.selectedChangesCursor === 'string'
    ? meta.selectedChangesCursor
    : '';
  const freshMap = asPlainObject(meta.apiFreshUntilByUrl);
  const targetUrl = selectedChangesCursor && !effectiveSafetyPollDue
    ? getSelectedChangesUrl(selectedChangesCursor)
    : getApiUrl(mode);
  const labelPrefix = isAuto ? 'poll' : 'manual';
  const totalBudgetMs = isAuto ? AUTO_POLL_BUDGET_MS : MANUAL_POLL_BUDGET_MS;

  if (!effectiveSafetyPollDue && Number.isFinite(freshMap[targetUrl]) && freshMap[targetUrl] > Date.now()) {
    await runStateMutation(() => chrome.storage.local.set({ lastCheck: now }));
    await runPostCommitSideEffect(`${labelPrefix} fresh-cache badge update`, updateBadge);
    return isAuto ? { notModified: true, cached: true } : undefined;
  }

  try {
    let snapshotRebuildRequired = false;
    // Selected incremental ledger path (/api/v1/selected/changes) when cursor is available.
    if (mode === 'selected' && selectedChangesCursor && !safetyPollDue) {
      const changesResult = await fetchSelectedChanges({
        cursor: selectedChangesCursor,
        totalBudgetMs
      });
      if (!changesResult.snapshotRequired) {
        if (changesResult.notModified) {
          await runStateMutation(async () => {
            if (feedModeGeneration !== startGeneration) return;
            await saveFreshUntil(changesResult.etagUrl, changesResult.freshUntil);
            await chrome.storage.local.set(buildPollSuccessReset(now));
          });
          await runPostCommitSideEffect(`${labelPrefix} changes 304 badge update`, updateBadge);
          return isAuto ? { notModified: true } : undefined;
        }
        if (changesResult.upserts.length === 0 && changesResult.removedIds.length === 0) {
          await runStateMutation(async () => {
            if (feedModeGeneration !== startGeneration) return;
            if (!changesResult.hasMore && changesResult.etagUrl) {
              await saveFingerprintProbe({
                etag: changesResult.etag,
                etagUrl: changesResult.etagUrl,
                freshUntil: changesResult.freshUntil
              });
            }
            await chrome.storage.local.set({
              selectedChangesCursor: changesResult.nextCursor,
              ...buildPollSuccessReset(isAuto ? now : new Date().toISOString())
            });
          });
          await runPostCommitSideEffect(`${labelPrefix} empty changes badge update`, updateBadge);
          return isAuto ? { watchNotificationsSent: 0, truncated: Boolean(changesResult.hasMore) } : undefined;
        }
        const persisted = await runStateMutation(async () => {
          if (feedModeGeneration !== startGeneration) return { skipped: true, watchNotificationsSent: 0 };
          const { feedMode: latestFeedMode } = await chrome.storage.local.get('feedMode');
          if (normalizeFeedMode(latestFeedMode) !== mode) return { skipped: true, watchNotificationsSent: 0 };
          const out = await persistFetchedItems(changesResult.upserts, {
            notify: isAuto,
            updateBadge: isAuto,
            watchCycle,
            notificationCycle,
            removedSelectedIds: changesResult.removedIds,
            storageUpdates: {
              selectedChangesCursor: changesResult.nextCursor
            }
          });
          if (!changesResult.hasMore && changesResult.etagUrl) {
            await saveFingerprintProbe({
              etag: changesResult.etag,
              etagUrl: changesResult.etagUrl,
              freshUntil: changesResult.freshUntil
            });
          }
          await chrome.storage.local.set(buildPollSuccessReset(isAuto ? now : new Date().toISOString()));
          return out;
        });
        if (!isAuto && !persisted.skipped) {
          await runPostCommitSideEffect('manual changes badge update', updateBadge);
        }
        return isAuto
          ? { watchNotificationsSent: persisted.watchNotificationsSent || 0, truncated: Boolean(changesResult.hasMore) }
          : undefined;
      }
      // 409 snapshot_required: clear cursor and fall through to full 7d rebuild after seeding fresh watermark.
      snapshotRebuildRequired = true;
      await runStateMutation(() => chrome.storage.local.set({ selectedChangesCursor: '' }));
    }

    // Pre-seed snapshot cursor BEFORE fetchItems whenever selected ledger is known-supported (409 rebuild or 6h safety refresh).
    const rebuildSnapshotCursor = mode === 'selected' && selectedChangesCursor
      ? await fetchSelectedSnapshotCursor()
      : '';
    const canIncremental = !effectiveSafetyPollDue && !snapshotRebuildRequired && (Boolean(modeLastItemsPollAt) || deferAllFullScan) && !rebuildSnapshotCursor;
    const knownIds = canIncremental ? await loadKnownHistoryIds(meta.historyRevision) : null;
    const incremental = Boolean(canIncremental && knownIds && knownIds.size > 0);
    const cutoff = Date.now() - MAX_HISTORY_DAYS * 24 * 60 * 60 * 1000;

    const allItems = await fetchItems({
      mode,
      cutoff,
      ...(isAuto ? {} : { maxPages: MANUAL_MAX_PAGES }),
      bypassEtag: effectiveSafetyPollDue || snapshotRebuildRequired || Boolean(rebuildSnapshotCursor),
      knownIds,
      incremental,
      totalBudgetMs
    });

    if (allItems.notModified) {
      await runStateMutation(async () => {
        if (feedModeGeneration !== startGeneration) return;
        await saveFreshUntil(getApiUrl(mode), allItems.freshUntil);
        await chrome.storage.local.set(buildPollSuccessReset(now));
      });
      await runPostCommitSideEffect(`${labelPrefix} 304 badge update`, updateBadge);
      return isAuto ? { notModified: true } : undefined;
    }

    let nextSelectedCursor = rebuildSnapshotCursor;
    if (
      mode === 'selected' &&
      !nextSelectedCursor &&
      !selectedChangesCursor &&
      !allItems.truncated &&
      allItems.schemaVersion >= 1
    ) {
      nextSelectedCursor = await fetchSelectedSnapshotCursor();
    }

    const fingerprintProbe = {
      ok: true,
      changed: true,
      etag: allItems.etag,
      etagUrl: getApiUrl(mode),
      freshUntil: allItems.freshUntil
    };

    const commitOutcome = await runStateMutation(async () => {
      if (feedModeGeneration !== startGeneration) {
        return { skipped: true, watchNotificationsSent: 0, continuation: null, mergedLength: -1 };
      }
      const { allFeedContinuation: latestRawCont, feedMode: latestFeedMode } = await chrome.storage.local.get(['allFeedContinuation', 'feedMode']);
      if (normalizeFeedMode(latestFeedMode) !== mode) {
        return { skipped: true, watchNotificationsSent: 0, continuation: null, mergedLength: -1 };
      }
      const latestCont = normalizeContinuation(latestRawCont);
      const continuation = isAuto && mode === 'all' && (latestCont.active !== true || isContinuationExpired(latestCont)) && allItems.truncated && allItems.nextCursor
        ? { continuationId: getContinuationId(), cursor: allItems.nextCursor }
        : null;
      const storageUpdates = {};
      if (continuation) {
        storageUpdates.allFeedContinuation = getActiveAllContinuationStatus(
          allItems.nextCursor,
          continuation.continuationId,
          allItems.etag || ''
        );
      }
      if (mode === 'selected' && nextSelectedCursor && !allItems.truncated && !allItems.notModified) {
        storageUpdates.selectedChangesCursor = nextSelectedCursor;
      }

      const persisted = await persistFetchedItems(allItems, {
        notify: isAuto,
        updateBadge: isAuto,
        watchCycle,
        notificationCycle,
        storageUpdates: Object.keys(storageUpdates).length > 0 ? storageUpdates : undefined
      });

      const commitTime = isAuto ? now : new Date().toISOString();
      if (!allItems.truncated) {
        await saveFingerprintProbe(fingerprintProbe);
        if (allItems.termination === 'caught-up') {
          // Incremental caught-up commits page-1 ETag without advancing full-window safety watermark.
          await chrome.storage.local.set(buildPollSuccessReset(commitTime));
        } else {
          await commitSuccessfulItemsPoll({ now: commitTime, mode });
        }
      } else {
        await chrome.storage.local.set(buildPollSuccessReset(commitTime));
      }
      return {
        skipped: false,
        watchNotificationsSent: persisted.watchNotificationsSent,
        continuation,
        mergedLength: persisted.updated.length
      };
    });

    if (isAuto) {
      if (!commitOutcome.skipped) {
        console.log(`[AI HOT] got ${allItems.length} items`);
      }
      if (commitOutcome.continuation) {
        await runPostCommitSideEffect(
          'automatic all continuation alarm scheduling',
          () => chrome.alarms.create(ALL_CONTINUATION_ALARM_NAME, { when: Date.now() + RETRY_AFTER_FALLBACK_MS })
        );
      }
      return { watchNotificationsSent: commitOutcome.watchNotificationsSent, truncated: Boolean(allItems.truncated) };
    }

    if (!commitOutcome.skipped) {
      await runPostCommitSideEffect('manual poll badge update', updateBadge);
      console.log(`[AI HOT] manual poll done, ${commitOutcome.mergedLength} total items (fetched ${allItems.length})`);
    }
    return undefined;
  } catch (e) {
    if (!isAuto && e.backoff) throw e;
    console.error(`[AI HOT] ${isAuto ? 'fetch' : 'manual poll'} error:`, e);
    let partialSaved = false;
    const backoff = await runStateMutation(async () => {
      if (Array.isArray(e?.partialItems) && e.partialItems.length > 0 && feedModeGeneration === startGeneration) {
        try {
          const { feedMode: latestFeedMode } = await chrome.storage.local.get('feedMode');
          if (normalizeFeedMode(latestFeedMode) === mode) {
            await persistFetchedItems(e.partialItems, {
              notify: isAuto,
              updateBadge: isAuto,
              watchCycle,
              notificationCycle
            });
            if (!isAuto) {
              await runPostCommitSideEffect('partial manual poll badge update', updateBadge);
            }
            partialSaved = true;
          }
        } catch (partialError) {
          console.warn(`[AI HOT] partial ${labelPrefix} persistence failed:`, partialError);
        }
      }
      const status = e?.status || e?.response?.status || 0;
      const isHardRateLimit = status === 429 || status === 566 || status === 567;
      if (feedModeGeneration !== startGeneration && !isHardRateLimit) {
        return { nextAllowedPollAt: '', enforceManual: false };
      }
      if (isAuto && mode === 'all' && effectiveSafetyPollDue && feedModeGeneration === startGeneration) {
        await chrome.storage.local.set({
          allFullScanCooldownUntil: new Date(Date.now() + ALL_FULL_SCAN_RETRY_COOLDOWN_MS).toISOString()
        });
      }
      return recordApiFailure(e);
    });
    if (isAuto) {
      return { error: e };
    }
    const manualWaitUntil = backoff.manualBackoffUntil || (backoff.enforceManual ? backoff.nextAllowedPollAt : '');
    if (manualWaitUntil) {
      e.nextAllowedPollAt = manualWaitUntil;
    }
    if (partialSaved) e.partial = true;
    throw e;
  }
}

async function pollForUpdatesInternal(watchCycle) {
  const config = await getConfig();
  if (!config.enabled) return;

  const notificationCycle = { sent: 0 };
  await runPostCommitSideEffect('pending notification retry', async () => {
    const { pendingNotifications = [] } = await chrome.storage.local.get('pendingNotifications');
    if (Array.isArray(pendingNotifications) && pendingNotifications.length > 0) {
      await runStateMutation(() => flushPendingNotifications(notificationCycle));
    }
  });

  const meta = await chrome.storage.local.get([
    'nextAllowedPollAt',
    'lastItemsPollAt',
    'lastItemsPollMode',
    'lastItemsPollAtByMode',
    'allFeedContinuation',
    'allFullScanCooldownUntil',
    'apiFreshUntilByUrl',
    'selectedChangesCursor',
    'historyRevision'
  ]);
  const nextAllowedPollAt = meta.nextAllowedPollAt || '';
  if (nextAllowedPollAt && new Date(nextAllowedPollAt).getTime() > Date.now()) {
    console.log(`[AI HOT] polling paused until ${nextAllowedPollAt}`);
    return;
  }

  return executeFeedPoll({
    isAuto: true,
    mode: config.feedMode,
    meta,
    watchCycle,
    notificationCycle
  });
}

function pollForUpdates(watchCycle) {
  if (activeAutoPollPromise) return activeAutoPollPromise;
  const run = ensureCanonicalHistoryMigration().then(() => runPollTask(() => pollForUpdatesInternal(watchCycle)));
  activeAutoPollPromise = run;
  void run.finally(() => {
    if (activeAutoPollPromise === run) activeAutoPollPromise = null;
  });
  return run;
}

async function incrementFailCount() {
  const { failCount = 0 } = await chrome.storage.local.get('failCount');
  const newCount = failCount + 1;
  await chrome.storage.local.set({ failCount: newCount });
  if (newCount >= 3) {
    await runPostCommitSideEffect('failure badge update', () => enqueueBadgeUpdate(async () => {
      await chrome.action.setBadgeText({ text: '!' });
      await chrome.action.setBadgeBackgroundColor({ color: '#F44336' });
    }));
  }
  return newCount;
}

function getCommittedEntries(items, history) {
  const byKey = new Map(asArray(history).map(item => [getItemStateKey(item), item]));
  return asArray(items).map(item => byKey.get(getItemStateKey(item))).filter(Boolean);
}

async function persistFetchedItems(items, options = {}) {
  const shouldNotify = options.notify === true;
  const watchNotificationLimit = Number.isFinite(options.watchNotificationLimit)
    ? options.watchNotificationLimit
    : MAX_WATCH_NOTIFICATIONS_PER_CYCLE;
  const discoveredAt = new Date().toISOString();
  const stored = await chrome.storage.local.get([
    'history',
    'historyRevision',
    'historyDays',
    'readIds',
    'readAllBefore',
    'readAllBeforeByMode',
    'watchRules',
    'watchNotifyState',
    'allFeedContinuation',
    'feedMode',
    'watchOnly'
  ]);
  const history = asArray(stored.history);
  const historyDays = stored.historyDays ?? DEFAULT_HISTORY_DAYS;
  const readIds = asArray(stored.readIds);
  const readAllBefore = stored.readAllBefore || '';
  const readAllBeforeByMode = asPlainObject(stored.readAllBeforeByMode);
  const watchRules = asArray(stored.watchRules);
  const watchNotifyState = asPlainObject(stored.watchNotifyState);
  const allFeedContinuation = normalizeContinuation(stored.allFeedContinuation);
  const feedMode = stored.feedMode;
  const watchOnly = stored.watchOnly;

  if (typeof options.isCurrent === 'function' && !await options.isCurrent()) {
    return { skipped: true, updated: history, newEntries: [], watchNotificationsSent: 0 };
  }

  const retainUnmatchedWatchState = options.retainUnmatchedWatchState === undefined
    ? normalizeFeedMode(feedMode) === 'all' && allFeedContinuation.active === true
    : options.retainUnmatchedWatchState === true;
  const persisted = upsertCanonicalItems({ history, readIds, watchRules, watchNotifyState }, items, {
    mode: feedMode,
    discoveredAt,
    matchedAt: discoveredAt,
    historyDays,
    discoveredAtByAlias: options.discoveredAtByAlias,
    removedSelectedIds: options.removedSelectedIds,
    retainUnmatchedWatchState,
    skipBound: true
  });
  const orderedInserted = [
    ...persisted.inserted.filter(item => item.watchMatched === true),
    ...persisted.inserted.filter(item => item.watchMatched !== true)
  ];
  let committed = await persistCanonicalState({
    history: persisted.history,
    readIds: persisted.readIds,
    watchNotifyState: persisted.watchNotifyState,
    retainUnmatchedWatchState,
    previousHistoryRevision: stored.historyRevision,
    ...(options.updateLastItems !== false ? { lastItems: orderedInserted.slice(0, 5) } : {}),
    ...(options.storageUpdates || {})
  });
  const persistedWatchNotifyState = { ...asPlainObject(committed.watchNotifyState) };
  const inserted = getCommittedEntries(persisted.inserted, committed.history);
  const discoveryDelta = buildDiscoveryDelta(inserted, {
    historyDays,
    readIds: committed.readIds || persisted.readIds || readIds,
    readAllBefore,
    readAllBeforeByMode
  });
  const watchItems = discoveryDelta.watchInserted;

  // The unread state is durable already; slow or failed notifications must not
  // delay its badge or determine whether the poll is considered successful.
  if (options.updateBadge !== false) await runPostCommitSideEffect('persist badge update', updateBadge);

  const notifiedWatchItems = shouldNotify
    ? await sendWatchNotifications(watchItems, persistedWatchNotifyState, discoveredAt, watchNotificationLimit, async () => {
      committed = await persistWatchNotificationProgress(committed, persistedWatchNotifyState);
    }, options.watchCycle)
    : [];
  const normalVisibleUnreadItems = discoveryDelta.normalVisibleUnreadInserted;

  // 只看特关时普通新内容不推送，特关通知照常。
  if (shouldNotify && watchOnly !== true && normalVisibleUnreadItems.length > 0) {
    const notificationItem = normalVisibleUnreadItems[0];
    const visibleUnreadCount = normalVisibleUnreadItems.length;
    const notifId = getNotificationId('aihot');
    await runPostCommitSideEffect('new-item notification', () => enqueueNotification(notifId, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: visibleUnreadCount > 1 ? `AI HOT 有 ${visibleUnreadCount} 条新内容` : 'AI HOT 新内容',
      message: notificationItem.title,
      contextMessage: notificationItem.source || ''
    }, getItemOpenUrl(notificationItem), visibleUnreadCount, options.notificationCycle, getItemStateKey(notificationItem)));
  }

  return {
    updated: committed.history,
    newEntries: inserted,
    inserted,
    updatedEntries: getCommittedEntries(persisted.updated, committed.history),
    newlyMatched: getCommittedEntries(persisted.newlyMatched, committed.history),
    watchNotifyState: committed.watchNotifyState,
    watchNotificationsSent: notifiedWatchItems.length
  };
}

async function checkWatchRemindersInternal(limit = MAX_WATCH_NOTIFICATIONS_PER_CYCLE, watchCycle) {
  if (limit <= 0) return 0;
  // Fast short-circuit: read only watchNotifyState (<5 KB) and skip 6 MiB history when no notice is due.
  const { watchNotifyState: rawWatchState = {} } = await chrome.storage.local.get('watchNotifyState');
  const watchNotifyState = asPlainObject(rawWatchState);
  const now = new Date().toISOString();
  const nowMs = Date.parse(now);
  const hasDueWatchState = Object.values(watchNotifyState).some(state => shouldNotifyWatchState(state, nowMs));
  if (!hasDueWatchState) return 0;

  const stored = await chrome.storage.local.get([
    'history',
    'historyRevision',
    'readIds',
    'readAllBefore',
    'readAllBeforeByMode',
    'historyDays',
    'feedMode',
    'watchRules'
  ]);
  const history = asArray(stored.history);
  const readIds = asArray(stored.readIds);
  const readIdSet = new Set(readIds);
  const readAllBefore = getReadAllBefore(stored);
  const readAllBeforeTime = readAllBefore ? Date.parse(readAllBefore) : 0;
  const historyDays = stored.historyDays ?? DEFAULT_HISTORY_DAYS;
  const feedMode = stored.feedMode;
  const watchRules = asArray(stored.watchRules);
  const cutoff = Date.now() - normalizeHistoryDays(historyDays) * 24 * 60 * 60 * 1000;
  const activeRuleIds = getActiveWatchRuleIdSet(normalizeWatchRuleList(watchRules));
  if (activeRuleIds.size === 0) return 0;

  const watchItems = projectHistory(history, feedMode).filter(item => {
    if (!isWithinDisplayWindow(item, cutoff)) return false;
    if (hasAnyReadAlias(item, readIdSet)) return false;
    if (readAllBeforeTime && getUnreadReferenceTime(item) <= readAllBeforeTime) return false;
    return getActiveWatchMatchIds(item, activeRuleIds).length > 0 && Boolean(findWatchState(watchNotifyState, item).state);
  });
  if (watchItems.length === 0) return 0;

  const nextWatchNotifyState = { ...watchNotifyState };
  let committed = { history, readIds, historyRevision: stored.historyRevision };
  const notified = await sendWatchNotifications(watchItems, nextWatchNotifyState, now, limit, async sent => {
    committed = await persistWatchNotificationProgress(committed, nextWatchNotifyState, sent);
  }, watchCycle);
  return notified.length;
}

async function manualPollInternal() {
  await assertNotInBackoff();
  const meta = await chrome.storage.local.get([
    'feedMode',
    'lastItemsPollAt',
    'lastItemsPollMode',
    'lastItemsPollAtByMode',
    'allFeedContinuation',
    'allFullScanCooldownUntil',
    'apiFreshUntilByUrl',
    'selectedChangesCursor',
    'historyRevision'
  ]);
  return executeFeedPoll({
    isAuto: false,
    mode: normalizeFeedMode(meta.feedMode),
    meta
  });
}

function manualPoll() {
  return ensureCanonicalHistoryMigration().then(() => runPollTask(manualPollInternal));
}

function enqueueBadgeUpdate(task) {
  // This queue must remain independent of stateMutationQueue: its callers can
  // already hold the state queue while source-switch/continuation callers do not.
  const operation = badgeUpdateQueue.then(task, task);
  badgeUpdateQueue = operation.catch(() => {});
  return operation;
}

function updateBadge() {
  // Coalesce queued-not-yet-started badge runs so burst writes do not trigger redundant 6 MiB reads,
  // while still scheduling a fresh trailing read if an existing run is already mid-flight.
  if (queuedBadgePromise) {
    return queuedBadgePromise;
  }
  const operation = enqueueBadgeUpdate(async () => {
    if (queuedBadgePromise === operation) queuedBadgePromise = null;
    try {
      await updateBadgeInternal();
    } catch (_e) {
      // Retry once from current durable state, never from the failed snapshot.
      await updateBadgeInternal();
    }
  });
  queuedBadgePromise = operation;
  return operation;
}

async function updateBadgeInternal() {
  const data = await chrome.storage.local.get(['history', 'readIds', 'readAllBefore', 'readAllBeforeByMode', 'historyDays', 'feedMode', 'watchOnly', 'watchRules']);
  const history = asArray(data.history);
  const readIds = asArray(data.readIds);
  const historyDays = data.historyDays ?? DEFAULT_HISTORY_DAYS;
  const feedMode = data.feedMode;
  const watchOnly = data.watchOnly;
  const watchRules = asArray(data.watchRules);
  const readIdSet = new Set(readIds);
  const readAllBefore = getReadAllBefore(data);
  const readAllBeforeTime = readAllBefore ? Date.parse(readAllBefore) : 0;
  const cutoff = Date.now() - normalizeHistoryDays(historyDays) * 24 * 60 * 60 * 1000;
  const projectedHistory = projectHistory(history, feedMode);
  const activeWatchRuleIds = watchOnly === true ? getActiveWatchRuleIdSet(normalizeWatchRuleList(watchRules)) : null;
  let unread = 0;
  for (let idx = 0; idx < projectedHistory.length; idx++) {
    const item = projectedHistory[idx];
    if (!isWithinDisplayWindow(item, cutoff)) continue;
    // 只看特关：角标与弹窗列表使用同一匹配口径，只统计命中启用规则的条目。
    if (watchOnly === true && !hasActiveWatchMatch(item, activeWatchRuleIds)) continue;
    if (hasAnyReadAlias(item, readIdSet)) continue;
    if (readAllBeforeTime && getUnreadReferenceTime(item) <= readAllBeforeTime) continue;
    unread++;
  }
  await chrome.action.setBadgeText({ text: unread > 0 ? String(unread) : '' });
  await chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
}

async function runPostCommitSideEffect(label, effect) {
  try {
    await effect();
  } catch (e) {
    console.warn(`[AI HOT] ${label} failed after durable commit:`, e);
  }
}

async function isCurrentFeedModeGeneration(generation, mode) {
  if (generation !== null && generation !== undefined && generation !== feedModeGeneration) return false;
  const { feedMode } = await chrome.storage.local.get('feedMode');
  return (generation === null || generation === undefined || generation === feedModeGeneration) && normalizeFeedMode(feedMode) === normalizeFeedMode(mode);
}

function getContinuationId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random()}`;
}

function getActiveAllContinuationStatus(cursor, continuationId, pendingPage1Etag = '') {
  return {
    active: true,
    id: continuationId,
    cursor,
    retryAttempts: 0,
    retryAt: '',
    expiresAt: new Date(Date.now() + ALL_CONTINUATION_STATUS_TTL_MS).toISOString(),
    ...(pendingPage1Etag ? { pendingPage1Etag } : {})
  };
}

function getSettledAllContinuationStatus(continuation, updates = {}) {
  const { discoveredAtByAlias, pendingPage1Etag, ...status } = normalizeContinuation(continuation);
  return { ...status, ...updates };
}

function isContinuationExpired(continuation, nowMs = Date.now()) {
  if (!continuation || !continuation.expiresAt) return false;
  const expiresMs = Date.parse(continuation.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= 0) return false;
  // Do not expire an active retry scheduled beyond the nominal TTL (e.g. long Retry-After).
  const retryMs = continuation.retryAt ? Date.parse(continuation.retryAt) : 0;
  if (Number.isFinite(retryMs) && retryMs > expiresMs) return false;
  return nowMs > expiresMs;
}

async function clearAllContinuationState(continuation, options = {}) {
  const watchNotifyState = await getPrunedStoredWatchNotifyState();
  await chrome.storage.local.set({
    allFeedContinuation: getSettledAllContinuationStatus(continuation, { active: false, retryAt: '' }),
    watchNotifyState,
    ...(options.setFullScanCooldown === true
      ? { allFullScanCooldownUntil: new Date(Date.now() + ALL_FULL_SCAN_RETRY_COOLDOWN_MS).toISOString() }
      : {})
  });
  await chrome.alarms.clear(ALL_CONTINUATION_ALARM_NAME);
}

async function settleAllContinuation(generation, continuationId, expected, options = {}) {
  return commitAllContinuationMutation(
    generation,
    continuationId,
    expected,
    (continuation) => clearAllContinuationState(continuation, options)
  );
}

async function recoverAllFeedContinuationStatus() {
  const stored = await chrome.storage.local.get(['allFeedContinuation', 'feedMode']);
  const allFeedContinuation = normalizeContinuation(stored.allFeedContinuation);
  const feedMode = stored.feedMode;
  if (allFeedContinuation.active !== true) {
    if (
      stored.allFeedContinuation === null ||
      Object.prototype.hasOwnProperty.call(allFeedContinuation, 'discoveredAtByAlias') ||
      Object.prototype.hasOwnProperty.call(allFeedContinuation, 'pendingPage1Etag')
    ) {
      await chrome.storage.local.set({ allFeedContinuation: getSettledAllContinuationStatus(allFeedContinuation, { active: false }) });
    }
    return;
  }
  const expired = isContinuationExpired(allFeedContinuation);
  if (
    normalizeFeedMode(feedMode) !== 'all' ||
    !allFeedContinuation.id ||
    !allFeedContinuation.cursor ||
    expired
  ) {
    await clearAllContinuationState(allFeedContinuation, expired ? { setFullScanCooldown: true } : {});
    return;
  }
  const retryAt = new Date(allFeedContinuation.retryAt || 0).getTime();
  try {
    await chrome.alarms.create(ALL_CONTINUATION_ALARM_NAME, { when: retryAt > Date.now() ? retryAt : Date.now() });
  } catch (e) {
    console.warn('[AI HOT] failed to recover all feed continuation alarm:', e);
    await clearAllContinuationState(allFeedContinuation);
  }
}

function saveDeferredAllFingerprintProbe(generation, fingerprintProbe, continuationId = '') {
  void Promise.resolve(fingerprintProbe)
    .then(probe => runStateMutation(async () => {
      if (!probe || !await isCurrentFeedModeGeneration(generation, 'all')) return;
      if (continuationId) {
        const stored = await chrome.storage.local.get('allFeedContinuation');
        const allFeedContinuation = normalizeContinuation(stored.allFeedContinuation);
        if (allFeedContinuation.id !== continuationId) return;
      }
      await saveFingerprintProbe(probe);
    }))
    .catch(e => console.warn('[AI HOT] deferred fingerprint save failed:', e));
}

async function getActiveAllContinuation(generation, continuationId, expected = {}) {
  if (!await isCurrentFeedModeGeneration(generation, 'all')) return null;
  const stored = await chrome.storage.local.get('allFeedContinuation');
  const allFeedContinuation = normalizeContinuation(stored.allFeedContinuation);
  if (allFeedContinuation.active !== true || !allFeedContinuation.cursor || allFeedContinuation.id !== continuationId) return null;
  if (expected.cursor !== undefined && allFeedContinuation.cursor !== expected.cursor) return null;
  if (expected.retryAttempts !== undefined && Number(allFeedContinuation.retryAttempts || 0) !== Number(expected.retryAttempts || 0)) return null;
  if (expected.retryAt !== undefined && (allFeedContinuation.retryAt || '') !== (expected.retryAt || '')) return null;
  return allFeedContinuation;
}

async function commitAllContinuationMutation(generation, continuationId, expected, mutation) {
  return runStateMutation(async () => {
    const continuation = await getActiveAllContinuation(generation, continuationId, expected);
    if (!continuation) return { skipped: true };
    return mutation(continuation);
  });
}

async function scheduleAllContinuationRetry(generation, continuationId, expected, retryAfterMs) {
  const retryAt = Date.now() + retryAfterMs;
  const scheduled = {
    ...expected,
    retryAttempts: expected.retryAttempts + 1,
    retryAt: new Date(retryAt).toISOString()
  };
  let retryPersisted = false;
  try {
    const result = await commitAllContinuationMutation(generation, continuationId, expected, async continuation => {
      await chrome.storage.local.set({ allFeedContinuation: { ...continuation, retryAttempts: scheduled.retryAttempts, retryAt: scheduled.retryAt } });
      retryPersisted = true;
      await chrome.alarms.create(ALL_CONTINUATION_ALARM_NAME, { when: retryAt });
      return { scheduled: true };
    });
    return !result.skipped;
  } catch (e) {
    const rollbackExpected = retryPersisted ? scheduled : expected;
    await settleAllContinuation(generation, continuationId, rollbackExpected);
    throw e;
  }
}

async function continueAllFeedInternal({ generation, continuationId, cursor, retryAttempts = 0, retryAt = '', fingerprintProbe = null }) {
  const workerToken = Symbol('continuation-worker');
  const workerController = typeof AbortController === 'function' ? new AbortController() : null;
  const prevWorker = activeContinuations.get(continuationId);
  if (prevWorker && prevWorker.controller) {
    prevWorker.controller.abort();
  }
  const workerEntry = {
    token: workerToken,
    controller: workerController,
    hasCommittedPage: false,
    lastProgressAt: Date.now()
  };
  activeContinuations.set(continuationId, workerEntry);

  let nextCursor = cursor;
  let committedCursor = cursor;
  let committedRetryAttempts = retryAttempts;
  let committedRetryAt = retryAt;
  let bufferedItems = [];
  let bufferedPages = 0;
  let bufferedNextCursor = '';
  const seenCursors = new Set();
  const pageDelayMs = Number.isFinite(globalThis.__AIHOT_TEST_PAGE_DELAY_MS)
    ? Math.max(0, Number(globalThis.__AIHOT_TEST_PAGE_DELAY_MS))
    : CONTINUATION_PAGE_DELAY_MS;

  const flushContinuationBuffer = async ({ terminal, reachedPageLimit, pendingCursor }) => {
    const itemsToPersist = bufferedItems;
    const expected = { cursor: committedCursor, retryAttempts: committedRetryAttempts, retryAt: committedRetryAt };
    let savedPendingEtag = '';
    const persisted = await commitAllContinuationMutation(generation, continuationId, expected, async continuation => {
      savedPendingEtag = continuation.pendingPage1Etag || '';
      const continuationStatus = terminal
        ? getSettledAllContinuationStatus(continuation, { active: false, retryAt: '' })
        : { ...continuation, cursor: pendingCursor, retryAttempts: 0, retryAt: '' };
      const nowIso = new Date().toISOString();
      const storedByMode = terminal
        ? asPlainObject((await chrome.storage.local.get('lastItemsPollAtByMode')).lastItemsPollAtByMode)
        : null;
      return persistFetchedItems(itemsToPersist, {
        notify: false,
        updateLastItems: false,
        updateBadge: false,
        discoveredAtByAlias: continuation.discoveredAtByAlias,
        retainUnmatchedWatchState: !terminal,
        isCurrent: () => getActiveAllContinuation(generation, continuationId, expected),
        storageUpdates: {
          allFeedContinuation: continuationStatus,
          ...(terminal ? {
            lastCheck: nowIso,
            failCount: 0,
            nextAllowedPollAt: '',
            manualBackoffUntil: '',
            pollBackoffScope: '',
            pollBackoffStatus: 0,
            allFullScanCooldownUntil: '',
            lastItemsPollAt: nowIso,
            lastItemsPollMode: 'all',
            lastItemsPollAtByMode: { ...storedByMode, all: nowIso }
          } : {})
        }
      });
    });
    if (persisted.skipped) return { skipped: true, savedPendingEtag: '' };
    bufferedItems = [];
    bufferedPages = 0;
    committedCursor = pendingCursor;
    committedRetryAttempts = 0;
    committedRetryAt = '';
    workerEntry.hasCommittedPage = true;
    workerEntry.lastProgressAt = Date.now();
    await runPostCommitSideEffect('continuation badge update', updateBadge);
    return { skipped: false, savedPendingEtag, reachedPageLimit, terminal };
  };

  try {
    for (let page = 1; page < ALL_MAX_PAGES && nextCursor; page++) {
      if (activeContinuations.get(continuationId)?.token !== workerToken) return;
      const expected = { cursor: committedCursor, retryAttempts: committedRetryAttempts, retryAt: committedRetryAt };
      if (!await getActiveAllContinuation(generation, continuationId, expected)) return;

      // Respect global backoff before each continuation page (skip on page 1 when explicitly resumed via retry).
      if (page > 1) {
        const { nextAllowedPollAt: backoffUntil = '' } = await chrome.storage.local.get('nextAllowedPollAt');
        const backoffMs = backoffUntil ? Date.parse(backoffUntil) : 0;
        if (Number.isFinite(backoffMs) && backoffMs > Date.now()) {
          if (bufferedItems.length > 0) {
            await flushContinuationBuffer({ terminal: false, reachedPageLimit: false, pendingCursor: nextCursor });
          }
          await runPostCommitSideEffect(
            'continuation backoff alarm rescheduling',
            () => chrome.alarms.create(ALL_CONTINUATION_ALARM_NAME, { when: backoffMs + 1000 })
          );
          return;
        }
        if (pageDelayMs > 0) await sleep(pageDelayMs);
      }

      if (seenCursors.has(nextCursor)) throw new Error('Repeated API cursor');
      seenCursors.add(nextCursor);

      const url = `${getApiUrl('all')}&cursor=${encodeURIComponent(nextCursor)}`;
      const pageResult = await fetchItemsPage(url, REQUEST_TIMEOUT_MS, workerController?.signal || null);
      if (activeContinuations.get(continuationId)?.token !== workerToken) return;
      if (pageResult.notModified) {
        // Unexpected 304 on a cursor page: stop cleanly without hitting Repeated API cursor.
        if (bufferedItems.length > 0) {
          await flushContinuationBuffer({ terminal: false, reachedPageLimit: false, pendingCursor: nextCursor });
        }
        await settleAllContinuation(generation, continuationId, {
          cursor: committedCursor,
          retryAttempts: committedRetryAttempts,
          retryAt: committedRetryAt
        });
        return;
      }
      const response = getV1Page(pageResult.json);
      if (!await getActiveAllContinuation(generation, continuationId, expected)) return;

      const items = [];
      for (let i = 0; i < response.items.length; i++) {
        const normalized = normalizeV1Item(response.items[i]);
        if (normalized) items.push(normalized);
      }
      bufferedItems.push(...items);
      bufferedPages++;
      bufferedNextCursor = response.nextCursor;

      const reachedPageLimit = response.hasMore && page === ALL_MAX_PAGES - 1;
      const terminal = !response.hasMore;
      const shouldFlush = page === 1 || terminal || reachedPageLimit || bufferedPages >= CONTINUATION_COMMIT_BATCH_PAGES;

      if (shouldFlush) {
        const flushed = await flushContinuationBuffer({
          terminal,
          reachedPageLimit,
          pendingCursor: response.nextCursor
        });
        if (flushed.skipped) return;
        if (terminal) {
          await runPostCommitSideEffect('continuation alarm cleanup', () => chrome.alarms.clear(ALL_CONTINUATION_ALARM_NAME));
          const probeToSave = fingerprintProbe && fingerprintProbe.etag
            ? fingerprintProbe
            : (flushed.savedPendingEtag ? { ok: true, changed: true, etag: flushed.savedPendingEtag, etagUrl: getApiUrl('all') } : null);
          if (probeToSave) saveDeferredAllFingerprintProbe(generation, probeToSave, continuationId);
          return;
        }
        if (reachedPageLimit) {
          await runPostCommitSideEffect(
            'continuation page-budget alarm scheduling',
            () => chrome.alarms.create(ALL_CONTINUATION_ALARM_NAME, { when: Date.now() + RETRY_AFTER_FALLBACK_MS })
          );
          return;
        }
      }

      nextCursor = response.nextCursor;
      retryAttempts = 0;
      retryAt = '';
    }
  } catch (e) {
    if (activeContinuations.get(continuationId)?.token !== workerToken) return;
    // Flush any already-fetched earlier pages before handling the error on the failed page.
    if (bufferedItems.length > 0 && bufferedNextCursor) {
      await flushContinuationBuffer({ terminal: false, reachedPageLimit: false, pendingCursor: bufferedNextCursor }).catch(() => {});
    }
    const expected = { cursor: committedCursor, retryAttempts: committedRetryAttempts, retryAt: committedRetryAt };
    if (!await getActiveAllContinuation(generation, continuationId, expected)) return;

    const status = e.status || e.response?.status || 0;
    const hasRetryAfter = Boolean(getResponseHeader(e.response, 'Retry-After').trim()) ||
      (Number.isFinite(Number(e.retryAfter)) && Number(e.retryAfter) > 0);

    if (status === 566 || status === 567) {
      await runStateMutation(() => recordBackoffWithoutFailCount(e));
      await settleAllContinuation(generation, continuationId, expected, { setFullScanCooldown: true });
      return;
    }

    if (status === 400 && e.code === 'invalid_cursor') {
      console.warn('[AI HOT] all feed continuation cursor expired, clearing continuation');
      await settleAllContinuation(generation, continuationId, expected, { setFullScanCooldown: true });
      return;
    }

    if (status === 406) {
      await runStateMutation(() => recordBackoffWithoutFailCount(e, 'auto'));
      await settleAllContinuation(generation, continuationId, expected, { setFullScanCooldown: true });
      return;
    }

    if ((status === 429 || status === 503) && hasRetryAfter && committedRetryAttempts < ALL_CONTINUATION_MAX_429_RETRIES) {
      await scheduleAllContinuationRetry(generation, continuationId, expected, getRetryAfterMs(e, status));
      return;
    }

    console.error('[AI HOT] all feed continuation error:', e);
    await settleAllContinuation(generation, continuationId, expected, { setFullScanCooldown: true });
  } finally {
    if (activeContinuations.get(continuationId)?.token === workerToken) {
      activeContinuations.delete(continuationId);
    }
  }
}

function continueAllFeed(continuation) {
  void continueAllFeedInternal(continuation)
    .catch(e => console.error('[AI HOT] all feed continuation failed:', e));
}

async function resumeAllFeedContinuation() {
  const stored = await chrome.storage.local.get([
    'allFeedContinuation',
    'feedMode',
    'nextAllowedPollAt',
    'pollBackoffScope',
    'pollBackoffStatus',
    'manualBackoffUntil'
  ]);
  const allFeedContinuation = normalizeContinuation(stored.allFeedContinuation);
  const feedMode = stored.feedMode;
  const expired = isContinuationExpired(allFeedContinuation);
  if (
    normalizeFeedMode(feedMode) !== 'all' ||
    allFeedContinuation.active !== true ||
    !allFeedContinuation.id ||
    !allFeedContinuation.cursor ||
    expired
  ) {
    await clearAllContinuationState(allFeedContinuation, expired ? { setFullScanCooldown: true } : {});
    return;
  }
  const existingWorker = activeContinuations.get(allFeedContinuation.id);
  if (existingWorker && existingWorker.hasCommittedPage && (Date.now() - existingWorker.lastProgressAt) < 30000) {
    // An active worker is already making healthy progress in this SW; defer safety alarm instead of duplicating requests.
    await runPostCommitSideEffect(
      'continuation active-worker alarm deferral',
      () => chrome.alarms.create(ALL_CONTINUATION_ALARM_NAME, { when: Date.now() + RETRY_AFTER_FALLBACK_MS })
    );
    return;
  }
  const nowMs = Date.now();
  const backoffMs = stored.nextAllowedPollAt ? Date.parse(stored.nextAllowedPollAt) : 0;
  const manualBackoffMs = stored.manualBackoffUntil ? Date.parse(stored.manualBackoffUntil) : 0;
  const isWafBackoff = Number(stored.pollBackoffStatus) === 566 || Number(stored.pollBackoffStatus) === 567;
  const hasActiveBackoff = Number.isFinite(backoffMs) && backoffMs > nowMs;
  const hasActiveManualBackoff = Number.isFinite(manualBackoffMs) && manualBackoffMs > nowMs;
  const isHardRateLimitBackoff = (hasActiveBackoff && (stored.pollBackoffScope === 'all' || isWafBackoff)) || hasActiveManualBackoff;
  if (isHardRateLimitBackoff) {
    const effectiveBackoffMs = Math.max(hasActiveBackoff ? backoffMs : 0, hasActiveManualBackoff ? manualBackoffMs : 0);
    const expiresMs = allFeedContinuation.expiresAt ? Date.parse(allFeedContinuation.expiresAt) : 0;
    const exceedsExpiry = Number.isFinite(expiresMs) && expiresMs > 0 && effectiveBackoffMs >= expiresMs;
    if (isWafBackoff || exceedsExpiry) {
      await clearAllContinuationState(allFeedContinuation, { setFullScanCooldown: true });
      return;
    }
    try {
      await chrome.alarms.create(ALL_CONTINUATION_ALARM_NAME, { when: effectiveBackoffMs + 1000 });
    } catch (e) {
      console.warn('[AI HOT] failed to defer all feed continuation alarm for backoff:', e);
      await clearAllContinuationState(allFeedContinuation, { setFullScanCooldown: true });
    }
    return;
  }
  const retryAt = new Date(allFeedContinuation.retryAt || 0).getTime();
  if (retryAt > Date.now()) {
    try {
      await chrome.alarms.create(ALL_CONTINUATION_ALARM_NAME, { when: retryAt });
    } catch (e) {
      console.warn('[AI HOT] failed to resume all feed continuation alarm:', e);
      await clearAllContinuationState(allFeedContinuation);
    }
    return;
  }
  continueAllFeed({
    generation: null,
    continuationId: allFeedContinuation.id,
    cursor: allFeedContinuation.cursor,
    retryAttempts: Number(allFeedContinuation.retryAttempts || 0),
    retryAt: allFeedContinuation.retryAt || ''
  });
}

function getSourceSwitchRollbackState(data) {
  return {
    history: asArray(data.history),
    readIds: asArray(data.readIds),
    lastItems: asArray(data.lastItems),
    watchNotifyState: asPlainObject(data.watchNotifyState),
    feedMode: normalizeFeedMode(data.feedMode),
    allFeedContinuation: normalizeContinuation(data.allFeedContinuation).active === true
      ? normalizeContinuation(data.allFeedContinuation)
      : { active: false },
    lastCheck: data.lastCheck || '',
    failCount: Number(data.failCount || 0),
    nextAllowedPollAt: data.nextAllowedPollAt || '',
    manualBackoffUntil: data.manualBackoffUntil || '',
    pollBackoffScope: data.pollBackoffScope || '',
    pollBackoffStatus: Number(data.pollBackoffStatus || 0),
    allFullScanCooldownUntil: data.allFullScanCooldownUntil || '',
    lastItemsPollAt: data.lastItemsPollAt || '',
    lastItemsPollMode: data.lastItemsPollMode || '',
    lastItemsPollAtByMode: asPlainObject(data.lastItemsPollAtByMode),
    selectedChangesCursor: data.selectedChangesCursor || ''
  };
}

async function restoreStaleSourceSwitch(rollbackState, previousRevision) {
  const restoredRevision = nextHistoryRevision(previousRevision);
  const payload = { ...rollbackState, historyRevision: restoredRevision };
  let cause;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await chrome.storage.local.set(payload);
      updateHistoryCaches(payload.history, restoredRevision);
      return;
    } catch (e) {
      cause = e;
    }
  }
  const error = new Error('Failed to restore stale source switch');
  error.cause = cause;
  error.sourceSwitchCompensationFailed = true;
  throw error;
}

async function resetAndPollInternal(feedMode, generation, capabilities = {}, signal = null) {
  await assertNotInBackoff();
  console.log(`[AI HOT] resetAndPoll feedMode=${feedMode}`);
  try {
    const { historyDays = DEFAULT_HISTORY_DAYS, selectedChangesCursor: existingSelectedCursor = '' } =
      await chrome.storage.local.get(['historyDays', 'selectedChangesCursor']);
    const normalizedHistoryDays = normalizeHistoryDays(historyDays);
    const cutoff = Date.now() - Math.max(normalizedHistoryDays, MAX_HISTORY_DAYS) * 24 * 60 * 60 * 1000;
    const mode = normalizeFeedMode(feedMode);
    // When switching to selected with an existing ledger cursor, pre-seed fresh cursor BEFORE fetchItems
    // so there is zero CDN cache gap and stale multi-day cursors are replaced.
    const preSeededSelectedCursor = mode === 'selected' && existingSelectedCursor
      ? await fetchSelectedSnapshotCursor(signal)
      : '';
    if (generation !== sourceSwitchGeneration) return { stale: true };

    const allItems = await fetchItems({
      mode,
      cutoff,
      maxPages: mode === 'all' ? 1 : getMaxPages(mode),
      bypassEtag: Boolean(preSeededSelectedCursor),
      signal
    });
    if (generation !== sourceSwitchGeneration) return { stale: true };

    let nextSelectedCursor = preSeededSelectedCursor;
    if (
      mode === 'selected' &&
      !nextSelectedCursor &&
      !allItems.truncated &&
      !allItems.notModified &&
      allItems.schemaVersion >= 1
    ) {
      nextSelectedCursor = await fetchSelectedSnapshotCursor(signal);
      if (generation !== sourceSwitchGeneration) return { stale: true };
    }

    const discoveredAt = new Date().toISOString();
    const hasContinuation = mode === 'all' && allItems.truncated && allItems.nextCursor;
    const fingerprintProbe = {
      ok: true,
      changed: true,
      etag: allItems.etag || '',
      etagUrl: getApiUrl(mode),
      freshUntil: allItems.freshUntil || 0
    };
    const committed = await runStateMutation(async () => {
      if (generation !== sourceSwitchGeneration) return { stale: true };
      const stored = await chrome.storage.local.get([...SOURCE_SWITCH_STORAGE_KEYS, 'historyDays', 'watchRules']);
      const previousHistory = asArray(stored.history);
      const committedHistoryDays = stored.historyDays ?? DEFAULT_HISTORY_DAYS;
      const readIds = asArray(stored.readIds);
      const watchRules = asArray(stored.watchRules);
      const watchNotifyState = asPlainObject(stored.watchNotifyState);
      if (generation !== sourceSwitchGeneration) return { stale: true };
      const rollbackState = getSourceSwitchRollbackState(stored);

      const canonical = upsertCanonicalItems({ history: previousHistory, readIds, watchRules, watchNotifyState }, allItems, {
        mode,
        discoveredAt,
        matchedAt: discoveredAt,
        historyDays: normalizeHistoryDays(committedHistoryDays),
        completeSelectedSnapshot: isCompleteSelectedSnapshot(
          allItems,
          mode,
          capabilities.supportsConsistentSelectedSnapshot === true || SUPPORTS_CONSISTENT_SELECTED_SNAPSHOT
        ),
        skipBound: true
      });
      const watchItems = canonical.inserted.filter(item => item.watchMatched === true);
      const normalItems = canonical.inserted.filter(item => item.watchMatched !== true);
      const nextGeneration = feedModeGeneration + 1;
      const continuationId = getContinuationId();
      const continuation = hasContinuation
        ? { generation: nextGeneration, continuationId, cursor: allItems.nextCursor, fingerprintProbe }
        : null;
      if (generation !== sourceSwitchGeneration) return { stale: true };
      const nowIso = new Date().toISOString();
      const completedFullSwitch = !allItems.notModified && !allItems.truncated;
      const persistedPayload = await persistCanonicalState({
        history: canonical.history,
        readIds: canonical.readIds,
        lastItems: [...watchItems, ...normalItems].slice(0, 5),
        watchNotifyState: pruneWatchNotifyState(canonical.history, canonical.watchNotifyState),
        previousHistoryRevision: stored.historyRevision,
        feedMode: mode,
        allFeedContinuation: continuation
          ? getActiveAllContinuationStatus(allItems.nextCursor, continuationId, allItems.etag || '')
          : { active: false },
        lastCheck: nowIso,
        failCount: 0,
        nextAllowedPollAt: '',
        manualBackoffUntil: '',
        pollBackoffScope: '',
        pollBackoffStatus: 0,
        ...(mode === 'all' ? { allFullScanCooldownUntil: '' } : {}),
        ...(mode === 'selected' && nextSelectedCursor && !allItems.truncated && !allItems.notModified ? { selectedChangesCursor: nextSelectedCursor } : {}),
        ...(completedFullSwitch ? {
          lastItemsPollAt: nowIso,
          lastItemsPollMode: mode,
          lastItemsPollAtByMode: { ...asPlainObject(stored.lastItemsPollAtByMode), [mode]: nowIso }
        } : (allItems.truncated ? {
          lastItemsPollAtByMode: { ...asPlainObject(stored.lastItemsPollAtByMode), [mode]: '' }
        } : {}))
      });
      if (generation !== sourceSwitchGeneration) {
        await restoreStaleSourceSwitch(rollbackState, persistedPayload.historyRevision);
        return { stale: true };
      }
      feedModeGeneration = nextGeneration;
      return { continuation, nextHistory: persistedPayload.history, nextGeneration };
    });
    if (committed.stale) return committed;

    console.log(`[AI HOT] resetAndPoll done, ${committed.nextHistory.length} items from ${allItems.length} fetched`);
    await runPostCommitSideEffect('source-switch continuation alarm cleanup', () => chrome.alarms.clear(ALL_CONTINUATION_ALARM_NAME));
    if (committed.continuation) {
      await runPostCommitSideEffect('source-switch continuation alarm scheduling', () => chrome.alarms.create(ALL_CONTINUATION_ALARM_NAME, { when: Date.now() + RETRY_AFTER_FALLBACK_MS }));
      continueAllFeed(committed.continuation);
    } else if (mode === 'all') {
      saveDeferredAllFingerprintProbe(committed.nextGeneration, fingerprintProbe);
    } else if (!allItems.truncated) {
      void Promise.resolve(fingerprintProbe)
        .then(probe => runStateMutation(async () => {
          if (generation !== sourceSwitchGeneration) return;
          const { feedMode: committedMode } = await chrome.storage.local.get('feedMode');
          if (normalizeFeedMode(committedMode) !== mode) return;
          await saveFingerprintProbe(probe);
        }))
        .catch(e => console.warn('[AI HOT] deferred fingerprint save failed:', e));
    }
    await runPostCommitSideEffect('source-switch badge update', updateBadge);
    return { stale: false };
  } catch (e) {
    if (e.sourceSwitchCompensationFailed) throw e;
    if (generation !== sourceSwitchGeneration) return { stale: true };
    if (e.backoff) throw e;
    console.error(`[AI HOT] resetAndPoll error:`, e);
    const backoff = await runStateMutation(() => recordApiFailure(e));
    const manualWaitUntil = backoff.manualBackoffUntil || (backoff.enforceManual ? backoff.nextAllowedPollAt : '');
    if (manualWaitUntil) {
      e.nextAllowedPollAt = manualWaitUntil;
    }
    throw e;
  }
}

function resetAndPoll(feedMode) {
  const generation = ++sourceSwitchGeneration;
  if (activeSourceSwitchController) {
    activeSourceSwitchController.abort();
  }
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  activeSourceSwitchController = controller;
  return ensureCanonicalHistoryMigration()
    .then(() => resetAndPollInternal(feedMode, generation, {}, controller?.signal || null))
    .finally(() => {
      if (activeSourceSwitchController === controller) activeSourceSwitchController = null;
    });
}

chrome.notifications.onClicked.addListener((notificationId) => runMigratedStateMutation(async () => {
  if (notificationId && notificationId.startsWith('aihot-')) {
    const stored = await chrome.storage.local.get(['lastItems', 'notificationMetaMap', 'notificationUrlMap', 'notificationStateKeyMap']);
    const lastItems = asArray(stored.lastItems);
    const meta = asPlainObject(stored.notificationMetaMap)[notificationId];
    const urlMap = asPlainObject(stored.notificationUrlMap);
    const stateKeyMap = asPlainObject(stored.notificationStateKeyMap);
    const mappedUrl = meta?.url || urlMap[notificationId] || '';
    const url = getSafeHttpsUrl(mappedUrl || lastItems[0]?.url);
    if (url) {
      await chrome.tabs.create({ url });
      // Opening from a notification counts as reading, matching the popup.
      const stateKey = meta?.stateKey || stateKeyMap[notificationId] || '';
      await markItemsRead([stateKey, url], { skipBadge: true });
      await runPostCommitSideEffect('notification click badge update', updateBadge);
      await forgetNotificationUrl(notificationId);
    }
  }
}).catch(e => console.warn('[AI HOT] notification click failed:', e)));

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm || !alarm.name) return;
  if (alarm.name === ALL_CONTINUATION_ALARM_NAME) {
    return runMigratedStateMutation(resumeAllFeedContinuation);
  }
  if (alarm.name === CONFIG_SYNC_ALARM_NAME) {
    return runPostCommitSideEffect('alarm pending config sync flush', flushPendingConfigSync);
  }
  if (alarm.name === ALARM_NAME) {
    const watchCycle = { attempted: new Set(), sent: 0 };
    return pollForUpdates(watchCycle)
      .then(() => runMigratedStateMutation(() => checkWatchRemindersInternal(getCycleWatchNotificationBudget(watchCycle.sent), watchCycle)))
      .then(result => runPostCommitSideEffect('alarm pending config sync flush', flushPendingConfigSync).then(() => result));
  }
});

const syncProviderRegistry = createProviderRegistry([createChromeSyncProvider()]);
let configSyncDebounceTimer = null;

function getClientVersion() {
  try {
    return chrome.runtime.getManifest?.().version || '';
  } catch (_e) {
    return '';
  }
}

async function readConfigSyncState() {
  const data = await chrome.storage.local.get(SYNC_STATE_STORAGE_KEY);
  return normalizeSyncState(data[SYNC_STATE_STORAGE_KEY]);
}

async function writeConfigSyncState(patch = {}) {
  const current = await readConfigSyncState();
  const next = normalizeSyncState({ ...current, ...patch });
  await chrome.storage.local.set({ [SYNC_STATE_STORAGE_KEY]: next });
  return next;
}

function getActiveSyncProvider(syncState) {
  if (!syncState || !syncState.enabled) return null;
  return syncProviderRegistry.get(syncState.activeProvider);
}

function canonicalizeWatchRulesForCompare(rules) {
  return normalizeWatchRuleList(asArray(rules)).map(rule => ({
    id: rule.id || '',
    source: rule.source || '',
    author: rule.author || '',
    keywords: Array.isArray(rule.keywords) ? rule.keywords : [],
    enabled: rule.enabled !== false
  }));
}

function hasSyncPayloadChange(changes) {
  if (!changes || typeof changes !== 'object') return false;
  if (Object.prototype.hasOwnProperty.call(changes, SYNC_META_KEY)) return true;
  const keys = Object.keys(changes);
  for (let i = 0; i < keys.length; i++) {
    if (keys[i].startsWith(SYNC_CHUNK_PREFIX)) return true;
  }
  return false;
}

async function clearPendingConfigSyncAlarm() {
  if (chrome.alarms && typeof chrome.alarms.clear === 'function') {
    await chrome.alarms.clear(CONFIG_SYNC_ALARM_NAME).catch(() => {});
  }
}

async function commitIncomingConfigSettings(nextSettings, options = {}) {
  const normalized = normalizeSyncSettings(nextSettings);
  const prevRaw = await chrome.storage.local.get(SYNC_CONFIG_KEYS);
  const prev = normalizeSyncSettings(prevRaw);
  const now = new Date().toISOString();
  const updatedAt = options.updatedAt || now;
  const nextHash = options.syncedHash || computeSettingsHash(normalized);

  const alarmChanged = prev.enabled !== normalized.enabled || prev.interval !== normalized.interval;
  const feedModeChanged = prev.feedMode !== normalized.feedMode;
  const watchRulesChanged = JSON.stringify(canonicalizeWatchRulesForCompare(prev.watchRules)) !==
    JSON.stringify(canonicalizeWatchRulesForCompare(normalized.watchRules));
  const badgeChanged = prev.historyDays !== normalized.historyDays || prev.watchOnly !== normalized.watchOnly || feedModeChanged || watchRulesChanged;

  const { watchRules: nextWatchRules, ...otherSettings } = normalized;
  await chrome.storage.local.set(otherSettings);
  if (watchRulesChanged) {
    await saveWatchRules(nextWatchRules);
  } else if (!Array.isArray(prevRaw.watchRules)) {
    await chrome.storage.local.set({ watchRules: nextWatchRules });
  }
  const syncStatePatch = {
    localUpdatedAt: updatedAt,
    pendingPush: options.markSynced === false,
    lastError: ''
  };
  if (options.markSynced === false) {
    syncStatePatch.lastSyncedHash = '';
  } else {
    syncStatePatch.lastSyncAt = now;
    syncStatePatch.lastSyncedHash = nextHash;
  }
  await writeConfigSyncState(syncStatePatch);
  if (options.markSynced !== false) {
    await clearPendingConfigSyncAlarm();
  }

  return {
    settings: normalized,
    alarmChanged,
    feedModeChanged,
    badgeChanged
  };
}

// Must be called OUTSIDE stateMutationQueue to avoid re-entrant deadlock with resetAndPoll.
async function runConfigPostCommitEffects(effects) {
  if (!effects) return;
  if (effects.alarmChanged) {
    await runPostCommitSideEffect('sync config alarm update', () => runMigratedStateMutation(setupAlarm));
  }
  if (effects.feedModeChanged) {
    await runPostCommitSideEffect('sync config feedMode update', () => resetAndPoll(effects.settings.feedMode));
  }
  if (effects.badgeChanged) {
    await runPostCommitSideEffect('sync config badge update', updateBadge);
  }
}

async function pushLocalConfigToSync(options = {}) {
  const syncState = await readConfigSyncState();
  const provider = getActiveSyncProvider(syncState);
  if (!provider) return { ok: true, skipped: true, reason: 'disabled' };
  const status = await provider.getStatus();
  if (!status || !status.available) return { ok: true, skipped: true, reason: 'unavailable' };

  const localRaw = await chrome.storage.local.get(SYNC_CONFIG_KEYS);
  const localHash = computeSettingsHash(localRaw);
  if (!options.force && !syncState.pendingPush && syncState.lastSyncedHash && localHash === syncState.lastSyncedHash) {
    return { ok: true, skipped: true, reason: 'unchanged' };
  }

  const now = new Date().toISOString();
  const snapshot = buildConfigSnapshot(localRaw, {
    updatedAt: options.updatedAt || syncState.localUpdatedAt || now,
    clientVersion: getClientVersion()
  });

  try {
    const pushed = await provider.push(snapshot);
    const nextState = await writeConfigSyncState({
      localUpdatedAt: snapshot.updatedAt,
      lastSyncAt: now,
      lastSyncedHash: pushed.revision || localHash,
      pendingPush: false,
      lastError: ''
    });
    await clearPendingConfigSyncAlarm();
    return { ok: true, syncState: nextState, revision: pushed.revision || localHash };
  } catch (e) {
    const errorMessage = e && e.message ? e.message : '配置同步失败';
    await writeConfigSyncState({ lastError: errorMessage, pendingPush: true });
    console.warn('[AI HOT] config sync push failed:', e);
    return { ok: false, error: errorMessage };
  }
}

function scheduleDebouncedConfigSync() {
  if (configSyncDebounceTimer) {
    clearTimeout(configSyncDebounceTimer);
  }
  if (chrome.alarms && typeof chrome.alarms.create === 'function') {
    Promise.resolve(chrome.alarms.create(CONFIG_SYNC_ALARM_NAME, { when: Date.now() + CONFIG_SYNC_ALARM_DELAY_MS }))
      .catch(() => {});
  }
  configSyncDebounceTimer = setTimeout(() => {
    configSyncDebounceTimer = null;
    runMigratedStateMutation(() => pushLocalConfigToSync())
      .catch(e => console.warn('[AI HOT] debounced config sync failed:', e));
  }, SYNC_DEBOUNCE_MS);
}

async function flushPendingConfigSync() {
  const syncState = await runMigratedStateMutation(readConfigSyncState);
  if (!syncState.enabled || !syncState.pendingPush) {
    await clearPendingConfigSyncAlarm();
    return { ok: true, skipped: true };
  }
  // If remote still matches our lastSyncedHash, no other device diverged: push directly without clock-skew rollback.
  if (syncState.lastSyncedHash) {
    const provider = getActiveSyncProvider(syncState);
    if (provider) {
      const status = await provider.getStatus().catch(() => null);
      if (status && status.available) {
        try {
          const remote = await provider.pull();
          if (!remote || !remote.snapshot || remote.revision === syncState.lastSyncedHash) {
            return await runMigratedStateMutation(async () => {
              const latest = await readConfigSyncState();
              if (!latest.enabled || !latest.pendingPush || latest.lastSyncedHash !== syncState.lastSyncedHash) {
                if (!latest.enabled || !latest.pendingPush) {
                  await clearPendingConfigSyncAlarm();
                }
                return { ok: true, skipped: true };
              }
              return pushLocalConfigToSync({
                force: true,
                updatedAt: latest.localUpdatedAt || new Date().toISOString()
              });
            });
          }
        } catch (_e) {
          // Fall through to full reconcileConfigSync for uniform error recording.
        }
      }
    }
  }
  return reconcileConfigSync();
}

async function reconcileConfigSyncInternal() {
  const syncState = await readConfigSyncState();
  const provider = getActiveSyncProvider(syncState);
  if (!provider) return { ok: true, action: 'disabled', effects: null };
  const status = await provider.getStatus();
  if (!status || !status.available) return { ok: true, action: 'unavailable', effects: null };

  try {
    const localRaw = await chrome.storage.local.get(SYNC_CONFIG_KEYS);
    const remote = await provider.pull();
    const decision = resolveInitialSyncAction({
      localRaw,
      localUpdatedAt: syncState.localUpdatedAt,
      remoteSnapshot: remote ? remote.snapshot : null
    });

    if (decision.action === 'push') {
      const result = await pushLocalConfigToSync({ force: true, updatedAt: syncState.localUpdatedAt || new Date().toISOString() });
      return { ok: result.ok, action: 'push', reason: decision.reason, effects: null };
    }
    if (decision.action === 'pull' && remote) {
      const effects = await commitIncomingConfigSettings(remote.snapshot.settings, {
        updatedAt: remote.snapshot.updatedAt,
        syncedHash: remote.revision,
        markSynced: true
      });
      return { ok: true, action: 'pull', reason: decision.reason, effects };
    }
    if (remote && (!syncState.lastSyncedHash || syncState.lastError || syncState.pendingPush)) {
      await writeConfigSyncState({
        lastSyncAt: new Date().toISOString(),
        lastSyncedHash: remote.revision || decision.localHash,
        pendingPush: false,
        lastError: ''
      });
      await clearPendingConfigSyncAlarm();
    }
    return { ok: true, action: 'noop', reason: decision.reason, effects: null };
  } catch (e) {
    const errorMessage = e && e.message ? e.message : '同步检查失败';
    await writeConfigSyncState({ lastError: errorMessage });
    console.warn('[AI HOT] reconcile config sync failed:', e);
    return { ok: false, error: errorMessage, effects: null };
  }
}

async function reconcileConfigSync() {
  const result = await runMigratedStateMutation(reconcileConfigSyncInternal);
  if (result && result.effects) {
    await runConfigPostCommitEffects(result.effects);
  }
  return result;
}

async function handleRemoteSyncChangeInternal(changes) {
  if (!hasSyncPayloadChange(changes)) return { ok: true, skipped: true, effects: null };
  const syncState = await readConfigSyncState();
  if (!syncState.enabled || syncState.activeProvider !== 'chrome-sync') {
    return { ok: true, skipped: true, effects: null };
  }
  const provider = getActiveSyncProvider(syncState);
  if (!provider) return { ok: true, skipped: true, effects: null };

  try {
    const remote = await provider.pull();
    if (!remote || !remote.snapshot) return { ok: true, skipped: true, effects: null };
    if (syncState.lastSyncedHash && remote.revision === syncState.lastSyncedHash) {
      return { ok: true, skipped: true, reason: 'self-echo', effects: null };
    }
    const remoteMs = Date.parse(remote.snapshot.updatedAt || '');
    const localMs = Date.parse(syncState.localUpdatedAt || '');
    if (syncState.pendingPush && Number.isFinite(localMs) && (!Number.isFinite(remoteMs) || localMs > remoteMs)) {
      return { ok: true, skipped: true, reason: 'local-pending-newer', effects: null };
    }
    const localRaw = await chrome.storage.local.get(SYNC_CONFIG_KEYS);
    const localHash = computeSettingsHash(localRaw);
    if (remote.revision === localHash) {
      await writeConfigSyncState({
        lastSyncAt: new Date().toISOString(),
        lastSyncedHash: remote.revision,
        pendingPush: false,
        lastError: ''
      });
      await clearPendingConfigSyncAlarm();
      return { ok: true, skipped: true, reason: 'unchanged', effects: null };
    }
    const effects = await commitIncomingConfigSettings(remote.snapshot.settings, {
      updatedAt: remote.snapshot.updatedAt,
      syncedHash: remote.revision,
      markSynced: true
    });
    return { ok: true, applied: true, effects };
  } catch (e) {
    const errorMessage = e && e.message ? e.message : '拉取云端配置失败';
    await writeConfigSyncState({ lastError: errorMessage });
    console.warn('[AI HOT] remote sync apply failed:', e);
    return { ok: false, error: errorMessage, effects: null };
  }
}

async function handleRemoteSyncChange(changes) {
  const result = await runMigratedStateMutation(() => handleRemoteSyncChangeInternal(changes));
  if (result && result.effects) {
    await runConfigPostCommitEffects(result.effects);
  }
  return result;
}

async function importConfigSnapshotFromRaw(raw) {
  const parsed = parseConfigSnapshot(raw);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error };
  }
  const outcome = await runMigratedStateMutation(async () => {
    const now = new Date().toISOString();
    const effects = await commitIncomingConfigSettings(parsed.snapshot.settings, {
      updatedAt: now,
      markSynced: false
    });
    const pushResult = await pushLocalConfigToSync({ force: true, updatedAt: now });
    const syncState = await readConfigSyncState();
    return {
      ok: true,
      settings: effects.settings,
      effects,
      warning: parsed.warning || '',
      syncError: pushResult && pushResult.ok === false ? pushResult.error : '',
      syncState
    };
  });
  if (outcome && outcome.effects) {
    await runConfigPostCommitEffects(outcome.effects);
  }
  const { effects: _effects, ...publicOutcome } = outcome;
  return publicOutcome;
}

async function setupAlarm(options = {}) {
  const config = await getConfig();
  await chrome.alarms.clear(ALARM_NAME);
  if (config.enabled) {
    const delayInMinutes = Number.isFinite(options.delayInMinutes) && options.delayInMinutes > 0
      ? options.delayInMinutes
      : 0.1;
    await chrome.alarms.create(ALARM_NAME, { delayInMinutes, periodInMinutes: config.interval });
  }
}

async function ensurePollAlarmScheduled() {
  if (!chrome.alarms || typeof chrome.alarms.get !== 'function') return;
  const config = await getConfig();
  if (!config.enabled) return;
  const existing = await chrome.alarms.get(ALARM_NAME);
  if (!existing) {
    await chrome.alarms.create(ALARM_NAME, { delayInMinutes: config.interval, periodInMinutes: config.interval });
  }
}

async function handleInstalled(details) {
  console.log(`[AI HOT] extension ${details.reason}`);
  await migrateReadAllBefore();
  let configInterval = DEFAULT_INTERVAL;
  let initialFetchSucceeded = false;
  if (details.reason === 'install') {
    try {
      const stored = await chrome.storage.local.get([
        'feedMode',
        'historyDays',
        'history',
        'historyRevision',
        'readIds',
        'watchRules',
        'watchNotifyState',
        'interval'
      ]);
      configInterval = Math.max(Number(stored.interval) || DEFAULT_INTERVAL, MIN_INTERVAL);
      const mode = normalizeFeedMode(stored.feedMode);
      const historyDays = stored.historyDays ?? DEFAULT_HISTORY_DAYS;
      const cutoff = Date.now() - Math.max(normalizeHistoryDays(historyDays), MAX_HISTORY_DAYS) * 24 * 60 * 60 * 1000;
      const allItems = await fetchItems({ mode, cutoff, maxPages: Math.min(getMaxPages(mode), SELECTED_MAX_PAGES) });
      const discoveredAt = new Date().toISOString();
      const canonical = upsertCanonicalItems({
        history: asArray(stored.history),
        readIds: asArray(stored.readIds),
        watchRules: asArray(stored.watchRules),
        watchNotifyState: asPlainObject(stored.watchNotifyState)
      }, allItems, {
        mode,
        discoveredAt,
        matchedAt: discoveredAt,
        historyDays: normalizeHistoryDays(historyDays),
        skipBound: true
      });
      await persistCanonicalState({
        history: canonical.history,
        readIds: canonical.readIds,
        watchNotifyState: canonical.watchNotifyState,
        previousHistoryRevision: stored.historyRevision
      });
      if (!allItems.truncated && !allItems.notModified) {
        await saveFingerprintProbe({
          etag: allItems.etag || '',
          etagUrl: getApiUrl(mode),
          freshUntil: allItems.freshUntil || 0
        });
        await commitSuccessfulItemsPoll({ now: discoveredAt, mode });
      } else {
        await chrome.storage.local.set({ lastCheck: discoveredAt });
      }
      initialFetchSucceeded = true;
    } catch (e) {
      console.warn('[AI HOT] failed to fetch initial items:', e);
      const status = e?.status || e?.response?.status || 0;
      if (status === 429 || status === 566 || status === 567) {
        await recordBackoffWithoutFailCount(e);
      }
      await chrome.storage.local.set({ lastCheck: new Date().toISOString() });
    }
  } else {
    const { lastCheck: existingLastCheck = '' } = await chrome.storage.local.get('lastCheck');
    if (!existingLastCheck) {
      await chrome.storage.local.set({ lastCheck: new Date().toISOString() });
    }
  }
  await updateBadge();
  await setupAlarm(details.reason === 'install' && initialFetchSucceeded ? { delayInMinutes: configInterval } : {});
}

function runWakeInit() {
  if (!wakeInitPromise) {
    wakeInitPromise = runMigratedStateMutation(async () => {
      await recoverAllFeedContinuationStatus();
      await runPostCommitSideEffect('sw wake alarm check', ensurePollAlarmScheduled);
    })
      .then(() => runPostCommitSideEffect('sw wake pending config sync flush', flushPendingConfigSync))
      .catch(e => console.warn('[AI HOT] failed to initialize canonical history:', e));
  }
  return wakeInitPromise;
}

chrome.runtime.onInstalled.addListener((details) => runMigratedStateMutation(() => handleInstalled(details)).then(() => runPostCommitSideEffect('initial config sync', reconcileConfigSync)));

chrome.runtime.onStartup.addListener(() => runMigratedStateMutation(async () => {
  await migrateReadAllBefore();
  await runPostCommitSideEffect('startup badge update', updateBadge);
  await recoverAllFeedContinuationStatus();
  await setupAlarm();
}).then(() => runPostCommitSideEffect('startup config sync', reconcileConfigSync)));

void runWakeInit();

function buildPollErrorResponse(error) {
  const status = Number(error?.status);
  return {
    ok: false,
    error: String(error?.message || error || 'unknown error'),
    ...(Number.isFinite(status) && status > 0 ? { status } : {}),
    ...(error?.code ? { code: String(error.code) } : {}),
    ...(error?.requestId ? { requestId: String(error.requestId) } : {}),
    ...(error?.backoff ? { backoff: true } : {}),
    ...(error?.partial ? { partial: true } : {}),
    ...(error?.nextAllowedPollAt ? { nextAllowedPollAt: error.nextAllowedPollAt } : {})
  };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'openItem') {
    openItem(msg.url, msg.ids || msg.urls || msg.id)
      .then(result => sendResponse(result))
      .catch((e) => sendResponse({ ok: false, reason: 'tab-create-failed', error: e.message }));
    return true;
  }
  if (msg.type === 'configChanged') {
    runMigratedStateMutation(setupAlarm)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'pollNow') {
    manualPoll()
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse(buildPollErrorResponse(e)));
    return true;
  }
  if (msg.type === 'feedModeChanged') {
    resetAndPoll(msg.feedMode)
      .then(result => sendResponse(result?.stale ? { ok: false, stale: true } : { ok: true }))
      .catch((e) => sendResponse(buildPollErrorResponse(e)));
    return true;
  }
  if (msg.type === 'markWatchViewed') {
    runMigratedStateMutation(() => markWatchViewed(msg.urls || msg.url))
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'markItemsRead') {
    runMigratedStateMutation(() => markItemsRead(msg.ids || msg.urls || msg.id || msg.url))
      .then(readIds => sendResponse({ ok: true, readIds }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'saveWatchRules') {
    runMigratedStateMutation(() => saveWatchRules(msg.watchRules || msg.rules))
      .then(watchRules => sendResponse({ ok: true, watchRules }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'markAllRead') {
    runMigratedStateMutation(async () => {
      if (!msg.readAllBefore || !Number.isFinite(new Date(msg.readAllBefore).getTime())) throw new Error('Invalid readAllBefore');
      if (msg.scope === 'watch') {
        await markWatchItemsReadBefore(msg.readAllBefore);
        await runPostCommitSideEffect('mark-watch-read badge update', updateBadge);
        return '';
      }
      const readAllBefore = await advanceReadAllBefore(msg.readAllBefore, true);
      await runPostCommitSideEffect('mark-all-read badge update', updateBadge);
      return readAllBefore;
    })
      .then(readAllBefore => sendResponse({ ok: true, readAllBefore }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'getConfigSyncState') {
    // Pure read-only status query: do not block behind stateMutationQueue.
    ensureCanonicalHistoryMigration()
      .then(async () => {
        const syncState = await readConfigSyncState();
        const provider = syncProviderRegistry.get(syncState.activeProvider);
        const providerStatus = provider ? await provider.getStatus() : { available: false, connected: false };
        return { syncState, providerStatus };
      })
      .then(result => sendResponse({ ok: true, ...result }))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'setBrowserSyncEnabled') {
    (async () => {
      const enabled = msg.enabled === true;
      await runMigratedStateMutation(() => writeConfigSyncState({ enabled, lastError: '' }));
      let reconciledAction = 'disabled';
      if (enabled) {
        const res = await reconcileConfigSync();
        reconciledAction = res && res.action ? res.action : 'noop';
      }
      const syncState = await runMigratedStateMutation(readConfigSyncState);
      return { ok: true, syncState, reconciledAction };
    })()
      .then(result => sendResponse(result))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === 'importConfigSnapshot') {
    importConfigSnapshotFromRaw(msg.raw)
      .then(result => sendResponse(result))
      .catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
});

// 数据变化时自动更新 badge 与配置同步
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'sync') {
    if (hasSyncPayloadChange(changes)) {
      handleRemoteSyncChange(changes)
        .catch(e => console.warn('[AI HOT] failed to handle remote config sync:', e));
    }
    return;
  }
  if (areaName && areaName !== 'local') return;
  if (changes.history) {
    const newRev = changes.historyRevision?.newValue;
    if (!Number.isInteger(newRev)) {
      invalidateHistoryCaches();
    } else {
      if (cachedHistoryAliases && cachedHistoryAliases.revision !== newRev) {
        cachedHistoryAliases = null;
      }
      if (cachedHistoryIds && cachedHistoryIds.revision !== newRev) {
        cachedHistoryIds = null;
      }
    }
  }
  if (changes.history || changes.readIds || changes.readAllBefore || changes.readAllBeforeByMode || changes.feedMode || changes.historyDays || changes.watchOnly || changes.watchRules) {
    ensureCanonicalHistoryMigration()
      .then(() => updateBadge())
      .catch(e => console.warn('[AI HOT] failed to update badge:', e));
  }
  if (SYNC_CONFIG_KEYS.some(key => Object.prototype.hasOwnProperty.call(changes, key))) {
    runMigratedStateMutation(async () => {
      const syncState = await readConfigSyncState();
      const localRaw = await chrome.storage.local.get(SYNC_CONFIG_KEYS);
      const localHash = computeSettingsHash(localRaw);
      if (syncState.lastSyncedHash && localHash === syncState.lastSyncedHash) {
        return false;
      }
      await writeConfigSyncState({
        localUpdatedAt: new Date().toISOString(),
        pendingPush: true
      });
      return syncState.enabled;
    })
      .then(shouldSchedule => {
        if (shouldSchedule) scheduleDebouncedConfigSync();
      })
      .catch(e => console.warn('[AI HOT] failed to schedule config sync:', e));
  }
});

if (typeof module === 'object' && module.exports) {
  module.exports = {
    isCompleteSelectedSnapshot,
    migrateCanonicalHistoryState,
    boundCanonicalStorageState,
    persistCanonicalState,
    reconcileConfigSyncForTest: () => reconcileConfigSync(),
    handleRemoteSyncChangeForTest: changes => handleRemoteSyncChange(changes),
    importConfigSnapshotForTest: raw => importConfigSnapshotFromRaw(raw),
    pushLocalConfigToSyncForTest: options => runMigratedStateMutation(() => pushLocalConfigToSync(options)),
    flushPendingConfigSyncForTest: () => flushPendingConfigSync(),
    resetAndPollForTest(feedMode, capabilities = {}) {
      const generation = ++sourceSwitchGeneration;
      return ensureCanonicalHistoryMigration()
        .then(() => resetAndPollInternal(feedMode, generation, capabilities));
    }
  };
}
