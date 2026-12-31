const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {aggregate}=require('../campaign-stats');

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
  const empty=rates(row(12.50,{ucCampaign:5}));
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
    assert.equal(r.cpi,2.5);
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
  assert.equal(metric('td',r,'installs').textContent,'1');
});
