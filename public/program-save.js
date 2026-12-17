import { element as el } from './icons.js';
import { t } from './i18n.js';
import { cloudKey } from './sync.js';

function changeLabel(detail, creating) {
  const scope = detail.scope ? detail.scope + ' / ' : '';
  if (detail.kind === 'variable') {
    if (detail.beforeVersion && detail.afterVersion) return [scope + detail.key, detail.beforeVersion + ' → ' + detail.afterVersion];
    const label = { added: t('新增变量'), removed: t('移除变量'), modified: t('修改变量') };
    return [scope + detail.key, label[detail.operation]];
  }
  if (detail.kind === 'steps') {
    const value = creating ? t('{0} 步', detail.after) : detail.before === detail.after
      ? t('已修改，共 {0} 步', detail.after) : detail.before + ' → ' + detail.after;
    return [scope + t('执行步骤'), value];
  }
  const name = { 'presentation.title': t('标题'), 'presentation.icon': t('图标'),
    'presentation.description': t('说明'), 'options.contextmenudata': t('右键菜单') };
  return [scope + (name[detail.field.toLowerCase()] ?? detail.field), t('已修改')];
}

function saveDialog({ icon, user, preview, id, canPublish }) {
  const dialog = el('dialog');
  dialog.id = 'program-save-dialog';
  const header = el('header');
  const title = el('h2', '', t('保存到 Quicker 账号'));
  title.id = 'program-save-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const close = el('button', 'button text-button');
  close.setAttribute('aria-label', t('关闭'));
  close.append(icon('fa:Solid_Times', '', 'ui-icon'));
  header.append(icon('fa:Solid_CloudUploadAlt', '', 'save-cloud-icon'), title, close);

  const body = el('div', 'save-body');
  const account = el('div', 'save-account');
  const name = el('strong', '', user.name || user.username);
  if (user.username && user.username !== user.name) name.append(el('span', '', user.username));
  account.append(el('span', '', t('Quicker 账号')), name);
  const summary = el('section', 'save-document');
  const previous = !preview.create && preview.previousTitle && preview.previousTitle !== preview.title;
  const label = previous ? preview.previousTitle + ' → ' + preview.title : preview.title;
  const identity = preview.create ? id : t('同步版本 r{0} · {1}', preview.revision, id);
  summary.append(el('h3', '', label), el('code', '', identity));
  const changes = el('ul');
  changes.id = 'save-changes';
  const rows = (preview.details ?? []).map((detail) => changeLabel(detail, preview.create));
  if (preview.omitted) rows.push([t('另有 {0} 项修改', preview.omitted), '']);
  for (const [key, value] of rows) {
    const row = el('li');
    row.append(el('span', '', key), el('span', '', value));
    changes.append(row);
  }
  const kb = (bytes) => (bytes / 1000).toFixed(1);
  const size = (preview.create ? '' : kb(preview.previousBytes) + ' → ') + kb(preview.bytes) + ' kB';
  summary.append(changes, el('p', '', rows.length ? t('正文大小') + ' · ' + size : t('变更字段：{0}', preview.changes.join(', '))));
  const hint = el('p', 'save-hint', preview.create
    ? t('新动作仅保存到个人账号，不会发布到动作库或添加到面板。') : t('只写回当前账号，不会发布分享。'));
  hint.id = 'program-save-hint';
  dialog.setAttribute('aria-describedby', hint.id);
  body.append(account, summary, hint);
  const next = el('input');
  if (canPublish) {
    const label = el('label', 'checkbox');
    next.type = 'checkbox';
    next.id = 'publish-after-save';
    label.append(next, el('span', '', t('保存后打开发布预览')));
    body.append(label);
  }
  const notice = el('p', 'notice');
  notice.id = 'program-save-notice';
  notice.setAttribute('role', 'alert');
  notice.hidden = true;
  const footer = el('footer');
  const cancel = el('button', 'button secondary', t('取消'));
  const confirm = el('button', 'button primary', t('确认保存'));
  confirm.id = 'confirm-cloud';
  footer.append(cancel, confirm);
  dialog.append(header, body, notice, footer);
  return { dialog, close, cancel, confirm, next, notice };
}

export function programSaveMode({ active: session, user, items, documents }) {
  if (!session || session.latest || session.removed || session.imported || session.sample) return null;
  if (!session.cloud && session.accountCreatable) return 'create';
  const { item } = session;
  if (!item || ![1, 2].includes(item.type)) return null;
  if (session.cloud) return session.cloudPending ? 'update' : null;
  // 草稿只记录来源。确认同账号目录仍是原版本后，由预览接口读取云端正文并比较差异。
  if (!user || !session.stored || !item.etag || documents.has(cloudKey(item))) return null;
  return items.some((row) => row.key === item.key && row.id === item.id && row.type === item.type
    && row.revision === item.revision && row.etag === item.etag) ? 'update' : null;
}

function confirmSave(view, run, submit) {
  const { dialog, close, cancel, confirm, next, notice } = saveDialog(view);
  let waiting = false;
  close.onclick = cancel.onclick = () => { if (!waiting) dialog.close(); };
  dialog.oncancel = (event) => { if (waiting) event.preventDefault(); };
  dialog.onkeydown = (event) => event.stopPropagation();
  dialog.onclose = () => dialog.remove();
  confirm.onclick = async () => {
    if (!dialog.open || waiting || confirm.hidden) return;
    const thenPublish = view.canPublish && next.checked;
    waiting = close.disabled = cancel.disabled = next.disabled = true;
    try {
      await run(confirm, t('正在保存…'), () => submit(dialog, thenPublish), notice.id);
    } finally {
      // 票据只消费一次。失败时留在弹窗说明原因，避免重复创建。
      waiting = close.disabled = cancel.disabled = false;
      if (dialog.open) {
        confirm.hidden = true;
        cancel.textContent = t('关闭');
        cancel.focus();
      }
    }
  };
  document.body.append(dialog);
  dialog.showModal();
}

export function bindProgramSave({ api, state, studio, icon, run, serialize, showNotice, saved, login, publish }) {
  const trigger = document.getElementById('program-cloud');
  let preparing = false;
  trigger.onclick = async () => {
    const { active: session, user, session: owner } = state;
    const mode = programSaveMode(state);
    if (!mode || preparing || document.querySelector('dialog[open]')) return;
    if (!user || state.offline) return login(session);
    const creating = mode === 'create';
    const { item, key } = session;
    const { id, etag, revision, type, key: itemKey } = item ?? {};
    const selectedKey = state.selected?.key;
    const { name, username } = user;
    const content = studio.content();
    const signedIn = () => state.user === user && user.name === name && user.username === username && state.session === owner && !state.offline;
    const current = () => signedIn() && state.active === session && programSaveMode(state) === mode
      && session.key === key && session.item === item && state.selected?.key === selectedKey
      && item?.key === itemKey && item?.id === id && item?.type === type
      && item?.etag === etag && item?.revision === revision && studio.content() === content;
    const changed = () => new Error(t('内容已变化，请重新预览。'));
    preparing = true;
    try {
      await run(trigger, t('正在准备…'), async () => {
        const { ticket, preview } = await serialize(() => {
          if (!current()) throw changed();
          return creating ? api.previewCreate(content) : api.previewSave(item, content);
        });
        const targetId = creating ? preview.id : id;
        if (!current() || !ticket || !targetId || Boolean(preview.create) !== creating
            || (!creating && (preview.revision !== revision || (preview.id && preview.id !== id)))) throw changed();
        if (document.querySelector('dialog[open]')) return;
        const canPublish = !creating && type === 1 && typeof publish === 'function';
        confirmSave({ icon, user, preview, id: targetId, canPublish }, run, async (dialog, thenPublish) => {
          const result = await serialize(() => {
            // 在实际出队后再检查一次，不能用旧预览写入切换后的账号或文档。
            if (!dialog.open || !current()) throw changed();
            return api.save(ticket, state.version);
          });
          try {
            if (!current() || result.entry.id !== targetId) throw changed();
            await saved(session, result, creating);
          } catch (cause) {
            // 云端已回读成功，本地文档无法接管时不能引导用户再次创建。
            throw new Error(t('已写入原账号。当前文档已变化，请刷新目录核对。'), { cause });
          }
          dialog.close();
          if (thenPublish && signedIn() && state.active === session) {
            try { await publish(result.entry); }
            catch (error) { showNotice('notice', t('保存已完成，发布预览失败。') + ' ' + error.message, true); }
          }
        });
      });
    } finally { preparing = false; }
  };
}
