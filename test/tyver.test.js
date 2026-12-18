const test=require('node:test');
const assert=require('node:assert/strict');
const search=require('../tyver');
test('Tyver forwards only the selected phrase and filters and returns ad copy',async t=>{
  const key='tyv_mock';
  let called=false;
  t.mock.method(global,'fetch',async(url,opts)=>{
    called=true;
    assert.equal(url.origin+url.pathname,'https://api.tyver.io/public/v1/creatives/');
    assert.deepEqual(Object.fromEntries(url.searchParams),{search:'"test story"',countries:'NL',cursor:'abc'});
    assert.equal(opts.headers['X-Tyver-Authorization'],key);
    return {ok:true,json:async()=>({data:{items:[{provider_id:'123',bodies:['sample'],target_url:'unused'}],total:1}})};
  });
  let data;
  const res={set(){},json(value){data=value;},status(code){this.code=code;return this;}};
  await search({body:{search:'test story'}},res);
  assert.equal(res.code,400);
  assert.equal(called,false);
  await search({body:{key,search:'test story',country:'NL',cursor:'abc',exact:true,example:'private'}},res);
  assert.equal(called,true);
  assert.deepEqual(data.items[0].bodies,['sample']);
  assert.equal(data.items[0].target_url,undefined);
  assert.equal(JSON.stringify(data).includes(key),false);
});
