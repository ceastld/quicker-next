export const actionId = 'd88f373c-9067-45f8-8dd7-82c3857e192e';
export const programId = '140ecba0-ccf4-4e61-a269-e392343812a2';
export const generation = '68c032d3-93bc-43ee-8c75-84fe168ff187';
export const actionContent = '{"id":"' + actionId + '","operationType":"Input.SendText",'
  + '"presentation":{"title":"示例动作", "description":"模拟账号中的动作"},'
  + '"operationPayload":{"text":"测试内容","number":9007199254740993},"externalImport":true}';
export const programContent = '{"id":"' + programId + '","name":"示例子程序","steps":[]}';

export function createMockQuicker() {
  const seen = [];
  const shares = new Map();
  const receipts = new Map();
  const options = { loseReceipt: false, stopCode: null, conflict: false };
  const ok = (data) => Response.json({ isSuccess: true, data });
  const failed = (errorCode, message, status = 200) =>
    Response.json({ isSuccess: false, errorCode, message }, { status });

  async function fetcher(url, request) {
    const path = new URL(url).pathname;
    const input = request.body ? JSON.parse(request.body) : null;
    seen.push({ path, method: request.method, input, body: request.body, auth: request.headers.Authorization });
    if (path === '/api/account/authenticate2') {
      if ((input.UserName === 'demo@example.invalid' && input.Password === 'test-password') || input.Token === 'one-shot') {
        return ok({ UserInfo: { UserId: 'demo-user', UserName: 'demo@example.invalid', NickName: '模拟账号',
          Token: 'private-upstream-token', MemberLevel: 3 } });
      }
      return failed(1, '密码错误');
    }
    if (request.headers.Authorization !== 'Bearer private-upstream-token') return failed(1, '', 401);
    if (path === '/api/Sync/Pull') {
      if (options.stopCode) return ok({ Stop: { StopCode: options.stopCode, StopOnThisDevice: true } });
      if (!input.ClientStoreGenerationId) return ok({ StoreGenerationId: generation, Stop: { StopCode: 'STORE_GENERATION_CHANGED' } });
      if (!input.ContinueToken) {
        return ok({ StoreGenerationId: generation, HasMore: true, ContinueToken: 5, Items: [
          { ItemId: actionId, ItemType: 1, BaseRevision: 7, ItemDataPath: 'big/action',
            ItemMetadata: '{"Title":"示例动作","Description":"模拟账号中的动作"}' },
          { ItemId: '46b74e69-ac6f-4c78-8365-8d5f7d1908f1', ItemType: 13, BaseRevision: 8, ItemData: '必须过滤的设置' },
        ] });
      }
      return ok({ StoreGenerationId: generation, HasMore: false, Items: [
        { ItemId: programId, ItemType: 2, BaseRevision: 3, ItemData: programContent, ItemMetadata: '{"title":"示例子程序"}' },
        { ItemId: '56b74e69-ac6f-4c78-8365-8d5f7d1908f1', ItemType: 1, BaseRevision: 8, IsDeleted: true },
      ] });
    }
    if (path === '/api/Sync/LoadItemContents') {
      return ok({ StoreGenerationId: generation, Items: [{ ItemId: actionId, Revision: 7,
        ItemDataPath: 'big/action', ItemData: actionContent }] });
    }
    if (path.endsWith('/capabilities')) return ok({ unifiedPublishing: true });
    if (path.endsWith('/publishing-state')) {
      const id = path.split('/').at(-2);
      return shares.has(id) ? ok(shares.get(id)) : failed(1003, '找不到分享', 404);
    }
    if (path === '/api/v2/shared-action-releases' && request.method === 'POST') {
      if (options.conflict) return failed(1004, '版本冲突', 409);
      if (receipts.has(input.idempotencyKey)) return ok(receipts.get(input.idempotencyKey));
      const revision = input.expectedLatestRevision + 1;
      const receipt = { actionId: input.actionId, revision };
      receipts.set(input.idempotencyKey, receipt);
      shares.set(input.actionId, { ...input.metadata, actionId: input.actionId,
        asSubProgram: false, latestRevision: revision, metadataVersion: revision });
      if (options.loseReceipt) {
        options.loseReceipt = false;
        throw new Error('连接中断');
      }
      return ok(receipt);
    }
    return failed(1003, '意外的请求', 404);
  }
  return { fetcher, seen, options };
}
