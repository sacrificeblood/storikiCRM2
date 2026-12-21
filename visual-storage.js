const {randomUUID}=require('node:crypto');
const {VISUAL_BUCKET:Bucket,VISUAL_ENDPOINT:endpoint,VISUAL_REGION:region,VISUAL_ACCESS_KEY_ID:accessKeyId,VISUAL_SECRET_ACCESS_KEY:secretAccessKey}=process.env;
const enabled=!!(Bucket&&region&&accessKeyId&&secretAccessKey);
let client;
const origin=enabled?(endpoint?new URL(endpoint).origin:'https://s3.'+region+'.amazonaws.com'):'';
function routes(app,canEdit){
  app.post('/api/visuals',async(req,res)=>{
    res.set('Cache-Control','no-store');
    if(!canEdit(req.user,'creativeTextDoc')||req.get('X-CRM-User')!==req.user.id)return res.sendStatus(403);
    const {action,id,type,size}=req.body||{};
    if(action==='status')return res.json({enabled});
    if(!enabled)return res.sendStatus(503);
    if(!['put','get','delete'].includes(action))return res.sendStatus(400);
    const upload=action==='put';
    if(!upload&&!/^[a-f0-9-]{36}$/.test(id))return res.sendStatus(400);
    if(upload&&(!Number.isSafeInteger(size)||size<=0||size>524288000||!/^(image\/(jpeg|png|gif|webp|avif)|video\/(mp4|webm|quicktime))$/.test(type)))return res.sendStatus(400);
    try{
      const {S3Client,PutObjectCommand,GetObjectCommand,DeleteObjectCommand}=require('@aws-sdk/client-s3');
      const {getSignedUrl}=require('@aws-sdk/s3-request-presigner');
      client??=new S3Client({region,endpoint:endpoint||undefined,forcePathStyle:true,credentials:{accessKeyId,secretAccessKey},requestChecksumCalculation:'WHEN_REQUIRED'});
      const key=upload?randomUUID():id;
      const params={Bucket,Key:'visuals/'+req.user.id+'/'+key};
      if(action==='delete'){
        await client.send(new DeleteObjectCommand(params));
        return res.json({ok:true});
      }
      const command=upload?new PutObjectCommand({...params,ContentType:type,ContentLength:size}):new GetObjectCommand(params);
      const url=await getSignedUrl(client,command,{expiresIn:upload?600:3600,signableHeaders:new Set(['content-type','content-length'])});
      res.json({id:key,url});
    }catch{res.status(502).json({error:'Хранилище недоступно'});}
  });
}
module.exports={origin,routes};
