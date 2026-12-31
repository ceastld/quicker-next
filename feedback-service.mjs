import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Problem } from './quicker.mjs';
import { createFeedbackClient } from './feedback-client.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = (status, text) => new Problem(status, text);
const ownerMatch = (session, owner) => session?.accountId === owner
  || (session?.profile?.username && session.profile.username.toLowerCase() === owner.toLowerCase());
const equal = (a,b) => typeof a === 'string' && timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));

export async function openFeedbackService(dir, env = process.env) {
  const owner = env.QUICKER_FEEDBACK_OWNER, apiKey = env.QUICKER_FEEDBACK_KEY;
  if (!owner && !apiKey) return null;
  if (!owner || !apiKey || apiKey.length < 32) throw new Error('反馈服务必须配置账号和独立密钥。');
  const webhookUrl = env.QUICKER_FEEDBACK_WEBHOOK_URL, webhookSecret = env.QUICKER_FEEDBACK_WEBHOOK_SECRET;
  if (webhookUrl && (!webhookSecret || webhookSecret.length < 32)) throw new Error('反馈 Webhook 需要独立签名密钥。');
  if (dir instanceof URL) dir = fileURLToPath(dir);
  dir = join(dir, digest(owner.toLowerCase()));
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'master');
  try { await writeFile(file, randomBytes(32), { mode: 0o600, flag: 'wx' }); }
  catch (e) { if (e.code !== 'EEXIST') throw e; }
  return createFeedbackService({ owner, apiKey, file: join(dir, 'feedback.sqlite'), master: await readFile(file),
    webhookUrl, webhookSecret, allowReply: env.QUICKER_FEEDBACK_ALLOW_REPLY === '1' });
}

export function createFeedbackService({ owner, apiKey, file = ':memory:', master = randomBytes(32),
  upstream = createFeedbackClient(), fetcher = fetch, now = Date.now, interval = 60_000,
  webhookUrl, webhookSecret, allowReply = false, start = true }) {
  if (!owner || typeof apiKey !== 'string' || apiKey.length < 32 || master.length !== 32) throw new Error('反馈配置无效。');
  if (webhookUrl) {
    const u = new URL(webhookUrl);
    if (u.protocol !== 'https:' || u.username || u.password || u.hash || typeof webhookSecret !== 'string' || webhookSecret.length < 32)
      throw new Error('反馈 Webhook 配置无效。');
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA secure_delete=ON; PRAGMA busy_timeout=3000;'
    + 'CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL);'
    + 'CREATE TABLE IF NOT EXISTS grants(id INTEGER PRIMARY KEY CHECK(id=1),data BLOB NOT NULL,expires INTEGER NOT NULL);'
    + 'CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,data BLOB NOT NULL,'
    + 'created INTEGER NOT NULL,ack INTEGER NOT NULL DEFAULT 0,delivered INTEGER NOT NULL DEFAULT 0,attempts INTEGER NOT NULL DEFAULT 0,retryAt INTEGER NOT NULL DEFAULT 0);'
    + 'CREATE TABLE IF NOT EXISTS messages(serial INTEGER PRIMARY KEY,fingerprint TEXT NOT NULL,revision INTEGER NOT NULL);'
    + 'CREATE TABLE IF NOT EXISTS replies(id TEXT PRIMARY KEY,event TEXT NOT NULL,digest TEXT NOT NULL,state TEXT NOT NULL,receipt BLOB);');
  function seal(context, value) {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', master, iv);
    cipher.setAAD(Buffer.from(owner + ':' + context));
    return Buffer.concat([iv, cipher.update(JSON.stringify(value)), cipher.final(), cipher.getAuthTag()]);
  }
  function unseal(context, data) {
    const bytes = Buffer.from(data), cipher = createDecipheriv('aes-256-gcm', master, bytes.subarray(0,12));
    cipher.setAAD(Buffer.from(owner + ':' + context)); cipher.setAuthTag(bytes.subarray(-16));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]));
  }
  const get = (k, fallback = null) => {
    const row = db.prepare('SELECT v FROM meta WHERE k=?').get(k);
    return row ? JSON.parse(row.v) : fallback;
  };
  const set = (k,v) => db.prepare('INSERT INTO meta VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k,JSON.stringify(v));
  const emit = (id,value) => db.prepare('INSERT OR IGNORE INTO events(id,data,created) VALUES(?,?,?)')
    .run(id,seal(id,value),now());
  function grant() {
    const row = db.prepare('SELECT data,expires FROM grants WHERE id=1').get();
    if (!row || row.expires <= now()) throw fail(401,'请在 Quicker Next 重新授权反馈服务。');
    const data = unseal('grant',row.data);
    if (!ownerMatch(data,owner)) throw fail(403,'反馈账号不匹配。');
    return data;
  }
  let stopped = false, chain = Promise.resolve(), polling = false;
  function serial(fn) {
    if (stopped) return Promise.reject(fail(503,'反馈服务已停止。'));
    const task = chain.then(fn);
    chain = task.catch(() => {});
    return task;
  }
  async function enroll(session, baseline) {
    if (!ownerMatch(session,owner) || !session.token) throw fail(403,'仅配置的反馈账号可以启用收取服务。');
    if (baseline !== undefined && (!Number.isSafeInteger(baseline) || baseline < 0)) throw fail(400,'反馈基线无效。');
    // No state changes until the actual upstream account can read its own list.
    await upstream.notifications(session,1);
    const expires = Math.min(now()+90*86400_000, Number.isFinite(session.expiry) ? session.expiry : now()+8*3600_000);
    if (expires <= now()) throw fail(401,'Quicker 登录已过期。');
    const value = { accountId: session.accountId, profile: session.profile, token: session.token, expiry: session.expiry };
    db.prepare('INSERT OR REPLACE INTO grants VALUES(1,?,?)').run(seal('grant',value),expires);
    if (get('watermark') === null && baseline !== undefined) set('watermark',baseline);
    set('lastError',null);
    return { enabled:true,expires };
  }
  function status() {
    const row = db.prepare('SELECT expires FROM grants WHERE id=1').get();
    return { enabled: !!row && row.expires > now(), expires: row?.expires ?? null, watermark:get('watermark'),
      lastOk:get('lastOk'), lastError:get('lastError'), pending:db.prepare('SELECT COUNT(*) n FROM events WHERE ack=0').get().n };
  }
  function dashboard() {
    const summary = db.prepare('SELECT COUNT(*) total, SUM(ack) handled, SUM(delivered) delivered, SUM(CASE WHEN ack=0 AND delivered=0 AND attempts>0 THEN 1 ELSE 0 END) retrying FROM events').get();
    const recent = db.prepare('SELECT seq,id,data,created,ack,delivered,attempts FROM events ORDER BY seq DESC LIMIT 50').all().map(row => {
      const data = unseal(row.id, row.data);
      const replies = db.prepare('SELECT id,state,receipt FROM replies WHERE event=? ORDER BY rowid DESC LIMIT 1').get(row.id);
      const receipt = replies?.state === 'done' ? unseal('reply:'+replies.id, replies.receipt) : null;
      return {
        seq: row.seq, eventId: row.id, createdAt: row.created, handled: Boolean(row.ack),
        delivered: Boolean(row.delivered), attempts: row.attempts, type: data.type,
        title: data.type === 'topic' ? data.title : data.nickname,
        preview: data.preview, topicId: data.topicId, commentId: data.commentId,
        reply: receipt ? { id: receipt.id } : replies ? { unconfirmed: true } : null,
      };
    });
    return { ...status(), intervalMs: Math.max(30_000, interval), allowReply,
      webhook: { configured: Boolean(webhookUrl), delivered: summary.delivered ?? 0, retrying: summary.retrying ?? 0 },
      total: summary.total, handled: summary.handled ?? 0, recent };
  }
  function authorize(header) {
    if (!equal(header,'Bearer '+apiKey)) throw fail(401,'反馈服务需要独立密钥。');
  }
  const event = id => {
    const row = db.prepare('SELECT * FROM events WHERE id=?').get(id);
    if (!row) throw fail(404,'反馈事件不存在。');
    return { seq:row.seq,eventId:id,createdAt:row.created,data:unseal(id,row.data) };
  };
  const events = after => {
    if (!Number.isSafeInteger(after) || after < 0) throw fail(400,'反馈游标无效。');
    return { events:db.prepare('SELECT * FROM events WHERE seq>? AND ack=0 ORDER BY seq LIMIT 100').all(after)
      .map(r => ({ seq:r.seq,eventId:r.id,createdAt:r.created,data:unseal(r.id,r.data) })) };
  };
  async function collect() {
    const session = grant(), baseline=get('watermark'), records=[], seen=new Set();
    let page=1, finished=false;
    for (let i=0;i<25;i++) {
      const { notices,next } = await upstream.notifications(session,page);
      if (notices.some(n => seen.has(n.id))) throw fail(502,'Quicker 通知分页重复，未推进反馈水位。');
      for (const n of notices) { seen.add(n.id); records.push(n); }
      if (baseline===null || !notices.length || notices.some(n=>n.id<=baseline) || !next) { finished=true; break; }
      if (next<=page) throw fail(502,'Quicker 通知分页无效。');
      page=next;
    }
    if (!finished) throw fail(502,'通知积压超过单轮上限，未推进水位。');
    const messages=await upstream.messages(session);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (baseline !== null) for (const n of records.sort((a,b)=>a.id-b.id))
        if (n.id>baseline && n.type==='topic') emit('notification:'+n.id,n);
      set('watermark',Math.max(baseline??0,...records.map(n=>n.id)));
      const initialized=get('messagesInitialized',false);
      for (const m of messages) {
        const previous=db.prepare('SELECT fingerprint,revision FROM messages WHERE serial=?').get(m.serial);
        const fingerprint=digest([m.serial,m.preview]);
        const changed=m.unread && previous?.fingerprint!==fingerprint;
        const revision=(previous?.revision??0)+Number(changed);
        if (initialized && changed) emit('message:'+m.serial+':'+revision,{ type:'message',...m });
        db.prepare('INSERT INTO messages VALUES(?,?,?) ON CONFLICT(serial) DO UPDATE SET fingerprint=excluded.fingerprint,revision=excluded.revision')
          .run(m.serial,fingerprint,revision);
      }
      set('messagesInitialized',true); set('lastOk',now()); set('lastError',null);
      db.exec('COMMIT');
    } catch(e) { db.exec('ROLLBACK'); throw e; }
  }
  async function deliver() {
    if (!webhookUrl) return;
    for (const row of db.prepare('SELECT seq,id,attempts FROM events WHERE ack=0 AND delivered=0 AND retryAt<=? ORDER BY seq LIMIT 20').all(now())) {
      const body=JSON.stringify({ event:'quicker.feedback',id:row.id,seq:row.seq });
      const stamp=String(Math.floor(now()/1000));
      const signature=createHmac('sha256',webhookSecret).update(stamp+'.'+body).digest('hex');
      let ok=false;
      try {
        const response=await fetcher(webhookUrl,{method:'POST',redirect:'error',signal:AbortSignal.timeout(15_000),
          headers:{'Content-Type':'application/json','X-Quicker-Timestamp':stamp,'X-Quicker-Signature':'sha256='+signature,'Idempotency-Key':row.id},body});
        ok=response.ok;
      } catch {}
      db.prepare('UPDATE events SET delivered=?,attempts=attempts+1,retryAt=? WHERE seq=?')
        .run(Number(ok),now()+Math.min(3600_000,10_000*2**Math.min(row.attempts,8)),row.seq);
    }
  }
  async function tick() {
    if (polling || stopped) return;
    polling=true;
    try {
      await serial(async()=>{
        if (!status().enabled) return;
        try { await collect(); }
        catch (e) { set('lastError',e instanceof Problem ? e.message : 'Quicker 反馈读取失败。'); }
        await deliver();
      });
    } finally { polling=false; }
  }
  const timer=start?setInterval(()=>tick().catch(()=>{}),Math.max(30_000,interval)).unref():null;
  const ack=id=>({ok:db.prepare('UPDATE events SET ack=1 WHERE id=?').run(id).changes>0});
  const revoke=()=>{db.prepare('DELETE FROM grants').run();upstream.clear?.();return {enabled:false};};

  async function reply(input) {
    if (!allowReply) throw fail(403,'反馈回复未启用。');
    const { eventId, requestId, content, confirmed }=input??{};
    if (confirmed!==true || typeof eventId!=='string' || !/^[\w-]{16,100}$/.test(requestId??'')
      || typeof content!=='string' || !content.trim() || content.length>2000) throw fail(400,'请确认具体反馈回复内容。');
    const { data }=event(eventId);
    if (data.type!=='topic') throw fail(400,'仅支持当前通知关联的话题回复。');
    const hash=digest([eventId,content]), old=db.prepare('SELECT * FROM replies WHERE id=?').get(requestId);
    if (old) {
      if (old.digest!==hash) throw fail(409,'回复请求编号已使用。');
      if (old.state==='done') return unseal('reply:'+requestId,old.receipt);
      throw fail(409,'上次回复结果未确认，请先回读原话题，勿重复提交。');
    }
    const session=grant();
    const thread=await upstream.topic(session,data.topicId);
    const target = data.commentId ? thread.targets?.[data.commentId] : undefined;
    if (data.commentId && (!thread.anchors.includes(data.commentId) || !target)) throw fail(409,'反馈对应评论不再可见或无法定位回复入口，请先检查原话题。');
    db.prepare('INSERT INTO replies VALUES(?,?,?,?,NULL)').run(requestId,eventId,hash,'pending');
    const receipt=await upstream.reply(session,data.topicId,content,target);
    const checked=await upstream.topic(session,data.topicId);
    if (!checked.anchors.includes(receipt.id)) throw fail(409,'回复回执尚未在原话题确认，请先核对。');
    const result={...receipt,topicId:data.topicId,url:data.url+'#'+receipt.id};
    db.prepare("UPDATE replies SET state='done',receipt=? WHERE id=?").run(seal('reply:'+requestId,result),requestId);
    return result;
  }
  async function archive(input) {
    if (!allowReply) throw fail(403,'Feedback moderation is disabled');
    const {eventId, confirmed}=input??{};
    if (confirmed!==true || typeof eventId!=='string') throw fail(400,'Archive requires a confirmed event');
    const {data}=event(eventId);
    if (data.type!=='topic') throw fail(400,'Only action feedback may be archived');
    // Every queued event for the topic must already be handled; ACK itself is not an archive.
    const pending=db.prepare('SELECT id,data FROM events WHERE ack=0').all()
      .some(row=>{const value=unseal(row.id,row.data);return value.type==='topic' && value.topicId===data.topicId;});
    if (pending) throw fail(409,'Topic still has pending feedback');
    const receipts=db.prepare("SELECT r.id,r.receipt,e.id eventId,e.data FROM replies r JOIN events e ON e.id=r.event WHERE r.state='done'").all()
      .filter(row=>unseal(row.eventId,row.data).topicId===data.topicId)
      .map(row=>unseal('reply:'+row.id,row.receipt));
    if (!receipts.length) throw fail(409,'No verified reply for this topic');
    const session=grant(), thread=await upstream.topic(session,data.topicId);
    if ((!data.actionId && !thread.actionId) || (data.actionId && thread.actionId &&
      data.actionId.toLowerCase()!==thread.actionId.toLowerCase())) throw fail(400,'Only verified action feedback may be archived');
    if (!receipts.some(receipt=>thread.anchors.includes(receipt.id))) throw fail(409,'Verified reply is no longer present');
    const result=await upstream.archive(session,data.topicId);
    if (result.archived!==true) throw fail(409,'Archive not confirmed');
    return {...result,topicId:data.topicId,url:data.url};
  }
  return {
    tick, status, authorize,
    async manage(session,method,input={}) {
      if (!ownerMatch(session,owner)) throw fail(403,'仅配置的反馈账号可以管理。');
      return serial(async()=>{
        if (method==='status') return status();
        if (method==='dashboard') return dashboard();
        if (method==='enable' && input.confirmed===true) return enroll(session,input.baseline);
        if (method==='disable' && input.confirmed===true) return revoke();
        throw fail(400,'反馈设置无效。');
      });
    },
    async api(method,action,query,input={},authenticateAccount) {
      if (method==='GET' && action==='status') return status();
      if (method==='GET' && action==='events') return events(Number(query.get('after')??'0'));
      return serial(async()=>{
        if (method==='POST' && action==='enroll' && input.confirmed===true && typeof input.token==='string'
          && input.token.length>0 && input.token.length<8193) return enroll(await authenticateAccount({token:input.token}),input.baseline);
        if (method==='POST' && action==='ack' && typeof input.eventId==='string') return ack(input.eventId);
        if (method==='GET' && action==='topic') {
          const {data}=event(query.get('eventId'));
          if (data.type!=='topic') throw fail(400,'该事件不是话题。');
          return upstream.topic(grant(),data.topicId);
        }
        if (method==='POST' && action==='reply') return reply(input);
        if (method==='POST' && action==='archive') return archive(input);
        if (method==='POST' && action==='disable' && input.confirmed===true) return revoke();
        throw fail(404,'反馈接口不存在。');
      });
    },
    async close() {stopped=true;clearInterval(timer);await chain;upstream.clear?.();db.close();}
  };
}
