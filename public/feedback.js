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
async function show() {
  const session=await request('/api/session');
  if (!session.value.user || !session.tag) {
    state.textContent='请返回工作台登录你的 Quicker 账号，再打开本页。'; return;
  }
  tag=session.tag;
  account.textContent='当前登录：'+(session.value.user.name || session.value.user.username || 'Quicker');
  const {value}=await request('/api/feedback/status');
  const since=value.lastOk ? '；最近成功收取：'+new Date(value.lastOk).toLocaleString() : '';
  state.textContent=value.enabled ? '已授权收取，待处理 '+value.pending+' 条'+since+(value.lastError?'；最近错误：'+value.lastError:'') : '尚未授权，服务器不会收取你的反馈。';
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
disable.addEventListener('click',()=>void perform('disable',{confirmed:true}));
show().catch(e=>state.textContent=e.message);