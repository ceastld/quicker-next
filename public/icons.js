import { asset } from './assets.js';
const imageHosts = new Set(['files.getquicker.net', 'api.iconify.design', 'img.icons8.com']);
let glyphs = {};
let choiceIndex;

// 仅供选择器检索。词条挂在本地字形名上，不增加图标，也不改写文档中的规格。
const searchWords = {
  vial: '试管 小瓶 实验', vials: '试管 小瓶 多支 实验', flaskvial: '烧瓶试管 化学 实验',
  vialcirclecheck: '试管检测 检验 合格', vialvirus: '试管病毒 检测', flask: '烧瓶 化学 实验',
  microscope: '显微镜 科研 放大', atom: '原子 物理', dna: '基因 遗传',
  yinyang: '太极 阴阳 太极图', language: '翻译 解释 语言 多语言', globe: '地球 全球 网络',
  folder: '文件夹 目录', folderopen: '打开 文件夹 目录', folderclosed: '关闭 文件夹 目录',
  folderplus: '新建 文件夹 目录 添加', folderminus: '移除 文件夹 目录', foldertree: '文件夹 目录树 层级',
  file: '文件 文档', filelines: '文件 文本 文档', filepdf: '文件 文档 便携文档',
  fileword: '文档 文件', fileexcel: '表格 文件', fileimage: '图片 文件', filecode: '代码 文件',
  filezipper: '压缩包 文件 归档', floppydisk: '保存 存储 软盘', download: '下载 保存到本地',
  upload: '上传', paperclip: '附件 回形针', print: '打印 打印机', trash: '删除 垃圾桶 回收站',
  trashcan: '删除 垃圾桶 回收站', clipboard: '剪贴板 剪切板', paste: '粘贴 剪贴板 剪切板',
  copy: '复制 拷贝 副本', scissors: '剪切 裁剪 剪刀', pen: '笔 编辑 书写', pentosquare: '编辑 修改',
  notesticky: '便签 便利贴 笔记', bookmark: '书签 收藏', star: '星 星星 收藏 五角星',
  heart: '心 爱心 喜欢 收藏', thumbtack: '固定 置顶 图钉', tag: '标签 标记', tags: '标签 分类',
  code: '代码 编程', codebranch: '分支 条件 判断', terminal: '终端 命令行 控制台',
  gear: '齿轮 设置 配置', gears: '齿轮 设置 自动化', wrench: '扳手 工具 维修',
  magnifyingglass: '搜索 查找 放大镜', magnifyingglassplus: '放大 放大镜', magnifyingglassminus: '缩小 放大镜',
  keyboard: '键盘 按键 输入 快捷键', computermouse: '鼠标 点击', arrowpointer: '鼠标 光标 指针',
  desktop: '桌面 显示器 电脑 屏幕', laptop: '笔记本电脑', windows: '窗口 系统', mobile: '手机 移动',
  image: '图片 图像 照片', images: '图片 图像 相册', camera: '相机 拍照 截图', palette: '调色板 颜色',
  music: '音乐 音符', video: '视频 摄像机', microphone: '麦克风 录音 话筒', volumehigh: '音量 扬声器 声音',
  play: '播放 启动 运行', pause: '暂停', stop: '停止 结束', repeat: '重复 循环', rotate: '刷新 同步 旋转',
  bolt: '闪电 快捷 动作', clock: '时钟 时间 定时', calendar: '日历 日期', bell: '通知 提醒 铃铛',
  link: '链接 网址', qrcode: '二维码 扫码', wifi: '无线 网络', cloud: '云 云端', database: '数据库 存储',
  house: '首页 主页 房子', user: '用户 个人 头像', users: '用户 群组 团队', envelope: '邮件 信封 邮箱',
  comment: '评论 对话 消息', message: '消息 聊天 对话', paperplane: '发送 纸飞机', robot: '机器人 助手',
  lock: '锁 加锁 锁定', unlock: '解锁', key: '钥匙 密钥', eye: '查看 可见 眼睛', eyeslash: '隐藏 不可见',
  check: '勾 确认 完成 对号', xmark: '叉 关闭 取消', plus: '加 新增 添加', minus: '减 移除',
  circleinfo: '信息 提示', circlequestion: '帮助 疑问 问号', triangleexclamation: '警告 注意 感叹号',
  arrowup: '箭头 向上', arrowdown: '箭头 向下', arrowleft: '箭头 向左 返回', arrowright: '箭头 向右 前进',
};

// 只映射图标标识。导入、编辑和导出始终沿用文档中的原始值。
const stepIcons = {
  clipboard: 'Clipboard', clipboard_change: 'Paste', clock: 'Clock', common_step: 'PuzzlePiece',
  file: 'File', get_selected: 'ArrowPointer', group: 'ObjectGroup', if: 'CodeBranch', image: 'Image',
  keyboard: 'Keyboard', message: 'Message', mouse: 'ComputerMouse', msgbox: 'CircleInfo', note: 'NoteSticky',
  qrcode: 'QRCode', repeat: 'Repeat', run: 'Play', stop: 'Stop', url: 'Link',
};
const variableIcons = {
  Any: 'Cubes', Any1: 'Cubes', Boolean: 'ToggleOn', DateTime: 'Calendar', Dict: 'Book', File: 'File',
  Image: 'Image', Integer: 'Hashtag', Keyboard: 'Keyboard', List: 'List', Mouse: 'ComputerMouse',
  Number: 'Hashtag', Object: 'Cube', Table: 'Table', Text: 'Font', Enum: 'List', Form: 'File', FormForDict: 'File',
};
const aliases = new Map();
function alias(id, name) {
  aliases.set(id.toLowerCase(), { id, spec: 'fa:Solid_' + name });
}
for (const [type, name] of Object.entries(stepIcons)) alias('res:Steps/' + type + '.png', name);
for (const [type, name] of Object.entries(variableIcons)) {
  alias('res:Var/' + type.toLowerCase() + '.png', name);
  alias('qk:Var.' + type, name);
}
alias('qk:Layout.SidebarLeft', 'TableColumns');
alias('qk:Layout.SidebarRight', 'TableColumns');

export const element = (tag, name, text) => {
  const node = document.createElement(tag);
  if (name) node.className = name;
  if (text !== undefined) node.textContent = text;
  return node;
};

export async function loadIconAssets() {
  try {
    const response = await fetch(asset('fa-glyphs.json'));
    glyphs = response.ok ? await response.json() : {};
  } catch {
    glyphs = {};
  }
  choiceIndex = undefined;
}

function buildChoiceIndex() {
  const entries = new Map();
  for (const [name, [unicode, style]] of Object.entries(glyphs)) {
    const id = style + unicode;
    const spec = 'fa:' + style + '_' + name;
    if (!entries.has(id)) entries.set(id, { spec, words: [] });
    // 多个英文别名可能共用字形，返回值仍取资源顺序中的第一个规格。
    const { words } = entries.get(id);
    words.push(spec, name);
    if (Object.hasOwn(searchWords, name)) words.push(...searchWords[name].split(' '));
  }
  const resources = Array.from(aliases.values(), ({ id }) => ({ spec: id, words: [id.toLowerCase()] }));
  return [...entries.values(), ...resources];
}

export function iconChoices(query = '') {
  choiceIndex ??= buildChoiceIndex();
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    .map((term) => term.replaceAll('-', '') || term);
  if (!terms.length) return choiceIndex.map(({ spec }) => spec);
  const exact = [];
  const partial = [];
  for (const { spec, words } of choiceIndex) {
    if (!terms.every((term) => words.some((word) => word.includes(term)))) continue;
    (terms.every((term) => words.includes(term)) ? exact : partial).push(spec);
  }
  return [...exact, ...partial];
}

function colorValue(hex) {
  if (/^#[a-f0-9]{8}$/i.test(hex)) return '#' + hex.slice(3) + hex.slice(1, 3);
  return /^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(hex) ? hex : '';
}

export function imageSrc(value) {
  if (/^data:image\/(?:png|jpeg|gif|webp);base64,[a-zA-Z0-9+/=]+$/i.test(value) && value.length < 512_000) {
    return value;
  }
  const match = /^iconify:([a-z0-9-]+)[:/]([a-z0-9-]+)(?::(#[a-f0-9]+))?$/i.exec(value);
  if (match) {
    return 'https://api.iconify.design/' + match[1].toLowerCase() + '/' + match[2].toLowerCase() + '.svg'
      + (match[3] ? '?color=' + encodeURIComponent(colorValue(match[3])) : '');
  }
  const normalized = value.replace(/^url:/i, '');
  if (/^(https?:)?\/\//i.test(normalized)) {
    try {
      const url = new URL(normalized.startsWith('//') ? 'https:' + normalized : normalized);
      if (!imageHosts.has(url.hostname) || url.username || url.password || url.port) return '';
      url.protocol = 'https:';
      return url.href;
    } catch {
      return '';
    }
  }
  return '';
}

function glyph(value) {
  const match = /^fa:(?:(solid|regular|light|brands?|duotone)[_/-])?([\w-]+)(?::(#[a-f0-9]+))?$/i.exec(value);
  if (!match) return null;
  const key = match[2].toLowerCase().replace(/[^a-z0-9]/g, '');
  const entry = Object.hasOwn(glyphs, key) ? glyphs[key] : null;
  if (!entry) return null;
  const [code, ...styles] = entry;
  const requested = match[1]?.toLowerCase().replace(/^brand$/, 'brands');
  const style = styles.includes(requested) ? requested
    : requested === 'light' && styles.includes('regular') ? 'regular' : styles.includes('solid') ? 'solid' : styles[0];
  const node = element('span', 'icon-glyph icon-' + style, String.fromCodePoint(code));
  node.style.color = colorValue(match[3] ?? '');
  return node;
}

function desktopGlyph(value) {
  const normalized = value.replaceAll('\\', '/').replace(/^(?:res:)?\/*/i, '').toLowerCase();
  const key = normalized.startsWith('qk:') ? normalized : 'res:' + normalized;
  const color = key.match(/:#[a-f0-9]+$/)?.[0] ?? '';
  const spec = aliases.get(key.slice(0, key.length - color.length))?.spec;
  return spec ? glyph(spec + color) : null;
}

export function icon(spec, fallback = '', className = '', frame = element('span', ('icon-frame ' + className).trim())) {
  frame.setAttribute('aria-hidden', 'true');
  const substitute = () => frame.replaceChildren(glyph(fallback) ?? element('span', 'fallback-glyph', '◆'));
  const value = typeof spec === 'string' ? spec.trim() : '';
  const picture = value && (glyph(value) ?? desktopGlyph(value));
  if (picture) {
    frame.append(picture);
    return frame;
  }
  const source = imageSrc(value);
  if (!source) {
    substitute();
    return frame;
  }
  const img = element('img');
  img.alt = '';
  img.loading = 'lazy';
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error', substitute, { once: true });
  img.src = source;
  frame.append(img);
  return frame;
}
