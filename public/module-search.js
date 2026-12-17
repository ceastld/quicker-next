import { locale, t } from './i18n.js';

export const normalize = (value) => String(value ?? '').normalize('NFKC').trim().toLowerCase();
export const moduleKey = (value) => 'sys:' + normalize(value).replace(/^sys:/, '');
export const distinct = /去重|(?:去除|去掉|删除|删去|消除|过滤|排除|移除).{0,10}重复|不重复|唯一(?:值|项|元素|$)|只保留(?:首次|第一次)|distinct|dedup|unique(?!\s*id)|remove[\s_-]*duplicates?|重複(?:を)?(?:削除|除去|排除)|ユニーク|중복.{0,5}(?:제거|삭제)/;
export const emptyLines = /空(?:白)?行|空的行|(?:blank|empty)\s*lines?|removeemptyline|빈\s*줄/;
const lineTrim = /(?:按行|每行|逐行|各行|每一行|行首|行尾).{0,14}(?:首尾|两端|开头|末尾|空格|空白|缩进|trim)|(?:空格|空白|trim).{0,12}(?:每行|行首|行尾|each line|every line|lines?)|各行の前後|각\s*줄.{0,8}공백/;

// 口语与实际模块名、枚举名不同的常用概念。候选和可用参数始终取自本次请求的目录。
const synonyms = {
  listoperations: /列表(?:去重|排序|筛选|过滤|数量|长度|大小|计数|总数|项数|操作)|统计(?:元素|条目|列表)|元素个数|list\s*(?:operations?|count|length|size|sort|filter)|リスト操作|리스트\s*(?:처리|길이)/,
  regexextract: /正则|正規表現|정규식|regex|所有匹配|全部匹配|(?:提取|抽取|匹配|找出|抓取|筛出|取出|extract|match|find).{0,24}(?:链接|网址|地址|url|link|http)|(?:网址|链接|url|link).{0,10}(?:提取|匹配|抽出|추출)|모든\s*일치/,
  getclipboardtext: /(?:从|读|获取|取出).{0,6}剪[贴切]板|剪[贴切]板(?:中|里|内|的|文本|内容|网址)|(?:^|\s)(?:剪[贴切]板|clipboard|クリップボード|클립보드)(?:\s|$)|(?:read|get|from).{0,10}clipboard|クリップボード(?:から|の|を読)|클립보드(?:에서|의|\s*읽)/,
  writeclipboard: /复制|拷贝|写回|写.{0,5}剪[贴切]板|放[入回]剪[贴切]板|(?:write|put|set|save).{0,16}clipboard|\bcopy\b|コピー|クリップボードに|복사|클립보드에(?!서)/,
  joinlist: /拼接|列表转(?:为)?(?:文本|字符串)|合并(?:成|为)?(?:文本|列表)|换行符?(?:连接|拼|合并|分隔)|每.{0,6}一行|一行一|分行输出|join|one per line|結合|改行区切り|합치기|줄바꿈/,
  splitstring: /分割|拆分|切分|按行分|split|나누기|분리/,
  notify: /通知|提醒|提示(?!词)|notif(?:y|ication)|\bmessage\b|メッセージ|お知らせ|알림|메시지/,
  getselectedtext: /选中(?:的)?(?:文本|文字|内容)|选文|选区|selected text|selection|選択(?:した|中の)?テキスト|선택한 텍스트|텍스트 선택/,
  outputtext: /粘贴|输入文本|(?:替换|覆盖|写回|回填|换掉).{0,6}(?:原文|选区|选中|原位置)|原地替换|paste|(?:replace|overwrite).{0,20}(?:selection|selected text|original)|貼り付け|(?:原文|選択範囲)を置換|붙여넣기|원문.{0,5}(?:교체|바꾸)/,
  strreplace: /替换(?:文本|文字|内容|字符串)|查找.{0,2}替换|(?:正则|文本|批量|字符串)替换|替换为|替换成|替换掉|首尾(?:的)?空[白格]|行[首尾]空[白格]|regex\s*replace|find and replace|str(?:ing)?\s*replace|正規表現で置換|정규식\s*치환/,
  stringprocess: /文本处理|清理文本|去除空白|去[掉除].{0,6}(?:首尾|前后|两端)|trim|strip whitespace|トリミング|공백\s*제거/,
  csscript: /c#|csharp|csscript|roslyn/,
  assign: /变量|赋值|表达式|\b(?:assign|variable|expression)\b|変数|변수|수식/,
  delay: /延迟|等待|暂停|wait|delay|sleep|待機|대기/,
  openurl: /打开(?:网页|网址|链接)|浏览器打开|open.{0,8}(?:link|url)|ブラウザで開|브라우저로 열|^(?:浏览器|链接|link|browser|ブラウザ|브라우저)$/,
  repeat: /循环|重复执行|loop|repeat|繰り返し|반복/,
  each: /遍历|逐个|逐项|每一项|for\s*each|順番に|각각/,
  if: /条件|分支|如果|否则|\b(?:if|condition|branch)\b|条件分岐|조건/,
  screencapture: /截图|截屏|screenshot|スクリーンショット|스크린샷/,
};

const indexes = new WeakMap();
function searchIndex(catalog) {
  const cached = indexes.get(catalog);
  if (cached?.language === locale()) return cached.rows;
  const rows = [];
  const frequency = new Map();
  const labels = (value) => [...new Set([normalize(value), normalize(t(value))].filter(Boolean))];
  for (const [key, entry] of Object.entries(catalog)) {
    if (!key.startsWith('sys:')) continue;
    const params = [...(entry.inputDefinitions ?? []), ...(entry.outputDefinitions ?? [])];
    const options = Object.values(entry.inputEnums ?? {}).flatMap((values) => Object.entries(values));
    const names = labels(entry.name);
    const row = {
      key, name: entry.name, id: key.slice(4), names,
      pairs: [...names.join(' ').matchAll(/(?=(\p{Script=Han}{2}))/gu)].map(([, pair]) => pair),
      fields: new Set([...params.flatMap((p) => [normalize(p.key), ...labels(p.name)]),
        ...options.flatMap(([k, v]) => [normalize(k), ...labels(v)])]),
      description: labels(entry.description).join(' '),
    };
    for (const term of row.fields) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    rows.push(row);
  }
  // 避免「类型」「文本」「输出」等通用词让无关模块排到真实命中前面。
  for (const row of rows) {
    for (const value of row.fields) if (!value || frequency.get(value) > 8) row.fields.delete(value);
  }
  indexes.set(catalog, { language: locale(), rows });
  return rows;
}

export function rank(catalog, query) {
  const text = normalize(query).slice(0, 4096);
  const terms = new Set(text.replace(/\bsys:/g, '').split(/[^\p{L}\p{N}_-]+/u).filter(Boolean).slice(0, 48));
  const dedupe = distinct.test(text);
  const perLine = lineTrim.test(text);
  const blankLines = emptyLines.test(text);
  const exact = moduleKey(text);
  const results = [];
  // 中文整句常常没有空格。反向查找完整词组，避免把「去重」拆成单字去匹配「重复」。
  const includes = (word) => word && (terms.has(word) || (word.length >= 2 && /[^\x00-\x7f]/.test(word) && text.includes(word)));
  for (const row of searchIndex(catalog)) {
    const { key, name, id, names, fields, description } = row;
    let score = 0;
    if (key === exact || names.includes(text)) score = 250;
    else if (terms.has(id) || names.some(includes)) score = 90;
    if (id === 'repeat' && dedupe && !synonyms.repeat.test(text)) continue;
    if (id === 'regexextract' && synonyms.strreplace.test(text) && !/提取|抽出|extract|추출/.test(text)) continue;
    if (id === 'csscript' && /(?:不用|不要|不使用|无需|禁用|without|no )\s*(?:c#|csharp|csscript|脚本|代码|script)/.test(text)) continue;
    if (id === 'strreplace' && (perLine || blankLines)) score += perLine ? 180 : 85;
    if (id === 'stringprocess' && blankLines) score += 140;
    if (synonyms[id]?.test(text) || (id === 'listoperations' && dedupe)) score += 120;
    if (fields.has(text)) score += 100;
    else if ([...fields].some(includes)) score += 30;
    for (const word of terms) {
      if (word.length < 2) continue;
      if (id.includes(word) || names.some((n) => n.includes(word))) score += 15;
      else if (description.includes(word)) score += 3;
    }
    if (!score && row.pairs.some((pair) => text.includes(pair))) score = 4;
    if (score || !text) results.push({ key, name, score });
  }
  return results.sort((a, b) => b.score - a.score);
}
