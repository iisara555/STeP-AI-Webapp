// Preference only; no account or work contents are persisted here.
(function () {
  var darkQuery =
    typeof window !== 'undefined' && window.matchMedia
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;
  function syncThemeColor(theme) {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    var isDark = theme === 'dark' || (theme === 'system' && Boolean(darkQuery && darkQuery.matches));
    meta.setAttribute('content', isDark ? '#1b1819' : '#ffffff');
  }
  try {
    var saved = localStorage.getItem('step-theme');
    var theme = saved === 'light' || saved === 'dark' ? saved : 'system';
    document.documentElement.dataset.theme = theme;
    syncThemeColor(theme);
    var savedFont = localStorage.getItem('step-font-style');
    document.documentElement.dataset.fontStyle = savedFont === 'loopless' ? 'loopless' : 'looped';
    if (darkQuery && darkQuery.addEventListener) {
      darkQuery.addEventListener('change', function () {
        syncThemeColor(document.documentElement.dataset.theme || 'system');
      });
    }
  } catch (e) {
    document.documentElement.dataset.theme = 'system';
    document.documentElement.dataset.fontStyle = 'looped';
    syncThemeColor('light');
  }
})();
