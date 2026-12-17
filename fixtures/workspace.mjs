import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createWebServer } from '../server.mjs';
import { createQuickerClient } from '../quicker.mjs';
import { actionId, actionContent, programId, programContent, createMockQuicker, generation } from './quicker.mjs';

// 使用真实 HTTP 路由和 Sync V5 编解码，所有上游请求只在内存中处理。
export async function mockWorkspace(port, options) {
  const mock = createMockQuicker();
  let timestamp = 100;
  const writes = [];
  const rows = new Map();
  for (const [ItemId, ItemType, ItemData, title] of [
    [actionId, 1, actionContent, '示例动作'], [programId, 2, programContent, '示例子程序'],
  ]) {
    rows.set(ItemId, { ItemId, ItemType, ItemData, BaseRevision: 7, ServerTimestamp: 95,
      ItemMetadata: '{"Title":"' + title + '","Unknown":9007199254740993}', ReferencedItems: '[]' });
  }
  function sync(data) {
    return Response.json({ IsSuccess: true, Data: { StoreGenerationId: mock.options.generation ?? generation,
      ServerTimestamp: timestamp, ...data } });
  }
  async function fetcher(url, request) {
    if (!url.includes('/api/Sync/')) return mock.fetcher(url, request);
    if (request.headers.Authorization !== 'Bearer private-upstream-token') {
      return Response.json({ IsSuccess: false }, { status: 401 });
    }
    const input = JSON.parse(request.body);
    if (url.endsWith('/Pull')) return sync({ HasMore: false, Items: [...rows.values()] });
    if (url.endsWith('/CheckForUpdates')) return sync({ HasUpdates: input.BaselineTimestamp < timestamp });
    if (!url.endsWith('/Sync')) throw new Error('unexpected route');
    if (!input.UpdatedItems.length) {
      return sync({ Server2PcItems: [...rows.values()].filter((row) => row.ServerTimestamp > input.BaselineTimestamp) });
    }
    const fresh = (v) => v.ItemType === 1 && v.BaseRevision === 0 && !rows.has(v.ItemId);
    if (mock.options.saveConflict || input.UpdatedItems.some((v) => !fresh(v) && rows.get(v.ItemId)?.BaseRevision !== v.BaseRevision)) {
      return sync({ HasConflicts: true });
    }
    const receipts = input.UpdatedItems.map((change) => {
      if (fresh(change)) rows.set(change.ItemId, { BaseRevision: 0 });
      const row = rows.get(change.ItemId);
      writes.push(change);
      Object.assign(row, change, { BaseRevision: row.BaseRevision + 1, ServerTimestamp: ++timestamp });
      if (mock.options.mismatch) row.ItemData = '{}';
      return { ItemId: row.ItemId, Revision: row.BaseRevision, SyncResult: 1, ServerTimestamp: timestamp };
    });
    return sync({ Pc2ServerResults: mock.options.lostReceipt ? [] : receipts });
  }
  if (!port) {
    const reservation = createServer().listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    port = reservation.address().port;
    await new Promise((resolve) => reservation.close(resolve));
  }
  const origin = 'http://127.0.0.1:' + port;
  const client = createQuickerClient({ fetcher, deviceId: randomUUID() });
  const server = createWebServer(client, origin, options).listen(port, '127.0.0.1');
  await once(server, 'listening');
  return { origin, rows, writes, ...mock, close: () => new Promise((resolve) => server.close(resolve)) };
}
