import { readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { Problem } from './quicker.mjs';
import { createAlinkoOidc } from './alinko-oidc.mjs';
import { accountModels } from './account-models.mjs';

export async function openAgentAccounts(origin) {
  if (!process.env.CREDENTIALS_DIRECTORY) return null;
  const file = join(process.env.CREDENTIALS_DIRECTORY, 'alinko-agent');
  const { key, clientId, clientSecret } = JSON.parse(await readFile(file, 'utf8'));
  const dir = fileURLToPath(new URL('./.data/agent/', import.meta.url));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const accounts = accountModels(join(dir, 'profiles.sqlite'), Buffer.from(key, 'base64'), origin);
  const oidc = createAlinkoOidc({ origin, clientId, clientSecret });
  return createAgentAccounts(accounts, oidc);
}

export function createAgentAccounts(accounts, oidc) {
  // 授权后的身份在等待确认期间只保留在发起授权的登录会话中。
  const pending = new WeakMap();
  function cancel(session) {
    if (!session) return;
    oidc.cancel(session.tag);
    pending.delete(session);
  }
  function status(session) {
    const result = accounts.status(session);
    const item = pending.get(session);
    if (item && !result.linked && item.expires > Date.now()) {
      result.pending = { id: item.id, name: item.name };
    } else pending.delete(session);
    return result;
  }
  async function handle(session, action, input) {
    if (action === 'status' && input === null) return status(session);
    if (!input) throw new Problem(405, '请使用 POST。');
    if (action === 'start') {
      if (accounts.status(session).linked) throw new Problem(409, '请先解除原有关联。');
      cancel(session);
      return oidc.start(session.tag);
    }
    if (action === 'exchange') {
      const identity = await oidc.finish(session.tag, { state: input.state, code: input.code });
      pending.set(session, {
        ...identity, id: randomBytes(24).toString('base64url'), expires: Date.now() + 180000,
      });
      return { ready: true };
    }
    if (action === 'confirm') {
      const item = pending.get(session);
      if (!item || input.id !== item.id || item.expires <= Date.now()) {
        throw new Problem(409, 'Alinko 授权未通过，请重新关联。');
      }
      cancel(session);
      return accounts.connect(session, item);
    }
    if (action === 'unlink') {
      cancel(session);
      return accounts.disconnect(session);
    }
    if (action === 'configure') return accounts.configure(session, input);
    if (action === 'model') return accounts.changeModel(session, input.model);
    if (action === 'profile-save') return accounts.saveProfile(session, input);
    if (action === 'profile-select') return accounts.selectProfile(session, input.id);
    if (action === 'profile-delete') return accounts.deleteProfile(session, input.id);
    throw new Problem(404, '接口不存在。');
  }
  function summary(session) {
    if (!session) return {};
    const { linked, configured, model, profileId, profiles, provider, baseURL } = accounts.status(session);
    return linked ? { agent: { linked, configured, profiles, ...(configured && { model, profileId, provider, baseURL }) } } : {};
  }
  return { handle, cancel, summary, credentials: accounts.credentials, close: accounts.close };
}
