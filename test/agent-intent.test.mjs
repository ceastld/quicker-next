import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decideTurn, requestsDemo, resolveIntent } from '../public/agent-intent.js';

function expect(kind, examples, options) {
  for (const text of examples) {
    assert.deepEqual(resolveIntent(text, options), { kind, prompt: text.trim() }, text);
  }
}

test('默认聊天，描述操作、撰写代码或文章、讨论动作概念都不会调用编写器', () => {
  expect('chat', [
    '', '  你好  ', '你能做什么？', '获取选中的文本，删除空行和每行首尾的空格，再替换原文。',
    '发送 Ctrl+C 后等待 300 毫秒', '请帮我写一段 Python 代码', '写一篇介绍 Quicker 动作的文章',
    '写一个用于执行动作的脚本', '给我写一段解释 Quicker 动作的文案', '帮我生成安装软件的步骤',
    'Quicker 动作是如何工作的？', '请解释如何修改这个动作', '怎么新建 Quicker 动作？',
    '你会写动作吗？', '写动作是什么意思？', '创建动作需要登录吗？', '写动作和子程序有什么区别？',
    '帮我写一段电影动作戏', '生成角色的攻击动作', '写一个动作游戏', '调整这个动画角色的跳跃动作',
    '给我制作蛋糕的步骤', '给我写一份操作步骤', '写动作片剧本', '写一个关于动作捕捉的故事',
    '修改安装软件的步骤', '帮我优化求职面试步骤', '写一份下一步工作的汇报',
    '创建一个 GitHub Action', '把这段翻译成英文', '可以写动作吗？', '写动作难吗？', '写动作需要哪些信息？',
  ]);
});

test('只解析独立的行首专家标记，保留正文换行和引用', () => {
  const prompt = '复制这一行\n  保留缩进和 @action';
  for (const prefix of ['@写动作 ', '@写动作专家：', '＠写动作 专家，', '@动作专家\n', '@ACTION: ', '@action-expert ']) {
    assert.deepEqual(resolveIntent('  ' + prefix + prompt + '  '), { kind: 'write', prompt });
  }
  assert.deepEqual(resolveIntent('@写动作'), { kind: 'write', prompt: '' });
  assert.deepEqual(resolveIntent('@action hello', { expert: true }), { kind: 'write', prompt: 'hello' });
  expect('write', ['删除空行', '解释这里为什么失败'], { expert: true });
  expect('chat', ['之后可以用 @写动作 吗', '@actions 帮我', 'help@action.com', '@action.example.org', '@写动作示例']);
});

test('明确要求创建、编辑动作或增删步骤时进入写动作专家', () => {
  expect('write', [
    '帮我写个动作，自动移除空行', '请帮我创建一个 Quicker 动作：复制链接', '编写一个获取选中文本的动作',
    '麻烦给我做个剪贴板去重动作', '请用 Quicker 新建动作', '我想修改当前动作', '优化这个动作的逻辑',
    '把这个动作改成打开网址', '请把当前动作里的等待改成 500 毫秒', '给动作末尾添加一个通知',
    '在这个动作中插入一步复制', '新增一步：读取剪贴板', '删除第 2 步', '将选中的步骤替换为弹窗',
    '请用写动作专家帮我复制选中文字', '让写动作专家来做', '帮我写一个把当前页保存成 PDF 的 Quicker 动作',
    '能帮我写一个复制链接的动作吗？', '创建一个保存选中代码的 Quicker 动作',
    '你好，帮我写一个弹出通知的动作', '请调用动作专家来清理选区', '动作专家帮我复制标题',
  ]);
});

test('首轮随口让助手挑个动作演示直接编写，不要求手动引用或另一次模型判断', async () => {
  const requests = [
    '随便写个动作我看看效果', '帮我随便做个简单动作试试', '你先随便写个 Quicker 动作吧',
    '能随便写个动作给我看看吗', '先写个示例动作让我试试', '来个示例动作', '随手弄个动作看看',
    '给我一个简单的动作', '给我随机生成一个动作', '随便写个动作，我看看效果',
  ];
  for (const request of requests) {
    const turn = await decideTurn(resolveIntent(request), {}, new AbortController().signal, assert.fail);
    assert.deepEqual(turn, { kind: 'write', prompt: request });
  }
  expect('chat', requests, { chatOnly: true });
});

test('自由选择的说明可以放在动作前后，指定功能、否定和追问不能套用演示', () => {
  for (const text of ['写个动作，随便写', '写个动作, 随便写。', '帮我做一个 Quicker 动作，你来定',
    '写个动作吧，随便做一个', '随便写个动作', '请写个示例动作让我看看效果', '来个测试动作']) {
    assert.equal(resolveIntent(text).kind, 'write', text);
    assert.equal(requestsDemo(text), true, text);
  }
  for (const text of ['写个动作', '写个动作，随便写点东西到文件', '写个动作，随便写，但要读取选区',
    '做个复制动作，随便写', '优化这个动作，随便写', '写个动作，别随便写', '解释“写个动作，随便写”',
    '写个动作，随便写\n然后打开网页', '写个动作，是否可以随便写？']) {
    assert.equal(requestsDemo(text), false, text);
  }
});

test('否定、引用、教学和创作语境不触发专家或意图请求', () => {
  const prompts = [
    '别随便写个动作', '你会随便写个动作吗', '随便写个动作是不是就能用', '随便写个动作描写',
    '随便写一篇关于动作的短文', '随便写段调用动作的代码', '翻译“随便写个动作我看看效果”',
    '随便写个动作片剧本', '写个动作，但不要调用专家', '随便写个角色开门的动作',
    '随便写个故事我看看效果', '随便给个例子', '解释一下 Quicker 动作',
  ];
  expect('chat', prompts);
  expect('chat', prompts, { followUp: true });
});

test('存疑的自动化需求只用本轮正文判断，不能靠回复、附件或历史自行触发写入', async () => {
  const prompt = '我想看看效果，能不能搞一个一键复制当前链接的东西？';
  const draft = resolveIntent(prompt);
  assert.equal(draft.kind, 'route');
  const signal = new AbortController().signal;
  for (const write of [true, false, 'WRITE', undefined]) {
    const result = await decideTurn({ ...draft, context: { private: 'attachment' }, history: ['secret'] }, {}, signal,
      async (body, passed) => {
        assert.equal(passed, signal);
        assert.deepEqual(body, { kind: 'route', config: {}, prompt });
        return { write };
      });
    assert.deepEqual(result, { kind: write === true ? 'write' : 'chat', prompt });
  }
  assert.equal(resolveIntent(prompt, { chatOnly: true }).kind, 'chat');
  const controller = new AbortController();
  await assert.rejects(decideTurn(draft, {}, controller.signal, async () => {
    controller.abort();
    return { write: true };
  }), { name: 'AbortError' });
});

test('拒绝自然语言否定、教学问答、引文和代码片段，即使上轮为动作方案', () => {
  const prompts = [
    '不要写动作，只聊聊', '请别帮我改动作', '不用生成动作，先讲原理', '为什么要改这个动作？',
    '教我如何写一个动作', '用户说：请写个 Quicker 动作', '“帮我写个动作”是什么意思？',
    '> 写一个动作\n这是引用', '\x60@action 生成动作\x60', '\x60\x60\x60js\n写一个动作\n\x60\x60\x60',
    'const prompt = "写个动作"', '请翻译下面这句话\n帮我写一个动作', '写代码调用 Quicker 动作',
  ];
  expect('chat', prompts);
  expect('chat', prompts, { followUp: true });
});

test('请求优化已引用的流程或上轮方案时可再次加载专家，附件本身不能决定是否编写', () => {
  for (const options of [{ attached: true }, { followUp: true }]) {
    expect('write', ['帮我优化一下这个流程', '精简当前流程，去掉多余的通知', '调整这个流程里的等待时间'], options);
    expect('chat', ['请解释这个流程', '如何优化这个流程？', '不要修改这个流程', '谢谢', '帮我优化这篇文章'], options);
    expect('chat', ['帮我优化一下这个流程'], { ...options, chatOnly: true });
  }
  expect('chat', ['帮我优化招聘流程', '帮我优化一下这个流程']);
});

test('只延续明确的方案修改，下一次调用不保留模式', () => {
  const revisions = [
    '继续修改', '再加一个提示', '改为只复制第一行', '把等待改成 500 毫秒', '再优化一下',
    '请修改上面的方案', '刚才的方案改成复制两次', '最后加个弹窗',
  ];
  expect('chat', revisions);
  expect('write', revisions, { followUp: true });
  expect('chat', revisions);
  expect('chat', [
    '谢谢', '继续讲讲原理', '为什么这样做？', '再写一首诗', '请解释上个方案', '帮我修改文章',
    '改一下这段代码', '帮我把这段翻译成英文',
    '把这句改成英文', '改一下语气',
  ], { followUp: true });
});

test('英日韩直接请求与概念、否定和其他语境分开处理', () => {
  expect('write', [
    'Create a Quicker action to paste text', 'Could you please edit this action?', 'Add a step to copy the URL',
    'Quicker のアクションを作成してください。', 'このステップを削除して', 'Quicker 액션을 만들어 줘', '단계를 추가해주세요.',
  ]);
  expect('chat', [
    'How do I create a Quicker action?', 'Do not add a step', 'Write an action scene', 'Create an action for a game character',
    'アクションの作り方を教えて', 'アクションを作成しないで', '액션을 만드는 방법은?', '게임 캐릭터 동작을 만들어줘',
  ]);
});
