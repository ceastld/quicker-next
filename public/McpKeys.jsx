import { useLayoutEffect, useRef, useState } from 'react';
import { Button, Card, Confirm, Copy, Glyph, stamp } from './McpControls.jsx';
import { grantExpiry } from './mcp-access.js';
import { t } from './i18n.js';

const scopes = {
  draft: ['file', '仅草稿', '仅创建和编辑草稿，无法访问账号动作。'],
  save: ['user', '账号读写', '可读写账号动作，不能发布分享。'],
  publish: ['upload', '账号读写与发布', '可读写账号动作、发布新分享和更新已有分享。'],
};
const durations = [[0, '随本次登录'], [30, '最长 30 天'], [90, '最长 90 天']];

function ScopeLabel({ value }) {
  const [icon, title, description] = scopes[value];
  return <>
    <span className="mc-scope-icon"><Glyph name={icon} /></span>
    <span className="mc-scope-copy"><strong>{t(title)}</strong><span>{t(description)}</span></span>
  </>;
}

function KeyEditor({ slot, fresh, pending, saveKey, close, sessionExpires, accountExpires }) {
  const dialog = useRef(null);
  const errorBox = useRef(null);
  const fields = useRef(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const access = slot.access;
  const creating = !slot.id;
  const [scope, setScope] = useState(access?.scope ?? 'draft');
  const [duration, setDuration] = useState(access?.days ?? 0);
  const [renew, setRenew] = useState(false);
  const days = scope === 'draft' ? 0 : duration;
  const same = !creating && scope === (access?.scope ?? 'draft') && days === (access?.days ?? 0);
  const changed = !same || renew;
  const end = grantExpiry({ days, keyExpires: slot.expires, sessionExpires, accountExpires });
  const until = changed ? end : access?.expires;
  const verify = changed && !creating && days > 0 && fresh?.id !== slot.id;
  const submitLabel = creating ? (scope === 'draft' ? '创建密钥' : '创建并授权')
    : same && renew ? '续期授权' : scope === 'draft' && access?.expires ? '取消授权' : '保存权限';

  useLayoutEffect(() => {
    const node = dialog.current;
    node.showModal();
    node.querySelector(creating ? '#mc-key-name' : 'input:checked')?.focus({ preventScroll: true });
    return () => node.close();
  }, [creating]);
  useLayoutEffect(() => { if (error) errorBox.current?.focus(); }, [error]);

  // 窄屏上显示刚展开的时长或验证框，同时保留当前选择在视口中。
  useLayoutEffect(() => {
    const area = fields.current;
    const selected = area.querySelector('input[type=radio]:focus')?.parentElement;
    if (!selected || !changed || !area.clientHeight) return;
    const top = selected.getBoundingClientRect().top - area.getBoundingClientRect().top;
    area.scrollTop += Math.max(0, Math.min(top - 6, area.scrollHeight - area.clientHeight - area.scrollTop));
  }, [scope, days, changed]);

  async function submit(event) {
    event.preventDefault();
    if (pending || !changed) return;
    const { keyName, original } = event.currentTarget.elements;
    const label = creating ? keyName.value.trim() : slot.label;
    if (!label) {
      keyName.setCustomValidity(t('请填写 1 到 48 个字符的密钥名称。'));
      keyName.reportValidity();
      return;
    }
    const mcpKey = verify ? original.value : !creating && fresh?.id === slot.id ? fresh.token : undefined;
    if (original) original.value = '';
    setError('');
    setSaving(true);
    if (await saveKey({ id: slot.id, label, scope, days, mcpKey }, setError)) close();
    else setSaving(false);
  }

  return <dialog className="mc-key-dialog" ref={dialog} aria-labelledby="mc-key-title"
    onCancel={event => { event.preventDefault(); if (!saving) close(); }}>
    <form onSubmit={submit} onChange={() => setError('')}>
      <header>
        <span className="mc-key-icon"><Glyph name={creating ? 'key' : 'sliders'} /></span>
        <div>
          <h2 id="mc-key-title">{t(creating ? '创建密钥' : '调整权限')}</h2>
          <p>{creating ? t('每把密钥可存 30 个草稿，90 天后连同草稿一起过期。')
            : <><bdi>{slot.label}</bdi> · {t('密钥到期 {0}', stamp(slot.expires))}</>}</p>
        </div>
        <Button icon="close" aria-label={t('关闭')} className="mc-quiet" disabled={saving} onClick={close} />
      </header>
      <div className="mc-key-fields" ref={fields}>
        {creating && <label className="mc-key-input">{t('密钥名称')}
          <input id="mc-key-name" name="keyName" placeholder={t('密钥名称，例如 Codex')} autoComplete="off" required
            disabled={saving} maxLength={48} onInput={event => event.currentTarget.setCustomValidity('')} />
        </label>}
        <fieldset disabled={saving}>
          <legend>{t('权限范围')}</legend>
          <div className="mc-choices">
            {Object.keys(scopes).map(value => <label key={value} className="mc-choice" data-scope={value}>
              <input type="radio" name="scope" value={value} checked={scope === value}
                onChange={() => { setScope(value); setRenew(false); }} />
              <ScopeLabel value={value} />
              <span className="mc-choice-mark"><Glyph name="check" /></span>
            </label>)}
          </div>
        </fieldset>
        {scope === 'draft' ? access?.expires && <p className="mc-key-note">{t('取消后保留草稿，未提交的预览会失效。')}</p> :
          <fieldset disabled={saving}>
            <legend>{t('账号授权有效期')}</legend>
            <div className="mc-periods">
              {durations.map(([value, label]) => <label key={value}>
                <input type="radio" name="days" value={value} checked={days === value}
                  onChange={() => { setDuration(value); setRenew(false); }} />
                {days === value && <Glyph name="check" />}{t(label)}
              </label>)}
            </div>
            <div className="mc-key-note" aria-live="polite">
              {Number.isFinite(until) && <div className="mc-expiry">
                <Glyph name="clock" />{t(changed ? '预计授权至 {0}' : '授权至 {0}', stamp(until, true))}
                {!changed && days > 0 && end > until + 60000 &&
                  <Button className="mc-link" label="续期授权" onClick={() => setRenew(true)} />}
              </div>}
              <p>{t(days ? '独立授权在退出网页或服务重启后仍有效，可随时取消。' : '退出登录或服务重启后，账号权限失效。')}</p>
            </div>
          </fieldset>}
        {verify && <label className="mc-key-input">{t('验证原密钥')}
          <input name="original" disabled={saving} type="password" autoComplete="off" spellCheck={false} required
            placeholder={t('粘贴这把 MCP 密钥')} />
          <span>{t('独立授权需要验证这把密钥的原文。')}</span>
        </label>}
        {error && <p className="mc-error" role="alert" tabIndex={-1} ref={errorBox}>{error}</p>}
      </div>
      <footer>
        <Button label="取消" disabled={saving} onClick={close} />
        <Button type="submit" icon={pending ? undefined : creating ? 'plus' : 'check'} className="mc-primary"
          disabled={!changed || pending} label={saving ? '处理中…' : pending ? '正在加载…' : submitLabel} />
      </footer>
    </form>
  </dialog>;
}

function IssuedKey({ fresh, hideKey, report }) {
  const [visible, setVisible] = useState(false);
  const box = useRef(null);
  useLayoutEffect(() => { box.current.querySelector('.mc-primary').focus(); }, []);
  return <div className="mc-issued" ref={box} role="region" aria-label={t('密钥已创建')}>
    <strong><Glyph name="check" />{t('密钥已创建')}</strong>
    <p>{t('密钥只显示一次，请立即复制并妥善保存。')}</p>
    {fresh.warning && <p role="alert" className="mc-error">{fresh.warning}</p>}
    <form className="mc-control" onSubmit={event => event.preventDefault()}>
      <input readOnly type={visible ? 'text' : 'password'} value={fresh.token} autoComplete="off" aria-label={t('新密钥')} />
      <Button aria-pressed={visible} label={visible ? '隐藏' : '显示'} onClick={() => setVisible(!visible)} />
      <Copy label="复制密钥" text={fresh.token} className="mc-primary" report={report} />
    </form>
    <Button label="已保存，隐藏密钥" onClick={hideKey} className="mc-link" icon="check" />
  </div>;
}

export function Keys(props) {
  const { loggedIn, login, spaces, loading, pending, refresh, fresh, showDrafts, revoke, warning } = props;
  const [editing, edit] = useState(null);
  const empty = !spaces.length && !loading;
  const actions = <div className="mc-actions">
    {loggedIn && refresh}
    {!fresh && <Button id="mc-new-key" icon="plus" label={loggedIn ? '创建密钥' : '登录并创建密钥'}
      className="mc-primary" onClick={loggedIn ? () => edit({}) : login} />}
  </div>;
  return <Card title={loggedIn ? '我的密钥' : '创建密钥'} className="mc-keys" action={actions}>
    {editing && <KeyEditor {...props} slot={editing} close={() => edit(null)} />}
    {fresh && (!editing || editing.id) && <IssuedKey {...props} />}
    {loading && <p className="mc-hint">{t('正在加载…')}</p>}
    {empty && <>
      <p className="mc-hint">{t(loggedIn ? '每把密钥都有独立的草稿空间。请为不同客户端分别创建密钥。'
        : '登录 Quicker 后即可创建、查看和撤销密钥。')}</p>
      <div className="mc-key-guide">{Object.keys(scopes).map(value =>
        <div key={value} data-scope={value}><ScopeLabel value={value} /></div>)}</div>
    </>}
    {spaces.map(slot => {
      const { id, label, access } = slot;
      const scope = access?.scope ?? 'draft';
      const [icon, title] = scopes[scope];
      return <div className="mc-key" key={id} role="group" aria-label={label}>
        <div className="mc-key-id">
          <span className="mc-key-icon"><Glyph name="key" /></span>
          <div className="mc-name"><strong>{label}</strong><small>{t('密钥到期 {0}', stamp(slot.expires))}</small></div>
        </div>
        {slot.unverified ? <p className="mc-unverified">{t('权限状态未知，请刷新。')}</p> : <div className="mc-access">
          <div><span className="mc-badge" data-scope={scope}><Glyph name={icon} />{t(title)}</span>
            {access?.expires && <span>{t(access.days === 90 ? '最长 90 天' : access.days === 30 ? '最长 30 天' : '随登录')}</span>}</div>
          <small>{access?.expires ? t('授权至 {0}', stamp(access.expires, true)) : t('未授权访问账号')}</small>
        </div>}
        <div className="mc-key-actions">
          <Button icon="sliders" label="调整权限" className="mc-edit" disabled={pending || slot.unverified} onClick={() => edit(slot)} />
          <Button className="mc-link" onClick={() => showDrafts(id)}>{t('{0} 个草稿', slot.drafts.length)}</Button>
          <Confirm label="撤销密钥" disabled={pending} text={warning} confirm={() => revoke(id)} />
        </div>
      </div>;
    })}
    {!!spaces.length && <p className="mc-key-tip"><Glyph name="shield" />{t('授权到期后，密钥仍可用于草稿，直至密钥到期。')}</p>}
  </Card>;
}
