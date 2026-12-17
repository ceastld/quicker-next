// 生产构建将可长期缓存的公共文件替换为带内容指纹的 URL。
export function asset(name) {
  return typeof __ASSETS__ === 'undefined' ? '/assets/' + name : __ASSETS__[name];
}

export function loadStyle(name) {
  const href = asset(name);
  const existing = document.querySelector('link[rel="stylesheet"][href="' + href + '"]');
  if (existing?.sheet) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const link = existing || document.createElement('link');
    link.addEventListener('load', resolve, { once: true });
    link.addEventListener('error', () => {
      link.remove();
      reject(new Error(href));
    }, { once: true });
    if (existing) return;
    link.rel = 'stylesheet';
    link.href = href;
    document.head.append(link);
  });
}
