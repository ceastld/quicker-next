import { t } from './i18n.js';
import { element as el, icon } from './icons.js';
import { syntaxEditor } from './syntax.js';
import { trackField } from './editor-guards.js';

export function parameterLayout(text, language = 'auto') {
  const lines = text.split(/\r\n?|\n/).length;
  const script = language !== 'auto';
  const wide = script || /^\$[=$]/.test(text) || lines > 1 || text.length > 80;
  // 不支持 field-sizing 的浏览器也按逻辑行数提供足够的初始高度。
  const rows = Math.min(20, Math.max(script ? 8 : 2, lines, Math.ceil(text.length / 90)));
  return { wide, lines, rows };
}

function action(label, glyph, onClick, caption = false) {
  const button = el('button', 'parameter-action');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(icon('fa:Solid_' + glyph, '', 'ui-icon'));
  if (caption) button.append(el('span', 'parameter-caption', label));
  button.onclick = onClick;
  return button;
}

function codeField(input, language, scope, heading, expanded) {
  const minimum = input.rows;
  const tools = el('div', 'parameter-tools');
  const info = el('span', 'parameter-lines');
  const wrap = action(t('自动换行'), 'LevelDownAlt', null, true);
  let clearStatus;
  const copy = action(t('复制代码'), 'Copy', async () => {
    try {
      await navigator.clipboard.writeText(input.value);
      info.textContent = t('已复制');
    } catch {
      info.textContent = t('复制失败');
    }
    clearTimeout(clearStatus);
    clearStatus = setTimeout(() => { if (info.isConnected) update(); }, 1800);
  });
  tools.append(info, wrap, copy);
  if (!expanded) {
    const label = input.getAttribute('aria-label');
    const enlarge = action(t('放大编辑'), 'ExpandAlt', () => {
      showParameterCode({ label, text: input.value, language, scope, source: input });
    }, true);
    enlarge.setAttribute('aria-haspopup', 'dialog');
    tools.append(enlarge);
  }
  heading.append(tools);
  function update() {
    const { wide, lines, rows } = parameterLayout(input.value, language);
    tools.hidden = !expanded && !wide;
    if (!tools.hidden) info.textContent = t('{0} 行', lines);
    if (!expanded) {
      heading.parentElement.classList.toggle('st-wide-param', wide);
      const height = wide ? rows : minimum;
      if (input.rows !== height) input.rows = height;
    }
  }
  input.addEventListener('input', update);
  update();
  return syntaxEditor(input, language, scope, wrap);
}

export function parameterEditor(input, language, scope, heading) {
  if (language !== 'auto') {
    input.wrap = 'off';
    input.classList.add('parameter-script');
  }
  return codeField(input, language, scope, heading, false);
}

// 大窗使用独立草稿。仅在确定且内容变更时通知原输入框，避免浏览时改写换行符或创建撤销记录。
export function showParameterCode({ label, text, language, scope, source }) {
  const modal = el('dialog', 'parameter-view');
  modal.setAttribute('aria-label', label);
  const header = el('header');
  header.append(el('h2', '', label));
  const editor = el('textarea');
  editor.setAttribute('aria-label', label);
  editor.readOnly = !source;
  editor.spellcheck = false;
  editor.value = text;
  editor.wrap = source?.wrap || 'soft';
  const initial = editor.value;
  const field = codeField(editor, language, scope, header, true);
  function dismiss() {
    if (editor.value === initial || window.confirm(t('放弃本次参数修改？'))) modal.close();
  }
  header.append(action(t('关闭'), 'Times', dismiss));
  modal.append(header, field);
  if (source) {
    const footer = el('footer');
    const cancel = el('button', 'button secondary', t('取消'));
    cancel.onclick = () => modal.close();
    const done = el('button', 'button primary', t('确定'));
    done.onclick = () => {
      modal.close();
      source.focus({ preventScroll: true });
      if (!source.isConnected || editor.value === initial) return;
      // 用浏览器的文本替换保留原输入框的撤销栈。不支持该命令时退回原生 input 事件。
      source.select();
      if (!document.execCommand?.('insertText', false, editor.value)) {
        source.value = editor.value;
        source.dispatchEvent(new Event('input', { bubbles: true }));
      }
      source.setSelectionRange(editor.selectionStart, editor.selectionEnd);
    };
    footer.append(cancel, done);
    modal.append(footer);
    trackField(editor);
  }
  modal.oncancel = (event) => {
    event.preventDefault();
    dismiss();
  };
  modal.onclose = () => modal.remove();
  document.body.append(modal);
  modal.showModal();
  editor.focus({ preventScroll: true });
  if (source) editor.setSelectionRange(source.selectionStart, source.selectionEnd);
}
