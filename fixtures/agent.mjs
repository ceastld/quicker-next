// 仅供测试。模拟 OpenAI Chat Completions 的工具调用与校验后纠错。
export function modelFixture(request) {
  const { messages, model } = request;
  const sent = JSON.parse(messages.find((entry) => entry.role === 'user').content);
  const replies = messages.filter((entry) => entry.role === 'tool');
  const index = replies.length;
  const preview = {
    title: '整理选中文本', description: '去除首尾空格，复制到剪贴板后提示。',
    variables: [{ name: '选文', type: 'Text' }, { name: '清理结果', type: 'Text' }],
    steps: [
      { runner: 'sys:getselectedtext', outputs: { output: '选文' } },
      { runner: 'sys:assign', inputs: { input: '$={选文}.Trim()' }, outputs: { output: '清理结果' } },
      { runner: 'sys:writeclipboard', inputs: { input: { var: '清理结果' } } },
      { runner: 'sys:notify', inputs: { msg: '处理完成' } },
    ],
  };
  if (sent.previous) preview.steps.pop();
  const auto = sent.mode === 'auto';
  const operation = auto ? (sent.allowedModes.at(-1) ?? 'new') : sent.mode;
  const plan = operation === 'new' ? preview : {
    title: '添加提示', steps: [{ runner: 'sys:notify', inputs: { msg: '任务完成' } }],
  };
  const calls = [
    ['searchModules', { query: '剪贴板 选中文本 提示' }],
    ['describeModules', { keys: ['sys:getselectedtext', 'sys:assign', 'sys:writeclipboard', 'sys:notify'] }],
    ['proposeAction', { ...(auto && { operation }), title: '错误的模块', steps: [{ runner: 'sys:invalid_example' }] }],
    ['proposeAction', auto ? { operation, ...plan } : plan],
  ];
  const call = calls[index];
  const message = call ? { role: 'assistant', content: null, tool_calls: [{
    type: 'function', id: 'c_' + index, function: { name: call[0], arguments: JSON.stringify(call[1]) },
  }] } : { role: 'assistant', content: '请检查输入参数。' };
  return {
    id: 'test-' + index, object: 'chat.completion', created: 1720000000, model,
    choices: [{ index: 0, message, finish_reason: call ? 'tool_calls' : 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}
