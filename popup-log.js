(function () {
  if (window.__popupPerf && window.__popupPerf.log) return;

  const startedAt = performance.now();
  const manifest = chrome.runtime && chrome.runtime.getManifest ? chrome.runtime.getManifest() : null;
  // Fixed-size ring buffer with protected startup head so scrolling never evicts boot diagnostics.
  const MAX_LOG_ENTRIES = 500;
  const BOOT_LOG_RESERVE = 50;
  const RING_CAPACITY = MAX_LOG_ENTRIES - BOOT_LOG_RESERVE;
  const SCROLL_EVENT_SAMPLE_MS = 250;

  let lastScrollLogAt = -Infinity;
  let bootSealed = false;
  let storedDebugConsoleEnabled = false;
  try {
    storedDebugConsoleEnabled = localStorage.getItem('popupPerfDebug') === '1';
  } catch (_e) {
    storedDebugConsoleEnabled = false;
  }

  function isDebugConsoleEnabled() {
    if (window.__popupPerfDebug === true) return true;
    if (window.__popupPerfDebug === false) return false;
    return storedDebugConsoleEnabled;
  }

  const state = {
    sessionId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    startedAt,
    version: manifest ? manifest.version : 'unknown',
    bootLogs: [],
    logs: []
  };

  function serializeEntry(phase, fields = {}) {
    const entry = {
      sid: state.sessionId,
      ver: state.version,
      t: Number((performance.now() - startedAt).toFixed(2)),
      phase
    };

    Object.keys(fields).forEach(key => {
      if (fields[key] !== undefined) entry[key] = fields[key];
    });

    return `[POPUP][perf] ${JSON.stringify(entry)}`;
  }

  function log(phase, fields = {}) {
    if (phase === 'scroll-event') {
      const now = performance.now();
      if (!fields.edge && now - lastScrollLogAt < SCROLL_EVENT_SAMPLE_MS) {
        return '';
      }
      lastScrollLogAt = now;
    }

    const line = serializeEntry(phase, fields);
    if (!bootSealed && state.bootLogs.length < BOOT_LOG_RESERVE && phase !== 'scroll-event') {
      state.bootLogs.push(line);
      if (phase === 'render-storage' || state.bootLogs.length >= BOOT_LOG_RESERVE) {
        bootSealed = true;
      }
    } else {
      bootSealed = true;
      state.logs.push(line);
      if (state.logs.length > RING_CAPACITY) {
        state.logs.splice(0, state.logs.length - RING_CAPACITY);
      }
    }
    if (isDebugConsoleEnabled()) {
      console.log(line);
    }
    return line;
  }

  state.log = log;
  state.snapshot = () => state.bootLogs.concat(state.logs);
  window.__popupPerf = state;
  window.__popupPerfLog = log;
})();
