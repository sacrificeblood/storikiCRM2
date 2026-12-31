// The buyer owns the shared workspace. Archive owner_id is the original author,
// independent of the storage key and of whoever edits a document later.
function scope(req){
  if(req.user.role==='assistant'&&req.assignedBuyer&&req.canvasId&&!req.canvasId.startsWith('unassigned:'))
    return 'private:'+req.assignedBuyer;
  return 'private:'+req.user.id;
}
function author(name,role){
  if(role==='assistant'){
    const nick=name?.trim().toLowerCase();
    if(nick==='seva')return 'Джимми (seva)';
    if(nick==='stork')return 'Лансер Сторк (stork)';
  }
  return name;
}
function metadata(req,row){
  return {author:author(row.author,row.role),version:row.version,scope:row.workspace_id,
    canDelete:req.user.role!=='assistant'||row.owner_id===req.user.id};
}

// New files always use the verified buyer scope. A legacy personal file stays at
// its old URL. Never follow a stale browser tab into a different buyer's team.
function writableScope(req){
  const requested=req.get('X-Text-Scope');
  if(requested===scope(req))return requested;
  if(requested==='private:'+req.user.id&&req.get('X-Text-Version'))return requested;
  return null;
}

async function write(pool,req,res,data,logActivity){
  const workspace=writableScope(req);
  const version=req.get('X-Text-Version');
  const removing=req.method==='DELETE';
  const id=req.params.id;
  const conflict=()=>res.status(409).json({error:'Файл или доступ изменился. Скопируй свои правки и обнови страницу.'});
  if(!workspace||removing&&!version)return conflict();
  if(!removing&&(data.id!==id||!Array.isArray(data.variations)))
    return res.status(400).json({error:'Проверь файл и вариации.'});
  const physical=workspace+':creativeTextDoc:'+id;
  const actor=req.user.id;
  let result;
  if(removing){
    result=await pool.query(`
      WITH removed AS (
        DELETE FROM entities e USING creative_text_archive a
        WHERE e.id=$1 AND e.workspace_id=$2 AND e.type='creativeTextDoc'
          AND a.id=e.id AND ($3::boolean OR a.owner_id=$4)
          AND extract(epoch from e.updated_at)::text=$5
        RETURNING e.id,e.data
      )
      UPDATE creative_text_archive a SET deleted_at=now()
      FROM removed r WHERE a.id=r.id RETURNING r.data->>'title' AS title`,
      [physical,workspace,req.user.role!=='assistant',actor,version]);
  }else{
    const save=version?`
      UPDATE entities SET data=$3,updated_at=greatest(clock_timestamp(),updated_at+interval '1 microsecond')
      WHERE id=$1 AND workspace_id=$2 AND type='creativeTextDoc'
        AND extract(epoch from updated_at)::text=$5
      RETURNING id,data,updated_at`:`
      INSERT INTO entities(id,workspace_id,type,data,updated_at)
      SELECT $1,$2,'creativeTextDoc',$3::jsonb,clock_timestamp()
      WHERE NOT EXISTS (SELECT 1 FROM creative_text_archive WHERE id=$1)
        AND NOT EXISTS (SELECT 1 FROM app_migrations WHERE key='transferred:'||$1)
      ON CONFLICT DO NOTHING RETURNING id,data,updated_at`;
    const args=[physical,workspace,JSON.stringify(data),actor];
    if(version)args.push(version);
    result=await pool.query(`
      WITH saved AS (${save}), archived AS (
        INSERT INTO creative_text_archive(id,owner_id,data,updated_at)
        SELECT id,$4,data,updated_at FROM saved
        ON CONFLICT(id) DO UPDATE SET data=EXCLUDED.data,updated_at=EXCLUDED.updated_at,deleted_at=NULL
        RETURNING id,owner_id
      )
      SELECT extract(epoch from s.updated_at)::text AS version,a.owner_id,
             u.display_name AS author,u.role,$2::text AS workspace_id
      FROM saved s JOIN archived a USING(id) LEFT JOIN users u ON u.id=a.owner_id`,args);
  }
  if(!result.rowCount)return conflict();
  const action=removing?'Удалил':version?'Изменил':'Создал';
  const title=String(removing?result.rows[0].title:data.title).slice(0,180);
  logActivity(req.user,action+' текст «'+title+'» · '+id,workspace);
  return res.json({ok:true,...(!removing&&{text:metadata(req,result.rows[0])})});
}

// Only correct the three confirmed files. Preserve physical IDs, timestamps,
// variation contents, short links and the buyer's control of the workspace.
async function correctJimmy(pool){
  await pool.query(`
    WITH pair AS (
      SELECT b.id AS buyer,s.id AS assistant
      FROM users b JOIN users s ON s.workspace_id=b.id
      WHERE b.active AND b.role='buyer' AND lower(trim(b.display_name))='minon'
        AND s.active AND s.role='assistant' AND lower(trim(s.display_name))='seva'
    ), candidates AS (
      SELECT a.id,p.assistant,count(*) OVER (PARTITION BY a.data->>'title') AS matches
      FROM pair p JOIN creative_text_archive a ON a.owner_id=p.buyer
      JOIN entities e ON e.id=a.id AND e.workspace_id='private:'||p.buyer AND e.type='creativeTextDoc'
      WHERE a.deleted_at IS NULL AND (SELECT count(*) FROM pair)=1
        AND a.data->>'title' IN ('ubili','kredit','friend')
        AND CASE WHEN a.data->>'createdAt' ~ '^[0-9]{13}$'
          THEN (to_timestamp((a.data->>'createdAt')::bigint/1000.0) AT TIME ZONE 'Europe/Kyiv')::date=DATE '2026-12-31'
          ELSE false END
    ), claimed AS (
      INSERT INTO app_migrations(key)
      SELECT 'jimmy-author-20261231' WHERE (SELECT count(*) FROM candidates WHERE matches=1)=3
      ON CONFLICT DO NOTHING RETURNING key
    )
    UPDATE creative_text_archive a SET owner_id=c.assistant
    FROM candidates c CROSS JOIN claimed
    WHERE a.id=c.id`);
}
module.exports={scope,author,metadata,write,correctJimmy,writableScope};
