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

const texts=require('../creative-texts');
function textRequest({actor='seva',buyer='minon',canvas='main',scope='private:minon',version}={}){
  const headers={'X-Text-Scope':scope,'X-Text-Version':version};
  return {user:{id:actor,role:actor==='minon'?'buyer':'assistant'},assignedBuyer:buyer,canvasId:canvas,
    method:'PUT',params:{id:'record'},get:key=>headers[key]};
}
test('Shared text scope follows a verified canvas and rejects a reassigned buyer or missing access',()=>{
  assert.equal(texts.writableScope(textRequest()),'private:minon');
  assert.equal(texts.writableScope(textRequest({actor:'minon'})),'private:minon');
  assert.equal(texts.writableScope(textRequest({buyer:'deo'})),null);
  assert.equal(texts.writableScope(textRequest({canvas:'unassigned:seva'})),null);
  assert.equal(texts.writableScope(textRequest({scope:'private:seva'})),null);
  assert.equal(texts.writableScope(textRequest({scope:'private:seva',version:'1'})),'private:seva');
  assert.equal(texts.writableScope(textRequest({scope:'private:other',version:'1'})),null);
});
test('Text creation uses authenticated author, buyer storage ID and original author after edits',async()=>{
  const req=textRequest(),data={id:'record',title:'File',variations:[],authorId:'minon'};
  const row={author:'seva',owner_id:'seva',role:'assistant',workspace_id:'private:minon',version:'1'};
  const logs=[];
  const res={json:body=>body,status:code=>({json:()=>code})};
  const pool={query:async(sql,args)=>{
    assert.equal(args[0],'private:minon:creativeTextDoc:record');
    assert.equal(args[3],args[4]?'minon':'seva');
    assert.doesNotMatch(sql,/DO UPDATE SET owner_id/);
    return {rows:[row],rowCount:1};
  }};
  const log=(...args)=>logs.push(args);
  const first=await texts.write(pool,req,res,data,log);
  assert.equal(first.text.author,'Джимми (seva)');
  const next=await texts.write(pool,textRequest({actor:'minon',version:'1'}),res,data,log);
  assert.equal(next.text.author,first.text.author);
  assert.equal(texts.metadata(req,{...row,owner_id:'minon'}).canDelete,false);
  assert.equal(logs[0][0].id,'seva');
  assert.match(logs[0][1],/File/);
  assert.equal(logs[0][2],'private:minon');
  assert.equal(await texts.write({query:async()=>({rowCount:0})},req,res,data,log),409);
  assert.equal(logs.length,2);
});
