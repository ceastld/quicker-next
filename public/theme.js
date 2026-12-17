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

  document.documentElement.dataset.theme = mode === 'system' ? (system.matches ? 'dark' : 'light') : mode;
  document.documentElement.dataset.mode = mode;
  const view = new URLSearchParams(location.search).get('view');
  if (view && !['agent', 'alinko'].includes(view)) document.documentElement.dataset.direct = '';
})();
