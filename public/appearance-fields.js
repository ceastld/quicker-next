import { t } from './i18n.js';
import { element as el, icon } from './icons.js';

// v2 的同名文本参数可能是 JSON、枚举或表达式，只有这些模块使用下列格式。
const formats = new Map();
function register(format, fields) {
  for (const field of fields) formats.set('sys:' + field.toLowerCase(), format);
}
register('color', [
  'color.colorStr', 'statestorage.badgeColor', 'statestorage.badgeTextColor',
  'showtext.bgColor', 'showtext.textColor', 'custompanel.bgColor', 'custompanel.btnColor',
  'custompanel.btnBorderColor', 'custompanel.fontColor', 'webview2.defaultBgColor',
  'pdf.textColor', 'pdf.strokeColor', 'pdf.fillColor',
]);
register('argb', ['whiteboard.bgColor', 'whiteboard.penColor', 'createqrcode.darkColor', 'createqrcode.lightColor']);
register('rgb', ['searchbmp.color', 'windowoperations.borderColor']);
register('fonts', ['userinput.fontfamily', 'select.fontfamily', 'showtext.fontfamily', 'waitkeyboard.fontfamily']);
register('font', ['pdf.fontFamily', 'pinimage.fontName', 'pinimage.ocrFontName']);
register('point', ['color.location', 'pinimage.rect']);
register('relativePoint', [
  'mouse.xy', 'mouse.xyForWin', 'uiautomation.pointLocation', 'flauiautomation.pointLocation', 'quickeroperations.position',
]);
register('rect', [
  'screencapture.area', 'screencapture.preSelectArea', 'screencapturepro.preSelectArea',
  'longscreenshot.preSelectArea', 'screenrecording.area', 'screenrecordingui.area',
  'mouse.searchRect', 'searchbmp.searchRect',
]);
register('relativeRect', ['whiteboard.winPosition', 'windowoperations.area', 'showimage.winPosition']);

const colors = [
  '#FFFFFF', '#E2E8F0', '#94A3B8', '#64748B', '#334155', '#000000',
  '#FF0000', '#FFFF00', '#00FF00', '#00FFFF', '#0000FF', '#FF00FF',
  '#EF4444', '#F97316', '#EAB308', '#22C55E', '#14B8A6', '#06B6D4',
  '#0EA5E9', '#2563EB', '#4F46E5', '#9333EA', '#DB2777', '#F43F5E',
];
const fonts = [
  'Microsoft YaHei UI', 'Microsoft YaHei', 'SimSun', 'SimHei', 'Yu Gothic UI', 'Malgun Gothic',
  'Segoe UI', 'Arial', 'Times New Roman', 'Georgia', 'Consolas', 'Courier New',
];

function button(label, className, click) {
  const node = el('button', className, label);
  node.type = 'button';
  node.onclick = click;
  return node;
}

function input(label, value, type = 'text') {
  const node = el('input');
  node.type = type;
  node.autocomplete = 'off';
  node.spellcheck = false;
  node.value = value;
  node.setAttribute('aria-label', label);
  return node;
}

const hexByte = (value) => value.toString(16).padStart(2, '0').toUpperCase();
let namedColors;

// CSS 的八位颜色是 RRGGBBAA，Quicker 的则是 AARRGGBB。只在生成预览时交换顺序。
function parseColor(value, extended) {
  if (value.length > 128) return null;
  let hex = value.trim().toUpperCase();
  if (hex === 'TRANSPARENT') return { rgb: '#FFFFFF', alpha: 0 };
  if (/^[A-Z]+$/.test(hex) && hex !== 'CURRENTCOLOR') {
    // 仅借助浏览器解析颜色名称，不绘制图像。无法识别时保留输入，不生成替代色。
    namedColors ??= el('canvas').getContext?.('2d');
    if (namedColors) {
      namedColors.fillStyle = 'transparent';
      namedColors.fillStyle = hex;
      hex = namedColors.fillStyle.toUpperCase();
      if (!hex.startsWith('#')) return null;
    }
  }
  if (/^#[0-9A-F]{3,4}$/.test(hex)) hex = '#' + hex.slice(1).replace(/./g, '$&$&');
  if (/^#(?:[0-9A-F]{6}|[0-9A-F]{8})$/.test(hex)) {
    return { rgb: '#' + hex.slice(-6), alpha: hex.length === 9 ? parseInt(hex.slice(1, 3), 16) : 255 };
  }
  if (extended) {
    const text = hex.replace(/\s/g, '');
    const match = /^RGBA?\((\d+),(\d+),(\d+)(?:,(\d+|\d*\.\d+))?\);?$/.exec(text);
    if (match && (match[4] != null) === hex.startsWith('RGBA')) {
      const channels = match.slice(1, 4).map(Number);
      const opacity = Number(match[4] ?? 1);
      if (channels.every((channel) => channel <= 255) && opacity <= 1) {
        return { rgb: '#' + channels.map(hexByte).join(''), alpha: Math.trunc(255 * opacity) };
      }
    }
    const cmyk = /^CMYK(?:\(([\d,.]+)\)|:([\d,.]+));?$/.exec(text);
    if (cmyk) {
      const values = (cmyk[1] ?? cmyk[2]).split(',');
      if (values.length === 4 && values.every((v) => /^(?:\d+|\d*\.\d+)$/.test(v) && Number(v) <= 100)) {
        const [c, m, y, k] = values.map((v) => 1 - Number(v) / 100);
        return { rgb: '#' + [c, m, y].map((v) => hexByte(Math.trunc(255 * v * k))).join(''), alpha: 255 };
      }
    }
  }
  return null;
}

function swatch(color) {
  const sample = el('span', 'appearance-swatch');
  const fill = el('span');
  fill.style.backgroundColor = color.rgb + hexByte(color.alpha);
  sample.append(fill);
  return sample;
}

function colorEditor(body, { initial, format, field }, change) {
  const extended = field === 'sys:color.colorstr';
  const opaque = format === 'rgb';
  const raw = input(t('颜色值'), initial);
  raw.placeholder = opaque ? '#RRGGBB' : '#AARRGGBB';
  const row = el('div', 'appearance-row');
  const rgb = input(t('选择颜色'), '#000000', 'color');
  const sample = el('span', 'appearance-sample');
  row.append(rgb, raw, sample);
  body.append(row);

  const opacity = input(t('不透明度（0–255）'), '255', 'range');
  opacity.max = '255';
  const amount = el('output');
  if (!opaque) {
    const line = el('label', 'appearance-row');
    line.append(el('span', '', t('不透明度')), opacity, amount);
    body.append(line);
  }
  const palette = el('div', 'appearance-palette');
  body.append(el('span', '', t('常用颜色')), palette);
  for (const color of colors) {
    const tile = button('', '', () => {
      rgb.value = color;
      pick();
    });
    tile.title = color;
    tile.setAttribute('aria-label', color);
    tile.style.backgroundColor = color;
    palette.append(tile);
  }
  if (field === 'sys:windowoperations.bordercolor') {
    body.append(button(t('隐藏边框'), 'button secondary', () => {
      raw.value = 'none';
      raw.oninput();
    }));
  }

  function refresh() {
    const color = parseColor(raw.value, extended);
    rgb.value = color?.rgb ?? '#000000';
    opacity.value = opaque ? '255' : String(color?.alpha ?? 255);
    opacity.disabled = !color;
    amount.textContent = color ? opacity.value : '—';
    sample.replaceChildren(...(color ? [swatch({ rgb: color.rgb, alpha: Number(opacity.value) })] : []));
    for (const tile of palette.children) tile.setAttribute('aria-pressed', String(tile.title === color?.rgb));
  }
  function pick() {
    const alpha = Number(opacity.value);
    const includeAlpha = !opaque && (format === 'argb' || alpha !== 255 || /^#[\da-f]{8}$/i.test(initial.trim()));
    raw.value = '#' + (includeAlpha ? hexByte(alpha) : '') + rgb.value.slice(1).toUpperCase();
    raw.oninput();
  }
  rgb.oninput = opacity.oninput = pick;
  raw.oninput = () => { refresh(); change(raw.value); };
  refresh();
  return raw;
}

function fontEditor(body, { initial, format }, change) {
  const raw = input(t('字体名称'), initial);
  const sample = el('div', 'appearance-font-sample', t('字体预览') + '  Aa Bb 123');
  body.append(raw, sample);
  if (format === 'fonts') body.append(el('small', '', t('多个字体按优先顺序用英文逗号分隔。')));
  const list = el('div', 'appearance-fonts');
  body.append(el('span', '', t('常用字体')), list, el('small', '', t('预览使用浏览器可用的字体。')));
  for (const font of fonts) {
    const option = button(font, '', () => {
      const fallback = format === 'fonts' ? raw.value.indexOf(',') : -1;
      raw.value = font + (fallback < 0 ? '' : raw.value.slice(fallback));
      raw.oninput();
    });
    option.style.fontFamily = JSON.stringify(font);
    list.append(option);
  }
  function refresh() {
    const names = raw.value.split(',').map((name) => name.trim()).filter(Boolean);
    sample.style.fontFamily = names.map((name) => JSON.stringify(name)).join(',');
    for (const option of list.children) option.setAttribute('aria-pressed', String(option.textContent === names[0]));
  }
  raw.oninput = () => { refresh(); change(raw.value); };
  refresh();
  return raw;
}

function coordinateEditor(body, { initial, format, field }, change) {
  const relative = format.startsWith('relative');
  const parts = initial.split(/[,，]/).map((part) => part.trim());
  const rect = format.toLowerCase().endsWith('rect');
  const labels = rect ? [t('左边界'), t('上边界'), t('右边界'), t('下边界')] : ['X', 'Y'];
  const grid = el('div', 'appearance-axes');
  const fields = labels.map((label, index) => {
    const part = parts.length === labels.length ? parts[index] : '';
    const percent = relative && part.endsWith('%');
    const value = input(label, percent ? part.slice(0, -1) : part);
    value.oninput = refresh;
    const axis = el('div', 'appearance-row');
    const wrap = el('label');
    wrap.append(el('span', '', label), value);
    axis.append(wrap);
    let unit;
    if (relative) {
      unit = el('select');
      unit.setAttribute('aria-label', t('{0} 的单位', label));
      unit.append(new Option('px', ''), new Option('%', '%'));
      unit.value = percent ? '%' : '';
      unit.onchange = refresh;
      axis.append(unit);
    }
    grid.append(axis);
    return { value, unit };
  });
  const preview = el('output');
  preview.textContent = initial;
  const error = el('small', 'appearance-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  if (initial) body.append(el('small', '', t('原始值') + ' · ' + initial));
  body.append(grid, el('small', '', relative
    ? t('像素坐标请填写整数，百分比可用小数。') : t('像素坐标请填写整数。')), error, preview);
  function refresh() {
    const coords = fields.map(({ value, unit }) => {
      const text = value.value.trim();
      const valid = unit?.value ? /^[+-]?\d+(?:\.\d+)?$/.test(text) && Number.isFinite(Number(text))
        : /^[+-]?\d+$/.test(text) && Number(text) >= -2147483648 && Number(text) <= 2147483647;
      value.setAttribute('aria-invalid', String(!valid && text !== ''));
      return valid ? text + (unit?.value || '') : null;
    });
    // 贴图只使用前两项。普通截图、录屏允许将右边和底边的像素包含在选区内。
    const inclusive = ['sys:screencapture.area', 'sys:screencapture.preselectarea',
      'sys:screenrecording.area', 'sys:screenrecordingui.area'].includes(field);
    const invalidBounds = rect && field !== 'sys:pinimage.rect' && !coords.includes(null) && [0, 1].some((i) => {
      if (fields[i].unit?.value !== fields[i + 2].unit?.value) return false;
      const span = parseFloat(coords[i + 2]) - parseFloat(coords[i]);
      return span < 0 || (!inclusive && span === 0) || span > 2147483647;
    });
    error.hidden = !invalidBounds;
    error.textContent = invalidBounds ? t('请检查区域的左右边界和上下边界。') : '';
    const next = coords.includes(null) || invalidBounds ? null : coords.join(',');
    preview.textContent = next ?? '—';
    change(next);
  }
  return fields[0].value;
}

function showEditor({ title, label, format, field, editor, initial, apply }) {
  const modal = el('dialog', 'appearance-dialog');
  const heading = title + ' · ' + label;
  modal.setAttribute('aria-label', heading);
  const header = el('header');
  const close = button('', 'appearance-close', () => modal.close());
  close.setAttribute('aria-label', t('关闭'));
  close.append(icon('fa:Solid_Times', '', 'ui-icon'));
  header.append(el('h2', '', heading), close);
  const body = el('div', 'appearance-body');
  const footer = el('footer');
  let draft = initial;
  const submit = button(t('应用'), 'button primary', () => {
    if (submit.disabled || !modal.open) return;
    modal.close();
    apply(draft);
  });
  submit.disabled = true;
  footer.append(button(t('取消'), 'button secondary', () => modal.close()), submit);
  const focus = editor(body, { initial, format, field }, (next) => {
    draft = next;
    submit.disabled = draft === null || draft === initial;
  });
  modal.append(header, body, footer);
  modal.onkeydown = (event) => event.stopPropagation();
  modal.onclose = () => modal.remove();
  document.body.append(modal);
  modal.showModal();
  focus.focus({ preventScroll: true });
}

export function appearanceField({ runner, key, label, value, onChange }) {
  const field = (runner + '.' + key).toLowerCase();
  let format = formats.get(field);
  if (!format || typeof value !== 'string' || /[\r\n]/.test(value)) return null;

  const font = format === 'font' || format === 'fonts';
  const color = ['color', 'rgb', 'argb'].includes(format);
  const wrap = el('div', 'appearance-field');
  const raw = input(label, value);
  const open = button('', 'appearance-open', () => {
    const initial = raw.value;
    showEditor({
      title: open.title, label, format, field, initial,
      editor: font ? fontEditor : color ? colorEditor : coordinateEditor,
      apply(next) {
        if (!raw.isConnected || raw.value !== initial || raw.disabled) return;
        raw.value = next;
        refresh();
        onChange(next);
      },
    });
  });
  open.setAttribute('aria-haspopup', 'dialog');

  function refresh() {
    // 贴图和显示图片都可读取两项或四项，编辑已有值时保留原本的项数。
    if (field === 'sys:pinimage.rect') format = raw.value.split(',').length === 4 ? 'rect' : 'point';
    if (field === 'sys:showimage.winposition') format = raw.value.split(',').length === 2 ? 'relativePoint' : 'relativeRect';
    const rect = format.toLowerCase().endsWith('rect');
    open.title = font ? t('选择字体') : color ? t('选择颜色') : rect ? t('编辑区域') : t('编辑坐标');
    open.setAttribute('aria-label', open.title);
    const parsed = color && parseColor(raw.value, field === 'sys:color.colorstr');
    const glyph = font ? 'Font' : color ? 'Palette' : rect ? 'Expand' : 'Crosshairs';
    if (parsed && format === 'rgb') parsed.alpha = 255;
    open.replaceChildren(parsed ? swatch(parsed) : icon('fa:Solid_' + glyph, '', 'ui-icon'), el('span', '', open.title));
  }
  raw.oninput = () => { refresh(); onChange(raw.value, raw); };
  refresh();
  wrap.append(raw, open);
  return wrap;
}
