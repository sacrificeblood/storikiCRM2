const test=require('node:test');
const assert=require('node:assert/strict');
const tb=require('../traffbraza');

const env={TRAFFBRAZA_API_KEY:'fake-secret-for-test'};
const target='https://example.test/?sub1=MX_CBO1023_[story]_mx_demo_2026-12-31&sub2={{adset.name}}&sub3=a%2Fb&sub9=234';
const short='https://go.test/AbCd';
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
  assert.deepEqual(JSON.parse(calls[2].body),{page:2,pageSize:50,filter:{purposes:['DOMAIN_PURPOSE_SHORT_LINK']}});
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
    return Response.json({domains:[{name,id:12,purpose:3,status:'active'}]});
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
const mm={teamId:746,teams:[{id:746,name:'MM Team'}],connected:true,stage:'ready',domains:['go.test'],domainStatus:{'go.test':'active'},domainIds:{'go.test':1078}};
test('MM Team loads only team 746 short domains, without needing profile access',async()=>{
  let calls=0;
  const send=async(url,opts)=>{
    calls++;
    assert.equal(url,'https://api-external.prod.4tm.im/tracker/domains/list');
    assert.equal(opts.headers['X-Team-Id'],'746');
    assert.equal(opts.headers.Authorization,'Bearer '+env.TRAFFBRAZA_API_KEY);
    assert.deepEqual(JSON.parse(opts.body),{page:1,pageSize:50,filter:{purposes:['DOMAIN_PURPOSE_SHORT_LINK']}});
    return Response.json({domains:[{name:'go.test',id:'1078',status:'DOMAIN_STATUS_ACTIVE',purpose:'DOMAIN_PURPOSE_SHORT_LINK'},
      {name:'gone.test',id:1,purpose:3,status:'active',archivedAt:'2026-01-01'},{name:'wait.test',id:2,purpose:3,status:'awaiting_ns'}]});
  };
  const info=await tb.inspectShortLinks(env,send);
  assert.equal(info.domainIds['go.test'],1078);
  assert.deepEqual(info.activeDomains,['go.test']);
  assert.deepEqual(tb.storyDomains(info),{domains:['go.test'],unavailable:[{host:'wait.test',why:'ожидает NS'}]});
  assert.equal((await tb.inspectShortLinks({},send)).connected,false);
  assert.equal((await tb.inspectShortLinks({...env,TRAFFBRAZA_TEAM_ID:'2'},send)).connected,false);
  assert.equal(calls,1);
});
test('MM Team posts exact domain ID and sub1 name, escapes brackets once and accepts shortLink.shortUrl',async()=>{
  let request;
  const result=await tb.createStoryLink(mm,'go.test',target,env.TRAFFBRAZA_API_KEY,async(url,options)=>{
    request={url,...options};
    return Response.json({shortLink:{shortUrl:short}});
  });
  assert.equal(request.url,'https://api-external.prod.4tm.im/tracker/short-links');
  assert.equal(request.headers['X-Team-Id'],'746');
  assert.equal(request.headers.Authorization,'Bearer '+env.TRAFFBRAZA_API_KEY);
  assert.equal(request.redirect,'error');
  assert.equal(request.method,'POST');
  assert.deepEqual(JSON.parse(request.body),{domainId:1078,targetUrl:target.replace('[story]','%5Bstory%5D').replace('{{adset.name}}','%7B%7Badset.name%7D%7D'),name:'MX_CBO1023_[story]_mx_demo_2026-12-31'});
  assert.deepEqual(result,{status:200,shortUrl:short});
});
test('Manual preview fields and 7kWTF escaped sub1 are preserved without leaking unknown fields',async()=>{
  let request;
  const value=target.replace('[story]','%5Bstory%5D')+'&sub7={{campaign.id}}&sub8={{adset.id}}';
  const result=await tb.createShortLink(mm,'go.test',value,{domainId:42,name:'Demo',previewTitle:'Title',previewDescription:'Description',teamId:1},env.TRAFFBRAZA_API_KEY,async(url,options)=>{
    request=JSON.parse(options.body);
    return Response.json({shortLink:{domainId:'1078',targetUrl:value.replaceAll('{','%7B').replaceAll('}','%7D'),shortUrl:'https://go.test/s/xyz'}});
  });
  assert.deepEqual(request,{name:'Demo',previewTitle:'Title',previewDescription:'Description',domainId:1078,targetUrl:value.replaceAll('{','%7B').replaceAll('}','%7D')});
  assert.equal(result.status,200);
});
test('Short-link permission check reads one row and never creates',async()=>{
  let request;
  const code=await tb.checkShortAccess(mm,env.TRAFFBRAZA_API_KEY,async(url,options)=>{
    request={url,...options};
    return Response.json({shortLinks:[]});
  });
  assert.equal(request.url,'https://api-external.prod.4tm.im/tracker/short-links/list');
  assert.equal(request.method,'POST');
  assert.deepEqual(JSON.parse(request.body),{page:1,pageSize:1});
  assert.equal(code,200);
});
test('Invalid targets and domains cannot send requests. Unverified creates never retry or expose upstream output',async()=>{
  let calls=0;
  for(const value of ['https://go.test/s/test','javascript:alert(1)','https://me:pass@other.test','https://site.test/'+'x'.repeat(8000)]){
    assert.equal((await tb.createStoryLink(mm,'go.test',value,'test',()=>calls++)).status,400);
  }
  assert.equal(calls,0);
  for(const reply of [new Response(env.TRAFFBRAZA_API_KEY,{status:403}),new Response('',{status:429}),new Response('html'),
    Response.json({shortLink:{shortUrl:'https://other.test/s/demo'}}),Response.json({shortLink:{shortUrl:short,domainId:5}}),
    Response.json({shortLink:{shortUrl:short,targetUrl:target+'0'}}),null]){
    calls=0;
    const result=await tb.createStoryLink(mm,'go.test',target,env.TRAFFBRAZA_API_KEY,async()=>{calls++;if(!reply)throw Error(env.TRAFFBRAZA_API_KEY);return reply;});
    assert.equal(calls,1);
    assert.equal(result.safeToRetry,[403,429].includes(reply?.status));
    assert.equal(JSON.stringify(result).includes(env.TRAFFBRAZA_API_KEY),false);
    assert.equal(result.shortUrl,undefined);
  }
});
test('MM Team blocks inactive domains, reports denied credentials and avoids retry after uncertain responses',async()=>{
  let calls=0;
  const deny=async()=>{calls++;return new Response('private',{status:401});};
  const unknown=await tb.createStoryLink(mm,'other.test',target,'test',deny);
  assert.equal(unknown.status,422);assert.equal(calls,0);
  const denied=await tb.createStoryLink(mm,'go.test',target,'test',deny);
  assert.equal(denied.status,403);assert.equal(denied.safeToRetry,true);assert.equal(calls,1);
  const mismatch=await tb.createStoryLink(mm,'go.test',target,'test',async()=>Response.json({shortLink:{domainId:1078,targetUrl:target+'0',shortUrl:'https://go.test/s/abc'}}));
  assert.equal(mismatch.safeToRetry,false);assert.equal(mismatch.status,502);
});

test('7kWTF PL story sends valid URI and keeps all campaign parameters intact',async()=>{
  const host='coinstrike-app.online';
  const info=await tb.inspectShortLinks(env,async()=>Response.json({domains:[
    {id:5,name:'go.test',purpose:3,status:'active'},{id:372,name:host,purpose:3,status:'active'}
  ]}));
  const name='PL_CBO4321_test_pl_minon_2026-12-31';
  const value='https://coinstrike-jackpot.online?pixelId=1234567890123456&sub1='+name+
    '&sub2={{adset.name}}&sub3={{ad.name}}&sub4={{ad.id}}&sub5={{placement}}&sub6=extra_data&sub7={{campaign.id}}&sub8={{adset.id}}&sub9=7238';
  const requests=[];
  for(const url of [value,value.replaceAll('{','%7B').replaceAll('}','%7D')]){
    const result=await tb.createStoryLink(info,host,url,'test',async(_,options)=>{
      const body=JSON.parse(options.body);
      requests.push(body);
      if(/[{}\[\]\s]/.test(body.targetUrl))return Response.json({error:'targetUrl: invalid URI'},{status:400});
      return Response.json({shortLink:{domainId:372,shortUrl:'https://'+host+'/s/test',targetUrl:value}});
    });
    assert.equal(result.status,200);
  }
  assert.deepEqual(requests[0],requests[1]);
  const body=requests[0];
  assert.equal(body.name,name);
  assert.equal(body.domainId,372);
  assert.deepEqual([...new URL(body.targetUrl).searchParams],[...new URL(value).searchParams]);
});
test('TraffBraza validates encoded URL length, title and preview limits before sending',async()=>{
  let calls=0;
  for(const [url,fields,limit] of [
    ['https://example.test/?x='+'я'.repeat(700),{},4096],
    [target,{name:'x'.repeat(256)},255],
    [target,{previewTitle:'x'.repeat(301)},300],
    [target,{previewDescription:'x'.repeat(1001)},1000]
  ]){
    const result=await tb.createShortLink(mm,'go.test',url,fields,'key',()=>calls++);
    assert.equal(result.safeToRetry,true);
    assert.match(result.error,new RegExp(String(limit)));
  }
  assert.equal(calls,0);
});
test('Validation errors expose only recognized fields and status, without upstream secrets or extra sends',async()=>{
  for(const [error,field] of [['target_url: must be a valid URI','адрес назначения'],['domainId: not linked','домен'],
    ['name too long','название'],['previewTitle','заголовок'],['other','без указания поля'],['','без указания поля']]){
    let calls=0;
    const result=await tb.createStoryLink(mm,'go.test',target,'key',async()=>{
      calls++;
      return error?Response.json({error:error+' '+env.TRAFFBRAZA_API_KEY},{status:400}):new Response('',{status:422});
    });
    assert.equal(result.safeToRetry,true);
    assert.ok(result.error.includes(field));
    assert.ok(!result.error.includes(env.TRAFFBRAZA_API_KEY));
    assert.equal(calls,1);
  }
});
