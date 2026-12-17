import { hostname, release, type, uptime, userInfo } from 'node:os';
import { readdir, readFile, readlink } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

export function systemInfo(get, { frame, param, trace }) {
  return {
    MachineName: hostname(), OsVersion: type() + ' ' + release(), startupSeconds: uptime(),
    userName: userInfo().username, runnedSeconds: process.uptime(), actionName: frame.action.name,
    actionId: frame.action.id, textParam: param, trigger: 'linux', isDebugging: trace,
  };
}

export async function processInfo(get, { signal }) {
  const name = get('process').trim();
  if (!name) throw new Error('进程名为空');
  const ids = /^\d+$/.test(name) ? [name] : (await readdir('/proc')).filter((n) => /^\d+$/.test(n));
  const matches = [];
  for (const pid of ids) {
    signal.throwIfAborted();
    try {
      const comm = (await readFile('/proc/' + pid + '/comm', 'utf8')).trimEnd();
      const path = await readlink('/proc/' + pid + '/exe').catch(() => '');
      if ([pid, comm, path, path.split('/').at(-1)].includes(name)) matches.push({ pid: Number(pid), path });
    } catch (error) {
      if (!['ENOENT', 'ESRCH', 'EACCES'].includes(error.code)) throw error;
    }
  }
  matches.sort((a, b) => a.pid - b.pid);
  return { isExists: matches.length > 0, pidList: matches.map(({ pid }) => String(pid)),
    pid: matches[0]?.pid ?? 0, path: matches[0]?.path ?? '' };
}

export async function waitClipboard(get, { host, signal }) {
  const timeout = get('maxWaitSeconds') * 1000;
  if (timeout < 0) throw new Error('等待时间不能为负数');
  const deadline = performance.now() + timeout;
  const initial = host.readClipboard();
  while (performance.now() < deadline) {
    await sleep(Math.min(40, deadline - performance.now()), undefined, { signal });
    if (host.readClipboard() !== initial) return;
  }
  throw new Error('等待剪贴板文本变化超时');
}
