import { createHmac, createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Problem } from './quicker.mjs';

const provider = 'pingstream';
export const defaultModel = 'claude-sonnet-4-6';

function check(config) {
  if (typeof config.model !== 'string' || !/^claude-[a-z0-9][a-z0-9._-]{0,172}$/i.test(config.model)
    || typeof config.apiKey !== 'string' || !/^[a-zA-Z0-9._~+/-]{12,4096}={0,2}$/.test(config.apiKey)) {
    throw new Problem(400, '请检查 PingStream 密钥和 Claude 模型名称。');
  }
  return { provider, apiKey: config.apiKey, model: config.model, disableNonessentialTraffic: true };
}

// 账号关联和模型配置独立于短期登录缓存。持久化身份索引用 HMAC，显示名和凭据用不同的派生密钥。
export function accountModels(file, master, origin, issuer, modelOrigin) {
  if (!Buffer.isBuffer(master) || master.length !== 32) throw new Error('模型存储密钥无效。');
  // 部署切换身份服务或模型上游后，旧绑定和旧密钥不得自动用于新服务。
  const scope = JSON.stringify([origin, issuer, modelOrigin]);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;');
  db.exec('CREATE TABLE IF NOT EXISTS links (quicker TEXT PRIMARY KEY, alinko TEXT NOT NULL UNIQUE, label BLOB NOT NULL);'
    + 'CREATE TABLE IF NOT EXISTS profiles (owner TEXT PRIMARY KEY, payload BLOB NOT NULL);');
  const owner = (domain, id) => {
    if (typeof id !== 'string' || !id || id.length > 512) throw new Error('账号标识无效。');
    return createHmac('sha256', master).update(JSON.stringify(['quicker-agent-v1', scope, domain, id])).digest('hex');
  };
  const qid = (session) => owner('quicker', session.accountId);
  const aid = (sub) => owner(issuer, sub);
  const stagedId = (username) => owner('pending-quicker', username.trim().toLowerCase());
  const key = (purpose) => hkdfSync('sha256', master, scope, 'agent-v1/' + purpose, 32);
  function seal(purpose, data) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key(purpose), iv);
    cipher.setAAD(Buffer.from(purpose));
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  }
  function unseal(purpose, bytes) {
    const decipher = createDecipheriv('aes-256-gcm', key(purpose), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(purpose));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
  }
  function atomic(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  const lookup = db.prepare('SELECT * FROM links WHERE quicker=?');
  const profile = db.prepare('SELECT payload FROM profiles WHERE owner=?');
  const labelKey = (q, a) => 'label/' + q + '/' + a;
  function save(id, input, update = false) {
    const data = seal('model/' + id, check(input));
    if (update) db.prepare('UPDATE profiles SET payload=? WHERE owner=?').run(data, id);
    else {
      if (profile.get(id)) throw new Problem(409, '该账号已有模型配置。');
      db.prepare('INSERT INTO profiles(owner,payload) VALUES(?,?)').run(id, data);
    }
  }
  const read = (id) => {
    const row = profile.get(id);
    return row ? check(unseal('model/' + id, row.payload)) : null;
  };
  function pending(session) {
    const name = session.profile?.username?.trim();
    if (!name) return null;
    const id = stagedId(name);
    return profile.get(id) ? id : null;
  }
  function link(session) {
    const result = lookup.get(qid(session));
    if (!result) throw new Problem(403, '请先关联 Alinko 账号。');
    return result;
  }
  function status(session) {
    const q = qid(session);
    const entry = lookup.get(q);
    if (!entry) return { linked: false, configured: false, staged: Boolean(pending(session)) };
    const name = unseal(labelKey(q, entry.alinko), entry.label);
    const config = read(entry.alinko);
    return { linked: true, name, configured: Boolean(config), ...(config && { model: config.model }) };
  }
  function credentials(session) {
    const data = read(link(session).alinko);
    if (!data) throw new Problem(403, '当前 Alinko 账号还没有配置模型。');
    return data;
  }
  return {
    status, credentials,
    // 仅服务器离线配置命令可调用。待关联项不能直接使用，必须经过两边登录与主动确认。
    stage(username, input) {
      atomic(() => {
        const id = stagedId(username);
        if (!profile.get(id)) save(id, input);
        const stored = read(id);
        if (stored.apiKey !== input.apiKey || stored.model !== input.model) {
          throw new Problem(409, '已有待转入的配置。');
        }
      });
    },
    provision(sub, input) { atomic(() => save(aid(sub), input)); },
    connect(session, identity) {
      return atomic(() => {
        const q = qid(session), a = aid(identity.sub);
        if (lookup.get(q) || db.prepare('SELECT 1 FROM links WHERE alinko=?').get(a)) {
          throw new Problem(409, '该账号已有其他关联，请先解除原有关联。');
        }
        const staged = pending(session);
        if (staged) {
          save(a, read(staged));
          db.prepare('DELETE FROM profiles WHERE owner=?').run(staged);
        }
        const label = seal(labelKey(q, a), String(identity.name || identity.sub).slice(0, 160));
        db.prepare('INSERT INTO links(quicker,alinko,label) VALUES(?,?,?)').run(q, a, label);
        return status(session);
      });
    },
    disconnect(session) {
      db.prepare('DELETE FROM links WHERE quicker=?').run(qid(session));
      return status(session);
    },
    configure(session, input) {
      return atomic(() => {
        save(link(session).alinko, input);
        return status(session);
      });
    },
    changeModel(session, model) {
      return atomic(() => {
        save(link(session).alinko, { ...credentials(session), model }, true);
        return status(session);
      });
    },
    close() { db.close(); },
  };
}
