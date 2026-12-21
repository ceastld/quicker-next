import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './ui.js';
import { t } from './i18n.js';
import { displayPath, flattenSteps } from './model.js';
import { previewTree, searchPreview } from './flow-preview.js';

function LoadProgram({ program, load, update }) {
  useEffect(() => {
    let active = true;
    const save = (result) => {
      if (active) update((previous) => new Map(previous).set(program, result));
    };
    Promise.resolve(load(program)).then(save, () => save(null));
    return () => { active = false; };
  }, [program, load, update]);
  return null;
}

function CallHint({ call }) {
  return <>
    {call.note && <span className="step-hint">{call.note}</span>}
    {(call.params.length > 0 || call.result) && <span className="call-params">
      {call.params.slice(0, 3).map(({ name, value }, index) => <span key={index} className="call-arg">
        <span>{name}</span><code>{value}</code>
      </span>)}
      {call.params.length > 3 && <span>+{call.params.length - 3}</span>}
      {call.result && <code className="call-output">→ {call.result}</code>}
    </span>}
  </>;
}

function StepList({ rows, view, depth = 0 }) {
  const { query, visible, hits, selected, select, opened, expand, retry } = view;
  return <ol className="step-list">{rows.map((row) => {
    if (query && !visible.has(row)) return null;
    const { id, step, call, hint } = row;
    const active = selected === row;
    const expandable = call && (call.count > 0 || call.request);
    const expanded = call?.open;
    const label = expandable && t(expanded ? '收起子程序「{0}」' : '展开子程序「{0}」', row.title);
    const progress = call?.request && (active || expanded);
    return <li key={id} className="step-block">
      <div className={'preview-row' + (call ? ' preview-call' : '') + (step.disabled ? ' preview-disabled' : '')}>
        <button className={'step-row' + (hits.has(row) ? ' search-hit' : '')} type="button"
          data-path={id} aria-pressed={active} onClick={() => select(row)}
          title={[row.title, hint, !row.link && call?.raw].filter(Boolean).join('\n')}>
          <span className="step-number" title={displayPath(id)}>{step.path.split('.').at(-1)}</span>
          <Icon spec={row.icon} fallback={call ? 'fa:Solid_Cubes' : 'fa:Solid_ArrowRight'} />
          <span className="step-name-group">
            <span className="step-line"><strong className="step-name">{row.title}</strong>
              {call && <span className="call-kind">{call.kind}</span>}
              {step.disabled && <span className="badge warning">{t('已禁用')}</span>}
              {step.delay > 0 && <small className="muted">{step.delay} ms</small>}
            </span>
            {call ? <CallHint call={call} /> : hint && <span className="step-hint">{hint}</span>}
          </span>
        </button>
        {expandable && <button type="button" className="call-expand" aria-label={label} title={label}
          aria-expanded={expanded} onClick={() => expand(row, !expanded)}>
          {call.count > 0 && <span>{t('{0} 步', call.count)}</span>}
          <Icon spec={expanded ? 'fa:Solid_ChevronDown' : 'fa:Solid_ChevronRight'} className="ui-icon" />
        </button>}
      </div>
      {progress && <p className="call-status" role="status">{t('正在读取子程序流程…')}</p>}
      {call?.message && (active || expanded || !row.link || call.count == null) &&
        <div className="call-status" role="status">{call.message}
          {call.retry && <button className="button text-button small" type="button" onClick={() => retry(call.retry)}>{t('重试')}</button>}
        </div>}
      {call?.rows && (!query || call.rows.some((child) => visible.has(child))) &&
        <div className={'call-steps' + (depth > 3 ? ' flat' : '')}>
          <StepList rows={call.rows} view={view} depth={depth + 1} />
        </div>}
      {row.branches.map((branch) => {
        if (query && !branch.rows.some((child) => visible.has(child))) return null;
        const open = opened.get(branch.id) ?? !step.collapsed;
        return <details key={branch.id} className={'flow-branch' + (depth > 4 ? ' flat' : '')}
          data-path={branch.id} open={query ? true : open}
          onToggle={(event) => { if (!query) opened.set(branch.id, event.currentTarget.open); }}>
          <summary className="branch-caption"><span>{branch.name}</span><small className="branch-count">{branch.rows.length}</small></summary>
          <StepList rows={branch.rows} view={view} depth={depth + 1} />
        </details>;
      })}
    </li>;
  })}</ol>;
}

export default function FlowPreview({ model, scope, owner, actions, state, Inspector }) {
  const flow = useRef(null), details = useRef(null);
  const [text, setText] = useState(state.query);
  const [path, setPath] = useState(state.step);
  const [expanded, setExpanded] = useState(state.expanded);
  const [loaded, setLoaded] = useState(new Map());
  const items = actions.items();
  const tree = useMemo(() => previewTree({ model, scope, owner, items, loaded, expanded }),
    [model, scope, owner, items, loaded, expanded]);
  const total = useMemo(() => flattenSteps(scope.steps).length, [scope]);
  const query = text.trim();
  const { hits, visible } = useMemo(() => searchPreview(tree.all, query), [tree, query]);
  const selected = tree.all.find((row) => row.id === path && (!query || visible.has(row)))
    ?? (query ? hits.values().next().value : tree.all[0]);
  // 检索只检查已经展开的调用。用户明确选中或展开后才取公共子程序正文。
  const requests = new Set(tree.all.filter((row) => row.call?.request && (row.call.open || path === row.id
    || (!query && !path && row === selected))).map((row) => row.call.request));
  function pick(row) {
    state.step = row.id;
    setPath(row.id);
  }
  function expand(row, open) {
    state.expanded = new Map(expanded).set(row.id, open);
    setExpanded(state.expanded);
    if (!open && selected?.id.startsWith(row.id + '/')) pick(row);
  }
  function select(row) {
    pick(row);
    if (row.call && !row.call.open) expand(row, true);
    if (details.current) {
      details.current.scrollTop = 0;
      if (!row.call && getComputedStyle(details.current).position === 'static') details.current.focus();
    }
  }
  function retry(key) {
    const next = new Map(loaded);
    next.delete(key);
    setLoaded(next);
  }
  function openAll(open) {
    for (const branch of flow.current.querySelectorAll('details.flow-branch')) {
      if (!query) state.branches.set(branch.dataset.path, open);
      branch.open = open;
    }
  }
  const view = { query, hits, visible, selected, select, expand, retry, opened: state.branches };
  return <div className="designer-body">
    {[...requests].map((key) => <LoadProgram key={key} program={key} load={actions.loadSubprogram} update={setLoaded} />)}
    <section className="flow-panel" ref={flow} tabIndex={-1} aria-label={t('流程')}>
      <div className="flow-heading">
        <h3>{t('流程')}</h3>
        <span className="figure">{query ? t('{0} / {1} 步', hits.size, tree.all.length) : t('{0} 步', total)}</span>
        {tree.branchCount > 0 && !query && <div className="flow-utilities">
          <button type="button" className="button text-button small" aria-label={t('展开全部分支')} onClick={() => openAll(true)}>
            <Icon spec="fa:Solid_ExpandAlt" className="ui-icon" />{t('展开')}
          </button>
          <button type="button" className="button text-button small" aria-label={t('折叠全部分支')} onClick={() => openAll(false)}>
            <Icon spec="fa:Solid_CompressAlt" className="ui-icon" />{t('折叠')}
          </button>
        </div>}
        <label className="flow-search">
          <Icon spec="fa:Solid_Search" className="ui-icon" />
          <input type="search" value={text} placeholder={t('搜索步骤、子程序或参数')} aria-label={t('搜索步骤')}
            onChange={(event) => { state.query = event.target.value; setText(state.query); }} />
        </label>
      </div>
      <div className="flow-tree">
        {query && !visible.size ? <p className="viewer-empty">{t('没有匹配的步骤。')}</p>
          : <StepList rows={tree.rows} view={view} />}
      </div>
    </section>
    {selected && <aside ref={details} className="step-inspector" tabIndex={-1} aria-label={t('步骤详情')}>
      <Inspector key={selected.id} row={selected} actions={actions} loading={requests.has(selected.call?.request)}
        focusFlow={() => flow.current.focus()} />
    </aside>}
  </div>;
}
