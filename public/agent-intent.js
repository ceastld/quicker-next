// 显式选择专家只对本条消息生效。匹配独立的开头标记，保留正文的格式。
const mention = /^[@＠](?:写动作(?:[ \t]*专家)?|动作专家|action(?:[- ]expert)?|write-action)(?=$|[\s:：,，])[\s:：,，]*/i;

const edit = /^(?:修改|改|编辑|重写|优化|调整|更新|完善|新增|添加|增加|追加|插入|替换|删除|移除|加)/;
const create = /^(?:编写|写|做|制作|创建|新建|生成|设计|搭建|搞|弄|来个|来一个)/;
const other = /文章|文案|代码|脚本|故事|小说|游戏|角色|电影|动画|舞蹈|健身|武打|分镜|场景|github/i;
const narration = /动作(?:片|戏|游戏|场面|电影|捕捉|描写|描绘|描摹|表演|台词)|(?:人物|主角|表情|肢体|打斗|武术|镜头|跑酷|瑜伽|训练).{0,10}动作/;
const discussing = /怎么|如何|什么|哪些|区别|教程|是不是|为什么|会不会|需要.+吗|难吗|方法$|(?:解释|介绍|分析|翻译|讲解|润色|概括|总结|评价).{0,20}动作/;
const optOut = /(?:不要|不用|无需|(?:^|请|先|，|,|。)别再?|不必|禁止|不想|不需要)(?:再|帮我|给我|随便|去|真的|自动|直接){0,4}(?:写|编写|创建|修改|生成|做|改|调用|使用|出)(?:个|一个|任何|新的?|quicker){0,3}(?:动作|专家)|只(?:聊聊|回答|解释|讨论)/i;

function isQuestion(text) {
  return /[吗呢嘛]$/.test(text) && !/帮我|给我|替我|(?:能|可以)(?:不能)?随(?:便|手)/.test(text);
}

// 仅整条消息明确允许自由演示时才可以使用本地示例。后面哪怕只多一句功能要求也不能替代。
export function requestsDemo(prompt) {
  const text = prompt.replace(/\s/g, '').replace(/[。！!？?]+$/, '')
    .replace(/^(?:请你?|麻烦你?|帮我|给我|先|你先|能不能|能否|能){1,3}/, '');
  const request = /^(随便|随手|随机|任意)?(?:写|编写|做|弄|生成|创建|来)一?个(?:简单的?)?(测试|示例|演示)?(?:Quicker)?动作[吧吗]?[，,。]?/i.exec(text);
  if (!request) return false;
  const rest = text.slice(request[0].length);
  if (/^(?:随便(?:写|做|选)?(?:一?个)?|你(?:来)?(?:定|决定|选)|你看着办|什么都行)[吧吗]?$/.test(rest)) return true;
  return Boolean(request[1] || request[2]) && /^(?:(?:让|给)?我?(?:看看(?:效果)?|试试))?[吧吗]?$/.test(rest);
}

function revision(text) {
  if (other.test(text) || /翻译|这句|这段话|语气|润色|措辞|改成英文/.test(text)) return false;
  if (edit.test(text) && /方案|上一版|刚才的|上面的/.test(text)) return true;
  if (/^(?:把|将).{1,28}(?:改成|换成|改为|删掉|去掉)/.test(text)) return true;
  if (/^(?:继续|再)(?:修改|改|优化|完善|调整)(?:一下|方案|上面|刚才|$)/.test(text)) return true;
  const change = text.replace(/^(?:再|继续|最后|(?:上面的?|刚才的?|这个)?方案再?)/, '');
  return /^(?:改成|改为|换成|改一下|重写一下|加个|加上|加一|增加一|添加一|追加一|去掉|删掉)/.test(change);
}

function chinese(head, followUp, attached) {
  const compact = head.replace(/\s/g, '');
  if (/^(?:不要|不用|别|不必|不需要)|(?:会|可以)写动作吗/.test(compact) || discussing.test(compact) || narration.test(compact)) return false;
  if (isQuestion(compact)) return false;
  // 口语里的礼貌词、程度和先后次序常交错出现，不能要求第一个词就是“写”。
  const text = compact.replace(/^(?:请你?|麻烦你?|帮忙|帮我|给我|替我|我想要?|我要|你先|你来|先|试着|随便|随手|随机|任意|简单地?|直接|能不能|能否|(?:你能|能|可以)(?=帮|给我|替我|随便|随手)){1,8}/, '');
  if (/^(?:(?:使用|用|调用|让|找)(?:写动作|动作)专家|(?:写动作|动作)专家(?:帮我|替我|来|$))/.test(text)) return true;
  const request = text.replace(/^(?:用|在)quicker(?:中|里)?/i, '');
  // “这个流程”只有在用户引用了编辑目标或正在改上一版时才有明确指代。
  if ((attached || followUp) && /^(?:优化|精简|简化|改进|调整|修改|完善)(?:一下)?(?:这个|当前|上面|刚才|所选|引用|该)的?流程/.test(request)) return true;
  const target = /动作|步骤|(?:第[一二三四五六七八九十\d]+|一|最后一)步/.exec(request);
  if (target) {
    const before = request.slice(0, target.index);
    const after = request.slice(target.index + target[0].length);
    // 写文章、脚本或描述角色动作时，即使出现“动作”也不代表在请求编辑。
    if ((other.test(before) && !/的quicker$/i.test(before))
        || /^的?(?:片|戏|游戏|场面|电影|捕捉|说明|指南|文章|文案|代码|脚本|故事|描写|描述)/.test(after)
        || /的(?:代码|脚本|文章|短文|小说|故事|台词|文案|教程)/.test(after)) return false;
    if (edit.test(before)) {
      if (target[0] === '步骤' && !/quicker/i.test(text) && !followUp &&
          !/^(?:这个|那个|一个|选中|当前|上面|此|该|第[一二三四五六七八九十\d]+个?)?的?$/.test(before.replace(edit, ''))) return false;
      return true;
    }
    // “生成安装步骤”通常是在问操作方法，不是编辑器中的步骤。
    if (create.test(before) || /^(?:来|演示|展示|要)?(?:一?个|一?份)(?:简单的?|示例|演示|测试|quicker)*$/i.test(before)) {
      return target[0] === '动作' || /quicker/i.test(text);
    }
    if (/^(?:把|将|给|在|为|对)/.test(request) && /改|换|加|插入|删除|删掉|移除|调整|优化/.test(after)) return true;
    if (/^(?:这|当前|第|动作|步骤)/.test(request) && edit.test(after.replace(/^再/, ''))) return true;
  }
  return followUp && revision(text);
}

function international(head, followUp) {
  const text = head.toLowerCase().replace(/^(?:(?:can|could|would) you |please |i want to ){1,2}/, '');
  if (/\b(?:game|movie|character|github)\b|ゲーム|映画|キャラ|게임|영화|캐릭터/.test(text)) return false;
  const object = text.replace(/^(?:write|make|build|create|edit|modify|update|change|rewrite|add|insert|remove|replace|delete) (?:me )?(?:(?:a|an|the|this|my|new) ){0,2}/, '');
  if (object !== text && /^(?:quicker (?:action|step)\b|(?:action|step)(?:$| (?:to|that|for|in|with|so|\d+)\b))/.test(object)) return true;
  if (followUp && /^(?:change it to|replace it with|also add|make it|remove the last) /.test(text)) return true;
  return /(?:アクション|ステップ)を?\s*(?:作って|作成|変更|修正|追加|削除)(?:して)?(?:ください)?$/.test(text)
    || /(?:액션|동작|단계)[을를]?\s*(?:만들어|생성|수정|추가|변경|삭제)(?:해)?\s*(?:줘|주세요)?$/.test(text);
}

// 只有与自动化有关、又不够明确的请求才请模型判断。附件、历史和回复不能自行触发判断。
function mayNeedExpert(prompt, head) {
  if (!head || prompt.length > 1200 || /[\r\n\x60@＠“「"]|^>|你会|你能写|可以用.+吗|别|不想|不要|不用|不需要/.test(prompt)) return false;
  if (other.test(prompt) || narration.test(prompt) || discussing.test(prompt)
      || /翻译|解释|原理|举例说明|引用|提到|用户说|能做什么|会写|可以写动作吗|说明书|课文|短文|描述一下|描写|求教/.test(prompt)
      || /(?:^|\s)(?:how|what|why|explain|translate|don't|do not|never|movie|scene|game|character|documentation|story)\b/i.test(prompt)) return false;
  return /(?:动作|quicker|一键|自动化|子程序|快捷键|自动(?:复制|粘贴|打开|发送|保存|执行|获取|整理|清理|切换|输入)|\b(?:automation|macro|hotkey)\b)/i.test(prompt);
}

// 只看开头的请求，不把后文举例、引用、代码中的指令当成本轮意图。
function requestHead(prompt) {
  return prompt.slice(0, 160).replace(/^(?:你好|您好|嗨|hi|hello)[，,!！]\s*/i, '')
    .split(/[\n，,。;；:：!?！？\x60“”「」"<>]/, 1)[0].trim().replace(/\.$/, '');
}

// 手选专家也可以只请它答疑。按用户的提问判断，避免把解释中提到的“提交方案”当作承诺。
export function asksForAdvice(prompt) {
  const head = requestHead(prompt);
  return optOut.test(prompt.replace(/\s/g, '')) || discussing.test(head) || isQuestion(head.replace(/\s/g, ''))
    || /^(?:请你?|能否|帮我|给我)?(?:解释|分析|讲解|介绍|说明|评价|检查|看看|教我|为什么|能不能用|能做什么)/.test(head)
    || /^(?:how|what|why|when|where|does|is|will this|explain|describe|review|please explain)\b|教えて|説明して|설명해|알려\s*줘/i.test(head);
}

export function resolveIntent(text, { expert = false, followUp = false, attached = false, chatOnly = false } = {}) {
  const original = text.trim();
  if (chatOnly) return { kind: 'chat', prompt: original };
  const prompt = original.replace(mention, '');
  if (expert || original !== prompt) return { kind: 'write', prompt };
  if (optOut.test(prompt.replace(/\s/g, '')) || (!/quicker/i.test(prompt) &&
      /(?:描写|主角|角色|肢体|电影|台词|小说|分镜|打斗)/.test(prompt))) return { kind: 'chat', prompt };
  const head = requestHead(prompt);
  const write = chinese(head, followUp, attached) || international(head, followUp);
  return { kind: write ? 'write' : mayNeedExpert(prompt, head) ? 'route' : 'chat', prompt };
}

export async function decideTurn(draft, config, signal, request) {
  if (draft.kind !== 'route') return draft;
  signal.throwIfAborted();
  const result = await request({ kind: 'route', config, prompt: draft.prompt }, signal);
  signal.throwIfAborted();
  return { kind: result?.write === true ? 'write' : 'chat', prompt: draft.prompt };
}
