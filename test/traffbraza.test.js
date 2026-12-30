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
