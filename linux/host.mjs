import { execFileSync, execFile, spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileOperation, pathInfo } from './files.mjs';
import { saveResponse } from './network.mjs';
import { sqlite } from './table.mjs';
import { processInfo } from './system.mjs';
import { runScript } from './scripts.mjs';
import { dirname, resolve } from 'node:path';

export function createMemoryHost({ clipboard, selection } = {}) {
  const events = [];
  return {
    events,
    readClipboard() {
      if (clipboard == null) throw new Error('未提供剪贴板文本，请使用 --clipboard 或 --desktop');
      return clipboard;
    },
    readSelection() {
      if (selection == null) throw new Error('未提供选中文本，请使用 --selection 或 --desktop');
      return selection;
    },
    writeClipboard(text) {
      clipboard = text;
      events.push({ kind: 'clipboard', text });
    },
    outputText(text) { events.push({ kind: 'output', text }); },
    notify(data) { events.push({ kind: 'notify', ...data }); },
    log(data) { events.push({ kind: 'log', ...data }); },
  };
}

function invoke(file, args, input) {
  // xclip 和 wl-copy 会派生持有选区的后台进程。不能让它继承调用方等待 EOF 的输出管道。
  const stdio = input === undefined ? 'pipe' : ['pipe', 'ignore', 'ignore'];
  return execFileSync(file, args, {
    input, encoding: 'utf8', timeout: 5000, maxBuffer: 8 * 1024 * 1024, stdio,
  });
}

function desktopHost(host, wayland, command) {
  const read = (primary) => wayland
    ? command('wl-paste', ['--no-newline', ...(primary ? ['--primary'] : [])])
    : command('xclip', ['-selection', primary ? 'primary' : 'clipboard', '-out']);
  const write = (text) => wayland ? command('wl-copy', [], text)
    : command('xclip', ['-selection', 'clipboard', '-in'], text);
  return {
    ...host,
    readClipboard: () => read(false),
    readSelection: () => read(true),
    writeClipboard(text) {
      write(text);
      host.writeClipboard(text);
    },
    outputText(text, method) {
      if (wayland) throw new Error('Wayland 下暂不支持向活动窗口发送文本');
      if (method === 'paste') {
        write(text);
        command('xdotool', ['key', '--clearmodifiers', 'ctrl+v']);
      } else {
        command('xdotool', ['type', '--clearmodifiers', '--file', '-'], text);
      }
      host.outputText(text);
    },
    notify(data) {
      command('notify-send', ['--', data.title || 'Quicker', data.message]);
      host.notify(data);
    },
  };
}

// arg 只解析引号与转义，不展开环境变量、通配符、管道或重定向。
function splitArgs(source) {
  let quote = '', word = '', started = false;
  const args = [];
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (!quote && /\s/.test(ch)) {
      if (started) args.push(word);
      word = '';
      started = false;
      continue;
    }
    started = true;
    if (ch === quote) quote = '';
    else if (!quote && (ch === '"' || ch === "'")) quote = ch;
    else if (ch === '\\' && quote !== "'" && i + 1 < source.length) word += source[++i];
    else word += ch;
  }
  if (quote) throw new Error('程序参数的引号未闭合');
  if (started) args.push(word);
  return args;
}

function runProcess(file, arg, dir, signal, waitExit) {
  if (file.includes('/')) file = resolve(file);
  const cwd = dir === '1' ? dirname(file) : dir === '0' || !dir ? undefined : dir;
  return new Promise((resolve, reject) => {
    if (!waitExit) {
      const process = spawn(file, splitArgs(arg), { cwd, detached: true, stdio: 'ignore' });
      process.once('error', reject);
      process.once('spawn', () => {
        process.unref();
        resolve({ pid: process.pid });
      });
      return;
    }
    const child = execFile(file, splitArgs(arg), { cwd, signal, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && !Number.isInteger(error.code)) return reject(error);
        resolve({ pid: child.pid, exitCode: error?.code ?? 0, stdout: stdout || stderr, stdoutOnly: stdout, stderr });
      });
    child.stdin?.end();
  });
}

export function createLinuxHost(options = {}) {
  const memory = createMemoryHost(options);
  const host = options.desktop
    ? desktopHost(memory, options.wayland ?? Boolean(process.env.WAYLAND_DISPLAY), options.command ?? invoke)
    : memory;
  if (options.allowFiles) Object.assign(host, { readFile, writeFile, pathInfo, fileOperation, saveResponse, sqlite });
  if (options.allowNetwork) host.fetch = globalThis.fetch;
  if (options.allowProcess) {
    host.runProcess = runProcess;
    host.processInfo = processInfo;
    host.runScript = (kind, get, ctx) => runScript(kind, get, ctx, splitArgs);
  }
  return host;
}
