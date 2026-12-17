// 在首屏样式生效前读取本机偏好，避免深色模式先闪白。
(() => {
  const key = 'quicker.layout.theme';
  const system = matchMedia('(prefers-color-scheme: dark)');
  const labels = { system: '跟随系统', light: '浅色', dark: '深色' };
  let mode = 'system';
  try {
    const saved = localStorage.getItem(key);
    if (Object.hasOwn(labels, saved)) mode = saved;
  } catch { /* 禁用本机存储时仍可切换 */ }

  function apply() {
    const current = mode === 'system' ? (system.matches ? 'dark' : 'light') : mode;
    document.documentElement.dataset.theme = current;
    const toggle = document.getElementById('theme-toggle');
    if (!toggle) return;
    const name = (value) => document.querySelector('#theme-options [data-mode="' + value + '"] .theme-label')?.textContent ?? labels[value];
    toggle.title = document.getElementById('theme-name').textContent + ' · ' + name(mode)
      + (mode === 'system' ? ' (' + name(current) + ')' : '');
    toggle.setAttribute('aria-label', toggle.title);
    for (const glyph of toggle.querySelectorAll("[data-mode]")) glyph.hidden = glyph.dataset.mode !== mode;
    for (const item of document.querySelectorAll('#theme-options button')) {
      item.setAttribute('aria-checked', String(item.dataset.mode === mode));
    }
  }
  apply();
  document.addEventListener('languagechange', apply);
  system.addEventListener('change', () => { if (mode === 'system') apply(); });
  window.addEventListener('storage', (event) => {
    if (event.key !== key && event.key !== null) return;
    mode = Object.hasOwn(labels, event.newValue) ? event.newValue : 'system';
    apply();
  });

  document.addEventListener('DOMContentLoaded', () => {
    const toggle = document.getElementById('theme-toggle');
    const menu = document.getElementById('theme-options');
    const holder = toggle.parentElement;
    const choices = [...menu.querySelectorAll('button')];
    function show(open) {
      menu.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      if (open) choices.find((item) => item.dataset.mode === mode).focus();
    }
    toggle.onclick = () => show(menu.hidden);
    for (const item of choices) {
      item.onclick = () => {
        mode = item.dataset.mode;
        apply();
        try { localStorage.setItem(key, mode); } catch { /* 只在本页生效 */ }
        show(false);
        toggle.focus();
      };
    }
    holder.addEventListener('keydown', (event) => {
      const index = choices.indexOf(event.target);
      if (event.key === 'Escape' && !menu.hidden) {
        show(false);
        toggle.focus();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (menu.hidden) show(true);
        else choices[(index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length].focus();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    });
    function dismiss(event) { if (!menu.hidden && !holder.contains(event.target)) show(false); }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    apply();
  });
})();
