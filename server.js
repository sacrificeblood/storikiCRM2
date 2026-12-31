require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { pool, initSchema } = require('./db');
const prepareLinkTarget=require('./link-target');
const traffbraza=require('./traffbraza');

const texts=require('./creative-texts');
const textAuthor=texts.author;
const visuals=require('./visual-storage');
const app = express();
const PORT = process.env.PORT || 3000;

// ---------- Telegram notifications for the Tasks board ----------
// Fully optional: if TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID aren't set, this quietly does nothing.
const TASK_COLUMN_LABELS = { todo: 'To Do', in_progress: 'In Progress', confirm: 'Подтвердить', done: 'Done' };
const KYIV_TIMEZONE = 'Europe/Kyiv';
async function sendTelegramMessage(text){
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if(!token || !chatId) return false;
  try{
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
    });
    if(!res.ok){
      const body = await res.text();
      console.error('Telegram send failed:', res.status, body);
      return false;
    }
    return true;
  }catch(e){
    console.error('Telegram send error:', e.message);
    return false;
  }
}

// Atomically reserve an event before delivering it. This is what prevents duplicated
// messages when the browser sends the same save/delete request twice.
async function sendTaskTelegramOnce(taskId, eventKey, text){
  const claim = await pool.query(
    `INSERT INTO task_notification_log (task_id, event_key) VALUES ($1,$2)
     ON CONFLICT DO NOTHING RETURNING task_id`,
    [taskId, eventKey]
  );
  if(claim.rowCount){
    const sent=await sendTelegramMessage(text);
    // A temporary Telegram failure must not permanently consume the event.
    if(!sent) await pool.query('DELETE FROM task_notification_log WHERE task_id=$1 AND event_key=$2',[taskId,eventKey]);
    return sent;
  }
  return false;
}

function kyivNow(){
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: KYIV_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date()).reduce((out, p) => { out[p.type] = p.value; return out; }, {});
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    minuteOfDay: Number(parts.hour) * 60 + Number(parts.minute)
  };
}

function validDailyTime(value){ return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || '')); }

async function deliverDueTaskReminders(){
  const { date, minuteOfDay } = kyivNow();
  const result = await pool.query(`SELECT id, data FROM entities WHERE type='task'`);
  for(const row of result.rows){
    const task = row.data || {};
    if(!task.dailyReminder || task.remindersEnabled === false || !validDailyTime(task.reminderTime)) continue;
    if(task.completedForDate === date) continue;
    const manualStartedAt = Date.parse(task.manualReminderStartedAt || '');
    if(Number.isFinite(manualStartedAt)){
      const elapsed = Date.now() - manualStartedAt;
      if(elapsed < 5 * 60 * 1000) continue;
      const interval = Math.floor(elapsed / (5 * 60 * 1000));
      await sendTaskTelegramOnce(
        row.id,
        `manual-timer:${manualStartedAt}:${interval}`,
        `⏰ <b>Выполни это задание!</b>\n${escapeHtmlTg(task.title || '(без названия)')}` +
          (task.description ? `\n${escapeHtmlTg(task.description)}` : '')
      );
      continue;
    }
    const [hours, minutes] = task.reminderTime.split(':').map(Number);
    const dueAt = hours * 60 + minutes;
    // Due time plus every five minutes afterwards. The notification log makes this
    // safe even if the process runs the check more than once in a minute.
    // Do not require the process to wake up on an exact five-minute boundary.
    // Railway can restart or briefly pause a container; the next check should
    // still deliver the currently due reminder instead of silently skipping it.
    if(minuteOfDay < dueAt) continue;
    const interval = Math.floor((minuteOfDay - dueAt) / 5);
    await sendTaskTelegramOnce(
      row.id,
      `reminder:${date}:${interval}`,
      `⏰ <b>Выполни это задание!</b>\n${escapeHtmlTg(task.title || '(без названия)')}` +
        (task.description ? `\n${escapeHtmlTg(task.description)}` : '')
    );
  }
}

async function deliverDueNoteReminders(){
  const {date,time}=kyivNow(),nowKey=`${date}T${time}`;
  const result=await pool.query(`SELECT id,data FROM entities WHERE type='note'`);
  for(const row of result.rows){
    const note=row.data||{},reminderAt=String(note.reminderAt||'');
    if(!note.reminderEnabled || !/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(reminderAt)) continue;
    if(reminderAt>nowKey || note.reminderSentFor===reminderAt) continue;
    const recipientId=String(note.reminderRecipientId||'');
    let mention='';
    if(recipientId){
      const recipient=await pool.query('SELECT telegram_username FROM users WHERE id=$1 AND active=true',[recipientId]);
      mention=telegramMention(recipient.rows[0]?.telegram_username);
    }
    const eventKey=`note-reminder:${reminderAt}:${recipientId||'none'}`;
    const sent=await sendTaskTelegramOnce(
      row.id,
      eventKey,
      `⏰ <b>Напоминание из заметок</b>${mention?` · ${mention}`:''}\n<b>${escapeHtmlTg(note.title||'Без названия')}</b>`+
        (note.text?`\n${escapeHtmlTg(note.text)}`:'')
    );
    const delivered=sent || !!(await pool.query('SELECT 1 FROM task_notification_log WHERE task_id=$1 AND event_key=$2',[row.id,eventKey])).rowCount;
    if(delivered){
      await pool.query(
        `UPDATE entities SET data=jsonb_set(jsonb_set(data,'{reminderSentFor}',to_jsonb($2::text),true),'{reminderSentAt}',to_jsonb(now()::text),true),updated_at=now() WHERE id=$1 AND type='note'`,
        [row.id,reminderAt]
      );
    }
  }
}

async function seedDefaultDailyTasks(){
  const defaults = [
    { id:'daily-spend-yesterday', title:'Внести spend за вчерашний день в таблицу', description:'Заполнить spend за вчерашний день.', reminderTime:'10:00' },
    { id:'daily-spend-revenue-chat', title:'Выписать spend / revenue в чат', description:'Отправить spend и revenue в чат.', reminderTime:'20:00' }
  ];
  for(const task of defaults){
    await pool.query(
      `INSERT INTO entities (id, type, data, updated_at) VALUES ($1,'task',$2,now()) ON CONFLICT (id) DO NOTHING`,
      [task.id, JSON.stringify({ ...task, column:'todo', createdAt:Date.now(), dailyReminder:true, remindersEnabled:true })]
    );
  }
}

app.use(express.json({ limit: '12mb' }));

// ---------- Authentication and workspace isolation ----------
const SESSION_COOKIE = 'minon_session';
const SESSION_DAYS = 14;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;
const loginAttempts = new Map();
function uid(){ return crypto.randomBytes(18).toString('base64url'); }
function hashToken(token){ return crypto.createHash('sha256').update(token).digest('hex'); }
function hashPassword(password){
  const salt=crypto.randomBytes(16).toString('hex');
  const hash=crypto.scryptSync(password,salt,64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
function verifyPassword(password, stored){
  const [,salt,expected]=String(stored||'').split(':');
  if(!/^[a-f0-9]{32}$/i.test(salt||'') || !/^[a-f0-9]{128}$/i.test(expected||'')) return false;
  const actual=crypto.scryptSync(password,salt,64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(actual,'hex'),Buffer.from(expected,'hex'));
}
function readCookie(req, name){
  const raw=req.headers.cookie||'';
  const found=raw.split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='));
  return found ? decodeURIComponent(found.slice(name.length+1)) : '';
}
function unauthenticated(req,res,message){
  // Browser pages should land on the login form, while API clients still receive
  // a machine-readable 401 for their own recovery logic.
  if(!req.originalUrl.startsWith('/api/')) return res.redirect(['/spy','/spy.html'].includes(req.path)?'/login?next=spy':'/login');
  return res.status(401).json({error:message});
}
const FEATURE_TYPES={
  dashboard:['layer','fan','cre','link','freg'], notes:['note','noteLink'], tasks:['task'],
  reports:['spendRevDay','launchPlan'], accs:['accagent','accsoc','acc'], creatives:['creogeo','creocreative','linkBuilder'], campaigns:['campgeo','campcampaign','geocipher'], creativeTexts:['creativeTextDoc']
};
function featureForType(type){ return Object.keys(FEATURE_TYPES).find(key=>FEATURE_TYPES[key].includes(type)); }
function normalizeTelegramUsername(value){
  const username=String(value||'').trim().replace(/^@+/, '');
  return username && /^[A-Za-z0-9_]{5,32}$/.test(username) ? username : '';
}
// PostgreSQL JSONB rejects NUL and unpaired UTF-16 surrogate code units. They are
// occasionally embedded in copied RTL/Urdu text by ad tools and rich-text pages.
// Keep every valid Unicode character intact; only remove data JSON cannot represent.
function normalizeStoredText(value){
  const source=String(value??'');
  let result='';
  for(let i=0;i<source.length;i++){
    const code=source.charCodeAt(i);
    if(code===0) continue;
    if(code>=0xD800 && code<=0xDBFF){
      const next=source.charCodeAt(i+1);
      if(next>=0xDC00 && next<=0xDFFF){ result+=source[i]+source[i+1]; i++; }
      else result+='�';
      continue;
    }
    if(code>=0xDC00 && code<=0xDFFF){ result+='�'; continue; }
    result+=source[i];
  }
  return result.normalize('NFC');
}
function normalizeEntityPayload(value){
  if(typeof value==='string') return normalizeStoredText(value);
  if(Array.isArray(value)) return value.map(normalizeEntityPayload);
  if(value && typeof value==='object'){
    return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,normalizeEntityPayload(item)]));
  }
  return value;
}
function telegramMention(username){
  const normalized=normalizeTelegramUsername(username);
  return normalized ? `@${normalized}` : '';
}
async function buyerMentionForCanvas(canvasId){
  const result=await pool.query(
    `SELECT u.telegram_username FROM crm_canvases c JOIN users u ON u.id=c.owner_id WHERE c.id=$1 AND u.active=true`,
    [canvasId]
  );
  return telegramMention(result.rows[0]?.telegram_username);
}
async function isTelegramRecipientForCanvas(canvasId,userId){
  if(!userId) return true;
  const result=await pool.query(
    `SELECT 1 FROM users u WHERE u.id=$2 AND u.active=true AND u.telegram_username IS NOT NULL AND u.telegram_username<>'' AND (
      u.role='admin' OR u.id=(SELECT owner_id FROM crm_canvases WHERE id=$1)
      OR u.workspace_id=(SELECT owner_id FROM crm_canvases WHERE id=$1)
      OR EXISTS(SELECT 1 FROM canvas_access a WHERE a.canvas_id=$1 AND a.user_id=u.id)
    )`,
    [canvasId,userId]
  );
  return !!result.rowCount;
}
function publicUser(row){ return { id:row.id, email:row.email, name:row.display_name, role:row.role, workspaceId:row.workspace_id, permissions:row.permissions||{}, graphX:row.graph_x, graphY:row.graph_y, telegramUsername:row.telegram_username||'' }; }
function hasEditAccess(user,type){ return user.role==='admin' || user.permissions?.[featureForType(type)]!==false; }
async function requireAuth(req,res,next){
  try{
    const token=readCookie(req,SESSION_COOKIE);
    if(!token) return unauthenticated(req,res,'Требуется вход');
    const result=await pool.query(
      `SELECT u.id,u.email,u.display_name,u.role,u.workspace_id,u.permissions,u.graph_x,u.graph_y,u.telegram_username, b.id AS assigned_buyer FROM user_sessions s
       JOIN users u ON u.id=s.user_id
       LEFT JOIN users b ON b.id=u.workspace_id AND b.active=true AND b.role='buyer'
       WHERE s.token_hash=$1 AND s.expires_at>now() AND u.active=true`, [hashToken(token)]
    );
    if(!result.rows.length) return unauthenticated(req,res,'Сессия истекла');
    req.user=publicUser(result.rows[0]);
    req.assignedBuyer=result.rows[0].assigned_buyer;
    next();
  }catch(e){ next(e); }
}
function requireRole(...roles){ return (req,res,next)=>roles.includes(req.user.role)?next():res.status(403).json({error:'Недостаточно прав'}); }
function workspaceFor(req){ return req.canvasId || (req.user.role==='admin' ? 'main' : req.user.workspaceId); }
const PRIVATE_ENTITY_TYPES=new Set(['linkBuilder','creativeTextDoc']);
function linkWorkspace(req){
  return req.user.role==='assistant' ? (req.assignedBuyer ? 'private:'+req.assignedBuyer : null) : privateWorkspaceFor(req);
}
function privateWorkspaceFor(req){ return 'private:'+req.user.id; }
function entityWorkspaceFor(req,type){ return type==='linkBuilder'?linkWorkspace(req):PRIVATE_ENTITY_TYPES.has(type)?privateWorkspaceFor(req):workspaceFor(req); }
function entityIdFor(req,type,id){ return PRIVATE_ENTITY_TYPES.has(type)?`${entityWorkspaceFor(req,type)}:${type}:${id}`:id; }
function canEditEntity(req, type, existing){
  return hasEditAccess(req.user,type);
}
function isDailyTaskCompletion(user, type, existing, nextData){
  return user.role==='assistant' && type==='task' && !!existing?.data?.dailyReminder && nextData?.column==='done';
}
function setSessionCookie(res, token){
  res.cookie(SESSION_COOKIE,token,{httpOnly:true,sameSite:'lax',secure:process.env.NODE_ENV==='production',maxAge:SESSION_DAYS*24*60*60*1000,path:'/'});
}
function loginKey(req,email){ return `${req.ip||req.socket?.remoteAddress||'unknown'}:${email}`; }
function checkLoginLimit(key){
  const now=Date.now(), current=loginAttempts.get(key);
  if(!current || now-current.startedAt>=LOGIN_WINDOW_MS){ loginAttempts.set(key,{startedAt:now,count:0}); return 0; }
  return current.count;
}
function recordFailedLogin(key){
  const current=loginAttempts.get(key)||{startedAt:Date.now(),count:0};
  current.count+=1; loginAttempts.set(key,current);
}

app.disable('x-powered-by');
app.use((req,res,next)=>{
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob: https://tyver.io https://*.tyver.io https://*.amazonaws.com https://*.cloudfront.net "+visuals.origin+"; media-src 'self' blob: https://tyver.io https://*.tyver.io https://*.amazonaws.com https://*.cloudfront.net "+visuals.origin+"; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self' "+visuals.origin+"; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'");
  next();
});
async function seedAdmin(){
  const email=String(process.env.ADMIN_EMAIL||'').trim().toLowerCase();
  const password=String(process.env.ADMIN_PASSWORD||'');
  if(!email || !password) return;
  const exists=await pool.query('SELECT id FROM users WHERE email=$1',[email]);
  if(!exists.rows.length){
    await pool.query('INSERT INTO users (id,email,display_name,role,password_hash) VALUES ($1,$2,$3,$4,$5)',[uid(),email,'Администратор','admin',hashPassword(password)]);
    console.log('Initial admin account created');
  }
  const admin=await pool.query(`SELECT id FROM users WHERE email=$1 AND role='admin'`,[email]);
  if(admin.rows.length) await pool.query(`INSERT INTO crm_canvases (id,owner_id,name) VALUES ('main',$1,'CRM админа') ON CONFLICT (id) DO NOTHING`,[admin.rows[0].id]);
}

app.post('/api/auth/login', async (req,res)=>{
  try{
    const email=String(req.body?.email||'').trim().toLowerCase();
    const password=String(req.body?.password||'');
    if(email.length>254 || password.length>256) return res.status(401).json({error:'Неверный email или пароль'});
    const key=loginKey(req,email);
    if(checkLoginLimit(key)>=LOGIN_MAX_ATTEMPTS){
      res.setHeader('Retry-After',String(Math.ceil(LOGIN_WINDOW_MS/1000)));
      return res.status(429).json({error:'Слишком много попыток. Попробуйте через 15 минут'});
    }
    const result=await pool.query('SELECT * FROM users WHERE email=$1 AND active=true',[email]);
    if(!result.rows.length || !verifyPassword(password,result.rows[0].password_hash)){
      recordFailedLogin(key);
      return res.status(401).json({error:'Неверный email или пароль'});
    }
    loginAttempts.delete(key);
    const token=uid();
    await pool.query('INSERT INTO user_sessions (token_hash,user_id,expires_at) VALUES ($1,$2,now() + ($3 || \' days\')::interval)',[hashToken(token),result.rows[0].id,String(SESSION_DAYS)]);
    setSessionCookie(res,token);
    res.json({user:publicUser(result.rows[0])});
  }catch(e){ console.error('login failed',e); res.status(500).json({error:'Не удалось выполнить вход'}); }
});
app.post('/api/auth/logout', requireAuth, async (req,res)=>{
  await pool.query('DELETE FROM user_sessions WHERE token_hash=$1',[hashToken(readCookie(req,SESSION_COOKIE))]);
  res.clearCookie(SESSION_COOKIE,{path:'/'}); res.json({ok:true});
});
app.get('/api/auth/me', requireAuth, (req,res)=>res.json({user:req.user}));

// Quick way to check from a browser whether the database is actually reachable:
// just open https://your-site/api/health
app.get('/api/health', async (req, res) => {
  try{
    const result = await pool.query('SELECT NOW() as now, (SELECT count(*) FROM entities) as entities');
    res.json({ ok: true, db: 'connected', serverTime: result.rows[0].now, entityCount: Number(result.rows[0].entities) });
  }catch(e){
    console.error('health check failed',e.message);
    res.status(503).json({ ok: false, db: 'error' });
  }
});

// The client uses this for countdowns, so a laptop with an incorrect clock cannot
// make a Kiev-time task look overdue or postpone its visible reminder.
app.get('/api/time', (req, res) => {
  res.json({ now: new Date().toISOString(), kyiv: kyivNow() });
});

// Everything below this line is private workspace data.
app.use('/api', requireAuth);
visuals.routes(app,hasEditAccess);
// A different login in a second tab changes the shared session cookie.
app.use('/api/entities',(req,res,next)=>{
  const actor=req.get('X-CRM-User');
  if((actor&&actor!==req.user.id)||(!actor&&req.path.startsWith('/creativeTextDoc/'))){
    return res.status(409).json({error:'Проверь логин. Скопируй несохранённый текст и обнови страницу.'});
  }
  return next();
});
// Spy never needs the active canvas or the CRM entity bundle.
app.post('/api/spy/search',require('./tyver'));
app.get('/api/spy/profile',async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
    const texts=[];
    if(hasEditAccess(req.user,'creativeTextDoc')){
      const rows=await pool.query(`SELECT data->'variations' AS variants FROM entities
        WHERE workspace_id=$1 AND type='creativeTextDoc'`,[privateWorkspaceFor(req)]);
      for(const row of rows.rows){
        for(const v of Array.isArray(row.variants)?row.variants:[]){
          if(!v?.archivedAt&&typeof v?.content==='string'&&v.content.trim())texts.push(v.content);
        }
      }
    }
    const payload=JSON.stringify({id:req.user.id,texts});
    res.vary('Accept-Encoding').type('json');
    if(payload.length>2048&&req.acceptsEncodings('gzip')){
      return require('node:zlib').gzip(payload,{level:3},(err,compressed)=>{
        if(err)return res.send(payload);
        res.set('Content-Encoding','gzip').send(compressed);
      });
    }
    res.send(payload);
  }catch{res.status(500).json({error:'Не удалось загрузить профиль Spy'});}
});
app.use('/api', async (req,res,next)=>{
  const requested=String(req.query.canvas||'');
  if(req.user.role==='assistant'){
    try{
      const allowed=await pool.query(`SELECT c.id FROM crm_canvases c
        JOIN canvas_access a ON a.canvas_id=c.id
        WHERE a.user_id=$1 AND c.owner_id=$2 AND c.deleted_at IS NULL AND ($3='' OR c.id=$3)
        ORDER BY c.dedicated DESC,c.created_at LIMIT 1`,[req.user.id,req.assignedBuyer,requested]);
      if(requested&&!allowed.rowCount)return res.status(403).json({error:'Нет доступа к полотну. Обнови страницу.'});
      req.canvasId=allowed.rows[0]?.id||'unassigned:'+req.user.id;
      return next();
    }catch(error){return next(error);}
  }
  const canvasId=requested||workspaceFor(req);
  if(!canvasId) return next();
  try{
    const found=await pool.query('SELECT owner_id,deleted_at FROM crm_canvases WHERE id=$1',[canvasId]);
    if(!requested){
      if(found.rows[0]?.deleted_at) req.canvasId='unassigned:'+req.user.id;
      return next();
    }
    if(!found.rows.length||found.rows[0].deleted_at) return res.status(404).json({error:'CRM-полотно не найдено'});
    if(req.user.role!=='admin' && found.rows[0].owner_id!==req.user.id)return res.status(403).json({error:'Нет доступа к полотну'});
    req.canvasId=canvasId; next();
  }catch(e){next(e);}
});

app.get('/api/canvases', async (req,res)=>{
  if(req.user.role==='assistant'){
    const result=await pool.query(`SELECT c.*,u.display_name AS owner_name FROM crm_canvases c
      JOIN users u ON u.id=c.owner_id JOIN canvas_access a ON a.canvas_id=c.id
      WHERE a.user_id=$1 AND c.owner_id=$2 AND c.deleted_at IS NULL ORDER BY c.dedicated DESC,c.created_at`,
      [req.user.id,req.assignedBuyer]);
    return res.json({canvases:result.rows});
  }
  const sql=req.user.role==='admin'
    ? `SELECT c.*,u.display_name AS owner_name FROM crm_canvases c JOIN users u ON u.id=c.owner_id WHERE c.deleted_at IS NULL ORDER BY c.created_at`
    : `SELECT c.*,u.display_name AS owner_name FROM crm_canvases c JOIN users u ON u.id=c.owner_id WHERE c.deleted_at IS NULL AND c.owner_id=$1 ORDER BY c.created_at`;
  const result=await pool.query(sql,req.user.role==='admin'?[]:[req.user.id]); res.json({canvases:result.rows});
});
app.get('/api/canvas-graph', requireRole('admin'), async (req,res)=>{
  const [users,canvases,access]=await Promise.all([
    pool.query(`SELECT id,email,display_name,role,workspace_id,permissions,active,graph_x,graph_y,telegram_username FROM users ORDER BY created_at`),
    pool.query(`SELECT c.*,u.display_name AS owner_name FROM crm_canvases c JOIN users u ON u.id=c.owner_id WHERE c.deleted_at IS NULL ORDER BY c.created_at`),
    pool.query(`SELECT canvas_id,user_id FROM canvas_access`)
  ]);
  res.json({users:users.rows.map(publicUser).map((u,i)=>({...u,active:users.rows[i].active})),canvases:canvases.rows,access:access.rows});
});
app.post('/api/canvases', async (req,res)=>{
  if(req.user.role!=='admin') return res.status(403).json({error:'Управление CRM-полотнами доступно только администратору'});
  const name=String(req.body?.name||'').trim(); if(!name) return res.status(400).json({error:'Введите название полотна'});
  const ownerId=req.user.role==='admin'?String(req.body?.ownerId||''):req.user.id;
  if(req.user.role==='admin' && !(await pool.query(`SELECT id FROM users WHERE id=$1 AND role='buyer'`,[ownerId])).rows.length) return res.status(400).json({error:'Выберите баера'});
  const id=uid(); await pool.query('INSERT INTO crm_canvases (id,owner_id,name) VALUES ($1,$2,$3)',[id,ownerId,name]); res.status(201).json({id,name});
});
app.post('/api/canvases/:id/share', async (req,res)=>{
  if(req.user.role!=='admin') return res.status(403).json({error:'Управление CRM-полотнами доступно только администратору'});
  const found=await pool.query('SELECT owner_id FROM crm_canvases WHERE id=$1 AND deleted_at IS NULL',[req.params.id]); if(!found.rows.length) return res.status(404).json({error:'Полотно не найдено'});
  if(req.user.role!=='admin' && found.rows[0].owner_id!==req.user.id) return res.status(403).json({error:'Недостаточно прав'});
  const assistantId=String(req.body?.assistantId||'');
  const assistant=await pool.query(`SELECT id,workspace_id FROM users WHERE id=$1 AND role='assistant'`,[assistantId]);
  if(!assistant.rows.length) return res.status(400).json({error:'Связать можно только ассистента'});
  if(assistant.rows[0].workspace_id!==found.rows[0].owner_id) return res.status(403).json({error:'Этот ассистент не относится к вашему аккаунту'});
  await pool.query('INSERT INTO canvas_access (canvas_id,user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',[req.params.id,assistantId]); res.json({ok:true});
});
app.delete('/api/canvases/:id/share/:userId', async (req,res)=>{
  if(req.user.role!=='admin') return res.status(403).json({error:'Управление CRM-полотнами доступно только администратору'});
  const found=await pool.query('SELECT owner_id FROM crm_canvases WHERE id=$1 AND deleted_at IS NULL',[req.params.id]);
  if(!found.rows.length) return res.status(404).json({error:'Полотно не найдено'});
  if(req.user.role!=='admin' && found.rows[0].owner_id!==req.user.id) return res.status(403).json({error:'Недостаточно прав'});
  await pool.query('DELETE FROM canvas_access WHERE canvas_id=$1 AND user_id=$2',[req.params.id,req.params.userId]); res.json({ok:true});
});
app.patch('/api/canvases/:id', async (req,res)=>{
  if(req.user.role!=='admin') return res.status(403).json({error:'Управление CRM-полотнами доступно только администратору'});
  const found=await pool.query('SELECT owner_id FROM crm_canvases WHERE id=$1 AND deleted_at IS NULL',[req.params.id]);
  if(!found.rows.length) return res.status(404).json({error:'Полотно не найдено'});
  if(req.user.role!=='admin' && found.rows[0].owner_id!==req.user.id) return res.status(403).json({error:'Недостаточно прав'});
  const ownerId=req.body?.ownerId?String(req.body.ownerId):null;
  if(ownerId){
    if(req.user.role!=='admin') return res.status(403).json({error:'Только админ может сменить владельца полотна'});
    if(req.params.id==='main') return res.status(400).json({error:'Главное CRM-полотно защищено от повторной передачи'});
    const buyer=await pool.query(`SELECT id FROM users WHERE id=$1 AND role='buyer' AND active=true`,[ownerId]);
    if(!buyer.rows.length) return res.status(400).json({error:'Полотно можно прикрепить только к активному баеру'});
  }
  await pool.query('UPDATE crm_canvases SET name=COALESCE($2,name),graph_x=COALESCE($3,graph_x),graph_y=COALESCE($4,graph_y),owner_id=COALESCE($5,owner_id) WHERE id=$1',[req.params.id,req.body?.name||null,Number.isFinite(req.body?.x)?Math.round(req.body.x):null,Number.isFinite(req.body?.y)?Math.round(req.body.y):null,ownerId]); res.json({ok:true});
});
app.delete('/api/canvases/:id', async (req,res)=>{
  if(req.user.role!=='admin') return res.status(403).json({error:'Управление CRM-полотнами доступно только администратору'});
  const result=await pool.query('UPDATE crm_canvases SET deleted_at=now() WHERE id=$1 AND deleted_at IS NULL RETURNING id',[req.params.id]);
  if(!result.rowCount) return res.status(404).json({error:'Полотно не найдено'});
  res.json({ok:true});
});

app.get('/api/users', requireRole('admin'), async (req,res)=>{
  try{
    const result=req.user.role==='admin'
      ? await pool.query('SELECT id,email,display_name,role,workspace_id,permissions,active,graph_x,graph_y,telegram_username,created_at FROM users ORDER BY created_at')
      : await pool.query(`SELECT id,email,display_name,role,workspace_id,permissions,active,graph_x,graph_y,telegram_username,created_at FROM users WHERE workspace_id=$1 ORDER BY created_at`,[req.user.workspaceId]);
    res.json({users:result.rows.map(publicUser).map((user,index)=>({...user,active:result.rows[index].active}))});
  }catch(e){ res.status(500).json({error:'Не удалось загрузить пользователей'}); }
});

app.post('/api/users', requireRole('admin'), async (req,res)=>{
  try{
    const email=String(req.body?.email||'').trim().toLowerCase();
    const displayName=String(req.body?.name||'').trim();
    const password=String(req.body?.password||'');
    const requestedRole=String(req.body?.role||'assistant');
    const telegramUsername=normalizeTelegramUsername(req.body?.telegramUsername);
    if(req.body?.telegramUsername && !telegramUsername) return res.status(400).json({error:'Telegram-ник: 5–32 символа, только латиница, цифры и _'});
    if(!/^\S+@\S+\.\S+$/.test(email) || !displayName || password.length<8) return res.status(400).json({error:'Укажите имя, корректный email и пароль от 8 символов'});
    if(!['buyer','assistant'].includes(requestedRole)) return res.status(400).json({error:'Недопустимая роль'});
    const id=uid();
    const workspaceId=requestedRole==='buyer' ? id : String(req.body?.workspaceId||'');
    if(requestedRole==='assistant'){
      const buyer=await pool.query(`SELECT id FROM users WHERE id=$1 AND role='buyer' AND active=true`,[workspaceId]);
      if(!buyer.rows.length) return res.status(400).json({error:'Выберите активного баера для ассистента'});
    }
    const permissions=requestedRole!=='admin' && req.body?.permissions && typeof req.body.permissions==='object' ? req.body.permissions : {};
    await pool.query(
      'INSERT INTO users (id,email,display_name,role,workspace_id,permissions,password_hash,telegram_username) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [id,email,displayName,requestedRole,workspaceId,JSON.stringify(permissions),hashPassword(password),telegramUsername||null]
    );
    if(requestedRole==='buyer') await pool.query(`INSERT INTO crm_canvases (id,owner_id,name) VALUES ($1,$1,'Основная CRM') ON CONFLICT DO NOTHING`,[id]);
    if(requestedRole==='assistant') await pool.query(`INSERT INTO canvas_access (canvas_id,user_id) SELECT id,$1 FROM crm_canvases WHERE owner_id=$2 AND NOT dedicated AND deleted_at IS NULL ON CONFLICT DO NOTHING`,[id,workspaceId]);
    res.status(201).json({user:{id,email,name:displayName,role:requestedRole,workspaceId}});
  }catch(e){
    if(e.code==='23505') return res.status(409).json({error:'Этот email уже используется'});
    console.error('create user failed',e); res.status(500).json({error:'Не удалось создать пользователя'});
  }
});

app.patch('/api/users/:id', requireRole('admin','buyer'), async (req,res)=>{
  try{
    const target=await pool.query('SELECT id,email,display_name,role,workspace_id FROM users WHERE id=$1',[req.params.id]);
    if(!target.rows.length) return res.status(404).json({error:'Пользователь не найден'});
    const row=target.rows[0];
    if(req.user.role==='buyer'){
      const isOwnGraphNode=row.id===req.user.id || (row.role==='assistant' && row.workspace_id===req.user.id);
      const onlyPosition=Object.keys(req.body||{}).every(key=>['x','y'].includes(key));
      if(!isOwnGraphNode || !onlyPosition) return res.status(403).json({error:'Недостаточно прав'});
    }
    const has=key=>Object.prototype.hasOwnProperty.call(req.body||{},key);
    const permissions=req.body?.permissions && typeof req.body.permissions==='object' ? req.body.permissions : null;
    const requestedRole=has('role')?String(req.body.role||''):row.role;
    const requestedName=has('name')?String(req.body.name||'').trim():row.display_name;
    const requestedEmail=has('email')?String(req.body.email||'').trim().toLowerCase():row.email;
    const requestedPassword=has('password')?String(req.body.password||''):'';
    let workspaceId=has('workspaceId')?String(req.body.workspaceId||''):row.workspace_id;
    if(req.user.role==='buyer' && (has('name')||has('email')||has('password')||has('role')||has('workspaceId')||has('active')||has('telegramUsername')||permissions)) return res.status(403).json({error:'Управление пользователями доступно только администратору'});
    if(!['admin','buyer','assistant'].includes(requestedRole)) return res.status(400).json({error:'Недопустимая роль'});
    if(!requestedName || !/^\S+@\S+\.\S+$/.test(requestedEmail)) return res.status(400).json({error:'Укажите имя и корректный email'});
    if(requestedPassword && requestedPassword.length<8) return res.status(400).json({error:'Новый пароль должен быть не короче 8 символов'});
    if(permissions && requestedRole==='admin') return res.status(400).json({error:'Права администратора нельзя ограничить здесь'});
    if(row.role==='admin' && requestedRole!=='admin') return res.status(400).json({error:'Роль администратора нельзя изменить'});
    if(requestedRole==='buyer') workspaceId=row.id;
    if(requestedRole==='assistant'){
      const buyer=await pool.query(`SELECT id FROM users WHERE id=$1 AND role='buyer'`,[workspaceId]);
      if(!buyer.rows.length) return res.status(400).json({error:'Связать можно только с баером'});
    }
    const graphX=Number.isFinite(req.body?.x)?Math.round(req.body.x):null, graphY=Number.isFinite(req.body?.y)?Math.round(req.body.y):null;
    const active=typeof req.body?.active==='boolean'?req.body.active:null;
    const hasTelegram=has('telegramUsername');
    const telegramUsername=hasTelegram?normalizeTelegramUsername(req.body.telegramUsername):null;
    if(hasTelegram && req.body.telegramUsername && !telegramUsername) return res.status(400).json({error:'Telegram-ник: 5–32 символа, только латиница, цифры и _'});
    const client=await pool.connect();
    try{
      await client.query('BEGIN');
      await client.query('UPDATE users SET active=COALESCE($2,active), permissions=COALESCE($3,permissions), workspace_id=$4, graph_x=COALESCE($5,graph_x),graph_y=COALESCE($6,graph_y),telegram_username=CASE WHEN $7::boolean THEN $8 ELSE telegram_username END, display_name=$9, email=$10, role=$11, password_hash=CASE WHEN $12<>\'\' THEN $13 ELSE password_hash END WHERE id=$1',[row.id,active,permissions?JSON.stringify(permissions):null,workspaceId,graphX,graphY,hasTelegram,telegramUsername||null,requestedName,requestedEmail,requestedRole,requestedPassword,requestedPassword?hashPassword(requestedPassword):'']);
      if(requestedRole==='buyer') await client.query(`INSERT INTO crm_canvases (id,owner_id,name) VALUES ($1,$1,'Основная CRM') ON CONFLICT DO NOTHING`,[row.id]);
      if(row.role==='buyer' && requestedRole==='assistant'){
        await client.query('UPDATE crm_canvases SET owner_id=$2 WHERE owner_id=$1 AND deleted_at IS NULL',[row.id,workspaceId]);
        await client.query("UPDATE users SET workspace_id=$2 WHERE workspace_id=$1 AND role='assistant' AND id<>$1",[row.id,workspaceId]);
      }
      if(requestedRole==='assistant' && row.workspace_id!==workspaceId){
        await client.query('DELETE FROM canvas_access WHERE user_id=$1',[row.id]);
      }
      if(requestedRole==='assistant'&&(row.role!=='assistant'||row.workspace_id!==workspaceId)) await client.query(`INSERT INTO canvas_access (canvas_id,user_id) SELECT id,$1 FROM crm_canvases WHERE owner_id=$2 AND NOT dedicated AND deleted_at IS NULL ON CONFLICT DO NOTHING`,[row.id,workspaceId]);
      await client.query('COMMIT');
    }catch(error){
      await client.query('ROLLBACK');
      throw error;
    }finally{client.release();}
    res.json({ok:true});
  }catch(e){ res.status(500).json({error:'Не удалось обновить пользователя'}); }
});

app.delete('/api/users/:id', requireRole('admin'), async (req,res)=>{
  try{
    const target=await pool.query('SELECT id,role,display_name FROM users WHERE id=$1',[req.params.id]);
    if(!target.rows.length) return res.status(404).json({error:'Пользователь не найден'});
    const user=target.rows[0];
    if(user.id===req.user.id) return res.status(400).json({error:'Нельзя удалить собственную учётную запись'});
    if(user.role==='admin') return res.status(400).json({error:'Учётные записи администраторов защищены от удаления'});
    await pool.query('DELETE FROM users WHERE id=$1',[user.id]);
    res.json({ok:true});
  }catch(e){ console.error('delete user failed',e); res.status(500).json({error:'Не удалось удалить пользователя'}); }
});

app.get('/api/telegram-recipients', async (req,res)=>{
  try{
    const canvasId=workspaceFor(req);
    const result=await pool.query(
      `SELECT DISTINCT u.id,u.display_name,u.role,u.telegram_username
       FROM users u
       WHERE u.active=true AND u.telegram_username IS NOT NULL AND u.telegram_username<>'' AND (
         u.role='admin'
         OR u.id=(SELECT owner_id FROM crm_canvases WHERE id=$1)
         OR u.workspace_id=(SELECT owner_id FROM crm_canvases WHERE id=$1)
         OR EXISTS(SELECT 1 FROM canvas_access a WHERE a.canvas_id=$1 AND a.user_id=u.id)
       )
       ORDER BY CASE u.role WHEN 'admin' THEN 0 WHEN 'buyer' THEN 1 ELSE 2 END,u.display_name`,
      [canvasId]
    );
    res.json({recipients:result.rows.map(row=>({id:row.id,name:row.display_name,role:row.role,telegramUsername:row.telegram_username}))});
  }catch(e){
    console.error('telegram recipients failed',e);
    res.status(500).json({error:'Не удалось загрузить получателей Telegram'});
  }
});

const ACTIVITY_LOG_LIMIT = 300;
async function logActivity(user, action, workspaceId){
  try{
    await pool.query('INSERT INTO activity_log (user_email, action, workspace_id) VALUES ($1,$2,$3)', [user?.email||'system', action, workspaceId||user?.workspaceId||'main']);
    await pool.query(
      `DELETE FROM activity_log WHERE id NOT IN (
         SELECT id FROM activity_log ORDER BY created_at DESC LIMIT $1
       )`,
      [ACTIVITY_LOG_LIMIT]
    );
  }catch(e){ console.error('activity log failed', e.message); }
}

// ---------- ENTITIES: one row per fanpage / creative / account / campaign / etc ----------
function dubRequest(path, options={}) {
  return fetch('https://api.dub.co/'+path, {
    ...options, signal:AbortSignal.timeout(10000),
    headers:{Authorization:'Bearer '+process.env.DUB_API_KEY,'Content-Type':'application/json'}
  });
}
// A shared canvas never grants access to another buyer's link catalog.
app.use('/api/entities/linkBuilder/:id',(req,res,next)=>{
  const scope=linkWorkspace(req);
  const previous=req.get('X-Link-Scope');
  if(!scope || ((previous||req.user.role==='assistant') && previous!==scope)){
    return res.status(409).json({error:'Изменилась привязка баера. Обнови страницу.'});
  }
  next();
});
app.use('/api/shortener',(req,res,next)=>{
  if(!linkWorkspace(req)||!hasEditAccess(req.user,'linkBuilder')) return res.status(403).json({error:'Доступ к билдеру отключён'});
  next();
});
const monitor=require('./account-monitor').register(app,pool);
require('./campaign-stats').register(app,pool,monitor);
app.get('/api/shortener/traffbraza/domains',async(req,res)=>{
  const info=await traffbraza.shortConnection(req.get('X-Refresh-Domains')==='1');
  const catalog=info.connected?traffbraza.storyDomains(info):{domains:[],error:info.message};
  res.set('Cache-Control','no-store').status(catalog.error?503:200).json(catalog);
});
// Team and domain IDs always come from the server-side MM Team catalog.
const mmJobs=new Map();
app.post('/api/shortener/traffbraza/story',(req,res,next)=>{
  if(!hasEditAccess(req.user,'creativeTextDoc'))return res.status(403).json({error:'Нет доступа к текстам',safeToRetry:true});
  next();
},createCampaignShortLink);
app.post('/api/shortener/traffbraza/launch',createCampaignShortLink);
async function createCampaignShortLink(req,res){
  res.set('Cache-Control','no-store');
  const {targetUrl,domain,platform,sub1}=req.body||{};
  try{
    if(typeof targetUrl!=='string'||targetUrl.length>8000||!['7kWTF','LinkiGroup'].includes(platform))throw Error();
    const target=new URL(targetUrl);
    if(!sub1||target.searchParams.get('sub1')!==sub1||target.searchParams.getAll('sub1').length!==1)throw Error();
    prepareLinkTarget(target,{platform,sub1});
  }catch{
    return res.status(422).json({error:'Проверь адрес, платформу и параметры ссылки.',safeToRetry:true});
  }
  const id=crypto.createHash('sha256').update(JSON.stringify([linkWorkspace(req),domain,targetUrl])).digest('hex');
  try{
    if(!mmJobs.has(id)){
      const job=traffbraza.shortConnection().then(info=>traffbraza.createStoryLink(info,domain,targetUrl));
      mmJobs.set(id,job);
      const release=()=>mmJobs.delete(id);
      job.then(result=>{
        if(result.safeToRetry)release();
        else setTimeout(release,60000).unref();
      },release);
    }
    const {status,...data}=await mmJobs.get(id);
    res.status(status).json(data);
  }catch{res.status(502).json({error:'Проверь подтверждение в CRM-TB.'});}
}
// Only admins may select another available team or submit arbitrary destinations.
async function adminCatalog(teamId){
  const info=await traffbraza.connection(teamId);
  if(teamId&&String(teamId)!=='746')return info;
  const mm=await traffbraza.shortConnection();
  if(!mm.connected)return info;
  return {...mm,teams:info.teams.some(t=>t.id===mm.teamId)?info.teams:mm.teams};
}
app.get('/api/shortener/traffbraza/status',requireRole('admin'),async(req,res)=>{
  const info=await adminCatalog(req.get('X-TB-Team'));
  const access=await traffbraza.checkShortAccess(info);
  res.set('Cache-Control','no-store').json({...info,access});
});
app.post('/api/shortener/traffbraza',requireRole('admin'),async(req,res)=>{
  const {teamId,domain,targetUrl,name,previewTitle,previewDescription}=req.body||{};
  const check=await adminCatalog(teamId);
  if(!check.configured||String(check.teamId)!==String(teamId))return res.status(422).json({error:'Обнови команду и домены TraffBraza.'});
  const {status,...body}=await traffbraza.createShortLink(check,domain,targetUrl,{name,previewTitle,previewDescription});
  res.set('Cache-Control','no-store').status(status).json(body);
});
app.get('/api/shortener/dub/domains', async (req,res)=>{
  if (!canEditEntity(req,'linkBuilder')) return res.sendStatus(403);
  if (!process.env.DUB_API_KEY) return res.status(503).json({error:'Укажи DUB_API_KEY в Railway'});
  try {
    const domains=new Set();
    for(let page=1;;page++){
      const response=await dubRequest('domains?page='+page+'&pageSize=50');
      if(!response.ok)return res.status(502).json({error:'Список доменов Dub недоступен ('+response.status+')'});
      const items=await response.json();
      if(!Array.isArray(items))throw new Error();
      for(const item of items)if(item.slug && !item.archived && item.verified!==false)domains.add(item.slug);
      if(items.length<50)break;
    }
    res.json({domains:[...domains].sort(),fallback:process.env.DUB_DOMAIN||''});
  }catch{res.status(502).json({error:'Не удалось загрузить домены Dub'});}
});
app.post('/api/shortener/dub', async (req, res) => {
  if (!canEditEntity(req, 'linkBuilder')) return res.status(403).json({error:'Недостаточно прав'});
  const key = process.env.DUB_API_KEY;
  if (!key) return res.status(503).json({error:'Укажи DUB_API_KEY в настройках сервера'});
  let target;
  try {
    const raw = req.body?.targetUrl;
    if (typeof raw !== 'string' || raw.length > 8000) throw new Error();
    target = new URL(raw);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error();
  } catch {
    return res.status(400).json({error:'Проверь адрес назначения'});
  }
  try {
    const domain=req.body.domain || process.env.DUB_DOMAIN || undefined;
    if(domain && (typeof domain!=='string' || !/^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/i.test(domain)))return res.status(400).json({error:'Проверь домен Dub'});
    const referenceId=String(req.body.referenceId||'');
    if(referenceId && !/^[a-zA-Z0-9_-]{1,100}$/.test(referenceId))return res.status(400).json({error:'Некорректный ID ссылки'});
    let expected;
    try{expected=prepareLinkTarget(target,req.body);}
    catch(error){return res.status(422).json({error:error.message});}
    const externalId='crm-'+crypto.createHash('sha256').update(JSON.stringify([linkWorkspace(req),domain,target.href,referenceId])).digest('hex').slice(0,32);
    let response=await dubRequest('links',{method:'POST',body:JSON.stringify({url:target.href,domain,externalId})});
    if(response.status===409)response=await dubRequest('links/info?externalId='+externalId);
    if (!response.ok) return res.status(response.status === 429 ? 429 : 502).json({error:'Dub вернул ошибку ' + response.status});
    const {shortLink,url} = await response.json();
    if(expected && (!url || new URL(url).searchParams.get('sub1')!==expected || new URL(url).searchParams.get('sub9')!==target.searchParams.get('sub9')))
      return res.status(502).json({error:'Dub не подтвердил sub1 и sub9.'});
    const short = new URL(shortLink);
    if (short.protocol !== 'https:') throw new Error();
    return res.json({shortUrl:short.origin+short.pathname});
  } catch {
    return res.status(502).json({error:'Не удалось получить ссылку от Dub'});
  }
});
// Every entity is saved and deleted INDEPENDENTLY of every other entity — there is no shared
// document to overwrite, so two people editing different things (or the same person editing
// quickly) can never clobber each other's work the way a single-blob save could.

app.get('/api/shortener/domains',async(req,res)=>{try{const r=await pool.query('SELECT id,domain,created_at FROM short_domains WHERE workspace_id=$1 ORDER BY created_at DESC',[linkWorkspace(req)]);res.json({domains:r.rows});}catch(e){res.status(500).json({error:'Не удалось загрузить домены'});}});
app.post('/api/shortener/domains',async(req,res)=>{try{let domain=String(req.body?.domain||'').trim().toLowerCase().replace(/^https?:\/\//,'').replace(/^www\./,'').replace(/\/$/,'');if(!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain))return res.status(400).json({error:'Укажи домен, например go.example.com'});const r=await pool.query('INSERT INTO short_domains(id,workspace_id,domain) VALUES($1,$2,$3) ON CONFLICT(domain) DO NOTHING RETURNING id,domain,created_at',[uid(),linkWorkspace(req),domain]);if(!r.rowCount){const old=await pool.query('SELECT id,domain,workspace_id FROM short_domains WHERE domain=$1',[domain]);if(old.rows[0]?.workspace_id!==linkWorkspace(req))return res.status(409).json({error:'Домен уже используется другим пространством'});return res.json({domain:old.rows[0]});}res.status(201).json({domain:r.rows[0]});}catch(e){res.status(500).json({error:'Не удалось добавить домен'});}});
app.delete('/api/shortener/domains/:id',async(req,res)=>{const r=await pool.query('DELETE FROM short_domains WHERE id=$1 AND workspace_id=$2 RETURNING id',[req.params.id,linkWorkspace(req)]);if(!r.rowCount)return res.status(404).json({error:'Домен не найден'});res.json({ok:true});});
app.get('/api/shortener/links',async(req,res)=>{try{const r=await pool.query('SELECT l.id,l.slug,l.target_url,l.click_count,l.created_at,d.domain FROM short_links l JOIN short_domains d ON d.id=l.domain_id WHERE l.workspace_id=$1 ORDER BY l.created_at DESC LIMIT 500',[linkWorkspace(req)]);res.json({links:r.rows});}catch(e){res.status(500).json({error:'Не удалось загрузить ссылки'});}});
app.post('/api/shortener/links',async(req,res)=>{try{const target=String(req.body?.targetUrl||'').trim();let parsed;try{parsed=new URL(target);}catch(_){return res.status(400).json({error:'Вставь корректную ссылку'});}if(!['http:','https:'].includes(parsed.protocol)||target.length>8000)return res.status(400).json({error:'Нужна ссылка http или https до 8000 символов'});const domain=await pool.query('SELECT id,domain FROM short_domains WHERE id=$1 AND workspace_id=$2',[String(req.body?.domainId||''),linkWorkspace(req)]);if(!domain.rowCount)return res.status(400).json({error:'Выбери подключённый домен'});const raw=String(req.body?.slug||'').trim().toLowerCase();if(raw&&!/^[a-z0-9][a-z0-9-]{0,47}$/.test(raw))return res.status(400).json({error:'Алиас: латиница, цифры и дефис, до 48 символов'});for(let i=0;i<(raw?1:8);i++){const slug=raw||crypto.randomBytes(4).toString('hex');try{const r=await pool.query('INSERT INTO short_links(id,workspace_id,domain_id,slug,target_url) VALUES($1,$2,$3,$4,$5) RETURNING id,slug,target_url,click_count,created_at',[uid(),linkWorkspace(req),domain.rows[0].id,slug,target]);return res.status(201).json({link:{...r.rows[0],domain:domain.rows[0].domain}});}catch(e){if(e.code==='23505'&&raw)return res.status(409).json({error:'Алиас уже занят на этом домене'});if(e.code!=='23505')throw e;}}res.status(503).json({error:'Не найден свободный короткий код'});}catch(e){console.error('shorten failed',e);res.status(500).json({error:'Не удалось создать ссылку'});}});
app.delete('/api/shortener/links/:id',async(req,res)=>{const r=await pool.query('DELETE FROM short_links WHERE id=$1 AND workspace_id=$2 RETURNING id',[req.params.id,linkWorkspace(req)]);if(!r.rowCount)return res.status(404).json({error:'Ссылка не найдена'});res.json({ok:true});});

app.get('/api/entities', async (req, res) => {
  try{
    const textScope=texts.scope(req);
    const result = await pool.query(`
      SELECT e.id,e.type,e.data,e.updated_at,e.workspace_id,extract(epoch from e.updated_at)::text AS version,
             a.owner_id,u.display_name AS author,u.role
      FROM entities e LEFT JOIN creative_text_archive a ON e.type='creativeTextDoc' AND a.id=e.id
      LEFT JOIN users u ON u.id=a.owner_id
      WHERE (e.workspace_id=$1 AND e.type NOT IN ('linkBuilder','creativeTextDoc'))
         OR (e.workspace_id IN ($2,$4) AND e.type='creativeTextDoc') OR (e.workspace_id=$3 AND e.type='linkBuilder')`,
      [workspaceFor(req),privateWorkspaceFor(req),linkWorkspace(req),textScope]);
    const entities=result.rows.filter(row=>hasEditAccess(req.user,row.type)).map(row=>({
      id:row.id,type:row.type,data:row.data,updated_at:row.updated_at,
      ...(row.type==='creativeTextDoc'&&{text:texts.metadata(req,row)})
    }));
    let assistantFiles=[];
    if(['buyer','admin'].includes(req.user.role)){
      const team=await pool.query(`
        SELECT e.id,e.data->>'title' AS title,u.display_name AS author
        FROM crm_canvases c JOIN canvas_access a ON a.canvas_id=c.id
        JOIN users u ON u.id=a.user_id AND u.workspace_id=c.owner_id
        JOIN entities e ON e.workspace_id='private:'||u.id AND e.type='creativeTextDoc'
        WHERE c.id=$1 AND c.dedicated AND u.active AND u.role='assistant'
          AND (c.owner_id=$2 OR $3='admin') ORDER BY e.created_at DESC`,
        [workspaceFor(req),req.user.id,req.user.role]);
      assistantFiles=team.rows.map(file=>({...file,author:textAuthor(file.author,'assistant')}));
    }
    res.json({assistantFiles,linkScope:linkWorkspace(req),textScope,entities});
  }catch(e){
    console.error(e);
    res.status(500).json({ error: 'DB error: ' + e.message });
  }
});

app.get('/api/creative-text-archive', requireRole('admin'), async (req,res)=>{
  try{
    const result=await pool.query(`SELECT a.data,a.created_at,a.deleted_at,u.display_name AS author,u.email,u.role
      FROM creative_text_archive a LEFT JOIN users u ON a.owner_id=u.id
      ORDER BY a.created_at DESC`);
    res.json({documents:result.rows.map(row=>({
      title:row.data?.title||'Без названия',
      createdAt:row.data?.createdAt||row.created_at,
      variations:row.data?.variations||[],
      author:textAuthor(row.author,row.role),email:row.email,deletedAt:row.deleted_at
    }))});
  }catch(error){console.error('creative text archive failed',error);res.status(500).json({error:'Не удалось загрузить архив текстов'});}
});

// The team library exposes document text only. Personal presets and links stay in their owner's workspace.
app.get('/api/creative-text-library', async (req,res)=>{
  try{
    const result=await pool.query(`
      SELECT a.id,a.owner_id,a.data,a.created_at,a.deleted_at,u.display_name AS author,u.role
      FROM creative_text_archive a JOIN users u ON a.owner_id=u.id
      WHERE u.role IN ('buyer','assistant') AND ($1::text IS NULL OR a.id=$1)
      ORDER BY a.created_at DESC,a.id
    `,[req.query.document||null]);
    if(req.query.summary==='1')return res.json(result.rows.map(row=>({
      title:row.data.title,author:textAuthor(row.author,row.role),count:row.data.variations?.length,
      created:row.data.createdAt,archived:!!row.deleted_at
    })));
    res.json({documents:result.rows.map(row=>({
      id:row.id,title:row.data?.title||'Без названия',
      authorId:row.owner_id,author:textAuthor(row.author,row.role),role:row.role,createdAt:row.data?.createdAt||row.created_at,
      archived:!!row.deleted_at,
      variations:(Array.isArray(row.data?.variations)?row.data.variations:[]).map(item=>({
        title:item.title||'Вариация',content:item.content||'',archived:!!item.archivedAt
      }))
    }))});
  }catch(error){
    console.error('creative text library failed',error);
    res.status(500).json({error:'Не удалось загрузить Data Base'});
  }
});

// Starts a five-minute repeat timer for a daily task. The timestamp is stored
// server-side so it survives a browser refresh and Railway restart.
app.post('/api/tasks/:id/start-reminder-timer', async (req, res) => {
  try{
    if(!['admin','buyer'].includes(req.user.role)) return res.status(403).json({error:'Запускать таймер может администратор или баер'});
    const workspaceId=workspaceFor(req);
    const found = await pool.query(`SELECT data FROM entities WHERE id=$1 AND type='task' AND workspace_id=$2`, [req.params.id,workspaceId]);
    if(!found.rows.length) return res.status(404).json({ error:'task not found' });
    const task = found.rows[0].data || {};
    if(!task.dailyReminder) return res.status(400).json({ error:'task is not daily' });
    const startedAt = new Date().toISOString();
    const reactivated = !!task.completedForDate || task.column === 'done';
    task.manualReminderStartedAt = startedAt;
    task.remindersEnabled = true;
    // A deliberate manual start means the task is active again. Otherwise the
    // reminder worker correctly skips it as already completed for today.
    delete task.completedForDate;
    delete task.completedAt;
    if(task.column === 'done') task.column = 'todo';
    await pool.query(`UPDATE entities SET data=$3, updated_at=now() WHERE id=$1 AND workspace_id=$2`, [req.params.id,workspaceId,JSON.stringify(task)]);
    res.json({ ok:true, startedAt, reactivated });
  }catch(e){
    console.error('manual reminder timer failed', e);
    res.status(500).json({ error:e.message });
  }
});

app.put('/api/entities/:type/:id', async (req, res) => {
  try{
    const { type, id } = req.params;
    let data = normalizeEntityPayload(req.body);
    if(typeof data !== 'object' || data === null) return res.status(400).json({ error: 'body must be a JSON object' });

    if(type==='creativeTextDoc'){
      if(!hasEditAccess(req.user,type))return res.sendStatus(403);
      return await texts.write(pool,req,res,data,logActivity);
    }
    const workspaceId=entityWorkspaceFor(req,type);
    if(type==='linkBuilder'&&!workspaceId)return res.sendStatus(403);
    // Some installations still have rows from an early migration where the
    // physical primary key was stored as "type:realId".  The browser has always
    // addressed those records by realId, so resolve that legacy key here rather
    // than inserting a duplicate and later failing to delete the old row.
    const physicalId=entityIdFor(req,type,id);
    const legacyId=PRIVATE_ENTITY_TYPES.has(type)?physicalId:`${type}:${id}`;
    const existingResult=await pool.query(
      'SELECT id,type,data,workspace_id FROM entities WHERE id=$1 OR id=$2 LIMIT 1',
      [physicalId, legacyId]
    );
    const existing=existingResult.rows[0];
    if(existing && existing.type!==type) return res.status(400).json({error:'Тип записи нельзя изменить'});
    if(existing && existing.workspace_id!==workspaceId) return res.status(403).json({error:'Нет доступа к этому пространству'});
    const assistantDailyCompletion=hasEditAccess(req.user,type)&&isDailyTaskCompletion(req.user,type,existing,data);
    if(!canEditEntity(req,type,existing) && !assistantDailyCompletion) return res.status(403).json({error:'Недостаточно прав для изменения'});
    if(type==='note' && data.reminderRecipientId && !await isTelegramRecipientForCanvas(workspaceId,String(data.reminderRecipientId))){
      return res.status(400).json({error:'Этот получатель Telegram не связан с текущим CRM-полотном'});
    }
    if(type==='task' && req.user.role!=='admin'){
      if(!existing){

        // Buyers create regular delegated tasks. Scheduled daily reminders remain
        // an administrator-managed workflow.
        data={
          id:String(data.id||id),
          title:String(data.title||'').trim(),
          description:String(data.description||'').trim(),
          column:'todo',
          createdAt:Number.isFinite(data.createdAt)?data.createdAt:Date.now(),
          dailyReminder:false,
          remindersEnabled:false
        };
      }else{
        // Buyers and assistants with the Tasks grant can edit the title and
        // description of existing cards. Daily reminder settings remain an
        // administrator-only workflow.
        const oldData=existing.data||{};
        const nextColumn=String(data.column||oldData.column||'todo');
        if(!Object.prototype.hasOwnProperty.call(TASK_COLUMN_LABELS,nextColumn)) return res.status(400).json({error:'Недопустимый статус задачи'});
        const canEditContent=req.user.role==='buyer' || (req.user.role==='assistant' && hasEditAccess(req.user,'task'));
        data=canEditContent ? {
          ...oldData,
          title:String(data.title??oldData.title??'').trim(),
          description:String(data.description??oldData.description??'').trim(),
          column:nextColumn
        } : {...oldData,column:nextColumn};
        if(nextColumn==='done'){
          data.completedAt=String(req.body?.completedAt||kyivNow().date);
          if(oldData.dailyReminder){
            data.completedForDate=String(req.body?.completedForDate||kyivNow().date);
            delete data.manualReminderStartedAt;
          }
        }else{
          delete data.completedAt;
          if(oldData.dailyReminder) delete data.completedForDate;
        }
      }
    }

    let notifyMsg = null;
    let notifyEventKey = null;
    if(type === 'task'){
      const taskExisting = await pool.query('SELECT data FROM entities WHERE id=$1 AND workspace_id=$2', [id,workspaceId]);
      if(!taskExisting.rows.length){
        notifyEventKey = 'created';
        notifyMsg = `🆕 <b>Новая задача:</b> ${escapeHtmlTg(data.title || '(без названия)')}` +
          (data.description ? `\n${escapeHtmlTg(data.description)}` : '');
      }else{
        const oldData = taskExisting.rows[0].data || {};
        if(oldData.column !== data.column){
          const fromLabel = TASK_COLUMN_LABELS[oldData.column] || oldData.column || '—';
          const toLabel = TASK_COLUMN_LABELS[data.column] || data.column || '—';
          const notificationSeq=(Number(oldData.notificationSeq)||0)+1;
          data.notificationSeq=notificationSeq;
          notifyEventKey = `column:${notificationSeq}:${oldData.column || ''}:${data.column || ''}`;
          if(data.column==='confirm'){
            const mention=await buyerMentionForCanvas(workspaceId);
            notifyMsg = `🧾 <b>Нужно подтвердить задачу</b>${mention?` · ${mention}`:''}\n<b>${escapeHtmlTg(data.title || '(без названия)')}</b>`+
              (data.description?`\n${escapeHtmlTg(data.description)}`:'');
          }else{
            notifyMsg = `↪️ <b>${escapeHtmlTg(data.title || '(без названия)')}</b>: ${fromLabel} → ${toLabel}`;
          }
        }
      }
    }

    const storageId=existing?.id || physicalId;
    await pool.query(
      `INSERT INTO entities (id, type, data, workspace_id, updated_at) VALUES ($1,$2,$3,$4, now())
       ON CONFLICT (id) DO UPDATE SET type=$2, data=$3, workspace_id=$4, updated_at=now()`,
      [storageId, type, JSON.stringify(data), workspaceId]
    );
    if(notifyMsg) await sendTaskTelegramOnce(id, notifyEventKey, notifyMsg);
    logActivity(req.user, `${existing ? 'Изменил' : 'Создал'}: ${type}`, workspaceId);
    res.json({ ok: true });
  }catch(e){
    console.error(e);
    res.status(500).json({ error: 'DB error: ' + e.message });
  }
});

function escapeHtmlTg(s){
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

app.delete('/api/entities/:type/:id', async (req, res) => {
  try{
    const { type, id } = req.params;
    if(type==='creativeTextDoc'){
      if(!hasEditAccess(req.user,type))return res.sendStatus(403);
      return await texts.write(pool,req,res,null,logActivity);
    }
    const workspaceId=entityWorkspaceFor(req,type);
    if(type==='linkBuilder'&&!workspaceId)return res.sendStatus(403);
    const physicalId=entityIdFor(req,type,id);
    const legacyId=PRIVATE_ENTITY_TYPES.has(type)?physicalId:`${type}:${id}`;
    const found=await pool.query(
      'SELECT id,type,data,workspace_id FROM entities WHERE id=$1 OR id=$2 LIMIT 1',
      [physicalId,legacyId]
    );
    if(!found.rows.length) return res.status(404).json({error:'Не найдено'});
    if(found.rows[0].type!==type) return res.status(400).json({error:'Неверный тип записи'});
    if(found.rows[0].workspace_id!==workspaceId || !canEditEntity(req,type,found.rows[0])) return res.status(403).json({error:'Недостаточно прав для удаления'});
    let notifyMsg = null;
    if(type === 'task'){
      const existing = await pool.query('SELECT data FROM entities WHERE id=$1 AND workspace_id=$2', [id,workspaceId]);
      if(existing.rows.length){
        notifyMsg = `🗑️ <b>Задача удалена:</b> ${escapeHtmlTg((existing.rows[0].data||{}).title || id)}`;
      }
    }
    await pool.query('DELETE FROM entities WHERE id=$1 AND workspace_id=$2', [found.rows[0].id,workspaceId]);
    if(notifyMsg) await sendTaskTelegramOnce(id, 'deleted', notifyMsg);
    logActivity(req.user, `Удалил: ${type}`, workspaceId);
    res.json({ ok: true });
  }catch(e){
    console.error(e);
    res.status(500).json({ error: 'DB error: ' + e.message });
  }
});

// Bulk import — used once by the client-side migration to move data out of the old
// single-blob format. Also handy for restoring from an export.
app.post('/api/entities/bulk', async (req, res) => {
  if(req.user.role!=='admin') return res.status(403).json({error:'Только администратор может выполнять импорт'});
  const items = req.body && req.body.items;
  if(!Array.isArray(items)) return res.status(400).json({ error: 'body must be { items: [...] }' });
  const client = await pool.connect();
  try{
    await client.query('BEGIN');
    for(const item of items){
      if(!item || !item.id || !item.type) continue;
      const rawKey=String(item.data?.id||item.id);
      const key=rawKey.startsWith(item.type+':')?rawKey.slice(item.type.length+1):rawKey;
      const privateType=PRIVATE_ENTITY_TYPES.has(item.type);
      await client.query(
        `INSERT INTO entities (id, type, data, workspace_id, updated_at) VALUES ($1,$2,$3,$4,now())
         ON CONFLICT (id) DO UPDATE SET type=$2, data=$3, workspace_id=$4, updated_at=now()`,
        [privateType?entityIdFor(req,item.type,key):item.id,item.type,JSON.stringify(item.data||{}),privateType?privateWorkspaceFor(req):'main']
      );
      if(item.type==='creativeTextDoc')await client.query(`
        INSERT INTO creative_text_archive (id,owner_id,data,updated_at) VALUES ($1,$2,$3,now())
        ON CONFLICT (id) DO UPDATE SET data=$3,updated_at=now(),deleted_at=NULL`,
        [entityIdFor(req,item.type,key),req.user.id,JSON.stringify(item.data||{})]);
    }
    await client.query('COMMIT');
    logActivity(req.user, 'Импортировал ' + items.length + ' записей', 'main');
    res.json({ ok: true, count: items.length });
  }catch(e){
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ error: 'DB error: ' + e.message });
  }finally{
    client.release();
  }
});

// ---------- TRASH: deleted items, kept for "История" restore ----------

app.get('/api/trash', async (req, res) => {
  try{
    const result = await pool.query('SELECT id, type, data, label, deleted_at FROM trash WHERE workspace_id=$1 ORDER BY deleted_at DESC LIMIT 200',[workspaceFor(req)]);
    res.json({ entries: result.rows });
  }catch(e){
    res.status(500).json({ error: 'DB error: ' + e.message });
  }
});

app.post('/api/trash', async (req, res) => {
  try{
    const { id, type, data, label } = req.body || {};
    if(!id || !type) return res.status(400).json({ error: 'id and type required' });
    if(!canEditEntity(req,type,{})) return res.status(403).json({error:'Недостаточно прав'});
    await pool.query(
      `INSERT INTO trash (id, type, data, label, workspace_id, deleted_at) VALUES ($1,$2,$3,$4,$5, now())
       ON CONFLICT (id) DO UPDATE SET type=$2, data=$3, label=$4, workspace_id=$5, deleted_at=now()`,
      [id, type, JSON.stringify(data || {}), label || '', workspaceFor(req)]
    );
    // keep only the most recent 200 trash entries so this table never grows unbounded
    const trashWorkspace=workspaceFor(req);
    await pool.query(`DELETE FROM trash WHERE workspace_id=$1 AND id NOT IN (SELECT id FROM trash WHERE workspace_id=$1 ORDER BY deleted_at DESC LIMIT 200)`,[trashWorkspace]);
    res.json({ ok: true });
  }catch(e){
    console.error(e);
    res.status(500).json({ error: 'DB error: ' + e.message });
  }
});

app.delete('/api/trash/:id', async (req, res) => {
  try{
    if(req.user.role!=='admin') return res.status(403).json({error:'Недостаточно прав'});
    await pool.query('DELETE FROM trash WHERE id=$1 AND workspace_id=$2', [req.params.id,workspaceFor(req)]);
    res.json({ ok: true });
  }catch(e){
    res.status(500).json({ error: 'DB error: ' + e.message });
  }
});

// restore = move a trash row back into entities, then remove it from trash
app.post('/api/trash/:id/restore', async (req, res) => {
  const client = await pool.connect();
  try{
    await client.query('BEGIN');
    const found = await client.query('SELECT id, type, data, workspace_id FROM trash WHERE id=$1 AND workspace_id=$2', [req.params.id,workspaceFor(req)]);
    if(!found.rows.length){
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'trash entry not found' });
    }
    const { id, type, data, workspace_id } = found.rows[0];
    if(!canEditEntity(req,type,{})){
      await client.query('ROLLBACK'); return res.status(403).json({error:'Недостаточно прав'});
    }
    await client.query(
      `INSERT INTO entities (id, type, data, workspace_id, updated_at) VALUES ($1,$2,$3,$4, now())
       ON CONFLICT (id) DO UPDATE SET type=$2, data=$3, workspace_id=$4, updated_at=now()`,
      [id, type, JSON.stringify(data), workspace_id]
    );
    await client.query('DELETE FROM trash WHERE id=$1', [req.params.id]);
    await client.query('COMMIT');
    logActivity(req.user, `Восстановил: ${type}`, workspaceFor(req));
    res.json({ ok: true, type, data });
  }catch(e){
    await client.query('ROLLBACK');
    console.error(e);
    res.status(500).json({ error: 'DB error: ' + e.message });
  }finally{
    client.release();
  }
});

// ---------- LEGACY: read-only access to the old single-blob storage, kept only so the
// one-time client-side migration can pull the old data out. Nothing writes here anymore. ----------
app.get('/api/kv/:key', async (req, res) => {
  try{
    if(req.user.role!=='admin') return res.status(403).json({error:'Недостаточно прав'});
    const result = await pool.query('SELECT value FROM board_state WHERE key=$1', [req.params.key]);
    if(!result.rows.length) return res.status(404).json({ error: 'not found' });
    res.json({ value: result.rows[0].value });
  }catch(e){
    res.status(500).json({ error: 'DB error: ' + e.message });
  }
});

// Called once, right after a successful migration, so the old blob can never be re-read and
// re-imported again later (e.g. if a transient DB hiccup ever makes the new entities table look
// empty when it isn't — with the old blob gone, there is nothing left to wrongly migrate from).
app.delete('/api/kv/:key', async (req, res) => {
  try{
    if(req.user.role!=='admin') return res.status(403).json({error:'Недостаточно прав'});
    await pool.query('DELETE FROM board_state WHERE key=$1', [req.params.key]);
    res.json({ ok: true });
  }catch(e){
    res.status(500).json({ error: 'DB error: ' + e.message });
  }
});

app.get('/api/activity', async (req, res) => {
  try{
    if(!['admin','buyer'].includes(req.user.role)) return res.status(403).json({error:'Недостаточно прав'});
    const result=req.user.role==='admin'
      ? await pool.query('SELECT user_email, action, created_at FROM activity_log ORDER BY created_at DESC LIMIT 100')
      : await pool.query(`SELECT user_email, action, created_at FROM activity_log
          WHERE EXISTS (
            SELECT 1 FROM users u WHERE u.email=activity_log.user_email AND u.role='assistant'
              AND ((u.workspace_id=$1 AND activity_log.workspace_id IN ('private:'||u.id,'private:'||$1))
                OR activity_log.workspace_id IN (SELECT id FROM crm_canvases WHERE owner_id=$1))
          ) ORDER BY created_at DESC LIMIT 100`,[req.user.id]);
    res.json({ entries: result.rows });
  }catch(e){
    res.status(500).json({ error: 'DB error: ' + e.message });
  }
});

function shortHost(req){return String(req.hostname||req.headers.host||'').toLowerCase().replace(/:\d+$/,'').replace(/^www\./,'');}
function short404(res){return res.status(404).type('html').send('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Ссылка не найдена</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f6fa;color:#182235;font:16px system-ui"><main style="padding:30px;text-align:center;background:#fff;border:1px solid #e2e7ef;border-radius:16px"><b style="font-size:22px">Ссылка не найдена</b><p>Проверь адрес или попроси новую ссылку.</p></main></body></html>');}
async function handleShortRedirect(req,res,next){const host=shortHost(req);try{const d=await pool.query('SELECT id FROM short_domains WHERE domain=$1',[host]);if(!d.rowCount)return next();const r=await pool.query('UPDATE short_links SET click_count=click_count+1 WHERE domain_id=$1 AND lower(slug)=lower($2) RETURNING target_url',[d.rows[0].id,req.params.slug]);if(!r.rowCount)return short404(res);let target=r.rows[0].target_url;const query=String(req.originalUrl||'').split('?')[1]||'';if(query){const i=target.indexOf('#'),hash=i<0?'':target.slice(i);let base=i<0?target:target.slice(0,i);base+=base.includes('?')?(base.endsWith('?')||base.endsWith('&')?'':'&'):'?';target=base+query+hash;}return res.status(302).set('Location',target).end();}catch(e){console.error('short redirect failed',e);return res.status(500).send('Не удалось открыть ссылку');}}
app.get('/:slug',handleShortRedirect);
app.head('/:slug',handleShortRedirect);

app.get('/login', (req,res)=>res.sendFile(path.join(__dirname,'public','login.html')));
app.get('/login.html', (req,res)=>res.sendFile(path.join(__dirname,'public','login.html')));

// Source files for the app are delivered only after a valid session. The browser
// necessarily receives the client UI after login; the database, roles and rules live
// on the server and cannot be extracted from that UI.
app.use(requireAuth);
app.get('/spy',(req,res)=>res.redirect('/spy.html'));
app.get('/spy.html',require('./spy-page'));
app.get('/people.html', (req,res,next)=>{
  if(req.user.role!=='admin') return res.redirect('/');
  res.setHeader('Cache-Control','no-store, no-cache, must-revalidate, proxy-revalidate');
  res.sendFile(path.join(__dirname,'public','people.html'));
});
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('index.html') || filePath.endsWith('app.js') || filePath.endsWith('storage-shim.js')) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    }
  }
}));
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

initSchema()
  .then(async () => {
    await seedAdmin();
    await seedDefaultDailyTasks();
    app.listen(PORT, () => console.log('Server running on port ' + PORT));
    if(process.env.TRAFFBRAZA_API_KEY){
      monitor.start();
      traffbraza.connection().then(async check=>{
        if(check.team?.toLowerCase()==='mm team'){
          const stats=require('./campaign-stats');
          stats.report(check.teamId,stats.today(),stats.today()).then(r=>console.log('Campaign stats matched='+r.rows.filter(x=>x.tracked&&x.count).length+' groups='+r.rows.length+' skipped='+r.unmatchedFB+'/'+r.unmatchedTracker)).catch(e=>console.warn('Campaign stats unavailable',e.message.slice(0,65)));
        }
        console.log(`TraffBraza check connected=${check.connected} stage=${check.stage} mmDomains=${traffbraza.storyDomains(check).domains.length} preferred=${traffbraza.storyDomains(check).domains[0]==='coinstrike-app.online'} code=${check.code||0} teams=${check.teams.length} domains=${check.domains.length}`);
      }).catch(()=>console.warn('TraffBraza check unavailable'));
    }
    deliverDueTaskReminders().catch(e => console.error('task reminder check failed:', e.message));
    deliverDueNoteReminders().catch(e => console.error('note reminder check failed:', e.message));
    setInterval(() => {
      deliverDueTaskReminders().catch(e => console.error('task reminder check failed:', e.message));
      deliverDueNoteReminders().catch(e => console.error('note reminder check failed:', e.message));
    }, 60 * 1000);
  })
  .catch(e => {
    console.error('Failed to init database schema:', e.message);
    process.exit(1);
  });
