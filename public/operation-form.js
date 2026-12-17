import { t } from './i18n.js';
import { element as el, icon } from './icons.js';
import { field, record, string } from './model.js';
import { put } from './studio-model.js';
import { check, control, select, textInput, tool } from './studio-fields.js';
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

function actionPicker(container, items, initial, setTarget, openRelated) {
  const actions = items.filter((item) => item.type === 1);
  const target = textInput(t('目标动作 ID'), initial, (value, input) => {
    setTarget(value, input);
    showTarget();
  });
  const preview = el('div', 'operation-target');
  const lookup = textInput(t('搜索目标动作'), '', search);
  lookup.type = 'search';
  lookup.placeholder = t('搜索动作名称或 ID');
  const results = el('div', 'operation-matches');

  function showTarget() {
    preview.replaceChildren();
    const id = target.value.trim().toLowerCase();
    const current = actions.find((item) => item.id.toLowerCase() === id);
    if (!current) {
      if (id) preview.append(el('span', 'st-hint', t('当前目录中未找到对应动作。')));
      return;
    }
    const title = el('strong', '', current.title);
    title.title = current.title;
    preview.append(icon(current.icon, 'fa:Solid_Bolt'), title);
    if (openRelated) preview.append(tool(t('打开目标动作'), 'ExternalLinkAlt',
      () => openRelated(current.key), 'st-tool', true));
  }

  function search() {
    const query = lookup.value.trim().toLowerCase();
    results.replaceChildren();
    const matches = actions.filter((item) => (item.title + ' ' + item.id).toLowerCase().includes(query));
    for (const item of matches.slice(0, 60)) {
      const button = tool(item.title, '', () => {
        target.value = item.id;
        lookup.value = '';
        results.replaceChildren();
        showTarget();
        setTarget(item.id);
      }, 'st-tool');
      button.title = item.title + ' · ' + item.id;
      button.prepend(icon(item.icon, 'fa:Solid_Bolt'));
      results.append(button);
    }
    if (!matches.length) results.append(el('span', 'st-hint', t('没有匹配的动作。')));
    if (matches.length > 60) results.append(el('span', 'st-hint', t('已显示前 60 项，可继续输入关键词。')));
  }

  lookup.onfocus = search;
  lookup.onkeydown = (event) => {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      results.querySelector('button')?.focus();
    } else if (event.key === 'Escape') {
      results.replaceChildren();
    }
  };
  const picker = el('div', 'operation-picker');
  picker.onfocusout = (event) => {
    if (event.relatedTarget && !picker.contains(event.relatedTarget)) results.replaceChildren();
  };
  picker.append(lookup, results);
  if (actions.length) container.append(picker);
  container.append(control(t('目标动作 ID'), target), preview);
  showTarget();
}

export function renderOperationForm(panel, { payload, operationType, commit, items = [], scenes, openRelated }) {
  if (!record(payload) || Array.isArray(field(payload, 'steps'))) return false;
  const type = (operationType || string(field(payload, 'payloadType'))).toLowerCase();
  const form = el('div', 'operation-form');
  const get = (name) => field(payload, name);
  const key = (...names) => names.find((name) => get(name) !== undefined) ?? names[0];
  const write = (name, value, input) => commit(() => put(payload, name, value), input);

  function text(name, label, rows = 0, hint = '') {
    const input = textInput(label, get(name), (value, node) => write(name, value, node), rows);
    form.append(control(label, input, hint));
  }

  function keyboard(name, label, mode) {
    form.append(control(label, keyEditor({
      label, mode, value: string(get(name)), onChange: (value, input) => write(name, value, input),
    })));
  }

  function duration(name, label, fallback, min) {
    const input = textInput(label, get(name) ?? fallback, (value, node) => {
      if (value && node.validity.valid) write(name, typeof get(name) === 'string' ? value : Number(value), node);
    });
    input.type = 'number';
    input.min = min;
    input.max = '2147483647';
    input.required = true;
    input.onblur = () => { input.value = get(name) ?? fallback; };
    form.append(control(label, input));
  }

  function choice(name, label, values, fallback) {
    const original = get(name);
    const value = original == null || original === '' ? fallback : String(original);
    const input = select(label, values, value, (next) => {
      write(name, typeof original === 'number' && Number.isFinite(Number(next)) ? Number(next) : next);
    });
    form.append(control(label, input));
    return value;
  }

  function flag(name, label) {
    const original = get(name);
    form.append(check(label, enabled(original), (next) => write(name, flagValue(original, next))));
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
      actionPicker(form, items, get(target), (value, input) => write(target, value, input), openRelated);
      if (run) text('actionParam', t('动作参数'), 2);
      break;
    }
    case 'input.waittime':
      duration(key('delayMs', 'ms', 'data'), t('等待时间（毫秒）'), 0, 0);
      break;
    case 'input.keyinput': {
      const label = t('按键');
      const value = operationKeyData(payload);
      if (!value) return false;
      form.append(control(label, keyEditor({ label, mode: 'sequence', value, onChange: (next) => {
        commit(() => {
          put(payload, 'CtrlKeys', next.ctrlKeys);
          put(payload, 'Keys', next.keys);
        });
      } })));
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
      form.append(control(t('场景标识'), processPicker({
        label: t('场景标识'), kind: 'exe', value: string(get('sceneExe')), items, scenes,
        onChange: (value, input) => write('sceneExe', value, input),
      })));
      text('sceneGroup', t('切换到分组'));
      flag('lockSwitch', t('加载后锁定场景自动切换'));
      break;
    default:
      return false;
  }
  panel.append(form);
  return true;
}
