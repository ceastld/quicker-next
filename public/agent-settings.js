import { sourceLabel, t } from './i18n.js';

const preferences = 'quicker.agent.endpoint.v1';
const tabSettings = 'quicker.agent.session.v1';
const pingStream = 'https://api.pingstream.online';

// 模型请求的 Worker 也使用此校验。前缀由服务提供方决定，不自动补 /v1。
export function normalizeBaseURL(input, provider) {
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
  const suffix = provider === 'anthropic' ? /\/messages$/i : /\/chat\/completions$/i;
  const path = url.pathname.replace(/\/+$/, '').replace(suffix, '').replace(/\/+$/, '');
  if (suffix.test(path)) throw new TypeError(t('API 地址格式不正确。'));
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

// 仅试用新输入的密钥。已存密钥始终按配置 ID 在服务端选择，不发回浏览器。
async function previewModels({ sessionTag, provider, baseURL }, apiKey, signal) {
  const ping = provider === 'pingstream';
  const response = await fetch(ping ? '/api/agent/pingstream/preview-models' : '/api/agent/custom/preview-models', {
    method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    headers: { 'Content-Type': 'application/json', 'X-Quicker-Session': sessionTag },
    body: JSON.stringify(ping ? { apiKey } : { provider, baseURL, apiKey }),
  });
  if (!response.ok) throw Object.assign(new Error(), { status: response.status });
  return (await response.json()).data.map((row) => row.id).sort();
}

export function createAgentSettings({ listModels, changed, saveAccountModel, loadAccount, linkAccount, render }) {
  let local = readSettings(true);
  let account = null, profiles = null;
  let useAccount = false;
  let dismiss, translateDialog;

  function publicProfiles(config) {
    return Array.isArray(config?.profiles) ? config.profiles.map(({ id, model, provider, baseURL }) => ({
      id, model, provider: provider ?? 'pingstream', baseURL: baseURL ?? pingStream,
    })) : null;
  }

  function readAccount(config) {
    profiles = publicProfiles(config);
    const active = profiles?.find((p) => p.id === config.profileId) ?? config;
    account = config ? {
      provider: active.provider, baseURL: active.baseURL, model: active.model, sessionTag: config.sessionTag,
      ...(config.profileId && { profileId: config.profileId }),
    } : null;
  }

  function open({ manage = false, create = false } = {}) {
    if (dismiss) return;
    const saved = local ?? readSettings(false);
    const values = {
      'base-url': saved?.baseURL ?? '', 'api-key': '', 'profile-url': '', 'profile-key': '',
      'profile-protocol': 'openai', 'key-source': '', model: '', remember: false,
    };
    let retained = local?.apiKey ?? '';
    values.remember = Boolean(retained && readSettings(true)?.apiKey === retained);
    let editingAccount = Boolean(account && (manage || useAccount || (!local && !account.model)));
    let localModel = saved?.model ?? '', accountModel = account?.model ?? '';
    values.model = editingAccount ? accountModel : localModel;
    let request, choices = [], focus;
    let edit, deleting = false, saving = false, modified = false;
    let notice = '', error = false;

    // 只在编辑时显示地址。同名模型按协议和列表顺序区分，实际切换仍使用配置 ID。
    const protocolName = (item) => item.provider === 'openai' ? 'OpenAI' : 'Anthropic';
    function qualifier(item) {
      const same = profiles.filter((p) => p.model === item.model);
      if (same.length < 2) return '';
      const protocol = protocolName(item);
      const identical = same.filter((p) => protocolName(p) === protocol);
      return identical.length > 1 ? protocol + ' #' + (identical.indexOf(item) + 1) : protocol;
    }
    const profileLabel = (item) => [item.model, qualifier(item)].filter(Boolean).join(' · ');

    const matches = (item, target) => item?.baseURL === target?.baseURL && item?.provider === target?.provider;
    function serviceInfo() {
      const baseURL = normalizeBaseURL(values['profile-url'], values['profile-protocol']);
      if (!baseURL.startsWith('https://')) throw new TypeError(t('请填写有效的公网 HTTPS 服务地址，并核对接口协议。'));
      const protocol = values['profile-protocol'];
      const provider = protocol === 'anthropic' && baseURL === pingStream ? 'pingstream' : protocol;
      return { baseURL, provider };
    }
    function keyOptions() {
      let target;
      try { target = serviceInfo(); } catch { /* 地址可在提交时再检查 */ }
      const eligible = !target || !edit || edit.id ? [] : profiles.filter((item) => matches(item, target));
      const hint = edit?.id && matches(edit, target) ? t('留空保留原密钥')
        : target?.provider === 'pingstream' ? t('请填写 PingStream API 密钥。') : t('无需密钥的服务可留空');
      return { hint, options: eligible.map((item) => ({ id: item.id, label: profileLabel(item) })) };
    }

    // 只给视图本页需要的信息，留存的密钥和其他服务地址不进入配置列表。
    function update(target, select = false) {
      if (dismiss !== cancel) return;
      if (target) focus = { id: 'agent-' + target, select };
      const multi = editingAccount && Boolean(profiles);
      const overview = multi && !edit;
      const fallback = deleting && edit.id === account.profileId && profiles.find((p) => p.id !== edit.id);
      const mode = !editingAccount ? 'direct' : !multi ? 'account' : overview ? 'list' : deleting ? 'delete' : 'edit';
      const fields = { model: values.model };
      if (mode === 'direct') Object.assign(fields, {
        'base-url': values['base-url'], 'api-key': values['api-key'], remember: values.remember,
      });
      if (mode === 'edit') {
        for (const name of ['profile-url', 'profile-protocol', 'profile-key', 'key-source']) fields[name] = values[name];
      }
      render({
        actions, mode, fields, focus, choices, loading: Boolean(request), saving,
        notice: t(notice), error, linked: Boolean(account), profiles: Boolean(profiles),
        hideProvider: Boolean(multi && edit && profiles.length), link: Boolean(linkAccount),
        editing: Boolean(edit?.id), showForget: Boolean(local?.apiKey || values['api-key']),
        retain: Boolean(retained), keys: mode === 'edit' && keyOptions(),
        rows: overview && profiles.map((item) => ({
          id: item.id, label: profileLabel(item), model: item.model, detail: qualifier(item),
          active: useAccount && item.id === account.profileId,
        })),
        switchesService: overview && profiles.some((p) => !matches(p, account)),
        deleting: deleting && profileLabel(edit), fallback: fallback && profileLabel(fallback),
      });
    }

    function invalidate() {
      request?.abort();
      request = null;
      choices = [];
      notice = '';
      error = false;
    }
    function report(text, isError = false, target) {
      notice = text;
      error = isError;
      update(target);
    }
    function clearKey() {
      retained = values['api-key'] = '';
      values.remember = false;
    }
    function change(name, value) {
      if (saving || dismiss !== cancel || values[name] === value) return;
      if (name === 'base-url') {
        invalidate();
        if (local?.apiKey || values['api-key']) notice = '地址已更改。若新服务需要密钥，请重新填写。';
        clearKey();
      } else if (name === 'api-key') {
        invalidate();
        retained = '';
      } else if (name === 'profile-protocol' || name === 'profile-url') {
        invalidate();
        if (edit?.id || values['key-source'] || values['profile-key']) notice = '地址或协议已更改。若新服务需要密钥，请重新填写。';
        values['profile-key'] = values['key-source'] = '';
      } else if (name === 'key-source' || name === 'profile-key') {
        invalidate();
        if (name === 'key-source') values['profile-key'] = '';
      }
      values[name] = value;
      update();
    }
    function provider(value) {
      if (saving || dismiss !== cancel) return;
      invalidate();
      if (editingAccount) accountModel = values.model;
      else localModel = values.model;
      editingAccount = value === 'pingstream';
      if (!editingAccount && edit) {
        values['profile-key'] = '';
        edit = null;
        deleting = false;
      }
      values.model = editingAccount ? accountModel : localModel;
      if (editingAccount && profiles && !profiles.length) beginEdit();
      else update();
    }

    function beginEdit(id) {
      if (saving || dismiss !== cancel) return;
      modified = true;
      const item = profiles.find((p) => p.id === id);
      if (!item && profiles.length >= 20) return report('每个账号最多保存 20 个模型配置。', true);
      invalidate();
      edit = item ?? {};
      deleting = false;
      const initial = item ?? profiles.find((p) => p.id === account.profileId);
      values['profile-url'] = initial?.baseURL ?? '';
      values['profile-protocol'] = !initial || initial.provider === 'openai' ? 'openai' : 'anthropic';
      values['profile-key'] = '';
      values.model = item?.model ?? '';
      values['key-source'] = !item && keyOptions().options.some((p) => p.id === account.profileId) ? account.profileId : '';
      update('profile-url', !item);
    }

    function showProfiles() {
      invalidate();
      edit = null;
      values['profile-key'] = '';
      deleting = false;
      if (!profiles.length) return beginEdit();
      update('profile-add');
    }

    async function commitProfile(action, input) {
      if (saving || dismiss !== cancel) return;
      modified = true;
      invalidate();
      saving = true;
      report(action === 'profile-select' ? '正在切换配置…' : action === 'profile-delete' ? '正在删除配置…' : '正在保存账号模型…');
      try {
        const result = await saveAccountModel({ action, input, sessionTag: account.sessionTag });
        if (dismiss !== cancel) return;
        if (!result?.linked || !Array.isArray(result.profiles)) throw new Error();
        readAccount({ ...result, sessionTag: account.sessionTag });
        if (action !== 'profile-delete') useAccount = true;
        saving = false;
        if (action === 'profile-delete') showProfiles();
        else cancel();
        changed();
      } catch (error) {
        if (dismiss !== cancel) return;
        saving = false;
        const message = sourceLabel(error?.message ?? '');
        report(['每个账号最多保存 20 个模型配置。', '请检查 PingStream 密钥和 Claude 模型名称。',
          '请检查模型 ID 和 API 密钥。', '请填写有效的公网 HTTPS 服务地址，并核对接口协议。', '模型配置已更改，请重新打开设置。'].includes(message)
          ? message : '无法更新配置，请稍后重试。', true);
      }
    }
    function connection() {
      if (editingAccount && profiles) {
        if (!edit) return null;
        let target;
        try {
          target = serviceInfo();
        } catch (error) {
          report(sourceLabel(error.message), true, 'profile-url');
          return null;
        }
        const value = values['profile-key'].trim();
        const profileId = matches(edit, target) ? edit.id : profiles.find((p) => p.id === values['key-source'] && matches(p, target))?.id;
        if (target.provider === 'pingstream' && !profileId && !value) {
          report('请填写 PingStream API 密钥。', true, 'profile-key');
          return null;
        }
        if (target.provider === 'pingstream' && value && !/^[a-zA-Z0-9._~+/-]{12,4096}={0,2}$/.test(value)) {
          report('请检查 PingStream 密钥和 Claude 模型名称。', true, 'profile-key');
          return null;
        }
        return { ...account, ...target, profileId };
      }
      if (editingAccount) return { ...account };
      try {
        return { baseURL: normalizeBaseURL(values['base-url']), apiKey: values['api-key'].trim() || retained };
      } catch (error) {
        report(sourceLabel(error.message), true, 'base-url');
        return null;
      }
    }

    async function query() {
      if (saving || request || dismiss !== cancel) return;
      const config = connection();
      if (!config) return;
      invalidate();
      const controller = new AbortController();
      request = controller;
      report('正在获取模型列表…');
      try {
        const inputKey = editingAccount && profiles && values['profile-key'].trim();
        const result = editingAccount && profiles && (inputKey || !config.profileId)
          ? await previewModels(config, inputKey, controller.signal)
          : await listModels(config, controller.signal);
        if (controller.signal.aborted) return;
        const names = [...new Set(result.filter((name) => typeof name === 'string' && name.trim()))];
        if (!names.length) return report('服务未返回可用模型，请手动填写模型 ID。');
        choices = names;
        report('', false, 'model-choices');
      } catch (error) {
        if (controller.signal.aborted) return;
        // 上游异常可能包含密钥或服务端响应，界面只展示可控提示。
        const denied = error?.status === 401 || error?.status === 403;
        if (editingAccount && !denied) {
          if (error?.status === 404) return report('未找到接口或模型，请检查接口地址是否包含正确的版本路径。', true);
          if (error?.status === 409) return report('模型配置已更改，请重新打开设置。', true);
          if (error?.status === 429) return report('已触发模型服务限流或额度不足，请稍后再试。', true);
          if (error?.status >= 500) return report('模型服务暂时不可用，请稍后重试。', true);
          return report('无法获取模型列表，请检查地址、协议和密钥，也可手动填写模型 ID。', true);
        }
        report(denied ? '服务拒绝访问，请检查密钥和模型权限。也可手动填写模型 ID。'
          : '拉取失败，请检查地址、密钥和服务的跨域设置。也可手动填写模型 ID。', true);
      } finally {
        if (request === controller) {
          request = null;
          update();
        }
      }
    }

    function cancel() {
      if (dismiss !== cancel) return;
      invalidate();
      clearKey();
      values['profile-key'] = '';
      dismiss = translateDialog = null;
      render(null);
    }
    async function submit() {
      if (saving || dismiss !== cancel) return;
      if (editingAccount && profiles) {
        if (!edit) return;
        if (deleting) return commitProfile('profile-delete', { id: edit.id });
      }
      const config = connection();
      if (!config) return;
      if (!values.model.trim()) {
        report('请填写模型 ID。', true, 'model');
        return;
      }
      const next = { ...config, model: values.model.trim() };
      invalidate();
      if (editingAccount) {
        if (profiles) {
          const data = { provider: next.provider, baseURL: next.baseURL, model: next.model };
          if (edit.id) data.id = edit.id;
          if (!edit.id && next.profileId) data.copyFrom = next.profileId;
          else if (!next.profileId || values['profile-key'].trim()) data.apiKey = values['profile-key'].trim();
          return commitProfile('profile-save', data);
        }
        if (next.model !== account.model) {
          saving = true;
          report('正在保存账号模型…');
          try {
            await saveAccountModel({ ...next });
          } catch {
            if (dismiss !== cancel) return;
            saving = false;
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
      if (values.remember || !next.apiKey) {
        try {
          sessionStorage.setItem(tabSettings, JSON.stringify(next));
        } catch {
          if (values.remember && next.apiKey) {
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
    }

    const actions = {
      cancel, submit, change, provider, query, beginEdit,
      back() {
        if (deleting) {
          deleting = false;
          update();
        } else if (editingAccount && edit && profiles?.length) showProfiles();
        else cancel();
      },
      remove() {
        invalidate();
        deleting = true;
        update('settings-back');
      },
      select(id) {
        if (useAccount && id === account.profileId) return cancel();
        return commitProfile('profile-select', { id });
      },
      forget() {
        invalidate();
        clearSession();
        local = null;
        clearKey();
        changed();
        report('已清除密钥。无需密钥时可以直接保存。', false, 'api-key');
      },
      selectModel(id) {
        if (id) values.model = id;
        update('model');
      },
      link() { cancel(); linkAccount(); },
    };
    dismiss = cancel;
    translateDialog = () => update();
    if (editingAccount && profiles && (create || !profiles.length)) beginEdit();
    else update(editingAccount ? (profiles ? 'provider' : 'model') : values['base-url'] ? 'api-key' : 'base-url');
    // 别的标签页也可能切换了配置。只更新未进入编辑状态的列表，保留正在填写的内容。
    if (profiles && !modified && !manage && loadAccount) {
      loadAccount(account.sessionTag).then((status) => {
        if (dismiss !== cancel || modified) return;
        if (status?.linked === false) {
          cancel();
          readAccount(null);
          if (useAccount) {
            local = null;
            clearSession();
          }
          useAccount = false;
          changed();
          return;
        }
        if (!status?.linked || !Array.isArray(status.profiles) ||
          (status.profileId === account.profileId && JSON.stringify(profiles) === JSON.stringify(publicProfiles(status)))) return;
        readAccount({ ...status, sessionTag: account.sessionTag });
        if (editingAccount) {
          if (profiles.length) update();
          else beginEdit();
        }
        changed();
      }).catch(() => { /* 本次打开仍可使用已有列表，写入和调用时由服务端重新核验。 */ });
    }
  }

  return {
    open,
    get() {
      const current = useAccount ? account : local;
      return current?.model ? { ...current } : null;
    },
    setAccount(config, preserveLocal = false) {
      dismiss?.();
      const direct = preserveLocal && !useAccount && local;
      if (account && account.sessionTag !== config?.sessionTag) {
        local = null;
        clearSession();
      }
      // 仅接受账号连接所需的公开字段，独立于可在本机存储的直连设置。
      readAccount(config);
      useAccount = !direct && Boolean(account?.model);
      changed();
    },
    refreshLanguage: () => translateDialog?.(),
    reset() {
      dismiss?.();
      account = local = profiles = null;
      useAccount = false;
      clearSession();
      changed();
    },
  };
}
