import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { mockWorkspace } from '../fixtures/workspace.mjs';
import { actionId, generation, programId } from '../fixtures/quicker.mjs';
import { createQuickerClient } from '../quicker.mjs';
import { refresh, restoredCatalog, snapshot } from '../cache.mjs';
import { programCommand } from '../program-service.mjs';
import { newAction } from '../public/studio-model.js';

async function workspace(t) {
  const site = await mockWorkspace();
  t.after(site.close);
  async function login() {
    let cookie, session;
    async function send(path, body) {
      const headers = { Origin: site.origin, 'Content-Type': 'application/json' };
      if (cookie) Object.assign(headers, { Cookie: cookie, 'X-Quicker-Session': session });
      const response = await fetch(site.origin + '/api/' + path, {
        method: 'POST', headers, body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw Object.assign(new Error(data.error), { status: response.status });
      if (path === 'login') {
        cookie = response.headers.get('set-cookie').split(';')[0];
        session = response.headers.get('x-quicker-session');
      }
      return data;
    }
    await send('login', { token: 'one-shot' });
    const { version } = await send('catalog/refresh', {});
    return {
      send, prepare: (action) => send('program/prepare', { create: true, content: JSON.stringify(action) }),
      apply: (ticket) => send('program/apply', { ticket, version, confirmed: true }),
    };
  }
  return { ...site, login };
}

test('空账号可首次创建组合动作，沿用编辑器 UUID，回读云端版本后转入现有保存流程', async (t) => {
  const site = await workspace(t);
  site.rows.clear();
  const { prepare, apply, send } = await site.login();
  const action = newAction(true);
  action.options = { doNotClosePanel: true };
  action.settings = { skipCheckUpdate: false };
  const { id, presentation } = action;
  const { ticket, preview, key } = await prepare(action);
  assert.equal(key, '1:' + id);
  assert.equal(preview.create, true);
  assert.equal(preview.id, id);
  assert.equal(preview.title, presentation.title);
  assert.equal(preview.revision, 0);
  assert.ok(preview.changes.includes('operationPayload'));
  assert.ok(preview.details[0].after > 0);
  assert.equal(site.writes.length, 0);
  assert.doesNotMatch(JSON.stringify(preview), /stepRunnerKey|inputParams|private-upstream-token/);
  const { entry, catalog, content } = await apply(ticket);
  assert.equal(entry.key, key);
  assert.equal(entry.revision, 1);
  assert.ok(entry.etag);
  assert.deepEqual(catalog.changes, [entry]);
  assert.equal(site.writes.length, 1);
  const [upload] = site.writes;
  const { ChangeToken, LastUpdateTimeUtc, ItemMetadata, ItemData, ...fields } = upload;
  assert.deepEqual(fields, {
    ItemId: id, ItemType: 1, BaseRevision: 0, ServerTimestamp: 0, IsDeleted: false,
    ItemDataPath: null, TemplateId: null, ReferencedItems: null, LastUpdateDevice: null,
  });
  assert.deepEqual(JSON.parse(ItemMetadata), { ...presentation, tags: [] });
  assert.equal(content, ItemData);
  assert.equal(Buffer.byteLength(content), preview.bytes);
  assert.ok(ChangeToken && ChangeToken !== id && ChangeToken !== ticket);
  const { metadata, ...back } = JSON.parse(content);
  assert.deepEqual(back, action);
  assert.equal(metadata.createTimeUtc, metadata.lastEditTimeUtc);
  assert.ok(Date.parse(metadata.createTimeUtc) <= Date.parse(LastUpdateTimeUtc));
  await assert.rejects(apply(ticket), { status: 409 });
  await assert.rejects(prepare(action), { status: 409 });
  const edited = JSON.parse(content);
  edited.presentation.title = '修改新动作';
  const second = await send('program/prepare', { key, etag: entry.etag, content: JSON.stringify(edited) });
  const saved = await apply(second.ticket);
  assert.equal(saved.entry.revision, 2);
  assert.equal(saved.entry.title, '修改新动作');
  assert.equal(JSON.parse(saved.content).metadata.createTimeUtc, metadata.createTimeUtc);
  assert.equal(site.writes[1].BaseRevision, 1);
});

test('仅新建模板可首写，拒绝冒用现有条目、墓碑、共享或内置身份和无效步骤', async (t) => {
  const site = await workspace(t);
  const deleted = randomUUID(), hidden = randomUUID();
  site.rows.set(deleted, { ItemId: deleted, IsDeleted: true });
  site.rows.set(hidden, { ItemId: hidden, ItemType: 99, BaseRevision: 2 });
  const { prepare, send } = await site.login();
  const action = newAction();
  for (const id of [actionId, programId, deleted, hidden]) await assert.rejects(prepare({ ...action, id }), { status: 409 });
  for (const change of [
    { id: '' }, { id: '00000000-0000-0000-0000-000000000000' }, { isBuiltIn: true }, { sharedActionInfo: {} },
    { templateId: randomUUID() }, { externalImport: true }, { metadata: {} }, { operationType: 'Input.SendText' },
    { presentation: { title: '  ' } }, { presentation: { title: 'a'.repeat(401) } }, { ID: randomUUID() },
    { operationPayload: { ...action.operationPayload, payloadType: 'xSubProgram' } },
    { operationPayload: { ...action.operationPayload, steps: [{}] } },
    { operationPayload: { ...action.operationPayload, subPrograms: [{ isProtected: true }] } },
  ]) await assert.rejects(prepare({ ...action, ...change }), { status: 422 });
  const content = JSON.stringify(action);
  await assert.rejects(send('program/prepare', { create: true, content, key: '1:' + actionId }), { status: 422 });
  await assert.rejects(send('program/prepare', { create: true, content: '{"id":"bad",' + content.slice(1) }), { status: 422 });
  assert.equal(site.writes.length, 0);
});

test('提交必须绑定本次会话、明确确认且预览后不可更换同步世代或冒用同 ID', async (t) => {
  const site = await workspace(t);
  const a = await site.login(), b = await site.login();
  const action = newAction();
  const { ticket } = await a.prepare(action);
  await assert.rejects(b.apply(ticket), { status: 409 });
  await assert.rejects(a.send('program/apply', { ticket }), { status: 409 });
  const second = await a.prepare(action);
  await assert.rejects(a.apply(ticket), { status: 409 });
  site.rows.set(action.id, { ...site.rows.get(actionId), ItemId: action.id, ServerTimestamp: 101 });
  await assert.rejects(a.apply(second.ticket), { status: 409 });
  const third = await a.prepare(newAction());
  site.options.generation = randomUUID();
  await assert.rejects(a.apply(third.ticket), { status: 409 });
  assert.equal(site.writes.length, 0);
});

test('回执丢失时只读回原 ID，相同正文确认成功，正文不符或服务端冲突不重试', async (t) => {
  const site = await workspace(t);
  const { prepare, apply } = await site.login();
  site.options.lostReceipt = true;
  const action = newAction();
  const { ticket } = await prepare(action);
  assert.equal((await apply(ticket)).entry.id, action.id);
  await assert.rejects(apply(ticket), { status: 409 });
  site.options.mismatch = true;
  const another = newAction();
  const second = await prepare(another);
  await assert.rejects(apply(second.ticket), { status: 502 });
  await assert.rejects(prepare(another), { status: 409 });
  site.options.saveConflict = true;
  const third = await prepare(newAction());
  await assert.rejects(apply(third.ticket), { status: 409 });
  assert.equal(site.writes.length, 2);
});

test('增量暂缺时只整拉一次，按回执的实际版本回读外置正文，仍不可见时保留未决 ID', async () => {
  for (const visible of [true, false]) {
    const requests = [];
    let upload;
    const client = createQuickerClient({ deviceId: randomUUID(), fetcher: async (url, init) => {
      const { UpdatedItems, Items } = JSON.parse(init.body);
      const route = url.split('/').at(-1);
      const revision = 3;
      requests.push(UpdatedItems?.length ? 'write' : route);
      const ok = (data) => Response.json({ IsSuccess: true, Data: {
        StoreGenerationId: generation, ServerTimestamp: upload ? 102 : 100, ...data,
      } });
      if (route === 'Pull') return ok({ HasMore: false, Items: !visible || !upload ? [] : [
        { ...upload, BaseRevision: revision, ServerTimestamp: 101, ItemData: null, ItemDataPath: 'external/3' },
      ] });
      if (route === 'LoadItemContents') {
        assert.deepEqual(Items, [{ ItemId: upload.ItemId, Revision: revision, ItemDataPath: 'external/3' }]);
        return ok({ Items: [{ ...Items[0], ItemData: upload.ItemData }] });
      }
      assert.equal(route, 'Sync');
      if (!UpdatedItems.length) return ok({ Server2PcItems: [] });
      [upload] = UpdatedItems;
      return ok({ Pc2ServerResults: [{ ItemId: upload.ItemId, SyncResult: 1, Revision: revision, ServerTimestamp: 101 }] });
    } });
    const session = { accountId: 'mock', token: 'mock' };
    const action = newAction();
    const request = { create: true, content: JSON.stringify(action) };
    const { ticket } = await programCommand(client, session, 'prepare', request);
    const save = programCommand(client, session, 'apply', { ticket, confirmed: true });
    if (visible) {
      const result = await save;
      assert.equal(result.entry.revision, 3);
      assert.equal(result.content, upload.ItemData);
    } else {
      await assert.rejects(save, { status: 502 });
      assert.equal(session.catalog.reservedIds.has(action.id), true);
    }
    assert.deepEqual(requests.slice(0, 7), ['Pull', 'Sync', 'Sync', 'write', 'Sync', 'Pull', 'Sync']);
    const restored = { ...session, catalog: restoredCatalog(session, structuredClone(snapshot(session))) };
    assert.ok(restored.catalog);
    await assert.rejects(programCommand(client, restored, 'prepare', request), { status: 409 });
    assert.equal(requests.filter((name) => name === 'write').length, 1);
  }
});

test('旧快照首次同步前补齐已用 ID，同代基线过期或再次恢复不能重用消失动作的 ID', async () => {
  const action = newAction();
  const session = { token: 'mock', accountId: 'mock' };
  const row = { ItemId: action.id, ItemType: 1, BaseRevision: 3, ServerTimestamp: 99,
    ItemData: JSON.stringify(action), ItemMetadata: JSON.stringify(action.presentation) };
  const requests = [];
  let phase = 0;
  const client = createQuickerClient({ deviceId: randomUUID(), fetcher: async (url, init) => {
    const route = url.split('/').at(-1);
    requests.push(route);
    const input = JSON.parse(init.body);
    assert.ok(!input.UpdatedItems?.length);
    const data = { StoreGenerationId: generation, ServerTimestamp: 100 + phase };
    if (route === 'Pull') {
      // 整拉已不再返回墓碑，也没有被删除的原行。
      data.HasMore = false;
      data.Items = phase === 0 ? [row] : [];
    } else if (phase === 1 && input.BaselineTimestamp === 100) {
      data.Server2PcItems = [{ ItemId: action.id, IsDeleted: true }];
    } else if (phase === 2 && input.BaselineTimestamp === 101) {
      data.EarliestSafeBaselineTimestamp = 102;
    }
    return Response.json({ IsSuccess: true, Data: data });
  } });
  await refresh(client, session);
  const legacy = structuredClone(snapshot(session));
  delete legacy.catalog.reservedIds;
  session.catalog = restoredCatalog(session, legacy);
  assert.equal(session.catalog.items.size, 1);
  phase = 1;
  requests.length = 0;
  await refresh(client, session);
  assert.deepEqual(requests, ['Pull', 'Sync']);
  assert.equal(session.catalog.items.size, 0);
  assert.ok(session.catalog.reservedIds.has(action.id));
  phase = 2;
  requests.length = 0;
  await refresh(client, session);
  assert.deepEqual(requests, ['Sync', 'Pull', 'Sync']);
  session.catalog = restoredCatalog(session, structuredClone(snapshot(session)));
  assert.ok(session.catalog.reservedIds.has(action.id));
  requests.length = 0;
  await assert.rejects(programCommand(client, session, 'prepare', {
    create: true, content: JSON.stringify(action),
  }), { status: 409 });
  assert.deepEqual(requests, ['Sync']);
});
