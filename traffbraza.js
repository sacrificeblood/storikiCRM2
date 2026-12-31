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

async function shorten(targetUrl,env=process.env,send=fetch,teamId){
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
        ...(teamId?{'X-Team-Id':String(teamId)}:{}),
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
// Public CRM-TB API v1.1.0: https://api-external.prod.4tm.im/docs.json
// Read-only lookups. No endpoint, headers or credentials come from the browser.
const apiOrigin='https://api-external.prod.4tm.im';
async function inspectConnection(env=process.env,send=fetch,requestedTeam=''){
  const key=env.TRAFFBRAZA_API_KEY?.trim();
  const info={connected:false,configured:false,teams:[],domains:[]};
  if(!key)return {...info,message:'Добавь TRAFFBRAZA_API_KEY в Railway.'};
  const signal=AbortSignal.timeout(12000);
  let stage='account';
  async function read(path,body,team){
    const headers={Authorization:'Bearer '+key,'Content-Type':'application/json',Accept:'application/json'};
    if(team)headers['X-Team-Id']=String(team);
    const response=await send(apiOrigin+path,{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal});
    if(!response.ok)throw {status:response.status};
    return response.json();
  }
  try{
    const me=await read('/urm/me',{});
    if(!me?.user?.id)throw Error();
    info.connected=true;
    stage='teams';
    let teams=Object.values(me.teams||{});
    if(!teams.length)teams=(await read('/urm/my/get-my-teams',{page:1,pageSize:100})).list||[];
    info.teams=teams.filter(team=>Number.isSafeInteger(team.id)&&team.id>0)
      .map(({id,name})=>({id,name:String(name||id)}));
    const pinned=env.TRAFFBRAZA_TEAM_ID?.trim();
    if(pinned)info.teams=info.teams.filter(t=>String(t.id)===pinned);
    const mm=info.teams.filter(t=>t.name.trim().toLowerCase()==='mm team');
    const selected=String(requestedTeam||(mm.length===1?mm[0].id:''));
    const team=selected?info.teams.find(t=>String(t.id)===selected):info.teams.length===1?info.teams[0]:null;
    if(!team)return {...info,stage,message:!info.teams.length?
      (pinned?'Ключ принят. Проверь TRAFFBRAZA_TEAM_ID в Railway.':'Ключ принят. У ключа нет доступных команд.'):
      selected?'Команда недоступна. Выбери команду заново.':'Ключ принят. Выбери команду для загрузки доменов.'};
    info.team=team.name;
    info.teamId=team.id;
    stage='domains';
    const domains=new Map();
    info.domainIds={};
    for(let page=1;page<=50;page++){
      const result=await read('/tracker/domains/list',{page,pageSize:100,filter:{purposes:['DOMAIN_PURPOSE_SHORT_LINK']}},team.id);
      if(!Array.isArray(result.domains)&&result.pagination?.total!==0)throw Error();
      for(const domain of result.domains||[]){
        if(!domain.archivedAt&&domain.name&&['DOMAIN_PURPOSE_SHORT_LINK',3].includes(domain.purpose)){
          domains.set(String(domain.name),String(domain.status||'').toLowerCase().trim());
          if(Number.isSafeInteger(domain.id)&&domain.id>0)info.domainIds[domain.name.toLowerCase()]=domain.id;
        }
      }
      if(page>=(result.pagination?.totalPages||1))break;
      if(page===50)throw Error();
    }
    info.domains=[...domains.keys()].sort();
    info.domainStatus=Object.fromEntries(domains);
    const config=status(env);
    return {...info,stage:'ready',configured:config.configured,message:'Ключ принят. Команда '+team.name+'. Домены для коротких ссылок: '+info.domains.length+'. '+
      (config.configured?'':env.TRAFFBRAZA_SHORTLINK_URL?config.message:'Создание доступно в интерфейсе CRM-TB.')};
  }catch(error){
    const code=Number.isInteger(error?.status)?error.status:0;
    const reason=code===401?'Проверь TRAFFBRAZA_API_KEY.':code===403?'Проверь права ключа.':code===429?'Лимит запросов. Повтори позже.':'Проверь подключение к CRM-TB.';
    const label={account:'Не удалось проверить ключ.',teams:'Ключ принят. Нет списка команд.',domains:'Ключ принят. Не удалось получить домены.'};
    return {...info,stage,code,message:label[stage]+(code?' HTTP '+code+'. ':' ')+reason};
  }
}

// Share the startup check with the admin panel, including concurrent requests.
const checks=new Map();
async function connection(requestedTeam=''){
  const id=String(requestedTeam||'');
  if(id){
    const base=await connection();
    if(!base.teams.some(t=>String(t.id)===id))
      return {...base,configured:false,stage:'teams',domains:[],message:'Команда недоступна. Обнови список команд.'};
    if(String(base.teamId)===id)return base;
  }
  const now=Date.now();
  for(const [key,entry] of checks)if(entry.until<=now)checks.delete(key);
  if(!checks.has(id))checks.set(id,{until:now+60000,value:inspectConnection(process.env,fetch,id)});
  return checks.get(id).value;
}
// The editor only gets the MM Team catalog, never the admin's team list.
function storyDomains(info){
  const matches=info.teams.filter(t=>t.name.trim().toLowerCase()==='mm team');
  if(!info.connected)return {domains:[],error:'Нет соединения с CRM-TB. Обнови домены.'};
  if(matches.length!==1||info.teamId!==matches[0].id)
    return {domains:[],error:'Не удалось однозначно определить MM Team. Проверь команду в настройках Railway.'};
  if(info.stage!=='ready')return {domains:[],error:'Не удалось получить домены MM Team. Проверь доступ к доменам.'};
  const domains=[],unavailable=[];
  for(const raw of info.domains){
    const host=raw.toLowerCase().trim();
    if(!/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(host))continue;
    const status=info.domainStatus?.[raw]||'';
    if(/^(?:domain_status_)?active$/.test(status))domains.push(host);
    else unavailable.push({host,why:/ns|nameserver/.test(status)?'ожидает NS':'не активен'});
  }
  const preferred=domains.indexOf('coinstrike-app.online');
  if(preferred>0)domains.unshift(...domains.splice(preferred,1));
  return unavailable.length?{domains,unavailable}:domains.length?{domains}:{domains:[],error:'В MM Team нет доменов для коротких ссылок.'};
}
const shortService='https://api.prod.4tm.im/trpc/service.tracker.shortLink.';
function teamHeaders(teamId,key){
  return {Authorization:'Bearer '+key.trim(),'X-Team-Id':String(teamId),Accept:'application/json'};
}
async function checkShortAccess(info,key=process.env.TRAFFBRAZA_SHORTLINK_TOKEN,send=fetch){
  if(!key||!storyDomains(info).domains.some(host=>info.domainIds?.[host]))return 0;
  const today=new Date().toISOString().slice(0,10);
  const input={page:1,pageSize:1,from:today,to:today,timezone:'UTC',filter:{}};
  try{
    const response=await send(shortService+'rtk.listShortLinks?input='+encodeURIComponent(JSON.stringify(input)),{
      redirect:'error',signal:AbortSignal.timeout(8000),headers:teamHeaders(info.teamId,key)
    });
    if(!response.ok)return response.status;
    return (await response.json())?.result?.data?200:0;
  }catch{return 0;}
}
module.exports={status,shorten,inspectConnection,connection,storyDomains,checkShortAccess};

// The team website submits plain JSON. Resolve both IDs on the server.
async function createStoryLink(info,domain,targetUrl,key=process.env.TRAFFBRAZA_SHORTLINK_TOKEN||process.env.TRAFFBRAZA_API_KEY,send=fetch){
  const catalog=storyDomains(info);
  const fail=(status,error,safeToRetry=false)=>({status,error,safeToRetry});
  if(!key||!catalog.domains.includes(domain)||!info.domainIds?.[domain])
    return fail(422,'Выбери активный домен MM Team.',true);
  let target;
  try{
    target=new URL(targetUrl);
    if(!['http:','https:'].includes(target.protocol)||target.username||target.password||
      targetUrl.length>8000||info.domains.includes(target.hostname))throw Error();
  }catch{return fail(400,'Проверь адрес назначения.',true);}
  const domainId=info.domainIds[domain];
  const unconfirmed=()=>fail(502,'Нет подтверждения от MM Team. Проверь историю перед повтором.');
  try{
    const response=await send(shortService+'createShortLink',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{...teamHeaders(info.teamId,key),'Content-Type':'application/json'},
      body:JSON.stringify({domainId,targetUrl:target.href.replace(/\{\{([a-zA-Z0-9._]+)\}\}/g,m=>encodeURIComponent(m)),name:'',notes:'',previewDescription:'',previewTitle:''})
    });
    if([401,403].includes(response.status))return fail(403,'CRM-TB отклонила серверный ключ. Нужен доступ к createShortLink. Можно вставить готовые ссылки ниже.',true);
    if(response.status===429)return fail(429,'Лимит MM Team. Повтори позже.',true);
    if(!response.ok)return unconfirmed();
    const link=(await response.json())?.result?.data?.shortLink;
    const short=httpsUrl(link?.shortUrl);
    if(!short||short.host!==domain||short.search||short.hash||!/^\/s\/[a-zA-Z0-9_-]+$/.test(short.pathname)||
       link.domainId!==domainId||new URL(link.targetUrl).href.replace(/%7B|%7D/gi,decodeURIComponent)!==target.href.replace(/%7B|%7D/gi,decodeURIComponent))return unconfirmed();
    return {status:200,shortUrl:short.href};
  }catch{return unconfirmed();}
}
module.exports.createStoryLink=createStoryLink;
