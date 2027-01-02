const {test}=require('node:test'),assert=require('node:assert/strict');
const {aggregate,scope,reportScope,parse}=require('../campaign-stats');
const name='NL_CBO1234_my_story_nl_deo_lance_2026-12-31';
test('Spend is added once per campaign while tracker totals remain unchanged',()=>{
 const ad={name,campaignId:'1',spend:25};
 const data=aggregate([{groups:[{value:name}],metrics:{revenue:{today:80},leads:{today:4},ucCampaign:{today:12},sales:{today:3}}}],[ad,ad,{...ad,name:name+' copy',campaignId:'2',spend:15}]);
 assert.equal(data.rows.length,1);
 const r=data.rows[0];assert.equal(r.spend,40);assert.equal(r.count,2);assert.equal(r.revenue,80);assert.equal(r.installs,12);assert.equal(r.deposits,3);
});
test('Buyer and assistant see exact assigned tags, never a substring',()=>{
 const buyer={role:'buyer',id:'1',display_name:'Deolanos'},assistant={role:'assistant',id:'2',display_name:'stork',workspace_id:'1'};
 const users=[buyer,assistant],report={rows:[name,name.replace('_lance',''),name.replace('_deo','_deox'),name.replace('_lance','_jim')].map(parse)};
 assert.equal(scope(report,buyer,users).rows.length,3);
 assert.equal(scope(report,assistant,users).rows.length,1);
 assistant.stats_tags=[];assert.equal(scope(report,assistant,users).rows.length,0);
});
test('Only paid FB campaigns count, while tracker revenue remains independent of spend',()=>{
 const ad={name,campaignId:'a',spend:0};
 const event={groups:[{value:name}],metrics:{revenue:{today:80}}};
 assert.deepEqual(aggregate([],[ad,{...ad,spend:-5}]).rows,[]);
 const [late]=aggregate([event],[ad,{...ad,spend:-5}]).rows;
 assert.deepEqual([late.revenue,late.count,late.spend,late.accounts],[80,0,0,[]]);
 const result=aggregate([],[ad,{...ad,spend:10},{...ad,campaignId:'b'}]);
 assert.equal(result.rows.length,1);
 assert.equal(result.rows[0].count,1);
 assert.equal(result.rows[0].spend,10);
});
test('Tracker clicks accumulate per sub1 independently of Facebook campaign count',()=>{
 const event=clicks=>({groups:[{value:name}],metrics:{clicks:{today:clicks}}});
 const {rows}=aggregate([event('15'),event(5)],[{name,spend:30},{name,spend:20}]);
 assert.equal(rows[0].clicks,20);
});
test('Deo Lanos buyer aliases match tracker and FB by exact deo tag',()=>{
 const data=aggregate([{groups:[{value:name}],metrics:{sales:{today:2}}}],[{name,spend:15},{name:name.replace('_deo_', '_minon_'),spend:55}]);
 for(const display_name of ['Део Ланос','DEO_LANOS','Deo-Lanos','deo']){
   const buyer={id:'buyer',role:'buyer',display_name};
   const {rows}=scope(data,buyer,[buyer]);
   assert.equal(rows.length,1);
   assert.equal(rows[0].deposits,2);
   assert.equal(rows[0].spend,15);
   buyer.stats_tags=[];
   assert.equal(scope(data,buyer,[buyer]).rows.length,0);
 }
});
test('Team totals combine creatives without publishing sub1',()=>{
 const {teamBreakdown}=require('../campaign-stats');
 const result=teamBreakdown(aggregate([],[{name,spend:10},{name:name.replace('1234','1235'),spend:20}]));
 assert.equal(result.rows.length,1);
 assert.equal(result.rows[0].spend,30);
 assert.equal(result.rows[0].count,2);
 assert.equal('sub1' in result.rows[0],false);
});
test('Team breakdown retains creative names and splits GEO without sales',()=>{
 const {teamBreakdown}=require('../campaign-stats');
 const {rows}=teamBreakdown(aggregate([{groups:[{value:name}],metrics:{sales:{today:9},depts:{today:2}}}],
 [name,name.replace('my_story','second'),name.replace('NL','DE').replace('_nl_', '_de_')].map(name=>({name,spend:5}))));
 assert.deepEqual(rows.map(r=>[r.creative,r.geo]),[['my_story','NL'],['second','NL'],['my_story','DE']]);
 assert.equal(rows[0].deposits,9);
 assert.equal('sales' in rows[0],false);
});
test('Prefix determines GEO even with a different country after the creative',()=>{
 for(const geo of ['INTL','BR']){
  const id=geo+'_CBO2938_car_br_deo_2026';
  assert.deepEqual(parse(id),{sub1:id,creative:'car',geo,buyer:'deo',assistant:''});
  assert.equal(parse(id.replace('br_deo','br_deo_lance')+'-12-30').assistant,'lance');
 }
});
test('Sales, unique clicks and FB counters remain separate across campaigns',()=>{
 const event={groups:[{value:name}],metrics:{sales:{today:4},depts:{today:8},ucCampaign:{today:50},clicks:{today:200}}};
 const {rows}=aggregate([event],[{name,spend:40,clicks:'20',impressions:'200'},{name,spend:60,clicks:'30',impressions:'800'}]);
 assert.deepEqual([rows[0].deposits,rows[0].uniqueClicks,rows[0].fbClicks,rows[0].impressions],[4,50,50,1000]);
});
test('Unrecognized paid campaigns stay in team spend without leaking names or inflating buyer spend',()=>{
 const {teamBreakdown}=require('../campaign-stats');
 const buyer={id:'x',display_name:'deo',role:'buyer'};
 const data=aggregate([],[{name,spend:7.65},{name:'legacy ad',spend:2.35}],10);
 assert.deepEqual(data.audit,{source:10,included:10,unassigned:2.35});
 const team=teamBreakdown(data);
 assert.equal(team.rows.reduce((n,r)=>n+r.spend,0),10);
 assert.ok(!JSON.stringify(team).includes('legacy ad'));
 assert.equal(scope(data,buyer,[buyer]).rows.length,1);
 assert.equal(scope(data,buyer,[buyer]).audit,undefined);
});
test('Page totals are not added twice and duplicate campaigns produce a visible discrepancy',async t=>{
 const {report}=require('../campaign-stats');
 const old=process.env.TRAFFBRAZA_API_KEY;
 process.env.TRAFFBRAZA_API_KEY='test';
 t.after(()=>{if(old==null)delete process.env.TRAFFBRAZA_API_KEY;else process.env.TRAFFBRAZA_API_KEY=old;});
 t.mock.method(global,'fetch',async(url,opts)=>{
   const p=JSON.parse(opts.body).pagination;
   return {ok:true,json:()=>p?{totals:{spend:101},pagination:{totalCount:101},campaigns:Array.from({length:p.pageNumber===1?100:1},(_,i)=>({campaignId:String(i),name,spend:1}))}:{totalRows:0,rows:[]}};
 });
 const data=await report('test','2026-12-02','2026-12-31');
 assert.equal(data.audit.source,101);
 assert.equal(data.audit.included,100);
});
test('Fractions of cents aggregate before rounding, also for unassigned campaigns',()=>{
 const data=aggregate([],[{name,spend:1.005},{name,spend:1.005},{name:'legacy',spend:0.004},{name:'other',spend:0.004}],2.018);
 assert.equal(data.rows[0].spend,2.01);
 assert.deepEqual(data.audit,{source:2.02,included:2.02,unassigned:0.01});
});
test('Duplicated calendar suffix joins original tracker sub1 and preserves the buyer',()=>{
 const id='GCCML_CBO7057_gavnochust_gccml_Puzhuk_2026-12-21';
 const {rows,audit}=aggregate([{groups:[{value:id}],metrics:{sales:{today:2}}}],[{name:id+'-12-21',spend:18.21}]);
 assert.equal(rows[0].buyer,'puzhuk');
 assert.equal(rows[0].deposits,2);
 assert.equal(audit.unassigned,0);
});
test('Cached previews retain the date range and concurrent refreshes share a fetch',async t=>{
 const {report}=require('../campaign-stats');
 const old=process.env.TRAFFBRAZA_API_KEY;
 process.env.TRAFFBRAZA_API_KEY='test';
 t.after(()=>{if(old==null)delete process.env.TRAFFBRAZA_API_KEY;else process.env.TRAFFBRAZA_API_KEY=old;});
 let clock=Date.now(),calls=0;
 t.mock.method(Date,'now',()=>clock);
 t.mock.method(global,'fetch',async(url,opts)=>{
   calls++;
   const p=JSON.parse(opts.body).pagination;
   return {ok:true,json:()=>p?{pagination:{totalCount:1},campaigns:[{name,spend:calls}]}:{totalRows:0,rows:[]}};
 });
 const args=['preview-team','2026-12-01','2026-12-07'];
 const first=await report(...args);
 assert.equal(calls,2);
 assert.equal(await report(...args),first);
 clock+=61000;
 const preview=await report(...args,false,true);
 assert.equal(preview.stale,true);
 assert.equal(preview.loadedAt,first.loadedAt);
 assert.equal(calls,2);
 const [updated,other]=await Promise.all([report(...args),report(...args,true)]);
 assert.equal(calls,4);
 assert.equal(updated,other);
 assert.equal(updated.loadedAt,clock);
 assert.equal((await report(...args,false,true)).stale,undefined);
 await report(args[0],args[1],'2026-12-08',false,true);
 assert.equal(calls,6);
 clock+=31*60000;
 await report(...args,false,true);
 assert.equal(calls,8);
});
test('Tracker pagination respects a capped block and includes each sale once',async t=>{
 const {report}=require('../campaign-stats');
 const old=process.env.TRAFFBRAZA_API_KEY;
 process.env.TRAFFBRAZA_API_KEY='test';
 t.after(()=>{if(old==null)delete process.env.TRAFFBRAZA_API_KEY;else process.env.TRAFFBRAZA_API_KEY=old;});
 const offsets=[];
 t.mock.method(global,'fetch',async(url,opts)=>{
   const {pagination,offset,limit}=JSON.parse(opts.body);
   if(pagination)return {ok:true,json:()=>({pagination:{totalCount:1},campaigns:[{name,spend:100}]})};
   offsets.push(offset);
   return {ok:true,json:()=>({totalRows:205,rows:Array.from({length:Math.min(100,limit,205-offset)},()=>({groups:[{value:name}],metrics:{sales:{today:1}}}))})};
 });
 const data=await report('capped','2026-12-01','2026-12-07');
 assert.deepEqual(offsets,[0,100,200]);
 assert.equal(data.rows[0].deposits,205);
});
test('Sub1 placements use effective status, deduplicate paid campaigns and remain private',()=>{
 const {teamBreakdown}=require('../campaign-stats');
 const a={name,spend:5,campaignId:'1',adAccountId:'301',status:'ACTIVE',parents:{accountName:'First'}};
 const rows=aggregate([],[a,a,{...a,campaignId:'2',effectiveStatus:'PAUSED'},
  {...a,adAccountId:'302',status:'',parents:null},{...a,campaignId:'3',spend:0}]);
 assert.deepEqual(rows.rows[0].accounts,[
  {id:'301',name:'First',count:2,active:1,unknown:0,campaignIds:['1','2']},
  {id:'302',name:'',count:1,active:0,unknown:1,campaignIds:['1']}
 ]);
 assert.equal(rows.rows[0].spend,15);
 assert.equal('accounts' in teamBreakdown(rows).rows[0],false);
});
const syncNow=Date.parse('2026-12-31T01:00:00Z');
function monitorAccount(account_id,changes={}){
 return {account_id,kind:'active',synced:syncNow,campaigns:[{id:'1',day:'2026-12-31',since:syncNow,spend:5,status:'ACTIVE'}],...changes};
}
test('A banned cabinet disables only its campaigns, preserving spend and the cached report',()=>{
 const {applyAccountStatus}=require('../campaign-stats');
 const ad={name,campaignId:'1',adAccountId:'act_301',status:'ACTIVE',spend:7};
 const cached=aggregate([],[ad,{...ad,campaignId:'2',status:'UNKNOWN'},{...ad,adAccountId:'302'}]);
 const result=applyAccountStatus(cached,[{account_id:'301',kind:'banned'},monitorAccount('302')],syncNow);
 assert.equal(result.rows[0].spend,21);
 assert.equal(result.rows[0].count,3);
 assert.deepEqual(result.rows[0].accounts.map(a=>[a.id,a.active,a.unknown]),[['302',1,0],['act_301',0,0]]);
 assert.equal(cached.rows[0].accounts[0].active,1);
 assert.equal(applyAccountStatus(cached,[]).rows[0].active,false);
 for(const accountStatus of ['DISABLED','BANNED','AD_ACCOUNT_STATUS_DISABLED',2]){
   const r=aggregate([],[ad,{...ad,campaignId:'2',accountStatus},{...ad,campaignId:'3'}]);
   assert.equal(r.rows[0].accounts[0].active,0);
   assert.equal(r.rows[0].accounts[0].banned,true);
   assert.equal(r.rows[0].spend,21);
 }
});
test('Metric order is saved for the logged in user only, with a complete permutation',async()=>{
 const {register}=require('../campaign-stats');
 const columns='roi spend revenue profit deposits cpd installs cpi epc ctr cpc regs cpr'.split(' ');
 let save,code;
 const db=new Map();
 const pool={query:async(sql,[order,user])=>{assert.match(sql,/WHERE id=\$2/);db.set(user,order);return {rowCount:1};}};
 register({get(){},put(path,fn){if(path.endsWith('/columns'))save=fn;}},pool);
 const put=async(user,columns,actor=user)=>{
   await save({user:{id:user},get:()=>actor,body:{columns,id:'other'}},{sendStatus:n=>{code=n;}});
   return code;
 };
 assert.equal(await put('a',columns),204);
 assert.equal(await put('b',columns.slice().reverse()),204);
 assert.equal(await put('a',columns,'b'),403);
 assert.equal(await put('a',columns.slice(1)),400);
 assert.equal(await put('b',columns.map(k=>k==='roi'?'cpi':k)),400);
 assert.equal(db.size,2);
 assert.equal(db.get('a')[0],'roi');
 assert.equal(db.get('b')[0],'cpr');
});
test('Frozen FB status stops contributing active campaigns but keeps historical spend',()=>{
 const {applyAccountStatus}=require('../campaign-stats');
 const now=Date.parse('2026-12-31T01:00:00Z');
 const ad={name,campaignId:'1',adAccountId:'act_301',status:'ACTIVE',spend:7};
 const cached=aggregate([],[ad,{...ad,adAccountId:'302'}]);
 const stale=monitorAccount('301',{synced:Date.parse('2026-11-14T07:15:00Z')});
 const result=applyAccountStatus(cached,[stale,monitorAccount('302')],now);
 assert.equal(result.rows[0].spend,14);
 assert.deepEqual(result.rows[0].accounts.map(a=>[a.id,a.active,a.unknown]),[['302',1,0],['act_301',0,0]]);
 assert.equal(result.rows[0].accounts[1].stale,true);
 assert.equal(applyAccountStatus(cached,[{...stale,synced:now}],now).rows[0].accounts[0].active,1);
});
test('Active-only report keeps shared sub1 metrics together and filters before the team rollup',()=>{
 const {teamBreakdown,applyAccountStatus}=require('../campaign-stats');
 const now=Date.parse('2026-12-31T01:00:00Z');
 const ad={name,campaignId:'1',adAccountId:'act_42',status:'ACTIVE',spend:5};
 const report=aggregate([{groups:[{value:name}],metrics:{sales:{today:2}}}],[
   ad,{...ad,campaignId:'2',effectiveStatus:'PAUSED',spend:7},
   {...ad,campaignId:'3',name:name.replace('1234','1235'),status:'PAUSED',spend:9},
   {...ad,campaignId:'4',name:name.replace('1234','1236'),adAccountId:'43'},
   {...ad,campaignId:'5',name:name.replace('1234','1237'),adAccountId:'44'},
   {...ad,campaignId:'6',name:name.replace('1234','1238'),status:'UNKNOWN'}
 ]);
 const personal=applyAccountStatus(report,[
   monitorAccount('42'),{account_id:'43',kind:'banned'},
   {account_id:'44',kind:'active',synced:now-48*3600000}
 ],now);
 const live=personal.rows.filter(r=>r.active);
 assert.deepEqual(live.map(r=>[r.sub1,r.spend,r.deposits]),[[name,12,2]]);
 const team=teamBreakdown(personal);
 assert.deepEqual(team.rows.filter(r=>r.active).map(r=>[r.spend,r.deposits]),[[12,2]]);
 assert.equal(team.rows.reduce((total,r)=>total+r.spend,0),36);
 assert.ok(team.rows.every(r=>!('accounts' in r)&&!('sub1' in r)));
});
test('A paid historical sub1 needs current delivery on its own account and campaign',()=>{
 const {applyAccountStatus}=require('../campaign-stats');
 const ad={name,campaignId:'1',adAccountId:'act_301',status:'ACTIVE',spend:7};
 const cached=aggregate([],[ad]);
 const sync=monitorAccount('301'),live=sync.campaigns[0];
 const current=changes=>applyAccountStatus(cached,[{...sync,...changes}],syncNow).rows[0];
 for(const kind of ['closed','payment','gone','review','unknown','banned']){
   assert.equal(current({kind}).active,false);
 }
 for(const changes of [{ads:{active:0}}, {day:'2026-12-30'}, {status:'PAUSED'}, {spend:0},
   {issue:'payment'}]){
   const row=current({campaigns:[{...live,...changes},{...live,id:'unrelated'}]});
   assert.equal(row.active,false);
   assert.equal(row.spend,7);
   assert.equal(row.accounts[0].active,0);
 }
 assert.equal(current({missing:true}).active,false);
 assert.equal(current({campaigns:[]}).active,false);
 assert.equal(current({campaigns:[{...live,since:syncNow-55*60000,growth:syncNow-55*60000}]}).active,true);
 assert.equal(current({}).active,true);
});

test('Current day expires quickly and manual refresh bypasses cache without duplicating concurrent calls',async t=>{
 const {report,today}=require('../campaign-stats');
 const old=process.env.TRAFFBRAZA_API_KEY;
 process.env.TRAFFBRAZA_API_KEY='test';
 t.after(()=>{if(old==null)delete process.env.TRAFFBRAZA_API_KEY;else process.env.TRAFFBRAZA_API_KEY=old;});
 let clock=Date.parse('2026-12-31T09:00:00Z'),installs=0;
 t.mock.method(Date,'now',()=>clock);
 t.mock.method(global,'fetch',async(url,opts)=>{
   if(JSON.parse(opts.body).pagination)return {ok:true,json:()=>({pagination:{totalCount:1},campaigns:[{name,spend:0.81}]})};
   const event={groups:[{value:name}],metrics:{ucCampaign:{today:++installs}}};
   return {ok:true,json:()=>({totalRows:1,rows:[event]})};
 });
 const args=['live-team',today(),today()];
 const first=await report(...args);
 assert.equal(first.rows[0].installs,1);
 const [manual,shared]=await Promise.all([report(...args,true),report(...args,true)]);
 assert.equal(manual,shared);
 assert.equal(manual.rows[0].installs,2);
 clock+=10000;
 assert.equal(await report(...args),manual);
 clock+=11000;
 assert.equal((await report(...args)).rows[0].installs,3);
});

test('A team lead sees both buyers exactly once in stats, with no inherited account or assistant access',()=>{
 const lead={id:'a',role:'buyer',display_name:'minon'};
 const buyer={id:'b',role:'buyer',display_name:'Puzhuk',stats_lead_id:'a'};
 const assistant={id:'c',role:'assistant',display_name:'seva',workspace_id:'a'};
 const other={id:'d',role:'buyer',display_name:'deo'};
 const users=[lead,buyer,assistant,other];
 const names=['minon','minon_seva','puzhuk','puzhuk_seva','deo_puzhuk','puzhuk2','minon_puzhuk'];
 const report=aggregate([],names.map((tag,i)=>({name:'BR_CBO1234_car_br_'+tag+'_2026-12-31',spend:i+1})));
 const spend=r=>r.rows.reduce((sum,row)=>sum+row.spend,0);
 const combined=reportScope(report,lead,users);
 assert.equal(spend(combined),17);
 assert.deepEqual(combined.buyerGroups,[{lead:'minon',buyers:['minon','puzhuk']}]);
 assert.equal(combined.rows.length,5);
 assert.equal(spend(scope(report,lead,users)),10);
 assert.equal(spend(reportScope(report,buyer,users)),7);
 assert.equal(spend(reportScope(report,assistant,users)),2);
 assert.equal(spend(reportScope(report,other,users)),5);
 assert.equal(spend(reportScope(report,{role:'admin'},users)),28);
 const team=reportScope(report,assistant,users,true);
 assert.equal(spend(team),28);
 assert.deepEqual(team.buyerGroups,combined.buyerGroups);
 assert.ok(team.rows.every(r=>!r.accounts&&!r.sub1));
 assert.equal(spend(reportScope(report,lead,[lead,assistant,other,{...buyer,id:'new',stats_lead_id:null}])),10);
 assert.equal(spend(reportScope(report,lead,[...users,{...buyer,id:'ambiguous',stats_lead_id:null}])),10);
 buyer.stats_tags=[];
 assert.equal(spend(reportScope(report,lead,users)),10);
 lead.stats_tags=[];buyer.stats_tags=null;
 assert.equal(spend(reportScope(report,lead,users)),0);
});

test('Tomorrow is available to both reports, with the same dates sent to each source',async t=>{
 let getReport;
 require('../campaign-stats').register({
   put(){},get(path,handler){if(path==='/api/campaign-stats')getReport=handler;}
 },{query:async()=>({rows:[]})});
 const old=process.env.TRAFFBRAZA_API_KEY;
 process.env.TRAFFBRAZA_API_KEY='test';
 t.after(()=>{if(old==null)delete process.env.TRAFFBRAZA_API_KEY;else process.env.TRAFFBRAZA_API_KEY=old;});
 let now=Date.parse('2026-12-31T20:58:00Z');
 t.mock.method(Date,'now',()=>now);
 t.mock.method(require('../traffbraza'),'connection',async()=>({team:'MM Team',teamId:'next-day'}));
 const calls=[];
 t.mock.method(global,'fetch',async(url,opts)=>{
   const body=JSON.parse(opts.body);
   calls.push(body);
   const data=body.pagination?{pagination:{totalCount:1},campaigns:[{name,spend:12}]}:{totalRows:0,rows:[]};
   return {ok:true,json:()=>data};
 });
 async function query(from,to,view='personal'){
   const res={code:200,set(){return this;},status(n){this.code=n;return this;},json(data){this.data=data;}};
   await getReport({user:{role:'admin'},query:{from,to,view}},res);
   return res;
 }
 const day='2027-01-01';
 for(const [from,view] of [[day,'personal'],['2026-12-31','team']]){
   const res=await query(from,day,view);
   assert.equal(res.code,200);
   assert.equal(res.data.rows[0].spend,12);
   const fb=calls.find(b=>b.pagination),tracker=calls.find(b=>b.groupBy);
   assert.deepEqual([fb.dateFrom,fb.dateTo,tracker.from,tracker.to],[from,day,from,day]);
   assert.equal(tracker.timezone,'Africa/Dar_es_Salaam');
   calls.length=0;
 }
 assert.equal((await query(day,'2027-01-02')).code,400);
 assert.equal((await query('2026-10-01',day)).code,400);
 assert.equal(calls.length,0);
 now+=21000;
 await query(day,day);
 assert.equal(calls.length,2);
 now+=120000;
 assert.equal((await query(day,'2027-01-02')).code,200);
});
