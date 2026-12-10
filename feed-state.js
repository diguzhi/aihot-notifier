(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.FeedState = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  const DEFAULT_HISTORY_DAYS = 1;
  const MAX_HISTORY_DAYS = 7;

  function normalizeFeedMode(mode) {
    return mode === 'selected' ? 'selected' : 'all';
  }

  function normalizeHistoryDays(value) {
    const days = Number(value);
    return Math.min(Math.max(Number.isFinite(days) && days > 0 ? days : DEFAULT_HISTORY_DAYS, 1), MAX_HISTORY_DAYS);
  }

  function isVisibleInFeedMode(item, mode) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    return normalizeFeedMode(mode) === 'all' || item.selected === true;
  }

  function projectHistory(history, mode) {
    if (!Array.isArray(history)) return [];
    const normalizedMode = normalizeFeedMode(mode);
    const result = [];
    if (normalizedMode === 'all') {
      for (let i = 0; i < history.length; i++) {
        const item = history[i];
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          result.push(item);
        }
      }
      return result;
    }
    for (let i = 0; i < history.length; i++) {
      const item = history[i];
      if (item && typeof item === 'object' && !Array.isArray(item) && item.selected === true) {
        result.push(item);
      }
    }
    return result;
  }

  return { normalizeFeedMode, normalizeHistoryDays, isVisibleInFeedMode, projectHistory };
});
