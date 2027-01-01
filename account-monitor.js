const stats=require('./campaign-stats');
const {inventory,spendHistory,resolveOwner,accountActivity}=require('./account-inventory');
const tb=require('./traffbraza');
const minute=60000,interval=5*minute;
const {normalized,issue,state,effectiveKind,delivery,campaignLive}=require('./fb-status');
const accountId=v=>String(v||'').replace(/^act_/i,'');
const timestamp=v=>Date.parse(v)>0?Date.parse(v):null;
function observe(c,prev,day,now){
  const value=Number(c.spend);
  const spend=Number.isFinite(value)?value:0;
  const status=normalized(c.effectiveStatus)||normalized(c.status)||'UNKNOWN';
  const same=prev&&prev.day===day&&prev.status===status&&spend>=prev.spend;
  const growth=prev&&!prev.removedAt&&spend>prev.spend;
  const since=same&&!growth?prev.since:now;
  const parsed=stats.parse(c.name);
  // A sub1 can be reused for weeks. Only provider timestamps date a launch.
  const createdAt=timestamp(c.createdTime)||prev?.createdAt||null;
  const firstSeenAt=prev?.firstSeenAt||timestamp(c.firstSeenAt);
  return {id:String(c.campaignId),name:c.name||String(c.campaignId),createdAt,firstSeenAt,
    buyer:parsed?.buyer||'',assistant:parsed?.assistant||'',day,status,spend,since,
    growth:growth?now:same?prev.growth:null,issue:issue(status)||issue(c.status)};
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
const daysBefore=(day,n)=>new Date(Date.parse(day)-n*86400000).toISOString().slice(0,10);
// Fetch closed days once. Never turn a failed page into a day with zero spend.
async function closedSpend(team,day,through,fetchList=list){
  const dates=new Map();
  for(let i=1;i<=7;i++){
    const date=daysBefore(day,i);
    if(through&&date<=through)break;
    const rows=await fetchList(team,'campaigns','campaigns',date,{onlyWithSpend:true});
    const paid=new Map();
    for(const c of rows){
      const amount=Number(c.spend);
      if(c.campaignId&&Number.isFinite(amount)&&amount>0)paid.set(accountId(c.adAccountId)+':'+c.campaignId,amount);
    }
    dates.set(date,paid);
  }
  return dates;
}
function merge(previous,accounts,campaigns,day,now,directory,history=new Map(),closed=new Map()){
  const former=new Map(previous.map(a=>[a.id,a])),grouped=new Map();
  for(const c of campaigns){
    const key=accountId(c.adAccountId);
    if(!key||!c.campaignId)continue;
    if(!grouped.has(key))grouped.set(key,new Map());
    grouped.get(key).set(String(c.campaignId),c);
  }
  const byId=new Map(accounts.map(a=>[accountId(a.accountId),a]));
  const result=[];
  const cutoff=daysBefore(day,90);
  for(const id of new Set([...former.keys(),...byId.keys(),...grouped.keys()])){
    if(!id)continue;
    const a=byId.get(id),binding=directory?.byId.get(id);
    const priorOwner=former.get(id)?.ownerId;
    const incoming=binding?.ownerId||String(a?.ownerUserId||'');
    const reassigned=!!(incoming&&priorOwner&&incoming!==priorOwner);
    const old=reassigned?null:former.get(id);
    const group=grouped.get(id),sample=group?.values().next().value;
    // If FB gives no timestamp, count from the first observation, not the
    // account creation date. Repeated polls must not restart the clock.
    const monitoredSince=old?.monitoredSince||now;
    const missingSince=a||group?null:old?.missingSince||now;
    // Only a successful inventory can remove a cached profile binding.
    const profile=directory?binding?.profile||null:old?.profile;
    if(!a&&!sample){
      if(old)result.push({...old,profile,monitoredSince,missingSince,missing:true});
      continue;
    }
    const raw=a?.status||sample?.accountStatus||old?.status||'';
    const kind=state(raw);
    const prior=new Map([...(old?.pastCampaigns||[]),...(old?.campaigns||[])].map(c=>[c.id,c]));
    const rows=group?Array.from(group,([key,c])=>observe(c,prior.get(key),day,now)):[];
    // Keep a short history of campaigns that vanish from the current inventory.
    // Never count them towards live account totals or carry them across owners.
    const pastCampaigns=[];
    for(const [key,c] of prior){
      if(group?.has(key))continue;
      const removedAt=c.removedAt||now;
      if(now-removedAt<90*86400000){
        pastCampaigns.push({id:c.id,name:c.name,buyer:c.buyer,assistant:c.assistant,createdAt:c.createdAt,
          firstSeenAt:c.firstSeenAt,removedAt,status:'MISSING',spend:0});
      }
    }
    // Store positive spend only, separately from today's counters and statuses.
    const campaignSpend={};
    const reassignedDay=reassigned?day:old?.reassignedAt?stats.today(old.reassignedAt):null;
    for(const c of [...rows,...pastCampaigns]){
      const amounts={...old?.campaignSpend?.[c.id]};
      const prev=prior.get(c.id);
      if(prev?.spend>0&&prev.day<day)amounts[prev.day]=prev.spend;
      for(const [date,paid] of closed){
        if(reassignedDay&&date<=reassignedDay)continue;
        const amount=paid.get(id+':'+c.id);
        if(amount)amounts[date]=amount;
        else delete amounts[date];
      }
      for(const date of Object.keys(amounts))if(date<cutoff)delete amounts[date];
      if(Object.keys(amounts).length)campaignSpend[c.id]=amounts;
    }
    // Keep the last measured increase across midnight. An unchanged positive
    // total from an old snapshot must not renew the activity window.
    const newDelivery=old&&group&&rows.some(c=>(!prior.has(c.id)||prior.get(c.id).removedAt)&&c.status==='ACTIVE'&&c.spend>0);
    const lastSpendAt=newDelivery?now:rows.reduce((last,c)=>Math.max(last,c.growth||0),old?.lastSpendAt||0)||null;
    const reported=Math.max(Number(a?.totalSpend)||0,rows.reduce((sum,c)=>sum+c.spend,0));
    const seenSpend=reported>0&&(old?.spendDay!==day||reported>old?.reportedSpend);
    const recentSpend=Math.max(old?.recentSpend||0,reassigned?0:history.get(id)||0,seenSpend?now:0)||null;
    const first=timestamp(a?.firstSeenAt);
    const added=Math.max(first||old?.added||profile?.issuedAt||now,profile?.issuedAt||0,reassigned?now:0,old?.reassignedAt||0);
    result.push({id,ownerId:binding?.ownerId||String(a?.ownerUserId||sample?.ownerUserId||old?.ownerId||''),
      ownerName:binding?.ownerName||old?.ownerName||'',profile,
      spendDay:day,reportedSpend:reported,recentSpend,
      name:a?.account||sample?.parents?.accountName||old?.name||'Без названия',
      status:String(raw),kind,...banHistory(old,a,kind,now),
      added,
      reassignedAt:reassigned?now:old?.reassignedAt,observed:added!==first&&(added!==profile?.issuedAt),estimated:added===profile?.issuedAt&&added!==first,
      synced:timestamp(a?.lastSyncedAt)||old?.synced||null,lastSpendAt,monitoredSince,missingSince,missing:false,campaigns:rows,pastCampaigns,campaignSpend});
  }
  return result;
}
// The inventory window is independent from current FB delivery and bans.
function present(a,allowed,at,now){
  const {inactive,activityAt}=accountActivity(a,now);
  const kind=effectiveKind(a,now);
  const day=stats.today(now);
  const campaigns=allowed.map(c=>({...c,live:campaignLive(kind,c,day),delivery:kind==='banned'?'off':kind==='stale'||a.missing?'unknown':delivery(c,at)}));
  const archived=!a.profile?.id;
  const active=!inactive&&!a.missing&&['active','unknown'].includes(a.kind);
  return {id:a.id,name:a.name,kind,status:a.status,added:a.added,observed:a.observed,estimated:a.estimated,
    lastBan:a.lastBan,banSource:a.banSource,bannedAt:a.bannedAt,synced:a.synced,missing:a.missing,
    campaigns,active,archived,inactive,activityAt,profile:a.profile?{id:a.profile.id,name:a.profile.name,expired:a.profile.expired}:null};
}
function visible(accounts,user,users,at,now){
  return accounts.flatMap(a=>{
    const allowed=stats.scope({rows:a.campaigns},user,users).rows;
    return allowed.length||user.role==='admin'?[present(a,allowed,at,now)]:[];
  });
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
  return {at:meta?.at||0,historyDay:meta?.historyDay,spendThrough:meta?.spendThrough,profiles:meta?.profiles||[],partial:meta?.partial,accounts:rows.filter(r=>r.account_id!=='@sync').map(r=>r.data)};
}
async function sync(pool,team,force){
  const db=await pool.connect();
  let locked=false;
  try{
    locked=(await db.query('SELECT pg_try_advisory_lock(810724,hashtext($1)) AS ok',[String(team)])).rows[0].ok;
    const last=await read(db,team);
    const day=stats.today();
    if(!locked||Date.now()-last.at<(force?30000:interval-10000)&&
        last.spendThrough&&stats.today(last.at)===day)return last;
    const [accounts,campaigns]=await Promise.all([
      list(team,'ad-accounts','accounts',day),list(team,'campaigns','campaigns',day)
    ]);
    if(day!==stats.today()||!accounts.length&&last.accounts.length)throw Error('No complete account snapshot');
    let directory,partial=false,historyDay=last.historyDay,history;
    try{
      directory=await inventory(team,day,accounts,campaigns,last,list);
    }catch{
      partial=true;
      console.warn('Account monitor: profile inventory unavailable');
    }
    try{
      history=await spendHistory(team,day,last,list);
      historyDay=day;
    }catch{
      partial=true;
      console.warn('Account monitor: spend history unavailable');
    }
    let closed,spendThrough=last.spendThrough;
    try{
      closed=await closedSpend(team,day,spendThrough);
      spendThrough=daysBefore(day,1);
    }catch{
      partial=true;
      console.warn('Account monitor: daily campaign spend unavailable');
    }
    const profiles=directory?.profiles||last.profiles;
    const at=Date.now(),next=merge(last.accounts,accounts,campaigns,day,at,directory,history,closed);
    await loadActiveAds(next,team,day,at);
    if(day!==stats.today())throw Error('Account snapshot crossed midnight');
    const values=next.map(data=>({id:data.id,data}));
    values.push({id:'@sync',data:{at,profiles,historyDay,spendThrough,partial}});
    await db.query(`INSERT INTO fb_account_monitor(team_id,account_id,data)
      SELECT $1,id,data FROM jsonb_to_recordset($2::jsonb) AS v(id text,data jsonb)
      ON CONFLICT(team_id,account_id) DO UPDATE SET data=EXCLUDED.data
      WHERE fb_account_monitor.data IS DISTINCT FROM EXCLUDED.data`,[team,JSON.stringify(values)]);
    return {at,accounts:next,profiles,historyDay,spendThrough,partial};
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
function canvasRows(data,actor,users,canvas,now,launches=false){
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
  const restricted=canvas.dedicated||actor.role==='assistant';
  const allowed=restricted?linked.filter(u=>actor.role!=='assistant'||u.id===actor.id):
    roster.filter(u=>u.id===owner.id||u.role==='assistant'&&u.workspace_id===owner.id);
  if(!allowed.length||owner.stats_tags?.length===0)return [];
  const result=[];
  const permitted=new Set(allowed.map(u=>u.id));
  const local=u=>u?.id===owner.id||u?.role==='assistant'&&u.workspace_id===owner.id;
  function append(a,member,campaigns){
    const account=present(a,campaigns,data.at,now);
    if(launches){
      for(const c of account.campaigns)c.dailySpend=a.campaignSpend?.[c.id];
    }
    result.push({...account,user:{id:member.id,name:member.display_name,role:member.role}});
  }
  for(const record of data.accounts){
    const a=launches&&record.pastCampaigns?.length
      ?{...record,campaigns:record.campaigns.concat(record.pastCampaigns)}:record;
    let member=resolveOwner(a.ownerId,a.ownerName,roster);
    if(member&&!local(member))continue;
    const profileOwner=resolveOwner(a.profile?.ownerId,a.profile?.ownerName,roster);
    if(member?.id===owner.id&&profileOwner?.role==='assistant'&&local(profileOwner))member=profileOwner;
    const direct=member&&permitted.has(member.id);
    // On a buyer-owned cabinet a dedicated assistant only sees their own
    // tagged campaigns. A different assistant's cabinet is never shared.
    if(!direct&&member?.role==='assistant')continue;
    const tagged=new Set((restricted?allowed:[owner]).flatMap(u=>stats.scope({rows:a.campaigns},u,roster).rows));
    const campaigns=a.campaigns.filter(c=>tagged.has(c)||direct&&!c.buyer);
    if(!direct&&!campaigns.length)continue;
    append(a,direct?member:allowed.find(u=>stats.scope({rows:campaigns},u,roster).rows.length)||owner,campaigns);
  }
  for(const profile of data.profiles||[]){
    if(result.some(a=>!a.missing&&a.profile?.id===profile.id))continue;
    const member=resolveOwner(profile.ownerId,profile.ownerName,roster);
    if(!member||!permitted.has(member.id))continue;
    const added=profile.issuedAt||profile.firstObserved;
    const {inactive}=accountActivity({added,lastSpendAt:profile.lastSpend},now);
    result.push({id:'profile:'+profile.id,profileOnly:true,name:profile.name,
      user:{id:member.id,name:member.display_name,role:member.role},
      profile:{id:profile.id,name:profile.name,expired:profile.expired},added,observed:!profile.issuedAt,
      active:!inactive,inactive,archived:false,
      kind:profile.expired?'gone':'active',campaigns:[]});
  }
  return result;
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
    return canvasRows(data,req.user,users,canvas,Date.now(),req.query.launches==='1');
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
      if(!ids.length)return res.json([]);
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
      res.json({at:data.at,failed,partial:!!data.partial,updating:!!running,accounts:await scoped(data,req)});
    }catch{res.status(502).json({error:'Не удалось загрузить кабинеты TraffBraza.'});}
  });
  return {trigger:()=>trigger(true),start(){
    if(!process.env.TRAFFBRAZA_API_KEY)return;
    trigger();
    setInterval(()=>trigger(),interval).unref();
  }};
}
module.exports={closedSpend,canvasRows,adDiagnostics,loadActiveAds,register,state,merge,visible,delivery,issue};
