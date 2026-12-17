import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './ui.js';
import { kinds } from './model.js';
import { t } from './i18n.js';
import { createPicker } from './agent-picker.js';

export function AgentPicker({ entries, open, close, restoreFocus }) {
  const modal = useRef(null);
  const input = useRef(null);
  const list = useRef(null);
  const [picker] = useState(() => createPicker({ entries, open, close, focus: () => input.current?.focus() }));
  const state = useSyncExternalStore(picker.subscribe, picker.snapshot);
  const { results, index, limit, error, busy } = state;
  useLayoutEffect(() => {
    const dialog = modal.current;
    dialog.showModal();
    input.current.focus();
    return () => {
      picker.dispose();
      dialog.close();
      restoreFocus();
    };
  }, [picker, restoreFocus]);
  useLayoutEffect(() => { list.current.scrollTop = 0; }, [results]);
  useLayoutEffect(() => {
    if (state.scroll) list.current.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [index, state.scroll]);
  const heading = t('选择组合动作或子程序');
  const placeholder = t('搜索名称、标签、场景或 ID');
  return createPortal(<dialog className="agent-picker" ref={modal} aria-label={heading}
    closedby={busy ? 'none' : undefined} onCancel={(event) => { event.preventDefault(); picker.cancel(); }}
    onKeyDown={(event) => { event.stopPropagation(); if (busy && event.key === 'Escape') event.preventDefault(); }}>
    <header>
      <h2>{heading}</h2>
      <button type="button" className="agent-picker-close" aria-label={t('关闭')} disabled={busy} onClick={picker.cancel}>
        <Icon spec="fa:Solid_Times" className="ui-icon"/>
      </button>
    </header>
    <div className="agent-picker-search">
      <Icon spec="fa:Solid_Search" className="ui-icon"/>
      <input type="search" autoComplete="off" role="combobox" aria-expanded="true" aria-autocomplete="list"
        ref={input} readOnly={busy} placeholder={placeholder} aria-label={placeholder} aria-controls="agent-picker-list"
        aria-activedescendant={index >= 0 ? 'agent-picker-list-' + index : undefined}
        onCompositionStart={() => picker.composing(true)}
        onCompositionEnd={(e) => { picker.composing(false); picker.search(e.currentTarget.value); }}
        onInput={(e) => picker.search(e.currentTarget.value)} onKeyDown={(e) => picker.keydown(e.nativeEvent)}/>
    </div>
    <div className="agent-picker-list" id="agent-picker-list" role="listbox" aria-label={heading} ref={list}
      hidden={!results.length} inert={busy} aria-busy={busy} onScroll={({ currentTarget: node }) => {
        if (node.scrollTop + node.clientHeight >= node.scrollHeight - 100) picker.more();
      }}>
      {results.slice(0, limit).map((entry, i) => {
        const kind = kinds[entry.type];
        const name = entry.title || t('未命名');
        return <div className="agent-picker-row" id={'agent-picker-list-' + i} key={i} role="option"
          aria-selected={i === index} aria-posinset={i + 1} aria-setsize={results.length}
          title={[name, entry.description, entry.id].filter(Boolean).join('\n')}
          onMouseDown={(e) => e.preventDefault()} onPointerMove={() => { if (index !== i) picker.highlight(i); }}
          onClick={() => picker.choose(i)}>
          <Icon spec={entry.icon} fallback={kind.icon}/>
          <div><strong>{name}</strong><small>{[kind.name, entry.group].filter(Boolean).join(' · ')}</small></div>
          <small className="agent-picker-origin">{entry.source}</small>
        </div>;
      })}
    </div>
    {!results.length && <p className="agent-picker-empty">{t(picker.empty() ? '暂无可选择的动作或子程序。' : '没有匹配的动作或子程序。')}</p>}
    <p className="agent-picker-error" role="alert" hidden={!error}>{error}</p>
    <footer>
      <span role="status">{busy ? t('正在读取「{0}」…', results[index].title || t('未命名')) : t('选择后仅添加上下文，不会立即发送。')}</span>
      <span className="agent-picker-keys">{t('↑↓ 选择 · Enter 添加')}</span>
    </footer>
  </dialog>, document.body);
}
