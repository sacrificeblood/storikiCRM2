const { Pool } = require('pg');

if(!process.env.DATABASE_URL){
  console.error('DATABASE_URL is not set. Create a free Postgres database (Neon, Supabase, etc.) and put its connection string in .env');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false }
});

async function initSchema(){
  await pool.query(`CREATE TABLE IF NOT EXISTS fb_account_monitor (
    team_id TEXT NOT NULL, account_id TEXT NOT NULL, data JSONB NOT NULL,
    PRIMARY KEY (team_id,account_id)
  )`);
  // Every fanpage, creative, link, account, campaign, geo, etc. is its own row here.
  // Saving one entity is a single UPDATE on a single row — it can never collide with,
  // race against, or overwrite a save of a DIFFERENT entity, unlike the old single-blob design.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS entities (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      data JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_entities_type ON entities (type);`);
  await pool.query(`ALTER TABLE entities ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT 'main';`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_entities_workspace ON entities (workspace_id);`);

  await pool.query(`CREATE TABLE IF NOT EXISTS short_domains (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, domain TEXT NOT NULL UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_short_domains_workspace ON short_domains (workspace_id)`);
  await pool.query(`CREATE TABLE IF NOT EXISTS short_links (id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, domain_id TEXT NOT NULL REFERENCES short_domains(id) ON DELETE CASCADE, slug TEXT NOT NULL, target_url TEXT NOT NULL, click_count BIGINT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(domain_id,slug))`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_short_links_workspace ON short_links (workspace_id,created_at DESC)`);

  // Deleted items live here for the "История" (trash/restore) feature.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS trash (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      data JSONB NOT NULL,
      label TEXT,
      deleted_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_trash_deleted_at ON trash (deleted_at DESC);`);
  await pool.query(`ALTER TABLE trash ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT 'main';`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_trash_workspace ON trash (workspace_id);`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','buyer','assistant')),
      workspace_id TEXT,
      permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
      password_hash TEXT NOT NULL,
      active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '{}'::jsonb;`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS stats_columns TEXT[];`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS stats_tags TEXT[];`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS graph_x INTEGER;`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS graph_y INTEGER;`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_username TEXT;`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_users_workspace ON users (workspace_id);`);
  await pool.query(`CREATE TABLE IF NOT EXISTS crm_canvases (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());`);
  await pool.query(`ALTER TABLE crm_canvases ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;`);
  await pool.query(`ALTER TABLE crm_canvases ADD COLUMN IF NOT EXISTS graph_x INTEGER;`);
  await pool.query(`ALTER TABLE crm_canvases ADD COLUMN IF NOT EXISTS graph_y INTEGER;`);
  await pool.query(`CREATE TABLE IF NOT EXISTS canvas_access (canvas_id TEXT NOT NULL REFERENCES crm_canvases(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(canvas_id,user_id));`);
  await pool.query(`INSERT INTO crm_canvases (id,owner_id,name) SELECT id,id,'Основная CRM' FROM users WHERE role='buyer' ON CONFLICT DO NOTHING;`);
  await pool.query(`INSERT INTO crm_canvases (id,owner_id,name) SELECT 'main',id,'CRM админа' FROM users WHERE role='admin' ORDER BY created_at LIMIT 1 ON CONFLICT DO NOTHING;`);
  // Access is granted explicitly. Never restore revoked grants on restart.
  await pool.query(`ALTER TABLE crm_canvases ADD COLUMN IF NOT EXISTS dedicated BOOLEAN NOT NULL DEFAULT false`);
  await pool.query(`CREATE TABLE IF NOT EXISTS app_migrations (key TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now());`);
  // Reporting-only hierarchy. Bind the two existing buyers once by ID so a
  // future user with a recycled display name cannot inherit the grant.
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS stats_lead_id TEXT REFERENCES users(id) ON DELETE SET NULL');
  await pool.query(`
    WITH pair AS (
      SELECT tl.id AS lead_id,b.id AS buyer_id
      FROM users tl CROSS JOIN users b
      WHERE tl.active AND tl.role='buyer' AND lower(trim(tl.display_name))='minon'
        AND b.active AND b.role='buyer' AND lower(trim(b.display_name))='puzhuk'
    ), claimed AS (
      INSERT INTO app_migrations(key)
      SELECT 'stats-lead-minon-puzhuk-v1' WHERE (SELECT count(*) FROM pair)=1
      ON CONFLICT DO NOTHING RETURNING key
    )
    UPDATE users SET stats_lead_id=pair.lead_id FROM pair CROSS JOIN claimed
    WHERE users.id=pair.buyer_id AND users.stats_lead_id IS NULL
  `);
  // One-time ownership transfer requested by the administrator. The canvas id and
  // all entities stay unchanged; only its owner changes, so no CRM data is lost.
  await pool.query(`
    WITH buyer AS (
      SELECT users.id FROM users
      JOIN crm_canvases ON crm_canvases.id='main'
      WHERE users.role='buyer' AND users.active=true AND lower(users.display_name)=lower('minon')
      ORDER BY users.created_at LIMIT 1
    ), claimed AS (
      INSERT INTO app_migrations (key)
      SELECT 'transfer-main-canvas-to-minon-v1' FROM buyer
      ON CONFLICT DO NOTHING RETURNING key
    )
    UPDATE crm_canvases SET owner_id=buyer.id
    FROM buyer, claimed
    WHERE crm_canvases.id='main'
  `);
  // Retry the requested transfer for accounts whose display name contains a
  // decorative prefix/suffix around "minon". The earlier exact-name migration
  // intentionally did nothing for such accounts.
  await pool.query(`
    WITH buyer AS (
      SELECT users.id FROM users
      JOIN crm_canvases ON crm_canvases.id='main'
      WHERE users.role='buyer' AND users.active=true AND lower(users.display_name) LIKE '%minon%'
      ORDER BY users.created_at LIMIT 1
    ), claimed AS (
      INSERT INTO app_migrations (key)
      SELECT 'transfer-main-canvas-to-minon-v2' FROM buyer
      ON CONFLICT DO NOTHING RETURNING key
    )
    UPDATE crm_canvases SET owner_id=buyer.id
    FROM buyer, claimed
    WHERE crm_canvases.id='main'
  `);
  // Only provision a separate canvas for a unique, verified existing assignment.
  // Do not move old content or re-grant access after an admin revokes it.
  for(const [assistant,buyer,label] of [['stork','deo.lanos','stork'],['seva','minon','Jimmy']]){
    await pool.query(`
      WITH matched AS (
        SELECT a.id AS assistant_id,b.id AS buyer_id,a.display_name
        FROM users a JOIN users b ON a.workspace_id=b.id
        WHERE a.active AND a.role='assistant' AND lower(trim(a.display_name))=$1
          AND b.active AND b.role='buyer' AND lower(trim(b.display_name))=$2
      ), claimed AS (
        INSERT INTO app_migrations(key)
        SELECT $3 WHERE (SELECT count(*) FROM matched)=1
        ON CONFLICT DO NOTHING RETURNING key
      ), created AS (
        INSERT INTO crm_canvases(id,owner_id,name,dedicated)
        SELECT $4,buyer_id,'CRM · '||$5::text,true FROM matched CROSS JOIN claimed
        RETURNING id
      )
      INSERT INTO canvas_access(canvas_id,user_id)
      SELECT created.id,matched.assistant_id FROM created CROSS JOIN matched
    `,[assistant,buyer,'assistant-canvas-v1-'+assistant,require('node:crypto').randomUUID(),label]);
  }
  // Texts and link-builder presets used to belong to a shared canvas. Claim
  // those legacy rows for the canvas owner before exposing per-login data.
  // A namespaced physical ID also allows every login to have its own settings row.
  await pool.query(`
    INSERT INTO entities (id,type,data,workspace_id,created_at,updated_at)
    SELECT 'private:'||c.owner_id||':'||e.type||':'||COALESCE(e.data->>'id',e.id),
           e.type,e.data,'private:'||c.owner_id,e.created_at,e.updated_at
    FROM entities e JOIN crm_canvases c ON c.id=e.workspace_id
    WHERE e.type IN ('linkBuilder','creativeTextDoc')
      AND NOT (e.type='linkBuilder' AND e.data->>'id'='__link_builder_settings__')
    ON CONFLICT (id) DO NOTHING
  `);
  await pool.query(`
    DELETE FROM entities e USING crm_canvases c
    WHERE e.workspace_id=c.id AND e.type IN ('linkBuilder','creativeTextDoc')
      AND NOT (e.type='linkBuilder' AND e.data->>'id'='__link_builder_settings__')
  `);
  const legacySettings=await pool.query(`SELECT e.id,e.data,c.owner_id
    FROM entities e JOIN crm_canvases c ON c.id=e.workspace_id
    WHERE e.type='linkBuilder' AND e.data->>'id'='__link_builder_settings__'
    ORDER BY e.updated_at DESC`);
  const settingsByOwner=new Map();
  for(const row of legacySettings.rows){
    if(!settingsByOwner.has(row.owner_id))settingsByOwner.set(row.owner_id,[]);
    settingsByOwner.get(row.owner_id).push(row);
  }
  for(const [ownerId,rows] of settingsByOwner){
    const privateId=`private:${ownerId}:linkBuilder:__link_builder_settings__`;
    const existing=await pool.query('SELECT data FROM entities WHERE id=$1',[privateId]);
    const source=[...(existing.rows[0]?[existing.rows[0].data]:[]),...rows.map(row=>row.data)];
    const merged=structuredClone(source[0]);
    merged.settings=merged.settings||{};
    merged.settings.options=merged.settings.options||{};
    for(const kind of ['domains','buyers','sub9','pixels','bundles']){
      const seen=new Set(),values=[];
      for(const item of source.flatMap(data=>data.settings?.options?.[kind]||[])){
        const key=JSON.stringify(item).toLowerCase();
        if(seen.has(key))continue;
        seen.add(key);values.push(item);
      }
      merged.settings.options[kind]=values;
    }
    merged.settings.manualDubLinks=[...new Map(source.flatMap(data=>data.settings?.manualDubLinks||[]).map(item=>[item.id,item])).values()];
    await pool.query(`INSERT INTO entities (id,type,data,workspace_id,updated_at)
      VALUES ($1,'linkBuilder',$2,$3,now())
      ON CONFLICT (id) DO UPDATE SET data=$2,updated_at=now()`,
      [privateId,JSON.stringify(merged),'private:'+ownerId]);
    await pool.query('DELETE FROM entities WHERE id=ANY($1)',[rows.map(row=>row.id)]);
  }
  await require('./minon-sub9').migrate(pool);
  await pool.query(`UPDATE short_domains d SET workspace_id='private:'||c.owner_id FROM crm_canvases c WHERE d.workspace_id=c.id`);
  await pool.query(`UPDATE short_links l SET workspace_id='private:'||c.owner_id FROM crm_canvases c WHERE l.workspace_id=c.id`);
  await pool.query(`CREATE TABLE IF NOT EXISTS creative_text_archive (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, data JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at TIMESTAMPTZ
  )`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_creative_text_archive_owner ON creative_text_archive (owner_id,created_at DESC)`);
  await pool.query(`
    INSERT INTO creative_text_archive (id,owner_id,data,created_at,updated_at)
    SELECT e.id,substring(e.workspace_id from 9),e.data,e.created_at,e.updated_at
    FROM entities e WHERE e.type='creativeTextDoc' AND e.workspace_id LIKE 'private:%'
    ON CONFLICT (id) DO NOTHING
  `);
  await require('./transfer-stork').migrate(pool);
  await require('./creative-texts').correctJimmy(pool);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions (user_id);`);

  // Legacy single-blob storage — kept only so the one-time migration endpoint can read
  // whatever the old version last saved. Nothing new is written here going forward.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS board_state (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_by TEXT
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS activity_log (
      id SERIAL PRIMARY KEY,
      user_email TEXT NOT NULL,
      action TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`ALTER TABLE activity_log ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT 'main';`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_activity_workspace ON activity_log (workspace_id, created_at DESC);`);

  // A durable idempotency guard for Telegram. Browser saves can be retried or overlap,
  // but one task event must result in one chat message.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS task_notification_log (
      task_id TEXT NOT NULL,
      event_key TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (task_id, event_key)
    );
  `);
}

module.exports = { pool, initSchema };
