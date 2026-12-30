// Test integration. Only the service operator can set the API endpoint and credentials.
function httpsUrl(value){
  if(typeof value!=='string'||value.length>8000||!/^https:\/\//i.test(value)||/[\s\\]/.test(value))return null;
  try{
    const url=new URL(value);
    return url.username||url.password?null:url;
  }catch{return null;}
}

function configuration(env){
  const key=env.TRAFFBRAZA_API_KEY?.trim();
  const endpoint=env.TRAFFBRAZA_SHORTLINK_URL?.trim();
  const header=env.TRAFFBRAZA_AUTH_HEADER?.trim()||'Authorization';
  const field=env.TRAFFBRAZA_URL_FIELD?.trim()||'url';
  const result=env.TRAFFBRAZA_RESULT_FIELD?.trim();
  const missing=[];
  if(!key)missing.push('TRAFFBRAZA_API_KEY');
  if(!endpoint)missing.push('TRAFFBRAZA_SHORTLINK_URL');
  if(key&&!endpoint)return {error:'Ключ загружен из Railway. Нужен адрес API создания ссылок (TRAFFBRAZA_SHORTLINK_URL).'};
  if(missing.length)return {error:'Добавь в Railway: '+missing.join(', ')};
  if(!httpsUrl(endpoint)||endpoint.includes('#'))return {error:'Проверь HTTPS-адрес TRAFFBRAZA_SHORTLINK_URL в Railway.'};
  if(!/^(Authorization|X-API-Key|API-Key|X-Auth-Token)$/i.test(header)||/[\r\n]/.test(key))return {error:'Проверь настройки авторизации TraffBraza.'};
  if(!/^[\w-]+$/.test(field)||(result&&!/^[\w-]+(?:\.[\w-]+)*$/.test(result)))return {error:'Проверь имена полей TraffBraza в Railway.'};
  return {key,endpoint,header,field,result};
}

function status(env=process.env){
  const {error}=configuration(env);
  return error?{configured:false,message:error}:{configured:true,message:'Настройки загружены. Проверка API при создании ссылки.'};
}

async function shorten(targetUrl,env=process.env,send=fetch){
  const config=configuration(env);
  if(config.error)return {status:503,error:config.error};
  const {key,endpoint,header,field,result}=config;
  let target;
  try{
    if(typeof targetUrl!=='string'||targetUrl.length>8000||!/^https?:\/\//i.test(targetUrl)||/[\r\n\\]/.test(targetUrl))throw Error();
    target=new URL(targetUrl);
    if(target.username||target.password)throw Error();
  }catch{return {status:400,error:'Проверь длинную ссылку.'};}
  try{
    const response=await send(endpoint,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json',Accept:'application/json',
        [header]:header.toLowerCase()==='authorization'?'Bearer '+key:key},
      // Preserve raw Meta placeholders, parameter order and existing percent escapes.
      body:JSON.stringify({[field]:targetUrl})
    });
    if(response.status===429)return {status:429,error:'TraffBraza ограничила частоту запросов. Повтори позже.'};
    if([401,403].includes(response.status))return {status:502,error:'TraffBraza отклонила авторизацию. Проверь ключ и права.'};
    if(!response.ok)return {status:502,error:'TraffBraza вернула ошибку HTTP '+response.status+'. Проверь адрес API и параметры запроса.'};
    const data=await response.json().catch(()=>null);
    const read=path=>path.split('.').reduce((obj,k)=>obj&&Object.hasOwn(obj,k)?obj[k]:undefined,data);
    const fields=result?[result]:['shortUrl','short_url','shortLink','short_link','data.shortUrl','data.short_url','data.shortLink','data.short_link'];
    const value=fields.map(read).find(v=>typeof v==='string'&&v);
    const short=httpsUrl(value);
    if(!short||short.href===target.href||value.includes(key)||data?.success===false)
      return {status:502,error:'TraffBraza не подтвердила короткую ссылку. Проверь ответ API и историю перед повтором.'};
    return {status:200,shortUrl:value};
  }catch{
    return {status:502,error:'Нет подтверждения от TraffBraza. Проверь историю перед повтором.'};
  }
}
module.exports={status,shorten};
