// Agent 导航、工具栏和候选项共用一套 24px 线框图标。
export const paths = {
  plug: 'M9 3v5m6-5v5M5 8h14m-12 0v4a5 5 0 0 0 10 0V8m-5 9v4',
  compose: 'M13 5H6a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-7M17 4l3 3M10 11l8-8a2.1 2.1 0 0 1 3 3l-8 8-4 1z',
  code: 'm7 6-5 6 5 6m10-12 5 6-5 6M14 4l-4 16',
  panels: 'M5 3h4a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM15 3h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM4 14h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM15 14h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z',
  layers: 'm12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
  folder: 'M2.5 7V6a2 2 0 0 1 2-2h5l2.5 3h7.5a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V7ZM3 10h18',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0zm-2 5 6 6',
  plus: 'M12 4v16M4 12h16',
  at: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0zm0-4v6a2.5 2.5 0 0 0 5 0v-2a9 9 0 1 0-4.5 7.8',
  down: 'm6 9 6 6 6-6',
  enter: 'M20 5v8a2 2 0 0 1-2 2H4m5-5-5 5 5 5',
  send: 'M12 20V4m-7 7 7-7 7 7',
  bolt: 'M13.5 2 4 13h7l-1 9 10-12h-7z',
  pen: 'm15 5 4 4M4 20l4.5-1L21 6.5a1.4 1.4 0 0 0 0-2l-1.5-1.5a1.4 1.4 0 0 0-2 0L5 15.5z',
  list: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
  step: 'm12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10',
  close: 'M6 6l12 12M6 18 18 6',
};

export function symbol(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'agent-symbol');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
