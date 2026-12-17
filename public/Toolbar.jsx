import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from './ui.js';
import { QuickOpen } from './QuickOpen.jsx';
import { languages, locale, setLocale, t } from './i18n.js';

const modes = { light: '浅色', dark: '深色', system: '跟随系统' };
const symbols = { light: 'Sun', dark: 'Moon', system: 'Desktop' };
const names = { 'zh-CN': '中文', en: 'EN', ja: '日本語', ko: '한국어' };

function Picker({ id, title, label, options, value, choose, children, disabled }) {
  const holder = useRef(null);
  const [open, setOpen] = useState(false);
  const toggle = () => holder.current.firstElementChild;
  useLayoutEffect(() => {
    if (!open) return;
    holder.current.querySelector('[aria-checked=true]')?.focus();
    const dismiss = event => { if (!holder.current.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open]);
  function close() { setOpen(false); toggle().focus(); }
  function key(event) {
    if (event.key === 'Escape' && open) close();
    else if (['ArrowUp', 'ArrowDown'].includes(event.key)) {
      if (!open) setOpen(true);
      else {
        const rows = [...holder.current.querySelectorAll('[role=menuitemradio]')];
        rows[(rows.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length].focus();
      }
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  return <div className="preference-picker" ref={holder} onKeyDown={key}>
    <button type="button" id={id + '-toggle'} className="button text-button" aria-label={title} title={title} aria-haspopup="menu"
      disabled={disabled} aria-controls={id + '-options'} aria-expanded={open} onClick={() => setOpen(!open)}>{children}</button>
    <div id={id + '-options'} className="preference-menu" role="menu" aria-label={label} hidden={!open}>
      {open && Object.entries(options).map(([code, name]) =>
        <button type="button" role="menuitemradio" key={code} aria-checked={code === value} onClick={() => { close(); choose(code); }}
          lang={id === 'language' ? code : undefined} data-mode={id === 'theme' ? code : undefined}>
          {id === 'theme' ? <><Icon spec={'fa:Solid_' + symbols[code]} className="ui-icon" /><span className="theme-label">{t(name)}</span></> : name}
          {code === value && <Icon spec="fa:Solid_Check" className="ui-icon preference-check" />}
        </button>)}
    </div>
  </div>;
}

function Preferences({ actions }) {
  const [mode, setMode] = useState('system');
  const [dark, setDark] = useState(false);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    const system = matchMedia('(prefers-color-scheme: dark)');
    const sync = () => setDark(system.matches);
    function storage(event) {
      if (event.key === 'quicker.layout.theme' || event.key === null) {
        setMode(Object.hasOwn(modes, event.newValue) ? event.newValue : 'system');
      }
    }
    setMode(document.documentElement.dataset.mode || 'system');
    sync();
    system.addEventListener('change', sync);
    window.addEventListener('storage', storage);
    return () => {
      system.removeEventListener('change', sync);
      window.removeEventListener('storage', storage);
    };
  }, []);
  const theme = mode === 'system' ? (dark ? 'dark' : 'light') : mode;
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  async function language(code) {
    if (code === locale()) return;
    setBusy(true);
    try {
      if (await setLocale(code, true)) actions.refreshLanguage();
    } catch { actions.error(t('语言包加载失败，请重试。')); }
    finally { setBusy(false); }
  }
  function apply(next) {
    setMode(next);
    try { localStorage.setItem('quicker.layout.theme', next); } catch { /* 仅本页生效 */ }
  }
  return <>
    <Picker id="language" title={t('语言') + ' · ' + languages[locale()]} label={t('语言')} disabled={busy || !actions.refreshLanguage}
      options={languages} value={locale()} choose={language}>
      <Icon spec="fa:Solid_Language" className="ui-icon" /><span id="language-name">{names[locale()]}</span>
    </Picker>
    <Picker id="theme" label={t('主题')} options={modes} value={mode} choose={apply}
      title={t('主题') + ' · ' + t(modes[mode]) + (mode === 'system' ? ' (' + t(modes[theme]) + ')' : '')}>
      <span data-mode={mode}><Icon spec={'fa:Solid_' + symbols[mode]} className="ui-icon" /></span><span id="theme-name">{t('主题')}</span>
    </Picker>
  </>;
}

export function Toolbar({ actions, ready, expanded, user, offline }) {
  return (
  <header className="topbar">
    <div className="brand">
      <span className="brand-mark" aria-hidden="true">Q</span>
      <span className="brand-title">Quicker</span>
      <button className="button text-button" id="catalog-toggle" aria-controls="home-nav" aria-expanded={expanded} onClick={actions.toggleNav}
        aria-label={t(expanded ? '收起侧栏' : '展开侧栏')} title={t(expanded ? '收起侧栏' : '展开侧栏')} disabled={!ready}>
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="1.75" y="2.75" width="16.5" height="14.5" rx="2.25"/><path d="M7.5 3v14"/><path className="panel-shade" d="M3 4h3.5v12H3z" fill="currentColor" stroke="none"/></svg>
      </button>
    </div>
    <QuickOpen ready={ready} />
    <button id="agent-toggle" type="button" className="button" aria-controls="action-agent" aria-expanded="false"
      aria-label="侧栏助手" title="侧栏助手" disabled>
      <Icon spec="fa:Regular_CommentDots" className="ui-icon" />
    </button>
    <Preferences actions={actions} />
    <div className="account" id="account" hidden={!user}>
      <span id="account-initial" className="account-initial" aria-hidden="true">{Array.from(user?.name?.trim() ?? '')[0]?.toUpperCase() ?? 'Q'}</span>
      <span id="account-name" title={user?.username ?? ''}>{offline ? t('离线编辑') : user?.name}</span>
      <button id="alinko-account" hidden={offline} type="button" className="button text-button" title="Alinko" aria-label="Alinko"><Icon spec="fa:Solid_Link" className="ui-icon" /><span>Alinko</span></button>
      <button className="button text-button" id="logout" onClick={actions.logout} type="button"><Icon spec="fa:Solid_SignOutAlt" className="ui-icon" /><span data-button-label="">{t(offline ? '重新登录' : '退出')}</span></button>
    </div>
    <button type="button" id="show-login" className="button primary" hidden={!ready || Boolean(user)} onClick={actions.showLogin}><Icon spec="fa:Solid_User" className="ui-icon" />登录</button>
  </header>
  );
}
