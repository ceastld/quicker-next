import { createRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { t } from './i18n.js';
import { displayGroup, quickMatches } from './explorer.js';
import { kinds, pageTitle } from './model.js';
import { Icon, SymbolIcon } from './ui.js';

// 顶栏始终只有一处检索框。关闭即丢弃该次搜索的账号目录快照。
const commands = createRef();
let actions;
export function createQuickOpen(options) {
  actions = options;
  return {
    close: () => commands.current?.close(),
    refreshLanguage: () => commands.current?.refreshLanguage(),
  };
}

function Result({ row, index, active, activate, highlight }) {
  const kind = kinds[row.type];
  const title = row.type === 11 ? pageTitle(row.title) : row.title;
  return <div className="quick-result" id={'quick-result-' + index} role="option" aria-selected={active}
    onContextMenu={row.panelAction ? (event) => actions.panelMenu(event, row) : undefined}
    title={[title, row.description, row.id].filter(Boolean).join('\n')}
    onMouseDown={(event) => event.preventDefault()} onClick={() => activate(index)}
    onPointerMove={() => { if (!active) highlight(index); }}>
    <Icon spec={row.icon} fallback={kind?.icon || 'fa:Solid_FileAlt'} />
    <strong>{title}</strong>
    <span className="quick-kind">{[kind?.name, displayGroup(row)].filter(Boolean).join(' · ')}</span>
    <small>{row.source}</small>
  </div>;
}

export function QuickOpen({ ready }) {
  const input = useRef(null);
  const list = useRef(null);
  const source = useRef(null);
  const composing = useRef(false);
  const scroll = useRef(false);
  const [results, setResults] = useState(null);
  const [index, setIndex] = useState(-1);
  const [shortcut, setShortcut] = useState('Ctrl K');
  function close() {
    if (input.current) input.current.value = '';
    source.current = null;
    composing.current = scroll.current = false;
    setResults(null);
    setIndex(-1);
  }
  function search(refresh = false) {
    if (!actions || input.current.disabled) return;
    if (!source.current || refresh) source.current = actions.entries();
    const query = input.current.value.trim();
    const matches = quickMatches(source.current, query);
    const rows = matches.slice(0, query ? 60 : 10);
    const label = !matches.length ? (query ? t('没有匹配的资源或草稿') : t('目录和草稿为空'))
      : !query ? t('快速打开') : matches.length > rows.length ? t('{0} 个结果 · 显示前 60 项', matches.length) : t('{0} 个结果', matches.length);
    setResults({ label, rows });
    setIndex(refresh && rows[index] ? index : rows.length ? 0 : -1);
    if (!refresh) list.current.scrollTop = 0;
  }
  useImperativeHandle(commands, () => ({
    close,
    refreshLanguage() { if (source.current) search(true); },
  }));
  useLayoutEffect(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform)) setShortcut('⌘ K');
  }, []);
  useLayoutEffect(() => {
    if (scroll.current) list.current.children[index]?.scrollIntoView({ block: 'nearest' });
    scroll.current = false;
  }, [index]);
  useEffect(() => {
    const field = input.current;
    const box = field.closest('#quick-open');
    function dismiss(event) {
      if (source.current && !box.contains(event.target)) close();
    }
    function focus(event) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k' || field.disabled
          || event.isComposing || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      field.focus();
      field.select();
      if (!source.current) search();
    }
    document.addEventListener('keydown', focus);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('keydown', focus);
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, []);
  function activate(i) {
    const row = results?.rows[i];
    if (!row) return;
    close();
    input.current.blur();
    actions.open(row);
  }
  function keydown(event) {
    if (composing.current || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      close();
      input.current.blur();
    } else if (event.key === 'Enter') activate(index);
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      if (!results) search();
      else if (results.rows.length) {
        const count = results.rows.length;
        scroll.current = true;
        setIndex((index + (event.key === 'ArrowDown' ? 1 : -1) + count) % count);
      }
    } else if (event.key === 'Tab') return close();
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
  return <div className="quick-open" id="quick-open">
    <label className="quick-field">
      <SymbolIcon name="search" />
      <input ref={input} id="quick-query" type="search" placeholder="搜索资源和草稿" aria-label="搜索全部资源和本机草稿"
        role="combobox" aria-expanded={!!results} aria-autocomplete="list" aria-controls="quick-results"
        aria-activedescendant={index < 0 ? undefined : 'quick-result-' + index} aria-keyshortcuts="Control+k Meta+k"
        autoComplete="off" spellCheck={false} disabled={!ready}
        onFocus={() => search()} onClick={() => { if (!source.current) search(); }}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; search(); }}
        onInput={() => { if (!composing.current) search(); }} onKeyDown={keydown} />
      <kbd>{shortcut}</kbd>
    </label>
    <div id="quick-panel" hidden={!results}>
      <div className="quick-label" role="status" id="quick-label">{results?.label}</div>
      <div ref={list} id="quick-results" role="listbox" aria-label="搜索结果">
        {results?.rows.map((row, i) => <Result key={i} row={row} index={i} active={index === i}
          activate={activate} highlight={setIndex} />)}
      </div>
      <div className="quick-keys"><span><kbd>↑</kbd><kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 打开</span><span><kbd>Esc</kbd> 关闭</span></div>
    </div>
  </div>;
}
