const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function snippet(file,start,end){
  const src=fs.readFileSync(file,'utf8');
  return src.slice(src.indexOf(start),src.indexOf(end,src.indexOf(start)));
}
test('Buyer and assigned assistant share link IDs only, independently of canvas',()=>{
  const scope={};
  vm.runInNewContext(snippet('server.js','function workspaceFor','function canEditEntity'),scope);
  const buyer={user:{id:'a',role:'buyer'}};
  const assistant={user:{id:'x',role:'assistant'},canvasId:'b',assignedBuyer:'a'};
  const key=req=>scope.entityIdFor(req,'linkBuilder','settings');
  assert.equal(key(buyer),key(assistant));
  assert.notEqual(key({user:{id:'b',role:'buyer'}}),key(assistant));
  assert.equal(scope.entityWorkspaceFor(assistant,'creativeTextDoc'),'private:x');
  assert.equal(scope.entityWorkspaceFor(assistant,'task'),'b');
  assert.equal(scope.linkWorkspace({...assistant,assignedBuyer:null}),null);
});
test('Retired links are not generated and active templates keep their parameters',()=>{
  const scope={cleanAssistantTag:()=>'',buyerAssistantTag:()=>'',linkBuilderCode:()=>1234};
  vm.runInNewContext(snippet('public/app.js','const supportedPlatform=', 'const platformOf=')+snippet('public/app.js','function linkBuilderSub1','async function copyBuilderText')+';this.key=domainKey',scope);
  const row={buyer:'joe',geo:'NL',date:'2026-12-19',domain:'example.test/',pixel:'123456',sub9:'987'};
  const url=()=>scope.linkBuilderUrl({name:'demo'},row);
  assert.equal(scope.key(row.platform),'domains');
  assert.match(url(),/sub1=NL_CBO1234_demo_nl_joe_2026-12-19&.*&sub9=987&fbp=123456$/);
  row.platform='SkakApp';
  assert.equal(url(),'');
  row.platform='7kWTF';
  scope.cleanAssistantTag=tag=>tag;
  row.assistantTag='helper';
  assert.match(url(),/sub1=NL_CBO1234_demo_nl_joe_helper_2026-12-19&/);
  row.sub9='';
  assert.equal(url(),'');
  row.sub9='987';
  row.pixel='';
  assert.equal(url(),'');
});
test('Minon preset update retains pixel, assistant and shared sub9 assignments',()=>{
  const {updateMinon}=require('../minon-sub9');
  const settings={options:{buyers:[{buyer:'Minon',sub9:'7228',pixel:'123',assistantTag:'tag'},{buyer:'another',sub9:'7228'}],sub9:['7228']},defaults:{buyer:'minon',sub9:'7228'}};
  updateMinon(settings);
  assert.deepEqual(settings.options.buyers,[{buyer:'Minon',sub9:'7238',pixel:'123',assistantTag:'tag'},{buyer:'another',sub9:'7228'}]);
  assert.equal(settings.defaults.sub9,'7238');
  assert.deepEqual(settings.options.sub9,['7238','7228']);
  settings.options.buyers.pop();
  updateMinon(settings);
  assert.deepEqual(settings.options.sub9,['7238']);
});
test('Each story GEO allows one link per platform, including legacy and pending rows',()=>{
  const doc={id:'story',variations:[{id:'v'}]};
  const rows=['NL','DE','SI'].map(geo=>({geo,id:geo,dubTarget:'target',dubUrl:'https://go.test/'+geo}));
  const ctx={state:{linkBuilders:[{storyDocId:doc.id,rows}]},supportedPlatform:v=>!v||v==='7kWTF'||v==='LinkiGroup',linkBuilderUrl:()=> 'target',cleanShortLink:url=>url};
  vm.runInNewContext(snippet('public/app.js','function storyGeo(','function storyMacro('),ctx);
  assert.equal(ctx.storyIndex(doc,'SkakApp').size,0);
  assert.equal(ctx.storyIndex(doc,'LinkiGroup').size,3);
  rows.push({id:'s',platform:'SkakApp',geo:'nl'});
  assert.equal(ctx.storyIndex(doc,'SkakApp').has('NL'),false);
  assert.equal(ctx.storyIndex(doc,'7kWTF').size,0);
  rows.push({id:'seven',platform:'7kWTF',geo:'NL'});
  assert.equal(ctx.storyIndex(doc,'7kWTF').get('NL').id,'seven');
  assert.equal(ctx.storyIndex(doc,'LinkiGroup').get('NL').id,'NL');
  assert.equal(ctx.storyIndex(doc,'SkakApp').has('DE'),false);
});
test('Retired platform is absent in both forms and rejected before shortening',()=>{
  assert.doesNotMatch(fs.readFileSync('public/index.html','utf8'),/skak/i);
  const prepare=require('../link-target');
  const target=new URL('https://example.test/?fbp=123&sub1=test&sub7=x&sub8=y&sub9=987');
  assert.throws(()=>prepare(target,{platform:'SkakApp'}),/недоступна/);
  assert.throws(()=>prepare(target,{referenceId:'old'}),/Обнови/);
});
test('Auto-fill only the first macro once per variation, even after reload',()=>{
  const ctx={activeTextDoc:()=>null,isDefaultText:item=>item.isDefault,savedStoryLinks:()=>[{geo:'NL',url:'https://go.test/old'}],storyGeo:v=>v.toUpperCase()};
  vm.runInNewContext(snippet('public/app.js','function storyMacro(','function renderManualHistory('),ctx);
  const first={title:'NL',content:'{{LINK}} and {{link}}'};
  const second={title:'DE',content:'{{LINK}}'};
  const doc={id:'demo',variations:[first,second]};
  assert.equal(ctx.fillStory(doc,'NL','https://go.test/a'),true);
  assert.equal(first.content,'https://go.test/a and {{link}}');
  const saved=structuredClone(first);
  saved.content='{{LINK}}';
  assert.equal(ctx.applyStoryUrl(doc,saved,'https://go.test/b'),false);
  assert.equal(saved.content,'{{LINK}}');
  assert.equal(ctx.applyStoryUrl(doc,saved,'https://go.test/b',true),true);
  assert.equal(ctx.fillStory(doc,'DE','https://go.test/c'),true);
  assert.equal(ctx.applyStoryUrl(doc,{title:'NL',content:'https://go.test/old {{link}}'},'https://go.test/d'),false);
  assert.equal(ctx.applyStoryUrl(doc,{isDefault:true,content:'{{link}}'},'https://go.test/d',true),false);
});
test('LinkiGroup routing takes precedence over a stale SkakApp preset',()=>{
  const options={domains:['https://linki.test/'],skakDomains:['https://lucknrf.live/','skak.test']};
  const ctx={URL,linkBuilderOptions:()=>options};
  vm.runInNewContext(snippet('public/app.js','function domainHost(','  function alignDomain(')+snippet('public/app.js','const supportedPlatform=', 'const platformOf='),ctx);
  assert.equal(ctx.knownPlatform('https://LUCKNRF.live/',options),'LinkiGroup');
  assert.equal(ctx.knownPlatform('linki.test',options),'LinkiGroup');
  assert.equal(ctx.knownPlatform('https://skak.test/',options),'');
  assert.equal(ctx.formPlatform(),'LinkiGroup');
  const prepare=require('../link-target');
  const url=new URL('https://lucknrf.live/?sub1=BG_CBO2091_morg_bg_deo_lancer_2026-12-19&sub7={{campaign.id}}&sub8={{adset.id}}');
  assert.throws(()=>prepare(url,{platform:'SkakApp'}),/sub9/);
  url.searchParams.delete('sub7');url.searchParams.delete('sub8');url.searchParams.set('sub9','7909');
  assert.equal(prepare(url,{platform:'LinkiGroup'}),null);
});
test('7kWTF uses pixelId, generated sub1 and buyer sub9, preserving Meta macros',()=>{
  const ctx={cleanAssistantTag:x=>x,buyerAssistantTag:()=>'',linkBuilderCode:()=>8285};
  vm.runInNewContext(snippet('public/app.js','const supportedPlatform=', 'const platformOf=')+snippet('public/app.js','function linkBuilderSub1','async function copyBuilderText'),ctx);
  const row={geo:'NL',platform:'7kWTF',pixel:'123456',sub9:'7238',date:'2026-12-19',buyer:'minon'};
  const params=ctx.linkBuilderParams({name:'devochka'},row);
  const sub1='NL_CBO8285_devochka_nl_minon_2026-12-19';
  assert.equal(params,'pixelId=123456&sub1='+sub1+'&sub2={{adset.name}}&sub3={{ad.name}}&sub4={{ad.id}}&sub5={{placement}}&sub6=extra_data&sub7={{campaign.id}}&sub8={{adset.id}}&sub9=7238');
  const target=new URL('https://example.test/?'+params);
  assert.equal(require('../link-target')(target,{platform:row.platform,sub1}),sub1);
  assert.equal(target.search,'?'+params);
});
test('7kWTF and LinkiGroup switch with the pixel field directly in the launch form',()=>{
  const label={firstChild:{}};
  const pixel={closest:selector=>selector==='label'?label:null,options:[{}],value:'123456'};
  const fields={lbDefaultPixel:pixel,lbDefaultDomain:{},lbPlatform:{},lbFormat:{}};
  const scope={
    document:{getElementById:id=>fields[id]},
    linkBuilderOptions:()=>({sevenDomains:[],domains:[]}),
    linkBuilderDefaults:()=>({}),
    formDomain:platform=>platform+'.test',
    closeBuilderDomainMenu(){}
  };
  vm.runInNewContext(snippet('public/app.js','const supportedPlatform=',"for(const prefix of ['lb','storyBuilder'])"),scope);
  for(const platform of ['7kWTF','LinkiGroup']){
    fields.lbPlatform.value=platform;
    scope.syncPlatform('lb',true);
    assert.equal(pixel.required,platform==='7kWTF');
    assert.equal(pixel.value,'123456');
    assert.equal(label.firstChild.textContent,platform==='7kWTF'?'Pixel / pixelId':'Pixel / fbp');
    assert.equal(fields.lbDefaultDomain.value,platform+'.test');
  }
});

function domainContext(){
  const settings={};
  const ctx={linkBuilderSettings:()=>settings,saveState:()=>{},uid:()=>1,cleanAssistantTag:tag=>tag};
  const source=(from,to)=>snippet('public/app.js',from,to);
  vm.runInNewContext(
    source('function domainNoteKey(','function renderGeoDomains(')+
    source('function storyGeo(','function storyIndex(')+
    source('function isDefaultText(','function ensureDefaultText(')+
    source('function makeLinkRow(','function linkBuilderRowHtml('),ctx);
  return ctx;
}
test('Destination notes are searchable labels, scoped to platform and independent of URL values',()=>{
  const ctx=domainContext();
  ctx.saveDomainNote('domains','link.test','link.test','  NL & DE  ');
  ctx.saveDomainNote('sevenDomains','link.test','link.test','IT');
  assert.equal(ctx.domainLabel('domains','https://LINK.test/'),'https://LINK.test/ — NL & DE');
  ctx.saveDomainNote('domains','link.test','new.test','NL');
  assert.equal(ctx.domainLabel('domains','link.test'),'link.test');
  assert.equal(ctx.domainNote('domains','new.test'),'NL');
  ctx.saveDomainNote('domains','new.test','new.test','  ');
  assert.equal(ctx.domainNote('domains','new.test'),'');
  assert.equal(ctx.domainNote('sevenDomains','link.test'),'IT');
});
test('Mixed GEO batches preserve default domains, skip originals, and isolate variations and launch drafts',()=>{
  const ctx=domainContext(),platform='LinkiGroup';
  const doc={id:'doc',variations:[{title:'Default'},{title:' NL '},{title:'nl'},{title:'de'},{title:'nleu'},{title:'PL',archivedAt:1}]};
  const variants=ctx.storyVariants(doc);
  assert.deepEqual([...variants.keys()],['NL','DE','NLEU']);
  const item=variants.get('NL');
  const values={domain:'main.test',buyer:'a',assistantTag:'b',date:'2026-12-20',pixel:'123',sub9:'456',platform};
  const row=(geo,story=true)=>ctx.geoRow(geo,values,ctx.geoPreferences(story,doc,variants.get(geo),geo,platform));
  ctx.saveGeoPreferences(true,doc,item,'NL',platform,{domain:'other.test',mmDomain:'go.test'});
  ctx.saveDomainNote('domains','other.test','other.test','NL & DE');
  assert.equal(row('NL').domain,'other.test');
  assert.equal(row('NL').mmDomain,'go.test');
  assert.equal(row('DE').domain,'main.test');
  assert.equal(row('DE').mmDomain,undefined);
  assert.equal(ctx.geoPreferences(true,doc,item,'NL','7kWTF').domain,undefined);
  assert.equal(row('NL',false).domain,'other.test');
  ctx.saveGeoPreferences(false,doc,item,'NL',platform,{domain:'',mmDomain:'short.test'});
  assert.equal(row('NL',false).domain,'main.test');
  assert.equal(row('NL',false).mmDomain,'short.test');
  assert.equal(row('NL').mmDomain,'go.test');
  ctx.saveGeoPreferences(true,doc,item,'NL',platform,{});
  values.domain='updated.test';
  assert.equal(row('NL').domain,'updated.test');
  assert.equal(item.linkDomains,undefined);
});

test('Opening the domain picker shows all platform domains before filtering by note or address',()=>{
  const ctx=domainContext();
  const options={domains:['linki.test'],sevenDomains:['main.test','second.test']};
  ctx.linkBuilderOptions=()=>options;
  ctx.isLinkiHost=()=>false;
  ctx.state={linkBuilders:[{rows:[
    {domain:'third.test',platform:'7kWTF'},{domain:'MAIN.TEST',platform:'7kWTF'}
  ]},{rows:[{domain:'retired.test',platform:'SkakApp'}]}]};
  const source=(from,to)=>snippet('public/app.js',from,to);
  vm.runInNewContext(source('const supportedPlatform=', 'const platformOf=')+
    source('function domainChoices(','function bindDomainPicker(')+
    source('function collectLaunchDomains(','function renderLinkBuilder('),ctx);
  ctx.saveDomainNote('sevenDomains','second.test','second.test','Tier-3');
  ctx.collectLaunchDomains();
  ctx.collectLaunchDomains();
  const values=(platform,query)=>Array.from(ctx.domainChoices(platform,query),o=>o.value);
  assert.deepEqual(values('7kWTF'),['main.test','second.test','third.test']);
  assert.deepEqual(values('7kWTF','tier-3'),['second.test']);
  assert.deepEqual(values('7kWTF','THIRD'),['third.test']);
  assert.deepEqual(values('LinkiGroup'),['linki.test']);
});

function pullContext(builders){
  const ctx={state:{linkBuilders:builders},linkBuilderUrl:()=> 'target',isDefaultText:item=>item.isDefault};
  const source=(from,to)=>snippet('public/app.js',from,to);
  vm.runInNewContext(source('const supportedPlatform=', 'const platformOf=')+
    source('function cleanShortLink(','function storyIndex(')+
    source('function storyMacro(','// Older automatic')+
    source('function storyPullPlan(','function pullStoryLinks('),ctx);
  return ctx;
}
test('Pull resolves ready links across platforms by file and exact GEO, ignoring pending rows',()=>{
  const doc={id:'story',title:'Example',variations:['mx','CL','AR','PE','BO','MXEU'].map(title=>({title,id:title,content:'{{ LINK\u00a0}}'}))};
  const row=(geo,platform,url)=>({id:geo,geo,platform,dubUrl:url,dubTarget:'target'});
  const ctx=pullContext([
    {storyDocId:'story',name:'custom naming',rows:[
      row('MX','7kWTF','https://go.test/mx?tracking=1'),row('CL','7kWTF',''),
      row('PE','LinkiGroup',''),{...row('BO','7kWTF','https://go.test/bo'),dubTarget:'old'}
    ]},
    {name:' example ',rows:[row('CL','LinkiGroup','https://go.test/cl'),row('MX','LinkiGroup','https://go.test/other'),row('MXEU','SkakApp','https://go.test/retired')]},
    {settings:{manualDubLinks:[{story:JSON.stringify(['story','AR']),name:'custom',geo:'AR',url:'https://go.test/ar'}]}}
  ]);
  const plan=ctx.storyPullPlan(doc);
  assert.equal(plan.groups.get('MX').selected.url,'https://go.test/mx');
  assert.equal(plan.groups.get('CL').selected.url,'https://go.test/cl');
  assert.equal(plan.groups.get('AR').selected.url,'https://go.test/ar');
  assert.deepEqual([...plan.missing],['MXEU']);
  assert.deepEqual([...plan.pending],['PE']);
  assert.deepEqual([...plan.changed],['BO']);
});
test('Pull asks about distinct URLs and same-named files, respecting previous choices and skipped texts',()=>{
  const doc={id:'d',title:'Story',variations:[
    {id:'default',isDefault:true,title:'Default',content:'{{link}}'},
    {id:'old',archivedAt:123,title:'NL',content:'{{link}}'},
    {id:'one',title:'MX',content:'{{link}}'},{id:'two',title:'CL',content:'{{LINK}}'},
    {id:'three',title:'CO',content:'text'},{id:'four',title:'UK',content:'https://go.test/x',linkInserted:true}
  ]};
  const row=(id,geo,platform)=>({id,geo,platform,dubUrl:'https://go.test/'+id,dubTarget:'target'});
  const ctx=pullContext([
    {storyDocId:'d',rows:[row('a','MX','LinkiGroup'),row('b','MX','7kWTF'),row('b','MX','7kWTF')]},
    {storyDocId:'other',name:'Story',rows:[row('c','CL','LinkiGroup')]}
  ]);
  const plan=ctx.storyPullPlan(doc);
  assert.equal(plan.groups.get('MX').links.size,2);
  assert.equal(plan.groups.get('MX').selected,undefined);
  assert.equal(plan.groups.get('CL').selected,undefined);
  assert.equal(plan.inserted,1);
  assert.equal(plan.withoutMacro,1);
  assert.equal(plan.missing.length,0);
  doc.variations[2].savedLinkId='b';
  assert.equal(ctx.storyPullPlan(doc).groups.get('MX').selected.id,'b');
});
test('The story restores a destination independently of a short domain and checks GEO overrides',()=>{
  const options={domains:['shrtlink.top','landing.test'],sevenDomains:['seven.test']};
  const ctx={URL,linkBuilderOptions:()=>options};
  vm.runInNewContext(snippet('public/app.js','function domainHost(','  function alignDomain(')+snippet('public/app.js','const supportedPlatform=', 'const platformOf='),ctx);
  const defaults={platform:'7kWTF',domain:'seven.test'};
  assert.equal(ctx.formPlatform(defaults),'7kWTF');
  assert.equal(ctx.storyDestination('LinkiGroup',defaults,['shrtlink.top']),'landing.test');
  const item={title:'1',linkDomains:{LinkiGroup:{mmDomain:'shrtlink.top'}}};
  assert.equal(ctx.missingDestinations([item],'LinkiGroup','').length,1);
  assert.equal(ctx.missingDestinations([item],'LinkiGroup','landing.test').length,0);
  item.linkDomains.LinkiGroup.domain='override.test';
  assert.equal(ctx.missingDestinations([item],'LinkiGroup','').length,0);
  assert.equal(ctx.missingDestinations([item],'7kWTF','').length,1);
});

test('Existing short links remain copyable and unsent rows use MM Team only',()=>{
  const ctx={shortPending:new Set(),linkBuilderUrl:()=> 'target',shortLinkLabel:String,
    escapeHtml:String,escapeHtmlAttr:String,domainNote:()=>'',domainKey:()=>'',buyerAssistantTag:()=>'',todayStr:()=>''};
  vm.runInNewContext(snippet('public/app.js','function linkBuilderRowHtml(','const LINK_DICTIONARY_META=')+
    snippet('public/app.js','function cleanShortLink(','function storyIndex('),ctx);
  const row={id:'row',shortProvider:'dub',dubDomain:'old.test'};
  const render=()=>ctx.linkBuilderRowHtml({id:'creative'},row);
  assert.match(render(),/Создать в MM Team/);
  Object.assign(row,{dubTarget:'target',dubUrl:'https://old.test/abc'});
  assert.match(render(),/Копировать короткую/);
  assert.ok(render().includes(row.dubUrl));
  assert.doesNotMatch(render(),/Создать в MM Team/);
  assert.doesNotMatch(fs.readFileSync('public/index.html','utf8'),/dub/i);
  assert.doesNotMatch(fs.readFileSync('server.js','utf8'),/api[.]dub[.]co|shortener\/dub|DUB_API_KEY/);
});
test('Both shortening flows send only to the TraffBraza team route and save its URL',async()=>{
  const paths=[],creative={id:'x',rows:[]};
  const ctx={URL,state:{},shortPending:new Set(),mmDomains:['go.test'],linkBuilderUrl:()=> 'target',
    linkBuilderSub1:()=> 'sub',knownPlatform:()=>null,linkBuilderOptions:()=>({}),getLinkCreative:()=>creative,
    textDocById:()=>null,saveState(){},shortenerCanvasQuery:()=>'?canvas=demo',
    fetch:async(path,opts)=>{
      paths.push(path);
      assert.equal(JSON.parse(opts.body).domain,'go.test');
      return {json:async()=>({shortUrl:'https://go.test/result'})};
    }};
  vm.runInNewContext(snippet('public/app.js','function storeShort(','function renderMMQueue('),ctx);
  for(const source of ['story','launch']){
    const row={id:source,mmDomain:'go.test',sub9:'123',shortProvider:'dub'};
    creative.rows.push(row);
    await ctx.createMMRow(creative,row,source);
    assert.equal(row.shortProvider,'mm');
    assert.equal(row.dubUrl,'https://go.test/result');
  }
  assert.deepEqual(paths,['/api/shortener/traffbraza/story?canvas=demo','/api/shortener/traffbraza/launch?canvas=demo']);
});
