import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asText, convert } from './values.mjs';

// 仅在获准运行本机程序后加载动作脚本。变量协议走私有目录中的 JSON，脚本 stdout 留给日志。
const javascript = `const __fs = require('node:fs');
const __vars = JSON.parse(__fs.readFileSync(process.argv[2], 'utf8'));
const __updates = Object.create(null);
function quickerGetVar(key) {
  return Object.hasOwn(__updates, key) ? __updates[key] : Object.hasOwn(__vars, key) ? __vars[key] : null;
}
function quickerSetVar(key, value) { __updates[key] = value; }
async function __finish(value) {
  const status = (await value) ?? 0;
  if (!Number.isSafeInteger(status)) throw new Error('exec() 必须返回整数');
  __fs.writeFileSync(process.argv[3], JSON.stringify({ updates: __updates, status }));
}`;

const python = `import json as __json, sys as __sys, types as __types
with open(__sys.argv[1], encoding="utf-8") as f:
    _vars = __json.load(f)
_updates = {}
class _Context:
    def GetVarValue(self, name):
        return _updates.get(name, _vars.get(name))
    def SetVarValue(self, name, value):
        _updates[name] = value
quicker = __types.SimpleNamespace(context=_Context())
def __finish():
    with open(__sys.argv[2], "w", encoding="utf-8") as f:
        __json.dump({"updates": _updates, "status": 0}, f, allow_nan=False)
`;

const limit = 4 * 1024 * 1024;

function execute(file, args, cwd, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const group = process.platform === 'linux';
    const child = spawn(file, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: group });
    const stdout = [], stderr = [];
    let size = 0;
    let error;
    // Shell 可能还在等待管道中的子进程。只终止本次独立创建的进程组。
    function stop() {
      if (!child.pid) return;
      try {
        if (group) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch (cause) {
        if (cause.code !== 'ESRCH') reject(cause);
      }
    }
    signal.addEventListener('abort', stop, { once: true });
    function collect(chunks, chunk) {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
      else if (!error) {
        error = new Error('脚本输出超过 4 MiB');
        stop();
      }
    }
    child.stdout.on('data', (chunk) => collect(stdout, chunk));
    child.stderr.on('data', (chunk) => collect(stderr, chunk));
    child.once('error', reject);
    child.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) return reject(signal.reason);
      if (error) return reject(error);
      const out = Buffer.concat(stdout).toString(), err = Buffer.concat(stderr).toString();
      if (code !== 0) return reject(new Error('脚本退出码 ' + code + '，' + err.slice(-1500)));
      resolve({ stdout: out || err, stdoutOnly: out, stderr: err });
    });
  });
}

export async function runScript(kind, get, ctx, splitArgs) {
  const { frame, signal, host, param } = ctx;
  const source = get('script');
  if (!source) throw new Error('脚本为空');
  const dir = await mkdtemp(join(tmpdir(), 'quicker-script-'));
  try {
    if (kind === 'runscript') {
      if (get('runAsAdmin')) throw new Error('不支持提权执行');
      if (!['default', 'utf-8', 'UTF8-NOBOM'].includes(get('encoding'))) throw new Error('Linux 脚本使用 UTF-8');
      const type = ctx.inputs.has('type') ? get('type').toLowerCase() : 'sh';
      const options = new Map([['sh', ['sh', '.sh']], ['bash', ['bash', '.sh']],
        ['python3', ['python3', '.py']], ['node', [process.execPath, '.cjs']]]);
      const [file, ext] = type === 'custom' ? [get('runner'), get('ext')] : options.get(type) ?? [];
      if (!file || !/^\.[a-z0-9_-]+$/i.test(ext)) throw new Error('请指定 sh、bash、python3、node 或 CUSTOM 及有效扩展名');
      const path = join(dir, 'script' + ext);
      await writeFile(path, source, { mode: 0o600 });
      const args = type === 'custom' ? splitArgs(get('argTemplate')).map((s) => s.replaceAll('%FILE%', () => path)) : [path];
      args.push(...splitArgs(get('scriptParams')));
      return await execute(file, args, get('workingDir') || undefined, signal);
    }

    const js = kind === 'jsscript';
    if (js && get('allClr')) throw new Error('不支持 CLR 调用');
    const file = js ? process.execPath : get('pythonPath') || 'python3';
    const script = join(dir, js ? 'main.cjs' : 'main.py');
    const data = join(dir, 'variables.json'), result = join(dir, 'results.json');
    const input = { ...Object.fromEntries(frame.values), quicker_in_param: param };
    await writeFile(data, JSON.stringify(input), { mode: 0o600 });
    const code = js ? javascript + '\n' + source + '\n__finish(exec());\n'
      : python + '\n' + source + '\n__finish()\n';
    await writeFile(script, code, { mode: 0o600 });
    const logs = await execute(file, [script, data, result], undefined, signal);
    if (logs.stdoutOnly) host.log({ level: 'info', message: logs.stdoutOnly });
    if (logs.stderr) host.log({ level: 'warning', message: logs.stderr });
    if ((await stat(result)).size > limit) throw new Error('脚本变量输出超过 4 MiB');
    const { updates, status } = JSON.parse(await readFile(result, 'utf8'));
    if (status !== 0) {
      ctx.publish({ return: status });
      throw new Error('脚本返回 ' + asText(status));
    }
    const writes = Object.entries(updates).map(([key, value]) => {
      const def = frame.scope.definitions.get(key);
      if (!def) throw new Error('脚本写入未声明的变量 ' + key);
      return [key, convert(def.type, value)];
    });
    for (const [key, value] of writes) frame.write(key, value);
    return js ? { return: status } : {};
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
