import { createHash, createHmac, createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Problem } from './quicker.mjs';
import { normalizeEndpoint } from './model-endpoint.mjs';

export const defaultModel = 'claude-sonnet-4-6';
const maxProfiles = 20;
const nameKey = (name) => name.normalize('NFKC').toLowerCase();

function profileName(input) {
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name || name.length > 40 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) {
    throw new Problem(400, '请填写 1 至 40 个字符的配置名称。');
  }
  return name;
}

function findProfile(set, id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{22}$/.test(id)) throw new Problem(400, '模型配置 ID 无效。');
  const selected = set.profiles.find((item) => item.id === id);
  if (!selected) throw new Problem(409, '模型配置已更改，请重新打开设置。');
  return selected;
}

function check(config) {
  const { provider, baseURL } = normalizeEndpoint(config);
  const { model, apiKey } = config;
  if (provider === 'pingstream') {
    if (typeof model !== 'string' || !/^claude-[a-z0-9][a-z0-9._-]{0,172}$/i.test(model)
      || typeof apiKey !== 'string' || !/^[a-zA-Z0-9._~+/-]{12,4096}={0,2}$/.test(apiKey)) {
      throw new Problem(400, '请检查 PingStream 密钥和 Claude 模型名称。');
    }
  } else if (typeof model !== 'string' || !model || model.length > 180 || model !== model.trim()
    || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(model) || typeof apiKey !== 'string' || !/^[!-~]{0,4096}$/.test(apiKey)) {
    throw new Problem(400, '请检查模型 ID 和 API 密钥。');
  }
  return { provider, baseURL, apiKey, model, disableNonessentialTraffic: true };
}

function sameService(a, b) {
  return a.provider === b.provider && a.baseURL === b.baseURL;
}

// 账号关联和模型配置独立于短期登录缓存。持久化身份索引用 HMAC，显示名和凭据用不同的派生密钥。
export function accountModels(file, master, origin) {
  if (!Buffer.isBuffer(master) || master.length !== 32) throw new Error('模型存储密钥无效。');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON;');
  db.exec('CREATE TABLE IF NOT EXISTS links (quicker TEXT PRIMARY KEY, alinko TEXT NOT NULL UNIQUE, label BLOB NOT NULL);'
    + 'CREATE TABLE IF NOT EXISTS profiles (owner TEXT PRIMARY KEY, payload BLOB NOT NULL);'
    + 'CREATE TABLE IF NOT EXISTS profile_sets (owner TEXT PRIMARY KEY REFERENCES profiles(owner) ON DELETE CASCADE, payload BLOB NOT NULL);'
    + 'CREATE TABLE IF NOT EXISTS endpoint_profiles (owner TEXT PRIMARY KEY, payload BLOB NOT NULL);');
  // 回退旧服务时，它不认识多地址配置。阻止旧版在首次配置、转入暂存项或切换模型时覆盖现有集合。
  for (const operation of ['INSERT', 'UPDATE', 'DELETE']) {
    const row = operation === 'DELETE' ? 'OLD' : 'NEW';
    db.exec('CREATE TRIGGER IF NOT EXISTS protect_endpoint_' + operation + ' BEFORE ' + operation + ' ON profiles '
      + 'WHEN EXISTS (SELECT 1 FROM endpoint_profiles WHERE owner=' + row + '.owner) '
      + "BEGIN SELECT RAISE(ABORT, 'Upgrade required for custom model profiles'); END;");
  }
  const owner = (domain, id) => {
    if (typeof id !== 'string' || !id || id.length > 512) throw new Error('账号标识无效。');
    return createHmac('sha256', master).update(JSON.stringify(['quicker-agent-v1', origin, domain, id])).digest('hex');
  };
  const qid = (session) => owner('quicker', session.accountId);
  const aid = (sub) => owner('https://account.alinko.cc', sub);
  const stagedId = (username) => owner('pending-quicker', username.trim().toLowerCase());
  const key = (purpose) => hkdfSync('sha256', master, origin, 'agent-v1/' + purpose, 32);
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
  const endpoints = db.prepare('SELECT payload FROM endpoint_profiles WHERE owner=?');
  const collection = db.prepare('SELECT p.payload, s.payload AS extra FROM profiles p LEFT JOIN profile_sets s ON p.owner=s.owner WHERE p.owner=?');
  const labelKey = (q, a) => 'label/' + q + '/' + a;
  function save(id, input, update = false) {
    if (endpoints.get(id)) throw new Problem(409, '该账号已有模型配置。');
    const config = check(input);
    if (config.provider !== 'pingstream') throw new Problem(400, '请通过模型配置添加自定义服务。');
    const data = seal('model/' + id, config);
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
  // 先读取独立的多地址配置。旧表只允许存放 PingStream，防止旧版误用其他服务的密钥。
  function readSet(id) {
    const custom = endpoints.get(id);
    if (custom) return unseal('endpoints/' + id, custom.payload);
    const row = collection.get(id);
    if (!row) return { profiles: [] };
    const active = check(unseal('model/' + id, row.payload));
    if (!row.extra) {
      // 原始密文包含随机 IV，读取旧配置时无需迁移写库，也不会暴露账号 ID。
      const profileId = createHash('sha256').update(row.payload).digest('base64url').slice(0, 22);
      return { profileId, profiles: [{ id: profileId, name: 'PingStream', ...active }] };
    }
    const set = unseal('model-set/' + id, row.extra);
    Object.assign(findProfile(set, set.profileId), active);
    for (const item of set.profiles) Object.assign(item, normalizeEndpoint(item));
    return set;
  }
  function writeSet(id, set) {
    // 同一个事务内先解除旧版写保护。任一步异常时集合和保护均随事务回滚。
    db.prepare('DELETE FROM endpoint_profiles WHERE owner=?').run(id);
    if (!set.profiles.length) {
      db.prepare('DELETE FROM profiles WHERE owner=?').run(id);
      return;
    }
    const active = findProfile(set, set.profileId);
    if (active.provider === 'pingstream') save(id, active, Boolean(profile.get(id)));
    else db.prepare('DELETE FROM profiles WHERE owner=?').run(id);
    if (set.profiles.some((item) => item.provider !== 'pingstream')) {
      db.prepare('DELETE FROM profile_sets WHERE owner=?').run(id);
      db.prepare('INSERT INTO endpoint_profiles(owner,payload) VALUES(?,?)').run(id, seal('endpoints/' + id, set));
      return;
    }
    const profiles = set.profiles.map((item) => item === active ? { id: item.id, name: item.name } : item);
    db.prepare('INSERT INTO profile_sets(owner,payload) VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET payload=excluded.payload')
      .run(id, seal('model-set/' + id, { profileId: set.profileId, profiles }));
  }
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
    const set = readSet(entry.alinko);
    const profiles = set.profiles.map(({ id, name, model, provider, baseURL }) => ({ id, name, model, provider, baseURL }));
    const active = profiles.find((item) => item.id === set.profileId);
    return { linked: true, name, configured: Boolean(active), profiles,
      ...(active && { profileId: active.id, model: active.model, provider: active.provider, baseURL: active.baseURL }) };
  }
  function credentials(session, profileId, allowInactive = false) {
    const set = readSet(link(session).alinko);
    if (!set.profileId) throw new Problem(403, '当前 Alinko 账号还没有配置模型。');
    const selected = findProfile(set, profileId === undefined ? set.profileId : profileId);
    if (selected.id !== set.profileId && !allowInactive) throw new Problem(409, '当前模型配置已切换，请重新打开设置。');
    return check(selected);
  }
  function updateSet(session, change) {
    return atomic(() => {
      const id = link(session).alinko;
      const set = readSet(id);
      change(set);
      writeSet(id, set);
      return status(session);
    });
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
      return updateSet(session, (set) => {
        if (!set.profileId) throw new Problem(403, '当前 Alinko 账号还没有配置模型。');
        const active = findProfile(set, set.profileId);
        if (active.provider !== 'pingstream') throw new Problem(409, '请使用新版模型设置修改自定义服务。');
        active.model = model;
      });
    },
    saveProfile(session, input) {
      return updateSet(session, (set) => {
        const selected = input.id === undefined ? null : findProfile(set, input.id);
        if (!selected && set.profiles.length >= maxProfiles) throw new Problem(409, '每个账号最多保存 20 个模型配置。');
        // 兼容旧版显式别名。新版只标识模型和地址，允许同一模型使用多种地址或凭据。
        const name = input.name === undefined ? selected?.name ?? input.model : profileName(input.name);
        if (input.name !== undefined && set.profiles.some((item) => item !== selected && nameKey(item.name) === nameKey(name))) {
          throw new Problem(409, '该配置名称已存在。');
        }
        const source = input.copyFrom === undefined ? null : findProfile(set, input.copyFrom);
        const endpoint = normalizeEndpoint(input, selected ?? source ?? undefined);
        let apiKey = input.apiKey;
        if (source) {
          if (selected || apiKey !== undefined) throw new Problem(400, '只可在新建配置时选择一种密钥来源。');
          if (!sameService(endpoint, source)) throw new Problem(400, '不同服务地址或协议之间不能复用密钥。');
          apiKey = source.apiKey;
        } else if (apiKey === undefined) {
          if (selected && !sameService(endpoint, selected)) throw new Problem(400, '修改服务地址或协议后请重新填写密钥。');
          apiKey = selected?.apiKey ?? '';
        }
        const config = check({ ...endpoint, model: input.model, apiKey });
        const item = selected ?? {};
        // 地址或协议变化后旧页面必须重新确认目标，不能继续用旧 ID 发送会话。
        if (!selected || !sameService(endpoint, selected)) item.id = randomBytes(16).toString('base64url');
        Object.assign(item, { name, ...config });
        if (!selected) set.profiles.push(item);
        set.profileId = item.id;
      });
    },
    selectProfile(session, id) {
      return updateSet(session, (set) => { set.profileId = findProfile(set, id).id; });
    },
    deleteProfile(session, id) {
      return updateSet(session, (set) => {
        const selected = findProfile(set, id);
        set.profiles.splice(set.profiles.indexOf(selected), 1);
        if (set.profileId === id) set.profileId = set.profiles[0]?.id;
      });
    },
    close() { db.close(); },
  };
}
