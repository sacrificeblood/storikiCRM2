const {createHash}=require('node:crypto');
const hash=s=>createHash('sha256').update(s).digest('hex');
const fingerprint='e6d1720c7030d7f1a7bea0dc960aa1c2fa84ebcf35d2c6169e9ef723d90934a2';
function equivalent(a,b){
  const key=value=>{
    const url=new URL(value);
    url.searchParams.sort();
    return url.href;
  };
  return key(a)===key(b);
}
function candidates(records){
  const groups=[];
  for(const {id,workspace_id,data} of records){
    if(!/^\d{4}$/.test(data.code)||!Array.isArray(data.rows))continue;
    const jobs=[];
    for(const [index,r] of data.rows.entries()){
      if(r.platform!=='SkakApp'||!r.dubUrl||!r.dubTarget||!['NL','DE','SI'].includes(r.geo))continue;
      const t=new URL(r.dubTarget),short=new URL(r.dubUrl);
      if(short.hostname!=='coinstrike.link'||t.protocol!=='https:'||hash([t.hostname,r.pixel,data.name,r.buyer].join('|'))!==fingerprint)continue;
      if(t.searchParams.get('fbp')!==String(r.pixel)||t.searchParams.get('sub1')!=='{{campaign.name}}'||!/^\d{4}-\d\d-\d\d$/.test(r.date))continue;
      const name=[r.geo,'CBO'+data.code,data.name,r.geo.toLowerCase(),r.buyer,r.assistantTag,r.date].filter(Boolean).join('_');
      if(!/^[a-zA-Z0-9_-]+$/.test(name))continue;
      const target=r.dubTarget.replace('sub1={{campaign.name}}','sub1='+name);
      if(target===r.dubTarget)continue;
      const external='crm-'+hash(JSON.stringify([workspace_id,data.dubDomain||process.env.DUB_DOMAIN||undefined,t.href,r.id])).slice(0,32);
      jobs.push({id,index,r,target,external});
    }
    if(jobs.length===3&&new Set(jobs.map(j=>j.r.geo)).size===3)groups.push(jobs);
  }
  return groups;
}
async function run(pool,dub){
  const key='dub-sub1-batch-e6d1720c-v1';
  if((await pool.query('SELECT key FROM app_migrations WHERE key=$1',[key])).rowCount)return 'verified';
  const groups=candidates((await pool.query("SELECT id,workspace_id,data FROM entities WHERE type='linkBuilder' AND data->>'name'=$1",['devochka'])).rows);
  if(groups.length!==1)return groups.length?'ambiguous':'no-match';
  const jobs=groups[0];
  async function read(job){
    const short=new URL(job.r.dubUrl);const response=await dub('links/info?domain='+short.hostname+'&key='+encodeURIComponent(short.pathname.slice(1)));
    if(!response.ok)throw Error('lookup-'+response.status);
    const link=await response.json();
    if(!link.id||link.externalId!==job.external||link.shortLink!==job.r.dubUrl)throw Error('mismatch');
    return link;
  }
  for(const job of jobs){
    const link=await read(job);
    if(!equivalent(link.url,job.target)&&!equivalent(link.url,job.r.dubTarget))return 'manual-change';
  }
  for(const job of jobs){
    const link=await read(job);
    if(equivalent(link.url,job.target))continue;
    if(!equivalent(link.url,job.r.dubTarget))return 'conflict';
    const response=await dub('links/'+encodeURIComponent(link.id),{method:'PATCH',body:JSON.stringify({url:job.target})});
    if(!response.ok)return 'update-'+response.status;
  }
  for(const job of jobs)if(!equivalent((await read(job)).url,job.target))return 'verify-failed';
  const db=await pool.connect();
  try{
    await db.query('BEGIN');
    for(const {id,index,r,target} of jobs){
      const result=await db.query(`UPDATE entities SET data=jsonb_set(data,$1::text[],to_jsonb($2::text)),updated_at=now()
        WHERE id=$3 AND data#>$4::text[]=$5::jsonb`,[['rows',String(index),'dubTarget'],target,id,['rows',String(index)],JSON.stringify(r)]);
      if(result.rowCount!==1)throw Error('row-changed');
    }
    await db.query('INSERT INTO app_migrations(key) VALUES ($1)',[key]);
    await db.query('COMMIT');
    return 'verified';
  }catch(error){await db.query('ROLLBACK');throw error;}
  finally{db.release();}
}
module.exports={run,candidates,equivalent};
