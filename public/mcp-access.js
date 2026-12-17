import { t } from './i18n.js';

const day = 86400_000;
export const validKey = value => /^qn_mcp_[\w-]{43}$/.test(value);

// 新密钥从签发起有效 90 天。独立授权可以超过网页会话，但不能超过账号授权期限。
export function grantExpiry({ days, keyExpires, sessionExpires, accountExpires }, now = Date.now()) {
  const expiry = keyExpires ?? now + 90 * day;
  if (!days) return Number.isFinite(sessionExpires) ? Math.min(expiry, sessionExpires) : undefined;
  return Math.min(expiry, now + days * day, accountExpires ?? Infinity);
}

export async function saveKeyAccess({ id, label, scope, days = 0, mcpKey }, { command, current, onIssued }) {
  if (!current()) return;
  if (id == null) {
    const issued = await command('issue', { label });
    if (!current()) return;
    id = issued.id;
    mcpKey = issued.token;
    // 创建与授权是两次请求。先交付仅此一次可见的密钥，授权失败时可直接重试。
    onIssued({ id, token: issued.token, expires: issued.expires, label });
    if (!current()) return;
    if (scope === 'draft') return { id, access: { scope } };
  }
  const input = { id, scope, days: scope === 'draft' ? 0 : days, confirmed: true };
  if (input.days === 30 || input.days === 90) {
    const key = typeof mcpKey === 'string' ? mcpKey.trim() : '';
    if (!validKey(key)) throw Object.assign(new Error(t('请填写与该授权对应的 MCP 密钥。')), { name: 'InvalidMcpKey' });
    input.mcpKey = key;
  }
  const result = await command('authorize', input);
  if (!current()) return;
  return { id, access: result.access };
}
