import { asset } from './assets.js';
const imageHosts = new Set(['files.getquicker.net', 'api.iconify.design', 'img.icons8.com']);
let glyphs = {};

// 只映射图标标识。导入、编辑和导出始终沿用文档中的原始值。
const stepIcons = {
  clipboard: 'Clipboard', clipboard_change: 'Paste', clock: 'Clock', common_step: 'PuzzlePiece',
  file: 'File', get_selected: 'ArrowPointer', group: 'ObjectGroup', if: 'CodeBranch', image: 'Image',
  keyboard: 'Keyboard', message: 'Message', mouse: 'ComputerMouse', msgbox: 'CircleInfo', note: 'NoteSticky',
  qrcode: 'QRCode', repeat: 'Repeat', run: 'Play', stop: 'Stop', url: 'Link',
};
const variableIcons = {
  Any: 'Cubes', Any1: 'Cubes', Boolean: 'ToggleOn', DateTime: 'Calendar', Dict: 'Book', File: 'File',
  Image: 'Image', Integer: 'Hashtag', Keyboard: 'Keyboard', List: 'List', Mouse: 'ComputerMouse',
  Number: 'Hashtag', Object: 'Cube', Table: 'Table', Text: 'Font', Enum: 'List', Form: 'File', FormForDict: 'File',
};
const aliases = new Map();
function alias(id, name) {
  aliases.set(id.toLowerCase(), { id, spec: 'fa:Solid_' + name });
}
for (const [type, name] of Object.entries(stepIcons)) alias('res:Steps/' + type + '.png', name);
for (const [type, name] of Object.entries(variableIcons)) {
  alias('res:Var/' + type.toLowerCase() + '.png', name);
  alias('qk:Var.' + type, name);
}
alias('qk:Layout.SidebarLeft', 'TableColumns');
alias('qk:Layout.SidebarRight', 'TableColumns');

export const element = (tag, name, text) => {
  const node = document.createElement(tag);
  if (name) node.className = name;
  if (text !== undefined) node.textContent = text;
  return node;
};

export async function loadIconAssets() {
  try {
    const response = await fetch(asset('fa-glyphs.json'));
    glyphs = response.ok ? await response.json() : {};
  } catch {
    glyphs = {};
  }
}

export function iconChoices() {
  const entries = new Map();
  for (const [name, [unicode, style]] of Object.entries(glyphs)) {
    const id = style + unicode;
    if (!entries.has(id)) entries.set(id, 'fa:' + style + '_' + name);
  }
  return [...entries.values(), ...Array.from(aliases.values(), ({ id }) => id)];
}

function colorValue(hex) {
  if (/^#[a-f0-9]{8}$/i.test(hex)) return '#' + hex.slice(3) + hex.slice(1, 3);
  return /^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(hex) ? hex : '';
}

export function imageSrc(value) {
  if (/^data:image\/(?:png|jpeg|gif|webp);base64,[a-zA-Z0-9+/=]+$/i.test(value) && value.length < 512_000) {
    return value;
  }
  const match = /^iconify:([a-z0-9-]+)[:/]([a-z0-9-]+)(?::(#[a-f0-9]+))?$/i.exec(value);
  if (match) {
    return 'https://api.iconify.design/' + match[1].toLowerCase() + '/' + match[2].toLowerCase() + '.svg'
      + (match[3] ? '?color=' + encodeURIComponent(colorValue(match[3])) : '');
  }
  const normalized = value.replace(/^url:/i, '');
  if (/^(https?:)?\/\//i.test(normalized)) {
    try {
      const url = new URL(normalized.startsWith('//') ? 'https:' + normalized : normalized);
      if (!imageHosts.has(url.hostname) || url.username || url.password || url.port) return '';
      url.protocol = 'https:';
      return url.href;
    } catch {
      return '';
    }
  }
  return '';
}

function glyph(value) {
  const match = /^fa:(?:(solid|regular|light|brands?|duotone)[_/-])?([\w-]+)(?::(#[a-f0-9]+))?$/i.exec(value);
  if (!match) return null;
  const key = match[2].toLowerCase().replace(/[^a-z0-9]/g, '');
  const entry = Object.hasOwn(glyphs, key) ? glyphs[key] : null;
  if (!entry) return null;
  const [code, ...styles] = entry;
  const requested = match[1]?.toLowerCase().replace(/^brand$/, 'brands');
  const style = styles.includes(requested) ? requested
    : requested === 'light' && styles.includes('regular') ? 'regular' : styles.includes('solid') ? 'solid' : styles[0];
  const node = element('span', 'icon-glyph icon-' + style, String.fromCodePoint(code));
  node.style.color = colorValue(match[3] ?? '');
  return node;
}

function desktopGlyph(value) {
  const normalized = value.replaceAll('\\', '/').replace(/^(?:res:)?\/*/i, '').toLowerCase();
  const key = normalized.startsWith('qk:') ? normalized : 'res:' + normalized;
  const color = key.match(/:#[a-f0-9]+$/)?.[0] ?? '';
  const spec = aliases.get(key.slice(0, key.length - color.length))?.spec;
  return spec ? glyph(spec + color) : null;
}

export function icon(spec, fallback = '', className = '', frame = element('span', ('icon-frame ' + className).trim())) {
  frame.setAttribute('aria-hidden', 'true');
  const substitute = () => frame.replaceChildren(glyph(fallback) ?? element('span', 'fallback-glyph', '◆'));
  const value = typeof spec === 'string' ? spec.trim() : '';
  const picture = value && (glyph(value) ?? desktopGlyph(value));
  if (picture) {
    frame.append(picture);
    return frame;
  }
  const source = imageSrc(value);
  if (!source) {
    substitute();
    return frame;
  }
  const img = element('img');
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error', substitute, { once: true });
  img.src = source;
  frame.append(img);
  return frame;
}
