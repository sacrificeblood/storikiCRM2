const {test}=require('node:test');
const assert=require('node:assert/strict');
const {merge,visible,state,delivery,issue}=require('../account-monitor');
const start=Date.parse('2026-12-31T01:00:00Z'),hour=3600000;
const day='2026-12-31';
const account={accountId:'1',account:'test',status:'ACTIVE',firstSeenAt:'2026-12-01T10:00:00Z'};
const campaign={campaignId:'1',adAccountId:'act_1',name:'BR_CBO2938_car_br_deo_2026-12-27',spend:0,effectiveStatus:'ACTIVE'};
const admin={role:'admin'};
test('Ban timestamp survives sync, auto archives at 72h, unarchives and restarts on a new ban',()=>{
 const disabled={...account,status:'2'};
 let rows=merge([],[disabled],[campaign],day,start);
 rows=merge(rows,[disabled],[campaign],day,start+hour);
 assert.equal(rows[0].added,Date.parse(account.firstSeenAt));
 assert.equal(rows[0].bannedAt,start);
 assert.equal(visible(rows,admin,[],start,start+71*hour)[0].archived,false);
 assert.equal(visible(rows,admin,[],start,start+72*hour)[0].archived,true);
 rows=merge(rows,[account],[campaign],day,start+73*hour);
 assert.equal(rows[0].lastBan,start);
 assert.equal(rows[0].bannedAt,null);
 rows=merge(rows,[disabled],[campaign],day,start+74*hour);
 assert.equal(rows[0].bannedAt,start+74*hour);
});
test('Active zero spend, growth, stalls and day rollover use observed times',()=>{
 let rows=merge([],[account],[campaign],day,start);
 const current=()=>rows[0].campaigns[0];
 assert.equal(delivery(current(),start),'idle');
 const paid={...campaign,spend:2};
 rows=merge(rows,[account],[paid],day,start+hour);
 assert.equal(delivery(current(),start+hour),'growing');
 rows=merge(rows,[account],[paid],day,start+2*hour);
 assert.equal(delivery(current(),start+2*hour),'idle');
 assert.equal(current().since,start+hour);
 rows=merge(rows,[account],[campaign],'2027-01-01',start+24*hour);
 assert.equal(current().since,start+24*hour);
 rows=merge(rows,[account],[{...campaign,effectiveStatus:'PAUSED'}],day,start+25*hour);
 assert.equal(delivery(current(),start+25*hour),'off');
});
test('Account scoped by exact buyer/assistant match, even for shared accounts',()=>{
 const buyer={id:'a',role:'buyer',display_name:'deo.lanos'};
 const assistant={id:'b',workspace_id:'a',role:'assistant',display_name:'lance'};
 const users=[buyer,assistant];
 const rows=merge([],[account],[campaign,{...campaign,campaignId:'2',name:campaign.name.replace('deo','minon')},{...campaign,campaignId:'3',name:campaign.name.replace('deo','deo_lance')}],day,start);
 assert.deepEqual(visible(rows,buyer,users,start,start)[0].campaigns.map(c=>c.id),['1','3']);
 assert.deepEqual(visible(rows,assistant,users,start,start)[0].campaigns.map(c=>c.id),['3']);
 assert.equal(visible(rows,{role:'buyer',id:'missing'},users,start,start).length,0);
});
test('Generic errors are not payment or page bans',()=>{
 assert.equal(state('UNSETTLED'),'payment');
 assert.equal(issue('PAGE_DISABLED'),'page');
 assert.equal(issue('WITH_ISSUES'),'');
 assert.equal(state('CLOSED'),'closed');
});
test('Ad errors stay scoped to a matching account and campaign, no guesses about page bans',()=>{
 const {adDiagnostics}=require('../account-monitor');
 const a={id:'1',campaigns:[{id:'a'}]};
 const ad={campaignId:'a',adAccountId:'act_1',effectiveStatus:'WITH_ISSUES',pageName:'A'};
 const result=adDiagnostics([ad,{...ad,adAccountId:'2'},{...ad,campaignId:'b'},{...ad,effectiveStatus:'PAGE_DISABLED'}],a);
 assert.deepEqual(result,[{id:'a',count:2,active:0,issues:[{code:'error',page:'A'},{code:'page',page:'A'}]}]);
 assert.equal(state('GONE'),'gone');
});
test('Selected canvas restricts even admins, archives and ad diagnostics to the owner or dedicated pair',()=>{
 const {canvasRows}=require('../account-monitor');
 const owner={id:'1',role:'buyer',display_name:'minon'};
 const other={id:'2',role:'buyer',display_name:'deo.lanos'};
 const jimmy={id:'3',role:'assistant',display_name:'seva',workspace_id:'1'};
 const users=[owner,other,jimmy];
 const data={at:start,accounts:merge([],[{...account,status:'DISABLED'}],
   ['minon','minon_jamie','deo','deo_jamie'].map((tag,i)=>({...campaign,campaignId:String(i),name:campaign.name.replace('deo',tag)})),day,start)};
 const main={owner:'1',members:[],dedicated:false};
 const dedicated={...main,members:['3'],dedicated:true};
 const read=(actor,canvas)=>canvasRows(data,actor,users,canvas,start+80*hour);
 assert.deepEqual(read(admin,main)[0].campaigns.map(c=>c.id),['0','1']);
 assert.equal(read(admin,main)[0].archived,true);
 for(const actor of [admin,owner,jimmy])assert.deepEqual(read(actor,dedicated)[0].campaigns.map(c=>c.id),['1']);
 assert.deepEqual(read(jimmy,main),[]);
 assert.deepEqual(read(other,dedicated),[]);
 assert.deepEqual(read(admin,{...dedicated,members:[]}),[]);
 assert.deepEqual(read(admin,{owner:'removed',members:[]}),[]);
 jimmy.stats_tags=[];
 assert.deepEqual(read(jimmy,dedicated),[]);
});
test('Old imports use labelled account change estimate once, including pre-upgrade snapshots',()=>{
 const disabled={...account,status:'DISABLED',changedAt:'2026-12-23T03:00:00Z'};
 const legacy=merge([],[{...disabled,changedAt:null}],[campaign],day,start);
 delete legacy[0].banSource;
 for(const initial of [[],legacy]){
   let rows=merge(initial,[disabled],[campaign],day,start+hour);
   assert.equal(rows[0].bannedAt,Date.parse(disabled.changedAt));
   assert.equal(rows[0].banSource,'estimate');
   assert.equal(visible(rows,admin,[],start,start+hour)[0].archived,true);
   rows=merge(rows,[{...disabled,changedAt:new Date(start).toISOString()}],[campaign],day,start+2*hour);
   assert.equal(rows[0].bannedAt,Date.parse(disabled.changedAt));
   rows=merge(rows,[account],[campaign],day,start+3*hour);
   assert.equal(visible(rows,admin,[],start,start+3*hour)[0].archived,false);
   rows=merge(rows,[disabled],[campaign],day,start+4*hour);
   assert.equal(rows[0].bannedAt,start+4*hour);
   assert.equal(rows[0].banSource,'observed');
 }
});
test('A stale or invalid change date never archives a new block or an unknown status',()=>{
 for(const changedAt of [null,'bad','2026-01-01T00:00:00Z','2027-01-01T00:00:00Z']){
   const rows=merge([],[{...account,status:'2',changedAt}],[campaign],day,start);
   assert.equal(rows[0].bannedAt,start);
   const unknown=merge(rows,[{...account,status:'UNKNOWN'}],[campaign],day,start+90*hour);
   assert.equal(visible(unknown,admin,[],start,start+90*hour)[0].archived,false);
 }
});
test('Disabled cabinets do not flag active campaigns as waiting for spend',()=>{
 const rows=merge([],[{...account,status:'DISABLED'}],[campaign],day,start);
 assert.equal(visible(rows,admin,[],start,start)[0].campaigns[0].delivery,'off');
});
test('One spending campaign keeps a mixed cabinet live, even with diagnostics or filtered rows',()=>{
 const source=require('node:fs').readFileSync(require.resolve('../public/account-monitor'),'utf8');
 const ctx={};
 require('node:vm').runInNewContext(source.slice(source.indexOf('const idle='),source.indexOf('const groups=')),ctx);
 const zero={status:'ACTIVE',spend:0,delivery:'idle'};
 const paid={status:'ACTIVE',spend:7,delivery:'growing'};
 const stalled={...paid,delivery:'idle'};
 const group=(campaigns,extra={})=>ctx.groupOf({kind:'active',campaigns,...extra});
 const error={...zero,ads:{issues:[{code:'rejected'}]}};
 assert.equal(group([zero,paid,error]),'live');
 assert.equal(group([stalled,{...paid,delivery:'observing'}]),'live');
 assert.equal(group([zero,stalled]),'live');
 assert.equal(group([zero,{...paid,status:'PAUSED',delivery:'off'}]),'idle');
 assert.equal(group([error]),'error');
 assert.equal(group([paid],{kind:'banned'}),'ban');
 assert.equal(group([paid],{archived:true,kind:'banned'}),'archive');
 assert.equal(group([paid],{archived:true,kind:'stale'}),'staleArchive');
 assert.equal(group([paid],{kind:'stale'}),'stale');
 assert.equal(group([paid],{missing:true}),'other');
 assert.ok(ctx.priority({kind:'active'},zero)>ctx.priority({kind:'active'},paid));
});
test('Stale ACTIVE is not a ban or an idle campaign and recovers with fresh Facebook data',()=>{
 const stale={...account,lastSyncedAt:new Date(start-24*hour).toISOString()};
 const fresh={...account,lastSyncedAt:new Date(start).toISOString()};
 const read=rows=>visible(rows,admin,[],start,start)[0];
 const rows=merge([],[stale],[campaign],day,start);
 assert.equal(read(rows).kind,'stale');
 assert.equal(read(rows).archived,false);
 assert.equal(read(rows).bannedAt,null);
 assert.equal(read(rows).campaigns[0].delivery,'unknown');
 assert.equal(rows[0].kind,'active');
 const restored=merge(rows,[fresh],[campaign],day,start);
 assert.equal(read(restored).kind,'active');
 assert.equal(read(restored).campaigns[0].delivery,'idle');
 assert.equal(read(merge(restored,[],[],day,start)).kind,'stale');
 assert.equal(read(merge(rows,[{...stale,status:'DISABLED'}],[campaign],day,start)).kind,'banned');
});
test('Polling a frozen total does not renew freshness, observed spend does, including over midnight',()=>{
 const old={...account,lastSyncedAt:'2026-11-14T07:15:00Z'};
 const paid={...campaign,spend:4};
 let rows=merge([],[old],[paid],day,start);
 const read=now=>visible(rows,admin,[],now,now)[0];
 rows=merge(rows,[old],[paid],day,start+hour);
 assert.equal(read(start+hour).kind,'stale');
 rows=merge(rows,[old],[{...paid,spend:5}],day,start+2*hour);
 assert.equal(read(start+2*hour).kind,'active');
 assert.equal(read(start+2*hour).campaigns[0].delivery,'growing');
 rows=merge(rows,[old],[campaign],'2027-01-01',start+23*hour);
 assert.equal(read(start+23*hour).kind,'active');
 assert.equal(read(start+26*hour).kind,'stale');
});
test('Stale archive counts 72h from last FB sync, then returns on sync or renewed spend',()=>{
 const old={...account,lastSyncedAt:new Date(start).toISOString()};
 const rows=merge([],[old],[campaign],day,start);
 const read=(data,h)=>visible(data,admin,[],start+h*hour,start+h*hour)[0];
 assert.equal(read(rows,71).archived,false);
 const archived=read(rows,72);
 assert.equal(archived.archived,true);
 assert.equal(archived.kind,'stale');
 assert.equal(archived.bannedAt,null);
 const later=start+73*hour;
 const restored=read(merge(rows,[{...old,lastSyncedAt:new Date(later).toISOString()}],[campaign],day,later),73);
 assert.equal(restored.archived,false);
 assert.equal(restored.campaigns[0].delivery,'idle');
 for(const campaignId of ['1','2']){
   const paid=merge(rows,[old],[{...campaign,campaignId,spend:3}],'2027-01-03',later);
   assert.equal(read(paid,73).kind,'active');
   assert.equal(read(paid,73).archived,false);
   assert.ok(['observing','growing'].includes(read(paid,73).campaigns[0].delivery));
   assert.equal(read(paid,144).archived,false);
   assert.equal(read(paid,145).archived,true);
 }
});
test('No sync date uses first observation, repeated snapshots do not postpone the archive',()=>{
 let rows=merge([],[account],[campaign],day,start);
 rows=merge(rows,[account],[campaign],day,start+70*hour);
 const check=h=>visible(rows,admin,[],start,start+h*hour)[0];
 assert.equal(check(71).archived,false);
 assert.equal(check(72).archived,true);
 rows=merge(rows,[],[],day,start+73*hour);
 assert.equal(check(73).archived,true);
});
test('Ad rejection and WITH_ISSUES take precedence over zero spend before opening the cabinet',async()=>{
 const {loadActiveAds}=require('../account-monitor');
 const source=require('node:fs').readFileSync(require.resolve('../public/account-monitor'),'utf8');
 const ctx={};
 require('node:vm').runInNewContext(source.slice(source.indexOf('const idle='),source.indexOf('const groups='))+';this.isIdle=idle',ctx);
 const active={...account,lastSyncedAt:new Date(start).toISOString()};
 const campaigns=['1','2','3','4','5'].map(campaignId=>({...campaign,campaignId}));
 campaigns[4].effectiveStatus='PAUSED';
 const rows=merge([],[active,{...active,accountId:'2',status:'DISABLED'}],
  [...campaigns,{...campaign,adAccountId:'2',campaignId:'6'}],day,start);
 await loadActiveAds(rows,'team',day,start,async(team,path,field,date,filters)=>{
   assert.deepEqual(filters.campaignIds,['1','2','3','4']);
   return ['WITH_ISSUES','DISAPPROVED','PENDING_REVIEW','ACTIVE'].map((effectiveStatus,i)=>({
     adAccountId:'act_1',adId:String(i+1),campaignId:String(i+1),effectiveStatus,pageName:'Example'
   })).concat({adAccountId:'2',campaignId:'4',adId:'7',effectiveStatus:'DISAPPROVED'});
 });
 const [a]=visible(rows,admin,[],start,start);
 assert.deepEqual(a.campaigns.map(ctx.campaignProblem),['error','rejected','review','','']);
 assert.deepEqual(a.campaigns.map(c=>ctx.isIdle(a,c)),[false,false,false,true,false]);
 assert.deepEqual(a.campaigns.map(c=>ctx.priority(a,c)),[3,3,1,2,0]);
 assert.equal(ctx.groupOf(a),'error');
 assert.equal(ctx.campaignProblem({...a.campaigns[0],ads:{active:0,count:1,issues:[]}}),'noAds');
 assert.equal(ctx.groupOf({...a,campaigns:[...a.campaigns,{...a.campaigns[3],delivery:'growing',spend:5}]}),'live');
 const flat={...a.campaigns[3],delivery:'idle',spend:1.14};
 assert.equal(ctx.groupOf({...a,campaigns:[flat]}),'live');
 assert.equal(ctx.isIdle(a,flat),true);
 const next=merge(rows,[active],campaigns,day,start+60000);
 assert.equal(next[0].campaigns[0].ads,undefined);
});
test('Tree follows an open cabinet on regrouping and preserves manually collapsed branches',()=>{
 const source=require('node:fs').readFileSync(require.resolve('../public/account-monitor'),'utf8');
 const ctx={};
 require('node:vm').runInNewContext(source.slice(source.indexOf('function followAccounts('),source.indexOf('function draw(')),ctx);
 const sections={idle:[],error:[{a:{id:'1'}}],other:[{a:{id:'2'}}]};
 const state=new Map([['error',false],['other',false]]);
 ctx.followAccounts(sections,new Map(),state);
 assert.equal(state.get('error'),false);
 ctx.followAccounts(sections,new Map([['1','idle']]),state);
 assert.equal(state.get('error'),true);
 assert.equal(state.get('other'),false);
 ctx.followAccounts({live:sections.error},new Map([['1','error']]),state);
 assert.equal(state.get('live'),true);
});
test('Diagnostics preserve visible campaign position and horizontal scroll when branches change height',()=>{
 const source=require('node:fs').readFileSync(require.resolve('../public/account-monitor'),'utf8');
 const scroller={scrollTop:330,scrollLeft:55,querySelector:()=>({getBoundingClientRect:()=>({bottom:100})}),getBoundingClientRect:()=>({bottom:600})};
 const row=(key,y)=>({dataset:{row:key},closest:()=>null,classList:{contains:()=>key.startsWith('campaign:')},getBoundingClientRect:()=>({top:y,bottom:y+60})});
 const list={parentElement:scroller,querySelectorAll:()=>[row('group:live',100),row('campaign:1:2',160)]};
 const ctx={list,document:{activeElement:null}};
 require('node:vm').runInNewContext(source.slice(source.indexOf('function followAccounts('),source.indexOf('function draw(')),ctx);
 const restore=ctx.rememberTree({},new Map());
 scroller.scrollLeft=0;
 list.querySelectorAll=()=>[row('group:live',100),row('campaign:1:2',440)];
 restore();
 assert.equal(scroller.scrollTop,610);
 assert.equal(scroller.scrollLeft,55);
 // The previous cabinet's last campaign can still be visible above the open header.
 const header=y=>({...row('account:2',y),dataset:{row:'account:2',account:'2'},
   getAttribute:()=>'true',closest:s=>s==='.fmBranch'?{dataset:{group:'error'}}:null});
 list.querySelectorAll=()=>[row('campaign:1:2',130),header(210)];
 const keepHeader=ctx.rememberTree({},new Map());
 list.querySelectorAll=()=>[row('campaign:1:2',130),header(250)];
 keepHeader();
 assert.equal(scroller.scrollTop,650);
});
