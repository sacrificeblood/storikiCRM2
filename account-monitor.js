const stats=require('./campaign-stats');
const tb=require('./traffbraza');
const minute=60000,interval=5*minute,archiveAfter=72*60*minute,stallAfter=30*minute;
const {normalized,issue,state,effectiveKind,lastActivity}=require('./fb-status');
const accountId=v=>String(v||'').replace(/^act_/i,'');
const timestamp=v=>Date.parse(v)>0?Date.parse(v):null;
function observe(c,prev,day,now){
  const value=Number(c.spend);
  const spend=Number.isFinite(value)?value:0;
  const status=normalized(c.effectiveStatus)||normalized(c.status)||'UNKNOWN';
  const same=prev&&prev.day===day&&prev.status===status&&spend>=prev.spend;
  const growth=prev&&spend>prev.spend;
  const since=same&&!growth?prev.since:now;
  const parsed=stats.parse(c.name);
  return {id:String(c.campaignId),name:c.name||String(c.campaignId),
    buyer:parsed?.buyer||'',assistant:parsed?.assistant||'',day,status,spend,since,
    growth:growth?now:same?prev.growth:null,issue:issue(status)||issue(c.status)};
}
function delivery(c,at){
  if(c.status!=='ACTIVE')return 'off';
  if(c.spend===0||at-c.since>=stallAfter)return 'idle';
  return c.growth?'growing':'observing';
}
// changedAt is the provider's last change, not a confirmed time of suspension.
// Use it only as a labelled estimate for accounts already disabled at import.
function banHistory(old,a,kind,now){
  const previous=old?.bannedAt||null;
  if(kind!=='banned'){
    return {bannedAt:kind==='unknown'?previous:null,lastBan:old?.lastBan||null,banSource:old?.banSource};
  }
  if(previous&&old.banSource)return {bannedAt:previous,lastBan:previous,banSource:old.banSource};
  const detection=previous||now;
  const changed=timestamp(a?.changedAt),first=timestamp(a?.firstSeenAt);
  const imported=!old||old.kind==='banned'&&previous;
  if(imported&&changed&&changed<detection&&(!first||changed>=first)){
    return {bannedAt:changed,lastBan:changed,banSource:'estimate'};
  }
  return {bannedAt:detection,lastBan:detection,banSource:'observed'};
}
function merge(previous,accounts,campaigns,day,now){
  const former=new Map(previous.map(a=>[a.id,a])),grouped=new Map();
  for(const c of campaigns){
    const key=accountId(c.adAccountId);
    if(!key||!c.campaignId)continue;
    if(!grouped.has(key))grouped.set(key,new Map());
    grouped.get(key).set(String(c.campaignId),c);
  }
  const byId=new Map(accounts.map(a=>[accountId(a.accountId),a]));
  const result=[];
  for(const id of new Set([...former.keys(),...grouped.keys()])){
    const old=former.get(id),a=byId.get(id);
    const group=grouped.get(id),sample=group?.values().next().value;
    // If FB gives no timestamp, count from the first observation, not the
    // account creation date. Repeated polls must not restart the clock.
    const monitoredSince=old?.monitoredSince||now;
    const missingSince=group?null:old?.missingSince||now;
    if(!a&&!sample){
      if(old)result.push({...old,monitoredSince,missingSince,missing:true});
      continue;
    }
    const raw=a?.status||sample?.accountStatus||'';
    const kind=state(raw);
    const prior=new Map(old?.campaigns.map(c=>[c.id,c])||[]);
    const rows=group?Array.from(group,([key,c])=>observe(c,prior.get(key),day,now)):old.campaigns;
    // Keep the last measured increase across midnight. An unchanged positive
    // total from an old snapshot must not renew the activity window.
    const newDelivery=old&&group&&rows.some(c=>!prior.has(c.id)&&c.status==='ACTIVE'&&c.spend>0);
    const lastSpendAt=newDelivery?now:rows.reduce((last,c)=>Math.max(last,c.growth||0),old?.lastSpendAt||0)||null;
    result.push({id,name:a?.account||sample?.parents?.accountName||old?.name||'Без названия',
      status:String(raw),kind,...banHistory(old,a,kind,now),
      added:timestamp(a?.firstSeenAt)||old?.added||now,observed:!timestamp(a?.firstSeenAt)&&(old?.observed??true),
      synced:timestamp(a?.lastSyncedAt)||old?.synced||null,lastSpendAt,monitoredSince,missingSince,missing:!group,campaigns:rows});
  }
  return result;
}
function visible(accounts,user,users,at,now){
  const result=[];
  for(const a of accounts){
    const allowed=stats.scope({rows:a.campaigns},user,users).rows;
    if(!allowed.length)continue;
    const kind=effectiveKind(a,now);
    const campaigns=allowed.map(c=>({...c,delivery:kind==='banned'?'off':kind==='stale'||a.missing?'unknown':delivery(c,at)}));
    const {lastSpendAt,monitoredSince,missingSince,...account}=a;
    let since=null;
    if(kind==='banned')since=a.bannedAt;
    if(kind==='stale'){
      since=lastActivity(a,now)||monitoredSince||at;
      if(missingSince)since=Math.min(since,missingSince);
    }
    // Archive is a view, not a sticky flag. A live account immediately returns
    // to normal grouping on the next successful sync.
    result.push({...account,kind,campaigns,archived:!!since&&now-since>=archiveAfter});
  }
  return result;
}
async function list(team,resource,field,day,filters={}){
  async function fetchPage(pageNumber){
    const data=await stats.limited(()=>stats.request(team,'metricflow/ads-manager/'+resource+'/list',{
      dateFrom:day,dateTo:day,onlyWithSpend:false,...filters,pagination:{pageNumber,pageSize:100}
    }));
    const count=Number(data.pagination?.totalCount);
    if(!Number.isSafeInteger(count)||count<0||(!Array.isArray(data[field])&&count!==0))throw Error('Incomplete account data');
    return {items:data[field]||[],count};
  }
  const first=await fetchPage(1);
  if(first.count>20000)throw Error('Account list too large');
  const result=first.items;
  for(let i=2;i<=Math.ceil(first.count/100);i+=2){
    const pages=await Promise.all(i*100<first.count?[fetchPage(i),fetchPage(i+1)]:[fetchPage(i)]);
    for(const page of pages)result.push(...page.items);
  }
  if(result.length!==first.count)throw Error('Account page count changed');
  return result;
}
async function read(db,team){
  const {rows}=await db.query('SELECT account_id,data FROM fb_account_monitor WHERE team_id=$1',[team]);
  const meta=rows.find(r=>r.account_id==='@sync')?.data;
  return {at:meta?.at||0,accounts:rows.filter(r=>r.account_id!=='@sync').map(r=>r.data)};
}
async function sync(pool,team,force){
  const db=await pool.connect();
  let locked=false;
  try{
    locked=(await db.query('SELECT pg_try_advisory_lock(810724,hashtext($1)) AS ok',[String(team)])).rows[0].ok;
    const last=await read(db,team);
    if(!locked||Date.now()-last.at<(force?30000:interval-10000))return last;
    const day=stats.today();
    const [accounts,campaigns]=await Promise.all([
      list(team,'ad-accounts','accounts',day),list(team,'campaigns','campaigns',day)
    ]);
    if(day!==stats.today()||!accounts.length||!campaigns.length)throw Error('No complete account snapshot');
    const at=Date.now(),next=merge(last.accounts,accounts,campaigns,day,at);
    await loadActiveAds(next,team,day,at);
    if(day!==stats.today())throw Error('Account snapshot crossed midnight');
    const values=next.map(data=>({id:data.id,data}));
    values.push({id:'@sync',data:{at}});
    await db.query(`INSERT INTO fb_account_monitor(team_id,account_id,data)
      SELECT $1,id,data FROM jsonb_to_recordset($2::jsonb) AS v(id text,data jsonb)
      ON CONFLICT(team_id,account_id) DO UPDATE SET data=EXCLUDED.data
      WHERE fb_account_monitor.data IS DISTINCT FROM EXCLUDED.data`,[team,JSON.stringify(values)]);
    return {at,accounts:next};
  }finally{
    try{if(locked)await db.query('SELECT pg_advisory_unlock(810724,hashtext($1))',[String(team)]);}
    finally{db.release();}
  }
}
async function teamId(){
  const info=await tb.connection();
  if(!info.teamId||info.team?.trim().toLowerCase()!=='mm team')throw Error('MM Team unavailable');
  return String(info.teamId);
}
// An ad can be rejected under an otherwise active campaign. Only attribute
// a Page restriction to a Page when the provider gives an explicit reason.
function adDiagnostics(ads,account){
  const allowed=new Set(account.campaigns.map(c=>c.id)),groups=new Map(),seen=new Set();
  for(const ad of ads){
    const id=String(ad.campaignId);
    if(!allowed.has(id)||accountId(ad.adAccountId)!==account.id)continue;
    if(ad.adId&&seen.has(ad.adId))continue;
    if(ad.adId)seen.add(ad.adId);
    const status=normalized(ad.effectiveStatus)||normalized(ad.status);
    const reason=issue(status)||issue(ad.status)||issue(ad.accountStatus);
    const error=reason||({DISAPPROVED:'rejected',WITH_ISSUES:'error',PENDING_REVIEW:'review'})[status];
    if(!groups.has(id))groups.set(id,{id,count:0,active:0,issues:[]});
    const entry=groups.get(id);
    entry.count++;
    if(status==='ACTIVE')entry.active++;
    if(error&&!entry.issues.some(i=>i.code===error&&i.page===ad.pageName)){
      entry.issues.push({code:error,page:ad.pageName||''});
    }
  }
  return [...groups.values()];
}
// Fetch active campaign diagnostics in batches before computing the tree.
// Opening a cabinet still loads details for paused campaigns and retries failures.
async function loadActiveAds(accounts,team,day,at,fetchList=list){
  const targets=[];
  for(const a of accounts){
    if(effectiveKind(a,at)!=='active'||a.missing)continue;
    for(const c of a.campaigns)if(c.status==='ACTIVE')targets.push([a,c]);
  }
  for(let i=0;i<targets.length;i+=50){
    const batch=targets.slice(i,i+50);
    let ads;
    try{
      ads=await fetchList(team,'ads','ads',day,{campaignIds:batch.map(([,c])=>c.id)});
    }catch{
      console.warn('Account monitor: ad diagnostics unavailable for batch');
      continue;
    }
    const byAccount=new Map();
    for(const [a,c] of batch){
      if(!byAccount.has(a))byAccount.set(a,new Map(adDiagnostics(ads,a).map(d=>[d.id,d])));
      const info=byAccount.get(a).get(c.id);
      if(info)c.ads=info;
    }
  }
}
// Resolve the selected canvas on the server, including when an admin previews
// someone else's workspace. Never pass an admin role to the stats scope here.
function canvasRows(data,actor,users,canvas,now){
  const owner=users.find(u=>u.role==='buyer'&&u.id===canvas.owner);
  if(!owner)return [];
  if(actor.role==='buyer'&&actor.id!==owner.id)return [];
  const linked=users.filter(u=>u.role==='assistant'&&u.workspace_id===owner.id&&canvas.members.includes(u.id));
  if(actor.role==='assistant'&&!linked.some(u=>u.id===actor.id))return [];
  const roster=users.map(u=>{
    // Jimmy's CRM login is seva; his historical sub1 names also use jamie.
    if(u.role==='assistant'&&u.display_name.trim().toLowerCase()==='seva'&&u.stats_tags==null)
      return {...u,stats_tags:['seva','jamie','jimmy']};
    return u;
  });
  const accounts=visible(data.accounts,owner,roster,data.at,now);
  if(!canvas.dedicated&&actor.role!=='assistant')return accounts;
  const assistants=linked.filter(u=>actor.role!=='assistant'||u.id===actor.id);
  return accounts.flatMap(a=>{
    const matched=new Set(assistants.flatMap(u=>stats.scope({rows:a.campaigns},u,roster).rows));
    const campaigns=a.campaigns.filter(c=>matched.has(c));
    return campaigns.length?[{...a,campaigns}]:[];
  });
}
function register(app,pool){
  let running=null,failed=false;
  function refresh(team,force){
    if(!running)running=sync(pool,team,force).then(data=>{failed=false;return data;})
      .catch(err=>{failed=true;throw err;}).finally(()=>{running=null;});
    return running;
  }
  function trigger(force=false){
    teamId().then(team=>refresh(team,force)).catch(err=>console.warn('Account monitor:',err.message.slice(0,90)));
  }
  function permit(req,res,next){
    if(!req.canvasId||!req.query.canvas||req.user.role!=='admin'&&req.user.permissions?.accs===false)
      return res.sendStatus(403);
    next();
  }
  async function scoped(data,req){
    const users=(await pool.query(`SELECT u.id,u.display_name,u.role,u.workspace_id,u.stats_tags,
      c.owner_id,c.dedicated, a.user_id IS NOT NULL AS member
      FROM crm_canvases c CROSS JOIN users u
      LEFT JOIN canvas_access a ON a.canvas_id=c.id AND a.user_id=u.id
      WHERE c.id=$1 AND c.deleted_at IS NULL AND u.active AND u.role!='admin'`,[req.canvasId])).rows;
    const canvas={owner:users[0]?.owner_id,dedicated:users[0]?.dedicated,members:users.filter(u=>u.member).map(u=>u.id)};
    return canvasRows(data,req.user,users,canvas,Date.now());
  }
  const diagnostics=new Map();
  app.get('/api/account-monitor/:id/ads',permit,async(req,res)=>{
    res.set('Cache-Control','no-store');
    try{
      const team=await teamId();
      const {rows}=await pool.query('SELECT data FROM fb_account_monitor WHERE team_id=$1 AND account_id=$2 AND account_id<>$3',[team,req.params.id,'@sync']);
      if(!rows.length)return res.sendStatus(404);
      const [account]=await scoped({accounts:[rows[0].data],at:Date.now()},req);
      if(!account)return res.sendStatus(404);
      const ids=account.campaigns.map(c=>c.id).sort();
      const key=JSON.stringify([team,account.id,ids]);
      for(const [k,v] of diagnostics)if(v.until<Date.now())diagnostics.delete(k);
      if(!diagnostics.has(key)){
        if(diagnostics.size>=100)return res.sendStatus(429);
        const job=list(team,'ads','ads',stats.today(),{campaignIds:ids}).then(ads=>adDiagnostics(ads,account));
        diagnostics.set(key,{job,until:Date.now()+interval});
        job.catch(()=>diagnostics.delete(key));
      }
      res.json(await diagnostics.get(key).job);
    }catch{res.sendStatus(502);}
  });
  app.get('/api/account-monitor',permit,async(req,res)=>{
    res.set('Cache-Control','no-store');
    try{
      const team=await teamId();
      let data=await read(pool,team);
      if(req.query.refresh==='1'||!data.at){
        try{data=await refresh(team,true);}catch(e){if(!data.at)throw e;}
      }else if(Date.now()-data.at>=interval&&!running)trigger();
      res.json({at:data.at,failed,updating:!!running,accounts:await scoped(data,req)});
    }catch{res.status(502).json({error:'Не удалось загрузить кабинеты TraffBraza.'});}
  });
  return {trigger:()=>trigger(true),start(){
    if(!process.env.TRAFFBRAZA_API_KEY)return;
    trigger();
    setInterval(()=>trigger(),interval).unref();
  }};
}
module.exports={canvasRows,adDiagnostics,loadActiveAds,register,state,merge,visible,delivery,issue};
