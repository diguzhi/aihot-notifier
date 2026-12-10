(function () {
  const perfLog = window.__popupPerfLog || function () {};
  perfLog('boot-start');
  const readStorage = (key, fallback) => {
    try {
      return localStorage.getItem(key) || fallback;
    } catch (_e) {
      return fallback;
    }
  };
  const writeStorage = (key, value) => {
    try {
      localStorage.setItem(key, value);
    } catch (_e) {
      // Ignore storage write failures during boot.
    }
  };

  var theme = readStorage('theme', 'dark');
  var font = readStorage('fontFamily', 'system');
  var size = readStorage('fontSize', 'medium');

  if (!['dark', 'green-dark', 'chrome-dark', 'slate-night'].includes(theme)) {
    theme = 'dark';
    writeStorage('theme', theme);
  }

  if (font === 'noto-sans') {
    font = 'system';
    writeStorage('fontFamily', font);
  }

  if (!['system', 'noto-serif', 'lxgw'].includes(font)) {
    font = 'system';
    writeStorage('fontFamily', font);
  }

  if (!['small', 'medium', 'large', 'xlarge', 'xxlarge'].includes(size)) {
    size = 'medium';
    writeStorage('fontSize', size);
  }

  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.setAttribute('data-font', font);
  document.documentElement.setAttribute('data-size', size);

  const themeBackgrounds = {
    'dark': '#111110',
    'green-dark': '#101610',
    'chrome-dark': '#13151a',
    'slate-night': '#0e181b'
  };
  document.documentElement.style.background = themeBackgrounds[theme] || '#111110';
  document.documentElement.style.colorScheme = 'dark';
  perfLog('boot-ready', { theme, font, size });
})();
