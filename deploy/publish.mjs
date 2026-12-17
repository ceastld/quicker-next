import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const { GITHUB_SHA: sha, GITHUB_REPOSITORY: repo, GH_TOKEN, ACTIONS_ID_TOKEN_REQUEST_URL: requestURL,
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: requestToken, RUNNER_TEMP: temp, RELAY_HOST, HOST_KEYS, SSH_KEY } = process.env;
const site = 'https://quicker.alinko.cc';
const archive = readFileSync('site.tar.gz');
const digest = createHash('sha256').update(archive).digest('hex');
if (repo !== 'ceastld/quicker-next' || !/^[a-f0-9]{40}$/.test(sha) || !SSH_KEY || !HOST_KEYS
    || !RELAY_HOST || !/^[a-zA-Z0-9.-]+$/.test(RELAY_HOST)) throw new Error('发布配置不完整。');

async function request(url, token) {
  const response = await fetch(url, {
    headers: token ? { Authorization: 'Bearer ' + token } : { 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(20000), redirect: 'error',
  });
  if (response.status === 404 && url.startsWith(site + '/version.json?')) return null;
  if (!response.ok) throw new Error('HTTP ' + response.status + ' · ' + new URL(url).hostname);
  return response;
}

async function version() {
  const reply = await request(site + '/version.json?t=' + Date.now());
  if (!reply) return 'bootstrap';
  const { commit } = await reply.json();
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('无法确认当前版本。');
  return commit;
}

async function currentMain() {
  const reply = await request('https://api.github.com/repos/' + repo + '/git/ref/heads/main', GH_TOKEN);
  if ((await reply.json()).object.sha !== sha) throw new Error('main 已更新，停止发布旧提交。');
}

async function publish(config) {
  const previous = await version();
  if (previous === sha) return;
  const url = new URL(requestURL);
  url.searchParams.set('audience', 'urn:quicker-next:production:' + previous + ':' + digest);
  const { value: identity } = await (await request(url.href, requestToken)).json();
  if (!identity) throw new Error('未取得发布身份。');
  console.log('::add-mask::' + identity);
  await currentMain();
  const result = spawnSync('ssh', ['-T', '-F', config, 'quicker-origin'], {
    input: Buffer.concat([Buffer.from(identity + '\n' + previous + '\n'), archive]),
    stdio: ['pipe', 'pipe', 'inherit'], timeout: 210000, encoding: 'utf8',
  });
  if (result.status === 255 || result.error?.code === 'ETIMEDOUT') throw new TypeError('发布连接中断。');
  if (result.status !== 0 || JSON.parse(result.stdout).commit !== sha) throw new Error('服务器未确认发布。');
}

const dir = mkdtempSync(join(temp, 'quicker-'));
try {
  const config = join(dir, 'config');
  writeFileSync(join(dir, 'key'), SSH_KEY.trim() + '\n', { mode: 0o600 });
  writeFileSync(join(dir, 'hosts'), HOST_KEYS.trim() + '\n', { mode: 0o600 });
  writeFileSync(config, `Host *
  BatchMode yes
  IdentitiesOnly yes
  StrictHostKeyChecking yes
  UserKnownHostsFile ${dir}/hosts
  IdentityFile ${dir}/key
  ConnectTimeout 15
  ServerAliveInterval 15
  ServerAliveCountMax 3
Host quicker-relay
  HostName ${RELAY_HOST}
  HostKeyAlias quicker-relay
  User quicker-tunnel
Host quicker-origin
  HostKeyAlias quicker-origin
  User quicker-publish
  ProxyCommand ssh -T -F ${config} quicker-relay
`);
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await currentMain();
      await publish(config);
      if (await version() !== sha) throw new Error('线上版本不一致。');
      const html = await (await request(site + '/')).text();
      const entry = html.match(/src="(\/dist\/app-[a-f0-9]+\.js)"/)?.[1];
      if (!entry || !html.includes('id="agent-prompt"')) throw new Error('首页未通过检查。');
      const app = await request(site + entry);
      if (!app.headers.get('cache-control')?.includes('immutable')) throw new Error('缓存策略不符。');
      await app.arrayBuffer();
      console.log('已核对线上版本和 React 入口', sha, entry);
      break;
    } catch (error) {
      if (attempt >= 3 || !(error instanceof TypeError || error.name === 'TimeoutError')) throw error;
      console.warn('网络中断，稍后重新核对当前版本。');
      await delay(10000);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
