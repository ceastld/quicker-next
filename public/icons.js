const iconNamespace = 'http://www.w3.org/2000/svg';
const imageHosts = new Set(['files.getquicker.net', 'api.iconify.design', 'img.icons8.com']);
let glyphs = {};
let vectors = {};
let resources = new Map();

export const element = (tag, name, text) => {
  const node = document.createElement(tag);
  if (name) node.className = name;
  if (text !== undefined) node.textContent = text;
  return node;
};

export async function loadIconAssets() {
  const load = async (name, fallback) => {
    try {
      const response = await fetch('/assets/' + name);
      return response.ok ? await response.json() : fallback;
    } catch {
      return fallback;
    }
  };
  const [fa, qk, res] = await Promise.all([
    load('fa-glyphs.json', {}), load('qk-icons.json', { icons: {} }), load('resource-icons.json', []),
  ]);
  glyphs = fa;
  vectors = qk.icons;
  resources = new Map(res.map((path) => [path.toLowerCase(), path]));
  for (const [alias, target] of [['enum', 'list'], ['form', 'file'], ['formfordict', 'file']]) {
    resources.set('var/' + alias + '.png', resources.get('var/' + target + '.png'));
  }
}

export function iconChoices() {
  const entries = new Map();
  for (const [name, [unicode, style]] of Object.entries(glyphs)) {
    const id = style + unicode;
    if (!entries.has(id)) entries.set(id, 'fa:' + style + '_' + name);
  }
  return [...entries.values(), ...Object.keys(vectors).map((name) => 'qk:' + name),
    ...new Set(Array.from(resources.values(), (name) => 'res:' + name))];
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
  const resource = value.replace(/^res:/i, '').replaceAll('\\', '/').replace(/^\/+/, '').toLowerCase();
  const path = resources.get(resource);
  return path ? '/assets/' + path : '';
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

function vector(value) {
  const match = /^qk:([a-z][a-z0-9_.]*)(?::(#[a-f0-9]+))?$/i.exec(value);
  if (!match || !Object.hasOwn(vectors, match[1])) return null;
  const entry = vectors[match[1]];
  const svg = document.createElementNS(iconNamespace, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + entry.width + ' ' + entry.height);
  svg.setAttribute('fill', colorValue(match[2] ?? '') || 'currentColor');
  const path = document.createElementNS(iconNamespace, 'path');
  path.setAttribute('d', entry.path);
  svg.append(path);
  if (entry.text) {
    const label = document.createElementNS(iconNamespace, 'text');
    label.setAttribute('x', String(entry.width / 2));
    label.setAttribute('y', String(entry.height / 2));
    label.setAttribute('font-size', String(entry.fontSize ?? 9));
    label.setAttribute('text-anchor', 'middle');
    label.setAttribute('dominant-baseline', 'central');
    label.textContent = entry.text;
    svg.append(label);
  }
  return svg;
}

export function icon(spec, fallback = '', className = '') {
  const frame = element('span', ('icon-frame ' + className).trim());
  frame.setAttribute('aria-hidden', 'true');
  const substitute = () => frame.replaceChildren(glyph(fallback) ?? element('span', 'fallback-glyph', '◆'));
  const value = typeof spec === 'string' ? spec.trim() : '';
  const picture = value && (glyph(value) ?? vector(value));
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
