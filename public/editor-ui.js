import { createElement as h, memo } from 'react';
import { Icon } from './ui.js';
import { syntaxParts } from './syntax.js';

export function Tool({ label, glyph, iconOnly = false, className = 'st-tool', ...props }) {
  return h('button', { type: 'button', title: label, 'aria-label': label, className, ...props },
    glyph && h(Icon, { spec: 'fa:Solid_' + glyph, fallback: 'fa:Solid_Circle', className: 'ui-icon' }),
    !iconOnly && h('span', null, label));
}

// 选区变化时复用已有的分词结果。所有参数和脚本只作为文本显示。
export const Syntax = memo(function Syntax({ text, language, scope }) {
  return syntaxParts(text, language, scope).map(([type, value], i) =>
    type ? h('span', { key: i, className: 'syntax-' + type }, value) : value);
});

export function Field({ label, hint, value, rows, onEdit, ...props }) {
  return h('label', { className: 'st-field' }, h('span', null, label),
    h(rows ? 'textarea' : 'input', { rows, defaultValue: value ?? '', 'aria-label': label,
      onInput: onEdit && ((event) => onEdit(event.currentTarget.value, event.currentTarget)), ...props }),
    hint && h('small', { className: 'st-hint' }, hint));
}

export function Toggle({ label, value, disabled, onEdit }) {
  return h('label', { className: 'st-check' },
    h('input', { type: 'checkbox', checked: value === true, disabled, onChange: (event) => onEdit(event.target.checked) }),
    h('span', null, label));
}

export function Dropdown({ label, hint, options, value, onEdit, name = label }) {
  const choices = options.map(([key, text]) => h('option', { key, value: key }, text));
  if (value != null && !options.some(([key]) => String(key) === String(value))) {
    choices.push(h('option', { key: value, value }, String(value)));
  }
  return h('label', { className: 'st-field' }, h('span', null, label),
    h('select', { 'aria-label': name, ...(onEdit ? { value: value ?? '', onChange: (event) => onEdit(event.target.value) } : { defaultValue: value }) }, choices),
    hint && h('small', { className: 'st-hint' }, hint));
}

// 按键录入、进程选择和代码着色需要保留原生输入框、选区和输入法事件。
export function NativeField({ label, hint, create }) {
  return h('div', { className: 'st-field', ref(host) {
    if (!host) return;
    const control = create();
    host.insertBefore(control, host.firstElementChild.nextSibling);
    return () => control.remove();
  } }, h('span', null, label), hint && h('small', { className: 'st-hint' }, hint));
}
