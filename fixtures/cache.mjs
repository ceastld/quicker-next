import { actionId, flowId, flowContent, generation, createMockQuicker } from './quicker.mjs';

export function cacheFixture() {
  const legacy = createMockQuicker();
  legacy.options.viewerExamples = true;
  const calls = [];
  const action = (revision) => ({
    ItemId: actionId, ItemType: 1, BaseRevision: revision, ItemDataPath: 'big/action-' + revision,
    ItemMetadata: JSON.stringify({ title: '示例动作 ' + revision }),
  });
  const flow = (revision) => ({
    ItemId: flowId, ItemType: 1, BaseRevision: revision,
    ItemMetadata: JSON.stringify({ title: '整理选中文本 ' + revision, icon: 'fa:Light_FileAlt:#83bffa' }),
    ItemData: flowContent.replace('整理选中文本', '整理选中文本 ' + revision),
  });
  const panelId = '239c2584-4ef1-48e6-87e8-158727c71e42';
  const panel = (revision) => ({ ItemId: panelId, ItemType: 14, BaseRevision: revision,
    ItemMetadata: '{"logicalId":"panel:common"}', ItemDataPath: 'panel-' + revision });
  const state = { calls, action, flow, panel, items: [flow(1), action(1), panel(1)], changes: [],
    stop: null, fail: false, reject: false, expiry: Date.now() + 10 * 86400_000 };
  let timestamp = 1700000000000;
  async function fetcher(url, request) {
    const endpoint = new URL(url).pathname.split('/').at(-1);
    const input = request.body && JSON.parse(request.body);
    calls.push(endpoint);
    if (endpoint === 'authenticate2') {
      const result = await legacy.fetcher(url, request);
      if (!result.ok) return result;
      const data = await result.json();
      if (state.expiry) data.data.UserInfo.TokenExpireTimeUtc = new Date(state.expiry).toISOString();
      return Response.json(data);
    }
    if (!url.includes('/api/Sync/')) return legacy.fetcher(url, request);
    if (state.reject || request.headers.Authorization !== 'Bearer private-upstream-token') return Response.json({}, { status: 401 });
    if (state.fail) return Response.json({}, { status: 503 });
    const respond = (body) => Response.json({ isSuccess: true, data: {
      StoreGenerationId: generation, ServerTimestamp: ++timestamp, ...body,
    } });
    if (state.stop) return respond({ Stop: state.stop });
    if (endpoint === 'Pull') {
      const start = input.ContinueToken || 0;
      const next = start + input.PageSize;
      return respond({ HasMore: next < state.items.length, ContinueToken: next, Items: state.items.slice(start, next) });
    }
    if (endpoint === 'CheckForUpdates') return respond({ HasUpdates: Boolean(state.changes.length) });
    if (endpoint === 'Sync') {
      if (input.UpdatedItems.length || input.LocalItemsSinceBaseline.length) throw new Error('不能上传');
      return respond({ Server2PcItems: state.changes.splice(0) });
    }
    if (endpoint === 'LoadItemContents') return respond({ Items: input.Items.map((item) => ({
      ...item, ItemData: item.ItemId === panelId ? JSON.stringify({
        schemaVersion: 2,
        groupDefinitions: [{ id: actionId, name: '工具 ' + item.Revision }],
        entries: [{ actionId: flowId, groupId: actionId }, { actionId, groupId: actionId, isPinned: true }],
      }) : JSON.stringify({ id: actionId, operationType: 'Input.SendText', presentation: { title: '示例动作 ' + item.Revision },
        operationPayload: { text: '缓存内容 ' + item.Revision } }),
    })) });
    throw new Error('未知同步接口');
  }
  return { state, fetcher, legacy };
}
