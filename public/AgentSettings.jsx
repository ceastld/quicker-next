import { Icon, renderInto, unmountFrom } from './ui.js';
import { t } from './i18n.js';

const Glyph = ({ name }) => <Icon spec={'fa:Solid_' + name} className="ui-icon"/>;

function Field({ name, view, ...props }) {
  return <input id={'agent-' + name} value={view.fields[name]} autoComplete="off" autoCapitalize="off" spellCheck={false}
    onChange={(e) => view.actions.change(name, e.currentTarget.value)} {...props}/>;
}

function Direct({ view }) {
  const { actions, fields } = view;
  return <>
    <p className="agent-settings-info">{t('浏览器直连兼容 OpenAI 的服务，服务需允许跨域请求。发送时会提供对话和相关动作内容，不携带 Quicker 登录信息。')}</p>
    <div className="agent-settings-field">
      <label htmlFor="agent-base-url">{t('服务地址 (Base URL)')}</label>
      <Field name="base-url" type="url" view={view} required placeholder="https://api.openai.com/v1"/>
      <small>{t('按服务商要求保留 /v1 等路径，无需填写 /chat/completions。')}</small>
    </div>
    <div className="agent-settings-field">
      <div className="agent-settings-row">
        <label htmlFor="agent-api-key">{t('API 密钥')}</label>
        <button type="button" className="button text-button" onClick={actions.forget} hidden={!view.showForget}>{t('忘记密钥')}</button>
      </div>
      <Field name="api-key" type="password" view={view}
        placeholder={t(view.retain ? '已设置，留空沿用当前密钥' : '无需密钥的服务可留空')}/>
      <label className="checkbox">
        <input type="checkbox" checked={fields.remember} onChange={(e) => actions.change('remember', e.currentTarget.checked)}/>
        <span>{t('刷新后在此标签页保留密钥')}</span>
      </label>
    </div>
  </>;
}

function Profiles({ view: { actions, rows, switchesService } }) {
  return <>
    <div className="agent-profile-heading">
      <strong>{t('账号配置')} · {rows.length}</strong>
      <button type="button" className="button text-button agent-profile-add" id="agent-profile-add" onClick={() => actions.beginEdit()}>
        <Glyph name="Plus"/>{t('新增配置')}
      </button>
    </div>
    <div className="agent-profile-list">
      {rows.map(({ active, label, detail, id, model }) =>
        <div className={'agent-profile' + (active ? ' current' : '')} key={id}>
          <button type="button" className="agent-profile-pick" aria-pressed={active} title={label}
            aria-label={t('切换到「{0}」', label)} onClick={() => actions.select(id)}>
            {active ? <Glyph name="CheckCircle"/> : <span className="agent-profile-ring" aria-hidden="true"/>}
            <span className="agent-profile-text"><strong>{model}</strong>{detail && <span>{detail}</span>}</span>
            {active && <span className="agent-profile-tag">{t('使用中')}</span>}
          </button>
          <button type="button" className="agent-profile-edit" title={t('编辑「{0}」', label)}
            aria-label={t('编辑「{0}」', label)} onClick={() => actions.beginEdit(id)}><Glyph name="Pen"/></button>
        </div>)}
    </div>
    <p className="agent-settings-info">{t(switchesService
      ? '切换服务地址或协议会清空本页对话。密钥由 Alinko 加密保存。' : '点击配置即可切换，密钥由 Alinko 加密保存。')}</p>
  </>;
}

function EditProfile({ view }) {
  const { fields, actions, keys } = view;
  return <>
    <div className="agent-profile-service">
      <div className="agent-settings-field">
        <label htmlFor="agent-profile-url">{t('服务地址 (Base URL)')}</label>
        <Field name="profile-url" view={view} type="url" maxLength={2048} required placeholder="https://api.openai.com/v1"/>
      </div>
      <div className="agent-settings-field">
        <label htmlFor="agent-profile-protocol">{t('接口协议')}</label>
        <div className="agent-select">
          <select id="agent-profile-protocol" value={fields['profile-protocol']}
            onChange={(e) => actions.change('profile-protocol', e.currentTarget.value)}>
            <option value="openai">{t('OpenAI 兼容')}</option>
            <option value="anthropic">Anthropic</option>
          </select>
        </div>
      </div>
    </div>
    <p className="agent-settings-info">{t('按服务商要求保留 /v1 等路径。对话和相关动作内容会发送给所选模型服务。')}</p>
    <div className="agent-settings-field" hidden={!keys.options.length}>
      <label htmlFor="agent-key-source">{t('密钥来源')}</label>
      <div className="agent-select">
        <select id="agent-key-source" value={fields['key-source']}
          onChange={(e) => actions.change('key-source', e.currentTarget.value)}>
          <option value="">{t('填写新密钥')}</option>
          {keys.options.map(({ id, label }) => <option key={id} value={id}>{t('沿用「{0}」的密钥', label)}</option>)}
        </select>
      </div>
    </div>
    <div className="agent-settings-field" hidden={Boolean(fields['key-source'])}>
      <label htmlFor="agent-profile-key">{t('API 密钥')}</label>
      <Field name="profile-key" view={view} type="password" autoComplete="new-password" placeholder={keys.hint}/>
    </div>
  </>;
}

export function SettingsForm({ view }) {
  const { mode, linked, profiles, actions, loading, saving, fields, choices, deleting, editing } = view;
  const account = mode !== 'direct';
  const title = mode === 'edit' || deleting ? (editing ? '编辑配置' : '新增配置') : '模型设置';
  return <form noValidate autoComplete="off" inert={saving} onSubmit={(event) => {
    event.preventDefault();
    return actions.submit();
  }}>
    <div className="dialog-header">
      <h2 id="agent-settings-title">{t(title)}</h2>
      <button type="button" className="button text-button" aria-label={t('关闭模型设置')} onClick={actions.cancel}>
        <Glyph name="Times"/>
      </button>
    </div>
    <div className="agent-settings-body">
      {linked && <div className="agent-settings-field" hidden={view.hideProvider}>
        <label htmlFor="agent-provider">{t('模型服务')}</label>
        <div className="agent-select">
          <select id="agent-provider" disabled={saving} value={account ? 'pingstream' : 'local'}
            onChange={(e) => actions.provider(e.currentTarget.value)}>
            <option value="pingstream">{t(profiles ? 'Alinko 账号' : 'Alinko · PingStream（Anthropic）')}</option>
            <option value="local">{t('OpenAI 兼容服务（本机配置）')}</option>
          </select>
        </div>
      </div>}
      {!linked && view.link && <button type="button" className="button secondary" onClick={actions.link}>
        <Glyph name="Link"/>{t('关联 Alinko 账号')}
      </button>}
      <div className="agent-settings-connection">
        {mode === 'direct' && <Direct view={view}/>}
        {mode === 'account' && <p className="agent-settings-info">
          {t('配置保存在已关联的 Alinko 账号下，密钥加密保存。对话和相关动作内容会发送给 PingStream。')}
        </p>}
        {mode === 'list' && <Profiles view={view}/>}
        {mode === 'edit' && <EditProfile view={view}/>}
        {mode === 'delete' && <div className="agent-profile-warning">
          <p>{t('删除「{0}」后无法恢复。', deleting)}</p>
          {view.fallback && <p>{t('删除后将使用「{0}」。', view.fallback)}</p>}
        </div>}
      </div>
      <div className="agent-settings-field" hidden={mode === 'list' || Boolean(deleting)}>
        <label htmlFor="agent-model">{t('模型 ID')}</label>
        <div className="agent-settings-row">
          <Field name="model" view={view} type="text" required disabled={saving} placeholder={t('手动填写或从列表选择')}/>
          <button type="button" className="button secondary" disabled={loading || saving} onClick={actions.query}>
            <Glyph name="SyncAlt"/>{t('拉取模型')}
          </button>
        </div>
        <div className="agent-select">
          <select id="agent-model-choices" aria-label={t('选择可用模型')} hidden={!choices.length}
            value={choices.includes(fields.model) ? fields.model : ''} onChange={(e) => actions.selectModel(e.currentTarget.value)}>
            {choices.length > 0 && <option value="">{t('从 {0} 个模型中选择', choices.length)}</option>}
            {choices.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </div>
      </div>
      <p role="status" className={'agent-settings-notice' + (view.error ? ' error' : '')}>{view.notice}</p>
    </div>
    <div className="dialog-footer" hidden={mode === 'list'}>
      {mode === 'edit' && editing && <button type="button" className="button text-button agent-profile-remove"
        onClick={actions.remove}><Glyph name="TrashAlt"/>{t('删除配置')}</button>}
      <button type="button" className="button secondary" id="agent-settings-back" onClick={actions.back}>{t('取消')}</button>
      <button type="submit" className={'button primary' + (deleting ? ' agent-danger' : '')} disabled={saving}>
        {t(deleting ? '确认删除' : profiles && account ? '保存并使用' : '保存设置')}
      </button>
    </div>
  </form>;
}

// 弹窗独立于消息树，输入密钥不会重绘对话或写入会话快照。
export function settingsRenderer() {
  let modal;
  let previousFocus;
  return (view) => {
    if (!view) {
      if (!modal) return;
      if (modal.open) modal.close();
      unmountFrom(modal);
      modal.remove();
      previousFocus = modal = null;
      return;
    }
    if (!modal) {
      modal = document.createElement('dialog');
      modal.className = 'agent-settings';
      modal.setAttribute('aria-labelledby', 'agent-settings-title');
      document.body.append(modal);
    }
    modal.oncancel = (event) => {
      event.preventDefault();
      if (!view.saving) view.actions.cancel();
    };
    renderInto(modal, <SettingsForm view={view}/>);
    if (!modal.open) modal.showModal();
    if (view.focus !== previousFocus) {
      previousFocus = view.focus;
      const input = modal.querySelector('#' + view.focus.id);
      input?.focus();
      if (view.focus.select) input?.select();
    }
  };
}
