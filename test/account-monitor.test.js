const {test}=require('node:test');
const assert=require('node:assert/strict');
const {merge,visible,state,delivery,issue}=require('../account-monitor');
const start=Date.parse('2026-12-31T01:00:00Z'),hour=3600000;
const day='2026-12-31';
const account={accountId:'1',account:'test',status:'ACTIVE',firstSeenAt:'2026-12-30T10:00:00Z'};
const campaign={campaignId:'1',adAccountId:'act_1',name:'BR_CBO2938_car_br_deo_2026-12-27',spend:0,effectiveStatus:'ACTIVE'};
const admin={role:'admin'};
const linked={byId:new Map([['1',{profile:{id:'linked'}}]])};
test('Ban timestamp survives sync, does not archive linked accounts and restarts on a new ban',()=>{
 const disabled={...account,status:'2'};
 let rows=merge([],[disabled],[campaign],day,start,linked);
 rows=merge(rows,[disabled],[campaign],day,start+hour);
 assert.equal(rows[0].added,Date.parse(account.firstSeenAt));
 assert.equal(rows[0].bannedAt,start);
 assert.equal(visible(rows,admin,[],start,start+71*hour)[0].archived,false);
 assert.equal(visible(rows,admin,[],start,start+720*hour)[0].archived,false);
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
 const disabled={...account,firstSeenAt:'2026-12-01T10:00:00Z',status:'DISABLED',changedAt:'2026-12-23T03:00:00Z'};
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
   assert.equal(visible(rows,admin,[],start,start+3*hour)[0].archived,true);
   rows=merge(rows,[disabled],[campaign],day,start+4*hour);
   assert.equal(rows[0].bannedAt,start+4*hour);
   assert.equal(rows[0].banSource,'observed');
 }
});
test('A stale or invalid change date does not archive a linked cabinet',()=>{
 for(const changedAt of [null,'bad','2026-01-01T00:00:00Z','2027-01-01T00:00:00Z']){
   const rows=merge([],[{...account,status:'2',changedAt}],[campaign],day,start,linked);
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
 assert.equal(group([paid],{archived:true,kind:'stale'}),'archive');
 assert.equal(group([paid],{kind:'stale'}),'stale');
 assert.equal(group([paid],{missing:true}),'other');
 assert.ok(ctx.priority({kind:'active'},zero)>ctx.priority({kind:'active'},paid));
});
test('Stale ACTIVE is not a ban or an idle campaign and recovers with fresh Facebook data',()=>{
 const stale={...account,lastSyncedAt:new Date(start-24*hour).toISOString()};
 const fresh={...account,lastSyncedAt:new Date(start).toISOString()};
 const read=rows=>visible(rows,admin,[],start,start)[0];
 const rows=merge([],[stale],[campaign],day,start,linked);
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
test('A new cabinet needs no campaign for five days. Sync alone never extends that period',()=>{
 const fresh={...account,firstSeenAt:new Date(start).toISOString(),lastSyncedAt:new Date(start).toISOString()};
 const read=(rows,t)=>visible(rows,admin,[],t,t)[0];
 let rows=merge([],[fresh],[],day,start,linked);
 assert.equal(read(rows,start).active,true);
 assert.deepEqual(read(rows,start).campaigns,[]);
 const boundary=start+120*hour;
 rows=merge(rows,[{...fresh,lastSyncedAt:new Date(boundary).toISOString()}],[],'2027-01-05',boundary);
 assert.equal(read(rows,boundary).active,true);
 assert.equal(read(rows,boundary).archived,false);
 assert.equal(read(rows,boundary+1).archived,false);
 assert.equal(read(rows,boundary+1).active,false);
 const later=boundary+hour;
 rows=merge(rows,[fresh],[{...campaign,spend:2}],'2027-01-05',later);
 assert.equal(read(rows,later).active,true);
 assert.equal(read(rows,later).archived,false);
 rows=merge(rows,[fresh],[{...campaign,spend:2}],'2027-01-05',later+hour);
 assert.equal(read(rows,later+120*hour+1).archived,false);
});
test('Missing issue date uses first observation and repeated snapshots do not postpone inactivity',()=>{
 const unknown={...account,firstSeenAt:undefined};
 let rows=merge([],[unknown],[campaign],day,start);
 rows=merge(rows,[unknown],[campaign],day,start+70*hour);
 const check=h=>visible(rows,admin,[],start,start+h*hour)[0];
 assert.equal(check(120).inactive,false);
 assert.equal(check(121).inactive,true);
 rows=merge(rows,[],[],day,start+123*hour);
 assert.equal(check(123).inactive,true);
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
  [...campaigns,{...campaign,adAccountId:'2',campaignId:'6'}],day,start,linked);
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
test('Users, social profiles and advertisers match by ID with zero-spend campaigns and empty profiles',async()=>{
 const {inventory}=require('../account-inventory');
 const {canvasRows}=require('../account-monitor');
 const users=[{id:'buyer',display_name:'minon',role:'buyer'},{id:'other',display_name:'deo.lanos',role:'buyer'},
  {id:'assist',display_name:'seva',role:'assistant',workspace_id:'buyer'}];
 const accounts=[{...account,ownerUserId:'3816'},{...account,accountId:'2',ownerUserId:'3816'},
   {...account,accountId:'3',ownerUserId:'3892'},{...account,accountId:'4',ownerUserId:'4581'}];
 const profiles=[{profileId:'41',ownerUserId:'3816',name:'demo',adAccountCount:'2'},
   {profileId:'42',ownerUserId:'4581',name:'assistant',adAccountCount:'1'},
   {profileId:'43',ownerUserId:'3816',name:'empty',adAccountCount:'0'}];
 const campaigns=[{...campaign,name:'untagged',parents:{profileId:'41'}},
   {...campaign,campaignId:'2',name:campaign.name.replace('deo','minon_jamie'),parents:{profileId:'41'}}];
 const directory=await inventory('746',day,accounts,campaigns,{},async(team,path,field,date,filters)=>{
   if(path==='users')return [{userId:'3816'}];
   if(path==='accounts')return profiles;
   assert.equal(path,'ad-accounts');
   return filters.profileIds[0]==='41'?accounts.slice(0,2):accounts.slice(3);
 },async(team,path)=>path==='urm/get-public-users'?{list:[{id:4581,name:'seva'}]}:
  {links:[{userId:'3816',connectedProfileId:'41',createdAt:'2025-12-30T22:00:00Z',token:'not-for-storage'}]});
 assert.equal(JSON.stringify(directory.profiles).includes('not-for-storage'),false);
 const data={accounts:merge([],accounts,campaigns,day,start,directory),at:start,profiles:directory.profiles};
 const canvas={owner:'buyer',members:['assist'],dedicated:false};
 const main=canvasRows(data,users[0],users,canvas,start);
 assert.deepEqual(main.map(a=>a.id),['1','2','4','profile:43']);
 assert.equal(main[1].profile.id,'41');
 assert.equal(main[1].active,true);
 assert.equal(main[2].user.name,'seva');
 const mine=canvasRows(data,users[2],users,{...canvas,dedicated:true},start);
 assert.deepEqual(mine.map(a=>a.id),['1','4']);
 assert.deepEqual(mine[0].campaigns.map(c=>c.id),['2']);
 assert.equal(mine[1].campaigns.length,0);
 assert.deepEqual(canvasRows(data,users[1],users,canvas,start),[]);
});
test('Spend history backfills existing accounts and a new day reads only the missing date',async()=>{
 const {spendHistory}=require('../account-inventory');
 const days=[];
 const list=async(team,resource,field,date,filter)=>{
   days.push(date);assert.equal(filter.onlyWithSpend,true);
   return date==='2026-12-29'?[{accountId:'act_1',totalSpend:5}]:[];
 };
 const history=await spendHistory('746',day,{},list);
 assert.equal(days.length,5);
 assert.equal(history.get('1'),Date.parse('2026-12-29T23:59:59.999+03:00'));
 const old={...account,firstSeenAt:'2026-11-01T00:00:00Z'};
 const rows=merge([],[old],[],day,start,null,history);
 assert.equal(visible(rows,admin,[],start,start)[0].active,true);
 days.length=0;
 await spendHistory('746',day,{historyDay:day},list);
 await spendHistory('746','2027-01-01',{historyDay:day},list);
 assert.deepEqual(days,[day]);
});
test('A shared parent never grants access to another buyer’s cabinet or campaigns',()=>{
 const {canvasRows}=require('../account-monitor');
 const users=[{id:'one',role:'buyer',display_name:'minon'},{id:'two',role:'buyer',display_name:'puzhuk'}];
 const profile={id:'101',name:'Shared profile',ownerId:'3816',count:1,firstObserved:start};
 const binding={ownerId:'3858',profile};
 const data={at:start,profiles:[profile],accounts:merge([],[account],[{...campaign,name:'private'}],day,start,
   {byId:new Map([['1',binding]])})};
 const read=owner=>canvasRows(data,admin,users,{owner,members:[]},start);
 assert.equal(read('one')[0].profileOnly,true);
 assert.deepEqual(read('one')[0].campaigns,[]);
 assert.equal(read('two')[0].profile.id,'101');
 assert.equal(read('two')[0].profile.ownerId,undefined);
 assert.equal(read('two')[0].campaigns.length,1);
});
test('A token warning is independent of five-day activity and explicit bans still override spend',()=>{
 const directory={byId:new Map([['1',{ownerId:'3816',profile:{id:'2',expired:true}}]])};
 const snapshot=status=>visible(merge([],[{...account,status}],[{...campaign,spend:10}],day,start,directory),admin,[],start,start)[0];
 assert.equal(snapshot('ACTIVE').profile.expired,true);
 assert.equal(snapshot('ACTIVE').active,true);
 assert.equal(snapshot('DISABLED').active,false);
});

test('Archive follows profile loss and reconnection, including missing advertisers and partial sync',()=>{
 const blocked={...account,status:'DISABLED'};
 const read=rows=>visible(rows,admin,[],start,start+200*hour)[0];
 const detached={byId:new Map()};
 let rows=merge([],[blocked],[campaign],day,start,linked);
 assert.equal(read(rows).archived,false);
 assert.equal(read(merge(rows,[],[],day,start+hour)).archived,false);
 assert.equal(read(merge(rows,[],[],day,start+hour,detached)).archived,true);
 rows=merge(rows,[blocked],[campaign],day,start+hour,detached);
 assert.equal(read(rows).archived,true);
 rows=merge(rows,[blocked],[campaign],day,start+2*hour,linked);
 assert.equal(read(rows).archived,false);
 assert.equal(read(rows).kind,'banned');
 assert.equal(read(rows).bannedAt,start);
});

test('Campaign indicator uses only current spend on eligible cabinets',()=>{
 const live={...account,lastSyncedAt:new Date(start).toISOString()};
 const rows=merge([],[live],[campaign,{...campaign,campaignId:'2',spend:10},{...campaign,campaignId:'3',spend:11,effectiveStatus:'PAUSED'}],day,start,linked);
 const check=(a,at=start)=>visible(a,admin,[],at,at)[0].campaigns.map(c=>c.live);
 assert.deepEqual(check(rows),[false,true,false]);
 assert.equal(check([{...rows[0],kind:'banned'}]).some(Boolean),false);
 assert.equal(check(rows,start+21*hour).some(Boolean),false);
 rows[0].campaigns[1].ads={active:0};
 assert.equal(check(rows).some(Boolean),false);
});

test('Launch history uses provider timestamps, retains distinct IDs with the same sub1 and respects canvas access',()=>{
 const {canvasRows}=require('../account-monitor');
 const buyer={id:'b',role:'buyer',display_name:'deo'},other={id:'m',role:'buyer',display_name:'minon'};
 const users=[buyer,other],canvas={owner:'b',members:[]};
 const accountNow={...account,lastSyncedAt:new Date(start).toISOString()};
 const first={...campaign,createdTime:'2026-12-30T21:05:00Z',firstSeenAt:'2026-12-31T00:00:00Z'};
 const second={...campaign,campaignId:'2',firstSeenAt:'2026-12-29T10:00:00Z',spend:4};
 const third={...campaign,campaignId:'3',name:'BR_CBO2938_car_br_minon_2026-12-27'};
 let accounts=merge([],[accountNow],[first,first,second,third],day,start);
 const rows=(actor,includePast=true)=>canvasRows({accounts,at:start},actor,users,canvas,start,includePast).flatMap(a=>a.campaigns);
 assert.equal(rows(buyer).length,2);
 assert.equal(rows(buyer)[0].createdAt,Date.parse(first.createdTime));
 assert.equal(rows(buyer)[1].firstSeenAt,Date.parse(second.firstSeenAt));
 assert.deepEqual(rows(buyer).map(c=>c.live),[false,true]);
 assert.deepEqual(rows(other),[]);
 accounts=merge(accounts,[accountNow],[second],day,start+1000);
 assert.equal(rows(buyer,false).length,1);
 assert.equal(rows(buyer).length,2);
 assert.equal(rows(buyer).find(c=>c.id==='1').status,'MISSING');
 accounts=merge(accounts,[accountNow],[second,campaign],day,start+2000);
 assert.equal(rows(buyer).length,2);
 assert.equal(rows(buyer).find(c=>c.id==='1').createdAt,Date.parse(first.createdTime));
 accounts=merge(accounts,[accountNow],[],day,start+3000);
 accounts=merge(accounts,[accountNow],[],day,start+3000+90*24*hour);
 assert.deepEqual(rows(buyer),[]);
});
function launchDisplay(){
 const source=require('node:fs').readFileSync(require.resolve('../public/account-monitor.js'),'utf8');
 const ctx={liveCampaign:c=>c.live};
 require('node:vm').runInNewContext(source.slice(source.indexOf('const calendar='),source.indexOf('const launchDates='))+
   source.slice(source.indexOf('function launchList('),source.indexOf('function launchRow(')),ctx);
 return (list,from,to,q,today='2027-01-01',origin)=>Array.from(ctx.launchList(list,from,to,q,today,origin));
}
test('Launch date filtering uses UTC+3, not the sub1 suffix or last status change',()=>{
 const launchList=launchDisplay();
 const list=[{name:'Demo cabinet',campaigns:[
   {name:campaign.name,id:'1',createdAt:Date.parse('2026-12-30T21:00:00Z'),live:false},
   {name:campaign.name,id:'2',firstSeenAt:Date.parse('2026-12-31T20:59:59Z'),live:true},
   {name:campaign.name,id:'3',createdAt:Date.parse('2026-12-31T21:00:00Z')},
   {name:campaign.name,id:'4',since:start}
 ]}];
 const shown=launchList(list,day,day,'demo');
 assert.deepEqual(Array.from(shown,x=>x.c.id),['2','1']);
 assert.equal(launchList(list,'','','').length,4);
 assert.equal(launchList(list,day,day,'other').length,0);
});

test('Paid launches appear once per paid day and carry only one day without spend',()=>{
 const list=launchDisplay();
 const c={id:'1',name:'shared',createdAt:start,day:'2027-01-02',spend:0,dailySpend:{[day]:1.25,'2027-01-01':2}};
 const unpaid={id:'2',name:'shared',createdAt:start,day:'2027-01-02',spend:0};
 const a={id:'100',campaigns:[c,unpaid]};
 const shown=list([a],'','','','2027-01-04');
 assert.deepEqual(shown.map(r=>[r.day,r.c.id,r.spend,r.carried]),[
   ['2027-01-02','1',0,true],['2027-01-01','1',2,true],[day,'1',1.25,false],[day,'2',null,false]]);
 assert.equal(list([a],'2027-01-02','2027-01-02','','2027-01-02').length,1);
 c.spend=6;
 assert.equal(list([a],'2027-01-03','2027-01-03','','2027-01-02').length,0);
 assert.equal(list([a],'2027-01-03','2027-01-03','','2027-01-03').length,1);
 assert.equal(list([a],day,day,'','2027-01-03')[0].spend,1.25);
});
test('Closed day spend respects account and canvas scope and never changes current spend',async()=>{
 const {closedSpend,canvasRows}=require('../account-monitor');
 const buyer={id:'b',display_name:'deo',role:'buyer'},canvas={owner:'b',members:[]};
 const calls=[],tomorrow='2027-01-01';
 const paid=await closedSpend('746',tomorrow,'2026-12-30',async(team,path,field,date,opts)=>{
   calls.push([date,opts.onlyWithSpend]);
   return [{...campaign,spend:4},{...campaign,adAccountId:'2',spend:10}];
 });
 await closedSpend('746',tomorrow,day,()=>assert.fail('do not refetch'));
 assert.deepEqual(calls,[[day,true]]);
 const old=merge([],[account],[{...campaign,spend:3}],day,start);
 const roll=closed=>merge(old,[account],[campaign],tomorrow,start+24*hour,linked,new Map(),closed);
 const rows=(closed,launches)=>canvasRows({accounts:roll(closed),at:start+24*hour},buyer,[buyer],canvas,start+24*hour,launches)[0].campaigns;
 assert.equal(rows(paid,true)[0].dailySpend[day],4);
 assert.equal(rows(paid,true)[0].spend,0);
 assert.equal(rows(paid,false)[0].dailySpend,undefined);
 assert.equal(rows(undefined,true)[0].dailySpend[day],3);
 assert.equal(rows(new Map([[day,new Map()]]),true)[0].dailySpend,undefined);
});

test('Days show campaigns directly, retain individual placements and lazy render only once',()=>{
 const source=require('node:fs').readFileSync(require.resolve('../public/account-monitor.js'),'utf8');
 const ctx={el:(tag,text)=>({tag,text,children:[],append(...items){this.children.push(...items);},
   get childElementCount(){return this.children.length;}}),money:n=>'$'+n,launchRow:r=>r};
 require('node:vm').runInNewContext(source.slice(source.indexOf('function launchDay('),source.indexOf('function drawLaunches(')),ctx);
 const rows=[{a:{id:'123',name:'Same'},c:{id:'1',name:'Test'},live:true,spend:7},
   {a:{id:'124',name:'Same'},c:{id:'2',name:'Test'},live:false,spend:2},
   {a:{id:'124',name:'Same'},c:{id:'3',name:'Other'},live:false,spend:null}];
 const state=new Map(),branch=ctx.launchDay(day,rows,day,state,true);
 const [head,...items]=branch.children;
 assert.deepEqual(items,rows);
 assert.deepEqual(head.children.map(i=>i.text),['Кампаний · 3','Активны · 1','≥ $9']);
 head.onclick();
 const collapsed=ctx.launchDay(day,rows,day,state,true);
 assert.equal(collapsed.childElementCount,1);
 collapsed.open=true;
 collapsed.ontoggle();
 collapsed.ontoggle();
 assert.deepEqual(collapsed.children.slice(1),rows);
});
test('Campaign preview anchors once to the name and leaves the ID and row outside the trigger',()=>{
 const source=require('node:fs').readFileSync(require.resolve('../public/account-monitor.js'),'utf8');
 const positions=[],content=[];
 const ctx={el:(tag,text)=>({tag,text,children:[],append(...items){this.children.push(...items)},setAttribute(){}}),
   clearTimeout(){},preview:{id:'tip',classList:{add(){}},append(item){content.push(item);}},innerWidth:1280,innerHeight:720,
   closeTimer:null,trigger:null,closePreview(){ctx.trigger=null;},positionPreview:(...args)=>positions.push(args)};
 require('node:vm').runInNewContext(source.slice(source.indexOf('function campaignName('),source.indexOf('function campaignCount(')),ctx);
 const cell=ctx.campaignName({id:'1',name:'Demo',profile:{name:'Profile'}},{id:'2',name:'Title'},'owner');
 const [name,meta]=cell.children;
 assert.equal(name.text,'Title');
 assert.equal(cell.onmouseenter,undefined);
 assert.equal(meta.onmouseenter,undefined);
 name.onmouseenter();
 name.onfocus();
 assert.equal(name.onmousemove,undefined);
 assert.deepEqual(positions,[[name,true]]);
 assert.deepEqual(content.slice(1,4).map(line=>line.children[1].text),['Demo','1','Profile']);
 name.onmouseleave();
 assert.equal(ctx.trigger,null);
});

test('Launch origin uses each reporting day and actual previous-day spend, even outside the selection',()=>{
 const list=launchDisplay(),today='2027-01-01';
 const old=Date.parse('2026-12-28T09:00:00Z');
 const cases=[
   {id:'created',createdAt:Date.parse('2026-12-31T21:00:00Z'),spend:0},
   {id:'firstSeen',firstSeenAt:Date.parse('2027-01-01T06:00:00Z'),spend:1},
   {id:'idle',createdAt:old,dailySpend:{[day]:0.01},spend:0},
   {id:'continued',createdAt:start,dailySpend:{[day]:5},spend:3,live:true},
   {id:'resumed',createdAt:old,dailySpend:{'2026-12-30':2,[day]:0},spend:4},
   {id:'undated',spend:1}
 ];
 const accounts=[{name:'Cabinet',campaigns:cases.map(c=>({name:'same',day:today,...c}))}];
 const select=(origin,q='',from=today)=>list(accounts,from,today,q,today,origin);
 assert.deepEqual(select('new').map(r=>r.c.id).sort(),['created','firstSeen']);
 assert.deepEqual(select('carried').map(r=>r.c.id).sort(),['continued','idle']);
 assert.equal(select('all').length,6);
 assert.equal(select('carried','continued')[0].spend,3);
 assert.equal(select('new','continued',day)[0].day,day);
 assert.equal(select('carried','continued',day)[0].day,today);
 assert.equal(select('carried','resumed').length,0);
 assert.equal(select('all','resumed')[0].carried,false);
});
