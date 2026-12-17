import { t } from './i18n.js';
import { element as el, icon } from './icons.js';
import { kinds } from './model.js';

export const agentHomeView = (view) => !view || view === 'agent' || view === 'alinko';

export const starters = {
  text: '获取选中的文本，删除空行和每行首尾的空格，再替换原文。',
  clipboard: '从剪贴板中提取所有网址，去重后每行一个写回剪贴板，并提示数量。',
  keyboard: '发送 Ctrl+C 复制选中的内容，等待 300 毫秒，再用 Ctrl+F 打开查找并粘贴。',
};

// 会话只驻留本标签页，切换账号或模型服务时一起释放，不向服务器同步。
export function conversations() {
  const rows = [];
  let active = null;
  function touch(title) {
    if (!title) return;
    if (active) rows.splice(rows.indexOf(active), 1);
    else active = {};
    active.title = title.replace(/\s+/g, ' ').trim().slice(0, 100);
    rows.unshift(active);
  }
  return {
    rows, touch,
    current: () => active,
    switchTo(next, snapshot) {
      if (active === next || (next && !rows.includes(next))) return;
      if (active) active.snapshot = snapshot;
      active = next;
      const saved = active?.snapshot;
      if (active) delete active.snapshot;
      return saved;
    },
    remove(row) {
      const index = rows.indexOf(row);
      if (index < 0) return;
      delete row.snapshot;
      rows.splice(index, 1);
      if (active === row) active = null;
    },
    clear() {
      for (const row of rows) delete row.snapshot;
      active = null;
      rows.length = 0;
    },
  };
}

export function createAgentHome({ navigate, agent, openEntry, recent, narrow, currentView }) {
  const node = (id) => document.getElementById('home-' + id);
  const rail = node('nav');
  const toggle = document.getElementById('catalog-toggle');
  const chat = document.getElementById('action-agent');
  let expanded = !narrow.matches;
  const workspace = document.getElementById('workspace');
  const resources = document.getElementById('catalog');
  const resourceToggle = document.getElementById('resources-tab');
  const active = () => document.body.classList.contains('agent-home');
  function layout() {
    const modal = expanded && narrow.matches;
    document.body.classList.toggle('home-expanded', expanded);
    chat.inert = workspace.inert = modal;
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.title = expanded ? t('收起侧栏') : t('展开侧栏');
    toggle.setAttribute('aria-label', toggle.title);
    const view = currentView();
    for (const item of ['editor', 'panels', 'scenes']) {
      if (view === item) node(item).setAttribute('aria-current', 'page');
      else node(item).removeAttribute('aria-current');
    }
  }
  function close() {
    if (narrow.matches && expanded) {
      expanded = false;
      layout();
    }
  }
  function toggleNav() {
    expanded = !expanded;
    layout();
    if (expanded && narrow.matches) rail.querySelector('button:enabled')?.focus({ preventScroll: true });
  }
  function showResources(show = true, reveal = true) {
    if (reveal) expanded = true;
    resources.hidden = !show;
    node('list').hidden = show;
    resourceToggle.setAttribute('aria-expanded', String(show));
    layout();
  }
  function toChat() {
    close();
    if (!active()) navigate('agent');
  }
  resourceToggle.onclick = () => showResources(resources.hidden);
  node('shade').onclick = () => { close(); toggle.focus(); };
  narrow.addEventListener('change', () => { expanded = !narrow.matches; layout(); });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented && narrow.matches && expanded && !document.querySelector('dialog[open]')) {
      close();
      toggle.focus();
    }
  });
  document.addEventListener('focusin', (event) => {
    if (event.target !== toggle && !rail.contains(event.target)) close();
  });
  node('link').onclick = toChat;
  node('editor').onclick = () => navigate('editor');
  node('panels').onclick = () => navigate('panels');
  node('scenes').onclick = () => navigate('scenes');
  node('new').onclick = () => { showResources(false, false); toChat(); agent.newChat(); };
  node('settings').onclick = () => { close(); agent.settings(); };
  for (const button of node('starters').querySelectorAll('[data-starter]')) {
    button.onclick = () => agent.suggest(t(starters[button.dataset.starter]));
  }
  node('link').disabled = node('editor').disabled = false;
  showResources(!active(), false);

  function refreshRecent() {
    layout();
    const { title, rows } = recent();
    node('recent').hidden = !rows.length;
    node('section').textContent = title;
    node('items').replaceChildren(...rows.map((row) => {
      const button = el('button');
      button.type = 'button';
      button.title = row.title;
      button.append(icon(row.icon, kinds[row.type]?.icon || 'fa:Regular_File'), el('span', 'home-name', row.title));
      if (row.session?.dirty) button.append(el('small', 'home-dirty', t('未保存')));
      button.onclick = () => openEntry(row);
      return button;
    }));
  }

  function refreshChats(list, busy) {
    const rows = list.rows;
    node('new').disabled = node('settings').disabled = busy;
    node('history').hidden = !rows.length;
    node('threads').replaceChildren(...rows.map((row) => {
      const item = el('div', 'home-thread');
      const open = el('button');
      open.title = row.title;
      open.disabled = busy;
      open.setAttribute('aria-current', String(row === list.current()));
      open.append(icon('fa:Regular_CommentDots', '', 'ui-icon'), el('span', 'home-name', row.title));
      open.onclick = () => { toChat(); agent.selectChat(row); };
      const remove = el('button', 'home-remove');
      remove.disabled = busy;
      remove.title = t('移除对话');
      remove.setAttribute('aria-label', t('移除对话「{0}」', row.title));
      remove.append(icon('fa:Solid_Times', '', 'ui-icon'));
      remove.onclick = () => {
        if (window.confirm(t('移除对话「{0}」？此操作无法撤销。', row.title))) agent.removeChat(row);
      };
      item.append(open, remove);
      return item;
    }));
  }
  return { toggleNav, layout, close, refreshRecent, refreshChats, showResources };
}
