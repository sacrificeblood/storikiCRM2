const stats=require('./campaign-stats');
const dayMs=86400000;
const key=value=>String(value||'').replace(/^act_/i,'');
const normalize=value=>String(value||'').trim().toLowerCase().replace(/[\s_.-]+/g,'');
const id=value=>value&&String(value)!=='0'?String(value):'';
// Verified CRM owners in the MM Team Ads Manager. These are owner IDs,
// not profile IDs. Tags must still resolve uniquely in the current CRM.
const knownOwners=new Map([['3816','minon'],['3892','deo'],['3858','puzhuk']]);
function resolveOwner(externalId,name,users){
  if(!id(externalId))return;
  const known=knownOwners.get(String(externalId));
  const matches=users.filter(u=>{
    const tags=stats.aliases(u);
    if(u.stats_tags?.length===0)return false;
    if(known)return u.role==='buyer'&&tags.includes(known);
    return normalize(name)&&[u.display_name,...tags].some(n=>normalize(n)===normalize(name));
  });
  return matches.length===1?matches[0]:undefined;
}

// Join by stable IDs. The ad account response has labels but no profile ID.
// Campaign parents give a direct join. Resolve remaining cabinets with the
// documented profile filter, never by a fuzzy profile name or a display label.
async function profileDates(team,profiles,request){
  const dates=new Map();
  for(let pageNumber=1;pageNumber<=50;pageNumber++){
    const data=await stats.limited(()=>request(team,'metricflow/connect-links/list',{
      status:'connected',pagination:{pageNumber,pageSize:100}
    }));
    // Only retain dates, never link tokens, connection URLs or notes.
    for(const row of data.links||[]){
      const pid=id(row.connectedProfileId),profile=profiles.get(pid);
      if(!profile||row.deletedAt||row.detachedAt||row.synthetic||profile.ownerId!==id(row.userId))continue;
      const time=Date.parse(row.createdAt);
      if(time>0&&time<=Date.now())dates.set(pid,Math.max(time,dates.get(pid)||0));
    }
    if(pageNumber*100>=Number(data.pagination?.totalCount||0))break;
  }
  return dates;
}
async function inventory(team,day,accounts,campaigns,previous,list,request=stats.request){
  const [owners,profiles]=await Promise.all([
    list(team,'users','users',day),list(team,'accounts','profiles',day)
  ]);
  const names=new Map();
  const ids=[...new Set([...owners.map(o=>o.userId),...profiles.map(p=>p.ownerUserId),
    ...accounts.map(a=>a.ownerUserId)].map(Number).filter(n=>Number.isSafeInteger(n)&&n>0))];
  for(let i=0;i<ids.length;i+=100){
    try{
      const data=await stats.limited(()=>request(team,'urm/get-public-users',{ids:ids.slice(i,i+100)}));
      for(const user of data.list||[])if(!user.archived)names.set(String(user.id),user.name);
    }catch{console.warn('Account monitor: owner names unavailable');break;}
  }
  const former=new Map((previous.profiles||[]).map(p=>[p.id,p]));
  const social=new Map();
  for(const row of profiles){
    const pid=id(row.profileId);
    if(!pid)continue;
    const ownerId=id(row.ownerUserId),old=former.get(pid);
    social.set(pid,{id:pid,name:row.name||row.label||pid,ownerId,ownerName:names.get(ownerId)||'',
      expired:!!row.tokenExpired,firstObserved:old?.ownerId===ownerId?old.firstObserved:Date.now(),
      count:Number(row.adAccountCount)||0,day,spend:Number(row.totalSpend)||0,
      lastSpend:(Number(row.totalSpend)>0&&(!old||old.day!==day||Number(row.totalSpend)>old.spend))?Date.now():
        old?.ownerId===ownerId?old.lastSpend:null});
  }
  if(social.size){
    let dates;
    try{dates=await profileDates(team,social,request);}catch{dates=new Map();}
    for(const profile of social.values()){
      const old=former.get(profile.id);
      profile.issuedAt=dates.get(profile.id)||(old?.ownerId===profile.ownerId?old.issuedAt:null);
    }
  }
  const linked=new Map(),counts=new Map();
  function link(account,pid){
    if(!account||!social.has(pid)||linked.has(account))return;
    linked.set(account,pid);counts.set(pid,(counts.get(pid)||0)+1);
  }
  for(const c of campaigns)link(key(c.adAccountId),id(c.parents?.profileId));
  const incomplete=[...social.values()].filter(p=>p.count>(counts.get(p.id)||0));
  for(let i=0;i<incomplete.length;i+=3){
    const batch=incomplete.slice(i,i+3);
    const pages=await Promise.all(batch.map(p=>list(team,'ad-accounts','accounts',day,{profileIds:[p.id]})));
    pages.forEach((rows,n)=>{for(const row of rows)link(key(row.accountId),batch[n].id);});
  }
  const byId=new Map();
  for(const row of accounts){
    const aid=key(row.accountId),profile=social.get(linked.get(aid));
    const ownerId=id(row.ownerUserId)||profile?.ownerId||'';
    // Keep the actual parent. The cabinet owner still determines access;
    // profile ownership must not grant a different buyer this cabinet.
    byId.set(aid,{ownerId,ownerName:names.get(ownerId)||'',profile:profile||null});
  }
  // A campaign can still identify a linked cabinet omitted by the advertiser list.
  for(const [aid,pid] of linked){
    if(byId.has(aid))continue;
    const profile=social.get(pid);
    byId.set(aid,{profile});
  }
  return {byId,profiles:[...social.values()]};
}

// Bootstrap existing accounts and catch up after downtime. Each completed
// day has only a date in the API, so use its end in the same UTC+3 timezone.
async function spendHistory(team,day,previous,list){
  const result=new Map();
  const midnight=Date.parse(day+'T00:00:00+03:00');
  if(previous.historyDay===day)return result;
  for(let offset=1;offset<=5;offset++){
    const date=new Date(Date.parse(day)-offset*dayMs).toISOString().slice(0,10);
    const rows=await list(team,'ad-accounts','accounts',date,{onlyWithSpend:true});
    for(const a of rows){
      const aid=key(a.accountId);
      if(aid&&Number(a.totalSpend)>0&&!result.has(aid))result.set(aid,midnight-(offset-1)*dayMs-1);
    }
    if(previous.historyDay&&date<=previous.historyDay)break;
  }
  return result;
}
function accountActivity(account,now){
  const since=Math.max(account.added||0,account.recentSpend||0,account.lastSpendAt||0);
  return {inactive:!!since&&now-since>5*dayMs,activityAt:since};
}
module.exports={resolveOwner,inventory,spendHistory,accountActivity};
