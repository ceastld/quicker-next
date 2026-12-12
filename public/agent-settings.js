import { element as el, icon } from './icons.js';
import { sourceLabel, t } from './i18n.js';

const preferences = 'quicker.agent.endpoint.v1';
const tabSettings = 'quicker.agent.session.v1';

// 模型请求的 Worker 也使用此校验。前缀由服务提供方决定，不自动补 /v1。
export function normalizeBaseURL(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  const authority = /^https?:\/\/([^/]+)/i.exec(value)?.[1];
  if (!authority || /[\s\\\x00-\x1f\x7f]/.test(value)) throw new TypeError(t('请填写完整的 API 地址。'));
  if (authority.includes('@') || /[?#]/.test(value)) {
    throw new TypeError(t('API 地址不能包含账号、密码、查询参数或片段。'));
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(t('API 地址格式不正确。'));
  }
  if (url.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(authority)) {
    throw new TypeError(t('请使用 HTTPS。仅本机 localhost、127.0.0.1 和 [::1] 可使用 HTTP。'));
  }
  const path = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '').replace(/\/+$/, '');
  return url.origin + path;
}

function readSettings(session) {
  try {
    const settings = JSON.parse(session ? sessionStorage.getItem(tabSettings) : localStorage.getItem(preferences));
    if (typeof settings?.model !== 'string' || !settings.model.trim()) return null;
    const baseURL = normalizeBaseURL(settings.baseURL);
    if (!session) return { baseURL, model: settings.model };
    // 密钥只能配合同一条记录里的地址使用，不能合并另一标签页更新的偏好。
    if (baseURL !== settings.baseURL || typeof settings.apiKey !== 'string') return null;
    return { baseURL, model: settings.model, apiKey: settings.apiKey };
  } catch {
    return null;
  }
}

function clearSession() {
  try { sessionStorage.removeItem(tabSettings); } catch { /* 禁用浏览器存储时仍可使用内存设置。 */ }
}

export function createAgentSettings({ listModels, changed, saveAccountModel }) {
  let local = readSettings(true);
  let account = null;
  let useAccount = false;
  let dismiss, translateDialog;

  function open() {
    if (dismiss) return;
    const labels = [];
    function localize(render) {
      labels.push(render);
      render();
    }
    function button(label, onClick, style = 'secondary', glyph = '') {
      const node = el('button', 'button ' + style);
      node.type = 'button';
      node.onclick = onClick;
      const mark = glyph && icon('fa:Solid_' + glyph, '', 'ui-icon');
      localize(() => node.replaceChildren(...(mark ? [mark] : []), t(label)));
      return node;
    }
    function field(label, name, type, placeholder) {
      const input = el('input');
      input.id = 'agent-' + name;
      input.type = type;
      input.spellcheck = false;
      input.autocapitalize = 'off';
      input.autocomplete = 'off';
      const caption = el('label');
      caption.htmlFor = input.id;
      localize(() => {
        caption.textContent = t(label);
        if (placeholder) input.placeholder = type === 'url' ? placeholder : t(placeholder);
      });
      return { input, caption };
    }
    const modal = el('dialog', 'agent-settings');
    modal.setAttribute('aria-labelledby', 'agent-settings-title');
    const form = el('form');
    form.noValidate = true;
    form.autocomplete = 'off';
    const header = el('div', 'dialog-header');
    const heading = el('h2');
    heading.id = 'agent-settings-title';
    const close = button('', cancel, 'text-button', 'Times');
    localize(() => {
      heading.textContent = t('模型设置');
      close.setAttribute('aria-label', t('关闭模型设置'));
    });
    header.append(heading, close);
    const body = el('div', 'agent-settings-body');
    const intro = el('p', 'agent-settings-info');
    const saved = local ?? readSettings(false);
    let editingAccount = useAccount;
    const { input: address, caption: urlLabel } = field('服务地址 (Base URL)', 'base-url', 'url', 'https://api.openai.com/v1');
    address.value = saved?.baseURL ?? '';
    address.required = true;
    const urlGroup = el('div', 'agent-settings-field');
    const hint = el('small');
    localize(() => {
      intro.textContent = t('浏览器直连兼容 OpenAI 的服务，服务需允许跨域请求。发送时会提供对话和相关动作内容，不携带 Quicker 登录信息。');
      hint.textContent = t('按服务商要求保留 /v1 等路径，无需填写 /chat/completions。');
    });
    urlGroup.append(urlLabel, address, hint);

    const keyGroup = el('div', 'agent-settings-field');
    const { input: key, caption: keyLabel } = field('API 密钥', 'api-key', 'password');
    let retained = local?.apiKey ?? '';
    let boundAddress = address.value;
    const remember = el('input');
    remember.type = 'checkbox';
    remember.checked = Boolean(retained && readSettings(true)?.apiKey === retained);
    const checkbox = el('label', 'checkbox');
    checkbox.append(remember);
    const rememberLabel = el('span');
    localize(() => { rememberLabel.textContent = t('刷新后在此标签页保留密钥'); });
    checkbox.append(rememberLabel);
    const forget = button('忘记密钥', () => {
      invalidate();
      clearSession();
      local = null;
      clearKey();
      changed();
      report('已清除密钥。无需密钥时可以直接保存。');
      key.focus();
    }, 'text-button');
    const keyRow = el('div', 'agent-settings-row');
    keyRow.append(keyLabel, forget);
    keyGroup.append(keyRow, key, checkbox);

    const modelGroup = el('div', 'agent-settings-field');
    const { input: model, caption: modelLabel } = field('模型 ID', 'model', 'text', '手动填写或从列表选择');
    model.value = editingAccount ? account.model : saved?.model ?? '';
    model.required = true;
    const row = el('div', 'agent-settings-row');
    const fetchModels = button('拉取模型', query, 'secondary', 'SyncAlt');
    const choices = el('select');
    choices.id = 'agent-model-choices';
    localize(() => choices.setAttribute('aria-label', t('选择可用模型')));
    choices.hidden = true;
    choices.onchange = () => {
      if (choices.value) model.value = choices.value;
      model.focus();
    };
    row.append(model, fetchModels);
    modelGroup.append(modelLabel, row, choices);
    const notice = el('p', 'agent-settings-notice');
    notice.setAttribute('role', 'status');
    const connectionFields = el('div', 'agent-settings-connection');
    const provider = el('select');
    if (account) {
      const group = el('div', 'agent-settings-field');
      provider.id = 'agent-provider';
      const label = el('label');
      label.htmlFor = provider.id;
      const remote = el('option');
      remote.value = 'pingstream';
      const direct = el('option');
      direct.value = 'local';
      provider.append(remote, direct);
      provider.value = editingAccount ? remote.value : direct.value;
      group.append(label, provider);
      body.append(group);

      const info = el('p', 'agent-settings-info');
      const fixed = el('div', 'agent-settings-field');
      const endpoint = field('服务地址 (Base URL)', 'account-url', 'url');
      endpoint.input.value = account.baseURL;
      endpoint.input.readOnly = true;
      fixed.append(endpoint.caption, endpoint.input);
      localize(() => {
        label.textContent = t('模型服务');
        remote.textContent = t('Alinko · PingStream（Anthropic）');
        direct.textContent = t('OpenAI 兼容服务（本机配置）');
        info.textContent = t('配置保存在已关联的 Alinko 账号下。宁波服务器加密保存密钥，并将对话和相关动作内容转发给 PingStream。');
      });

      let localModel = saved?.model ?? '';
      let accountModel = account.model;
      function showConnection() {
        if (editingAccount) connectionFields.replaceChildren(info, fixed);
        else connectionFields.replaceChildren(intro, urlGroup, keyGroup);
      }
      provider.onchange = () => {
        invalidate();
        if (editingAccount) accountModel = model.value;
        else localModel = model.value;
        editingAccount = provider.value === remote.value;
        model.value = editingAccount ? accountModel : localModel;
        showConnection();
      };
      showConnection();
    } else {
      connectionFields.append(intro, urlGroup, keyGroup);
    }
    body.append(connectionFields, modelGroup, notice);
    const footer = el('div', 'dialog-footer');
    const save = el('button', 'button primary');
    localize(() => { save.textContent = t('保存设置'); });
    save.type = 'submit';
    footer.append(button('取消', cancel, 'secondary'), save);
    form.append(header, body, footer);
    modal.append(form);

    let request, noticeKey, modelHint;
    function report(text, error = false) {
      noticeKey = text;
      notice.textContent = t(text);
      notice.classList.toggle('error', error);
    }

    function invalidate() {
      request?.abort();
      request = null;
      fetchModels.disabled = false;
      choices.hidden = true;
      choices.replaceChildren();
      modelHint = null;
      report('');
    }

    function updateKey() {
      key.placeholder = retained ? t('已设置，留空沿用当前密钥') : t('无需密钥的服务可留空');
      forget.hidden = !local?.apiKey && !key.value;
    }

    function clearKey() {
      retained = key.value = '';
      remember.checked = false;
      updateKey();
    }

    function checkAddress() {
      if (boundAddress === address.value) return;
      invalidate();
      const hadKey = local?.apiKey || key.value;
      boundAddress = address.value;
      clearKey();
      if (hadKey) report('地址已更改。若新服务需要密钥，请重新填写。');
    }
    address.oninput = address.onchange = checkAddress;
    key.oninput = () => {
      invalidate();
      retained = '';
      updateKey();
    };
    localize(updateKey);
    translateDialog = () => {
      for (const render of labels) render();
      modelHint?.();
      if (noticeKey) notice.textContent = t(noticeKey);
    };

    function connection() {
      if (editingAccount) return { ...account };
      checkAddress();
      try {
        return { baseURL: normalizeBaseURL(address.value), apiKey: key.value.trim() || retained };
      } catch (error) {
        report(sourceLabel(error.message), true);
        address.focus();
        return null;
      }
    }

    async function query() {
      if (save.disabled || dismiss !== cancel) return;
      const config = connection();
      if (!config) return;
      invalidate();
      const controller = new AbortController();
      request = controller;
      fetchModels.disabled = true;
      report('正在获取模型列表…');
      try {
        const result = await listModels(config, controller.signal);
        if (controller.signal.aborted) return;
        const names = [...new Set(result.filter((name) => typeof name === 'string' && name.trim()))];
        if (!names.length) return report('服务未返回可用模型，请手动填写模型 ID。');
        const prompt = el('option');
        modelHint = () => { prompt.textContent = t('从 {0} 个模型中选择', names.length); };
        modelHint();
        prompt.value = '';
        choices.append(prompt);
        for (const name of names) choices.append(el('option', '', name));
        choices.hidden = false;
        report('');
        choices.focus();
      } catch (error) {
        if (controller.signal.aborted) return;
        // 上游异常可能包含密钥或服务端响应，界面只展示可控提示。
        if (editingAccount) return report('无法获取 PingStream 模型列表，请稍后重试或手动填写模型 ID。', true);
        const denied = error?.status === 401 || error?.status === 403;
        report(denied ? '服务拒绝访问，请检查密钥和模型权限。也可手动填写模型 ID。'
          : '拉取失败，请检查地址、密钥和服务的跨域设置。也可手动填写模型 ID。', true);
      } finally {
        if (request === controller) {
          request = null;
          fetchModels.disabled = false;
        }
      }
    }

    function cancel() {
      invalidate();
      clearKey();
      modal.onclose = null;
      if (modal.open) modal.close();
      modal.remove();
      dismiss = translateDialog = null;
    }

    form.onsubmit = async (event) => {
      event.preventDefault();
      if (save.disabled || dismiss !== cancel) return;
      const config = connection();
      if (!config) return;
      if (!model.value.trim()) {
        report('请填写模型 ID。', true);
        model.focus();
        return;
      }
      const next = { ...config, model: model.value.trim() };
      invalidate();
      if (editingAccount) {
        if (next.model !== account.model) {
          provider.disabled = model.disabled = fetchModels.disabled = save.disabled = true;
          report('正在保存账号模型…');
          try {
            await saveAccountModel({ ...next });
          } catch {
            if (dismiss !== cancel) return;
            provider.disabled = model.disabled = fetchModels.disabled = save.disabled = false;
            report('未能保存账号模型，请稍后重试。', true);
            return;
          }
          // 保存期间关闭窗口或切换账号后，旧响应不能重新启用原账号。
          if (dismiss !== cancel) return;
          account = next;
        }
        useAccount = true;
        cancel();
        changed();
        return;
      }
      clearSession();
      if (remember.checked || !next.apiKey) {
        try {
          sessionStorage.setItem(tabSettings, JSON.stringify(next));
        } catch {
          if (remember.checked && next.apiKey) {
            report('浏览器禁止保存密钥。取消勾选后仍可在当前页面使用。', true);
            return;
          }
        }
      }
      try {
        localStorage.setItem(preferences, JSON.stringify({ baseURL: next.baseURL, model: next.model }));
      } catch { /* 地址和模型名仅用于下次填写。 */ }
      local = next;
      useAccount = false;
      cancel();
      changed();
    };

    modal.onclose = dismiss = cancel;
    document.body.append(modal);
    modal.showModal();
    (editingAccount ? model : address.value ? key : address).focus();
  }

  return {
    open,
    get() {
      const current = useAccount ? account : local;
      return current && { ...current };
    },
    setAccount(config) {
      dismiss?.();
      if (account && account.sessionTag !== config?.sessionTag) {
        local = null;
        clearSession();
      }
      // 仅接受账号连接所需的公开字段，独立于可在本机存储的直连设置。
      account = config ? {
        provider: config.provider, baseURL: config.baseURL, model: config.model, sessionTag: config.sessionTag,
      } : null;
      useAccount = Boolean(account);
      changed();
    },
    refreshLanguage: () => translateDialog?.(),
    reset() {
      dismiss?.();
      account = local = null;
      useAccount = false;
      clearSession();
      changed();
    },
  };
}
