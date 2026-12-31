import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseNotifications, parseMessages, parseTopic, parseArchiveForm, createFeedbackClient } from '../feedback-client.mjs';
import { createFeedbackService } from '../feedback-service.mjs';
import { mockWorkspace } from '../fixtures/workspace.mjs';

const key='x'.repeat(40), account={accountId:'demo-user',profile:{username:'demo@example.invalid'},token:'upstream-test',expiry:Date.now()+86400_000};
const notice=(id,anchor=144336)=>'<div class="d-flex notification-item hover"><div><div class="notification-info">'
  +'<a href="/member/NotifyRedirect?id='+id+'&amp;ot=SharedAction&amp;oid=abc">动作</a>'
  +'<a href="/member/NotifyRedirect?id='+id+'&amp;ot=QaQuestion&amp;oid=43446&amp;anchor='+anchor+'">主题</a>'
  +'</div><div class="contification-content">一个需求</div></div></div>';
const msg=(preview='您好')=>'<div class="session-list"><div class="d-flex border-bottom has-new">'
  +'<div><a href="/Member/Msg/MsgWithUser?serial=42&amp;nickname=test"><img /></a></div>'
  +'<div><a href="/Member/Msg/MsgWithUser?serial=42&amp;nickname=test">测试用户</a>'
  +'<div class="text-black-50 font14"><span>'+preview+'</span></div></div></div></div>';
const page=(id,next)=>notice(id)+(next?'<a href="/Member/Notifications?p='+next+'">下一页</a>':'');
const parsed=(id)=>parseNotifications(notice(id)).notices[0];
const fake=()=>({
  pages:{1:{notices:[parsed(169893)],next:null}}, messageList:parseMessages(msg()),
  async notifications(session,page){ assert.ok(session.token); return this.pages[page]; },
  async messages(){return this.messageList;}, async topic(){return {title:'主题',content:'需求',anchors:[144336,144500],targets:{144336:{answerId:144334,commentId:144336}}};},
  async reply(){this.replies=(this.replies??0)+1;return {id:144500};}, clear(){},
});
const get=(s,action,params={})=>s.api('GET',action,new URLSearchParams(params));
const post=(s,action,input)=>s.api('POST',action,new URLSearchParams(),input);
const setup=(options={})=>createFeedbackService({owner:'demo-user',apiKey:key,start:false,...options});

test('解析站内通知、留言及评论锚点，不能把登录页当无消息',()=>{
  const r=parseNotifications(page(169894,2));
  assert.equal(r.next,2); assert.equal(r.notices[0].commentId,144336); assert.equal(r.notices[0].topicId,43446);
  assert.equal(r.notices[0].preview,'一个需求'); assert.equal(r.notices[0].actionId,'abc');
  assert.equal(parseMessages(msg())[0].preview,'您好');
  assert.throws(()=>parseNotifications('<form>Login</form>'),/格式有变/);
  assert.throws(()=>parseMessages('<form>Login</form>'),/格式有变/);
  const topic=parseTopic('<title>主题 - Quicker</title><body><p id="comment-144336">回复</p><button v-on:click="showAddComment(144334, 144336, 284581, `用户`)">回复</button><button v-on:click="showAddComment(144334, 144354, 284581, `用户`)">回复</button></body>');
  assert.deepEqual(topic.anchors,[144336,144354]);assert.deepEqual(topic.targets[144354],{answerId:144334,commentId:144354});
  assert.deepEqual(parseTopic('<title>主题 - Quicker</title><body><img src="https://files.getquicker.net/_sitefiles/kb/test.png"><img src="https://other.invalid/image.png"></body>').attachments,['https://files.getquicker.net/_sitefiles/kb/test.png']);
});

test('直接 HTTP 登录协议、Cookie 限域、只读列表与提交参数',async()=>{
  const seen=[];
  const fetcher=async(url,req)=>{
    const u=new URL(url);seen.push([u.pathname,req.method,req.headers]);
    if(u.hostname==='api.getquicker.net'){
      assert.equal(req.headers.Authorization,'Bearer upstream-test');return Response.json({IsSuccess:true,Data:'temp-test'});
    }
    assert.equal(u.hostname,'getquicker.net');
    if(u.pathname==='/member/redirect'){
      assert.equal(u.searchParams.get('token'),'temp-test');
      return new Response('',{status:302,headers:{Location:'/Member/Notifications','Set-Cookie':'site=test; Path=/; Secure'}});
    }
    assert.equal(req.headers.Cookie,'site=test');assert.equal(req.headers.Authorization,undefined);
    if(u.pathname==='/Member/Notifications')return new Response(page(169893));
    if(u.pathname==='/Member/Msg')return new Response(msg());
    if(u.pathname==='/site/CreateAnswer'){
      assert.equal(u.searchParams.get('questionId'),'43446');assert.match(JSON.parse(req.body).contentHtml,/&lt;script&gt;/);
      return Response.json({isSuccess:true,data:{id:144500}});
    }
    if(u.pathname==='/site/AddQuestionComment'){
      assert.deepEqual(JSON.parse(req.body),{anserId:144334,questionId:43446,contentHtml:'<p>追问</p>',parentCommentId:null,replyToCommentId:144336});
      return Response.json({isSuccess:true,data:{commentId:144501}});
    }
    throw new Error('unexpected route');
  };
  const c=createFeedbackClient({fetcher});
  assert.equal((await c.notifications(account,1)).notices[0].id,169893);
  assert.equal((await c.messages(account))[0].serial,42);
  assert.equal((await c.reply(account,43446,'<script>')).id,144500);
  assert.equal((await c.reply(account,43446,'追问',{answerId:144334,commentId:144336})).id,144501);
  assert.equal(seen.filter(r=>r[0].includes('GetTempToken')).length,1);
});

test('分页、去重、确认及数据库重启保留水位',async(t)=>{
  const dir=await mkdtemp(join(tmpdir(),'quicker-feedback-'));const file=join(dir,'db'), master=randomBytes(32), upstream=fake();
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let service=setup({file,master,upstream});
  await service.manage(account,'enable',{confirmed:true,baseline:169893});
  upstream.pages={1:{notices:[parsed(169895),parsed(169894)],next:2},2:{notices:[parsed(169893)],next:null}};
  await service.tick();
  assert.deepEqual((await get(service,'events')).events.map(e=>e.eventId),['notification:169894','notification:169895']);
  await post(service,'ack',{eventId:'notification:169894'});
  await service.close();
  service=setup({file,master,upstream});
  await service.tick();
  assert.equal(service.status().watermark,169895);
  assert.deepEqual((await get(service,'events')).events.map(e=>e.eventId),['notification:169895']);
  await service.close();
});

test('列表失败不推进水位，首次私信建基线，重复通知不重放',async(t)=>{
  const upstream=fake(), s=setup({upstream});t.after(()=>s.close());
  await s.manage(account,'enable',{confirmed:true,baseline:169893});
  await s.tick();
  assert.equal((await get(s,'events')).events.length,0);
  upstream.pages={1:{notices:[parsed(169894)],next:2}};
  await s.tick();assert.equal(s.status().watermark,169893);assert.ok(s.status().lastError);
  upstream.pages[2]={notices:[parsed(169893)],next:null};upstream.messageList=parseMessages(msg('新留言'));
  await s.tick();await s.tick();
  const events=(await get(s,'events')).events;
  assert.deepEqual(events.map(e=>e.data.type),['topic','message']);
});

test('签名 Webhook 仅通知事件编号，失败保留并重试',async(t)=>{
  const upstream=fake();let calls=0, clock=Date.now();
  const secret='s'.repeat(40), s=setup({upstream,now:()=>clock,webhookUrl:'https://example.invalid/hook',webhookSecret:secret,
    fetcher:async(url,req)=>{
      calls++;assert.equal(url,'https://example.invalid/hook');
      const payload=JSON.parse(req.body);assert.equal(payload.id,'notification:169894');
      assert.equal(payload.preview,undefined);assert.equal(req.headers['Idempotency-Key'],payload.id);
      assert.equal(req.headers['X-Quicker-Signature'],'sha256='+createHmac('sha256',secret)
        .update(req.headers['X-Quicker-Timestamp']+'.'+req.body).digest('hex'));
      return new Response('',{status:calls===1?503:200});
    }});t.after(()=>s.close());
  await s.manage(account,'enable',{confirmed:true,baseline:169893});
  upstream.pages={1:{notices:[parsed(169894),parsed(169893)],next:null}};
  await s.tick();await s.tick();assert.equal(calls,1);
  clock+=11000;await s.tick();await s.tick();assert.equal(calls,2);
  assert.equal((await get(s,'events')).events.length,1);
});

test('账号必须匹配，未明确授权不能启用，禁用后停止读取',async(t)=>{
  const upstream=fake(),s=setup({upstream});t.after(()=>s.close());
  await assert.rejects(s.manage({...account,accountId:'other'},'enable',{confirmed:true}),/仅配置/);
  await assert.rejects(s.manage({...account,accountId:'other'},'dashboard'),/仅配置/);
  await assert.rejects(s.manage(account,'enable',{}),/无效/);
  await s.manage(account,'enable',{confirmed:true,baseline:169893});await s.manage(account,'disable',{confirmed:true});
  await s.tick();assert.equal(s.status().enabled,false);assert.equal(s.status().lastOk,null);
});

test('确认回复必须绑定已收取的事件并回读，不重复提交',async(t)=>{
  const upstream=fake(),s=setup({upstream,allowReply:true});t.after(()=>s.close());
  await s.manage(account,'enable',{confirmed:true,baseline:169893});
  upstream.pages={1:{notices:[parsed(169894),parsed(169893)],next:null}};await s.tick();
  const input={eventId:'notification:169894',requestId:'unique-reply-000001',content:'测试回复',confirmed:true};
  await assert.rejects(post(s,'reply',{...input,confirmed:false}),/确认/);
  const receipt=await post(s,'reply',input);
  assert.equal(receipt.id,144500);assert.deepEqual(await post(s,'reply',input),receipt);assert.equal(upstream.replies,1);
  await assert.rejects(post(s,'reply',{...input,content:'变更回复'}),/已使用/);
});

test('Quicker Next 同进程路由默认关闭，启用时独立密钥和同源会话隔离',async(t)=>{
  const disabled=await mockWorkspace();t.after(disabled.close);
  assert.equal((await fetch(disabled.origin+'/api/v1/feedback/events')).status,404);
  const upstream=fake(), feedback=setup({upstream}), site=await mockWorkspace(undefined,{feedback});t.after(site.close);
  const root=site.origin, auth={Authorization:'Bearer '+key};
  assert.equal((await fetch(root+'/api/v1/feedback/status')).status,401);
  assert.equal((await fetch(root+'/api/v1/feedback/status',{headers:{...auth,Origin:root}})).status,403);
  const login=await fetch(root+'/api/login',{method:'POST',headers:{Origin:root,'Content-Type':'application/json'},
    body:JSON.stringify({token:'one-shot'})});
  assert.equal(login.status,200);
  const browser={Origin:root,'Content-Type':'application/json',Cookie:login.headers.get('set-cookie').split(';')[0],
    'X-Quicker-Session':login.headers.get('x-quicker-session')};
  const enroll=await fetch(root+'/api/feedback/enable',{method:'POST',headers:browser,body:JSON.stringify({confirmed:true,baseline:169893})});
  assert.equal(enroll.status,200);
  upstream.pages={1:{notices:[parsed(169894),parsed(169893)],next:null}};
  await feedback.tick();
  const r=await fetch(root+'/api/v1/feedback/events',{headers:auth});
  assert.equal(r.status,200);assert.equal((await r.json()).events[0].eventId,'notification:169894');
  const ack=await fetch(root+'/api/v1/feedback/ack',{method:'POST',headers:{...auth,'Content-Type':'application/json'},
    body:JSON.stringify({eventId:'notification:169894'})});
  assert.equal(ack.status,200);assert.deepEqual((await (await fetch(root+'/api/v1/feedback/events',{headers:auth})).json()).events,[]);
  const dashboard = await fetch(root+'/api/feedback/dashboard',{headers:browser});
  assert.equal(dashboard.status,200);
  const data = await dashboard.json();
  assert.equal(data.pending,0);
  assert.equal(data.total,1);
  assert.equal(data.handled,1);
  assert.equal(data.webhook.configured,false);
  assert.equal(data.recent[0].eventId,'notification:169894');
  assert.equal(data.recent[0].handled,true);
  assert.doesNotMatch(JSON.stringify(data),new RegExp(key));
  assert.equal((await fetch(root+'/api/feedback/dashboard',{headers:{...browser,'X-Quicker-Session':'wrong'}})).status,401);
});


test('授权页复用现有登录，不暴露独立密钥或会话凭据',async(t)=>{
  const upstream=fake(), feedback=setup({upstream}), site=await mockWorkspace(undefined,{feedback});t.after(site.close);
  const response=await fetch(site.origin+'/feedback');
  assert.equal(response.status,200);
  const page=await response.text();
  assert.match(page,/授权并开始收取/);assert.match(page,/src="\/feedback.js"/);
  assert.doesNotMatch(page,new RegExp(key));
  assert.equal((await fetch(site.origin+'/feedback.css')).status,200);
  const script=await (await fetch(site.origin+'/feedback.js')).text();
  assert.match(script,/X-Quicker-Session/);assert.match(script,/\/api\/session/);assert.doesNotMatch(script,new RegExp(key));
  assert.equal((await fetch(site.origin+'/api/feedback/status')).status,401);
  assert.equal((await fetch(site.origin+'/api/feedback/dashboard')).status,401);
  assert.match(page,/Webhook 与 API/);
  assert.match(page,/最近反馈事件/);
  assert.match(script,/dashboard/);
});

const archiveForm=(archived,id=43446)=>'<form method="post"><button formaction="/QA/AdminQuestion?id='+id+'&amp;handler=Archive">'
  +(archived?'取消归档':'归档')+'</button><input name="__RequestVerificationToken" type="hidden" value="csrf-test"></form>';

test('archive form validates exact topic, action and state',()=>{
  assert.deepEqual(parseArchiveForm(archiveForm(false),43446),{archived:false,token:'csrf-test'});
  assert.equal(parseArchiveForm(archiveForm(true),43446).archived,true);
  assert.throws(()=>parseArchiveForm(archiveForm(false,43447),43446));
  assert.throws(()=>parseArchiveForm(archiveForm(false).replace('/QA/','https://evil.invalid/QA/'),43446));
  assert.throws(()=>parseArchiveForm(archiveForm(false).replace('csrf-test',''),43446));
});

test('archive uses authenticated CSRF form, never re-toggles after success',async()=>{
  let archived=false,writes=0;
  const fetcher=async(url,req)=>{
    const u=new URL(url);
    if(u.hostname==='api.getquicker.net') return Response.json({IsSuccess:true,Data:'temp-test'});
    if(u.pathname==='/member/redirect')return new Response('',{status:302,headers:{Location:'/Member/Notifications','Set-Cookie':'site=test; Path=/; Secure'}});
    assert.equal(req.headers.Cookie,'site=test');
    if(u.pathname==='/Member/Notifications')return new Response(page(169893));
    assert.equal(u.pathname,'/QA/AdminQuestion');
    assert.equal(u.searchParams.get('id'),'43446');
    if(req.method==='POST'){
      writes++;
      assert.equal(u.searchParams.get('handler'),'Archive');
      assert.equal(req.headers['Content-Type'],'application/x-www-form-urlencoded');
      assert.equal(new URLSearchParams(req.body).get('__RequestVerificationToken'),'csrf-test');
      archived=!archived;
      return new Response('',{status:302,headers:{Location:'/QA/AdminQuestion?id=43446'}});
    }
    return new Response(archiveForm(archived));
  };
  const c=createFeedbackClient({fetcher});
  assert.deepEqual(await c.archive(account,43446),{archived:true,changed:true});
  assert.deepEqual(await c.archive(account,43446),{archived:true,changed:false});
  assert.equal(writes,1);
});

test('archive requires confirmed existing action, verified reply and all topic events acknowledged',async(t)=>{
  const upstream=fake(), s=setup({upstream,allowReply:true});t.after(()=>s.close());
  let archived=false,writes=0;
  upstream.archive=async(session,id)=>{assert.equal(id,43446);const changed=!archived;if(changed)writes++;archived=true;return {archived,changed};};
  await s.manage(account,'enable',{confirmed:true,baseline:169893});
  upstream.pages={1:{notices:[parsed(169895),parsed(169894),parsed(169893)],next:null}};await s.tick();
  const input={eventId:'notification:169894',confirmed:true};
  await assert.rejects(post(s,'archive',{...input,confirmed:false}));
  await assert.rejects(post(s,'archive',input),/pending/);
  await post(s,'ack',{eventId:input.eventId});
  await assert.rejects(post(s,'archive',input),/pending/);
  await post(s,'ack',{eventId:'notification:169895'});
  await assert.rejects(post(s,'archive',input),/No verified reply/);
  await post(s,'reply',{...input,requestId:'unique-reply-archive-01',content:'verified reply'});
  assert.equal((await post(s,'archive',input)).changed,true);
  assert.equal((await post(s,'archive',input)).changed,false);
  assert.equal(writes,1);
  assert.equal(s.status().pending,0);
});

test('nested comment without action ID is bound to the actual action discussion',async(t)=>{
  const actionId='a9c8d61e-dbab-4d5a-991f-08da410f3c1c';
  assert.equal(parseTopic('<title>Topic - Quicker</title><body><a href="/Share/Actions/Topics?code='+actionId+'">Discussion</a></body>').actionId,actionId);
  const upstream=fake(),s=setup({upstream,allowReply:true});t.after(()=>s.close());
  const topic=await upstream.topic();
  upstream.topic=async()=>({...topic,actionId:null});
  upstream.archive=async()=>({archived:true,changed:true});
  await s.manage(account,'enable',{confirmed:true,baseline:169893});
  upstream.pages={1:{notices:[{...parsed(169894),actionId:null},parsed(169893)],next:null}};await s.tick();
  const eventId='notification:169894';
  await post(s,'reply',{eventId,confirmed:true,requestId:'unique-reply-nested-01',content:'verified reply'});
  await post(s,'ack',{eventId});
  await assert.rejects(post(s,'archive',{eventId,confirmed:true}),/Only verified action/);
  upstream.topic=async()=>({...topic,actionId});
  assert.equal((await post(s,'archive',{eventId,confirmed:true})).archived,true);
});
