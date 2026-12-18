const fs=require('node:fs');
const path=require('node:path');
const {gzipSync}=require('node:zlib');

// Build once at startup. No user data, API key or search results go into this document.
const read=name=>fs.readFileSync(path.join(__dirname,'public',name),'utf8');
const page=read('spy.html')
  .replace(/<link rel="stylesheet" href="\/spy\.css[^"]*">/,()=>'<style>'+read('spy.css')+'</style>')
  .replace(/<script defer src="\/(?:story-match|spy)\.js[^"]*"><\/script>/g,'')
  .replace('</body>',()=>'<script>'+read('story-match.js')+'\n'+read('spy.js')+'</script></body>');
const compressed=gzipSync(page);
module.exports=function sendSpy(req,res){
  const policy=res.getHeader('Content-Security-Policy');
  // Only the separate Spy gallery loads external Tyver image and video CDNs.
  res.setHeader('Content-Security-Policy',policy.replace(/img-src [^;]+; media-src [^;]+;/,"img-src 'self' data: blob: https:; media-src 'self' https:;"));
  res.vary('Accept-Encoding').type('html').set('Cache-Control','private, no-cache');
  if(req.acceptsEncodings('gzip'))return res.set('Content-Encoding','gzip').send(compressed);
  return res.send(page);
};
