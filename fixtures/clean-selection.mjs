// 供导入样例和回归测试使用。取每行首尾非空白字符之间的内容，单字符行也保留。
export const cleanPrompt = '获取选中的文本，删除空行和每行首尾的空格，再替换原文。';

export const cleanPlan = {
  title: '清理选中文本',
  description: '在可编辑窗口中选中文本后运行。删除空行和每行首尾的空白，保留行内空格和原顺序，以 Windows 换行（CRLF）拼接后粘贴回选区。选区全为空白时保留原文。',
  variables: [
    { name: '选中文本', type: 'Text' },
    { name: '非空行', type: 'List' },
    { name: '有内容', type: 'Boolean' },
    { name: '清理结果', type: 'Text' },
  ],
  steps: [
    {
      runner: 'sys:getselectedtext',
      note: '复制当前选区的纯文本，保留原始换行。读取失败时停止。',
      inputs: { format: 'UnicodeText', tryNoClipboard: 'false', useActionParam: 'false', trim: 'false', stopIfFail: 'true' },
      outputs: { output: '选中文本' },
    },
    {
      runner: 'sys:regexextract',
      note: '逐行提取从第一个到最后一个非空白字符的内容，跳过空行和仅含空白的行。',
      inputs: {
        data: { var: '选中文本' }, pattern: '\\S(?:[^\\r\\n]*\\S)?', getGroup: '0',
        singleLine: 'false', multiLine: 'false', rightToLeft: 'false', stopIfFail: 'false',
      },
      outputs: { matches: '非空行', isSuccess: '有内容' },
    },
    {
      runner: 'sys:simpleif',
      note: '至少有一行内容时才替换选区，避免用空文本覆盖原文。',
      inputs: { condition: { var: '有内容' } },
      ifSteps: [
        {
          runner: 'sys:joinlist',
          note: '按原顺序用 CRLF 连接各行，末尾不加换行。',
          inputs: { list: { var: '非空行' }, separator: '\\r\\n', escapeSeparator: 'true' },
          outputs: { output: '清理结果' },
        },
        {
          runner: 'sys:outputtext',
          note: '把清理结果粘贴到当前窗口，替换仍选中的原文，不额外发送回车。',
          inputs: { method: 'paste', content: { var: '清理结果' }, appendReturn: 'false', stopIfFail: 'true' },
        },
      ],
    },
  ],
};
