import { Fragment, memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, SymbolIcon } from './ui.js';
import { displayPath, normalizeSteps, variableTypes } from './model.js';
import { t, localizedCatalog } from './i18n.js';
import { highlight, parameterLanguage } from './syntax.js';
import { bindings, purpose, failureExplanation } from './agent-preview.js';

const Glyph = ({ name }) => <Icon spec={'fa:Solid_' + name} className="ui-icon"/>;

function Highlight({ as: Tag = 'code', text, language, scope }) {
  const ref = useRef(null);
  useLayoutEffect(() => { highlight(ref.current, text, language, scope); }, [text, language, scope]);
  return <Tag ref={ref}/>;
}

function Modal({ title, name, close, children }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return createPortal(<dialog ref={ref} className={'agent-data' + (name ? ' proposal-modal' : '')}
    aria-label={name || title} onClose={close} onKeyDown={(event) => event.stopPropagation()}>
    <header className="agent-header">
      <h2>{title}</h2>
      <button type="button" className={name ? 'agent-link' : 'agent-icon'} aria-label={t('关闭详情')} onClick={close}>
        {name ? <><Glyph name="Times"/>{t('关闭详情')}</> : <SymbolIcon name="close"/>}
      </button>
    </header>
    {children}
  </dialog>, document.body);
}

export function DataDialog({ title, value, close }) {
  return <Modal title={t(title)} close={close}>
    <Highlight as="pre" text={JSON.stringify(value, null, 2)} language="json"/>
  </Modal>;
}

function FlowLine({ step }) {
  const { inputs, outputs } = bindings(step);
  if (!inputs.length && !outputs.length) return null;
  return <span className="proposal-flow">
    {inputs.length > 0 && <small>{t('输入')}</small>}
    {inputs.map((name) => <span key={name}>{name}</span>)}
    {inputs.length > 0 && outputs.length > 0 && <Glyph name="ArrowRight"/>}
    {outputs.length > 0 && <small>{t('输出')}</small>}
    {outputs.map((name) => <span key={name}>{name}</span>)}
  </span>;
}

function Fields({ step, scope }) {
  return <div className="proposal-fields">
    {['input', 'output'].map((direction) => step[direction + 's'].map((p, i) => {
      const def = step.runner?.[direction + 'Definitions']?.find((d) => d.key === p.key);
      const value = p.variable ? '{' + p.variable + '}' : String(p.value ?? '');
      const language = p.variable ? 'binding' : parameterLanguage(step, def || p);
      const name = direction === 'output' ? t('输出 · {0}', def?.name || p.key) : def?.name || p.key;
      return <div key={i} className={'proposal-field' + (value.length > 68 || value.includes('\n') ? ' is-code' : '')}>
        <span className="proposal-field-name">{name}<small>{p.key}</small></span>
        <Highlight text={value || '""'} language={language} scope={scope}/>
      </div>;
    }))}
    {!step.inputs.length && !step.outputs.length && <span>{t('使用模块默认设置')}</span>}
    <small className="proposal-key">{step.key}</small>
  </div>;
}

function Tree({ steps, scope, opened, toggle, name }) {
  return <div className="agent-tree">
    {name && <div className="agent-branch">{t(name)}</div>}
    {steps.map((step) => {
      const note = purpose(step);
      const open = opened.has(step.path);
      return <Fragment key={step.path}>
        <details className="agent-step" open={open}>
          <summary title={step.key} onClick={(e) => { e.preventDefault(); toggle(step.path); }}>
            <span className="proposal-index">{displayPath(step.path)}</span>
            <span className="proposal-step">
              <strong><Icon spec={step.icon} fallback="fa:Solid_Cube"/>{step.name}</strong>
              {note && <span className="proposal-purpose">{note}</span>}
              <FlowLine step={step}/>
            </span>
          </summary>
          {open && <Fields step={step} scope={scope}/>}
        </details>
        {step.branches.map((branch, i) => <Tree key={i} name={branch.name} steps={branch.steps}
          scope={scope} opened={opened} toggle={toggle}/>)}
      </Fragment>;
    })}
  </div>;
}

function Variables({ variables }) {
  return <details className="proposal-section proposal-variables">
    <summary>{t('变量与用途')}<small>{variables.length}</small></summary>
    {variables.map((v) => <div key={v.key} className="proposal-variable">
      <strong>{v.key}</strong><small>{variableTypes[v.type][1]}</small>
      {v.desc && <span>{v.desc}</span>}
      {v.defaultValue !== undefined && <code>{t('初始值')} · {v.defaultValue || '""'}</code>}
    </div>)}
  </details>;
}

function paths(steps) {
  return steps.flatMap((step) => [step.path, ...step.branches.flatMap((branch) => paths(branch.steps))]);
}

export const PlanCard = memo(function PlanCard({ card, target, proposal, changes = [], catalog, language, enlarged, localExample }) {
  const { variables, steps, warnings, checks } = proposal;
  const normalized = useMemo(() => normalizeSteps(steps, localizedCatalog(catalog), { remaining: 80 }), [steps, catalog, language]);
  const scope = useMemo(() => ({
    variables: [...(target.context.variables ?? []), ...variables.map((v) => ({ name: v.key }))],
  }), [target, variables]);
  const [opened, setOpened] = useState(() => new Set());
  const [full, setFull] = useState(false);
  const [json, setJson] = useState(false);
  const keys = paths(normalized);
  const all = keys.every((key) => opened.has(key));
  function toggle(key) {
    setOpened((previous) => {
      const next = new Set(previous);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }
  return <article className="agent-card" ref={card}>
    <div className="proposal-header">
      <h3>{proposal.title}</h3>
      {!enlarged && <button type="button" className="agent-link" onClick={() => setFull(true)}>
        <Glyph name="ExpandAlt"/>{t('放大预览')}
      </button>}
      <button type="button" className="agent-link" onClick={() => setJson(true)}>{t('查看 JSON')}</button>
    </div>
    <div className="proposal-meta">
      {localExample && <span>{t('本地示例')}</span>}
      <span className="proposal-status"><Glyph name="Check"/>{t('已检查结构，尚未运行')}</span>
      <span>{t('{0} 个步骤 · 新增 {1} 个变量', keys.length, variables.length)}</span>
    </div>
    {proposal.description && <p className="proposal-description">{proposal.description}</p>}
    {target.hasChildren && <p className="agent-warning">{t('替换时会同时移除原步骤内的所有分支。')}</p>}
    {changes.map((item, i) => <p key={i} className="proposal-correction">
      {t('第 {0} 步已将 {1} 修正为 {2}', displayPath(item.path), item.from, item.to)}
    </p>)}
    <section className="proposal-section">
      <h4>{t('执行步骤')}
        <button type="button" className="agent-link" aria-expanded={all} onClick={() => setOpened(new Set(all ? [] : keys))}>
          {t(all ? '收起详情' : '展开详情')}
        </button>
      </h4>
      <Tree steps={normalized} scope={scope} opened={opened} toggle={toggle}/>
    </section>
    {variables.length > 0 && <Variables variables={variables}/>}
    {warnings.length > 0 && <section className="proposal-section proposal-warnings">
      <h4>{t('运行前检查')}</h4>{warnings.map((w, i) => <p key={i}>{w}</p>)}
    </section>}
    {checks?.length > 0 && <section className="proposal-section">
      <h4>{t('手动验证')}</h4><ol>{checks.map((item, i) => <li key={i}>{item}</li>)}</ol>
      <small>{t('输入样例和预期结果由模型给出，请在桌面端验证。')}</small>
    </section>}
    {full && <Modal title={t('预览方案')} name={proposal.title} close={() => setFull(false)}>
      <PlanCard enlarged target={target} proposal={proposal} changes={changes} catalog={catalog} language={language} localExample={localExample}/>
    </Modal>}
    {json && <DataDialog title="待应用的步骤与变量" value={{ variables, steps }} close={() => setJson(false)}/>}
  </article>;
});

export function Failure({ issue, repeated, catalog, card }) {
  const labels = localizedCatalog(catalog);
  const address = [issue.address, issue.direction, issue.field].filter(Boolean).join('.');
  return <div className="proposal-failure" role="alert" ref={card}>
    <strong><Glyph name="ExclamationTriangle"/>{t('第 {0} 步 · {1}', displayPath(issue.path), labels[issue.runner]?.name || issue.runner)}</strong>
    <p>{failureExplanation(issue, labels)}</p>
    <details>
      <summary>{t('查看校验详情')}</summary><code>{address}</code>
      {issue.mode && <code>mode = {issue.mode}</code>}
    </details>
    <small>{t(repeated >= 3 ? '已停止重复修正，未改动动作。' : '本轮未修改动作。需求已保留，可编辑后重新发送。')}</small>
  </div>;
}
