// 仅供回归测试和生成导入样例，模型检索不读取此提议。
export const clipboardPrompt = '从剪贴板中提取所有网址，去重后每行一个写回剪贴板，并提示数量。';

export const clipboardPlan = {
  title: '剪贴板网址去重',
  description: '提取以 http://、https:// 或 www. 开头的网址，按原顺序去除完全相同的项，每行一个写回剪贴板。未匹配时保留原文。',
  variables: [['原文', 'Text'], ['网址', 'List'], ['已匹配', 'Boolean'], ['唯一网址', 'List'],
    ['数量', 'Integer'], ['结果', 'Text']].map(([name, type]) => ({ name, type })),
  steps: [
    { runner: 'sys:getclipboardtext', outputs: { output: '原文' } },
    { runner: 'sys:regexextract', inputs: {
      data: { var: '原文' }, pattern: '(?:https?://|www\\.)[^\\s<>"“”‘’，。；！？、（）【】]+(?<![.,;:!?)\\]}])',
      getGroup: '0', ignoreCase: 'true', stopIfFail: 'false',
    }, outputs: { matches: '网址', isSuccess: '已匹配' } },
    { runner: 'sys:if', inputs: { condition: { var: '已匹配' } }, ifSteps: [
      { runner: 'sys:listoperations', inputs: { type: 'distinct', list: { var: '网址' } },
        outputs: { value: '唯一网址', length: '数量' } },
      { runner: 'sys:joinlist', inputs: { list: { var: '唯一网址' }, separator: '\\r\\n', escapeSeparator: 'true' },
        outputs: { output: '结果' } },
      { runner: 'sys:writeclipboard', inputs: { type: 'text', text: { var: '结果' } } },
      { runner: 'sys:notify', inputs: { msg: '$$已复制 {数量} 个网址' } },
    ], elseSteps: [{ runner: 'sys:notify', inputs: { msg: '未找到网址，保留剪贴板内容。' } }] },
  ],
};
