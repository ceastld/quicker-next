import { createElement as h, Fragment } from 'react';
import { Icon } from './ui.js';
import { Dropdown, Field, NativeField, Toggle, Tool } from './editor-ui.js';
import { processPicker } from './process-picker.js';
import { keyOperationPreview } from './key-editor.js';
import { t } from './i18n.js';
import { array, field, operationLabel, string } from './model.js';
import { put } from './studio-model.js';

const triggerKeys = () => [
  ['', t('跟随全局设置')], ['9', 'Tab'], ['13', t('回车')], ['32', t('空格')],
  ['16', 'Shift'], ['17', 'Ctrl'], ['18', 'Alt'],
];

function triggerLabel(key) {
  if (key === 0) return t('立即触发');
  if (key == null || key < 0) return t('全局触发键');
  return triggerKeys().find(([code]) => code === String(key))?.[1] ?? t('键码 {0}', key);
}

export function CommandForm({ doc, commit, items, scenes }) {
  const root = doc.root;
  const get = (name) => field(root, name);
  const set = (name) => (value, input) => commit(() => put(root, name, value), input);
  const key = get('triggerKey');
  const direct = key === 0;
  const regex = !direct && get('useRegex') === true;
  const choices = triggerKeys();
  if (key > 0 && !choices.some(([code]) => code === String(key))) choices.push([String(key), triggerLabel(key)]);
  const text = (name, label, placeholder, hint) => {
    const required = name === 'cmdText';
    return h(Field, {
      label, placeholder, hint, value: string(get(name)), spellCheck: false, required, maxLength: required ? 350 : undefined,
      onEdit(value, input) {
        if (required) input.setCustomValidity(value.trim() ? '' : t('请填写缩写词'));
        set(name)(value, input);
      },
      onBlur(event) {
        const input = event.currentTarget;
        const value = input.value.trim();
        if (input.value !== value) {
          input.value = value;
          set(name)(value, input);
        }
      },
    });
  };
  return h('section', { className: 'cmd-form' },
    h(Toggle, { label: t('启用指令'), value: !get('isDisabled'), onEdit: (value) => set('isDisabled')(!value) }),
    text('cmdText', t('缩写词'), t('例如 {0}', regex ? '^open\\s+(.+)$' : 'open'),
      regex ? t('使用正则表达式匹配输入内容。') : t('输入匹配的缩写词后触发。')),
    text('title', t('说明'), t('指令的用途')),
    text('group', t('分组'), t('未分组')),
    h(NativeField, { label: t('绑定进程'), hint: t('多个进程名用分号分隔。'), create: () => processPicker({
      label: t('绑定进程'), value: string(get('bindingProcessName')), kind: 'list', items, scenes, onChange: set('bindingProcessName'),
    }) }),
    h('fieldset', null, h('legend', null, t('匹配与触发')),
      h(Toggle, { label: t('忽略大小写'), value: get('ignoreCase'), onEdit: set('ignoreCase') }),
      h(Toggle, { label: t('正则匹配'), value: regex, disabled: direct, onEdit: (value) => commit(() => {
        put(root, 'useRegex', value);
        if (!value) put(root, 'extractFirstMatchGroup', false);
      }) }),
      direct && h('small', { className: 'st-hint' }, t('立即触发时无法使用正则。')),
      h(Toggle, { label: t('提取捕获组'), value: regex && get('extractFirstMatchGroup'), disabled: !regex, onEdit: set('extractFirstMatchGroup') }),
      regex && h('small', { className: 'st-hint' }, t('用第一个捕获组作为动作参数。')),
      h(Toggle, { label: t('立即触发'), value: direct, onEdit: (value) => commit(() => {
        put(root, 'triggerKey', value ? 0 : null);
        if (value) {
          put(root, 'useRegex', false);
          put(root, 'extractFirstMatchGroup', false);
        }
      }) }),
      !direct && h(Dropdown, { label: t('触发键'), options: choices, value: key > 0 ? String(key) : '',
        onEdit: (code) => set('triggerKey')(code ? Number(code) : null) }),
      h(Toggle, { label: t('IME 退格'), value: get('useBackspaceWhenImeOpen'), onEdit: set('useBackspaceWhenImeOpen') }),
      h('small', { className: 'st-hint' }, t('输入法开启时，用退格清除缩写词。'))));
}

function Operation({ doc, model, items, openRelated }) {
  const payload = doc.payload;
  const type = model.operationType || string(field(payload, 'payloadType'));
  const get = (name) => string(field(payload, name));
  const message = string(field(doc.operation, 'message'));
  const text = (value) => value && h('p', { className: 'cmd-value' }, value);
  const content = () => {
    switch (type.toLowerCase()) {
      case 'input.sendtext': {
        const method = get('method') === 'input' ? t('模拟键入') : t('粘贴输入');
        return h(Fragment, null, text(get('content') || get('text')),
          h('small', { className: 'st-hint' }, field(payload, 'appendReturn') ? t('{0} · 末尾回车', method) : method));
      }
      case 'input.hotkey':
      case 'input.keyinput':
      case 'input.sendkeys':
        return text(keyOperationPreview(type, payload));
      case 'input.waittime':
        return typeof field(payload, 'delayMs') === 'number' && text(t('{0} 毫秒', field(payload, 'delayMs')));
      case 'input.multistep':
        return text(t('{0} 个步骤', array(field(payload, 'steps')).length));
      default:
        return text(get('url') || get('fileName') || get('content') || get('text'));
    }
  };
  if (/^quicker\.(run|link)action$/i.test(type)) {
    const target = (get('actionId') || get('data')).trim();
    const action = items.find((item) => item.type === 1 && item.id.toLowerCase() === target.toLowerCase())
      ?? items.find((item) => item.type === 1 && item.title === target);
    return h(Fragment, null,
      action ? h('button', { type: 'button', title: t('打开绑定动作 · {0}', action.title), onClick: () => openRelated(action.key),
        className: 'st-link cmd-target' },
      h(Icon, { spec: 'fa:Solid_Bolt', className: 'ui-icon' }), h('span', null, action.title),
      h(Icon, { spec: 'fa:Solid_ArrowRight', className: 'ui-icon' }))
        : h('strong', null, target || t('未绑定动作')),
      get('actionParam') && text(t('动作参数 · {0}', get('actionParam'))),
      message && text(t('触发后提示 · {0}', message)));
  }
  return h(Fragment, null, h('strong', null, operationLabel(type) || t('未设置操作')), content(),
    message && text(t('触发后提示 · {0}', message)));
}

export function CommandPreview({ doc, model, items, openRelated, editTrigger, editOperation }) {
  const get = (key) => field(doc.root, key);
  const section = (title, glyph, action, children) => h('section', { className: 'cmd-block' },
    h('header', null, h(Icon, { spec: 'fa:Solid_' + glyph, className: 'ui-icon' }), h('h3', null, title),
      h(Tool, { label: t('编辑{0}', title), glyph: 'Pen', onClick: action, className: 'st-link' })), children);
  const disabled = get('isDisabled');
  const regex = get('triggerKey') !== 0 && get('useRegex');
  const flags = [triggerLabel(get('triggerKey')), regex && t('正则匹配'), get('ignoreCase') && t('忽略大小写'),
    regex && get('extractFirstMatchGroup') && t('提取捕获组'), get('useBackspaceWhenImeOpen') && t('IME 退格')];
  return h('section', { className: 'cmd-preview' },
    section(t('触发设置'), 'Terminal', editTrigger, h(Fragment, null,
      h('div', { className: 'cmd-identity' },
        h('code', null, string(get('cmdText')).trim() || t('未填写缩写词')),
        h('span', { className: disabled ? 'cmd-off' : 'cmd-on' }, disabled ? t('已禁用') : t('已启用'))),
      !!get('title') && h('p', { className: 'cmd-description' }, string(get('title'))),
      h('div', { className: 'cmd-badges' }, flags.filter(Boolean).map((flag) => h('span', { key: flag }, flag))),
      h('dl', null, h('dt', null, t('分组')), h('dd', null, string(get('group')) || t('未分组')),
        h('dt', null, t('绑定进程')), h('dd', null, string(get('bindingProcessName')) || t('所有进程'))))),
    section(t('操作参数'), 'Bolt', editOperation, h(Operation, { doc, model, items, openRelated })));
}
