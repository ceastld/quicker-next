import { Fragment, useEffect, useRef, useState } from 'react';
import { renderInto, unmountFrom } from './ui.js';
import { t, locale } from './i18n.js';

import { endpoint, formats, tools, writeLabels, pages, readWithKey, manageWithKey } from './mcp.js';

const paths = {
  plug: 'M9 3v5m6-5v5M5 8h14m-12 0v4a5 5 0 0 0 10 0V8m-5 9v4',
  key: 'M14 13a5.5 5.5 0 1 0-3-3L3 18v3h4v-3h3v-2zM17 7h.01',
  copy: 'M9 8h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM4 16H3V5a2 2 0 0 1 2-2h10v2',
  plus: 'M12 5v14M5 12h14', arrow: 'M4 12h16m-6-6 6 6-6 6', right: 'm9 6 6 6-6 6',
  check: 'm5 12 5 5L20 7', link: 'm10 14 4-4M8 11l-3 3a4 4 0 0 0 6 6l3-3M16 13l3-3a4 4 0 0 0-6-6l-3 3',
  reload: 'M20 9a8.5 8.5 0 1 0 .2 5M20 4v5h-5', code: 'm6 7-5 5 5 5m12-10 5 5-5 5M14 4l-4 16',
  bolt: 'M14 2 4 14h7l-1 8 10-12h-7z', shield: 'M12 2 4 5v6q0 7 8 11 8-4 8-11V5zM9 12l2 2 4-5',
  eye: 'M2 12q10-15 20 0-10 15-20 0M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  close: 'M6 6l12 12M6 18 18 6', search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
};

function Glyph({ name }) {
  return <svg viewBox="0 0 24 24" className="mcp-line" aria-hidden="true"><path d={paths[name]} /></svg>;
}

function stamp(time, full = false) {
  return new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', ...(full && { timeStyle: 'short' }) }).format(time);
}

function Button({ className = '', icon, label, children, ...props }) {
  return <button type="button" className={'mc-btn ' + className} {...props}>
    {icon && <Glyph name={icon} />}{label && t(label)}{children}
  </button>;
}

function Card({ title, action, className = '', children }) {
  return <div className={'mc-card ' + className}>
    <div className="mc-heading"><h2>{t(title)}</h2>{action}</div>{children}
  </div>;
}

function Copy({ label, text, report, className = 'mc-quiet' }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      report(t('已复制'));
      setCopied(true);
    } catch { report(t('复制失败，请检查剪贴板权限。')); }
  }
  return <Button label={label} title={t(label)} className={className} onClick={copy} icon={copied ? 'check' : 'copy'} />;
}

function Confirm({ label, text, confirm }) {
  const [asked, setAsked] = useState(false);
  const trigger = useRef(null);
  if (!asked) return <button ref={trigger} type="button" className="mc-btn mc-danger" onClick={() => setAsked(true)}>{t(label)}</button>;
  return <div className="mc-confirm"><span>{t(text)}</span>
    <Button autoFocus label="取消" onClick={() => { setAsked(false); requestAnimationFrame(() => trigger.current?.focus()); }} />
    <Button label="确认" className="mc-danger" onClick={() => { setAsked(false); confirm(); }} />
  </div>;
}

function Link({ tab, go, label }) {
  return <Button label={label} className="mc-link" onClick={() => go(tab)}><Glyph name="arrow" /></Button>;
}

function Connection({ report }) {
  const [format, select] = useState('Codex');
  return <Card className="mc-connection" title="客户端接入" action={<span className="mc-protocol">Streamable HTTP</span>}>
    <p className="mc-label">{t('服务地址')}</p>
    <div className="mc-endpoint"><Glyph name="link" /><code>{endpoint}</code><Copy label="复制地址" text={endpoint} report={report} /></div>
    <div className="mc-bar">
      <div className="mc-switch">{Object.keys(formats).map(name =>
        <Button key={name} label={name} aria-pressed={name === format} onClick={() => select(name)} />)}</div>
      <Copy label="复制配置" text={formats[format]} report={report} key={format} />
    </div>
    <pre className="mc-snippet">{formats[format].split(/("[^"\n]*"|\[mcp_servers\.\w+\]|<API_KEY>|Authorization|Content-Type|Accept|POST)/g)
      .map((piece, index) => index % 2 ? <span key={index} className={piece.startsWith('"') ? 'mc-literal' : 'mc-property'}>{piece}</span> : piece)}</pre>
    <p className="mc-hint">{t(format === 'Codex' ? '将密钥设置为环境变量 QUICKER_NEXT_MCP_KEY，再启动 Codex。'
      : '在客户端用实际密钥替换 <API_KEY>，不要发到对话中。')}</p>
  </Card>;
}

function Start({ go, recent }) {
  function step(index) {
    if (index === 0) return go('keys');
    if (index === 2 && recent) return go('drafts');
    const node = document.querySelector(index === 1 ? '.mc-connection' : '.mc-example');
    node.scrollIntoView({ block: 'center' });
    node.querySelector(index === 1 ? '.mc-bar > button' : 'button').focus({ preventScroll: true });
  }
  return <Card className="mc-start" title="快速开始">
    <ol className="mc-steps">{['创建或使用已有密钥', '复制客户端配置', recent ? '打开草稿' : '在对话中编写动作'].map((label, index) =>
      <li key={label}><Button onClick={() => step(index)}><span>{index + 1}</span>{t(label)}<Glyph name="right" /></Button></li>)}</ol>
    <div className="mc-safety"><Glyph name="shield" /><p>{t('默认仅能编辑草稿。要保存到账号或发布分享，请在「API 密钥」中授权。')}</p></div>
    <Link go={go} label="管理密钥" tab="keys" />
  </Card>;
}

function Catalog({ report }) {
  const sections = { search_modules: '模块与草稿', get_account_access: '账号动作', get_publication: '发布与更新' };
  return <div className="mc-card mc-catalog">{tools.map(([name, description, input]) => {
    const write = writeLabels[name], text = JSON.stringify(input, null, 2);
    return <Fragment key={name}>
      {sections[name] && <div className="mc-heading"><h2>{t(sections[name])}</h2></div>}
      <details>
        <summary><Glyph name="code" /><div className="mc-name"><code>{name}</code><span>{t(description)}</span></div>
          <span className={'mc-tag ' + (write ? 'mc-write' : 'mc-read')}>{t(write || '只读')}</span><Glyph name="right" /></summary>
        <div className="mc-bar"><small>{t('参数示例')}</small><Copy label="复制参数" text={text} report={report} /></div>
        <pre className="mc-snippet">{text}</pre>
      </details>
    </Fragment>;
  })}</div>;
}

function Permissions({ slot: { id, access, expires, label }, grant, fresh, sessionExpires, accountExpires }) {
  const scope = access?.scope ?? 'draft';
  const [next, setNext] = useState(scope);
  const [duration, setDuration] = useState(access?.days ?? 0);
  const days = next === 'draft' ? 0 : duration;
  const unchanged = next === scope && days === (access?.days ?? 0);
  const end = unchanged ? access?.expires : Math.min(expires,
    days ? Date.now() + days * 86400_000 : sessionExpires, accountExpires ?? Infinity);
  const secret = useRef(null);
  const note = unchanged ? '' : t(next === 'publish' ? '允许持有密钥的 Agent 读取、修改账号动作，发布新分享或更新已有分享。'
    : next === 'save' ? '允许持有密钥的 Agent 读取和修改账号动作。' : '取消后保留草稿，未提交的预览会失效。');
  return <div className="mc-grant">
    <div className="mc-control">
      <select aria-label={t('{0} 的账号权限', label)} value={next} onChange={event => setNext(event.target.value)}>
        <option value="draft">{t('仅草稿')}</option><option value="save">{t('账号读写')}</option>
        <option value="publish">{t('账号读写与发布')}</option>
      </select>
      {Number.isFinite(sessionExpires) && next !== 'draft' && <>
        <select aria-label={t('授权时长')} value={duration} onChange={event => setDuration(Number(event.target.value))}>
          <option value="0">{t('随本次登录')}</option><option value="30">{t('最长 30 天')}</option><option value="90">{t('最长 90 天')}</option>
        </select>
        {!unchanged && !!days && fresh?.id !== id && <input type="password" ref={secret} autoComplete="off" spellCheck={false}
          aria-label={t('粘贴这把 MCP 密钥')} placeholder={t('粘贴这把 MCP 密钥')} />}
      </>}
      <Button hidden={unchanged} label={next === 'draft' ? '取消授权' : '确认授权'}
        onClick={() => grant(id, next, days, secret.current)} className="mc-primary" />
    </div>
    {next !== 'draft' && Number.isFinite(end) && <p className="mc-expiry">{t('账号权限至 {0}', stamp(end, true))}</p>}
    {(note || !!days) && <p className="mc-hint">{note}{days ? ' ' + t('独立授权在退出网页或服务重启后仍有效，可随时取消。') : ''}</p>}
  </div>;
}

function CreateKey({ fresh, loggedIn, login, create, hideKey, report }) {
  const [visible, setVisible] = useState(false);
  return <Card className="mc-create" title="创建密钥">
    {!loggedIn ? <>
      <p className="mc-hint">{t('登录 Quicker 后即可创建、查看和撤销密钥。')}</p>
      <Button label="登录并创建密钥" onClick={login} className="mc-primary" icon="plus" />
    </> : <>
      {fresh ? <>
        <p className="mc-banner">{t('密钥只显示一次，请立即复制并妥善保存。')}</p>
        <div className="mc-control">
          <input readOnly type={visible ? 'text' : 'password'} value={fresh.token} autoComplete="off" aria-label={t('新密钥')} />
          <Button label={visible ? '隐藏' : '显示'} onClick={() => setVisible(!visible)} />
          <Copy label="复制密钥" text={fresh.token} className="mc-primary" report={report} />
        </div>
        <Button label="已保存，隐藏密钥" onClick={hideKey} className="mc-link" icon="check" />
      </> : <form className="mc-form" onSubmit={event => {
        event.preventDefault();
        const input = event.currentTarget.elements.label;
        if (!input.value.trim()) return input.focus();
        create(input.value.trim());
      }}>
        <label htmlFor="mc-key-name">{t('密钥名称')}</label>
        <div className="mc-control"><input id="mc-key-name" name="label" placeholder={t('密钥名称，例如 Codex')} autoComplete="off" maxLength={48} required />
          <Button type="submit" className="mc-primary" label="创建密钥" icon="plus" /></div>
      </form>}
      <p className="mc-hint">{t('每把密钥可存 30 个草稿，90 天后连同草稿一起过期。')}</p>
    </>}
  </Card>;
}

const warning = '撤销密钥会同时删除它的全部草稿。确定继续吗？';
function UseKey({ connected, target, loggedIn, login, disconnect, revoke, connect }) {
  return <Card className="mc-use" title="使用已有密钥打开草稿">
    {connected && !target ? <>
      <p className="mc-hint">{t('已连接。离开 MCP 工作台后会清除此处输入的密钥。')}</p>
      <div className="mc-actions"><Button label="断开连接" onClick={disconnect} />
        <Confirm label="撤销密钥" text={warning} confirm={() => revoke()} /></div>
    </> : <>
      {target && !loggedIn && <><p className="mc-hint">{t('请登录创建此草稿的账号，或使用对应的密钥。')}</p>
        <Button label="登录" onClick={login} icon="key" /></>}
      <form className="mc-form" onSubmit={event => {
        event.preventDefault();
        const input = event.currentTarget.elements.secret;
        connect(input);
      }}>
        <label htmlFor="mc-existing">{t('已有密钥')}</label>
        <div className="mc-control">
          <input id="mc-existing" name="secret" type="password" autoComplete="off" spellCheck={false} required placeholder="qn_mcp_…" />
          <Button type="submit" className="mc-primary" label={target ? '打开草稿' : '读取草稿'} icon="key" />
        </div>
      </form>
      <p className="mc-hint">{t('密钥只在本页使用，不会写入浏览器存储。')}</p>
    </>}
  </Card>;
}

function Drafts({ rows, slots, initialScope, recent, go, refresh, loading, open, remove }) {
  const [scope, filter] = useState(initialScope);
  const [search, query] = useState('');
  const selected = slots.some(slot => slot.id === scope) ? scope : '';
  const matches = recent ? rows.slice(0, 4) : rows.filter(row => (!selected || row.slot.id === selected)
    && row.title.toLowerCase().includes(search.trim().toLowerCase()));
  return <Card title={recent ? '最近草稿' : '草稿列表'} className="mc-list"
    action={recent ? <Link go={go} tab="drafts" label="查看全部" /> : refresh}>
    {!recent && slots.length > 0 && <div className="mc-control mc-filter">
      <input type="search" value={search} aria-label={t('搜索草稿')} placeholder={t('搜索草稿')} onChange={event => query(event.target.value)} />
      <select aria-label={t('按密钥筛选')} value={selected} onChange={event => filter(event.target.value)}>
        <option value="">{t('全部密钥')}</option>
        {slots.map(slot => <option key={slot.id} value={slot.id}>{slot.label}</option>)}
      </select>
    </div>}
    <div className="mc-rows">
      {!matches.length && <p className="mc-hint">{t(loading ? '正在加载…' : search ? '没有匹配的草稿。' : '暂无草稿。连接后请让 Agent 编写一个动作。')}</p>}
      {matches.map(row => <div key={row.slot.id + ':' + row.id + ':' + row.revision} className="mc-record">
        <Button className="mc-open" onClick={() => open(row)}>
          <Glyph name="bolt" /><div className="mc-name"><strong>{row.title}</strong>
            <small>{row.slot.label}  ·  v{row.revision}  ·  {stamp(row.updated, true)}</small></div><Glyph name="right" />
        </Button>
        {!recent && <Confirm label="删除" text="删除这个 MCP 草稿？" confirm={() => remove(row)} />}
      </div>)}
    </div>
  </Card>;
}

function McpWorkspace(props) {
  const { page, go, slots, spaces, rows, loggedIn, login, problem, loading, target, report, revoke, grant, showDrafts } = props;
  const refresh = <Button label="刷新" className="mc-quiet" icon="reload" onClick={props.reload} />;
  const recent = rows.length > 0;
  const prompt = t('写一个动作，去掉选中文字首尾的空白并复制到剪贴板。先给我看保存预览，等我确认后保存到账号。');
  const hint = <p className="mc-hint">{t('正在加载…')}</p>;
  const alert = useRef(null);
  useEffect(() => { if (problem) alert.current?.scrollIntoView({ block: 'nearest' }); }, [problem]);
  return <>
    <div className="mc-content">
      <div className="mc-intro">
        <div className="mc-title"><h1 id="mcp-title" tabIndex={-1}>{t('MCP 工作台')}</h1></div>
        {page === 'overview' && <div className="mc-actions">
          <Button label="使用已有密钥" icon="key" onClick={() => go('drafts')} />
          <Button label={loggedIn ? '创建密钥' : '登录并创建密钥'} className="mc-primary" icon="plus" onClick={() => {
            go('keys');
            if (!loggedIn) login();
            else document.getElementById('mc-key-name')?.focus();
          }} />
        </div>}
        {page === 'drafts' && !target && <Link tab="keys" go={go} label="管理密钥" />}
      </div>
      <nav className="mc-tabs" aria-label="MCP">{Object.entries(pages).map(([tab, name]) => {
        const count = { keys: spaces.length, drafts: rows.length, tools: tools.length }[tab];
        return <Button label={name} key={tab} onClick={() => go(tab)} aria-current={page === tab ? 'page' : undefined}>
          {!!count && <span className="mc-count">{count}</span>}
        </Button>;
      })}</nav>
      <p ref={alert} className="mc-error" role="alert" hidden={!problem}>{problem}</p>
      {page === 'overview' && <>
        <div className="mc-dashboard"><Connection report={report} /><Start go={go} recent={recent} /></div>
        {recent ? <Drafts {...props} recent /> :
          <Card className="mc-example" title="试着对 Agent 说" action={<Copy label="复制指令" text={prompt} report={report} />}>
            <div className="mc-prompt"><Glyph name="bolt" /><p>{prompt}</p></div>
          </Card>}
      </>}
      {page === 'keys' && <>
        <CreateKey key={props.fresh?.id || 'create'} {...props} />
        {loggedIn && <Card title="我的密钥" action={refresh}>
          {!!spaces.length && <p className="mc-hint">{t(Number.isFinite(props.sessionExpires) ? '可随本次登录授权，或独立授权 30 天、90 天。密钥或 Quicker 授权提前到期时需重新授权。' : '账号权限随登录会话到期。退出登录或服务重启后需重新授权。')}</p>}
          {loading ? hint : !spaces.length && !problem && <p className="mc-hint">{t('还没有密钥。')}</p>}
          {spaces.map(slot => <div className="mc-record mc-key" key={slot.id}>
            <Glyph name="key" /><div className="mc-name"><strong>{slot.label}</strong><small>{t('{0} 到期', stamp(slot.expires))}</small></div>
            <Button className="mc-link" onClick={() => showDrafts(slot.id)}>{t('{0} 个草稿', slot.drafts.length)}</Button>
            <Confirm label="撤销密钥" text={warning} confirm={() => revoke(slot.id)} />
            <Permissions key={slot.access?.expires} slot={slot} grant={grant} fresh={props.fresh}
              sessionExpires={props.sessionExpires} accountExpires={props.accountExpires} />
          </div>)}
        </Card>}
        <UseKey {...props} />
      </>}
      {page === 'drafts' && (target && loading ? hint : <>
        {target && <Link go={go} label="返回草稿列表" tab="drafts" />}
        <UseKey {...props} key={target || 'list'} />
        {!target && <Drafts key={props.initialScope} {...props} refresh={refresh} />}
      </>)}
      {page === 'tools' && <Catalog report={report} />}
    </div>
    <div className="mc-status" role="status">{props.status}</div>
  </>;
}

export function createMcpWorkspace({ api, signedIn, go, openAction, login }) {
  const host = document.getElementById('mcp-workspace');
  let page = 'overview', target, spaces = [], manual, fresh, generation = 0;
  let sessionExpires, accountExpires;
  let loading = false, timer, problem = '', pending = false, scope = '', status = '';
  const command = (name, body = {}) => api('/api/mcp/' + name, body);
  const active = () => !host.hidden;
  function report(text) {
    clearTimeout(timer);
    status = text;
    if (text) timer = setTimeout(() => { status = ''; render(); }, 3200);
    render();
  }
  function render() {
    if (!active()) return;
    const slots = manual ? [...spaces, manual] : spaces;
    const rows = slots.flatMap(slot => slot.drafts.map(draft => ({ ...draft, slot }))).sort((a, b) => b.updated - a.updated);
    renderInto(host, <McpWorkspace key={generation} {...{
      page, go, slots, spaces, rows, loggedIn: signedIn(), login, problem, loading, target, report, status,
      initialScope: scope, connected: !!manual, fresh, sessionExpires, accountExpires, reload: () => run(reload),
      showDrafts(id) { scope = id; go('drafts'); },
      disconnect() { manual = null; scope = ''; render(); },
      hideKey() { fresh = null; render(); },
      create: label => run(async current => {
        const { token, id } = await command('issue', { label });
        if (!current()) return;
        fresh = { token, id };
        render();
        await reload(current);
      }),
      grant: (id, next, days, secret) => run(async current => {
        const mcpKey = days ? (fresh?.id === id ? fresh.token : secret?.value.trim()) : undefined;
        if (secret) secret.value = '';
        if (days && !/^qn_mcp_[\w-]{43}$/.test(mcpKey ?? '')) throw new Error(t('请填写与该授权对应的 MCP 密钥。'));
        await command('authorize', { id, scope: next, ...(Number.isFinite(sessionExpires) && { days, mcpKey }), confirmed: true });
        if (!current()) return;
        await reload(current);
        if (current()) report(t('权限已更新'));
      }),
      revoke: id => run(async current => {
        if (id) await command('revoke', { id });
        else await manageWithKey(manual.key, { action: 'revoke', confirmed: true });
        if (!current()) return;
        if (!id) { manual = null; scope = ''; }
        if (fresh?.id === id) fresh = null;
        await reload(current);
      }),
      open: ({ slot, id }) => run(async current => {
        const data = slot.key ? await readWithKey(slot.key, id) : await command('open', { id });
        if (current()) openAction(data.action, data.warnings);
      }),
      remove: ({ slot, id, revision }) => run(async current => {
        if (slot.key) await manageWithKey(slot.key, { action: 'remove', id, revision });
        else await command('remove', { id, revision });
        if (current()) await reload(current);
      }),
      connect(input) {
        if (pending) return;
        const key = input.value.trim();
        if (!/^qn_mcp_[\w-]{43}$/.test(key)) {
          input.focus();
          problem = t('无法读取草稿，请检查密钥和链接。');
          return render();
        }
        input.value = '';
        run(async current => {
          const result = await readWithKey(key, target);
          if (!current()) return;
          if (target) return openAction(result.action, result.warnings);
          manual = { key, id: 'manual', label: t('已有密钥'), drafts: result.actions };
          scope = 'manual';
          if (page === 'keys') go('drafts');
          else render();
        });
      },
    }} />);
  }
  async function run(task) {
    if (pending || !active()) return;
    pending = true;
    const ticket = generation;
    const current = () => active() && generation === ticket;
    problem = '';
    render();
    host.setAttribute('aria-busy', 'true');
    try {
      await task(current);
    } catch (error) {
      if (current()) {
        loading = false;
        problem = error.message;
        render();
      }
    } finally {
      if (current()) {
        pending = false;
        host.removeAttribute('aria-busy');
      }
    }
  }
  async function reload(current) {
    if (signedIn()) {
      const result = await command('list');
      if (!current()) return;
      spaces = result.spaces;
      sessionExpires = result.sessionExpires;
      accountExpires = result.accountExpires;
    }
    if (manual) {
      const result = await readWithKey(manual.key);
      if (!current()) return;
      manual.drafts = result.actions;
      const ids = new Set(manual.drafts.map((row) => row.id));
      if (spaces.some((slot) => slot.drafts.some((row) => ids.has(row.id)))) {
        manual = null;
        scope = '';
      }
    }
    loading = false;
    render();
  }
  function show(tab, id) {
    generation++;
    pending = false;
    problem = '';
    clearTimeout(timer);
    status = '';
    host.hidden = false;
    host.removeAttribute('aria-busy');
    target = id || null;
    page = target ? 'drafts' : Object.hasOwn(pages, tab) ? tab : 'overview';
    if (page !== 'keys') fresh = null;
    if (page !== 'drafts') scope = '';
    loading = signedIn() && !spaces.length && page !== 'tools';
    render();
    host.scrollTop = 0;
    document.getElementById('mcp-title').focus({ preventScroll: true });
    if (target && (manual || signedIn())) {
      return run(async (current) => {
        const byKey = manual && (manual.drafts.some((d) => d.id === target) || !signedIn());
        const row = byKey ? await readWithKey(manual.key, target) : await command('open', { id: target });
        if (current()) openAction(row.action, row.warnings);
      });
    }
    if (page !== 'tools' && !target && (signedIn() || manual)) return run(reload);
  }
  function reset() {
    generation++;
    pending = loading = false;
    host.removeAttribute('aria-busy');
    manual = fresh = null;
    spaces = [];
    sessionExpires = accountExpires = undefined;
    problem = scope = '';
    clearTimeout(timer);
    status = '';
    if (active()) queueMicrotask(render);
  }
  function leave() {
    host.hidden = true;
    unmountFrom(host);
    reset();
  }
  window.addEventListener('pagehide', reset);
  return { show, leave, reset, refreshLanguage: render };
}
