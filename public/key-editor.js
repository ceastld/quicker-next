import { t } from './i18n.js';
import { element as el, icon } from './icons.js';
import { field } from './model.js';
import { decodeKeys, encodeKeys, keyFromEvent, keyLabel, keyOptions, modifierKey, modifierKeys } from './key-codec.js';

const emptyKeys = () => ({ ctrlKeys: [], keys: [] });
const letters = (row) => [...row].map((c) => c.charCodeAt(0));
const mainRows = [
  [27, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 46],
  [192, ...letters('1234567890'), 189, 187, 8],
  [9, ...letters('QWERTYUIOP'), 219, 221, 220],
  [20, ...letters('ASDFGHJKL'), 186, 222, 13],
  [16, ...letters('ZXCVBNM'), 188, 190, 191, 38, 45],
  [17, 91, 18, 32, 36, 35, 37, 40, 39],
];
const layout = new Set(mainRows.flat());
const shortNames = new Map([[8, '⌫'], [20, 'Caps'], [45, 'Ins'], [46, 'Del']]);
const wide = new Set([8, 9, 13, 16, 17, 18, 20, 32, 35, 36, 91]);

function button(label, action, className = 'ke-btn', glyph, hide = false) {
  const node = el('button', className);
  node.type = 'button';
  if (glyph) node.append(icon('fa:Solid_' + glyph, '', 'ui-icon'));
  if (!hide) node.append(el('span', '', label));
  else {
    node.setAttribute('aria-label', label);
    node.title = label;
  }
  node.onclick = action;
  return node;
}

export function keyPreview(mode, raw) {
  const state = decodeKeys(mode, raw);
  if (!state) return typeof raw === 'string' ? raw : '';
  const sequence = state.keys.map(keyLabel).join(mode === 'list' ? ' / ' : ' → ');
  return [...state.ctrlKeys.map(keyLabel), sequence].filter(Boolean).join(' + ');
}

export function operationKeyData(payload) {
  return decodeKeys('sequence', { ctrlKeys: field(payload, 'ctrlKeys') ?? [], keys: field(payload, 'keys') ?? [] });
}

export function keyOperationPreview(type, payload) {
  switch (type?.toLowerCase()) {
    case 'input.keyinput': return keyPreview('sequence', operationKeyData(payload));
    case 'input.hotkey': return keyPreview('hotkey', field(payload, 'data') ?? field(payload, 'hotkey'));
    case 'input.sendkeys': return keyPreview('sendkeys', field(payload, 'data') ?? field(payload, 'keys'));
    default: return '';
  }
}

function hintFor(mode) {
  if (mode === 'list') return t('可选择多个按键，再点一次移除。留空时等待任意键。');
  if (mode === 'modifiers') return t('选择需要同时按住的修饰键。');
  if (mode === 'single') return t('选择一个按键。鼠标按键在扩展区。');
  if (mode === 'hotkey') return t('选择修饰键和一个主键。');
  return t('先选修饰键，再依次点选主键。点击上方按键可移除。');
}

// 点选只改草稿。保留独立快照，以便取消或移除新按键后恢复“未修改”状态。
export function keyDraft(mode, original) {
  const initial = decodeKeys(mode, original);
  return {
    state: initial ? structuredClone(initial) : emptyKeys(),
    known: !!initial,
    changed(state) {
      return initial ? JSON.stringify(initial) !== JSON.stringify(state) : !!(state.keys.length || state.ctrlKeys.length);
    },
    encode: (state) => encodeKeys(mode, state, initial ? original : ''),
  };
}

function keyboardDialog({ mode, label, original, insert, apply }) {
  const modal = el('dialog', 'ke-dialog');
  const onlyMods = mode === 'modifiers';
  const plain = mode === 'single' || mode === 'list';
  const draft = keyDraft(mode, original);
  let state = draft.state;
  const close = () => modal.close();
  modal.setAttribute('aria-label', label);
  modal.addEventListener('close', () => modal.remove(), { once: true });
  const header = el('header');
  header.append(icon('fa:Solid_Keyboard', '', 'ui-icon'), el('h2', '', label),
    button(t('关闭'), close, 'ke-btn', 'Times', true));
  const body = el('div', 'ke-body');
  const preview = el('div', 'ke-preview');
  const chips = el('div', 'ke-chips');
  chips.setAttribute('aria-live', 'polite');
  const clear = button(t('清空按键'), () => { state = emptyKeys(); update(); }, 'ke-btn', 'Eraser', true);
  const prompt = el('div', 'ke-hint');
  const footer = el('footer');
  const output = el('code');
  const submit = button(insert ? t('插入按键') : t('应用'), () => {
    const result = encode();
    if (result == null || submit.disabled) return;
    close();
    apply(typeof original === 'object' ? state : result);
  }, 'button primary');
  footer.append(output, button(t('取消'), close, 'button secondary'), submit);
  const encode = () => draft.encode(state);
  const allKeys = new Map();
  function update() {
    const selected = new Set([...state.ctrlKeys, ...state.keys]);
    for (const [vk, node] of allKeys) node.setAttribute('aria-pressed', String(selected.has(vk)));
    const tokens = [];
    for (const group of ['ctrlKeys', 'keys']) {
      const entries = state[group];
      for (let i = 0; i < entries.length; i++) {
        const name = keyLabel(entries[i]);
        if (tokens.length) tokens.push(el('span', '', i && group === 'keys' ? (mode === 'list' ? '/' : '→') : '+'));
        const chip = button(name, () => {
          entries.splice(i, 1);
          update();
        }, 'ke-chip');
        chip.setAttribute('aria-label', t('移除 {0}', name));
        chip.title = t('移除 {0}', name);
        tokens.push(chip);
      }
    }
    chips.replaceChildren(...tokens);
    if (!selected.size) chips.append(el('span', 'ke-empty', t('请选择按键')));
    clear.disabled = !selected.size;
    const result = encode();
    submit.disabled = result === null || !draft.changed(state) || (!selected.size && insert);
    output.textContent = result === null ? t('请再选择一个主键')
      : mode === 'sequence' ? keyPreview(mode, state) : result;
    output.title = result ?? '';
    prompt.textContent = !draft.known ? t('当前内容为自定义格式，应用后将替换原值。') : hintFor(mode);
  }

  function choose(vk) {
    if (!plain && modifierKey(vk)) {
      const family = modifierKey(vk);
      const index = state.ctrlKeys.findIndex((key) => modifierKey(key) === family);
      if (index === -1) state.ctrlKeys.push(vk);
      else if (state.ctrlKeys[index] === vk) state.ctrlKeys.splice(index, 1);
      else state.ctrlKeys[index] = vk;
    } else if (mode === 'list') {
      if (state.keys.includes(vk)) state.keys.splice(state.keys.indexOf(vk), 1);
      else state.keys.push(vk);
    } else if (mode === 'single' || mode === 'hotkey') state.keys = [vk];
    else state.keys.push(vk);
    update();
  }

  // 仅在明确点击录入且按钮持有焦点时处理一次按键，不注册 document/window 键盘监听。
  let armed = false;
  const record = button(t('录入按键'), () => arm(!armed), 'ke-btn ke-record', 'Keyboard');
  function arm(next) {
    armed = next;
    record.setAttribute('aria-pressed', String(next));
    record.lastChild.textContent = next ? t('等待按键…') : t('录入按键');
    if (next) record.focus();
    prompt.textContent = next ? t('按下组合键以替换当前选择。Esc 取消录入，系统占用的键可在下方点选。') : hintFor(mode);
  }
  record.onblur = () => { if (armed) arm(false); };
  record.onkeydown = (event) => {
    if (!armed || event.isComposing) return;
    if (event.key === 'Tab') { arm(false); return; }
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') { arm(false); return; }
    if (event.repeat || ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].includes(event.key)) return;
    const next = keyFromEvent(event);
    arm(false);
    if (plain && next) next.ctrlKeys = [];
    if (!next || encodeKeys(mode, next) == null) {
      prompt.textContent = t('当前格式无法表示这个按键，请从下方选择。');
      return;
    }
    state = next;
    update();
  };
  preview.append(chips, clear);
  if (!onlyMods) preview.append(record);
  body.append(preview, prompt);

  function available(vk) {
    if (onlyMods) return modifierKeys.includes(vk);
    if (!plain && modifierKey(vk)) {
      return mode === 'sequence' || (modifierKeys.includes(vk) && !(mode === 'sendkeys' && vk === 91));
    }
    return encodeKeys(mode, { ctrlKeys: [], keys: [vk] }) !== null;
  }
  function keyButton(vk, compact) {
    const label = keyLabel(vk);
    const node = button(compact && shortNames.has(vk) ? shortNames.get(vk) : label, () => choose(vk), 'ke-key');
    node.setAttribute('aria-label', label);
    node.title = vk < 0 ? label : label + ' · ' + t('键码 {0}', vk);
    if (compact && wide.has(vk)) node.classList.add(vk === 32 ? 'ke-space' : 'ke-wide');
    if (!available(vk)) node.disabled = true;
    allKeys.set(vk, node);
    return node;
  }
  const board = el('div', 'ke-board');
  for (const keys of onlyMods ? [modifierKeys] : mainRows) {
    const strip = el('div', 'ke-row');
    strip.append(...keys.map((vk) => keyButton(vk, true)));
    board.append(strip);
  }
  body.append(board);
  if (onlyMods) modal.classList.add('ke-modifiers');
  else {
    const tools = el('div', 'ke-more');
    const search = el('input');
    search.type = 'search';
    search.placeholder = t('搜索按键或键码');
    search.setAttribute('aria-label', search.placeholder);
    const extra = el('div', 'ke-extra');
    let expanded = false;
    const expand = button(t('扩展按键'), () => { expanded = !expanded; search.value = ''; filter(); }, 'ke-btn', 'ChevronDown');
    const extras = keyOptions.filter(({ vk }) => !layout.has(vk) && available(vk));
    extra.append(...extras.map(({ vk }) => keyButton(vk, false)));
    const noResult = el('p', 'ke-hint', t('没有匹配的按键'));
    function filter() {
      const term = search.value.trim().toLowerCase();
      const matches = (vk) => !term || keyLabel(vk).toLowerCase().includes(term) || String(vk) === term;
      let found = false;
      for (const [vk, node] of allKeys) {
        const match = matches(vk) && !node.disabled;
        found ||= match;
        if (layout.has(vk)) node.classList.toggle('ke-dim', !match);
        else node.hidden = !match;
      }
      noResult.hidden = found;
      extra.hidden = !(expanded || term) || !extras.some(({ vk }) => matches(vk));
      expand.setAttribute('aria-expanded', String(!extra.hidden));
    }
    search.oninput = filter;
    search.onkeydown = (event) => {
      if (event.key === 'Escape' && search.value) {
        event.preventDefault();
        search.value = '';
        filter();
      }
    };
    tools.append(expand, search);
    body.append(tools, extra, noResult);
    filter();
  }
  modal.append(header, body, footer);
  update();
  document.body.append(modal);
  modal.showModal();
  (onlyMods ? board.querySelector('button') : record).focus({ preventScroll: true });
}

export function keyEditor({ label, mode, value, onChange }) {
  const root = el('div', 'key-field');
  const send = mode === 'sendkeys';
  const structured = typeof value === 'object';
  const raw = el('textarea');
  raw.setAttribute('aria-label', label);
  raw.spellcheck = false;
  raw.rows = 2;
  raw.value = structured ? '' : value;
  raw.hidden = !send && !!decodeKeys(mode, value);
  if (send) raw.setSelectionRange(raw.value.length, raw.value.length);
  const bar = el('div', 'ke-bar');
  function open(insert) {
    const start = raw.selectionStart;
    const end = raw.selectionEnd;
    const original = insert ? '' : value;
    keyboardDialog({ mode, label, original, insert, apply(result) {
      if (!root.isConnected) return;
      if (insert) {
        raw.setRangeText(result, start, end, 'end');
        result = raw.value;
      } else if (!structured) raw.value = result;
      value = result;
      refresh();
      if (insert) {
        raw.focus();
        onChange(result, raw);
      } else onChange(result);
    } });
  }
  const trigger = button('', () => open(false), 'ke-trigger', 'Keyboard');
  trigger.setAttribute('aria-haspopup', 'dialog');
  function refresh() {
    const text = keyPreview(mode, value);
    trigger.lastChild.textContent = text || t('选择按键');
    trigger.title = label + ' · ' + (text || t('选择按键'));
    trigger.setAttribute('aria-label', trigger.title);
    trigger.classList.toggle('ke-has-value', !!text);
    trigger.hidden = send && !decodeKeys(mode, value);
  }
  raw.oninput = () => {
    value = raw.value;
    refresh();
    onChange(value, raw);
  };
  bar.append(trigger);
  if (send) {
    const insert = button(t('插入按键'), () => open(true), 'ke-insert', 'Plus');
    insert.title = t('在光标处插入或替换选中的文本');
    bar.append(insert);
  } else if (!structured) {
    const code = button(t('手动填写'), () => {
      raw.hidden = !raw.hidden;
      code.setAttribute('aria-expanded', String(!raw.hidden));
      if (!raw.hidden) raw.focus();
    }, 'ke-code', 'Code', true);
    code.setAttribute('aria-expanded', String(!raw.hidden));
    bar.append(code);
  }
  refresh();
  root.append(bar, raw);
  return root;
}
