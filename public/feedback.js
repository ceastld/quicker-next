const account = document.querySelector('#feedback-account');
const state = document.querySelector('#feedback-state');
const enable = document.querySelector('#feedback-enable');
const disable = document.querySelector('#feedback-disable');
const baseline = document.querySelector('#feedback-baseline');
let tag;
async function request(path, body) {
  const headers = tag ? {'X-Quicker-Session':tag} : {};
  if (body !== undefined) headers['Content-Type']='application/json';
  const res=await fetch(path,{headers,method:body===undefined?'GET':'POST',body:body===undefined?undefined:JSON.stringify(body),credentials:'same-origin',cache:'no-store'});
  const value=await res.json().catch(()=>({}));
  if(!res.ok) throw new Error(value.error || '请求失败。');
  return {value,tag:res.headers.get('X-Quicker-Session')};
}
const byId = id => document.getElementById(id);
const set = (id, value) => { byId(id).textContent = value ?? '—'; };
const date = value => value ? new Date(value).toLocaleString() : '—';
const topicUrl = (topicId, commentId) => Number.isSafeInteger(topicId) && topicId > 0
  ? 'https://getquicker.net/Common/Topics/ViewTopic/'+topicId+(Number.isSafeInteger(commentId) && commentId > 0 ? '#'+commentId : '') : null;
function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}
function link(text, url) {
  const el = node('a', text);
  el.href = url;
  el.target = '_blank';
  el.rel = 'noopener noreferrer';
  return el;
}
function renderEvents(events) {
  const list = byId('feedback-events');
  list.replaceChildren();
  if (!events.length) list.append(node('p','暂无已收取的反馈。','hint'));
  for (const event of events) {
    const item = node('article',undefined,'event'), head = node('div',undefined,'event-head');
    const url = topicUrl(event.topicId,event.commentId), title = event.title || (event.type === 'message' ? '私信' : '话题反馈');
    head.append(url ? link(title,url) : node('strong',title),node('span',event.handled?'已处理':'待处理','badge'+(event.handled?'':' pending')));
    item.append(head,node('small',date(event.createdAt)+' · '+event.eventId));
    if (event.preview) item.append(node('p',event.preview));
    const receipt = topicUrl(event.topicId,event.reply?.id);
    if (event.reply?.id && receipt) item.append(link('查看已确认回复',receipt));
    else if (event.reply?.unconfirmed) item.append(node('p','回复结果待核对','hint'));
    if (event.delivered || event.attempts) item.append(node('p',event.delivered?'Webhook 已推送':event.handled?'已处理（未确认推送）':'Webhook 待重试 · '+event.attempts+' 次尝试','hint'));
    list.append(item);
  }
}
function clearDashboard() {
  for (const id of ['feedback-dashboard','feedback-webhook','feedback-history']) byId(id).hidden = true;
  byId('feedback-events').replaceChildren();
  enable.hidden = disable.hidden = true;
  account.textContent = '';
}
async function show() {
  clearDashboard();
  tag = undefined;
  const session = await request('/api/session');
  if (!session.value.user || !session.tag) {
    state.textContent='请返回工作台登录你的 Quicker 账号，再打开本页。'; return;
  }
  tag=session.tag;
  account.textContent='当前登录：'+(session.value.user.name || session.value.user.username || 'Quicker');
  const {value}=await request('/api/feedback/dashboard');
  const stale = value.lastOk && Date.now()-value.lastOk>3*value.intervalMs;
  state.textContent=value.enabled ? value.lastError ? '已授权，最近收取失败：'+value.lastError
    : stale ? '已授权，最近收取超时，请检查服务器。' : value.lastOk ? '收取正常' : '已授权，等待首次收取。'
    : '尚未授权或授权已过期，服务器不会继续收取。';
  for (const [id,v] of Object.entries({
    'feedback-pending':value.pending,'feedback-handled':value.handled,'feedback-total':value.total,
    'feedback-last':date(value.lastOk),'feedback-watermark':value.watermark,'feedback-expiry':date(value.expires),
    'feedback-interval':Math.round(value.intervalMs/1000)+' 秒',
    'webhook-state':value.webhook.configured?'已配置签名推送':'未配置 Webhook · 当前通过队列 API 拉取',
    'webhook-delivered':value.webhook.delivered,'webhook-retrying':value.webhook.retrying,
    'feedback-replies':value.allowReply?'已启用':'未启用'
  })) set(id,v);
  renderEvents(value.recent);
  for (const id of ['feedback-dashboard','feedback-webhook','feedback-history']) byId(id).hidden = false;
  enable.hidden=value.enabled; disable.hidden=!value.enabled;
}
async function perform(action, body) {
  const buttons=[...document.querySelectorAll('button')];
  buttons.forEach(b=>b.disabled=true);
  try {
    state.textContent='正在验证 Quicker 后端连接…';
    await request('/api/feedback/'+action,body);
    await show();
  } catch(e) { state.textContent=e.message; }
  finally {buttons.forEach(b=>b.disabled=false);}
}
enable.addEventListener('submit',e=>{
  e.preventDefault();
  const value=baseline.value.trim(), body={confirmed:true};
  if(value!=='') {
    const id=Number(value);
    if(!Number.isSafeInteger(id)||id<0){state.textContent='请输入有效的通知 ID。';return;}
    body.baseline=id;
  }
  void perform('enable',body);
});
disable.addEventListener('click',()=>{ if (window.confirm('撤销授权后服务器将停止继续收取反馈，保留原有记录。确定？')) void perform('disable',{confirmed:true}); });
byId('feedback-refresh').addEventListener('click',async ()=>{
  const button=byId('feedback-refresh');
  button.disabled=true;
  try { await show(); } catch(e) { state.textContent=e.message; }
  finally { button.disabled=false; }
});
show().catch(e=>state.textContent=e.message);