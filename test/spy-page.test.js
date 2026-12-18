const test=require('node:test');
const assert=require('node:assert/strict');
const {gunzipSync}=require('node:zlib');
const vm=require('node:vm');
const fs=require('node:fs');
const sendSpy=require('../spy-page');
test('Standalone Spy ships one compact document and CRM does not load Spy',()=>{
  let html;
  const res={getHeader:()=>'',setHeader(){},vary(){return this;},type(){return this;},set(){return this;},send(buffer){html=gunzipSync(buffer).toString();}};
  sendSpy({acceptsEncodings:()=>true},res);
  assert.match(html,/id="spyView"/);
  assert.doesNotMatch(html,/app\.js|storage-shim\.js|TYVER_API_KEY|<script[^>]+src=/);
  for(const script of html.matchAll(/<script>([\s\S]*?)<\/script>/g))new vm.Script(script[1]);
  const home=fs.readFileSync('public/index.html','utf8');
  assert.doesNotMatch(home,/tabSpyBtn|spyView|spy\.css|spy\.js|story-match\.js/);
});
