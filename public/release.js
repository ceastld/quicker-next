import { t } from './i18n.js';

const get = (id) => document.getElementById(id);
const put = (id, value) => { get(id).textContent = value; };

function changeLabel(detail) {
  const scope = detail.scope ? detail.scope + ' / ' : '';
  if (detail.kind === 'variable') {
    if (detail.beforeVersion && detail.afterVersion) return [scope + detail.key, detail.beforeVersion + ' → ' + detail.afterVersion];
    const label = { added: t('新增变量'), removed: t('移除变量'), modified: t('修改变量') };
    return [scope + detail.key, label[detail.operation]];
  }
  if (detail.kind === 'steps') return [scope + t('执行步骤'), detail.before === detail.after
    ? t('已修改，共 {0} 步', detail.after) : detail.before + ' → ' + detail.after];
  const name = { 'presentation.title': t('标题'), 'presentation.icon': t('图标'),
    'presentation.description': t('说明'), 'options.contextmenudata': t('右键菜单') };
  return [scope + (name[detail.field.toLowerCase()] ?? detail.field), t('已修改')];
}

function renderList(id, rows) {
  get(id).replaceChildren(...rows.map(([name, info]) => {
    const li = document.createElement('li');
    const key = document.createElement('span'), value = document.createElement('span');
    key.textContent = name;
    value.textContent = info;
    li.append(key, value);
    return li;
  }));
}

export function bindRelease({ api, state, studio, icon, run, serialize, showNotice, cloudKey, saved, refresh }) {
  const dialog = get('publish-dialog');
  const form = get('publish-form');
  const { title, description, isPublic, changeLog, includeDependencies } = form.elements;
  const reload = get('reload-release');
  const close = get('cancel-publish');
  const submit = form.querySelector('[type="submit"]');
  let target, waiting = false, retry = null, template;
  const locked = (on) => {
    waiting = on;
    close.disabled = on;
    for (const node of [title, description, isPublic, changeLog, includeDependencies, get('publish-after-save')]) {
      node.disabled = on || !!retry;
    }
  };
  function mode(id, heading, context) {
    for (const section of ['publish-form', 'save-preview', 'publish-success']) get(section).hidden = section !== id;
    dialog.classList.toggle('release-small', id !== 'publish-form');
    put('publish-title', heading);
    put('publish-context', context);
    showNotice('publish-notice', '');
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    form.querySelector('.release-grid').scrollTop = 0;
  }
  function preview() {
    description.required = isPublic.checked;
    for (const [node, id] of [[title, 'title-count'], [description, 'description-count'], [changeLog, 'log-count']]) {
      node.setCustomValidity(node.required && !node.value.trim() ? t('请填写此项。') : '');
      put(id, (node.required ? t('必填') + ' · ' : '') + node.value.length + ' / ' + node.maxLength);
    }
    put('publish-visibility', isPublic.checked ? t('公开分享会进入 Quicker 动作库的审核流程。')
      : t('此分享不会列入公开动作库，请妥善保管分享链接。'));
    put('request-status', '');
    put('preview-name', title.value.trim() || t('分享标题'));
    put('preview-description', description.value.trim() || t('暂无说明'));
    put('preview-log', changeLog.value.trim());
    get('preview-changes').hidden = !changeLog.value.trim();
    put('release-badge', isPublic.checked ? t('公开') : t('仅链接'));
    get('release-badge').classList.toggle('public', isPublic.checked);
    if (!reload.hidden) return;
    put('release-hint', includeDependencies.required && !includeDependencies.checked ? t('请核对随动作分享的子程序。')
      : changeLog.required && !changeLog.value.trim() ? t('更新已有分享时，请填写更新日志。') : t('发布的是已同步的云端版本。'));
  }

  async function prepare(item, previous = null) {
    const draft = await serialize(() => api.previewRelease(item));
    if (!state.user || state.offline || (!previous && state.selected !== item)) throw new Error(t('内容已变化，请重新预览。'));
    const edits = previous && { title: title.value, description: description.value, changeLog: changeLog.value };
    state.draft = draft;
    retry = null;
    reload.hidden = true;
    submit.hidden = false;
    locked(false);
    form.reset();
    title.value = edits && edits.title !== previous.title ? edits.title : draft.title;
    description.value = edits && edits.description !== previous.description ? edits.description : draft.description;
    changeLog.value = edits?.changeLog ?? '';
    isPublic.checked = draft.isPublic;
    changeLog.required = draft.revision > 0;
    changeLog.placeholder = changeLog.required ? t('必填') : t('选填');
    get('release-icon').replaceChildren(icon(item.icon, 'fa:Solid_Bolt', 'large'));
    put('release-id', draft.id);
    template = { actionId: item.id, sharedActionId: draft.id, expectedRevision: draft.catalogRevision,
      expectedShareRevision: draft.revision };
    get('copy-request').hidden = !draft.revision;
    put('request-status', '');
    const dependencies = draft.dependencies ?? [];
    get('release-deps').hidden = !dependencies.length;
    includeDependencies.required = dependencies.length > 0;
    renderList('dependency-list', dependencies.map((ref) => [ref.name, 'r' + ref.revision]));
    get('release-size').max = draft.maxBytes;
    get('release-size').value = draft.bytes;
    put('release-bytes', (draft.bytes / 1000).toFixed(1) + ' / ' + draft.maxBytes / 1000 + ' kB');
    put('release-source', draft.sourceTitle + ' · r' + draft.catalogRevision);
    submit.textContent = t('确认提交');
    preview();
    mode('publish-form', draft.revision ? t('更新分享') : t('新建分享'),
      draft.revision ? t('已有分享 r{0}', draft.revision) : t('确认分享内容和可见范围'));
    if (state.documents.get(cloudKey(item))?.cloudPending) {
      showNotice('publish-notice', t('当前编辑尚未同步，本次仅发布云端原版。'), true);
    }
    (changeLog.required ? changeLog : title).focus({ preventScroll: true });
  }
  function open(event) {
    const item = state.selected;
    if (!item || item.type !== 1 || !state.user || state.offline || dialog.open) return;
    run(event.currentTarget, t('正在准备…'), () => state.selected === item ? prepare(item) : null);
  }
  reload.onclick = () => {
    const previous = state.draft;
    if (waiting || !previous) return;
    run(reload, t('正在准备…'), async () => {
      locked(true);
      try {
        if (!await refresh()) throw new Error(t('刷新失败，请重试。'));
        const item = state.items.find((row) => row.key === previous.sourceKey);
        if (!item) throw new Error(t('动作已不存在。'));
        await prepare(item, previous);
      } finally { locked(false); }
    }, 'publish-notice');
  };
  async function copyRequest(status, log) {
    try {
      const request = { mode: 'preview', actions: [template], changeLog: log };
      await navigator.clipboard.writeText(JSON.stringify(request, null, 2));
      put(status, t('已复制预览请求，不含账号令牌。'));
    } catch {
      put(status, t('无法写入剪贴板。'));
    }
  }
  get('copy-request').onclick = () => copyRequest('request-status', changeLog.value);
  get('success-request').onclick = () => copyRequest('copy-status', '');
  get('prepare').onclick = get('publish-open').onclick = open;
  form.oninput = preview;
  close.onclick = () => dialog.close();
  dialog.oncancel = (event) => { if (waiting) event.preventDefault(); };
  dialog.onclose = () => {
    template = target = retry = state.draft = null;
    locked(false);
    form.reset();
    for (const id of ['preview-name', 'preview-description', 'preview-log', 'release-id', 'release-source', 'success-url',
      'save-summary', 'save-fields', 'publish-context', 'request-status', 'copy-status']) put(id, '');
    get('success-url').removeAttribute('href');
    get('release-icon').replaceChildren();
    for (const node of ['dependency-list', 'save-changes']) get(node).replaceChildren();
  };

  form.onsubmit = (event) => {
    event.preventDefault();
    const draft = state.draft;
    if (waiting || !draft || !dialog.open || !reload.hidden) return;
    const fields = retry ?? { title: title.value, description: description.value, isPublic: isPublic.checked,
      changeLog: changeLog.value, includeDependencies: includeDependencies.checked };
    run(submit, t('正在提交…'), async () => {
      locked(true);
      try {
        const result = await serialize(() => api.release(draft.draftId, fields));
        if (draft !== state.draft) return;
        state.draft = retry = null;
        template.expectedShareRevision = result.revision;
        const message = t('已提交分享 r{0}', result.revision);
        mode('publish-success', message, fields.title);
        put('success-revision', fields.isPublic ? t('公开分享会进入 Quicker 动作库的审核流程。')
          : t('此分享不会列入公开动作库，请妥善保管分享链接。'));
        get('success-url').href = result.url;
        put('success-url', result.url);
        put('copy-status', '');
        get('copy-share').focus();
        if (state.selected?.key === draft.sourceKey) {
          put('release-message', message);
          get('release-link').href = result.url;
          get('release-result').hidden = false;
        }
      } catch (error) {
        if (error.status === 409) {
          retry = null;
          reload.hidden = false;
          submit.hidden = true;
          get('copy-request').hidden = true;
          put('release-hint', t('版本已变化。重新预览会保留填写的文案。'));
        } else if (!error.status || error.status >= 500 || error.status === 429) {
          retry = fields;
          put('release-hint', t('结果暂未确认，请用原内容重试。'));
        }
        throw error;
      } finally { locked(false); }
    }, 'publish-notice').then(() => {
      if (retry) submit.textContent = t('重试提交');
    });
  };
  get('copy-share').onclick = async () => {
    try {
      await navigator.clipboard.writeText(get('success-url').href);
      put('copy-status', t('链接已复制'));
    } catch { put('copy-status', t('请手动复制上方链接。')); }
  };

  get('program-cloud').onclick = (event) => {
    const session = state.active;
    if (!session?.cloud || !session.cloudPending || session.removed || session.latest) return;
    const content = studio.content();
    run(event.currentTarget, t('正在准备…'), async () => {
      const { ticket, preview } = await serialize(() => api.previewSave(session.item, content));
      if (session !== state.active || studio.content() !== content || dialog.open) return;
      target = { session, content, ticket };
      put('save-summary', preview.previousTitle === preview.title ? preview.title : preview.previousTitle + ' → ' + preview.title);
      const rows = (preview.details ?? []).map(changeLabel);
      put('save-fields', rows.length ? t('正文大小') + ' · ' + (preview.previousBytes / 1000).toFixed(1) + ' → '
        + (preview.bytes / 1000).toFixed(1) + ' kB' : t('变更字段：{0}', preview.changes.join(', ')));
      if (preview.omitted) rows.push([t('另有 {0} 项修改', preview.omitted), '']);
      renderList('save-changes', rows);
      get('publish-next').hidden = session.item.type !== 1;
      get('publish-after-save').checked = false;
      mode('save-preview', t('保存到云端'), t('同步版本 r{0} · {1}', preview.revision, session.item.id));
    });
  };
  get('confirm-cloud').onclick = (event) => {
    if (!target || waiting) return;
    const { session, content, ticket } = target;
    run(event.currentTarget, t('正在提交…'), async () => {
      locked(true);
      try {
        const result = await serialize(async () => {
          if (session !== state.active || studio.content() !== content || session.removed || session.latest) {
            throw new Error(t('内容已变化，请重新预览。'));
          }
          return api.save(ticket, state.version);
        });
        const thenPublish = session.item.type === 1 && get('publish-after-save').checked;
        target = null;
        if (session === state.active && studio.content() === content && !state.offline) saved(session, result);
        else throw new Error(t('内容已变化，请重新预览。'));
        if (!thenPublish) dialog.close();
        else {
          try { await prepare(result.entry); }
          catch (error) { throw new Error(t('保存已完成，发布预览失败。') + ' ' + error.message); }
        }
      } catch (error) {
        get('save-preview').hidden = true;
        target = null;
        throw error;
      } finally { locked(false); }
    }, 'publish-notice');
  };
}
