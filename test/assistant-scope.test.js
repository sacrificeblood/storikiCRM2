const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const src=fs.readFileSync('server.js','utf8');
function middleware(start,end,pool){
  const context={app:{use:(path,handler)=>context.handler=handler},pool};
  vm.runInNewContext(src.slice(src.indexOf(start),src.indexOf(end,src.indexOf(start))),context);
  return context.handler;
}
test('A tab opened by an assistant cannot save as a different login',()=>{
  const guard=middleware("app.use('/api/entities',(req,res,next)","app.post('/api/spy/search'");
  const res={status(code){return {json:()=>code}}};
  for(const actor of ['stork','minon',undefined]){
    const code=guard({user:{id:'stork'},get:()=>actor,path:'/creativeTextDoc/123'},res,()=>200);
    assert.equal(code,actor==='stork'?200:409);
  }
});
test('Assistant defaults to an explicitly granted canvas and cannot select another by ID',async()=>{
  const pool={query:async(sql,args)=>{
    assert.match(sql,/a.user_id=\$1 AND c.owner_id=\$2/);
    assert.equal(args[0],'stork');
    assert.equal(args[1],'deo');
    return !args[2]||args[2]==='personal'?{rowCount:1,rows:[{id:'personal'}]}:{rowCount:0,rows:[]};
  }};
  const guard=middleware("app.use('/api', async (req,res,next)=>", "app.get('/api/canvases'",pool);
  for(const canvas of ['','personal','other']){
    const req={query:{canvas},user:{role:'assistant',id:'stork'},assignedBuyer:'deo'};
    const result=await guard(req,{status:code=>({json:()=>code})},err=>{if(err)throw err;return req.canvasId;});
    assert.equal(result,canvas==='other'?403:'personal');
  }
});
