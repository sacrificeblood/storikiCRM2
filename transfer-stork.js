// Confirmed files only. Keep logical document/variation IDs and both original timestamps.
exports.migrate=async pool=>{
  const client=await pool.connect();
  let committed=false;
  try{
    await client.query('BEGIN');
    const claim=await client.query("INSERT INTO app_migrations(key) VALUES ('stork-files-20261221') ON CONFLICT DO NOTHING RETURNING key");
    if(!claim.rowCount)return;
    const users=await client.query(`
      SELECT m.id AS source,s.id AS target FROM users m CROSS JOIN users s
      JOIN users b ON b.id=s.workspace_id
      WHERE m.active AND m.role='buyer' AND lower(trim(m.display_name))='minon'
        AND s.active AND s.role='assistant' AND lower(trim(s.display_name))='stork'
        AND b.active AND b.role='buyer' AND lower(trim(b.display_name))='deo.lanos'
        AND EXISTS(SELECT 1 FROM canvas_access a JOIN crm_canvases c ON c.id=a.canvas_id
          WHERE a.user_id=s.id AND c.owner_id=b.id AND c.dedicated)
      FOR UPDATE OF m,s,b`);
    if(users.rowCount!==1)return;
    const {source,target}=users.rows[0];
    const titles=['truck','fuck','krovat','myzhik'];
    const files=await client.query(`
      SELECT e.id,e.data->>'title' AS title,e.data->>'id' AS uuid
      FROM entities e JOIN creative_text_archive a ON a.id=e.id
      WHERE e.workspace_id='private:'||$1 AND e.type='creativeTextDoc'
        AND a.owner_id=$1 AND a.deleted_at IS NULL AND a.data=e.data
        AND e.data->>'title'=ANY($2::text[])
        AND e.id=e.workspace_id||':creativeTextDoc:'||(e.data->>'id')
        AND jsonb_array_length(e.data->'variations')=3
        AND CASE WHEN e.data->>'createdAt' ~ '^[0-9]{13}$'
          THEN (to_timestamp((e.data->>'createdAt')::bigint/1000.0) AT TIME ZONE 'Europe/Kyiv')::date=DATE '2026-12-21'
          ELSE false END
      FOR UPDATE OF e,a`,[source,titles]);
    if(files.rowCount!==4||new Set(files.rows.map(f=>f.title)).size!==4)return;
    for(const file of files.rows){
      const workspace='private:'+target;
      const id=workspace+':creativeTextDoc:'+file.uuid;
      await client.query('UPDATE entities SET workspace_id=$1,id=$2 WHERE id=$3',[workspace,id,file.id]);
      await client.query('UPDATE creative_text_archive SET owner_id=$1,id=$2 WHERE id=$3',[target,id,file.id]);
      await client.query("INSERT INTO app_migrations(key) VALUES ('transferred:'||$1)",[file.id]);
    }
    await client.query('COMMIT');
    committed=true;
  }catch(error){
    console.error('Stork transfer rolled back',error.code);
  }finally{
    try{if(!committed)await client.query('ROLLBACK');}finally{client.release();}
  }
};
