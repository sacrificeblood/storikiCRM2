const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {aggregate,teamBreakdown}=require('../campaign-stats');

// Run the same formatting and rollups as the two reports, with a tiny DOM stub.
function display(){
  const source=fs.readFileSync(require.resolve('../public/campaign-stats.js'),'utf8');
  const ctx={document:{createElement:()=>({})}};
  vm.runInNewContext(source.slice(source.indexOf('const dollars='),source.indexOf('function filters('))+
    source.slice(source.indexOf('function sum('),source.indexOf('function compare(')),ctx);
  return ctx;
}
const name='NL_CBO1234_story_nl_deo_2026-12-31';
function row(spend,metrics={}){
  const event={groups:[{value:name}],metrics:Object.fromEntries(Object.entries(metrics).map(([k,today])=>[k,{today}]))};
  return aggregate([event],[{name,spend}]).rows[0];
}
test('Nonzero event costs and summed rows keep the original denominators',()=>{
  const {rates,sum,metric}=display();
  const paid=rates(row(20,{sales:2,leads:5,regs:4,ucCampaign:10,revenue:35}));
  const total=sum([paid,row(10)]);
  for(const tag of ['td','strong']){
    const costs=r=>['cpd','cpi','cpr'].map(k=>metric(tag,r,k).textContent);
    assert.deepEqual(costs(paid),['$10.00','$2.00','$5.00']);
    assert.deepEqual(costs(total),['$15.00','$3.00','$7.50']);
  }
  assert.equal(total.profit,5);
  assert.equal(total.spend,30);
});
test('Missing events show a dash and negative FB spend in cards and table cells',()=>{
  const {rates,sum,metric}=display();
  const empty=rates(row(12.50,{ucCampaign:0}));
  for(const r of [empty,sum([empty])]){
    for(const tag of ['td','strong']){
      for(const k of ['deposits','installs','regs'])assert.equal(metric(tag,r,k).textContent,'—');
      for(const k of ['cpd','cpi','cpr']){
        const cell=metric(tag,r,k);
        assert.equal(cell.textContent,'−$12.50');
        assert.equal(cell.className,'negative');
        assert.match(cell.title,/Расход FB без/);
      }
      assert.equal(metric(tag,r,'cpc').textContent,'—');
      assert.equal(metric(tag,r,'spend').textContent,'$12.50');
    }
    assert.equal(r.cpi,null);
    assert.equal(r.deposits,0);
    assert.equal(r.profit,-12.50);
  }
});
test('Only absent events get a spend marker, missing unique clicks alone stay unknown',()=>{
  const {rates,metric}=display();
  const r=rates(row(16,{regs:2,leads:1,clicks:3}));
  assert.equal(metric('td',r,'cpd').textContent,'−$16.00');
  assert.equal(metric('td',r,'cpr').textContent,'$8.00');
  assert.equal(metric('td',r,'cpi').textContent,'—');
  assert.equal(metric('td',r,'installs').textContent,'—');
});
test('Stats search combines buyer, creative, GEO, sub1 and scoped account identifiers',()=>{
  const {searchIndex,searchTerms,matchesSearch}=display();
  const shared={buyer:'minon',assistant:'lance',geo:'INML',creative:'camry'};
  const personal={...shared,sub1:'INML_CBO5323_camry_inml_minon_lance_2026-12-28',
    accounts:[{name:'Demo Account',id:'act_301',campaignIds:['9898']}]};
  const matches=(r,q)=>matchesSearch({search:searchIndex(r)},searchTerms(q));
  for(const q of ['camry minon','MINON  camry INML','lance,camry','CBO5323','sub1='+personal.sub1,'demo 301','9898','']){
    assert.equal(matches(personal,q),true,q);
  }
  assert.equal(matches(personal,'camry deo'),false);
  assert.equal(matches(shared,'camry minon INML'),true);
  assert.equal(matches(shared,'9898'),false);
});

test('Unique tracker clicks without leads are installs for personal and team reports',()=>{
  const {rates,sum,metric}=display();
  const sub='INTL_CBO5022_ubili_intl_minon_2026-12-31';
  const event={groups:[{value:sub}],metrics:{clicks:{today:7},ucCampaign:{today:'3'},leads:{today:0},regs:{today:0}}};
  const campaigns=['0.40','0.41'].map((spend,i)=>({name:sub,spend,campaignId:String(i+1)}));
  const data=aggregate([event],[...campaigns,campaigns[0]]);
  const personal=rates(data.rows[0]),team=rates(teamBreakdown(data).rows[0]);
  for(const r of [personal,team,sum([personal]),sum([team])]){
    for(const tag of ['td','strong']){
      assert.equal(String(metric(tag,r,'installs').textContent),'3');
      assert.equal(metric(tag,r,'spend').textContent,'$0.81');
      assert.equal(metric(tag,r,'cpi').textContent,'$0.27');
      assert.equal(metric(tag,r,'regs').textContent,'—');
      assert.equal(metric(tag,r,'cpr').textContent,'−$0.81');
    }
  }
});

test('The TL filter keeps the individual buyer options and matches the buyer field only',()=>{
  const ctx=display();
  vm.runInContext("buyerGroups=[{lead:'minon',buyers:['minon','puzhuk']}]",ctx);
  const rows=[{buyer:'minon'},{buyer:'puzhuk'},{buyer:'puzhuk2'},{buyer:'deo',assistant:'puzhuk'}];
  const select=key=>rows.filter(row=>ctx.matchesBuyer(row,key)).map(row=>row.buyer);
  assert.deepEqual(select('tl:minon'),['minon','puzhuk']);
  assert.deepEqual(select('minon'),['minon']);
  assert.deepEqual(select('puzhuk'),['puzhuk']);
  assert.deepEqual(select('tl:other'),[]);
  assert.equal(select('').length,4);
});

test('Relative periods roll over in UTC+3 and manual dates do not move',()=>{
  const source=fs.readFileSync(require.resolve('../public/campaign-stats.js'),'utf8');
  let now=Date.parse('2028-02-28T20:59:59Z'),preset='tomorrow';
  const fields={from:{},to:{}};
  const ctx={Date:class extends Date{static now(){return now;}},$:id=>fields[id],
    view:{querySelector:()=>preset?{dataset:{days:preset}}:null}};
  vm.runInNewContext(source.slice(source.indexOf('const dateFormat='),source.indexOf('const dollars='))+
    source.slice(source.indexOf('function syncPeriod('),source.indexOf('function renderReport(')),ctx);
  const range=()=>{ctx.syncPeriod();return [fields.from.value,fields.to.value];};
  assert.deepEqual(range(),['2028-02-29','2028-02-29']);
  assert.equal(ctx.validPeriod(),'');
  assert.equal(fields.to.max,'2028-02-29');
  now+=1000;
  assert.deepEqual(range(),['2028-03-01','2028-03-01']);
  preset='1';assert.deepEqual(range(),['2028-02-29','2028-02-29']);
  preset='0';assert.deepEqual(range(),['2028-02-28','2028-02-28']);
  preset='7';assert.deepEqual(range(),['2028-02-23','2028-02-29']);
  preset=null;fields.to.value='2028-03-01';
  assert.deepEqual(range(),['2028-02-23','2028-03-01']);
  assert.equal(ctx.validPeriod(),'');
  fields.to.value='2028-03-02';
  assert.match(ctx.validPeriod(),/завтра/);
});

test('Revenue includes late events once across personal, assistant and team views without changing FB spend',()=>{
  const {applyAccountStatus,reportScope}=require('../campaign-stats');
  const ctx=display();
  const source=fs.readFileSync(require.resolve('../public/campaign-stats.js'),'utf8');
  ctx.isOpen=()=>false;
  vm.runInContext(source.slice(source.indexOf('function compare('),source.indexOf('// One floating panel')),ctx);
  const buyer={role:'buyer',display_name:'minon',id:'b'};
  const assistant={role:'assistant',id:'a',display_name:'seva',workspace_id:'b'};
  const roster=[buyer,assistant];
  const tag=(id,owner='minon')=>'NL_CBO'+id+'_story_nl_'+owner+'_2026-12-28';
  const event=(value,revenue,sales)=>({groups:[{value}],metrics:{
    revenue:{today:revenue},sales:{today:sales},ucCampaign:{today:3},clicks:{today:5},regs:{today:1}}});
  const events=[event(tag(1),192,12),...[64,48,48,32,15,16,16,16].map((amount,i)=>
    event(tag(i+2,i===0?'minon_seva':'minon'),amount,Math.ceil(amount/16))),
    event(tag(10,'deo'),10,1),event('unknown',99,1)];
  const ads=[{name:tag(1),campaignId:'a',spend:60},{name:tag(1),campaignId:'b',spend:22.43}];
  const report=applyAccountStatus(aggregate(events,ads,82.43),[]);
  const mine=reportScope(report,buyer,roster).rows;
  const team=reportScope(report,buyer,roster,true).rows.filter(r=>r.buyer==='minon');
  assert.equal(report.audit.included,82.43);
  assert.deepEqual(reportScope(report,assistant,roster).rows.map(r=>r.revenue),[64]);
  for(const rows of [mine,team]){
    const t=ctx.sum(rows);
    assert.deepEqual([t.spend,t.revenue,t.deposits,t.profit,t.cpd],[82.43,447,28,364.57,82.43/28]);
    assert.equal(t.roi,364.57/82.43);
    assert.equal(t.epc,447/45);
  }
  assert.ok(team.every(r=>!r.accounts&&!r.sub1));
  assert.equal(mine.filter(r=>r.active).length,0);
  const closed=ctx.personalRows(mine);
  assert.equal(closed.length,2);
  assert.equal(closed[1].revenue,255);
  assert.equal(closed[1].deposits,16);
  ctx.isOpen=()=>true;
  assert.equal(ctx.personalRows(mine).length,10);
  const withSpend=aggregate(events,[...ads,{name:tag(2,'minon_seva'),spend:1}]);
  assert.equal(ctx.sum(reportScope(withSpend,buyer,roster).rows).revenue,447);
});
