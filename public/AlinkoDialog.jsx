import { useRef, useState } from 'react';
import { t } from './i18n.js';
import { Icon } from './ui.js';

function Detail({ label, children }) {
  return <div className="alinko-detail"><span className="muted">{t(label)}</span><bdi>{children}</bdi></div>;
}

function Hint({ children }) {
  return <p className="agent-settings-info">{t(children)}</p>;
}

function Action({ children, run, style = 'primary' }) {
  return <button type={run ? 'button' : 'submit'} className={'button ' + style} onClick={run}>{t(children)}</button>;
}

export function AlinkoDialog({ quicker, status, saving, authorizing, unlinking, error, cancel, load, start, save,
  report, setUnlinking, manage }) {
  const key = useRef(null);
  const model = useRef(null);
  const [modelId, setModelId] = useState('claude-sonnet-4-6');
  const profiles = Array.isArray(status?.profiles) && manage;
  const selected = profiles && status.profiles.find((item) => item.id === status.profileId);
  const configure = !saving && status?.linked && !unlinking && !profiles && !status.configured;

  function submit(event) {
    event.preventDefault();
    if (!configure) return;
    if (!key.current.value.trim()) {
      report('请填写 PingStream API 密钥。');
      return key.current.focus();
    }
    if (!model.current.value.trim()) {
      report('请填写模型 ID。');
      return model.current.focus();
    }
    // 密钥仅驻留在密码框中，交给请求后立即清除，不进入 React 状态。
    const data = { apiKey: key.current.value.trim(), model: model.current.value.trim() };
    key.current.value = '';
    save('configure', data, '未能保存 PingStream 配置，请检查密钥和模型 ID 后重试。');
  }

  let body, footer;
  if (saving) {
    body = <Hint>正在保存…</Hint>;
  } else if (authorizing) {
    body = <Hint>请在新窗口中完成 Alinko 授权，然后回到这里确认账号。</Hint>;
    footer = <Action run={cancel} style="secondary">取消授权</Action>;
  } else if (!status) {
    if (error) footer = <Action run={load}>重试</Action>;
    else body = <Hint>正在读取关联状态…</Hint>;
  } else if (status.linked) {
    body = <>
      <Detail label="已关联的 Alinko 账号">{status.name || 'Alinko'}</Detail>
      {unlinking ? <Hint>确认解除关联？解除后不会删除 Alinko 保存的配置。</Hint>
        : profiles ? (selected ? <Detail label="模型 ID">{selected.model}</Detail> : <Hint>还没有保存模型配置。</Hint>)
          : status.configured ? <Detail label="PingStream">{status.model || t('已配置')}</Detail> : <>
            <Hint>配置保存在已关联的 Alinko 账号下，密钥加密保存。对话和相关动作内容会发送给 PingStream。</Hint>
            <label className="agent-settings-field">{t('PingStream API 密钥')}
              <input id="alinko-api-key" ref={key} type="password" autoComplete="new-password" required
                spellCheck={false} autoCapitalize="off" />
            </label>
            <label className="agent-settings-field">{t('模型 ID')}
              <input id="alinko-model" ref={model} autoComplete="off" required spellCheck={false} autoCapitalize="off"
                value={modelId} onChange={(event) => setModelId(event.target.value)} />
            </label>
          </>}
    </>;
    footer = unlinking ? <>
      <Action run={() => setUnlinking(false)} style="secondary">取消</Action>
      <Action run={() => save('unlink', {}, '无法解除关联，请稍后重试。')} style="secondary alinko-danger">确认解除关联</Action>
    </> : <>
      <Action run={() => { if (key.current) key.current.value = ''; setUnlinking(true); }}
        style="text-button alinko-danger">解除关联</Action>
      {profiles && selected && <Action run={() => manage(false)} style="secondary">管理模型配置</Action>}
      {profiles && <Action run={() => manage(true)}>新增配置</Action>}
      {configure && <Action>保存设置</Action>}
    </>;
  } else {
    body = <>
      {status.pending && <Detail label="待关联的 Alinko 账号">{status.pending.name}</Detail>}
      <Hint>关联后，Agent 可以使用 Alinko 账号里的模型配置。</Hint>
      {status.staged && <Hint>已有加密暂存的 PingStream 配置，确认关联后将转入 Alinko 账号。</Hint>}
    </>;
    footer = status.pending ? <>
      <Action run={start} style="secondary">换个账号</Action>
      <Action run={() => save('confirm', { id: status.pending.id }, '无法确认关联，请重新授权。')}>确认关联</Action>
    </> : <Action run={start}>前往 Alinko 授权</Action>;
  }

  return <form autoComplete="off" noValidate onSubmit={submit}>
    <div className="dialog-header">
      <h2 id="alinko-title">{t('Alinko 账号')}</h2>
      <button type="button" className="button text-button" aria-label={t('关闭')} onClick={cancel}>
        <Icon spec="fa:Solid_Times" className="ui-icon" />
      </button>
    </div>
    <div className="agent-settings-body">
      {quicker && <Detail label="Quicker 账号">{quicker}</Detail>}
      {body}
      <p className="agent-settings-notice error" role="status">{t(error || '')}</p>
    </div>
    <div className="dialog-footer" hidden={!footer}>{footer}</div>
  </form>;
}
