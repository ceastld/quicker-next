import { element as el, icon } from './icons.js';
import { t } from './i18n.js';

const endpoint = '/api/agent/alinko/';

export function createAlinkoLink({ api, onUpdate }) {
  const trigger = document.getElementById('alinko-account');
  let dismiss, refresh, session = 0;

  function refreshLanguage() {
    trigger.title = t('Alinko 账号');
    trigger.setAttribute('aria-label', trigger.title);
    refresh?.();
  }

  function show() {
    if (dismiss || trigger.disabled) return;
    const currentSession = session;
    const modal = el('dialog', 'agent-settings alinko-dialog');
    modal.setAttribute('aria-labelledby', 'alinko-title');
    const form = el('form');
    form.autocomplete = 'off';
    form.noValidate = true;
    const header = el('div', 'dialog-header');
    const title = el('h2');
    title.id = 'alinko-title';
    const close = el('button', 'button text-button');
    close.type = 'button';
    close.append(icon('fa:Solid_Times', '', 'ui-icon'));
    close.onclick = cancel;
    header.append(title, close);
    const body = el('div', 'agent-settings-body');
    const notice = el('p', 'agent-settings-notice error');
    notice.setAttribute('role', 'status');
    const footer = el('div', 'dialog-footer');
    form.append(header, body, footer);
    modal.append(form);

    const key = el('input');
    key.type = 'password';
    key.autocomplete = 'new-password';
    key.id = 'alinko-api-key';
    const model = el('input');
    model.id = 'alinko-model';
    model.autocomplete = 'off';
    model.value = 'claude-sonnet-4-6';
    for (const input of [key, model]) {
      input.required = true;
      input.spellcheck = false;
      input.autocapitalize = 'off';
    }

    let status, popup, pollTimer, deadline, error;
    let unlinking = false;
    function stopAuthorization() {
      clearTimeout(pollTimer);
      clearTimeout(deadline);
      if (popup && !popup.closed) popup.close();
      popup = null;
    }

    function cancel() {
      if (dismiss !== cancel) return;
      globalThis.removeEventListener?.('pagehide', cancel);
      stopAuthorization();
      key.value = '';
      dismiss = refresh = modal.onclose = null;
      if (modal.open) modal.close();
      modal.remove();
    }

    function button(label, action, style = 'primary') {
      const node = el('button', 'button ' + style, t(label));
      node.type = action ? 'button' : 'submit';
      node.onclick = action;
      footer.append(node);
    }

    function detail(label, value) {
      const row = el('div', 'alinko-detail');
      row.append(el('span', 'muted', t(label)), el('bdi', '', value));
      body.append(row);
    }

    function field(label, input) {
      const group = el('label', 'agent-settings-field', t(label));
      group.append(input);
      body.append(group);
    }

    function report(message) {
      error = message;
      notice.textContent = t(message);
    }

    function render() {
      title.textContent = t('Alinko 账号');
      close.setAttribute('aria-label', t('关闭'));
      body.replaceChildren();
      footer.replaceChildren();
      const hint = (text) => body.append(el('p', 'agent-settings-info', t(text)));
      const account = document.getElementById('account-name');
      const quicker = account?.textContent || account?.title;
      if (quicker) detail('Quicker 账号', quicker);
      if (trigger.disabled) {
        hint('正在保存…');
      } else if (popup) {
        hint('请在新窗口中完成 Alinko 授权，然后回到这里确认账号。');
        button('取消授权', cancel, 'secondary');
      } else if (!status) {
        if (error) button('重试', load);
        else hint('正在读取关联状态…');
      } else if (status.linked) {
        detail('已关联的 Alinko 账号', status.name || 'Alinko');
        if (unlinking) {
          hint('确认解除关联？解除后不会删除 Alinko 保存的配置。');
          button('取消', () => setUnlinking(false), 'secondary');
          button('确认解除关联', () => save('unlink', {}, '无法解除关联，请稍后重试。'), 'secondary alinko-danger');
        } else {
          button('解除关联', () => setUnlinking(true), 'text-button alinko-danger');
          if (status.configured) {
            detail('PingStream', status.model || t('已配置'));
          } else {
            detail('服务地址', location.origin + '/api/agent/pingstream');
            hint('配置保存在已关联的 Alinko 账号下。服务器加密保存密钥，并将对话和相关动作内容转发给 PingStream。');
            field('PingStream API 密钥', key);
            field('模型 ID', model);
            button('保存设置', null);
          }
        }
      } else {
        if (status.pending) detail('待关联的 Alinko 账号', status.pending.name);
        hint('关联后，动作助手可以使用 Alinko 账号里的 PingStream 配置。');
        if (status.staged) hint('已有加密暂存的 PingStream 配置，确认关联后将转入 Alinko 账号。');
        if (status.pending) {
          button('换个账号', start, 'secondary');
          button('确认关联', () => save('confirm', { id: status.pending.id }, '无法确认关联，请重新授权。'));
        } else {
          button('前往 Alinko 授权', start);
        }
      }
      notice.textContent = t(error || '');
      body.append(notice);
      footer.hidden = !footer.children.length;
    }

    function setUnlinking(value) {
      key.value = error = '';
      unlinking = value;
      render();
    }

    async function load() {
      error = '';
      render();
      try {
        status = await api(endpoint + 'status');
      } catch {
        error = '无法读取关联状态，请稍后重试。';
      }
      if (dismiss === cancel) render();
    }

    async function start() {
      if (popup || dismiss !== cancel) return;
      // 用户点击时同步打开空页。跳转前切断反向引用，仅保留本页关闭弹窗的能力。
      let child;
      try {
        child = window.open('about:blank', '_blank', 'popup,width=520,height=680');
      } catch { /* 浏览器也可能直接拒绝打开弹窗。 */ }
      if (!child) return report('浏览器阻止了授权窗口，请允许弹窗后重试。');
      popup = child;
      function failed(message) {
        if (popup !== child) return;
        stopAuthorization();
        error = message;
        render();
      }
      async function poll() {
        if (popup !== child) return;
        try {
          const next = await api(endpoint + 'status');
          if (popup !== child) return;
          if (next.pending || next.linked) {
            stopAuthorization();
            status = next;
            render();
          } else {
            // 跨域隔离也可能让浏览器报告窗口已关闭，以服务器的待确认状态为准。
            pollTimer = setTimeout(poll, 1500);
          }
        } catch {
          failed('无法读取关联状态，请稍后重试。');
        }
      }
      try {
        child.opener = null;
        if (child.opener !== null) throw new Error();
        const { issuer, staged } = status;
        status = { linked: false, staged, issuer };
        error = '';
        render();
        deadline = setTimeout(() => failed('授权超时，请重新授权。'), 180_000);
        const { url } = await api(endpoint + 'start', {});
        if (popup !== child) return;
        const target = new URL(url);
        if (target.protocol !== 'https:' || target.origin !== issuer || target.pathname !== '/login/oauth/authorize'
            || target.username || target.password || target.hash
            || child.closed) throw new Error();
        child.location.replace(target.href);
        pollTimer = setTimeout(poll, 1500);
      } catch {
        failed('无法打开 Alinko 授权页面，请重试。');
      }
    }

    async function save(action, data, failure) {
      if (trigger.disabled || dismiss !== cancel) return;
      trigger.disabled = true;
      error = '';
      render();
      try {
        status = await api(endpoint + action, data);
        unlinking = false;
      } catch (err) {
        error = [t('该账号已有模型配置。'), t('该账号已有其他关联，请先解除原有关联。')].includes(err.message)
          ? err.message : failure;
      } finally {
        if (session === currentSession) trigger.disabled = false;
      }
      // 保存时关窗仍需更新模型，切换 Quicker 会话后则忽略旧响应。
      if (session !== currentSession) return;
      if (dismiss === cancel) render();
      if (!error) onUpdate(status);
    }

    form.onsubmit = (event) => {
      event.preventDefault();
      if (!status?.linked || unlinking || status.configured || trigger.disabled) return;
      if (!key.value.trim()) {
        report('请填写 PingStream API 密钥。');
        return key.focus();
      }
      if (!model.value.trim()) {
        report('请填写模型 ID。');
        return model.focus();
      }
      const data = { apiKey: key.value.trim(), model: model.value.trim() };
      key.value = '';
      return save('configure', data, '未能保存 PingStream 配置，请检查密钥和模型 ID 后重试。');
    };

    modal.onclose = dismiss = cancel;
    globalThis.addEventListener?.('pagehide', cancel);
    refresh = render;
    document.body.append(modal);
    load();
    modal.showModal();
  }

  trigger.onclick = show;
  trigger.setAttribute('aria-haspopup', 'dialog');
  refreshLanguage();
  return {
    reset() {
      session++;
      trigger.disabled = false;
      dismiss?.();
    },
    refreshLanguage, show,
  };
}
