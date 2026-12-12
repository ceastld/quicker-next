import { t } from './i18n.js';
import { element as el, icon } from './icons.js';
import { array, field, operationLabel, string } from './model.js';
import { put } from './studio-model.js';
import { check, control, select, textInput, tool } from './studio-fields.js';

const triggerKeys = () => [
  ['', t('跟随全局设置')], ['9', 'Tab'], ['13', t('回车')], ['32', t('空格')],
  ['16', 'Shift'], ['17', 'Ctrl'], ['18', 'Alt'],
];

function triggerLabel(key) {
  if (key === 0) return t('立即触发');
  if (key == null || key < 0) return t('全局触发键');
  return triggerKeys().find(([code]) => code === String(key))?.[1] ?? t('键码 {0}', key);
}

function processList(value) {
  const entries = value.replaceAll('；', ';').replaceAll('，', ';').replaceAll(',', ';')
    .replaceAll('\n', ';').replaceAll('\r', ';').split(';');
  const processes = new Map();
  for (const entry of entries) {
    const name = entry.trim().replaceAll('\\', '/').split('/').at(-1);
    if (!name) continue;
    const fullName = name.toLowerCase().endsWith('.exe') ? name : name + '.exe';
    if (!processes.has(fullName.toLowerCase())) processes.set(fullName.toLowerCase(), fullName);
  }
  return Array.from(processes.values()).join(';');
}

export function renderCommandForm(panel, { doc, commit }) {
  const root = doc.root;
  const get = (key) => field(root, key);
  const set = (key, value, input) => commit(() => put(root, key, value), input);
  const direct = get('triggerKey') === 0;
  const regex = !direct && get('useRegex') === true;
  const form = el('section', 'cmd-form');
  const textField = (key, label, placeholder, hint, rows) => {
    const input = textInput(label, string(get(key)), (value, input) => {
      if (key === 'cmdText') input.setCustomValidity(value.trim() ? '' : t('请填写缩写词'));
      set(key, value, input);
    }, rows);
    input.placeholder = placeholder;
    input.spellcheck = false;
    input.addEventListener('change', () => {
      const text = key === 'bindingProcessName' ? processList(input.value) : input.value.trim();
      if (text !== input.value) {
        input.value = text;
        set(key, text, input);
      }
    });
    form.append(control(label, input, hint));
    return input;
  };
  const enabled = check(t('启用指令'), !get('isDisabled'), (value) => set('isDisabled', !value));
  form.append(enabled);
  const command = textField('cmdText', t('缩写词'), t('例如 {0}', regex ? '^open\\s+(.+)$' : 'open'),
    regex ? t('使用正则表达式匹配输入内容。') : t('输入匹配的缩写词后触发。'));
  command.maxLength = 350;
  command.required = true;
  textField('title', t('说明'), t('指令的用途'));
  textField('group', t('分组'), t('未分组'));
  textField('bindingProcessName', t('绑定进程'), t('留空表示全局'), t('多个进程名用分号分隔。'), 2);

  const matching = el('fieldset');
  matching.append(el('legend', '', t('匹配与触发')));
  const toggle = (label, checked, change, disabled = false, hint = '') => {
    const row = check(label, checked, change);
    row.querySelector('input').disabled = disabled;
    matching.append(row);
    if (hint) matching.append(el('small', 'st-hint', hint));
  };
  toggle(t('忽略大小写'), get('ignoreCase'), (value) => set('ignoreCase', value));
  toggle(t('正则匹配'), regex, (value) => commit(() => {
    put(root, 'useRegex', value);
    if (!value) put(root, 'extractFirstMatchGroup', false);
  }), direct, direct ? t('立即触发时无法使用正则。') : '');
  toggle(t('提取捕获组'), regex && get('extractFirstMatchGroup'), (value) => set('extractFirstMatchGroup', value),
    !regex, regex ? t('用第一个捕获组作为动作参数。') : '');
  toggle(t('立即触发'), direct, (value) => commit(() => {
    put(root, 'triggerKey', value ? 0 : null);
    if (value) {
      put(root, 'useRegex', false);
      put(root, 'extractFirstMatchGroup', false);
    }
  }));
  if (!direct) {
    const key = get('triggerKey');
    const choices = [...triggerKeys()];
    if (key > 0 && !choices.some(([code]) => code === String(key))) {
      choices.push([String(key), triggerLabel(key)]);
    }
    const picker = select(t('触发键'), choices, key > 0 ? String(key) : '',
      (code) => set('triggerKey', code ? Number(code) : null));
    matching.append(control(t('触发键'), picker));
  }
  toggle(t('IME 退格'), get('useBackspaceWhenImeOpen'), (value) => set('useBackspaceWhenImeOpen', value),
    false, t('输入法开启时，用退格清除缩写词。'));
  form.append(matching);
  panel.append(form);
}

function describeOperation(panel, doc, model, items, openRelated) {
  const payload = doc.payload;
  const type = model.operationType || string(field(payload, 'payloadType'));
  const get = (name) => string(field(payload, name));
  const text = (value) => {
    if (value) panel.append(el('p', 'cmd-value', value));
  };
  const label = operationLabel(type);
  if (type.toLowerCase() === 'quicker.runaction' || type.toLowerCase() === 'quicker.linkaction') {
    const target = (get('actionId') || get('data')).trim();
    const action = items.find((item) => item.type === 1 && item.id.toLowerCase() === target.toLowerCase())
      ?? items.find((item) => item.type === 1 && item.title === target);
    if (action) {
      const open = tool(action.title, 'Bolt', () => openRelated(action.key), 'st-link cmd-target');
      open.title = t('打开绑定动作 · {0}', action.title);
      open.append(icon('fa:Solid_ArrowRight', '', 'ui-icon'));
      panel.append(open);
    } else {
      panel.append(el('strong', '', target || t('未绑定动作')));
    }
    if (get('actionParam')) text(t('动作参数 · {0}', get('actionParam')));
  } else {
    panel.append(el('strong', '', label || t('未设置操作')));
    switch (type.toLowerCase()) {
      case 'input.sendtext': {
        const method = get('method') === 'input' ? t('模拟键入') : t('粘贴输入');
        text(get('content') || get('text'));
        panel.append(el('small', 'st-hint', field(payload, 'appendReturn') ? t('{0} · 末尾回车', method) : method));
        break;
      }
      case 'input.waittime':
        if (typeof field(payload, 'delayMs') === 'number') text(t('{0} 毫秒', field(payload, 'delayMs')));
        break;
      case 'input.multistep':
        text(t('{0} 个步骤', array(field(payload, 'steps')).length));
        break;
      default:
        text(get('url') || get('fileName') || get('content') || get('text'));
    }
  }
  const message = string(field(doc.operation, 'message'));
  if (message) text(t('触发后提示 · {0}', message));
}

export function renderCommandPreview(panel, { doc, model, items, openRelated, editTrigger, editOperation }) {
  const root = doc.root;
  const get = (key) => field(root, key);
  const preview = el('section', 'cmd-preview');
  const section = (title, glyph, action) => {
    const block = el('section', 'cmd-block');
    const header = el('header');
    header.append(icon('fa:Solid_' + glyph, '', 'ui-icon'), el('h3', '', title),
      tool(t('编辑{0}', title), 'Pen', action, 'st-link'));
    block.append(header);
    preview.append(block);
    return block;
  };
  const trigger = section(t('触发设置'), 'Terminal', editTrigger);
  const identity = el('div', 'cmd-identity');
  const disabled = get('isDisabled');
  identity.append(el('code', '', string(get('cmdText')).trim() || t('未填写缩写词')),
    el('span', disabled ? 'cmd-off' : 'cmd-on', disabled ? t('已禁用') : t('已启用')));
  trigger.append(identity);
  if (get('title')) trigger.append(el('p', 'cmd-description', string(get('title'))));
  const badges = el('div', 'cmd-badges');
  const regex = get('triggerKey') !== 0 && get('useRegex');
  for (const flag of [triggerLabel(get('triggerKey')), regex && t('正则匹配'), get('ignoreCase') && t('忽略大小写'),
    regex && get('extractFirstMatchGroup') && t('提取捕获组'), get('useBackspaceWhenImeOpen') && t('IME 退格')]) {
    if (flag) badges.append(el('span', '', flag));
  }
  const info = el('dl');
  info.append(el('dt', '', t('分组')), el('dd', '', string(get('group')) || t('未分组')),
    el('dt', '', t('绑定进程')), el('dd', '', string(get('bindingProcessName')) || t('所有进程')));
  trigger.append(badges, info);
  const operation = section(t('操作参数'), 'Bolt', editOperation);
  describeOperation(operation, doc, model, items, openRelated);
  panel.append(preview);
}
