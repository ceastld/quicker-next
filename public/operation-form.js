import { t } from './i18n.js';
import { createElement as h, Fragment, useState } from 'react';
import { Icon } from './ui.js';
import { Dropdown, Field, NativeField, Toggle, Tool } from './editor-ui.js';
import { field, record, string } from './model.js';
import { put } from './studio-model.js';
import { keyEditor, operationKeyData } from './key-editor.js';
import { processPicker } from './process-picker.js';

const browsers = () => [
  ['default', t('默认浏览器')], ['microsoft-edge:', 'Edge'], ['msedgeApp', t('Edge 应用模式')],
  ['msedgeIncognito', t('Edge InPrivate 窗口')], ['chrome', 'Chrome'], ['chromeApp', t('Chrome 应用模式')],
  ['chromeIncognito', t('Chrome 无痕窗口')], ['local', t('本地浏览器窗口')], ['current', t('前台浏览器程序')],
  ['iexplore.exe', t('IE 浏览器')], ['custom', t('自定义浏览器')],
];
const windowStyles = () => [['0', t('普通')], ['2', t('最小化')], ['3', t('最大化')]];

// 旧版本的参数可能以 0/1 或字符串保存，编辑单个选项时保留原字段类型。
function enabled(value) {
  return value === true || value === 1 || /^(true|1)$/i.test(value);
}

function flagValue(previous, next) {
  if (typeof previous === 'number') return Number(next);
  if (typeof previous === 'string') return /^[01]$/.test(previous) ? String(Number(next)) : String(next);
  return next;
}

function ActionPicker({ items, initial, setTarget, openRelated }) {
  const [target, setId] = useState(initial ?? '');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const actions = items.filter((item) => item.type === 1);
  const id = target.trim().toLowerCase();
  const current = actions.find((item) => item.id.toLowerCase() === id);
  const matches = open ? actions.filter((item) => (item.title + ' ' + item.id).toLowerCase().includes(search.trim().toLowerCase())) : [];
  function choose(item) {
    setSearch('');
    setOpen(false);
    setId(item.id);
    setTarget(item.id);
  }
  function keydown(event) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.currentTarget.nextElementSibling.querySelector('button')?.focus();
    } else if (event.key === 'Escape') setOpen(false);
  }
  return h(Fragment, null,
    actions.length > 0 && h('div', { className: 'operation-picker', onBlur(event) {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    } },
    h('input', { type: 'search', 'aria-label': t('搜索目标动作'), placeholder: t('搜索动作名称或 ID'),
      value: search, onChange(e) { setSearch(e.target.value); setOpen(true); }, onKeyDown: keydown, onFocus: () => setOpen(true) }),
    h('div', { className: 'operation-matches' },
      matches.slice(0, 60).map((item) => h('button', {
        key: item.id, type: 'button', className: 'st-tool', title: item.title + ' · ' + item.id, 'aria-label': item.title, onClick: () => choose(item),
      }, h(Icon, { spec: item.icon, fallback: 'fa:Solid_Bolt' }), h('span', null, item.title))),
      open && !matches.length && h('span', { className: 'st-hint' }, t('没有匹配的动作。')),
      matches.length > 60 && h('span', { className: 'st-hint' }, t('已显示前 60 项，可继续输入关键词。')))),
    h(Field, { label: t('目标动作 ID'), value: target, onEdit(value, input) { setId(value); setTarget(value, input); } }),
    h('div', { className: 'operation-target' }, current ? h(Fragment, null,
      h(Icon, { spec: current.icon, fallback: 'fa:Solid_Bolt' }), h('strong', { title: current.title }, current.title),
      openRelated && h(Tool, { label: t('打开目标动作'), glyph: 'ExternalLinkAlt', onClick: () => openRelated(current.key), iconOnly: true }))
      : id && h('span', { className: 'st-hint' }, t('当前目录中未找到对应动作。'))));
}

export function operationFields({ payload, operationType, commit, items = [], scenes, openRelated }) {
  if (!record(payload) || Array.isArray(field(payload, 'steps'))) return null;
  const type = (operationType || string(field(payload, 'payloadType'))).toLowerCase();
  const form = [];
  const get = (name) => field(payload, name);
  const key = (...names) => names.find((name) => get(name) !== undefined) ?? names[0];
  const write = (name, value, input) => commit(() => put(payload, name, value), input);

  function text(name, label, rows = 0, hint = '') {
    form.push(h(Field, { key: name, label, value: get(name), rows, hint, onEdit: (value, node) => write(name, value, node) }));
  }

  function keyboard(name, label, mode) {
    form.push(h(NativeField, { key: name, label, create: () => keyEditor({
      label, mode, value: string(get(name)), onChange: (value, input) => write(name, value, input),
    }) }));
  }

  function duration(name, label, fallback, min) {
    form.push(h(Field, { key: name, label, value: get(name) ?? fallback, type: 'number', min, max: 2147483647,
      required: true, onBlur(event) { event.target.value = get(name) ?? fallback; },
      onEdit(value, node) {
        if (value && node.validity.valid) write(name, typeof get(name) === 'string' ? value : Number(value), node);
      } }));
  }

  function choice(name, label, options, fallback) {
    const original = get(name);
    const value = original == null || original === '' ? fallback : String(original);
    form.push(h(Dropdown, { key: name, label, options, value, onEdit(next) {
      write(name, typeof original === 'number' && Number.isFinite(Number(next)) ? Number(next) : next);
    } }));
    return value;
  }

  function flag(name, label) {
    const original = get(name);
    form.push(h(Toggle, { key: name, label, value: enabled(original), onEdit: (next) => write(name, flagValue(original, next)) }));
    return enabled(original);
  }

  switch (type) {
    case 'input.sendtext':
      text(key('content', 'text', 'data'), t('要发送的文本'), 6);
      choice('method', t('输入方式'), [['paste', t('粘贴输入')], ['input', t('模拟键入')]], 'paste');
      flag('appendReturn', t('末尾追加回车'));
      break;
    case 'input.pastecontent': {
      const kind = choice('contentType', t('内容类型'), [['html', 'HTML'], ['files', t('文件')], ['image', t('图片')]], 'html');
      const hints = { files: t('每行一个文件路径。'), image: t('填写图片文件的完整路径。') };
      text(key('data', 'content'), t('内容'), 6, Object.hasOwn(hints, kind) ? hints[kind] : '');
      break;
    }
    case 'basic.open.url':
      text(key('url', 'data'), t('网址'), 4, t('多个网址每行一个。'));
      if (choice(key('browser', 'data2'), t('浏览器'), browsers(), 'default') === 'custom') {
        text(key('browserExePath', 'data3'), t('自定义浏览器路径'));
      }
      break;
    case 'basic.run.program':
    case 'basic.runoropen':
    case 'basic.open.file':
    case 'basic.open.folder': {
      const run = type.startsWith('basic.run');
      text(key('fileName', 'path', 'command', 'data'), run ? t('路径或命令') : t('路径'));
      if (run) {
        text(key('arguments', 'args', 'data2'), t('参数'), 2);
        text(key('workingDir', 'workDir', 'data3'), t('工作目录'));
        flag('runAsAdmin', t('以管理员身份运行'));
        flag('waitForExit', t('等待进程结束'));
        if (flag('activateWindowIfRunning', t('已运行时激活窗口'))) {
          keyboard('activateWindowHotkey', t('激活窗口快捷键'), 'sendkeys');
        }
      }
      if (type !== 'basic.open.folder') choice('windowStyle', t('窗口风格'), windowStyles(), '0');
      text('alternativePaths', t('备用路径'), 3, t('每行一个路径。'));
      break;
    }
    case 'quicker.runaction':
    case 'quicker.linkaction': {
      const run = type === 'quicker.runaction';
      const target = run ? key('actionId', 'targetActionId', 'data') : key('data', 'actionId', 'targetId');
      form.push(h(ActionPicker, { key: target, items, initial: string(get(target)), openRelated,
        setTarget: (value, input) => write(target, value, input) }));
      if (run) text('actionParam', t('动作参数'), 2);
      break;
    }
    case 'input.waittime':
      duration(key('delayMs', 'ms', 'data'), t('等待时间（毫秒）'), 0, 0);
      break;
    case 'input.keyinput': {
      const label = t('按键');
      const value = operationKeyData(payload);
      if (!value) return null;
      form.push(h(NativeField, { key: 'keys', label, create: () => keyEditor({ label, mode: 'sequence', value, onChange: (next) => {
        commit(() => {
          put(payload, 'CtrlKeys', next.ctrlKeys);
          put(payload, 'Keys', next.keys);
        });
      } }) }));
      duration('Repeat', t('重复次数'), 1, 1);
      duration('Interval', t('间隔时间（毫秒）'), 1, 0);
      duration('HoldMs', t('按住时长（毫秒，-1 使用默认值）'), -1, -1);
      break;
    }
    case 'input.hotkey':
      keyboard(key('Data', 'hotkey'), t('快捷键'), 'hotkey');
      break;
    case 'input.sendkeys':
      keyboard(key('Data', 'keys'), t('模拟按键 B'), 'sendkeys');
      break;
    case 'quicker.loadsceneactions':
      form.push(h(NativeField, { key: 'sceneExe', label: t('场景标识'), create: () => processPicker({
        label: t('场景标识'), kind: 'exe', value: string(get('sceneExe')), items, scenes,
        onChange: (value, input) => write('sceneExe', value, input),
      }) }));
      text('sceneGroup', t('切换到分组'));
      flag('lockSwitch', t('加载后锁定场景自动切换'));
      break;
    default:
      return null;
  }
  return h('div', { className: 'operation-form' }, form);
}
