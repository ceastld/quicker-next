import { Fragment, memo, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Icon, SymbolIcon } from './ui.js';
import { kinds } from './model.js';
import { t } from './i18n.js';
import { chatView } from './agent-view.js';

const Welcome = memo(function Welcome() {
  return (
      <div id="home-welcome">
        <svg className="home-flow" viewBox="0 0 328 106" aria-hidden="true" fill="none">
          <defs>
            <linearGradient id="home-bolt" x1="135" y1="21" x2="191" y2="86" gradientUnits="userSpaceOnUse">
              <stop stopColor="#50bcff"/><stop offset=".56" stopColor="#3878ff"/><stop offset="1" stopColor="#4f4eea"/>
            </linearGradient>
            <linearGradient id="home-wire">
              <stop stopColor="currentColor" stopOpacity="0"/><stop offset=".36" stopColor="currentColor"/>
              <stop offset=".64" stopColor="currentColor"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/>
            </linearGradient>
          </defs>
          <g stroke="url(#home-wire)" strokeWidth="1.6" strokeLinecap="round">
            <path d="M1 33h88c17 0 12 20 30 20h89c18 0 13-20 30-20h89"/>
            <path d="M1 90h55c16 0 16-15 31-15h3c16 0 12-22 29-22h89c17 0 13 22 29 22h4c15 0 15 15 31 15h55"/>
          </g>
          <g fill="var(--paper)" stroke="currentColor" strokeWidth="1.6">
            <circle cx="118" cy="53" r="3.5"/><circle cx="210" cy="53" r="3.5"/>
            <circle cx="31" cy="33" r="3"/><circle cx="297" cy="33" r="3"/>
          </g>
          <g className="home-chips" fill="var(--paper)" stroke="var(--line)">
            <rect x="53" y="15" width="36" height="36" rx="11"/>
            <rect x="239" y="15" width="36" height="36" rx="11"/>
            <rect x="71" y="65" width="28" height="28" rx="9"/>
            <rect x="229" y="65" width="28" height="28" rx="9"/>
          </g>
          <g strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8">
            <path stroke="var(--variable-type)" d="M63 29v-3h16v3m-8-3v14m-4 0h8"/>
            <path stroke="var(--expression)" d="m253 28-5 5 5 5m8-10 5 5-5 5m-2-13-4 16"/>
            <path stroke="var(--icon-accent)" d="M78 73h14v9h-7l-4 3v-3h-3z"/>
            <path stroke="var(--home-run)" fill="var(--home-run)" d="M240 73.5v11l8.5-5.5z"/>
          </g>
          <rect className="home-badge" x="131" y="20" width="66" height="66" rx="19" fill="url(#home-bolt)"/>
          <path d="M164 32h12l-10 17h11.5q2.5 0 .9 2.2l-24 24q-2.4 1.5-1.5-1.5l7-16h-10q-2.3 0-1.2-2.2l12-21.4Q162 32 164 32Z" fill="white"/>
          <path d="M202 5q.6 7 7.5 7.5-7 .5-7.5 7.5-.5-7-7.5-7.5Q201.5 12 202 5Zm-82 71q.5 5 5 5.5-4.5.5-5 5.5-.5-5-5-5.5 4.5-.5 5-5.5Z" fill="var(--icon-accent)"/>
        </svg>
        <h1>{t('今天想完成什么？')}</h1>
      </div>
  );
});

const starters = [
  ['text', 'pen', '润色文字', '让表达更简洁自然'],
  ['code', 'code', '解释代码', '梳理逻辑，找出问题'],
  ['action', 'bolt', '写动作专家', '用自然语言创建动作'],
];

function Attachments({ writing, context, actions, busy }) {
  return <div id="agent-attachments" hidden={!context && !writing}>
    {writing && <div className="agent-chip agent-expert">
      <SymbolIcon name="bolt"/><span>{t('写动作专家')}</span>
      <button type="button" disabled={busy} title={t('移除写动作专家')} aria-label={t('移除写动作专家')}
        onClick={actions.removeExpert}><SymbolIcon name="close"/></button>
    </div>}
    {context && <>
      <div className="agent-chip">
        <button type="button" title={context.name} onClick={actions.inspect}>
          <SymbolIcon name={context.icon}/><span>{context.name}</span>
        </button>
        <button type="button" disabled={busy} title={t('移除上下文')} aria-label={t('移除上下文')}
          onClick={actions.detach}><SymbolIcon name="close"/></button>
      </div>
      {context.omission && <small>{context.omission}</small>}
    </>}
  </div>;
}

function Review({ state, position, mode, insertion, actions }) {
  if (state === 'stale') return <>
    <span>{t('编辑内容或选择已变化。')}</span>
    <button type="button" className="button secondary" onClick={actions.toggle}>{t('重新选择')}</button>
  </>;
  if (state === 'same') return <span>{t('与选中步骤相同，无需替换。可继续描述要改动的内容。')}</span>;
  if (state === 'previous') return <>
    <span>{t('本轮没有新方案')}</span>
    <button type="button" className="button secondary" onClick={actions.previous}>{t('回看上一版')}</button>
  </>;
  const label = insertion ? '确认插入' : { new: '创建并打开', append: '追加到末尾', replace: '确认替换' }[mode];
  return <>
    <span><strong>{position}</strong><small>{t(mode === 'new' ? '创建后可保存到账号或本机草稿' : '应用后可撤销，需手动保存')}</small></span>
    <button type="button" className="button primary" onClick={actions.apply}>{t(label)}</button>
  </>;
}

function Match({ text, query }) {
  const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (at < 0) return text;
  const end = at + query.length;
  return <>{text.slice(0, at)}<mark>{text.slice(at, end)}</mark>{text.slice(end)}</>;
}

function Sources({ menu }) {
  const list = useRef(null);
  useLayoutEffect(() => {
    if (!menu) return;
    list.current.scrollTop = 0;
    menu.position();
  }, [menu?.results]);
  useLayoutEffect(() => {
    if (menu?.scroll) list.current.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [menu]);
  return <div id="agent-sources" hidden={!menu} onMouseDown={(event) => event.preventDefault()}>
    <div id="agent-options" role="listbox" aria-label={t('专家和上下文')} ref={list}>
      {menu?.results.map((item, i) => <Fragment key={i}>
        {menu.results[i - 1]?.section !== item.section &&
          <div className="agent-section-label" role="presentation">{item.section}</div>}
        <div className="agent-choice" id={'agent-choice-' + i} role="option" aria-selected={i === menu.index}
          title={[item.label, item.detail].filter(Boolean).join(' · ')}
          onPointerMove={(event) => {
            if (event.pointerType === 'mouse' && i !== menu.index && (event.movementX || event.movementY)) menu.select(i);
          }}
          onClick={() => menu.choose(i)}>
          <span className={'agent-choice-icon ' + (item.icon || 'resource')}>
            {item.entry ? <Icon spec={item.entry.icon} fallback={kinds[item.entry.type].icon}/> : <SymbolIcon name={item.icon}/>}
          </span>
          <span className="agent-choice-name"><Match text={item.label} query={menu.query}/></span>
          {item.detail && <span className="agent-choice-detail">{item.detail}</span>}
          <span className="agent-choice-key">{item.key}</span><SymbolIcon name="enter"/>
        </div>
      </Fragment>)}
    </div>
    <div id="agent-match-status" role="status" hidden={!menu?.status}>{menu?.status}</div>
    <div className="agent-key-hints" aria-hidden="true">
      <span><kbd>↑</kbd><kbd>↓</kbd> {t('选择')}</span><span><kbd>Enter</kbd> {t('添加')}</span><span><kbd>Esc</kbd> {t('关闭')}</span>
    </div>
  </div>;
}

function Composer({ view, ready }) {
  const { actions, busy, writing, context, disabled, placeholder, menu, model, home } = view;
  const blocked = !ready || busy;
  return <form id="agent-composer" onSubmit={(event) => {
    event.preventDefault();
    if (ready) actions?.send();
  }}>
    <Attachments writing={writing} context={context} busy={busy} actions={actions}/>
    <textarea id="agent-prompt" rows={1} maxLength={5000} placeholder={placeholder || t('问点什么，或输入 @ 引用专家和资源…')}
      aria-label={t('发送消息')} aria-autocomplete="list" aria-controls="agent-options" aria-haspopup="listbox"
      aria-activedescendant={menu?.index >= 0 ? 'agent-choice-' + menu.index : undefined}
      readOnly={menu?.loading || false} enterKeyHint="send" onInput={actions?.input}
      onKeyDown={ready ? actions?.keydown : undefined}/>
    <div className="agent-bottom">
      <button id="agent-add" type="button" aria-haspopup="listbox" aria-expanded={Boolean(menu && !menu.mention)}
        aria-controls="agent-options" title={t('添加专家或上下文')} aria-label={t('添加')}
        disabled={blocked} onClick={actions?.toggle}><SymbolIcon name="plus"/></button>
      <button id="agent-mention" type="button" aria-haspopup="listbox" aria-expanded={Boolean(menu?.mention)}
        aria-controls="agent-options" title={t('引用专家和资源')} aria-label={t('引用专家和资源')}
        disabled={blocked} onClick={actions?.mention}><SymbolIcon name="at"/></button>
      <button id="agent-configure" type="button" aria-label={t('模型设置')} title={model || t('模型设置')}
        disabled={blocked} onClick={actions?.configure}>
        <span id="agent-model-name">{model || t('配置模型')}</span><SymbolIcon name="down"/>
      </button>
      <button id="agent-send" type="submit" className="button primary" aria-label={t('发送')} title={t('发送')}
        hidden={busy || (!model && !home)} disabled={!ready || !actions || disabled}>
        <span id="agent-send-label">{t('发送')}</span><SymbolIcon name="send"/>
      </button>
      <button id="agent-stop" type="button" className="button secondary" hidden={!busy} onClick={actions?.stop}>
        <span data-ui-icon="fa:Solid_Stop"/>{t('停止')}
      </button>
    </div>
    <Sources menu={menu}/>
  </form>;
}

// 增量写入器保留已绘制的代码块、复制反馈与折叠位置，切换会话时随节点一起移交。
function Stream({ feed }) {
  const host = useRef(null);
  useLayoutEffect(() => { host.current.replaceChildren(feed); }, [feed]);
  return <div ref={host}/>;
}

function Turn({ item, language }) {
  if (item.applied) return <p className="agent-applied">{t('已应用到设计器，可用 Ctrl+Z 撤销。')}</p>;
  if (!item.feed) return <item.preview.Component {...item.preview} language={language}/>;
  return <section className="agent-turn">
    <div className="agent-user">
      {item.expert && <span className="agent-expert-label"><SymbolIcon name="bolt"/><span>{t('写动作专家')}</span></span>}
      <span>{item.prompt}</span>
    </div>
    <Stream feed={item.feed}/>
    {item.preview && <item.preview.Component {...item.preview} language={language}/>}
    {item.failure && <p className="agent-interrupted" role="alert" ref={item.failure.ref}>{t(item.failure.key, ...item.failure.args)}</p>}
  </section>;
}

export function Chat({ ready, onStarter }) {
  const view = useSyncExternalStore(chatView.subscribe, chatView.snapshot, chatView.server);
  const { actions, busy, turns, review, error, language, hasPrompt, stale, hidden, disclosure } = view;
  const empty = !turns.length && !error && !stale;
  return <section id="action-agent" aria-label="Quicker Agent" hidden={hidden} onKeyDown={actions?.panelKey}
    className={[empty && 'empty-chat', hasPrompt && 'has-prompt'].filter(Boolean).join(' ')}>
    <header className="agent-header">
      <span data-ui-icon="fa:Regular_CommentDots"/>
      <h2>Quicker Agent</h2>
      <button id="agent-clear" type="button" className="agent-icon" title={t('新对话')} aria-label={t('新对话')}
        hidden={!turns.length || busy} onClick={actions?.clear}><span data-ui-icon="fa:Solid_PenToSquare"/></button>
      <button id="agent-close" type="button" className="agent-icon" title={t('收起助手')} aria-label={t('收起助手')}
        onClick={actions?.hide}><span data-ui-icon="fa:Solid_Times"/></button>
    </header>
    <Welcome language={language}/>
    <div id="agent-log" tabIndex={0} aria-label={t('对话和方案')}>
      <section id="agent-intro" hidden={Boolean(turns.length)}>
        <div className="agent-mark"><span data-ui-icon="fa:Regular_CommentDots"/></div>
        <h3>{t('有什么可以帮你？')}</h3>
        <p>{t('直接提问，或从「添加」菜单选择写动作专家。也可以输入 @写动作。')}</p>
      </section>
      <div id="agent-turns">{turns.map((item) => <Turn key={item.id} item={item} language={language}/>)}</div>
      <div id="agent-progress" role="status" hidden/>
      <p id="agent-error" role="alert" hidden={!error}>{error}</p>
    </div>
    <div id="agent-review" hidden={!review}>{review && <Review {...review} actions={actions}/>}</div>
    <Composer view={view} ready={ready}/>
    <div className="agent-foot">
      <span id="agent-disclosure" title={disclosure}>{disclosure}</span>
      <button id="agent-context" type="button" hidden={!view.inspect} onClick={actions?.inspect}>{t('查看上下文')}</button>
    </div>
    <div id="home-starters" aria-label={t('试试这些需求')}>
      {starters.map(([name, symbol, title, description]) =>
        <button type="button" key={name} data-starter={name} disabled={!ready} onClick={() => onStarter(name)}>
          <SymbolIcon name={symbol}/><span className="starter-copy"><strong>{t(title)}</strong><small>{t(description)}</small></span>
        </button>)}
    </div>
    {view.dialog && <view.dialog.Component {...view.dialog} language={language}/>}
  </section>;
}
