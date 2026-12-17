import { createCipheriv, createDecipheriv, createHash, createHmac } from 'node:crypto';

export function textCounter(get) {
  const text = get('content');
  let line = Number(Boolean(text)), visableChar = 0, cnChar = 0;
  for (const ch of text) {
    if (ch === '\n') line++;
    if (!/[\s\p{Cc}\p{Cf}]/u.test(ch)) visableChar += ch.length;
    if (/\p{Script=Han}/u.test(ch)) cnChar++;
  }
  return { line, char: text.length, visableChar, cnChar };
}

export function charInfo(get) {
  const unicodeNum = get('char').codePointAt(0);
  if (unicodeNum == null) throw new Error('请输入字符');
  return { unicodeNum, unicodeHex: unicodeNum.toString(16).toUpperCase() };
}

function baseConversion(get) {
  let input = get('srcNumberStr').trim();
  const sign = input.startsWith('-') ? -1n : 1n;
  input = input.replace(/^[+-]/, '');
  const base = get('srcBase') || (/^[01]+$/.test(input) ? 2 : /^(0x)|[a-f]/i.test(input) ? 16 : 10);
  const radix = new Map([[2, '0b'], [8, '0o'], [10, ''], [16, '0x']]).get(base);
  if (radix == null) throw new Error('进制必须是 2、8、10 或 16');
  if (radix && input.toLowerCase().startsWith(radix)) input = input.slice(2);
  if (!/^[0-9a-f]+$/i.test(input)) throw new Error('数字格式不正确');
  const n = BigInt(radix + input) * sign;
  if (!Number.isSafeInteger(Number(n))) throw new Error('整数超出安全范围');
  const bits = BigInt.asUintN(64, n);
  return { rtnInteger: Number(n), resultHex: bits.toString(16).toUpperCase(),
    resultOctal: bits.toString(8), resultBin: bits.toString(2) };
}

export function numberProcess(get) {
  const operation = get('operation');
  if (operation === 'baseConversion') return baseConversion(get);
  const value = get('srcNumber');
  const integer = operation === 'toInteger';
  if (!integer && operation !== 'toString') throw new Error('不支持的数字操作 ' + operation);
  const digits = integer ? 0 : get('decimalPlace');
  if (digits < 0 || digits > 15) throw new Error('小数位数应为 0 到 15');
  const mode = get(integer ? 'toIntegerMethod' : 'roundingMethod');
  const roundingMode = new Map([['Round', 'halfEven'], ['Round45', 'halfExpand'], ['Truncate', 'trunc'],
    ['Ceiling', 'ceil'], ['Floor', 'floor']]).get(mode);
  if (!roundingMode) throw new Error('不支持的舍入方式 ' + mode);
  const format = (style, useGrouping) => new Intl.NumberFormat('en-US', {
    style, useGrouping, minimumFractionDigits: digits, maximumFractionDigits: digits, roundingMode,
  }).format(value);
  const rtnF = format('decimal', false);
  if (integer) return { rtnInteger: Number(rtnF) };
  return { rtnF, rtnN: format('decimal', true), rtnPercent: format('percent', false) };
}

function bytes(get, name) {
  const value = get(name), type = get(name + 'ContentType');
  if (type === 'text') return Buffer.from(value);
  const data = value.replace(/\s/g, '');
  if (type === 'hex' && /^(?:[0-9a-f]{2})*$/i.test(data)) return Buffer.from(data, 'hex');
  if (type === 'base64' && /^(?:[\w+/]{4})*(?:[\w+/]{2}==|[\w+/]{3}=)?$/.test(data)) {
    return Buffer.from(data, 'base64');
  }
  throw new Error(name + ' 的编码或内容无效');
}

export function encode(get) {
  const input = bytes(get, 'input'), operation = get('operation');
  let result;
  if (operation === 'hash' || operation === 'hash_hmac') {
    const hmac = operation === 'hash_hmac';
    const algorithm = (hmac ? get('hmacAlgorithm').replace(/^HMAC/i, '') : get('hashType')).toLowerCase();
    if (!['md5', 'sha1', 'sha256', 'sha384', 'sha512'].includes(algorithm)) throw new Error('不支持的摘要算法');
    result = (hmac ? createHmac(algorithm, bytes(get, 'key')) : createHash(algorithm)).update(input).digest();
  } else if (operation === 'enc_aes' || operation === 'dec_aes') {
    const key = bytes(get, 'key'), iv = bytes(get, 'iv'), padding = get('paddingMode');
    if (get('cipherMode') !== 'CBC' || !['PKCS7', 'None'].includes(padding)) throw new Error('仅支持 AES-CBC，填充可选 PKCS7 或 None');
    if (![16, 24, 32].includes(key.length) || iv.length !== 16) throw new Error('AES 密钥或 IV 长度无效');
    const create = operation === 'enc_aes' ? createCipheriv : createDecipheriv;
    const cipher = create('aes-' + key.length * 8 + '-cbc', key, iv);
    cipher.setAutoPadding(padding === 'PKCS7');
    result = Buffer.concat([cipher.update(input), cipher.final()]);
  } else throw new Error('不支持的编码操作 ' + operation);
  const resultLowerHex = result.toString('hex');
  return { resultText: result.toString('utf8'), resultHex: resultLowerHex.toUpperCase(),
    resultLowerHex, resultBase64: result.toString('base64') };
}

function channels(text) {
  const hex = /^#(?:([\da-f]{2}))?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(text);
  if (hex) return hex.slice(1).map((part) => parseInt(part ?? 'ff', 16));
  const rgb = /^rgba?\((.+)\)$/i.exec(text);
  if (!rgb) throw new Error('颜色应为 #RRGGBB、#AARRGGBB、rgb 或 rgba');
  const parts = rgb[1].split(',').map((s) => s.trim());
  if (parts.length !== (text[3] === '(' ? 3 : 4) || parts.some((p) => !p)) throw new Error('颜色分量数不正确');
  const [r, g, b, a = 1] = parts.map(Number);
  if (![r, g, b].every((n) => Number.isInteger(n) && n >= 0 && n <= 255) || !(a >= 0 && a <= 1)) {
    throw new Error('颜色分量超出范围');
  }
  return [Math.round(a * 255), r, g, b];
}

export function color(get) {
  if (get('type') !== 'fromString') throw new Error('只支持从文本读取颜色');
  const [A, R, G, B] = channels(get('colorStr').trim());
  const [r, g, b] = [R, G, B].map((c) => c / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
  const hue = !delta ? 0 : max === r ? (g - b) / delta : max === g ? 2 + (b - r) / delta : 4 + (r - g) / delta;
  const Hue = (hue * 60 + 360) % 360, HslL = (max + min) / 2;
  const HslS = !delta ? 0 : delta / (1 - Math.abs(2 * HslL - 1)), HsvS = max ? delta / max : 0;
  const hex = Buffer.from([A, R, G, B]).toString('hex').toUpperCase();
  const rgb = [R, G, B].join(','), alpha = Number((A / 255).toFixed(3));
  const formats = new Map([
    ['HEX_RGB', '#' + hex.slice(2)], ['HEX_ARGB', '#' + hex], ['rgb', 'rgb(' + rgb + ')'],
    ['rgba', 'rgba(' + rgb + ',' + alpha + ')'], ['DOT_RGB', rgb], ['DOT_RGBA', rgb + ',' + A],
    ['DOT_ARGB', A + ',' + rgb], ['float_rgba', [r, g, b, alpha].map((v) => Number(v.toFixed(3))).join(',')],
  ]);
  const textValue = formats.get(get('format'));
  if (!textValue) throw new Error('不支持的颜色输出格式 ' + get('format'));
  return { A, R, G, B, Hue, HslS, HslL, HsvS, HsvV: max, textValue };
}
