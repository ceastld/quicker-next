import { readJson } from './studio-model.js';

// 桌面 KeySelectTool 用 WinForms Keys 名称和 SendKeys 语法。两种格式不能互换。
// 每行依次是虚拟键码、Keys 名、显示名、SendKeys 文本、浏览器 code。
const range = (count, row) => Array.from({ length: count }, (_, index) => row(index));
const wheel = -1; // 仅等待按键接受 wheel，它没有对应的键盘 VK。
const rows = [
  ...range(26, (i) => {
    const letter = String.fromCharCode(65 + i);
    return [65 + i, letter, letter, letter.toLowerCase(), 'Key' + letter];
  }),
  ...range(10, (i) => [48 + i, 'D' + i, String(i), String(i), 'Digit' + i]),
  ...range(24, (i) => [112 + i, 'F' + (i + 1), null, i < 16 ? '{F' + (i + 1) + '}' : null]),
  [13, 'Enter', null, '{ENTER}'], [27, 'Escape', 'Esc', '{ESC}'], [9, 'Tab', null, '{TAB}'],
  [32, 'Space', null, ' '], [8, 'Back', 'Backspace', '{BS}', 'Backspace'],
  [45, 'Insert', null, '{INSERT}'], [46, 'Delete', null, '{DEL}'],
  [36, 'Home', null, '{HOME}'], [35, 'End', null, '{END}'],
  [33, 'PageUp', 'Page Up', '{PGUP}'], [34, 'PageDown', 'Page Down', '{PGDN}'],
  [37, 'Left', '←', '{LEFT}', 'ArrowLeft'], [38, 'Up', '↑', '{UP}', 'ArrowUp'],
  [39, 'Right', '→', '{RIGHT}', 'ArrowRight'], [40, 'Down', '↓', '{DOWN}', 'ArrowDown'],
  [20, 'CapsLock', null, '{CAPSLOCK}'], [144, 'NumLock', null, '{NUMLOCK}'],
  [145, 'Scroll', 'Scroll Lock', '{SCROLLLOCK}', 'ScrollLock'],
  [44, 'PrintScreen', 'Print Screen', '{PRTSC}'], [19, 'Pause'], [3, 'Cancel', 'Break', '{BREAK}'],
  [47, 'Help', null, '{HELP}'], [93, 'Apps', 'Menu', null, 'ContextMenu'], [12, 'Clear'],
  [186, 'OemSemicolon', ';', ';', 'Semicolon'], [187, 'Oemplus', '=', '=', 'Equal'],
  [188, 'Oemcomma', ',', ',', 'Comma'], [189, 'OemMinus', '-', '-', 'Minus'],
  [190, 'OemPeriod', '.', '.', 'Period'], [191, 'OemQuestion', '/', '/', 'Slash'],
  [192, 'Oemtilde', '`', '`', 'Backquote'], [219, 'OemOpenBrackets', '[', '[', 'BracketLeft'],
  [220, 'OemPipe', '\\', '\\', 'Backslash'], [221, 'OemCloseBrackets', ']', ']', 'BracketRight'],
  [222, 'OemQuotes', "'", "'", 'Quote'],
  ...range(10, (i) => [96 + i, 'NumPad' + i, 'Num ' + i, null, 'Numpad' + i]),
  [106, 'Multiply', 'Num *', '{MULTIPLY}', 'NumpadMultiply'],
  [107, 'Add', 'Num +', '{ADD}', 'NumpadAdd'], [109, 'Subtract', 'Num -', '{SUBTRACT}', 'NumpadSubtract'],
  [110, 'Decimal', 'Num .', null, 'NumpadDecimal'], [111, 'Divide', 'Num /', '{DIVIDE}', 'NumpadDivide'],
  [284, '284', 'Num Enter', null, 'NumpadEnter'],
  [17, 'ControlKey', 'Ctrl'], [16, 'ShiftKey', 'Shift'], [18, 'Menu', 'Alt'], [91, 'LWin', 'Win'],
  [162, 'LControlKey', 'LCtrl'], [163, 'RControlKey', 'RCtrl'], [160, 'LShiftKey', 'LShift'],
  [161, 'RShiftKey', 'RShift'], [164, 'LMenu', 'LAlt'], [165, 'RMenu', 'RAlt'], [92, 'RWin'],
  [166, 'BrowserBack'], [167, 'BrowserForward'], [168, 'BrowserRefresh'], [169, 'BrowserStop'],
  [170, 'BrowserSearch'], [171, 'BrowserFavorites'], [172, 'BrowserHome'],
  [173, 'VolumeMute', 'Mute', null, 'AudioVolumeMute'], [174, 'VolumeDown', 'Vol −', null, 'AudioVolumeDown'],
  [175, 'VolumeUp', 'Vol +', null, 'AudioVolumeUp'], [176, 'MediaNextTrack', null, null, 'MediaTrackNext'],
  [177, 'MediaPreviousTrack', null, null, 'MediaTrackPrevious'], [178, 'MediaStop'], [179, 'MediaPlayPause'],
  [1, 'LButton'], [2, 'RButton'], [4, 'MButton'], [5, 'XButton1'], [6, 'XButton2'], [wheel, 'wheel', 'Wheel'],
];

export const keyOptions = rows.map(([vk, name, label]) => ({ vk, label: label ?? name }));
export const modifierKeys = [17, 16, 18, 91];
const labels = new Map(keyOptions.map(({ vk, label }) => [vk, label]));
const names = new Map(rows.map(([vk, name]) => [vk, name]));
const codes = new Map(rows.map(([vk, name, , , code]) => [code ?? name, vk]));
const winKeys = new Map(rows.map(([vk, name]) => [name.toLowerCase(), vk]));
const sendText = new Map(rows.filter((row) => row[3]).map(([vk, , , text]) => [vk, text]));
const sendCodes = new Map([...sendText].map(([vk, text]) => [text, vk]));

export function keyLabel(vk) {
  return labels.get(vk) ?? 'VK ' + vk;
}

const modifiers = new Map([
  [17, 17], [162, 17], [163, 17], [16, 16], [160, 16], [161, 16],
  [18, 18], [164, 18], [165, 18], [91, 91], [92, 91],
]);
export function modifierKey(vk) {
  return modifiers.get(vk) ?? null;
}

function isKeyboard(vk) {
  return names.has(vk) && (vk >= 8 || vk === 3);
}

// 只转换调用者传入的单次事件。浏览器把主回车和小键盘回车都报告成 13。
export function keyFromEvent(event) {
  if (!event || event.isComposing || event.repeat || event.keyCode === 229 || event.key === 'Process') return null;
  const oldCode = event.keyCode || event.which;
  const vk = event.code === 'NumpadEnter' || (event.key === 'Enter' && event.location === 3)
    ? 284 : oldCode || codes.get(event.code) || codes.get(event.key) || sendCodes.get(event.key?.toLowerCase());
  if (!isKeyboard(vk) || modifierKey(vk)) return null;
  const flags = [event.ctrlKey, event.shiftKey, event.altKey, event.metaKey];
  return { ctrlKeys: modifierKeys.filter((_, i) => flags[i]), keys: [vk] };
}

// KeyInputStepData 使用 PascalCase，独立 Input.KeyInput 也可能来自 camelCase 的操作对象。
function sequenceSource(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try { value = readJson(value); } catch { return null; }
  }
  if (!value || Array.isArray(value) || typeof value !== 'object') return null;
  const fields = Object.keys(value);
  const ctrl = fields.filter((name) => name.toLowerCase() === 'ctrlkeys');
  const keys = fields.filter((name) => name.toLowerCase() === 'keys');
  if (ctrl.length > 1 || keys.length > 1 || (!ctrl.length && !keys.length)) return null;
  const camel = /^[a-z]/.test(ctrl[0] ?? keys[0]);
  return {
    value,
    ctrlField: ctrl[0] ?? (camel ? 'ctrlKeys' : 'CtrlKeys'),
    keysField: keys[0] ?? (camel ? 'keys' : 'Keys'),
  };
}

const aliases = new Map([
  ['return', 13], ['capital', 20], ['prior', 33], ['next', 34], ['snapshot', 44],
  ['oem1', 186], ['oem2', 191], ['oem3', 192], ['oem4', 219], ['oem5', 220], ['oem6', 221], ['oem7', 222],
]);

function parseName(text) {
  const name = text.trim().toLowerCase();
  // KeyboardHelper.KeyFromValueOrName 先识别整数，数字行的 1 必须写 D1。
  if (/^(?:\d+|0x[\da-f]+)$/.test(name)) return Number(name);
  return winKeys.get(name) ?? aliases.get(name);
}

const modifierNames = new Map([['ctrl', 17], ['control', 17], ['shift', 16], ['alt', 18], ['win', 91]]);
const bits = new Map([[17, 2], [16, 4], [18, 1], [91, 8]]);
const symbols = new Map([[17, '^'], [16, '+'], [18, '%']]);

// 仅解释能由一组公共修饰键和按键序列完整表示的 SendKeys。
// 混合快捷键、重复次数、嵌套或任意文本继续交给原文编辑器，避免丢失语义。
function parseSendKeys(text) {
  const prefix = text.match(/^[+^%]*/)[0];
  if (new Set(prefix).size !== prefix.length) return null;
  const ctrlKeys = modifierKeys.filter((vk) => symbols.has(vk) && prefix.includes(symbols.get(vk)));
  const body = text.slice(prefix.length);
  const grouped = body.startsWith('(') && body.endsWith(')');
  const tokens = (grouped ? body.slice(1, -1) : body).match(/\{[^{}]*\}|./gs) ?? [];
  if (!tokens.length || (prefix && !grouped && tokens.length > 1)) return null;
  const keys = tokens.map((token) => sendCodes.get(token.startsWith('{') ? token.toUpperCase() : token));
  return keys.every(isKeyboard) ? { ctrlKeys, keys } : null;
}

const modes = new Set(['sequence', 'single', 'list', 'modifiers', 'hotkey', 'sendkeys']);

export function decodeKeys(mode, raw) {
  if (!modes.has(mode)) return null;
  if (raw == null || raw === '') return { ctrlKeys: [], keys: [] };
  if (mode === 'sequence') {
    const source = sequenceSource(raw);
    if (!source) return null;
    const { value, ctrlField, keysField } = source;
    const ctrlKeys = Object.hasOwn(value, ctrlField) ? value[ctrlField] : [];
    const keys = Object.hasOwn(value, keysField) ? value[keysField] : [];
    if (!Array.isArray(ctrlKeys) || !ctrlKeys.every(modifierKey) || !Array.isArray(keys) || !keys.every(isKeyboard)) return null;
    return { ctrlKeys: [...ctrlKeys], keys: [...keys] };
  }
  if ((mode === 'single' || mode === 'list') && Number.isInteger(raw)) raw = String(raw);
  if (typeof raw !== 'string') return null;
  if (mode === 'sendkeys') return parseSendKeys(raw);
  if (mode === 'hotkey') {
    const match = /^\s*(\d+)\s*\|\s*(\d+)\s*$/.exec(raw);
    if (!match) return null;
    const mask = Number(match[1]);
    const vk = Number(match[2]);
    if (!mask && !vk) return { ctrlKeys: [], keys: [] };
    if (mask > 15 || !isKeyboard(vk)) return null;
    return { ctrlKeys: modifierKeys.filter((key) => (bits.get(key) & mask) !== 0), keys: [vk] };
  }
  const parts = raw.split(/[,，]/);
  if (mode === 'modifiers') {
    const ctrlKeys = parts.map((part) => modifierNames.get(part.trim().toLowerCase()));
    return ctrlKeys.every(modifierKey) && new Set(ctrlKeys).size === ctrlKeys.length ? { ctrlKeys, keys: [] } : null;
  }
  const keys = parts.map(parseName);
  if (mode === 'single' && (keys.length !== 1 || keys[0] === wheel)) return null;
  return keys.every((vk) => names.has(vk)) ? { ctrlKeys: [], keys } : null;
}

function equalKeys(a, b) {
  return a.length === b.length && a.every((vk, index) => vk === b[index]);
}

// 返回 null 表示无法无损表示；传入原值后不会把无法解析的自定义表达式当成空值覆盖。
export function encodeKeys(mode, state, original = '') {
  const { ctrlKeys = [], keys = [] } = state ?? {};
  if (!state || !modes.has(mode) || (!state.ctrlKeys && !state.keys)) return null;
  if (!Array.isArray(ctrlKeys) || !ctrlKeys.every(modifierKey) || !Array.isArray(keys) || !keys.every((vk) => names.has(vk))) return null;
  if (original != null && original !== '') {
    const old = decodeKeys(mode, original);
    if (!old) return null;
    if (equalKeys(ctrlKeys, old.ctrlKeys) && equalKeys(keys, old.keys)) {
      return typeof original === 'object' ? JSON.stringify(original) : String(original);
    }
  }
  if (mode === 'sequence') {
    if (!keys.every(isKeyboard)) return null;
    const { value, ctrlField = 'CtrlKeys', keysField = 'Keys' } = sequenceSource(original) ?? {};
    return JSON.stringify({ ...value, [ctrlField]: ctrlKeys, [keysField]: keys });
  }
  if (!ctrlKeys.length && !keys.length) return '';
  if (mode === 'single' || mode === 'list') {
    if (ctrlKeys.length || (mode === 'single' && (keys.length !== 1 || keys[0] === wheel))) return null;
    return keys.map((vk) => names.get(vk)).join(',');
  }
  if (ctrlKeys.some((vk) => !modifierKeys.includes(vk)) || new Set(ctrlKeys).size !== ctrlKeys.length) return null;
  if (mode === 'modifiers') return keys.length ? null : ctrlKeys.map((vk) => keyLabel(vk).toLowerCase()).join(',');
  if (!keys.length || !keys.every(isKeyboard)) return null;
  if (mode === 'hotkey') {
    const mask = ctrlKeys.reduce((sum, vk) => sum | bits.get(vk), 0);
    return keys.length === 1 ? mask + '|' + keys[0] : null;
  }
  if (ctrlKeys.includes(91) || !keys.every((vk) => sendText.has(vk))) return null;
  const prefix = modifierKeys.filter((vk) => ctrlKeys.includes(vk)).map((vk) => symbols.get(vk)).join('');
  const body = keys.map((vk) => sendText.get(vk)).join('');
  return prefix && keys.length > 1 ? prefix + '(' + body + ')' : prefix + body;
}
