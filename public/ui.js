import { createElement, useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { paths } from './agent-symbols.js';
import { icon } from './icons.js';

// 编辑器中的画布、弹窗等各自持有一个空的挂载点。同步提交后，键盘导航可立即恢复焦点。
const roots = new WeakMap();
export function renderInto(host, children) {
  let root = roots.get(host);
  if (!root) {
    root = createRoot(host);
    roots.set(host, root);
  }
  flushSync(() => root.render(children));
}

export function unmountFrom(host) {
  const root = roots.get(host);
  if (root) {
    roots.delete(host);
    root.unmount();
  }
}

// 复用动作图标的白名单、颜色解析与图片加载失败回退。
export function Icon({ spec, fallback = '', className = '' }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    ref.current.replaceChildren();
    icon(spec, fallback, className, ref.current);
  }, [spec, fallback, className]);
  return createElement('span', { ref, className: ('icon-frame ' + className).trim(), 'aria-hidden': true });
}

export function SymbolIcon({ name }) {
  return createElement('svg', { viewBox: '0 0 24 24', className: 'agent-symbol', 'aria-hidden': true },
    createElement('path', { d: paths[name] }));
}
