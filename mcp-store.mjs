import { createHmac, createCipheriv, createDecipheriv, randomBytes, randomUUID, hkdfSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Problem } from './quicker.mjs';

const lifetime = 90 * 86400_000;
const missing = () => new Problem(404, '找不到这个 MCP 草稿，请核对账号或密钥。');

// 仅存 MCP 专用令牌的摘要。长期账号授权单独加密，解密时还需要请求携带的原始 MCP 密钥。
export async function openMcpStore(dir, origin) {
  if (dir instanceof URL) dir = fileURLToPath(dir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'master');
  try {
    await writeFile(file, randomBytes(32), { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return mcpStore(join(dir, 'drafts.sqlite'), await readFile(file), origin);
}

export function mcpStore(file = ':memory:', master = randomBytes(32), origin = 'demo', now = Date.now) {
  if (master.length !== 32) throw new Error('MCP 存储密钥无效。');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=3000;');
  db.exec('CREATE TABLE IF NOT EXISTS tokens (id TEXT PRIMARY KEY, owner TEXT NOT NULL, label TEXT NOT NULL, '
    + 'digest TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL);'
    + 'CREATE INDEX IF NOT EXISTS by_owner ON tokens(owner);'
    + 'CREATE TABLE IF NOT EXISTS drafts (id TEXT PRIMARY KEY, space TEXT NOT NULL REFERENCES tokens(id) ON DELETE CASCADE, '
    + 'revision INTEGER NOT NULL, updated INTEGER NOT NULL, data BLOB NOT NULL);'
    + 'CREATE INDEX IF NOT EXISTS by_space ON drafts(space);'
    + 'CREATE TABLE IF NOT EXISTS account_grants (space TEXT PRIMARY KEY REFERENCES tokens(id) ON DELETE CASCADE, '
    + 'version TEXT NOT NULL, scope TEXT NOT NULL, days INTEGER NOT NULL, expires INTEGER NOT NULL, data BLOB NOT NULL)');
  const digest = (kind, value) => createHmac('sha256', master).update(JSON.stringify([origin, kind, value])).digest('hex');
  const owner = (id) => digest('account', id);
  const key = (space) => hkdfSync('sha256', master, origin, 'mcp-draft-v1/' + space, 32);
  const aad = (id, revision) => Buffer.from(id + '/' + revision);
  function encrypt(secret, context, data) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', secret, iv);
    cipher.setAAD(context);
    const bytes = cipher.update(JSON.stringify(data), 'utf8');
    const tail = cipher.final();
    return Buffer.concat([iv, cipher.getAuthTag(), bytes, tail]);
  }
  function decrypt(secret, context, data) {
    const cipher = createDecipheriv('aes-256-gcm', secret, data.subarray(0, 12));
    cipher.setAAD(context);
    cipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]));
  }
  const seal = (space, id, revision, data) => encrypt(key(space), aad(id, revision), data);
  function read({ id, space, revision, updated, data }) {
    return { id, revision, updated, ...decrypt(key(space), aad(id, revision), data) };
  }
  function prune() {
    db.prepare('DELETE FROM tokens WHERE expires <= ?').run(now());
    db.prepare('DELETE FROM account_grants WHERE expires <= ?').run(now());
  }
  prune();
  const clock = setInterval(prune, 3600_000).unref();
  function issue(accountId, label) {
    if (!accountId || typeof label !== 'string' || !label.trim() || label.length > 48 || /\p{C}/u.test(label)) {
      throw new Problem(400, '请填写 1 到 48 个字符的密钥名称。');
    }
    prune();
    if (db.prepare('SELECT COUNT(*) AS n FROM tokens WHERE owner=?').get(owner(accountId)).n >= 5) {
      throw new Problem(409, '最多保留 5 个 MCP 密钥。');
    }
    const token = 'qn_mcp_' + randomBytes(32).toString('base64url');
    const id = randomUUID(), expires = now() + lifetime;
    db.prepare('INSERT INTO tokens VALUES(?,?,?,?,?)').run(id, owner(accountId), label.trim(), digest('token', token), expires);
    return { token, id, expires };
  }
  const bearer = header => /^Bearer (qn_mcp_[\w-]{43})$/i.exec(header ?? '')?.[1];
  function authenticate(header) {
    const token = bearer(header);
    return token && db.prepare('SELECT id FROM tokens WHERE digest=? AND expires>?').get(digest('token', token), now())?.id;
  }

  const grantKey = (token, space) => hkdfSync('sha256', token, master, JSON.stringify(['mcp-access-v1', origin, space]), 32);
  const grantContext = ({ space, version, scope, days, expires, owner }) =>
    Buffer.from(JSON.stringify([space, version, scope, days, expires, owner]));
  function saveGrant(session, space, scope, days, token) {
    if (!['save', 'publish'].includes(scope) || ![30, 90].includes(days) || typeof token !== 'string'
        || authenticate('Bearer ' + token) !== space) throw new Problem(403, '请填写与该授权对应的 MCP 密钥。');
    const account = owner(session.accountId);
    const slot = db.prepare('SELECT expires FROM tokens WHERE id=? AND owner=?').get(space, account);
    if (!slot || !session.token || session.expiresAt <= now()) throw missing();
    const expires = Math.min(slot.expires, now() + days * 86400_000,
      Number.isFinite(session.expiry) ? session.expiry : Infinity);
    if (expires <= now()) throw new Problem(403, 'Quicker 授权已过期，请重新登录。');
    const version = randomUUID();
    const context = grantContext({ space, version, scope, days, expires, owner: account });
    const data = encrypt(grantKey(token, space), context,
      { accountId: session.accountId, token: session.token, isPro: session.isPro });
    db.prepare('INSERT OR REPLACE INTO account_grants(space,version,scope,days,expires,data) VALUES(?,?,?,?,?,?)')
      .run(space, version, scope, days, expires, data);
  }
  function grantInfo(space) {
    return db.prepare('SELECT g.version,g.scope,g.days,g.expires,t.label FROM account_grants g '
      + 'JOIN tokens t ON t.id=g.space WHERE g.space=? AND g.expires>? AND t.expires>=g.expires').get(space, now());
  }
  function clearGrant(space, version) {
    if (version) db.prepare('DELETE FROM account_grants WHERE space=? AND version=?').run(space, version);
    else db.prepare('DELETE FROM account_grants WHERE space=?').run(space);
  }
  function openGrant(space, version, authorization) {
    if (authenticate(authorization) !== space) return null;
    const row = db.prepare('SELECT g.*,t.owner FROM account_grants g JOIN tokens t ON t.id=g.space '
      + 'WHERE g.space=? AND g.version=? AND g.expires>? AND t.expires>=g.expires').get(space, version, now());
    if (!row) return null;
    try {
      const account = decrypt(grantKey(bearer(authorization), space), grantContext(row), row.data);
      if (owner(account.accountId) === row.owner && account.token) return account;
    } catch {
      // 授权数据损坏或元信息不匹配，不回退到浏览器登录。
    }
    clearGrant(space, version);
    return null;
  }
  function revoke(accountId, id) {
    const result = db.prepare('DELETE FROM tokens WHERE id=? AND owner=?').run(id, owner(accountId));
    if (!result.changes) throw missing();
  }
  function get(space, id) {
    const row = db.prepare('SELECT * FROM drafts WHERE id=? AND space=?').get(id, space);
    if (!row) throw missing();
    return read(row);
  }
  function list(space) {
    return db.prepare('SELECT * FROM drafts WHERE space=? ORDER BY updated DESC').all(space).map((row) => {
      const { id, revision, updated, plan } = read(row);
      return { id, revision, updated, title: plan.title };
    });
  }
  function write(space, data, id, revision) {
    const updated = now();
    if (!id) {
      if (db.prepare('SELECT COUNT(*) AS n FROM drafts WHERE space=?').get(space).n >= 30) {
        throw new Problem(409, '每个密钥最多保存 30 个草稿，请在网页清理旧稿或更新已有草稿。');
      }
      id = randomUUID();
      db.prepare('INSERT INTO drafts VALUES(?,?,1,?,?)').run(id, space, updated, seal(space, id, 1, data));
    } else {
      const row = db.prepare('UPDATE drafts SET revision=revision+1,updated=?,data=? WHERE id=? AND space=? AND revision=?')
        .run(updated, seal(space, id, revision + 1, data), id, space, revision);
      if (!row.changes) {
        get(space, id);
        throw new Problem(409, '草稿已更新，请先用 get_action 获取最新版本。');
      }
    }
    return { id, updated, revision: (revision ?? 0) + 1 };
  }
  function manage(accountId, action, body) {
    if (!accountId) throw new Problem(403, '请重新登录后管理 MCP 密钥。');
    if (action === 'issue') return issue(accountId, body.label);
    if (action === 'revoke' && typeof body.id === 'string') {
      revoke(accountId, body.id);
      return {};
    }
    const spaces = db.prepare('SELECT id,label,expires FROM tokens WHERE owner=? AND expires>? ORDER BY expires DESC')
      .all(owner(accountId), now());
    if (action === 'list') return { spaces: spaces.map((row) => ({ ...row, drafts: list(row.id) })) };
    if (typeof body.id === 'string' && ['open', 'remove'].includes(action)) {
      const row = db.prepare('SELECT * FROM drafts WHERE id=?').get(body.id);
      if (!row || !spaces.some((space) => space.id === row.space)) throw missing();
      if (action === 'open') return read(row);
      return remove(row.space, body);
    }
    throw new Problem(400, '无效的 MCP 请求。');
  }
  function remove(space, { id, revision }) {
    if (typeof id !== 'string' || get(space, id).revision !== revision) throw new Problem(409, '草稿已更新，请重新打开 MCP 面板。');
    db.prepare('DELETE FROM drafts WHERE id=? AND space=? AND revision=?').run(id, space, revision);
    return {};
  }
  // 独立签发的密钥没有对应的网站账号，持有者也能在网页清理自己的草稿或注销该密钥。
  function selfService(header, input) {
    const space = authenticate(header);
    if (!space) throw new Problem(401, '无法读取草稿，请检查密钥和链接。');
    if (input.action === 'remove') return remove(space, input);
    if (input.action !== 'revoke' || input.confirmed !== true) throw new Problem(400, '无效的 MCP 请求。');
    db.prepare('DELETE FROM tokens WHERE id=?').run(space);
    return {};
  }
  return { issue, authenticate, revoke, manage, selfService, list, get, write,
    saveGrant, grantInfo, clearGrant, openGrant, close() { clearInterval(clock); db.close(); } };
}
