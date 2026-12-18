const test=require('node:test');
const assert=require('node:assert/strict');
const search=require('../tyver');
test('Tyver forwards only the selected phrase and filters and returns ad copy',async t=>{
  const key='tyv_mock';
  const old=process.env.TYVER_API_KEY;
  t.after(()=>{if(old===undefined)delete process.env.TYVER_API_KEY;else process.env.TYVER_API_KEY=old;});
  delete process.env.TYVER_API_KEY;
  const story='я'.repeat(1000);
  let called=false;
  t.mock.method(global,'fetch',async(url,opts)=>{
    called=true;
    assert.equal(url.origin+url.pathname,'https://api.tyver.io/public/v1/creatives/');
    assert.deepEqual(Object.fromEntries(url.searchParams),{ai_category:'UNCATEGORIZED_GAMBLING',search:'"test story"',countries:'NL',cursor:'abc'});
    assert.equal(opts.headers['X-Tyver-Authorization'],key);
    return {ok:true,json:async()=>({data:{items:[
      {provider_id:'123',media:[{content_type:'video/mp4',url:'https://cdn.tyver.io/test.mp4',compressed_video_image_preview_url:'https://cdn.tyver.io/poster.jpg'},{compressed_image_url:'https://example.org/photo.webp',url:'https://example.org/photo.jpg'},{url:'javascript:void(0)'}],cta:'Learn More',bodies:[story,'🎉'.repeat(999)],target_url:'unused'},
      ...['No Button','NO_BUTTON',null,' ','Shop Now'].map(cta=>({cta,bodies:[cta==='Shop Now'?story.slice(1):story]}))
    ]}})};
  });
  let data;
  const res={set(){},json(value){data=value;},status(code){this.code=code;return this;}};
  await search({body:{key,search:'test story'}},res);
  assert.equal(res.code,503);
  process.env.TYVER_API_KEY=key;
  assert.equal(called,false);
  await search({body:{key:'tyv_ignored',search:'test story',country:'NL',cursor:'abc',exact:true,example:'private'}},res);
  assert.equal(called,true);
  assert.equal(data.items.length,5);
  assert.deepEqual(data.items.map(ad=>ad.cta),['Learn More','','','','']);
  assert.equal(data.items[0].media.poster,'https://cdn.tyver.io/poster.jpg');
  assert.equal(data.items[0].media.video,'https://cdn.tyver.io/test.mp4');
  assert.deepEqual(data.items[0].media.slides[1].posters,['https://example.org/photo.webp','https://example.org/photo.jpg']);
  assert.equal(data.scanned,6);
  assert.deepEqual(data.items[0].bodies,[story]);
  assert.equal(data.items[0].target_url,undefined);
  assert.equal(JSON.stringify(data).includes(key),false);
});
test('Spy omits search for blank queries, preserving GEO and pagination',async t=>{
  const old=process.env.TYVER_API_KEY;
  t.after(()=>{if(old===undefined)delete process.env.TYVER_API_KEY;else process.env.TYVER_API_KEY=old;});
  process.env.TYVER_API_KEY='tyv_mock';
  const requests=[];
  t.mock.method(global,'fetch',async url=>{
    assert.deepEqual(url.searchParams.getAll('ai_category'),['GAMBLING','UNCATEGORIZED_GAMBLING']);
    url.searchParams.delete('ai_category');
    requests.push(Object.fromEntries(url.searchParams));
    return {ok:true,json:async()=>({data:{items:[]}})};
  });
  const res={set(){},json(){},status(code){assert.fail(String(code));}};
  for(const body of [{},{search:''},{search:'  ',exact:true,country:'NL',cursor:'next'}])await search({body},res);
  assert.deepEqual(requests,[{},{countries:'NL',cursor:'next'}]);
});
test('Spy sends region codes, normalizes UK and preserves cursor and sorting',async t=>{
  const old=process.env.TYVER_API_KEY;
  t.after(()=>{if(old===undefined)delete process.env.TYVER_API_KEY;else process.env.TYVER_API_KEY=old;});
  process.env.TYVER_API_KEY='tyv_mock';
  let clock=Date.now()+11000;
  t.mock.method(Date,'now',()=>clock+=11000);
  const queries=[];
  t.mock.method(global,'fetch',async url=>{
    queries.push(url.searchParams);
    return {ok:true,json:async()=>({data:{items:[]}})};
  });
  const res={set(){},json(){},status(code){assert.fail(String(code));}};
  for(const region of ['europe','asia','ca-nz-au','latam','au','ca','nz']){
    await search({body:{region,cursor:'next',sort:'activity_days_amount'}},res);
  }
  await search({body:{country:'UK'}},res);
  const codes=queries.map(q=>q.getAll('countries'));
  assert.deepEqual(codes.slice(0,3),[['EUROPE','GB'],['ASIA'],['CA','NZ','AU']]);
  assert.ok(['BR','MX','AR'].every(c=>codes[3].includes(c)));
  assert.deepEqual(codes.slice(4),[['AU'],['CA'],['NZ'],['GB']]);
  assert.equal(queries[0].get('cursor'),'next');
  assert.equal(queries[0].get('sort'),'activity_days_amount');
});
test('Identical requests coalesce, four calls per window and upstream cooldown are respected',async t=>{
  const old=process.env.TYVER_API_KEY;
  t.after(()=>{if(old===undefined)delete process.env.TYVER_API_KEY;else process.env.TYVER_API_KEY=old;});
  process.env.TYVER_API_KEY='tyv_mock';
  let clock=Date.now()+1000000,calls=0;
  t.mock.method(Date,'now',()=>clock);
  t.mock.method(global,'fetch',async()=>{
    calls++;
    if(calls===5)return {status:429,headers:new Headers({'Retry-After':'15'})};
    return {ok:true,json:async()=>({data:{items:[]}})};
  });
  async function run(n){
    let result;
    const res={set(){},status(code){this.code=code;return this;},json(value){result={code:this.code||200,...value};}};
    await search({body:{search:'rate test '+n}},res);
    return result;
  }
  await Promise.all([run(1),run(1),run(2),run(3),run(4)]);
  assert.equal(calls,4);
  assert.equal((await run(5)).code,429);
  assert.equal((await run(1)).code,200);
  clock+=11000;
  assert.equal((await run(5)).retryAfter,15);
  clock+=5000;
  assert.equal((await run(6)).retryAfter,10);
  assert.equal(calls,5);
  clock+=10000;
  assert.equal((await run(6)).code,200);
});
