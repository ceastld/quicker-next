import { releaseView } from './publishing-view.js';
import { t } from './i18n.js';
import { updatePreview } from './workspace-api.js';

const get = (id) => document.getElementById(id);
const { update } = releaseView;
const visibility = (isPublic) => isPublic ? t('公开分享不会自动提交到 Quicker 动作库审核。')
  : t('此分享不会列入公开动作库，请妥善保管分享链接。');

export function bindRelease({ api, state, icon, run, serialize, showNotice, cloudKey, saved, refresh }) {
  const dialog = get('publish-dialog');
  const form = get('publish-form');
  const { title, description, isPublic, changeLog, includeDependencies } = form.elements;
  const reload = get('reload-release');
  const close = get('cancel-publish');
  const submit = form.querySelector('[type="submit"]');
  let waiting = false, retry = null, template, refreshOnClose;
  function showResult({ key, message, url }) {
    if (state.selected?.key !== key) return;
    get('release-message').textContent = message;
    get('release-link').href = url;
    get('release-result').hidden = false;
  }
  const locked = (on) => {
    waiting = on;
    close.disabled = on;
    for (const node of [title, description, isPublic, changeLog, includeDependencies]) {
      node.disabled = on || !!retry;
    }
  };
  function mode(id, heading, context) {
    update({ success: id === 'publish-success', heading, context });
    showNotice('publish-notice', '');
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    form.querySelector('.release-grid').scrollTop = 0;
  }
  function preview() {
    description.required = isPublic.checked;
    const counts = {};
    for (const [node, id] of [[title, 'title'], [description, 'description'], [changeLog, 'log']]) {
      node.setCustomValidity(node.required && !node.value.trim() ? t('请填写此项。') : '');
      counts[id] = (node.required ? t('必填') + ' · ' : '') + node.value.length + ' / ' + node.maxLength;
    }
    const hint = includeDependencies.required && !includeDependencies.checked ? t('请核对随动作分享的子程序。')
      : changeLog.required && !changeLog.value.trim() ? t('更新已有分享时，请填写更新日志。') : t('发布的是已同步的云端版本。');
    update({
      counts, visibility: visibility(isPublic.checked), requestStatus: '', title: title.value.trim() || t('分享标题'),
      description: description.value.trim() || t('暂无说明'), log: changeLog.value.trim(),
      isPublic: isPublic.checked, badge: isPublic.checked ? t('公开') : t('仅链接'), ...(reload.hidden && { hint }),
    });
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
    template = { actionId: item.id, sharedActionId: draft.id, expectedRevision: draft.catalogRevision,
      expectedShareRevision: draft.revision, expectedMetadataVersion: draft.metadataVersion };
    const dependencies = draft.dependencies ?? [];
    includeDependencies.required = dependencies.length > 0;
    update({
      icon: item.icon, id: draft.id, canCopy: Boolean(draft.revision), dependencies, maxBytes: draft.maxBytes,
      bytes: draft.bytes, size: (draft.bytes / 1000).toFixed(1) + ' / ' + draft.maxBytes / 1000 + ' kB',
      source: draft.sourceTitle + ' · r' + draft.catalogRevision,
    });
    submit.textContent = t('确认提交');
    preview();
    mode('publish-form', draft.revision ? t('更新分享') : t('新建分享'),
      draft.revision ? t('已有分享 r{0}', draft.revision) : t('首次分享后会将分享 ID 写回账号中的动作，供后续更新使用。'));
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
    if (!template) return;
    const current = template;
    try {
      const request = updatePreview([template], log);
      await navigator.clipboard.writeText(JSON.stringify(request, null, 2));
      if (current === template) update({ [status]: t('已复制预览请求，不含账号令牌。') });
    } catch {
      if (current === template) update({ [status]: t('无法写入剪贴板。') });
    }
  }
  get('copy-request').onclick = () => copyRequest('requestStatus', changeLog.value);
  get('success-request').onclick = () => copyRequest('copyStatus', '');
  get('prepare').onclick = get('publish-open').onclick = open;
  form.oninput = preview;
  close.onclick = () => dialog.close();
  dialog.oncancel = (event) => { if (waiting) event.preventDefault(); };
  dialog.onclose = async () => {
    const pending = refreshOnClose;
    refreshOnClose = null;
    template = retry = state.draft = null;
    locked(false);
    form.reset();
    update(null);
    // 目录刷新可能导致会话过期、关闭弹窗。等用户看完回执再刷新，失败也不重试分享。
    if (!pending || state.offline || !state.user || pending.owner !== state.session) return;
    const current = state.active;
    try {
      if (!await refresh() || dialog.open || pending.owner !== state.session) return;
      // 只接收本次绑定写回的版本。用户切换标签、开始编辑或远端再次更新时沿用「有新版」提示。
      const entry = current?.latest;
      const canAdopt = () => current?.cloud && current === state.active && current.latest === entry
        && current.item.revision === pending.previous && entry?.key === pending.key && entry.revision === pending.revision
        && !current.dirty && !current.cloudPending && !state.selected && !state.pending && !state.documents.has(cloudKey(entry))
        && !state.offline && pending.owner === state.session && !document.querySelector('dialog[open]');
      if (canAdopt()) {
        const result = await serialize(() => canAdopt() ? api.item(entry) : null);
        if (result && !result.truncated && canAdopt()) saved(current, { entry, content: result.content });
      }
      if (state.selected?.revision === pending.revision) showResult(pending);
    } catch { /* 目录同步独立处理错误。 */ }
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
        const bound = result.binding === 'saved';
        const unconfirmed = result.binding === 'unconfirmed' || (!draft.revision && !bound);
        if (unconfirmed || result.id !== draft.id || (bound && (!Number.isSafeInteger(result.catalogRevision)
            || result.catalogRevision <= draft.catalogRevision))) {
          template = null;
        } else {
          if (bound) template.expectedRevision = result.catalogRevision;
          template.expectedShareRevision = result.revision;
          // 提交回执只确认了新修订，不能沿用提交前的元数据版本。
          delete template.expectedMetadataVersion;
        }
        update({ canCopy: Boolean(template), resultVisibility: visibility(fields.isPublic), url: result.url, copyStatus: '' });
        const message = t('已提交分享 r{0}', result.revision);
        mode('publish-success', message, fields.title);
        get('copy-share').focus();
        const warning = unconfirmed && t('分享已生成，账号绑定未确认。请保留链接并用 first-share 补绑，勿重新发布。');
        if (warning) showNotice('publish-notice', warning, true);
        const receipt = { key: draft.sourceKey, message: warning || message, url: result.url };
        showResult(receipt);
        if (bound && template) refreshOnClose = { ...receipt, owner: state.session, previous: draft.catalogRevision, revision: result.catalogRevision };
      } catch (error) {
        if (error.status === 409) {
          retry = null;
          reload.hidden = false;
          submit.hidden = true;
          update({ canCopy: false, hint: t('版本已变化。重新预览会保留填写的文案。') });
        } else if (!error.status || error.status >= 500 || error.status === 429) {
          retry = fields;
          update({ hint: t('结果暂未确认，请用原内容重试。') });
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
      if (dialog.open) update({ copyStatus: t('链接已复制') });
    } catch { if (dialog.open) update({ copyStatus: t('请手动复制上方链接。') }); }
  };

}
