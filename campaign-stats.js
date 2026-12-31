const tb=require('./traffbraza');
const timezone='Africa/Dar_es_Salaam';
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:timezone}).format(new Date());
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
  const text=String(value||'');
  // Prefer the repeated GEO for legacy names with underscores in the creative.
  const m=text.match(/(?:^|[^a-z0-9])(([a-z0-9]{2,12})_CBO\d+_(.+?)_\2_([^_\s]+)(?:_([^_\s]+))?_\d{4}(?:-\d\d-\d\d)?)(?![\d-])/i)
    ||text.match(/(?:^|[^a-z0-9])(([a-z0-9]{2,12})_CBO\d+_(.+?)_[a-z]{2}_([^_\s]+)(?:_([^_\s]+))?_\d{4}(?:-\d\d-\d\d)?)(?![\d-])/i);
  if(!m)return null;
  const [,sub1,geo,creative,buyer,assistant='']=m;
  return {sub1,creative,geo:geo.toUpperCase(),buyer:buyer.toLowerCase(),assistant:assistant.toLowerCase()};
}
function aggregate(events,campaigns){
  const rows=new Map(),seen=new Set();
  let unmatchedFB=0,unmatchedTracker=0;
  function get(name){
    const parsed=parse(name);
    if(!parsed)return;
    const id=parsed.sub1.toLowerCase();
    if(!rows.has(id))rows.set(id,{...parsed,fbClicks:0,impressions:0,uniqueClicks:0,clicks:0,installs:0,deposits:0,regs:0,revenue:0,spend:0,count:0,tracked:false});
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
    row.clicks+=n('clicks');row.installs+=n('leads');row.deposits+=n('sales');row.regs+=n('regs');row.revenue+=n('revenue');
  }
  for(const c of campaigns){
    if(!Number.isFinite(Number(c.spend))||Number(c.spend)<=0)continue;
    const id=c.adAccountId+':'+c.campaignId;
    if(c.campaignId&&seen.has(id))continue;
    seen.add(id);
    const row=get(c.name);
    if(!row){unmatchedFB++;continue;}
    const clicks=c.clicks!=null?Number(c.clicks):c.cpc>0?Math.round(c.spend/c.cpc):0;
    row.fbClicks+=clicks;
    row.impressions+=c.impressions!=null?Number(c.impressions):c.ctr>0?Math.round(100*clicks/c.ctr):0;
    row.spend+=Number(c.spend||0);row.count++;
  }
  return {rows:[...rows.values()].filter(r=>r.spend>0).sort((a,b)=>b.spend-a.spend),unmatchedFB,unmatchedTracker};
}
async function pages(fn,team,from,to){
  const list=[],isFB=fn===facebook;
  for(let page=1;page<=200;page++){
    const data=await fn(team,from,to,isFB?page:list.length,100);
    const chunk=(isFB?data.campaigns:data.rows)||[];
    const total=isFB?data.pagination?.totalCount:data.totalRows;
    list.push(...chunk);
    if(total>0?list.length>=total:chunk.length<100)return list;
    if(!chunk.length)break;
  }
  throw Error('Неполный ответ. Сократи период.');
}
const cache=new Map();
async function report(team,from,to){
  const key=[team,from,to].join('/');
  for(const [k,v] of cache)if(v.until<Date.now())cache.delete(k);
  if(!cache.has(key)){
    if(cache.size>=16)throw Error('Много запросов. Повтори через минуту.');
    const job=Promise.all([tracker,facebook].map(fn=>pages(fn,team,from,to))).then(lists=>aggregate(...lists));
    cache.set(key,{job,until:Date.now()+60000});
    job.catch(()=>cache.delete(key));
  }
  return cache.get(key).job;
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
  return {rows:report.rows.filter(r=>owns(owner,r.buyer)&&(me.role==='buyer'||owns(me,r.assistant)))};
}
function teamBreakdown({rows}){
  const groups=new Map();
  for(const r of rows){
    const key=JSON.stringify([r.buyer,r.assistant,r.geo,r.creative]);
    if(!groups.has(key))groups.set(key,{buyer:r.buyer,assistant:r.assistant,creative:r.creative,geo:r.geo,tracked:false});
    const group=groups.get(key);
    group.tracked ||= r.tracked;
    for(const k of ['spend','revenue','deposits','installs','regs','count','clicks','fbClicks','impressions','uniqueClicks'])
      group[k]=group[k]===null||r[k]===null?null:(group[k]||0)+r[k];
  }
  return {rows:[...groups.values()]};
}
function register(app,pool){
  const users=async()=> (await pool.query("SELECT id,display_name,role,workspace_id,stats_tags FROM users WHERE active AND role!='admin' ORDER BY display_name")).rows;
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
    if(!valid(from)||!valid(to)||from>to||to>today()||Date.parse(to)-Date.parse(from)>90*86400000)return res.status(400).json({error:'Выбери период до 91 дня без будущих дат.'});
    try{
      const info=await tb.connection();
      if(info.team?.trim().toLowerCase()!=='mm team')throw Error('MM Team недоступна');
      const data=await report(info.teamId,from,to);
      res.set('Cache-Control','no-store').json(teamView?teamBreakdown(data):scope(data,req.user,await users()));
    }catch(e){res.status(502).json({error:/^(Трекер|Facebook|MM Team|Неполный|Много)/.test(e.message)?e.message:'Не удалось загрузить отчёт TraffBraza. Повтори запрос.'});}
  });
}
module.exports={teamBreakdown,register,parse,aggregate,scope,report,today};
