import { quickMatches } from './explorer.js';
import { t } from './i18n.js';
import { element as el, icon } from './icons.js';
import { kinds } from './model.js';
import { openDocument } from './studio-model.js';

function candidate(entry) {
  if (entry.type === 2) return true;
  if (entry.type !== 1) return false;
  // 示例已有正文。云端目录不包含正文，选中后才由工作台打开并检查实际类型。
  if (!(entry.sample || entry.session?.sample)) return true;
  const content = entry.content ?? entry.session?.content;
  if (!content) return true;
  try { return openDocument(content, entry, {}).composite; }
  catch { return false; }
}

export function pickAgentResource({ entries, open }) {
  const dialog = el('dialog', 'agent-picker');
  const header = el('header');
  const heading = el('h2', '', t('选择组合动作或子程序'));
  const close = el('button', 'agent-picker-close');
  close.type = 'button';
  close.setAttribute('aria-label', t('关闭'));
  close.append(icon('fa:Solid_Times', '', 'ui-icon'));
  header.append(heading, close);
  dialog.setAttribute('aria-label', heading.textContent);

  const box = el('div', 'agent-picker-search');
  const input = el('input');
  input.type = 'search';
  input.autofocus = true;
  input.autocomplete = 'off';
  input.placeholder = t('搜索名称、标签、场景或 ID');
  input.setAttribute('aria-label', input.placeholder);
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-autocomplete', 'list');
  box.append(icon('fa:Solid_Search', '', 'ui-icon'), input);

  const list = el('div', 'agent-picker-list');
  list.id = 'agent-picker-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', heading.textContent);
  input.setAttribute('aria-controls', list.id);
  const empty = el('p', 'agent-picker-empty');
  const error = el('p', 'agent-picker-error');
  error.setAttribute('role', 'alert');
  const footer = el('footer');
  const status = el('span');
  status.setAttribute('role', 'status');
  const hint = el('span', 'agent-picker-keys', t('↑↓ 选择 · Enter 添加'));
  footer.append(status, hint);
  dialog.append(header, box, list, empty, error, footer);

  const available = entries.filter(candidate);
  let results = [], index = -1, busy = false, composing = false;
  function highlight(next, scroll = false) {
    list.children[index]?.setAttribute('aria-selected', 'false');
    index = next;
    if (index >= list.childElementCount) more();
    const node = list.children[index];
    if (!node) return input.removeAttribute('aria-activedescendant');
    node.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', node.id);
    if (scroll) node.scrollIntoView({ block: 'nearest' });
  }

  function more() {
    const end = Math.min(results.length, list.childElementCount + 60);
    for (let i = list.childElementCount; i < end; i++) {
      const entry = results[i];
      const kind = kinds[entry.type];
      const row = el('div', 'agent-picker-row');
      row.id = list.id + '-' + i;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', 'false');
      row.setAttribute('aria-posinset', i + 1);
      row.setAttribute('aria-setsize', results.length);
      const name = entry.title || t('未命名');
      const info = el('div');
      info.append(el('strong', '', name), el('small', '', [kind.name, entry.group].filter(Boolean).join(' · ')));
      row.append(icon(entry.icon, kind.icon), info, el('small', 'agent-picker-origin', entry.source));
      row.title = [name, entry.description, entry.id].filter(Boolean).join('\n');
      row.onmousedown = (event) => event.preventDefault();
      row.onpointermove = () => { if (!busy && index !== i) highlight(i); };
      row.onclick = () => choose(i);
      list.append(row);
    }
  }

  function render() {
    if (busy || composing) return;
    results = quickMatches(available, input.value);
    list.replaceChildren();
    list.scrollTop = 0;
    error.hidden = true;
    empty.hidden = Boolean(results.length);
    list.hidden = !empty.hidden;
    empty.textContent = available.length ? t('没有匹配的动作或子程序。') : t('暂无可选择的动作或子程序。');
    status.textContent = t('选择后仅添加上下文，不会立即发送。');
    more();
    highlight(results.length ? 0 : -1);
  }

  async function choose(i) {
    const entry = results[i];
    if (busy || !entry || !dialog.open) return;
    highlight(i);
    busy = close.disabled = input.readOnly = list.inert = true;
    dialog.setAttribute('closedby', 'none');
    list.setAttribute('aria-busy', 'true');
    error.hidden = true;
    status.textContent = t('正在读取「{0}」…', entry.title || t('未命名'));
    try {
      await open(entry);
      if (dialog.open) dialog.close();
    } catch (reason) {
      if (!dialog.open) return;
      busy = close.disabled = input.readOnly = list.inert = false;
      dialog.removeAttribute('closedby');
      list.removeAttribute('aria-busy');
      status.textContent = t('选择后仅添加上下文，不会立即发送。');
      error.textContent = reason?.message || t('无法打开所选条目，请重试。');
      error.hidden = false;
      input.focus();
    }
  }

  input.oncompositionstart = () => { composing = true; };
  input.oncompositionend = () => { composing = false; render(); };
  input.oninput = render;
  input.onkeydown = (event) => {
    if (busy || composing || event.isComposing || !results.length) return;
    if (event.key === 'ArrowDown') highlight(Math.min(index + 1, results.length - 1), true);
    else if (event.key === 'ArrowUp') highlight(Math.max(index - 1, 0), true);
    else if (event.key === 'Enter') {
      if (!event.repeat) choose(index);
    } else return;
    event.preventDefault();
  };
  list.onscroll = () => {
    if (!busy && list.scrollTop + list.clientHeight >= list.scrollHeight - 100) more();
  };
  close.onclick = () => { if (!busy) dialog.close(); };
  dialog.onkeydown = (event) => {
    event.stopPropagation();
    if (busy && event.key === 'Escape') event.preventDefault();
  };
  dialog.oncancel = (event) => { if (busy) event.preventDefault(); };
  dialog.onclose = () => {
    dialog.onkeydown = dialog.oncancel = dialog.onclose = null;
    dialog.replaceChildren();
    dialog.remove();
  };
  document.body.append(dialog);
  render();
  dialog.showModal();
  return dialog;
}
