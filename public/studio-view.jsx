import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { locale, t } from './i18n.js';
import { Icon } from './ui.js';
import { Syntax, Tool } from './editor-ui.js';
import { array, displayPath, field, kinds, operationLabel, resolveStepTarget, string } from './model.js';
import { branches } from './studio-model.js';
import { parameterLanguage } from './syntax.js';
import { keyOperationPreview } from './key-editor.js';
import { stepInputPreview } from './field-editors.js';
import { callPresentation, previewText, primaryInput } from './flow-preview.js';

export function ScopeTabs({ doc, title, scope, scopes, positions, metaOpen, goScope, meta, close, manage, create }) {
  if (!doc.composite) return <>
    <Icon spec={doc.item?.icon} fallback={kinds[doc.type].icon} className="ui-icon" />
    <strong className="st-only-title">{title}</strong>
  </>;
  return <>
    <Tool className="st-scope" label={doc.type === 2 ? t('子程序主体') : t('主程序')} glyph={doc.type === 2 ? 'Cubes' : 'Bolt'}
      aria-pressed={!scope.parent && !metaOpen} onClick={() => goScope('main')} />
    <Tool className="st-scope" label={t('属性')} glyph="SlidersH" onClick={meta} aria-pressed={metaOpen} />
    {scopes.slice(1).filter((entry) => entry === scope || positions.has(entry.path)).map((entry) =>
      <div className="st-scope-group" key={entry.path}>
        <Tool className="st-scope" label={entry.name} glyph="Cubes" onClick={() => goScope(entry.path)}
          aria-pressed={entry === scope && !metaOpen} />
        <Tool iconOnly label={t('关闭标签 {0}', entry.name)} glyph="Times" onClick={() => close(entry)} />
      </div>)}
    {scopes.length > 1 && <Tool iconOnly label={t('内嵌子程序')} glyph="List" onClick={manage} />}
    <Tool iconOnly label={t('新建内嵌子程序')} glyph="Plus" onClick={create} />
  </>;
}

// 组合输入期间不重写输入框的内容。作用域切换和查找引用可以从外部更新查询。
function Filter({ label, placeholder, value, onSearch, jump }) {
  const ref = useRef(null);
  const composing = useRef(false);
  useLayoutEffect(() => {
    if (!composing.current && ref.current.value !== value) ref.current.value = value;
  }, [value]);
  return <input ref={ref} type="search" aria-label={label} placeholder={placeholder} defaultValue={value}
    title={jump ? t('Enter 下一处，Shift+Enter 上一处') : undefined}
    onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={(e) => { composing.current = false; onSearch(e.currentTarget.value); }}
    onInput={(e) => { if (!composing.current) onSearch(e.currentTarget.value); }}
    onDoubleClick={(e) => { e.currentTarget.value = ''; onSearch(''); }}
    onKeyDown={(e) => {
      if (!jump || e.key !== 'Enter' || e.nativeEvent.isComposing || composing.current) return;
      e.preventDefault();
      jump(e.shiftKey ? -1 : 1, e.currentTarget);
    }} />;
}

export function FlowToolbar({ selected, index, length, disabled, canAsk, ask, append, find, search, jump,
  edit, move, duplicate, toggle, remove, expand, canFold, foldAll, help }) {
  return <>
    <Tool label={t('交给 Agent')} glyph="CommentDots" className="st-tool st-agent-edit" onClick={ask} hidden={!canAsk}
      title={(selected ? t('让 Agent 修改此步骤') : t('让 Agent 编写步骤')) + ' (Ctrl+Enter)'} />
    <Tool label={t('添加步骤')} glyph="Plus" className="st-tool st-append" onClick={append}
      title={t('快速插入步骤（A 在前，B 在后）')} />
    <Filter label={t('搜索流程')} placeholder={t('查找步骤…')} value={find} onSearch={search} jump={jump} />
    <span className="st-spacer" />
    <Tool iconOnly label={t('编辑步骤')} glyph="Pen" onClick={edit} disabled={!selected} />
    <Tool iconOnly label={t('上移步骤')} glyph="ArrowUp" onClick={() => move(-1)} disabled={index <= 0} />
    <Tool iconOnly label={t('下移步骤')} glyph="ArrowDown" onClick={() => move(1)} disabled={index < 0 || index >= length - 1} />
    <Tool iconOnly label={t('复制为新步骤')} glyph="Copy" onClick={duplicate} disabled={!selected} />
    <Tool iconOnly label={disabled ? t('启用步骤') : t('禁用步骤')} glyph={disabled ? 'Play' : 'Ban'} onClick={toggle} disabled={!selected} />
    <Tool iconOnly label={t('删除步骤')} glyph="TrashAlt" onClick={remove} disabled={!selected} />
    <Tool iconOnly label={expand ? t('展开全部') : t('折叠全部')} glyph={expand ? 'ExpandAlt' : 'CompressAlt'}
      onClick={foldAll} disabled={!canFold} />
    <Tool iconOnly label={t('快捷键说明')} glyph="QuestionCircle" onClick={help} />
  </>;
}

function summary(step, model, target) {
  if (step.key.toLowerCase() === 'sys:subprogram') {
    const scope = target?.scope && model.scopes.find((s) => s.path === target.scope);
    const call = callPresentation(step, target, scope);
    return { title: previewText(call.title), text: previewText([call.kind, call.hint].filter(Boolean).join(' · ')), icon: scope?.icon };
  }
  const output = step.outputs.map((p) => p.variable).filter(Boolean).join(locale() === 'zh-CN' || locale() === 'ja' ? '、' : ', ');
  const value = (param) => param.variable ? '{' + param.variable + '}' : string(param.value) || String(param.value ?? '');
  const primary = primaryInput(step);
  if (!target && !primary?.variable && /^\$[=$]/.test(string(primary?.value))) {
    return { text: previewText(primary.value), expression: true, note: previewText(step.note || ''), output };
  }
  const preview = stepInputPreview(step);
  const parts = [target?.title || preview || (primary && value(primary)), output && '→ ' + output].filter(Boolean);
  const text = previewText(step.note || parts.join('  ') || step.runner?.description || step.key);
  if (step.note || target || preview || !primary) return { text };
  const definition = step.runner?.inputDefinitions?.find((def) => def.key.toLowerCase() === primary.key.toLowerCase());
  const language = primary.variable ? 'binding' : parameterLanguage(step, definition ?? primary);
  return { text, language };
}

function DropZone({ at, full, actions }) {
  const label = at.key === 'elseSteps' ? t('添加到否则分支') : at.key === 'ifSteps' ? t('添加到子步骤') : t('添加步骤');
  return <Tool label={label} glyph="Plus" iconOnly={!full} className={full ? 'st-drop st-add' : 'st-drop'}
    onClick={(e) => actions.append(at, e.currentTarget, label)} {...actions.dropEvents(at)} />;
}

function StepRow({ entry, rows, at, parts, closed, view, actions }) {
  const { scope, model, items, selected, hits } = view;
  const raw = entry.data;
  const path = displayPath(entry.path);
  const target = useMemo(() => resolveStepTarget(entry, scope, model, items), [entry, scope, model, items]);
  const { text, language, title, icon, note, output, expression } = useMemo(() => summary(entry, model, target), [entry, model, target]);
  const multiline = expression && (note || text.length > 72 || /[\r\n]/.test(text));
  const className = 'st-node' + (entry.disabled ? ' st-disabled' : '') + (hits.has(entry) ? ' st-match' : '');
  return <div className="st-node-row">
    {parts.length > 0 && <Tool iconOnly label={closed ? t('展开分支') : t('折叠分支')} className="st-tool st-fold"
      glyph={closed ? 'ChevronRight' : 'ChevronDown'} onClick={() => actions.fold(raw)} />}
    <button type="button" className={className} data-path={entry.path} aria-pressed={raw === selected}
      data-kind={parts.length ? 'branch' : title ? 'sub' : 'step'}
      aria-label={[entry.name, title, path].filter(Boolean).join(' · ')}
      title={[title, note, text, output, t('双击编辑参数 · 右键更多操作')].filter(Boolean).join('\n')}
      onClick={(e) => actions.select(raw, e.altKey)} onDoubleClick={(e) => { if (!e.altKey) actions.doubleClick(); }}
      onContextMenu={(e) => actions.menu(raw, e)}
      draggable onDragStart={(e) => actions.startDrag(e, entry, rows)} {...actions.dropEvents(at)}>
      <span className="st-number">{at.index + 1}</span>
      <Icon spec={icon || entry.icon} fallback="fa:Solid_Cube" />
      <div className={multiline ? 'st-step-text st-multiline' : 'st-step-text'}>
        <strong>{title || entry.name}{note && <small>{note}</small>}</strong>
        <span className={expression ? 'expression-preview' : undefined}>{expression || (language && language !== 'auto')
          ? <Syntax text={text} language={language} scope={scope} /> : text}{output && '  → ' + output}</span>
      </div>
      {entry.disabled && <span className="st-disabled-note">{t('禁用')}</span>}
      {Boolean(entry.delay) && <small className="st-delay">{entry.delay} ms</small>}
    </button>
    {target && <Tool label={t('打开')} glyph="ExternalLinkAlt" title={t('打开 {0}', target.title)} className="st-link st-follow"
      onClick={() => actions.follow(target)} />}
    <Tool iconOnly label={t('编辑 {0} · {1}', entry.name, path)} glyph="Pen" className="st-tool st-row-edit"
      onClick={() => actions.edit(raw)} />
  </div>;
}

function Steps({ parent, fieldName, depth = 0, view, actions }) {
  const rows = array(field(parent, fieldName));
  return <div className="st-steps">
    {rows.map((raw, index) => {
      const entry = view.lookup.get(raw);
      if (!entry) return null;
      const at = { parent, key: fieldName, index };
      const parts = branches(entry);
      const closed = view.folded.has(raw) && !view.find;
      return <Fragment key={entry.path}>
        <DropZone at={at} actions={actions} />
        <StepRow {...{ entry, rows, at, parts, closed, view, actions }} />
        {!closed && parts.map(([key, label]) => {
          const size = array(field(raw, key)).length;
          const add = t('在「{0}」末尾添加步骤', label);
          return <div key={key} className={'st-branch' + (depth >= 8 ? ' st-flat' : depth >= 4 ? ' st-deep' : '')}>
            <div className="st-branch-title">
              <strong>{label}</strong><small>{size}</small>
              {size > 0 && <Tool iconOnly label={add} glyph="Plus"
                onClick={(e) => actions.append({ parent: raw, key, index: size }, e.currentTarget, add)} />}
            </div>
            <Steps parent={raw} fieldName={key} depth={depth + 1} view={view} actions={actions} />
          </div>;
        })}
      </Fragment>;
    })}
    <DropZone at={{ parent, key: fieldName, index: rows.length }} full={!rows.length || depth === 0} actions={actions} />
  </div>;
}

export function FlowCanvas({ scope, model, items, lookup, selected, folded, find, actions }) {
  const hits = useMemo(() => {
    const query = find.toLowerCase();
    const matches = new Set();
    if (query) for (const entry of lookup.values()) {
      const body = JSON.stringify(entry.data, (key, value) => /^(if|else)steps$/i.test(key) ? undefined : value);
      const target = resolveStepTarget(entry, scope, model, items);
      if ([entry.name, entry.key, target?.title, body].join(' ').toLowerCase().includes(query)) matches.add(entry);
    }
    return matches;
  }, [lookup, find, scope, model, items]);
  const current = [...hits].indexOf(lookup.get(selected));
  return <div className="st-sheet">
    <div className="st-flow-caption">
      <Icon spec="fa:Solid_Sitemap" className="ui-icon" /><strong>{t('执行流程')}</strong><small>{t('步骤数 {0}', lookup.size)}</small>
      {find && <>
        <small className="st-find-count" aria-live="polite">{!hits.size ? t('无匹配')
          : current < 0 ? t('匹配数 {0}', hits.size) : (current + 1) + ' / ' + hits.size}</small>
        <Tool iconOnly className="st-tool st-find-nav" label={t('上一处')} glyph="ChevronUp" disabled={!hits.size} onClick={() => actions.jump(-1)} />
        <Tool iconOnly className="st-tool st-find-nav" label={t('下一处')} glyph="ChevronDown" disabled={!hits.size} onClick={() => actions.jump(1)} />
        <Tool label={t('清除查找')} glyph="Times" className="st-link" onClick={actions.reset} />
      </>}
    </div>
    <Steps parent={scope.data} fieldName="steps" view={{ scope, model, items, lookup, selected, folded, find, hits }} actions={actions} />
  </div>;
}

function OperationContent({ model, doc, scope, items, edit, follow }) {
  const detail = string(field(model.presentation, 'description'));
  const first = keyOperationPreview(model.operationType, doc.payload)
    || ['content', 'text', 'url', 'fileName', 'path', 'keys', 'command', 'entrySource', 'data']
      .map((name) => field(doc.payload, name)).find((value) => typeof value === 'string' && value);
  const actionId = string(field(doc.payload, 'actionId') ?? field(doc.payload, 'data')).toLowerCase();
  const target = /^(quicker\.(run|link)action)$/i.test(model.operationType) &&
    items.find((item) => item.type === 1 && item.id.toLowerCase() === actionId);
  return <>
    {detail && <p className="muted">{detail}</p>}
    <header className="op-preview-title">
      <strong>{operationLabel(model.operationType) || t('操作参数')}</strong>
      <Tool label={t('编辑参数')} glyph="Pen" className="st-link" onClick={edit} />
    </header>
    {target ? <Tool label={target.title} glyph="ExternalLinkAlt" className="st-link" onClick={() => follow(target.key)} />
      : first ? <pre className="op-content"><Syntax text={first.slice(0, 8000)}
        language={first === field(doc.payload, 'entrySource') ? 'csharp' : 'auto'} scope={scope} /></pre>
        : field(doc.payload, 'delayMs') != null && <p>{t('{0} 毫秒', field(doc.payload, 'delayMs'))}</p>}
    <details className="op-source"><summary>{t('查看操作 JSON')}</summary>
      <pre><Syntax text={JSON.stringify(doc.payload, null, 2)?.slice(0, 8000) ?? ''} language="json" /></pre>
    </details>
  </>;
}

export function OperationPreview({ title, selected, choose, ...props }) {
  const { scope, doc, model } = props;
  return <div className="st-operation">
    <Icon spec={field(model.presentation, 'icon') || doc.item?.icon} fallback={kinds[1].icon} className="large" />
    <h2>{title}</h2>
    {scope.steps.length > 1 || /multistep/i.test(model.operationType)
      ? scope.steps.map((entry, index) => <Tool key={entry.path} label={(index + 1) + ' · ' + entry.name} glyph="Bolt"
        className="st-module" aria-pressed={entry.data === selected} onClick={() => choose(entry.data, true)} />)
      : <OperationContent {...props} />}
  </div>;
}

export function Variables({ variables, query, filter, add, side, toggle, edit, locate, remove }) {
  const rows = variables.map((entry) => ({ entry, alias: string(field(entry.data, 'paramName')) }))
    .filter(({ entry, alias }) => [entry.name, alias, entry.description, entry.type, entry.group]
      .some((part) => part.toLowerCase().includes(query.toLowerCase())));
  return <>
    <div className="st-dock-title">
      <Icon spec="fa:Solid_LayerGroup" className="ui-icon" /><strong>{t('变量')}</strong><small>{variables.length}</small>
      <Filter label={t('搜索变量')} placeholder={t('搜索变量…')} value={query} onSearch={filter} />
      <span className="st-spacer" />
      <Tool label={t('新建变量')} glyph="Plus" onClick={add} className="st-link" />
      <Tool iconOnly className="st-tool st-var-placement" label={side ? t('移到底部') : t('移到右侧')}
        glyph={side ? 'ArrowDown' : 'ArrowRight'} onClick={toggle} />
    </div>
    <div className="st-var-table">
      {rows.map(({ entry, alias }, i) => <div key={i} className="st-var-row">
        <button type="button" className="st-var-edit" onClick={() => edit(entry)} aria-label={t('编辑变量 {0}', entry.name)}
          title={[entry.name, alias, entry.type, entry.description, entry.group, entry.defaultValue].filter(Boolean).join(' · ')}>
          <Icon spec={entry.icon} fallback="fa:Solid_Cube" /><strong>{entry.name}</strong><span>{entry.type}</span>
          <span>{alias || entry.description || String(entry.defaultValue ?? '')}</span><small>{entry.flags.join(' · ')}</small>
        </button>
        <Tool iconOnly label={t('查找变量引用 {0}', entry.name)} glyph="Search" onClick={() => locate(entry)} />
        <Tool iconOnly label={t('删除变量 {0}', entry.name)} glyph="TrashAlt" onClick={() => remove(entry)} />
      </div>)}
      {!rows.length && <p className="st-empty">{query ? t('没有匹配变量。') : t('此作用域暂无变量。')}</p>}
    </div>
  </>;
}

export function Programs({ scopes, open, call, remove, create }) {
  const [query, setQuery] = useState('');
  const entries = scopes.slice(1).filter((entry) => entry.name.toLowerCase().includes(query));
  return <>
    <input type="search" autoFocus placeholder={t('按名称搜索…')} aria-label={t('按名称搜索…')}
      onInput={(e) => setQuery(e.currentTarget.value.trim().toLowerCase())} />
    <div className="st-program-list">
      {entries.map((entry) => <div className="st-sub-row" key={entry.path}>
        <Tool label={entry.name} glyph="Cubes" onClick={() => open(entry.path)} />
        <Tool iconOnly label={t('插入调用 · {0}', entry.name)} glyph="Plus" onClick={() => call(entry.id || entry.name)} />
        <Tool iconOnly label={t('删除 · {0}', entry.name)} glyph="TrashAlt" onClick={() => remove(entry)} />
      </div>)}
      {!entries.length && <p className="st-hint">{t('没有匹配条目。')}</p>}
    </div>
    <Tool label={t('新建内嵌子程序')} glyph="Plus" onClick={create} />
  </>;
}

export function Drafts({ read, open, remove }) {
  const [{ drafts, failed }, setRows] = useState(read);
  const [error, setError] = useState('');
  function run(task) {
    try { setError(''); task(); }
    catch (reason) { setError(reason.message); }
  }
  return <>
    {error && <p className="notice error">{error}</p>}
    {failed && <p className="muted">{t('部分本机草稿无法读取。')}</p>}
    {!drafts.length && <p className="muted">{t('还没有草稿。编辑时按 Ctrl+S 保存到此浏览器。')}</p>}
    {drafts.map(({ key, value, data }) => <div className="st-draft" key={key}>
      <button type="button" className="st-tool" title={data.title} onClick={() => run(() => open(key))}>
        <Icon spec={data.item?.icon} fallback={kinds[data.type ?? data.item?.type]?.icon || 'fa:Solid_FileAlt'} className="ui-icon" />
        <span>{string(data.title)}</span>
      </button>
      <small className="muted">{new Date(data.time).toLocaleString(locale())}</small>
      <Tool iconOnly label={t('删除草稿 {0}', data.title)} glyph="TrashAlt" onClick={() => run(() => {
        if (!window.confirm(t('从此浏览器删除草稿「{0}」？', data.title))) return;
        remove(key, value);
        setRows(read());
      })} />
    </div>)}
  </>;
}
