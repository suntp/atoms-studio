// Apply the device preference before the workbench stylesheet paints.
(() => {
  const key = 'atoms.appearance';
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const listeners = new Set();
  const valid = (value) => value === 'light' || value === 'dark' || value === 'system';
  function stored() {
    try {
      const value = localStorage.getItem(key);
      return valid(value) ? value : 'system';
    } catch {
      return 'system';
    }
  }
  let mode = stored();
  function apply() {
    const theme = mode === 'system' ? (media.matches ? 'dark' : 'light') : mode;
    document.documentElement.dataset.theme = theme;
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'dark' ? '#151923' : '#fafbfc');
    for (const listener of listeners) listener();
  }
  window.atomsAppearance = Object.freeze({
    get: () => mode,
    set(value) {
      if (!valid(value)) return;
      mode = value;
      try {
        localStorage.setItem(key, value);
      } catch {
        /* The choice still applies to this tab. */
      }
      apply();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  media.addEventListener('change', apply);
  window.addEventListener('storage', (e) => {
    if (e.key === key || e.key === null) {
      mode = stored();
      apply();
    }
  });
  apply();
})();
