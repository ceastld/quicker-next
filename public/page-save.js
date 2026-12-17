import { createElement as h } from 'react';
import { Tool } from './editor-ui.js';
import { t } from './i18n.js';
import { element as el } from './icons.js';
import { pageTitle, slotId } from './model.js';
import { pageLayoutKey } from './page-management.js';
import { dialog, tool } from './studio-fields.js';

function showChanges(body, items, preview) {
  const { changes, wasPositioned, positioned, before, after } = preview;
  const names = new Map(items.filter((item) => item.type === 1).map((item) => [slotId(item.id), item.title]));
  const name = (id) => !id ? t('空位') : names.get(id) || t('未同步') + ' · ' + id.slice(0, 8);
  const mode = (fixed) => fixed ? t('固定位置') : t('跟随排列');
  const summary = el('strong', '', t('动作数 {0} → {1}，共 {2} 个位置变化。', before, after, changes.length));
  if (before && !after) summary.className = 'page-warning';
  body.append(summary);
  const list = el('div', 'page-save-diff');
  function row(label, from, to) {
    const line = el('div', 'page-save-line');
    line.append(el('span', '', label), el('span', '', from), el('span', '', '→'), el('span', '', to));
    list.append(line);
  }
  if (wasPositioned !== positioned) row(t('排列方式'), mode(wasPositioned), mode(positioned));
  function more(start) {
    for (const { index, from, to } of changes.slice(start, start + 80)) {
      row(t('第 {0} 行 · 第 {1} 列', Math.floor(index / 4) + 1, index % 4 + 1), name(from), name(to));
    }
    if (changes.length > start + 80) {
      const next = tool(t('显示更多'), 'ChevronDown', () => { next.remove(); more(start + 80); }, 'st-link');
      list.append(next);
    }
  }
  more(0);
  body.append(list, el('p', 'st-hint', t('仅同步动作位置和排列方式。其他设置仍在本地，移除位置不会删除动作本身。')));
}

export function PageSaveButton({ doc, model, items, saveApi, onSaved, notify, cloudLayout }) {
  const item = doc.item;
  if (!saveApi || model.alias || item?.type !== 11 || item.sample || !item.etag || !item.key || !(item.revision > 0)) return null;
  const outdated = !items.some((entry) => entry.key === item.key && entry.etag === item.etag);
  const disabled = outdated || pageLayoutKey(model) === cloudLayout;
  return h(Tool, { label: t('保存到云端'), glyph: 'CloudUploadAlt', onClick: prepare, className: 'st-tool page-cloud-save', disabled,
    title: outdated ? t('云端数据已更新，请刷新目录后打开最新版本。')
      : disabled ? t('动作位置和排列方式与云端相同。') : t('保存到云端') });

  async function prepare() {
    let ticket, saving = false;
    const body = dialog(t('确认保存动作页到云端'), () => {
      if (ticket && !saving && !confirm.disabled) apply();
      return false;
    }, t('保存到云端'));
    const modal = body.closest('dialog');
    const confirm = modal.querySelector('[type=submit]');
    const status = el('p', '', t('正在核对云端版本…'));
    const active = () => body.isConnected && modal.open;
    const prevent = (event) => { if (saving) event.preventDefault(); };
    modal.addEventListener('cancel', prevent);
    modal.addEventListener('close', () => modal.removeEventListener('cancel', prevent), { once: true });
    confirm.disabled = true;
    body.append(status);
    function failed(error) {
      saving = false;
      if (!active()) return;
      for (const control of modal.querySelectorAll('button')) control.disabled = false;
      confirm.disabled = confirm.hidden = true;
      status.className = 'notice error';
      status.textContent = error.message;
      body.replaceChildren(status);
    }
    async function apply() {
      saving = true;
      for (const control of modal.querySelectorAll('button')) control.disabled = true;
      confirm.textContent = t('正在保存…');
      let result;
      try {
        result = await saveApi('/api/page/apply', { ticket, confirmed: true });
      } catch (error) {
        return failed(error);
      }
      if (active()) modal.close();
      try {
        await onSaved(result.catalog, result.entry);
        notify(t('动作页布局已保存到云端。'));
      } catch {
        notify(t('云端已保存，请刷新目录查看新版本。'));
      }
    }
    try {
      const result = await saveApi('/api/page/prepare', {
        key: item.key, etag: item.etag, slots: [...model.slots], positioned: model.positioned,
      });
      if (!active()) return;
      status.textContent = t('「{0}」确认后将同步到其他设备。', pageTitle(item.title));
      showChanges(body, items, result.preview);
      ticket = result.ticket;
      confirm.disabled = false;
      modal.querySelector('.dialog-footer button').focus();
    } catch (error) { failed(error); }
  }
}
