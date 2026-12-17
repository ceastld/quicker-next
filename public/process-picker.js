import { t } from './i18n.js';
import { element as el, icon } from './icons.js';
import { field, parse, string } from './model.js';

const fileName = (value) => string(value).trim().replace(/^"(.+)"$/, '$1').split(/[\\/]/).at(-1);
const processName = (exe) => exe.replace(/\.exe$/i, '');
const executable = (name) => /\.exe$/i.test(name) ? name : name + '.exe';

export function processList(value) {
  const processes = new Map();
  for (const entry of string(value).split(/[;,；，\r\n]/)) {
    const name = fileName(entry);
    if (!name) continue;
    const fullName = executable(name);
    if (!processes.has(fullName.toLowerCase())) processes.set(fullName.toLowerCase(), fullName);
  }
  return Array.from(processes.values()).join(';');
}

// 只保留 tasklist 表格或 CSV 的映像名称和 PID，不使用会话、用户名、窗口标题等其它列。
export function parseTaskList(text) {
  const rows = new Map();
  for (const line of text.split(/\r\n?|\n/)) {
    const match = /^"?([^"<>|:*?\\/]+?\.exe)"?(?:\s*,\s*|\s+)"?(\d{1,10})"?(?=\s|,|$)/i.exec(line.trim());
    if (!match || +match[2] < 1 || +match[2] > 2147483647) continue;
    const exe = match[1].trim();
    const pid = String(+match[2]);
    rows.set(exe.toLowerCase() + ':' + pid, { exe, pid });
  }
  return [...rows.values()];
}

function applications(kind, items, scenes) {
  const entries = new Map();
  function add(exe, label) {
    const key = exe.toLowerCase();
    if (!entries.has(key)) entries.set(key, { exe, labels: new Set() });
    if (string(label) && label.toLowerCase() !== key) entries.get(key).labels.add(label);
  }
  if (kind === 'exe') {
    add('common', t('通用面板'));
    add('_global', t('全局面板'));
  }
  function fromScene(value, title) {
    // 排除规则、窗口子场景、桌面等逻辑场景，不能把它们当作进程。
    if (/^(?:rule:|subscene:|#_|@_)/i.test(value)) return;
    const name = fileName(value);
    if (/^[^"<>|:*?]+\.exe$/i.test(name)) add(name, string(title));
  }
  for (const scene of scenes) fromScene(scene.exe, scene.name);
  for (const item of items) {
    if (item.exe) fromScene(item.exe, item.title);
    const root = !item.exe && item.content ? parse(item.content) : null;
    if (item.type === 11 && root) fromScene(field(root, 'exeFile'), item.title);
    const names = processList(item.bindingProcessName ?? field(root, 'bindingProcessName'));
    if (names) for (const exe of names.split(';')) add(exe, item.title);
    if (/^basic\.(run\.program|runoropen)$/i.test(field(root, 'operationType'))) {
      const payload = parse(field(root, 'operationPayload'));
      fromScene(field(payload, 'fileName') ?? field(payload, 'path') ?? field(payload, 'data'), item.title);
    }
  }
  return entries;
}

function button(text, glyph, className, action) {
  const node = el('button', className);
  node.type = 'button';
  if (glyph) node.append(icon('fa:Solid_' + glyph, '', 'ui-icon'));
  node.append(el('span', '', text));
  node.onclick = action;
  return node;
}

function chooseProcess({ kind, items, scenes, input, onChange }) {
  const multi = kind === 'list';
  const pidOnly = kind === 'pid';
  const withPid = pidOnly || kind === 'nameOrPid';
  const apps = pidOnly ? new Map() : applications(kind, items, scenes);
  const title = kind === 'exe' ? t('选择关联程序') : t('选择进程');
  const modal = el('dialog', 'process-dialog');
  modal.setAttribute('aria-label', title);
  const close = () => modal.close();
  modal.onclose = () => modal.remove();
  const header = el('header');
  const dismiss = button(t('关闭'), 'Times', 'process-close', close);
  dismiss.setAttribute('aria-label', t('关闭'));
  header.append(el('h2', '', title), dismiss);
  const main = el('div', 'process-body');
  const toolbar = el('div', 'process-toolbar');
  const search = el('input');
  search.type = 'search';
  search.placeholder = withPid ? t('搜索进程名或 PID') : t('搜索应用或进程名');
  search.setAttribute('aria-label', search.placeholder);
  search.spellcheck = false;
  toolbar.append(search);

  const details = el('details');
  details.open = pidOnly;
  const paste = el('textarea');
  paste.rows = 3;
  paste.spellcheck = false;
  paste.autocomplete = 'off';
  paste.placeholder = '"notepad.exe","1234","Console","1","12,000 K"';
  paste.setAttribute('aria-label', t('粘贴任务列表'));
  const pasteHint = el('small', '', t('在 Windows 终端运行以下命令，再将结果粘贴到这里。列表仅在此窗口内解析。'));
  const pasteState = el('small');
  pasteState.setAttribute('role', 'status');
  details.append(el('summary', '', t('粘贴任务列表')), pasteHint, el('code', '', 'tasklist /fo csv /nh'), paste, pasteState);
  const results = el('div', 'process-results');
  const footer = el('footer');
  const preview = el('div', 'process-selection');
  preview.setAttribute('aria-live', 'polite');
  const original = multi ? processList(input.value) : input.value;
  const selected = new Map();
  if (original) {
    for (const value of multi ? original.split(';') : [original]) selected.set(value.toLowerCase(), value);
  }
  const submit = button(t('确定'), '', 'button primary', () => {
    if (!modal.open || submit.disabled) return;
    const next = [...selected.values()].join(';');
    close();
    if (!input.isConnected || input.disabled) return;
    input.value = next;
    onChange(next);
  });
  footer.append(preview, button(t('取消'), '', 'button secondary', close), submit);

  function update() {
    const next = [...selected.values()].join(';');
    submit.disabled = next === original || (!next && !multi);
    preview.replaceChildren();
    if (!next) preview.textContent = multi ? t('留空表示全局') : t('请选择一项');
    for (const [key, value] of selected) {
      if (!multi) preview.append(el('code', '', value));
      else {
        const remove = button(value, 'Times', 'process-chip', () => {
          selected.delete(key);
          update();
          search.focus();
        });
        remove.setAttribute('aria-label', t('移除 {0}', value));
        preview.append(remove);
      }
    }
    for (const node of results.querySelectorAll('[data-process]')) {
      node.setAttribute('aria-pressed', String(selected.has(node.dataset.process)));
    }
  }

  function pick(value) {
    const key = value.toLowerCase();
    if (!multi) selected.clear();
    if (selected.has(key)) selected.delete(key);
    else selected.set(key, value);
    update();
  }

  function option(value, caption, glyph) {
    const node = button(caption, glyph, 'process-option', () => pick(value));
    node.dataset.process = value.toLowerCase();
    return node;
  }

  let tasks = [];
  function display(limit = 80) {
    const words = search.value.trim().toLowerCase().split(/\s+/);
    const rows = new Map();
    const taskApps = new Set();
    const add = (exe, pid = '') => {
      const key = exe.toLowerCase();
      if (multi && /[;,；，]/.test(exe)) return;
      if (!pid && taskApps.has(key)) return;
      if (pid) taskApps.add(key);
      const labels = [...(apps.get(key)?.labels ?? [])].join(' · ');
      const text = [exe, labels, pid].join(' ').toLowerCase();
      if (!words.every((word) => text.includes(word))) return;
      rows.set(withPid ? key + ':' + pid : key, { exe, labels, pid });
    };
    for (const task of tasks) add(task.exe, task.pid);
    for (const { exe } of apps.values()) add(exe);
    results.replaceChildren();
    if (!rows.size) results.append(el('p', 'muted', pidOnly && !tasks.length
      ? t('请先粘贴任务列表，或返回直接填写 PID。') : t('未找到匹配的应用，可手动填写或粘贴任务列表。')));
    for (const { exe, labels, pid } of [...rows.values()].slice(0, limit)) {
      const value = multi || kind === 'exe' ? exe : processName(exe);
      const row = el('div', 'process-row');
      const name = option(pidOnly ? pid : value, exe, 'WindowMaximize');
      if (labels) {
        name.append(el('small', '', labels));
        name.title = labels;
      }
      if (pidOnly) name.append(el('code', '', 'PID ' + pid));
      row.append(name);
      if (pid && kind === 'nameOrPid') row.append(option(pid, 'PID ' + pid, ''));
      results.append(row);
    }
    if (rows.size > limit) results.append(button(t('显示更多'), '', 'button text-button', () => {
      display(limit + 80);
      results.children[limit].firstElementChild.focus();
    }));
    update();
  }
  search.oninput = () => display();
  search.onkeydown = (event) => {
    if (event.isComposing || !['ArrowDown', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    const first = results.querySelector('[data-process]');
    if (event.key === 'ArrowDown') first?.focus();
    else first?.click();
  };
  paste.oninput = () => {
    tasks = parseTaskList(paste.value);
    pasteState.textContent = !paste.value.trim() ? '' : tasks.length
      ? t('识别到 {0} 个进程', tasks.length) : t('未识别到进程，请检查映像名称和 PID 两列。');
    display();
  };
  const error = el('small', 'process-error');
  error.setAttribute('role', 'alert');
  if (!pidOnly) {
    const files = el('input');
    files.type = 'file';
    files.accept = '.exe';
    files.multiple = multi;
    files.hidden = true;
    files.onchange = () => {
      const names = Array.from(files.files, (file) => file.name);
      files.value = '';
      if (!names.length) return;
      if (names.some((name) => !/^.+\.exe$/i.test(name) || (multi && /[;,；，]/.test(name)))) {
        error.textContent = t('请选择有效的 .exe 文件。多选时文件名不能包含逗号或分号。');
        return;
      }
      error.textContent = '';
      if (!multi) pick(kind === 'exe' ? names[0] : processName(names[0]));
      else {
        for (const name of names) selected.set(name.toLowerCase(), name);
        update();
      }
    };
    const browse = button(t('选择 .exe'), 'FolderOpen', 'button secondary', () => files.click());
    browse.title = t('只使用文件名，不读取或上传文件内容。');
    toolbar.append(browse, files);
  }
  main.append(el('p', 'muted', t('浏览器无法读取本机正在运行的进程。')), toolbar, error, details, results);
  modal.append(header, main, footer);
  display();
  document.body.append(modal);
  modal.showModal();
  (pidOnly ? paste : search).focus();
}

export function processPicker({ label, value, kind = 'name', items = [], scenes = [], onChange }) {
  const wrap = el('div', 'process-picker');
  const input = el(kind === 'list' ? 'textarea' : 'input');
  input.setAttribute('aria-label', label);
  input.spellcheck = false;
  input.value = String(value ?? '');
  input.oninput = () => onChange(input.value, input);
  if (kind === 'pid') input.inputMode = 'numeric';
  if (kind === 'list') {
    input.rows = 2;
    input.placeholder = t('留空表示全局');
    input.onchange = () => {
      const next = processList(input.value);
      if (next !== input.value) {
        input.value = next;
        onChange(next, input);
      }
    };
  }
  const title = kind === 'exe' ? t('选择关联程序') : t('选择进程');
  const open = button(title, 'Desktop', 'process-open', () => chooseProcess({ kind, items, scenes, input, onChange }));
  open.setAttribute('aria-label', title);
  open.setAttribute('aria-haspopup', 'dialog');
  open.title = title;
  wrap.append(input, open);
  return wrap;
}
