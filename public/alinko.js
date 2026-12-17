import { createElement } from 'react';
import { renderInto, unmountFrom } from './ui.js';
import { t } from './i18n.js';

const endpoint = '/api/agent/alinko/';
const authorize = 'https://account.alinko.cc/login/oauth/authorize';

export function createAlinkoLink({ api, onUpdate, manageModels, report }) {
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
    const modal = document.createElement('dialog');
    modal.className = 'agent-settings alinko-dialog';
    modal.setAttribute('aria-labelledby', 'alinko-title');
    let Dialog;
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
      const key = modal.querySelector('#alinko-api-key');
      if (key) key.value = '';
      dismiss = refresh = modal.onclose = null;
      if (modal.open) modal.close();
      if (Dialog) unmountFrom(modal);
      modal.remove();
    }

    function notify(message) {
      error = message;
      render();
    }
    function manage(create) {
      cancel();
      manageModels(status, create);
    }
    function render() {
      if (!Dialog || dismiss !== cancel) return;
      const account = document.getElementById('account-name');
      renderInto(modal, createElement(Dialog, {
        quicker: account?.textContent || account?.title, status, saving: trigger.disabled,
        authorizing: Boolean(popup), unlinking, error, cancel, load, start, save, report: notify,
        setUnlinking, manage: manageModels ? manage : null,
      }));
    }

    function setUnlinking(value) {
      error = '';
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
      if (!child) return notify('浏览器阻止了授权窗口，请允许弹窗后重试。');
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
        status = { linked: false, staged: status.staged };
        error = '';
        render();
        deadline = setTimeout(() => failed('授权超时，请重新授权。'), 180_000);
        const { url } = await api(endpoint + 'start', {});
        if (popup !== child) return;
        const target = new URL(url);
        if (target.origin + target.pathname !== authorize || target.username || target.password || target.hash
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

    modal.onclose = dismiss = cancel;
    globalThis.addEventListener?.('pagehide', cancel);
    refresh = render;
    // 读取状态和弹窗代码并行，登录会话切换后不显示过期的弹窗。
    load();
    import('./AlinkoDialog.jsx').then(({ AlinkoDialog }) => {
      if (dismiss !== cancel) return;
      Dialog = AlinkoDialog;
      document.body.append(modal);
      render();
      modal.showModal();
    }).catch(() => {
      if (dismiss !== cancel) return;
      cancel();
      report?.(t('无法读取关联状态，请稍后重试。'));
    });
  }

  trigger.onclick = show;
  trigger.setAttribute('aria-haspopup', 'dialog');
  refreshLanguage();
  return {
    reset() {
      session++;
      trigger.disabled = false;
      dismiss?.();
      refreshLanguage();
    },
    refreshLanguage, show,
  };
}
