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
async function verify(info){
  if(info.team?.toLowerCase()!=='mm team')return;
  const to=today(),from=new Date(Date.parse(to)-6*86400000).toISOString().slice(0,10);
  await Promise.all([tracker,facebook].map(async fn=>{
    try{
      const r=await fn(info.teamId,from,to,fn===tracker?0:1,100);
      const names=r.rows?.map(x=>x.groups?.[0]?.value)||r.campaigns?.map(x=>x.name)||[];
      console.log('Stats check '+fn.name+' count='+names.length+' cbo='+names.filter(x=>/_CBO\d+/i.test(x)).length+' fields='+Object.keys(r.rows?.[0]?.metrics||{}).join(',').slice(0,460));
    }catch(e){console.log('Stats check '+fn.name+' '+e.message);}
  }));
}
module.exports={verify};
