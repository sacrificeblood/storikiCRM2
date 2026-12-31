const test=require('node:test');
const assert=require('node:assert/strict');
const tb=require('../traffbraza');

const env={TRAFFBRAZA_API_KEY:'fake-secret-for-test',TRAFFBRAZA_SHORTLINK_URL:'https://api.example.test/create'};
const target='https://example.test/?sub1=MX_CBO1023_test_mx_2026-12-31&sub2={{adset.name}}&sub3=a%2Fb&sub9=234';
const short='https://go.test/AbCd';
test('TraffBraza status hides credentials and missing configuration cannot send a request',async()=>{
  assert.equal(tb.status(env).configured,true);
  assert.equal(JSON.stringify(tb.status(env)).includes(env.TRAFFBRAZA_API_KEY),false);
  let n=0;
  for(const config of [{},{TRAFFBRAZA_API_KEY:env.TRAFFBRAZA_API_KEY},{...env,TRAFFBRAZA_SHORTLINK_URL:'http://api.example.test'}, {...env,TRAFFBRAZA_SHORTLINK_URL:'https://user:p@example.test'}]){
    assert.equal(tb.status(config).configured,false);
    assert.equal((await tb.shorten(target,config,()=>n++)).status,503);
  }
  for(const url of ['javascript:alert(1)','https://user:pass@host.test',null,'https://site.test/'+'x'.repeat(8000)]){
    assert.equal((await tb.shorten(url,env,()=>n++)).status,400);
  }
  assert.equal(n,0);
});
test('TraffBraza receives only the original URL, with no rewriting of macros or sub parameters',async()=>{
  let request;
  const reply=await tb.shorten(target,env,async(url,options)=>{
    request={url,...options};
    return Response.json({data:{short_url:short}});
  });
  assert.equal(request.url,env.TRAFFBRAZA_SHORTLINK_URL);
  assert.equal(request.headers.Authorization,'Bearer '+env.TRAFFBRAZA_API_KEY);
  assert.equal(request.redirect,'error');
  assert.equal(request.method,'POST');
  assert.deepEqual(JSON.parse(request.body),{url:target});
  assert.deepEqual(reply,{status:200,shortUrl:short});
});
test('TraffBraza mapping supports raw API key headers and a named nested result',async()=>{
  const config={...env,TRAFFBRAZA_AUTH_HEADER:'X-API-Key',TRAFFBRAZA_URL_FIELD:'long_url',TRAFFBRAZA_RESULT_FIELD:'result.link'};
  let request;
  const reply=await tb.shorten(target,config,async(url,options)=>{
    request=options;
    return Response.json({result:{link:short}});
  });
  assert.equal(request.headers['X-API-Key'],env.TRAFFBRAZA_API_KEY);
  assert.deepEqual(JSON.parse(request.body),{long_url:target});
  assert.equal(reply.shortUrl,short);
});
test('TraffBraza errors do not expose upstream data, accept unsafe URLs or retry a create',async()=>{
  for(const response of [new Response(env.TRAFFBRAZA_API_KEY,{status:401}),new Response('',{status:429}),new Response('html'),Response.json({short_url:target}),Response.json({shortUrl:'javascript:alert(1)'}),Response.json({shortLink:short+env.TRAFFBRAZA_API_KEY}),null]){
    let calls=0;
    const result=await tb.shorten(target,env,async()=>{calls++;if(!response)throw Error(env.TRAFFBRAZA_API_KEY);return response;});
    assert.equal(calls,1);
    assert.equal(result.status,response?.status===429?429:502);
    assert.equal(JSON.stringify(result).includes(env.TRAFFBRAZA_API_KEY),false);
    assert.equal(result.shortUrl,undefined);
  }
});

test('CRM-TB checks its documented API and lists only short-link domains from the selected team',async()=>{
  const calls=[];
  const replies=[
    {user:{id:101,email:'private@example.test'},teams:{42:{id:42,name:'Test'}}},
    {domains:[{name:'a.test',purpose:'DOMAIN_PURPOSE_SHORT_LINK'},{name:'b.test',purpose:'DOMAIN_PURPOSE_TRACKER'}],pagination:{totalPages:2}},
    {domains:[{name:'c.test',purpose:3},{name:'old.test',purpose:3,archivedAt:'2026-01-01'}],pagination:{totalPages:2}}
  ];
  const info=await tb.inspectConnection({TRAFFBRAZA_API_KEY:env.TRAFFBRAZA_API_KEY},async(url,options)=>{
    calls.push({url,...options});
    return Response.json(replies.shift());
  });
  assert.equal(info.connected,true);
  assert.equal(info.configured,false);
  assert.equal(info.stage,'ready');
  assert.deepEqual(info.domains,['a.test','c.test']);
  assert.equal(calls[0].url,'https://api-external.prod.4tm.im/urm/me');
  assert.equal(calls[1].url,'https://api-external.prod.4tm.im/tracker/domains/list');
  assert.equal(calls[1].headers['X-Team-Id'],'42');
  assert.equal(calls[1].headers.Authorization,'Bearer '+env.TRAFFBRAZA_API_KEY);
  assert.equal(calls[1].redirect,'error');
  assert.equal(calls[0].method,'POST');
  assert.deepEqual(JSON.parse(calls[2].body),{page:2,pageSize:100,filter:{purposes:['DOMAIN_PURPOSE_SHORT_LINK']}});
  assert.doesNotMatch(JSON.stringify(info),/fake-secret|private@/);
});
test('Multiple teams require a selection and never load domains from an arbitrary team',async()=>{
  const results=[{user:{id:9}},{list:[{id:1,name:'One'},{id:2,name:'Two'}]}];
  const info=await tb.inspectConnection(env,async()=>Response.json(results.shift()));
  assert.equal(info.connected,true);
  assert.equal(info.stage,'teams');
  assert.equal(info.configured,false);
  assert.match(info.message,/Выбери команду/);
});
test('Access errors report the stage and status without leaking API details',async()=>{
  const result=await tb.inspectConnection(env,async()=>new Response(env.TRAFFBRAZA_API_KEY,{status:401}));
  assert.equal(result.connected,false);
  assert.equal(result.code,401);
  assert.equal(result.stage,'account');
  assert.doesNotMatch(JSON.stringify(result),/fake-secret/);
  const denied=await tb.inspectConnection(env,async url=>url.endsWith('/me')?
    Response.json({user:{id:1},teams:{1:{id:1,name:'One'}}}):new Response('',{status:403}));
  assert.equal(denied.connected,true);
  assert.equal(denied.stage,'domains');
  assert.equal(denied.configured,false);
  assert.equal(denied.code,403);
});

test('Team selector checks membership, respects a pinned team and scopes domains',async()=>{
  const calls=[];
  const send=async(url,options)=>{
    if(url.endsWith('/me'))return Response.json({user:{id:9},teams:{1:{id:1,name:'One'},2:{id:2,name:'Two'}}});
    calls.push(options.headers['X-Team-Id']);
    return Response.json({domains:[{name:'two.test',purpose:3}]});
  };
  const ok=await tb.inspectConnection(env,send,'2');
  assert.deepEqual(ok.domains,['two.test']);
  assert.equal(ok.teamId,2);
  const invalid=await tb.inspectConnection(env,send,'9');
  assert.equal(invalid.configured,false);
  const forbidden=await tb.inspectConnection({...env,TRAFFBRAZA_TEAM_ID:'1'},send,'2');
  assert.equal(forbidden.configured,false);
  assert.deepEqual(forbidden.teams,[{id:1,name:'One'}]);
  assert.deepEqual(calls,['2']);
});
test('Story catalog defaults to MM Team only and omits admin data',async()=>{
  const teams=[{id:1,name:'Another'},{id:2,name:'MM Team'}];
  const send=async(url,options)=>{
    if(url.endsWith('/me'))return Response.json({user:{id:1},teams});
    const name=options.headers['X-Team-Id']==='2'?'mm.test':'other.test';
    return Response.json({domains:[{name,purpose:3,status:'active'}]});
  };
  assert.deepEqual(tb.storyDomains(await tb.inspectConnection(env,send)),{domains:['mm.test']});
  assert.deepEqual(tb.storyDomains(await tb.inspectConnection(env,send,'1')).domains,[]);
  teams.push({id:3,name:'MM Team'});
  assert.deepEqual(tb.storyDomains(await tb.inspectConnection(env,send)).domains,[]);
  assert.deepEqual(tb.storyDomains(await tb.inspectConnection({...env,TRAFFBRAZA_TEAM_ID:'2'},send)),{domains:['mm.test']});
  teams.splice(1);
  assert.deepEqual(tb.storyDomains(await tb.inspectConnection(env,send)).domains,[]);
});
test('Prefer coinstrike-app.online only when supplied by the authorized catalog',()=>{
  const team={name:'MM Team',id:7};
  const info={stage:'ready',connected:true,teams:[team],teamId:team.id,domains:['a.test','coinstrike-app.online','z.test'],domainStatus:{'a.test':'active','coinstrike-app.online':'active','z.test':'active'}};
  assert.deepEqual(tb.storyDomains(info).domains,['coinstrike-app.online','a.test','z.test']);
  assert.deepEqual(tb.storyDomains({...info,domains:['a.test']}).domains,['a.test']);
  info.domainStatus['coinstrike-app.online']='awaiting_ns';
  assert.deepEqual(tb.storyDomains(info),{domains:['a.test','z.test'],unavailable:[{host:'coinstrike-app.online',why:'ожидает NS'}]});
});
const mm={teamId:21,teams:[{id:21,name:'MM Team'}],connected:true,stage:'ready',domains:['go.test'],domainStatus:{'go.test':'active'},domainIds:{'go.test':1078}};
test('MM Team uses observed create request, authenticated domain ID and matching nested response',async()=>{
  const result=await tb.createStoryLink(mm,'go.test',target,'test',async(url,options)=>{
    assert.equal(url,'https://api.prod.4tm.im/trpc/service.tracker.shortLink.createShortLink');
    assert.equal(options.headers['X-Team-Id'],'21');
    assert.equal(options.headers.Authorization,'Bearer test');
    assert.equal(options.redirect,'error');
    assert.equal(options.method,'POST');
    const input=JSON.parse(options.body);
    assert.deepEqual(input,{domainId:1078,targetUrl:target.replace('{{adset.name}}','%7B%7Badset.name%7D%7D'),name:'',notes:'',previewDescription:'',previewTitle:''});
    return Response.json({result:{data:{shortLink:{...input,shortUrl:'https://go.test/s/Demo'}}}});
  });
  assert.deepEqual(result,{status:200,shortUrl:'https://go.test/s/Demo'});
});
test('MM Team blocks inactive domains, reports denied credentials and avoids retry after uncertain responses',async()=>{
  let calls=0;
  const deny=async()=>{calls++;return new Response('private',{status:401});};
  const unknown=await tb.createStoryLink(mm,'other.test',target,'test',deny);
  assert.equal(unknown.status,422);assert.equal(calls,0);
  const denied=await tb.createStoryLink(mm,'go.test',target,'test',deny);
  assert.equal(denied.status,403);assert.equal(denied.safeToRetry,true);assert.equal(calls,1);
  const mismatch=await tb.createStoryLink(mm,'go.test',target,'test',async()=>Response.json({result:{data:{shortLink:{domainId:1078,targetUrl:target+'0',shortUrl:'https://go.test/s/abc'}}}}));
  assert.equal(mismatch.safeToRetry,false);assert.equal(mismatch.status,502);
});
