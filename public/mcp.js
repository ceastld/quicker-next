import { t } from './i18n.js';

export const endpoint = location.origin + '/mcp';
const codex = '[mcp_servers.quicker_next]\nurl = "' + endpoint + '"\nbearer_token_env_var = "QUICKER_NEXT_MCP_KEY"';

// 已有的 MCP 密钥仅在当前工作台使用。永远不附带网站 Cookie，不进入链接和本地存储。
export async function readWithKey(key, id) {
  const response = await fetch('/mcp', {
    method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      Authorization: 'Bearer ' + key, 'MCP-Protocol-Version': '2025-11-25' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name: id ? 'get_action' : 'list_actions', arguments: id ? { id, includeNative: true } : {},
    } }),
  });
  const { result } = await response.json();
  if (!response.ok || !result?.structuredContent) throw new Error(t('无法读取草稿，请检查密钥和链接。'));
  return result.structuredContent;
}

export async function manageWithKey(key, body) {
  const response = await fetch('/api/mcp/self', {
    method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(t((await response.json()).error));
}

export const formats = {
  Codex: codex,
  JSON: JSON.stringify({ mcpServers: { quicker_next: { type: 'http', url: endpoint,
    headers: { Authorization: 'Bearer <API_KEY>' } } } }, null, 2),
  HTTP: 'POST ' + endpoint + '\nAuthorization: Bearer <API_KEY>\nContent-Type: application/json\nAccept: application/json, text/event-stream',
};

const sample = { title: 'Hello, Quicker', steps: [{ runner: 'sys:notify', inputs: { msg: 'Hello!' } }] };
export const tools = [
  ['search_modules', '搜索动作可用的步骤模块。', { query: 'notify' }],
  ['describe_module', '查看模块参数、选项和输出变量。', { runner: 'sys:notify' }],
  ['validate_action', '检查变量和步骤，返回风险提示。', { plan: sample }],
  ['write_action', '新建草稿，或带上 ID 和版本号更新已有草稿。', { plan: sample }],
  ['list_actions', '列出当前密钥的草稿和编辑链接。', {}],
  ['get_action', '读取草稿的最新版本与原生 JSON。', { id: '<DRAFT_ID>', includeNative: true }],
  ['get_account_access', '检查账号权限、有效期和授权入口。', {}],
  ['list_account_actions', '按名称或 ID 查找账号动作。', { query: 'Hello' }],
  ['get_account_action', '读取账号动作的原生 JSON 和版本标识。', { actionId: '<ACTION_ID>' }],
  ['prepare_save', '预览保存。更新已有动作时加上 actionId 和 etag。', { draftId: '<DRAFT_ID>', draftRevision: 1 }],
  ['save_action', '确认预览后写入账号并回读，不会发布。', { ticket: '<SAVE_TICKET>', confirmed: true }],
  ['get_publication', '查询当前分享版本、范围和依赖。', { actionId: '<ACTION_ID>' }],
  ['prepare_publish', '预览分享。首发版本填 0，更新时填当前分享版本和 changeLog。',
    { actionId: '<ACTION_ID>', etag: '<ETAG>', expectedRevision: 0, isPublic: true, description: 'Hello, Quicker' }],
  ['publish_action', '单独确认可见范围和依赖后，首次发布或更新原分享。', { ticket: '<PUBLISH_TICKET>', confirmed: true }],
];
export const writeLabels = { write_action: '写入草稿', save_action: '保存到账号', publish_action: '发布分享' };
export const pages = { overview: '接入配置', keys: 'API 密钥', drafts: '动作草稿', tools: '工具目录' };
