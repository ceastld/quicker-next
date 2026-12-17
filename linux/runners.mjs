import { randomInt, randomUUID } from 'node:crypto';
import { charInfo, color, encode, numberProcess, textCounter } from './data.mjs';
import { currentTime, computeTime } from './dates.mjs';
import { download, http, openUrl } from './network.mjs';
import { folderPath, pathExtraction, temporaryPath } from './files.mjs';
import { systemInfo, waitClipboard } from './system.mjs';
import { tableOperation } from './table.mjs';
import { record } from '../public/model.js';
import { compileExpression, unescapeText } from './expression.mjs';
import { asText } from './values.mjs';
import { dictOperations, listOperations, jsonExtract } from './collections.mjs';
import { formatString, joinList, regexExtract, replaceText, splitString, stringProcess } from './text.mjs';

function compare(get, text) {
  let a = get('param1'), b = get('param2');
  const type = get('type');
  if (text && type === 'match') return new RegExp(b, get('case') ? '' : 'i').test(a);
  if (text && !get('case')) {
    a = a.toLowerCase();
    b = b.toLowerCase();
  }
  switch (type) {
    case '=': case '==': return a === b;
    case '!=': return a !== b;
    case '>': return a > b;
    case '>=': return a >= b;
    case '<': return a < b;
    case '<=': return a <= b;
    case 'contains': return a.includes(b);
    case 'startsWith': return a.startsWith(b);
    case 'endsWith': return a.endsWith(b);
    default: throw new Error('不支持的比较方式 ' + type);
  }
}

function guid(get) {
  const id = randomUUID();
  const formats = { D: id, N: id.replaceAll('-', ''), B: '{' + id + '}', P: '(' + id + ')' };
  const format = get('format');
  if (!Object.hasOwn(formats, format)) throw new Error('不支持的 GUID 格式 ' + format);
  return get('upper') ? formats[format].toUpperCase() : formats[format];
}

function clipboard(get, { host, param }, selection) {
  if (get('format') !== 'UnicodeText') throw new Error('只支持 UnicodeText 纯文本');
  const start = performance.now();
  let output = selection ? get('useActionParam') && param || host.readSelection() : host.readClipboard();
  if (selection && get('trim')) output = output.trim();
  return selection ? { output, outputEncoded: encodeURIComponent(output) }
    : { output, elapsedMs: Math.round(performance.now() - start) };
}

function writeClipboard(get, { host }) {
  const type = get('type');
  if (!['auto', 'text', 'clear'].includes(type)) throw new Error('只支持文本剪贴板');
  const text = type === 'clear' ? '' : type === 'auto' ? asText(get('input')) : get('text');
  host.writeClipboard(text);
  const message = get('successMsg');
  if (message) host.notify({ type: 'Success', message });
}

async function readFile(get, { host, signal }) {
  if (!host.readFile) throw new Error('文件读取需要 --allow-files');
  if (get('type') !== 'text') throw new Error('只支持读取文本文件');
  const data = await host.readFile(get('path'), { signal });
  const encoding = get('encoding');
  const decoder = new TextDecoder(['auto', 'default'].includes(encoding) ? 'utf-8' : encoding);
  return { txt: decoder.decode(data) };
}

async function writeFile(get, { host, signal }) {
  if (!host.writeFile) throw new Error('文件写入需要 --allow-files');
  if (!['utf-8', 'default'].includes(get('encoding'))) throw new Error('只支持写入 UTF-8 文本');
  let content = get('content');
  const newline = unescapeText(get('newLineChars'));
  if (newline) content = content.replace(/\r\n?|\n/g, () => newline);
  if (get('addNewLine')) content += newline || '\n';
  const append = get('appendMode');
  if (get('addUtf8Bom') && !append) content = '\uFEFF' + content;
  await host.writeFile(get('filePath'), content, { signal, flag: append ? 'a' : 'w' });
}

function run(get, { host, signal, outputs }) {
  if (!host.runProcess) throw new Error('运行本机程序需要 --allow-process');
  if (get('runas') || get('username') || get('password') || get('envVariables')) {
    throw new Error('不支持切换用户、提权或指定环境变量');
  }
  const waitExit = get('waitExit') || outputs.some(({ key }) => /^(stdout|stdoutOnly|stderr|exitCode)$/i.test(key));
  return host.runProcess(get('path'), get('arg'), get('setWorkingDir'), signal, waitExit);
}

function script(kind) {
  return (get, ctx) => {
    if (!ctx.host.runScript) throw new Error('运行脚本需要 --allow-process');
    return ctx.host.runScript(kind, get, ctx);
  };
}

export const runners = new Map([
  ['getsysinfo', systemInfo], ['waitclipboardchange', waitClipboard], ['tableoperation', tableOperation],
  ['checkprocessexists', (get, ctx) => {
    if (!ctx.host.processInfo) throw new Error('检查本机进程需要 --allow-process');
    return ctx.host.processInfo(get, ctx);
  }],
  ['dboperation', (get, ctx) => {
    if (!ctx.host.sqlite) throw new Error('SQLite 需要 --allow-files');
    return ctx.host.sqlite(get, ctx);
  }],
  ['runscript', script('runscript')], ['pythonscript', script('pythonscript')], ['jsscript', script('jsscript')],
  ['http', http], ['download', download], ['openurl', openUrl],
  ['pathextraction', pathExtraction], ['gentempfilepath', temporaryPath], ['getfolderpath', folderPath],
  ['fileoperation', (get, ctx) => {
    if (!ctx.host.fileOperation) throw new Error('文件操作需要 --allow-files');
    return ctx.host.fileOperation(get, ctx);
  }],
  ['numberprocess', numberProcess], ['textcounter', textCounter], ['charinfo', charInfo],
  ['enc', encode], ['color', color], ['getcurrenttime', currentTime], ['computetime', computeTime],
  ['assign', (get) => {
    const value = get('input');
    return { output: Array.isArray(value) ? [...value] : record(value) && !(value instanceof Date) ? { ...value } : value };
  }],
  ['compute', (get, { read }) => {
    const evaluate = compileExpression(get('expression'));
    return { output: evaluate(get('evalVar') ? read : () => { throw new Error('引用变量需开启 evalVar'); }) };
  }],
  ['numcompare', (get) => ({ value: compare(get, false) })],
  ['strcompare', (get) => ({ value: compare(get, true) })],
  ['newguid', (get) => ({ output: guid(get) })],
  ['randomnum', (get) => ({ output: randomInt(get('min'), get('max')) })],
  ['regexextract', regexExtract], ['strreplace', replaceText], ['splitstring', splitString], ['joinlist', joinList],
  ['formatstring', formatString], ['stringprocess', (get) => ({ output: stringProcess(get) })],
  ['listoperations', listOperations], ['dictoperations', dictOperations], ['jsonextract', jsonExtract],
  ['getclipboardtext', (get, ctx) => clipboard(get, ctx, false)],
  ['getselectedtext', (get, ctx) => clipboard(get, ctx, true)],
  ['writeclipboard', writeClipboard],
  ['outputtext', (get, { host }) => host.outputText(get('content') + (get('appendReturn') ? '\n' : ''), get('method'))],
  ['notify', (get, { host }) => host.notify({ message: get('msg'), title: get('title'), type: get('type') })],
  ['log', (get, { host }) => host.log({ level: get('level'), message: get('message') })],
  ['readfile', readFile], ['writetextfile', writeFile], ['run', run],
  ['checkpathexists', (get, ctx) => {
    if (!ctx.host.pathInfo) throw new Error('检查文件路径需要 --allow-files');
    return ctx.host.pathInfo(get('path'), ctx);
  }],
]);
