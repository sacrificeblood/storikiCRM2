const regions=new Map([
  ['',[]],['europe',['EUROPE','GB']],['asia',['ASIA']],
  ['latam','AR BO BR CL CO CR CU DO EC SV GT HT HN MX NI PA PY PE PR UY VE GF GP MQ'.split(' ')],
  ['ca-nz-au',['CA','NZ','AU']],['ca',['CA']],['nz',['NZ']],['au',['AU']]
]);
const sorts=new Set(['creation_time','activity_days_amount','impressions_from']);
function mediaUrl(raw){
  if(typeof raw!=='string'||!raw)return '';
  try{
    const url=new URL(raw.startsWith('//')?'https:'+raw:raw);
    if(url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&
      url.hostname.includes('.')&&!/^(?:[\d.]+|.*\.(?:local|internal|localhost))$/.test(url.hostname))return url.href;
  }catch{}
  return '';
}
function preview(items){
  const slides=[];
  for(const item of (Array.isArray(items)?items:[])){
    if(!item)continue;
    const tall=item.dimensions?.height>item.dimensions?.width*1.25;
    const url=mediaUrl(item.url);
    const video=/^video/i.test(item.content_type)||/\.(mp4|webm|mov)(?:\?|$)/i.test(url)||item.video_image_preview_url||item.compressed_video_image_preview_url;
    const sources=[item.compressed_video_image_preview_url,item.video_image_preview_url,item.compressed_image_url,!video&&url].map(mediaUrl).filter(Boolean);
    const posters=[...new Set(sources)];
    if(posters.length||video&&url)slides.push({poster:posters[0]||'',posters,video:video?url:'',tall,duration:item.duration});
    if(slides.length===10)break;
  }
  return slides.length?{...slides[0],slides}:null;
}
function hasButton(ad){
  return typeof ad.cta==='string'&&ad.cta.trim()&&!/^no[ _-]*button$/i.test(ad.cta.trim());
}
function longStory(body){
  return typeof body==='string'&&Array.from(body.trim()).length>=1000;
}
// The production token is shared across logins. Coalesce identical searches before charging a slot.
const starts=[],cache=new Map(),pending=new Map();
let blockedUntil=0;
async function getPage(url,key){
  const id=url.href,now=Date.now();
  if(cache.get(id)?.expires>now)return cache.get(id).result;
  if(pending.has(id))return pending.get(id);
  while(starts.length&&starts[0]+10500<=now)starts.shift();
  const until=Math.max(blockedUntil,starts.length>=4?starts[0]+10500:0);
  if(until>now)return {retry:Math.ceil((until-now)/1000)};
  starts.push(now);
  const task=(async()=>{
    const response=await fetch(url,{headers:{'X-Tyver-Authorization':key},redirect:'error',signal:AbortSignal.timeout(20000)});
    if(response.status===429){
      const retry=Math.max(1,Math.ceil(Number(response.headers?.get('retry-after'))||11));
      blockedUntil=Math.max(blockedUntil,Date.now()+retry*1000);
      return {retry};
    }
    if(!response.ok)return {status:response.status};
    const {data}=await response.json();
    if(!Array.isArray(data?.items))return {status:502};
    const result={data};
    cache.delete(id);
    if(cache.size>=12)cache.delete(cache.keys().next().value);
    cache.set(id,{result,expires:Date.now()+300000});
    return result;
  })();
  pending.set(id,task);
  try{return await task;}finally{pending.delete(id);}
}
module.exports=async function searchTyver(req,res){
  res.set('Cache-Control','no-store');
  const key=process.env.TYVER_API_KEY?.trim();
  const {search='',country='',region='',sort='creation_time',cursor='',exact=false}=req.body||{};
  const fail=(status,error)=>res.status(status).json({error});
  if(typeof key!=='string'||!/^tyv_[!-~]{1,500}$/.test(key))return fail(503,'Tyver не подключён. Проверь TYVER_API_KEY в Railway.');
  if(!regions.has(region)||!sorts.has(sort))return fail(400,'Выбери регион и сортировку из списка.');
  if(typeof search!=='string'||search.length>240||
    typeof country!=='string'||!/^([A-Z]{2})?$/.test(country)||
    typeof cursor!=='string'||cursor.length>4096)return fail(400,'Проверь запрос и двухбуквенный код страны.');
  const url=new URL('https://api.tyver.io/public/v1/creatives/');
  url.searchParams.set('ai_category','GAMBLING');
  url.searchParams.append('ai_category','UNCATEGORIZED_GAMBLING');
  if(sort!=='creation_time')url.searchParams.set('sort',sort);
  const query=exact?search.replaceAll('"','').trim():search.trim();
  if(query.length===1)return fail(400,'Введи минимум два символа или оставь запрос пустым.');
  if(query)url.searchParams.set('search',exact?'"'+query+'"':query);
  const countries=country?[country==='UK'?'GB':country]:regions.get(region);
  for(const code of countries)url.searchParams.append('countries',code);
  if(cursor)url.searchParams.set('cursor',cursor);
  try{
    const {data,retry,status}=await getPage(url,key);
    if(retry){
      res.set('Retry-After',String(retry));
      return res.status(429).json({retryAfter:retry,error:'Пауза между запросами Tyver'});
    }
    if(status){
      const message={401:'Ключ Tyver не принят.',402:'Закончились просмотры Tyver. Проверь тариф.',403:'Проверь доступ к API в тарифе Tyver.',422:'Tyver отклонил запрос. Проверь слова и GEO.'};
      return fail(502,message[status]||'Ошибка Tyver ('+status+').');
    }
    res.json({cursor:data.cursor||'',scanned:data.items.length,items:data.items.filter(hasButton).map(ad=>({
      cta:ad.cta.trim(),media:preview(ad.media?.length?ad.media:ad.media_data),
      days:ad.activity_days_amount,impressions:ad.impressions,
      gambling:(ad.verticals||[]).includes('GAMBLING'),
      id:String(ad.provider_id),page:ad.provider_page_name,countries:ad.countries||[],
      bodies:(ad.bodies||[]).filter(longStory),
      active:ad.is_active,date:ad.last_active_date
    })).filter(ad=>ad.bodies.length)});
  }catch{return fail(502,'Нет ответа от Tyver. Попробуй ещё раз.');}
};
