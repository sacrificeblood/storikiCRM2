const {state,effectiveKind,campaignLive}=require('./fb-status');
const metrics=['spend','revenue','profit','roi','deposits','cpd','installs','cpi','epc','ctr','cpc','regs','cpr'];
function validColumns(keys){
  return Array.isArray(keys)&&keys.length===metrics.length&&metrics.every(k=>keys.includes(k));
}
const tb=require('./traffbraza');
const timezone='Africa/Dar_es_Salaam';
const dayFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:timezone});
const today=(now=Date.now())=>dayFormat.format(now);
async function request(team,path,body){
  const r=await fetch('https://api-external.prod.4tm.im/'+path,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),
    headers:{Authorization:'Bearer '+process.env.TRAFFBRAZA_API_KEY.trim(),'X-Team-Id':String(team),'Content-Type':'application/json'},
    body:JSON.stringify(body)
  });
  if(!r.ok)throw Error((path.startsWith('dashboard')?'Трекер':'Facebook')+' · HTTP '+r.status);
  return r.json();
}
function tracker(team,from,to,offset,limit){
  return request(team,'dashboard/reports/reports-page-table',{from,to,timezone,groupBy:['sub_id_3'],offset,limit,
    filters:[{filterStringArr:{field:'crm_campaign_id',operator:'in',value:['51582','62277']}}]});
}
function facebook(team,from,to,pageNumber,pageSize){
  return request(team,'metricflow/ads-manager/campaigns/list',{dateFrom:from,dateTo:to,onlyWithSpend:true,pagination:{pageNumber,pageSize}});
}
function parse(value){
  const text=String(value||'').replace(/(_\d{4})(-\d\d-\d\d)\2(?![\d-])/g,'$1$2');
  // Prefer the repeated GEO for legacy names with underscores in the creative.
  const m=text.match(/(?:^|[^a-z0-9])(([a-z0-9]{2,12})_CBO\d+_(.+?)_\2_([^_\s]+)(?:_([^_\s]+))?_\d{4}(?:-\d\d-\d\d)?)(?![\d-])/i)
    ||text.match(/(?:^|[^a-z0-9])(([a-z0-9]{2,12})_CBO\d+_(.+?)_[a-z]{2}_([^_\s]+)(?:_([^_\s]+))?_\d{4}(?:-\d\d-\d\d)?)(?![\d-])/i);
  if(!m)return null;
  const [,sub1,geo,creative,buyer,assistant='']=m;
  return {sub1,creative,geo:geo.toUpperCase(),buyer:buyer.toLowerCase(),assistant:assistant.toLowerCase()};
}
// Keep the source precision through the grouping steps. Round only the audit totals.
const displayAmount=value=>Number(value.toLocaleString("en-US",{useGrouping:false,maximumFractionDigits:2}));
const unassigned='Без привязки';
function collectAccount(row,c){
  const id=String(c.adAccountId||'').trim(),name=String(c.parents?.accountName||'').trim();
  const key=id||'name:'+name;
  let account=row.accounts.get(key);
  if(!account){
    account={id,name,count:0,active:0,unknown:0,campaignIds:[]};
    row.accounts.set(key,account);
  }
  account.count++;
  if(c.campaignId)account.campaignIds.push(String(c.campaignId));
  if(state(c.accountStatus)==='banned'){
    account.banned=true;
    account.active=account.unknown=0;
  }
  if(account.banned)return;
  const status=(String(c.effectiveStatus||'').trim()||String(c.status||'').trim()).toUpperCase();
  if(status==='ACTIVE')account.active++;
  else if(!['PAUSED','ARCHIVED','DELETED','CAMPAIGN_PAUSED','ADSET_PAUSED','PENDING_REVIEW','DISAPPROVED','WITH_ISSUES','IN_PROCESS','PENDING_BILLING_INFO','INACTIVE'].includes(status))account.unknown++;
}
function aggregate(events,campaigns,sourceSpend=null){
  const rows=new Map(),seen=new Set();
  let unmatchedFB=0,unmatchedTracker=0;
  function get(name,facebookId){
    let parsed=parse(name);
    if(!parsed){
      const title=String(name||'').trim();
      if(!facebookId&&!title)return;
      parsed={buyer:unassigned,creative:unassigned,geo:'—',assistant:'',sub1:title||'Без названия '+facebookId};
      if(facebookId)unmatchedFB++;else unmatchedTracker++;
    }
    const id=parsed.sub1.toLowerCase();
    if(!rows.has(id))rows.set(id,{...parsed,accounts:new Map(),fbClicks:0,impressions:0,uniqueClicks:0,clicks:0,deposits:0,regs:0,revenue:0,spend:0,count:0,tracked:false});
    return rows.get(id);
  }
  for(const event of events){
    const row=get(event.groups?.[0]?.value);
    if(!row){unmatchedTracker++;continue;}
    const n=k=>Number(event.metrics?.[k]?.today||0);
    row.tracked=true;
    const unique=['ucCampaign','uc_campaign','uniqueClicks','unique_clicks','uc'].find(k=>event.metrics?.[k]?.today!=null);
    if(!unique&&n('clicks')>0)row.uniqueClicks=null;
    else if(row.uniqueClicks!==null&&unique)row.uniqueClicks+=n(unique);
    row.clicks+=n('clicks');row.deposits+=n('sales');row.regs+=n('regs');row.revenue+=n('revenue');
  }
  for(const c of campaigns){
    if(!Number.isFinite(Number(c.spend))||Number(c.spend)<=0)continue;
    const id=c.adAccountId+':'+c.campaignId;
    if(c.campaignId&&seen.has(id))continue;
    seen.add(id);
    const row=get(c.name,id);
    collectAccount(row,c);
    const clicks=c.clicks!=null?Number(c.clicks):c.cpc>0?Math.round(c.spend/c.cpc):0;
    row.fbClicks+=clicks;
    row.impressions+=c.impressions!=null?Number(c.impressions):c.ctr>0?Math.round(100*clicks/c.ctr):0;
    row.spend+=Number(c.spend);row.count++;
  }
  // Tracker events can arrive on a later day than the FB spend. Keep attributable
  // sub1 rows without inventing FB placements or assigning unrelated tracker traffic.
  const included=[...rows.values()].filter(r=>r.spend>0||(
    r.buyer!==unassigned&&r.tracked&&(r.revenue||r.deposits||r.regs||r.uniqueClicks||r.clicks)
  )).sort((a,b)=>b.spend-a.spend);
  for(const row of included){
    // One tracker count per sub1, regardless of how many FB campaigns spent.
    // A missing unique counter must stay unknown, never fall back to leads.
    row.installs=row.uniqueClicks;
    row.accounts=[...row.accounts.values()].sort((a,b)=>b.active-a.active||b.count-a.count);
  }
  const total=items=>displayAmount(items.reduce((sum,r)=>sum+r.spend,0));
  return {rows:included,unmatchedFB,unmatchedTracker,audit:{
    source:sourceSpend==null?null:displayAmount(sourceSpend), included:total(included), unassigned:total(included.filter(r=>r.buyer===unassigned))
  }};
}
// Keep a shared limit across users, even when several periods are requested at once.
const waiting=[];
let busy=0;
async function limited(fetchPage){
  if(busy>=6)await new Promise(resolve=>waiting.push(resolve));
  else busy++;
  try{return await fetchPage();}
  finally{
    const next=waiting.shift();
    if(next)next();else busy--;
  }
}

async function pages(fn,team,from,to){
  const isFB=fn===facebook;
  // Facebook caps pages at 100. Ask the tracker for a larger block, then
  // respect a lower effective page size if this deployment enforces one.
  let size=isFB?100:1000;
  const fetchPage=async page=>{
    const data=await limited(()=>fn(team,from,to,isFB?page:(page-1)*size,size));
    const chunk=isFB?data.campaigns:data.rows;
    const count=Number(isFB?data.pagination?.totalCount:data.totalRows);
    if(!Array.isArray(chunk)&&count!==0)throw Error('Неполный ответ источника.');
    return {chunk:chunk||[],count,spend:isFB?data.totals?.spend:null};
  };
  let first;
  try{first=await fetchPage(1);}
  catch(e){
    if(isFB||!/^Трекер · HTTP (400|422)$/.test(e.message))throw e;
    size=100;
    first=await fetchPage(1);
  }
  const known=Number.isFinite(first.count)&&first.count>0;
  const blocks=[first.chunk];
  if(known){
    if(!first.chunk.length)throw Error('Неполный ответ источника.');
    size=Math.min(size,first.chunk.length);
    const last=Math.ceil(first.count/size);
    if(last>200)throw Error('Неполный ответ. Сократи период.');
    let next=2,failed=false;
    async function worker(){
      while(!failed&&next<=last){
        const page=next++;
        try{blocks[page-1]=(await fetchPage(page)).chunk;}
        catch(e){failed=true;throw e;}
      }
    }
    await Promise.all(Array.from({length:Math.min(last-1,isFB?4:2)},worker));
  }else{
    while(blocks.at(-1).length===size){
      if(blocks.length>=200)throw Error('Неполный ответ. Сократи период.');
      blocks.push((await fetchPage(blocks.length+1)).chunk);
    }
  }
  const list=blocks.flat();
  if(known&&list.length!==first.count)throw Error('Неполный ответ. Обнови отчёт.');
  return {list,source:first.spend==null?null:Number(first.spend)};
}
const cache=new Map();
async function report(team,from,to,refresh=false,preview=false){
  const key=[team,from,to].join('/');
  const now=Date.now();
  for(const [k,v] of cache)if(!v.job&&now-v.data.loadedAt>30*60000)cache.delete(k);
  const entry=cache.get(key)||{};
  if(entry.data){
    const age=now-entry.data.loadedAt;
    const ttl=to>=today(now)?20000:60000;
    if(!refresh&&age<ttl)return entry.data;
    if(preview&&!refresh)return {...entry.data,stale:true};
  }
  if(entry.job)return entry.job;
  if(!cache.has(key)&&cache.size>=16){
    const oldest=[...cache].filter(([,v])=>!v.job).sort((a,b)=>a[1].data.loadedAt-b[1].data.loadedAt)[0];
    if(!oldest)throw Error('Много запросов. Повтори через минуту.');
    cache.delete(oldest[0]);
  }
  cache.set(key,entry);
  entry.job=Promise.all([tracker,facebook].map(fn=>pages(fn,team,from,to))).then(([events,fb])=>{
    const data=aggregate(events.list,fb.list,fb.source);
    data.loadedAt=Date.now();
    entry.data=data;
    return data;
  }).finally(()=>{
    delete entry.job;
    if(!entry.data)cache.delete(key);
  });
  return entry.job;
}
function aliases(user){
  const normalize=s=>s.toLowerCase().trim();
  const isDeo=s=>['deolanos','деоланос','деоланоса'].includes(normalize(s).replace(/[\s_.-]/g,''));
  if(user.stats_tags!=null)return [...new Set(user.stats_tags.map(t=>user.role==='buyer'&&isDeo(t)?'deo':normalize(t)))];
  const name=user.display_name.toLowerCase().trim();
  if(['stork','lancer','lance','лансер сторк'].includes(name))return ['lancer','lance','stork'];
  if(user.role==='buyer'&&isDeo(name))return ['deo'];
  return /^[a-z0-9.-]+$/.test(name)?[name]:[];
}
function scope(report,user,users){
  if(user.role==='admin')return report;
  const me=users.find(u=>u.id===user.id);
  const owner=user.role==='assistant'?users.find(u=>u.id===me?.workspace_id&&u.role==='buyer'):me;
  if(!owner||!me)return {rows:[]};
  const owns=(account,tag)=>aliases(account).includes(tag)&&!users.some(other=>other.id!==account.id&&other.role===account.role&&aliases(other).includes(tag));
  return {loadedAt:report.loadedAt,rows:report.rows.filter(r=>owns(owner,r.buyer)&&(me.role==='buyer'||owns(me,r.assistant)))};
}
// Only campaign reports include direct reports. Account monitoring still uses
// scope() and assistants never inherit their buyer's team-lead privileges.
function reportScope(data,user,users,teamView=false){
  const buyers=users.filter(u=>u.role==='buyer'&&u.active!==false);
  const tags=new Map(buyers.map(u=>[u.id,aliases(u).filter(tag=>
    !buyers.some(other=>other.id!==u.id&&aliases(other).includes(tag)))]));
  const groups=[];
  for(const lead of buyers){
    if(!teamView&&user.role!=='admin'&&(user.role!=='buyer'||lead.id!==user.id))continue;
    const own=tags.get(lead.id);
    if(!own.length)continue;
    const members=buyers.filter(b=>b.stats_lead_id===lead.id&&b.id!==lead.id).flatMap(b=>tags.get(b.id));
    if(members.length)groups.push({lead:own[0],buyers:[...own,...members]});
  }
  if(teamView)return {...teamBreakdown(data),buyerGroups:groups};
  if(user.role==='admin')return {...data,buyerGroups:groups};
  if(!groups.length)return scope(data,user,users);
  const allowed=new Set(groups[0].buyers);
  return {loadedAt:data.loadedAt,rows:data.rows.filter(r=>allowed.has(r.buyer)),buyerGroups:groups};
}
function teamBreakdown({rows,audit,loadedAt}){
  const groups=new Map();
  for(const r of rows){
    // Keep active and inactive sub1 totals separate until the user filters them.
    // Team rows never carry raw sub1 names or account details.
    const active=!!r.active;
    const key=JSON.stringify([r.buyer,r.assistant,r.geo,r.creative,active]);
    if(!groups.has(key))groups.set(key,{buyer:r.buyer,assistant:r.assistant,creative:r.creative,geo:r.geo,active,tracked:false});
    const group=groups.get(key);
    group.tracked ||= r.tracked;
    for(const k of ['spend','revenue','deposits','installs','regs','count','clicks','fbClicks','impressions','uniqueClicks'])
      group[k]=group[k]===null||r[k]===null?null:(group[k]||0)+r[k];
  }
  return {rows:[...groups.values()],audit,loadedAt};
}
// Apply current account status after scoping, never mutate the period cache.
const accountKey=id=>String(id||'').trim().replace(/^act_/i,'');
function applyAccountStatus(report,accounts,now=Date.now()){
  const day=today(now);
  const status=new Map();
  for(const account of accounts){
    const kind=effectiveKind(account,now);
    const live=new Set();
    if(kind==='active')for(const c of account.campaigns||[]){
      // A flat spend graph is a warning. It does not imply a pause.
      if(campaignLive(kind,c,day))live.add(String(c.id));
    }
    status.set(accountKey(account.account_id),{kind,live});
  }
  function update(a){
    const current=status.get(accountKey(a.id)),kind=current?.kind;
    if(kind==='banned'||a.banned)return {...a,active:0,unknown:0,banned:true};
    if(!current||kind==='stale'||kind==='gone'||kind==='unknown')return {...a,active:0,unknown:0,stale:true};
    const active=a.campaignIds.filter(id=>current.live.has(id)).length;
    return {...a,active,unknown:0,inactive:!active};
  }
  return {...report,rows:report.rows.map(row=>{
    const placements=row.accounts.map(update).sort((a,b)=>b.active-a.active||b.count-a.count);
    return {...row,accounts:placements,active:placements.some(a=>a.active>0)};
  })};
}
function register(app,pool,monitor){
  app.put('/api/campaign-stats/columns',async(req,res)=>{
    const columns=req.body?.columns;
    if(req.get('X-CRM-User')!==req.user.id)return res.sendStatus(403);
    if(!validColumns(columns))return res.sendStatus(400);
    try{
      const saved=await pool.query('UPDATE users SET stats_columns=$1 WHERE id=$2 AND active',[columns,req.user.id]);
      res.sendStatus(saved.rowCount===1?204:403);
    }catch{res.sendStatus(500);}
  });
  const users=async()=> (await pool.query("SELECT id,display_name,role,workspace_id,stats_tags,stats_lead_id FROM users WHERE active AND role!='admin' ORDER BY display_name")).rows;
  app.get('/api/campaign-stats/users',async(req,res)=>{
    if(req.user.role!=='admin')return res.sendStatus(403);
    try{res.json((await users()).map(u=>({id:u.id,name:u.display_name,role:u.role,tags:aliases(u)})));}catch{res.sendStatus(500);}
  });
  app.put('/api/campaign-stats/users/:id',async(req,res)=>{
    if(req.user.role!=='admin')return res.sendStatus(403);
    const tags=req.body?.tags;
    if(!Array.isArray(tags)||tags.length>20||tags.some(t=>typeof t!=='string'||!/^[-a-z0-9.]{1,48}$/.test(t)))return res.sendStatus(400);
    try{
      const list=await users(),u=list.find(x=>x.id===req.params.id);
      if(!u)return res.sendStatus(404);
      const resolved=aliases({...u,stats_tags:tags});
      if(list.some(x=>x.id!==u.id&&x.role===u.role&&aliases(x).some(t=>resolved.includes(t))))return res.sendStatus(409);
      await pool.query('UPDATE users SET stats_tags=$1 WHERE id=$2',[resolved,u.id]);res.json({ok:true});
    }catch{res.sendStatus(500);}
  });
  app.get('/api/campaign-stats',async(req,res)=>{
    const teamView=req.query.view==='team';
    if(!teamView&&req.user.role!=='admin'&&req.user.permissions.reports===false)return res.sendStatus(403);
    const {from,to}=req.query;
    const valid=s=>typeof s==='string'&&/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().startsWith(s);
    if(!valid(from)||!valid(to)||from>to||to>today(Date.now()+86400000)||Date.parse(to)-Date.parse(from)>90*86400000)return res.status(400).json({error:'Выбери период до 91 дня включительно. Последняя доступная дата — завтра.'});
    try{
      const info=await tb.connection();
      if(info.team?.trim().toLowerCase()!=='mm team')throw Error('MM Team недоступна');
      if(req.query.refresh==='1')monitor?.trigger();
      const data=await report(info.teamId,from,to,req.query.refresh==='1',req.query.preview==='1');
      const [prefs,people,monitorRows]=await Promise.all([
        pool.query('SELECT stats_columns FROM users WHERE id=$1',[req.user.id]),
        users(),
        pool.query(`SELECT account_id, data->>'kind' AS kind, data->'missing' AS missing,
          data->'synced' AS synced, data->'lastSpendAt' AS "lastSpendAt", data->'campaigns' AS campaigns
          FROM fb_account_monitor WHERE team_id=$1 AND account_id=ANY($2::text[])`,
          [String(info.teamId),[...new Set(data.rows.flatMap(r=>r.accounts.map(a=>accountKey(a.id))))]])
      ]);
      const columns=prefs.rows[0]?.stats_columns;
      const current=applyAccountStatus(data,monitorRows.rows);
      const result=reportScope(current,req.user,people,teamView);
      res.set('Cache-Control','no-store').json({...result,columns:validColumns(columns)?columns:metrics,stale:!!data.stale});
    }catch(e){res.status(502).json({error:/^(Трекер|Facebook|MM Team|Неполный|Много)/.test(e.message)?e.message:'Не удалось загрузить отчёт TraffBraza. Повтори запрос.'});}
  });
}
module.exports={aliases,applyAccountStatus,validColumns,limited,request,teamBreakdown,register,parse,aggregate,scope,reportScope,report,today};
