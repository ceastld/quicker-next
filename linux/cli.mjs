#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { stdin } from 'node:process';
import { text } from 'node:stream/consumers';

const help = [
  'Quicker Linux · 本地动作运行器',
  '  quicker modules           查看已接入的模块和输出键',
  '  quicker run <动作.json | -> [选项]',
  '  --param 文本             设置 quicker_in_param',
  '  --inputs JSON            按变量名传入 isInput 参数，支持 @文件',
  '  --library 文件           加载公共子程序，可重复使用',
  '  --action 文件            注册可供 runaction 调用的本地动作，可重复使用',
  '  --state 文件             成功后持久化动作状态和 saveState 变量',
  '  --clipboard 文本         设置内存剪贴板，可用 - 从标准输入读取',
  '  --selection 文本         设置模拟选区，可用 - 从标准输入读取',
  '  --trace                  将步骤轨迹以 JSON 行写入标准错误',
  '  --timeout 毫秒           默认 30000',
  '  --max-steps 次数         步骤和循环迭代总预算，默认 100000',
  '  --desktop                使用真实桌面剪贴板、选区、通知和文本输出',
  '  --allow-files            允许以当前用户权限访问文件',
  '  --allow-network          允许 HTTP 请求和下载，保存文件还需 --allow-files',
  '  --allow-process          允许以当前用户权限运行程序，仅用于可信动作',
].join('\n');

function failure(error) {
  return { ok: false, code: error.code ?? 'INVALID_INPUT', message: error.message, ...error.location };
}

async function argumentsForRun() {
  const flag = { type: 'boolean' }, str = { type: 'string' };
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { ...flag, short: 'h' }, param: str, inputs: str, clipboard: str, selection: str, state: str,
    library: { ...str, multiple: true }, action: { ...str, multiple: true }, trace: flag, desktop: flag,
    'allow-files': flag, 'allow-network': flag, 'allow-process': flag, timeout: str, 'max-steps': str,
  } });
  if (values.help || !process.argv.slice(2).length) return;
  if (positionals.length === 1 && positionals[0] === 'modules') return { modules: true };
  if (positionals.length !== 2 || positionals[0] !== 'run') throw new Error('用法为 quicker run <动作.json | -> [选项]');
  const file = positionals[1];
  if ([file, values.clipboard, values.selection].filter((v) => v === '-').length > 1) {
    throw new Error('标准输入只能用作一个参数');
  }
  if (values.desktop && (values.clipboard != null || values.selection != null)) {
    throw new Error('--desktop 不能和内存剪贴板或模拟选区一起使用');
  }
  const timeoutMs = Number(values.timeout ?? 30000);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483000) throw new Error('--timeout 数值无效');
  const input = values.inputs?.startsWith('@') ? await readFile(values.inputs.slice(1), 'utf8') : values.inputs;
  return {
    source: file === '-' ? await text(stdin) : await readFile(file, 'utf8'),
    stateFile: values.state,
    library: await Promise.all((values.library ?? []).map((path) => readFile(path, 'utf8'))),
    actions: await Promise.all((values.action ?? []).map((path) => readFile(path, 'utf8'))),
    inputs: input == null ? {} : JSON.parse(input.replace(/^\uFEFF/, '')),
    param: values.param, trace: values.trace, timeoutMs, maxSteps: Number(values['max-steps'] ?? 100000),
    host: {
      clipboard: values.clipboard === '-' ? await text(stdin) : values.clipboard,
      selection: values.selection === '-' ? await text(stdin) : values.selection,
      allowFiles: values['allow-files'], allowNetwork: values['allow-network'],
      allowProcess: values['allow-process'], desktop: values.desktop,
    },
  };
}

async function runWithState(options) {
  const file = options.stateFile;
  if (!file) return runWorker(options);
  const temporary = file + '.lock';
  const lock = await open(temporary, 'wx', 0o600);
  let committed = false;
  try {
    const content = await readFile(file, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    const schema = 'quicker-linux.state.v1';
    const data = content === null ? { schema, entries: [] } : JSON.parse(content);
    if (data?.schema !== schema || !Array.isArray(data.entries)) throw new Error('状态文件格式无效');
    const result = await runWorker({ ...options, state: new Map(data.entries) });
    if (!result.ok) return result;
    await lock.writeFile(JSON.stringify({ schema, entries: result.state }));
    await lock.close();
    await rename(temporary, file);
    committed = true;
    delete result.state;
    return result;
  } finally {
    await lock.close();
    if (!committed) await unlink(temporary);
  }
}

// 运行器协作取消。同步正则等代码若迟迟不返回，由主线程终止整个解释器。
async function runWorker(options) {
  const worker = new Worker(new URL(import.meta.url), {
    workerData: options, resourceLimits: { maxOldGenerationSizeMb: 256 },
    // 保持 --trace 的 stderr 为 JSON 行。Node 22 加载内置 sqlite 时会另发实验性 API 警告。
    execArgv: ['--disable-warning=ExperimentalWarning'],
  });
  let timer, cancel;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => resolve({ ok: false, code: 'TIMEOUT', message: '动作运行超时' }), options.timeoutMs + 300);
      cancel = () => {
        worker.postMessage('cancel');
        clearTimeout(timer);
        timer = setTimeout(() => resolve({ ok: false, code: 'CANCELLED', message: '运行已取消' }), 300);
      };
      process.once('SIGINT', cancel);
      worker.on('message', (message) => {
        if (message.trace) process.stderr.write(JSON.stringify(message.trace) + '\n');
        else resolve(message);
      });
      worker.once('error', reject);
      worker.once('exit', (code) => reject(new Error('解释器提前退出，退出码 ' + code)));
    });
  } finally {
    clearTimeout(timer);
    process.off('SIGINT', cancel);
    await worker.terminate();
  }
}

if (isMainThread) {
  try {
    const options = await argumentsForRun();
    if (!options) console.log(help);
    else if (options.modules) {
      const { supportedModules } = await import('./runtime.mjs');
      console.log(JSON.stringify(supportedModules(), null, 2));
    }
    else {
      const result = await runWithState(options);
      if (result.ok) console.log(JSON.stringify(result));
      else {
        console.error(JSON.stringify(result));
        process.exitCode = result.code === 'CANCELLED' ? 130 : 1;
      }
    }
  } catch (error) {
    console.error(JSON.stringify(failure(error)));
    process.exitCode = 1;
  }
} else {
  const controller = new AbortController();
  parentPort.once('message', () => controller.abort());
  try {
    const { runAction } = await import('./runtime.mjs');
    const { createLinuxHost } = await import('./host.mjs');
    const result = await runAction(workerData.source, {
      ...workerData, host: createLinuxHost(workerData.host), signal: controller.signal,
      onStep: workerData.trace ? (trace) => parentPort.postMessage({ trace }) : undefined,
    });
    if (workerData.state) result.state = [...workerData.state];
    parentPort.postMessage({ ok: true, ...result });
  } catch (error) {
    parentPort.postMessage(failure(error));
  }
}
