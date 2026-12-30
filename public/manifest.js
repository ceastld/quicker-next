import { createElement as h } from 'react';
import { manifestView } from './publishing-view.js';
import { Targets, Preview, FileVersions, FileTargets, SourceFile, SourceTargets, Receipts, Dependencies, Summary } from './ManifestReview.jsx';
import { t } from './i18n.js';
import { manifestConfig, manifestFiles, manifestProgress, manifestRequest, manifestResume,
  manifestTargets, parseManifestText, reviewFile, sourceInput, sourceProgress, sourceRequest } from './workspace-api.js';

const get = (id) => document.getElementById('manifest-' + id);
const { update } = manifestView;

async function readManifest(file) {
  if (!file || file.size > 2 * 1024 * 1024) throw new Error(t('请选择不超过 2 MB 的 JSON 清单。'));
  try { return parseManifestText(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())); }
  catch (error) {
    if (error.message === '文件中存在重复字段，请检查原始 JSON。') throw new Error(t(error.message));
    throw new Error(t('无法读取清单，请选择有效的 JSON 文件。'));
  }
}

function showResult({ items, actions, phase, skipped }, request, source, choices) {
  const changed = items.filter((item) => item.changes.length);
  get('empty').hidden = true;
  update({
    count: t('{0} 个动作', actions.length),
    result: h(Preview, { items, actions, phase, patches: request.actions, changed, source, choices, skipped }),
    ...(phase !== 'ready' && { status: t('已核对 {0} 个动作，{1} 项资源有变化。', actions.length, changed.length) }),
  });
}

function saveFile(name, data) {
  const save = document.createElement('a');
  save.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' }));
  save.download = name;
  save.click();
  setTimeout(() => URL.revokeObjectURL(save.href), 30000);
}

export function bindManifest({ api, state, run, serialize, showNotice, refresh }) {
  const parent = document.getElementById('publish-dialog');
  const form = get('form'), dialog = get('dialog'), controls = form.elements;
  const check = get('check'), download = get('download'), targets = get('targets');
  const apply = get('apply'), publish = get('publish'), approve = get('approve');
  const query = get('query'), recheck = get('recheck'), finish = get('finish'), report = get('report');
  const fields = get('fields'), review = get('review'), grid = dialog.querySelector('.release-grid');
  const bindings = new Map();
  const fileView = get('file'), globals = get('globals'), minimum = get('minimum');
  let config, imported;
  let owner, draft, request, ticket, result, choices = [], revision = 0, started = false, busy = false, standalone = false;
  function hideActions() {
    for (const button of [apply, publish, download, query, recheck, finish, report, check]) button.hidden = true;
    get('consent').hidden = true;
    approve.checked = false;
    publish.disabled = true;
  }
  function resetPreview() {
    ++revision;
    request = ticket = result = config = null;
    started = false;
    hideActions();
    fields.hidden = fields.disabled = !!imported;
    fileView.hidden = fileView.disabled = !imported;
    get('scope').hidden = !!imported?.source;
    get('restart').hidden = !!imported;
    get('file-title').textContent = imported?.source ? t('动作源码') : imported?.progress ? t('继续上次发布') : t('复核更新文件');
    check.textContent = imported?.source ? t('编译并预览') : imported?.progress ? t('重新核对剩余分享') : imported ? t('复核更新文件') : t('预览更新');
    review.hidden = true;
    get('export').hidden = true;
    check.hidden = false;
    update({ title: imported?.source ? t('从源码更新动作') : standalone ? t('批量更新与发布') : t('从依赖清单更新'), back: imported?.source ? t('返回') : t('返回填写'),
      heading: t('更新预览'), log: '', receipts: null, dependencies: null, stage: '', consent: null,
      count: '', status: '', result: null, fileLog: '', filePlan: '', fileVersions: null });
    get('empty').hidden = false;
    showNotice('manifest-notice', '');
  }
  function changed() {
    resetPreview();
    const roles = [...targets.querySelectorAll('.manifest-role')].map((select) => select.value);
    const clip = roles.includes('clipboard') || roles.includes('menu'), rai = roles.includes('raishot');
    get('clip').hidden = !clip;
    get('rai').hidden = !rai;
    controls.clip.required = clip;
    controls.rai.required = controls.raiseMinimum.required = rai;
    if (!clip) { controls.clip.value = ''; controls.allowGlobals.checked = false; }
    if (!rai) { controls.rai.value = ''; controls.raiseMinimum.checked = false; }
    get('add').disabled = roles.length >= Math.min(20, choices.length);
  }
  let rows = [], nextTarget = 0;
  function renderTargets() {
    update({ targets: h(Targets, { rows, choices, sourceKey: draft?.sourceKey, remove(key) {
      rows = rows.filter((row) => row.key !== key);
      renderTargets();
      get('add').focus();
    } }) });
    changed();
  }
  function addTarget(first = false) {
    rows = [...rows, { key: ++nextTarget, first }];
    renderTargets();
    if (!first) targets.lastElementChild.querySelector('select').focus();
  }
  const canOpen = () => state.draft?.revision && state.user && !state.offline && parent.open && !dialog.open
    && !document.getElementById('publish-form').elements.changeLog.disabled;
  function startBatch(input, independent = false) {
    standalone = independent;
    const items = state.items.filter((item) => item.type === 1);
    draft = independent ? null : state.draft;
    if (input !== undefined) imported = { source: input, request: sourceInput(input, items, draft) };
    owner = state.session;
    choices = items;
  }
  function openStandalone() {
    if (!state.user || state.offline || document.querySelector('dialog[open]')) return;
    startBatch(undefined, true);
    addTarget();
    dialog.showModal();
    get('import').focus();
  }
  get('open').onclick = () => {
    if (!canOpen()) return;
    startBatch();
    controls.changeLog.value = document.getElementById('publish-form').elements.changeLog.value;
    addTarget(true);
    dialog.showModal();
    targets.querySelector('.manifest-role').focus();
  };
  // 动作源码可以替换步骤，单独选取。普通依赖文件仍须经过 reviewFile 的严格校验。
  const sourceFile = get('source');
  get('source-open').onclick = () => { if (canOpen()) sourceFile.click(); };
  sourceFile.onchange = async () => {
    const file = sourceFile.files[0];
    sourceFile.value = '';
    if (!file || !canOpen()) return;
    const previous = state.draft, session = state.session;
    const valid = () => canOpen() && state.draft === previous && state.session === session;
    try {
      const input = await readManifest(file);
      if (!valid()) return;
      startBatch(input);
      showNotice('publish-notice', '');
      loadSource(input);
      dialog.showModal();
      grid.scrollTop = 0;
      check.focus({ preventScroll: true });
    } catch (error) {
      if (valid()) showNotice('publish-notice', t(error.message), true);
    }
  };
  function loadSource(input) {
    imported = { source: input, request: sourceInput(input, choices, draft) };
    resetPreview();
    for (const box of [globals, minimum]) {
      box.checked = box.disabled = box.required = false;
      box.parentElement.hidden = true;
    }
    get('empty').hidden = true;
    update({
      fileVersions: h(SourceFile, { input }), fileLog: input.changeLog, heading: t('文件中的目标'),
      count: t('{0} 个动作', input.actions.length), result: h(SourceTargets, { actions: input.actions, choices }),
      status: t('文件已在本地读取，尚未核对云端。'),
    });
  }
  get('close').onclick = finish.onclick = () => dialog.close();
  get('add').onclick = () => addTarget();
  parent.addEventListener('close', () => { if (!standalone) dialog.close(); });
  dialog.onclose = () => {
    if (!standalone && started && parent.open && state.draft === draft) parent.close();
    imported = null;
    resetPreview();
    rows = [];
    update(null);
    bindings.clear();
    choices = [];
    form.reset();
    owner = draft = null;
    standalone = false;
  };
  dialog.oncancel = (event) => { if (busy || check.disabled) event.preventDefault(); };
  form.oninput = form.onchange = (event) => {
    if (!started && event.target !== get('config') && fields.contains(event.target)) changed();
  };
  const current = () => dialog.open && (standalone || (parent.open && state.draft === draft)) && owner === state.session && !state.offline;
  function loadUpdate(input, progress) {
    const file = reviewFile(input);
    if (progress) file.progress = manifestResume(input, progress).progress;
    manifestTargets(file.config, choices, draft);
    const items = new Map(choices.map((v) => [v.id, v]));
    const receipts = new Map(progress?.published.map((r) => [r.id, r.revision]));
    const revisionOf = (row) => progress ? progress.revisions['1:' + row.actionId] : row.expectedRevision;
    for (const row of file.request.actions) {
      const item = items.get(row.actionId);
      if (revisionOf(row) !== item.revision || (draft && item.key === draft.sourceKey &&
        (draft.catalogRevision !== item.revision || draft.revision !== (receipts.get(row.sharedActionId) ?? row.expectedShareRevision)
          || (!receipts.has(row.sharedActionId) && draft.metadataVersion !== row.expectedMetadataVersion)))) {
        throw new Error(t('更新文件中的版本已过期，请刷新目录并重新生成。'));
      }
    }
    imported = file;
    resetPreview();
    const host = input.actions.find((a) => a.clipHost)?.clipHost;
    const shot = input.actions.find((a) => a.defaults)?.defaults.package_version;
    const pending = progress?.pendingShare;
    update({
      fileVersions: h(FileVersions, { host, shot, completed: receipts.size, total: input.actions.length, resume: Boolean(progress), pending }),
      fileLog: input.changeLog, filePlan: input.expectedPlan, heading: t('文件中的目标'),
      count: t('{0} 个动作', input.actions.length),
      result: h(FileTargets, { actions: input.actions, receipts, items, revisionOf, pending }),
      status: t('文件已在本地读取，尚未核对云端。'),
    });
    for (const [box, required] of [[globals, !!host?.updateGlobals], [minimum, !!shot]]) {
      box.checked = box.disabled = false;
      box.required = required && !progress;
      box.parentElement.hidden = !box.required;
    }
    get('empty').hidden = true;
    grid.scrollTop = 0;
    get('back').focus({ preventScroll: true });
  }
  get('back').onclick = () => {
    if (started || check.disabled) return;
    if (imported?.source && !standalone) return dialog.close();
    imported = null;
    changed();
    get('import').focus();
  };
  get('import').onclick = () => get('config').click();
  get('config').onchange = async () => {
    const files = [...get('config').files];
    get('config').value = '';
    if (!files.length || !current() || started || check.disabled) return;
    resetPreview();
    const at = revision;
    try {
      const pair = () => new Error(t('续发时请同时选择原更新文件和对应的处理记录。'));
      if (files.length > 2) throw pair();
      const contents = await Promise.all(files.map(readManifest));
      if (!current() || at !== revision) return;
      if (files.length === 2) {
        const report = contents.find((v) => v?.progress && Object.keys(v).length === 1);
        const update = contents.find((v) => v?.mode === 'preview');
        if (!report || !update) throw pair();
        return loadUpdate(update, report.progress);
      }
      const [input] = contents;
      if (input?.progress) throw pair();
      if (input?.mode === 'compile') return loadSource(input);
      if (input?.mode === 'preview') return loadUpdate(input);
      const importedTargets = manifestTargets(input, choices, draft);
      // 导入的文件不能代替用户确认本次发行。丢弃旧清单与文案，目标换绑时由服务端拒绝。
      form.reset();
      bindings.clear();
      rows = importedTargets.map((row) => {
        bindings.set(row.actionId, row.sharedActionId);
        return { key: ++nextTarget, first: '1:' + row.actionId === draft?.sourceKey, preset: row };
      });
      renderTargets();
      update({ status: t('已导入 {0} 个动作，请重新选择依赖并填写更新日志。', rows.length) });
    } catch (error) {
      if (current() && at === revision) showNotice('manifest-notice', t(error.message), true);
    }
  };
  get('export').onclick = () => {
    if (!current() || !config || started) return;
    saveFile('targets.json', config);
    update({ status: t('已导出入口和分享绑定，不含版本、日志和账号令牌。') });
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (check.disabled || request || !current()) return;
    if (imported && [globals, minimum].some((box) => box.required && !box.checked)) return;
    if (!imported) resetPreview();
    const at = revision;
    run(check, t('正在准备…'), async () => {
      fields.disabled = fileView.disabled = get('close').disabled = true;
      try {
        if (imported) {
          // 保留文件的原始顺序和日志换行，不能从当前表单生成一个替代计划。
          const input = imported.request;
          if (imported.source) {
            const preview = await serialize(() => current() && at === revision ? api.previewSource(input) : null);
            if (current() && at === revision) showPreview(preview, input);
            return;
          }
          if (imported.progress) {
            const ready = await serialize(() => current() && at === revision
              ? api.resumeManifest(input, imported.progress) : null);
            if (!current() || at !== revision) return;
            request = input;
            started = true;
            renderProgress(ready);
            return;
          }
          const preview = await serialize(() => current() && at === revision ? api.reviewManifest(input) : null);
          if (!current() || at !== revision) return;
          showPreview(preview, input);
          globals.disabled = minimum.disabled = true;
          return;
        }
        const actions = [...targets.children].map((row) => {
          const [action, role] = row.querySelectorAll('select');
          const item = choices.find((v) => v.id === action.value);
          if (!item) throw new Error(t('内容已变化，请重新预览。'));
          return { actionId: item.id, role: role.value, ...(item.key !== draft?.sourceKey ? {
            expectedRevision: item.revision, ...(bindings.has(item.id) ? { sharedActionId: bindings.get(item.id) } : {}),
          } : {
            sharedActionId: draft.id, expectedRevision: draft.catalogRevision,
            expectedShareRevision: draft.revision, expectedMetadataVersion: draft.metadataVersion,
          }) };
        });
        const source = { mode: 'manifest', actions, changeLog: controls.changeLog.value };
        const files = [];
        if (!get('clip').hidden) {
          if (controls.clip.files.length > 2) throw new Error(t('请选择一至两个 Clip 宿主依赖的 version.json。'));
          for (const file of controls.clip.files) files.push({ kind: 'clip', value: await readManifest(file) });
          source.allowGlobals = controls.allowGlobals.checked;
        }
        if (!get('rai').hidden) {
          files.push({ kind: 'rai', value: await readManifest(controls.rai.files[0]) });
          source.raiseMinimum = controls.raiseMinimum.checked;
        }
        const input = manifestFiles(source, files);
        const preview = await serialize(() => current() && at === revision ? api.previewManifest(input) : null);
        if (!current() || at !== revision) return;
        showPreview(preview, input);
      } catch (error) {
        throw new Error(t(error.message));
      } finally {
        fields.disabled = !!imported;
        fileView.disabled = !imported;
        get('close').disabled = false;
      }
    }, 'manifest-notice');
  };
  function showPreview(preview, input) {
    const source = imported?.source;
    const output = source ? sourceRequest(preview, input) : manifestRequest(preview, input);
    get('restart').hidden = true;
    update({ heading: t('更新预览') });
    if (source) {
      update({ fileVersions: h(SourceFile, { input: source, compiled: output, warnings: preview.warnings }),
        fileLog: output.changeLog, filePlan: output.expectedPlan });
      globals.required = preview.items.some((item) => item.key.startsWith('2:') && item.changes.length);
      globals.parentElement.hidden = !globals.required;
    } else {
      config = imported?.config ?? manifestConfig(input, output);
      get('export').hidden = false;
    }
    showResult(preview, output, source, choices);
    request = output;
    result = preview;
    ticket = preview.ticket;
    check.hidden = true;
    download.hidden = false;
    apply.hidden = !ticket;
    apply.textContent = preview.items.some((item) => item.changes.length) ? t('确认保存到账号') : t('核对待发布内容');
    download.focus({ preventScroll: true });
    get('result').parentElement.scrollIntoView({ block: 'nearest' });
  }
  download.onclick = () => {
    if (!request || !current()) return;
    saveFile('update.json', request);
    if (!started) update({ status: 'node cli.mjs update update.json' });
  };
  report.onclick = () => {
    if (!current() || !result?.phase) return;
    saveFile('progress.json', { progress: imported?.source ? sourceProgress(result) : manifestProgress(result) });
  };
  function renderProgress(data) {
    result = data;
    hideActions();
    fields.hidden = fields.disabled = fileView.hidden = get('scope').hidden = true;
    review.hidden = false;
    const ready = data.phase === 'ready', done = data.phase === 'done';
    const stage = ({
      saved: t('已保存并核对账号版本'), unchanged: t('账号版本未变化'),
      untouched: t('账号未修改'), unconfirmed: t('保存结果未确认，请刷新后核对账号。'),
    })[data.account];
    const published = new Map(data.published.map((row) => [row.id, row.revision]));
    const label = t('已确认发布 {0} / {1}', published.size, request.actions.length);
    const pending = data.pendingShare;
    update({ status: label, stage, log: request.changeLog, receipts: h(Receipts, { published, pending, label }), dependencies: null });
    report.hidden = false;
    if (ready) {
      ticket = data.ticket;
      showResult(data, request, imported?.source, choices);
      const refs = new Map(data.actions.flatMap((action) => action.dependencies.map((v) => [v.id, v])));
      update({ heading: t('待发布的分享') + (imported?.source ? ' · Quicker 2.x' : ''), dependencies: refs.size ? h(Dependencies, { refs }) : null,
        consent: refs.size ? t('我已核对分享范围和更新日志，同意一并分享列出的公共子程序正文。') : t('我已核对分享范围和更新日志。'),
      });
      get('consent').hidden = publish.hidden = download.hidden = false;
    } else {
      update({ heading: done ? t('发布完成') : t('已停止'), count: '',
        result: h(Summary, { actions: request.actions, choices, published, pending }),
      });
      if (data.error) showNotice('manifest-notice', t(data.error), true);
      if (data.recovery?.actions.length) recheck.hidden = download.hidden = false;
      else finish.hidden = false;
    }
    grid.scrollTop = 0;
    get('stage').focus({ preventScroll: true });
  }
  approve.onchange = () => { publish.disabled = !approve.checked; };
  function execute(button, action) {
    if (!current() || busy || !ticket || button.disabled || button.hidden || (button === publish && !approve.checked)) return;
    if (button === apply && imported?.source && !globals.reportValidity()) return;
    started = busy = true;
    fields.disabled = fileView.disabled = get('close').disabled = approve.disabled = true;
    const key = ticket;
    run(button, t('正在处理…'), async () => {
      try {
        const data = await serialize(() => current() && ticket === key ? action(key) : null);
        if (current()) renderProgress(data);
      } catch (error) {
        if (!current()) return;
        if (error.progress) renderProgress({ ...error.progress, phase: 'stopped', error: error.message });
        else {
          // 浏览器可能只是没收到响应。只允许查询，不能重新发出写请求。
          hideActions();
          const invalid = error.status === 409 || error.status === 400 || error.status === 403;
          query.hidden = invalid;
          finish.hidden = !invalid;
          download.hidden = false;
          report.hidden = !result?.phase || button === publish;
          update({ status: t('处理结果待核对') });
          showNotice('manifest-notice', error.message, true);
        }
      } finally {
        if ((button === apply || button === query) && current()) await refresh();
        busy = get('close').disabled = approve.disabled = false;
      }
    }, 'manifest-notice');
  }
  apply.onclick = () => execute(apply, api.saveManifest);
  publish.onclick = () => execute(publish, api.publishManifest);
  query.onclick = () => execute(query, api.manifestStatus);
  recheck.onclick = () => execute(recheck, api.recheckManifest);
  return { openStandalone };
}
