const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');
const source=name=>readFileSync(require.resolve('../mm-team-chrome/'+name+'.js'),'utf8');
const crm='https://storikicrm2-production-b33b.up.railway.app/';
const target='https://example.test/?sub1=NL_CBO4444_story_nl_deo_2026-12-30&sub2={{adset.name}}&sub9=7909';
const domain='shrtlink.top';
const shortUrl='https://shrtlink.top/s/Demo123';
function worker(){
  let receive,created,closed;
  const chrome={runtime:{onMessage:{addListener:fn=>receive=fn}},tabs:{
    onRemoved:{addListener(){}},create:async({url})=>{created=url;return {id:77};},
    remove:async id=>{closed=id;}
  }};
  vm.runInNewContext(source('worker'),{URL,crypto,chrome,setTimeout,clearTimeout});
  return {send:(msg,url=crm,id=1)=>new Promise(resolve=>{
    if(receive(msg,{url,tab:{id},frameId:0},resolve)!==true)resolve();
  }),opened:()=>created,closed:()=>closed};
}
test('MM Team extension only accepts a CRM request and one confirmation in the new tab',async()=>{
  const w=worker(),request={type:'create',job:{target,domain}};
  assert.equal(await w.send(request,'https://example.test/'),undefined);
  assert.equal(w.opened(),undefined);
  const result=w.send(request);
  const url=w.opened();
  assert.ok(url.startsWith('https://pmp.prod.4tm.im/short-links#lanos-'));
  assert.equal(url.includes('sub1'),false);
  const id=url.split('#lanos-')[1];
  assert.equal(await w.send({type:'ready',id},url,20),undefined);
  assert.equal((await w.send({type:'ready',id},url,77)).target,target);
  assert.equal(await w.send({type:'confirm',id},url,77),true);
  assert.equal(await w.send({type:'confirm',id},url,77),false);
  await w.send({type:'done',id,result:{shortUrl}},url,77);
  assert.equal((await result).shortUrl,shortUrl);
  assert.equal(w.closed(),77);
});
test('Form enters original macros, selects the exact host and only returns a matching row',async()=>{
  const w=worker();
  const response=w.send({type:'create',job:{target,domain}});
  const location=new URL(w.opened());
  await Promise.resolve();
  const node=(innerText,click)=>({innerText,click,getClientRects:()=>[1]});
  class Area{
    set value(v){this.entered=v;}
    get value(){return this.entered||'';}
    dispatchEvent(e){assert.equal(e.type,'input');}
  }
  const dest=new Area();
  let submitted=0;
  const host={focus(){},click(){}};
  const resultRow=url=>({...node(),cells:[
    {querySelector:()=>({textContent:url===target?shortUrl:'https://shrtlink.top/s/other'})},{},
    {querySelector:()=>({textContent:url})},node(domain)
  ]});
  const rows=[resultRow(target+'0')];
  const dialog={...node('Длинная ссылка'),querySelector:s=>s.startsWith('textarea')?dest:host,
    querySelectorAll:()=>[node('Создать',()=>{
      submitted++;assert.equal(dest.value,target);assert.equal(host.value,domain);
      rows.push(resultRow(target));
    })]};
  const document={querySelector:()=>({value:'MM Team (MM Team)'}),querySelectorAll:s=>({
    'button':[node('Создать короткую ссылку',()=>{})],
    'tbody tr':rows,'[role=dialog]':[dialog],
    '[role=listbox] [role=option]':[node('example.test'),node(domain,()=>{host.value=domain;})]
  })[s]};
  await vm.runInNewContext(source('form'),{document,location,URL,Event,HTMLTextAreaElement:Area,setTimeout,
    chrome:{runtime:{sendMessage:msg=>w.send(msg,location.href,77)}}});
  assert.equal((await response).shortUrl,shortUrl);
  assert.equal(submitted,1);
});
