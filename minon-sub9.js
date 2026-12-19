// One-time preset update. Historical rows and their Dub targets are immutable here.
function updateMinon(settings){
  const options=settings.options??={};
  const defaults=settings.defaults??={};
  const mine=item=>String(item?.buyer||'').trim().toLowerCase()==='minon';
  const buyers=options.buyers??=[];
  const own=buyers.filter(mine);
  const selected=own.find(item=>String(item.sub9)===String(defaults.sub9)&&mine(defaults))
    ||own.find(item=>String(item.sub9)==='7228')||own[0];
  const old=new Set(['7228']);
  if(selected?.sub9)old.add(String(selected.sub9));
  if(mine(defaults)&&defaults.sub9)old.add(String(defaults.sub9));
  const next=own.find(item=>String(item.sub9)==='7238')||selected||{buyer:'minon'};
  next.sub9='7238';
  options.buyers=[next,...buyers.filter(item=>!mine(item)||(!old.has(String(item.sub9))&&String(item.sub9)!=='7238'))];
  if(!defaults.buyer||mine(defaults))Object.assign(defaults,{buyer:next.buyer,sub9:'7238'});
  options.sub9=['7238',...(options.sub9||[]).filter(value=>String(value)!=='7238'&&(!old.has(String(value))||
    options.buyers.some(item=>String(item.sub9)===String(value))||String(defaults.sub9)===String(value)))];
}
async function migrate(pool){
  const db=await pool.connect();
  try{
    await db.query('BEGIN');
    const claim=await db.query("INSERT INTO app_migrations(key) VALUES ('minon-sub9-7238-v1') ON CONFLICT DO NOTHING");
    if(claim.rowCount){
      const result=await db.query(`SELECT e.id,e.data FROM entities e JOIN users u ON e.workspace_id='private:'||u.id
        WHERE e.type='linkBuilder' AND e.data->>'id'='__link_builder_settings__'
        AND u.active AND u.role='buyer' AND (lower(trim(u.display_name))='minon'
        OR (lower(u.display_name) LIKE '%minon%' AND EXISTS(SELECT 1 FROM crm_canvases c WHERE c.id='main' AND c.owner_id=u.id)))
        FOR UPDATE OF e`);
      for(const {id,data} of result.rows){
        updateMinon(data.settings??={});
        await db.query('UPDATE entities SET data=$1,updated_at=now() WHERE id=$2',[data,id]);
      }
      console.log('Minon sub9 preset updates:',result.rowCount);
      if(!result.rowCount){await db.query('ROLLBACK');return;}
    }
    await db.query('COMMIT');
  }catch(error){await db.query('ROLLBACK');throw error;}
  finally{db.release();}
}
module.exports={migrate,updateMinon};
