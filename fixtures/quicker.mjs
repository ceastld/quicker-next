export const actionId = 'd88f373c-9067-45f8-8dd7-82c3857e192e';
export const programId = '140ecba0-ccf4-4e61-a269-e392343812a2';
export const generation = '68c032d3-93bc-43ee-8c75-84fe168ff187';
export const flowId = '32c42e87-58cb-49df-a85e-93f716504b07';
export const pageId = 'ebec250f-a194-416f-b7ec-115a960309c5';
export const commandId = 'c7b71bde-6fb8-4756-8e6e-1b83d4e57010';
export const actionContent = '{"id":"' + actionId + '","operationType":"Input.SendText",'
  + '"presentation":{"title":"示例动作", "description":"模拟账号中的动作"},'
  + '"operationPayload":{"text":"测试内容","number":9007199254740993},"externalImport":true}';
export const programContent = '{"id":"' + programId + '","name":"示例子程序","steps":[]}';
export const flowContent = JSON.stringify({
  id: flowId,
  operationType: 'xAction',
  presentation: { title: '整理选中文本', icon: 'fa:Light_FileAlt:#83bffa', description: '修剪所选文本，并提示处理结果。' },
  operationPayload: {
    payloadType: 'xAction',
    variables: [{ key: 'seed', type: 0, isInput: true, desc: '原始文本', defaultValue: ' 示例 ' }],
    steps: [
      { stepRunnerKey: 'sys:if', inputParams: { condition: { value: '$={seed} != ""' } }, ifSteps: [
        { stepRunnerKey: 'sys:subprogram', inputParams: { subProgram: { value: 'trim' }, text: { varKey: 'seed' } },
          outputParams: { cleaned: 'seed' }, note: '调用内嵌子程序' },
      ], elseSteps: [
        { stepRunnerKey: 'sys:notify', inputParams: { msg: { value: '没有可整理的文本' } }, disabled: true },
      ], delayMs: 100 },
      { stepRunnerKey: 'sys:subprogram', inputParams: { subProgram: { value: '%%' + programId } }, note: '调用公共子程序' },
    ],
    subPrograms: [{ id: 'trim', name: '清理文本', icon: 'fa:Solid_Eraser', variables: [
      { key: 'text', type: 0, isInput: true }, { key: 'cleaned', type: 0, isOutput: true },
    ], steps: [{ stepRunnerKey: 'sys:assign', inputParams: { input: { value: '$={text}.Trim()' } }, outputParams: { output: 'cleaned' } }] }],
  },
});

export function createMockQuicker() {
  const seen = [];
  const shares = new Map();
  const receipts = new Map();
  const releases = new Map();
  const options = { loseReceipt: false, stopCode: null, conflict: false, viewerExamples: false, omitOriginalActionId: false };
  const ok = (data) => Response.json({ isSuccess: true, data });
  const failed = (errorCode, message, status = 200) =>
    Response.json({ isSuccess: false, errorCode, message }, { status });

  async function fetcher(url, request) {
    const { pathname: path, searchParams } = new URL(url);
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
            ItemMetadata: '{"Title":"示例动作","Icon":"fa:Light_Bolt:#e9bd68","Description":"模拟账号中的动作"}' },
          { ItemId: '46b74e69-ac6f-4c78-8365-8d5f7d1908f1', ItemType: 13, BaseRevision: 8, ItemData: '必须过滤的设置' },
        ] });
      }
      const viewerItems = options.viewerExamples ? [
        { ItemId: flowId, ItemType: 1, BaseRevision: 12,
          ItemMetadata: '{"title":"整理选中文本","icon":"fa:Light_FileAlt:#83bffa","tags":["文本"]}', ItemData: flowContent },
        { ItemId: pageId, ItemType: 11, BaseRevision: 3, ItemMetadata: '{"title":"通用动作页"}',
          ItemData: JSON.stringify({ ExeFile: 'common', ActionArrangeType: 0, ActionRecords: [flowId, null, actionId, null] }) },
        { ItemId: '007a1d0c-373e-4b7b-ab71-9da6c2ad68e2', ItemType: 14, BaseRevision: 6,
          ItemMetadata: '{"logicalId":"panel:chrome.exe"}',
          ItemData: JSON.stringify({ schemaVersion: 2, sceneExe: 'chrome.exe',
            groupDefinitions: [{ id: 'b40d54b2-b493-4840-9144-16662196e3f8', name: '浏览器工具', markerColor: '#16a486' }],
            entries: [{ actionId: flowId, groupId: 'b40d54b2-b493-4840-9144-16662196e3f8', isPinned: true }] }) },
        { ItemId: commandId, ItemType: 3, BaseRevision: 2, ItemMetadata: '{"logicalId":"qk-test"}',
          ItemData: JSON.stringify({ CmdText: 'qk-test', UseRegex: false, Group: '示例', TriggerKey: 0,
            Operation: { OperationType: 'Input.SendText', OperationPayload: { Text: '一段文本' } } }) },
      ] : [];
      return ok({ StoreGenerationId: generation, HasMore: false, Items: [
        { ItemId: programId, ItemType: 2, BaseRevision: 3, ItemData: programContent, ItemMetadata: '{"title":"示例子程序"}' },
        { ItemId: '56b74e69-ac6f-4c78-8365-8d5f7d1908f1', ItemType: 1, BaseRevision: 8, IsDeleted: true },
        ...viewerItems,
      ] });
    }
    if (path === '/api/Sync/LoadItemContents') {
      return ok({ StoreGenerationId: generation, Items: [{ ItemId: actionId, Revision: 7,
        ItemDataPath: 'big/action', ItemData: actionContent }] });
    }
    if (path.endsWith('/capabilities')) return ok({ unifiedPublishing: true });
    if (path.endsWith('/publishing-state')) {
      const id = path.split('/').at(-2);
      if (options.forbiddenShareId === id) return failed(1001, '不是分享作者', 403);
      if (!shares.has(id)) return failed(1003, '找不到分享', 404);
      const state = { ...shares.get(id) };
      if (options.omitOriginalActionId) delete state.originalActionId;
      return ok(state);
    }
    const release = /^\/api\/v2\/shared-action-releases\/([0-9a-f-]+)$/i.exec(path);
    if (release && request.method === 'GET') {
      const revision = searchParams.get('revision');
      if (!searchParams.get('clientVersion') || !/^[1-9]\d*$/.test(revision)) return failed(1002, '缺少版本', 400);
      const record = releases.get(release[1] + ':' + revision);
      return record ? ok(record) : failed(1003, '找不到分享版本', 404);
    }
    if (path === '/api/v2/shared-action-releases' && request.method === 'POST') {
      if (options.conflict || options.conflictId === input.actionId) return failed(1004, '版本冲突', 409);
      if (receipts.has(input.idempotencyKey)) return ok(receipts.get(input.idempotencyKey));
      const current = shares.get(input.actionId);
      if ((current?.latestRevision ?? 0) !== input.expectedLatestRevision
          || (current?.metadataVersion ?? 0) !== input.metadata.expectedMetadataVersion) {
        return failed(1004, '版本冲突', 409);
      }
      const revision = input.expectedLatestRevision + 1;
      const { actionId, metadata: { isPublic, title, description } } = input;
      const receipt = { actionId, revision, formats: [2], reviewState: 1, metadataVersion: revision };
      receipts.set(input.idempotencyKey, receipt);
      shares.set(actionId, { ...input.metadata, actionId, originalActionId: input.originalActionId,
        asSubProgram: false, latestRevision: revision, metadataVersion: revision,
        existingFormats: [2], currentV2Revision: revision, reviewState: 1 });
      // 即使发布响应丢失，已提交的版本仍可按原始字符串回读。
      releases.set(actionId + ':' + revision, { actionId, resourceType: 1, isPublic, metadataVersion: revision,
        title, description, artifact: { actionId, revision, ...input.artifacts.find((item) => item.format === 2) } });
      if (options.loseReceipt) {
        options.loseReceipt = false;
        throw new Error('连接中断');
      }
      return ok(receipt);
    }
    return failed(1003, '意外的请求', 404);
  }
  return { fetcher, seen, options, shares, releases };
}
