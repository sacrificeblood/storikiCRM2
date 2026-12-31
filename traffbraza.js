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
    return await loadDomains(info,read);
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
  if(info.stage==='domains'&&info.code===403)return {domains:[],error:'Проверь право ключа на просмотр доменов MM Team.'};
  if(!info.connected)return {domains:[],error:'Нет соединения с CRM-TB. Обнови домены.'};
  if(matches.length!==1||info.teamId!==matches[0].id)
    return {domains:[],error:'Не удалось однозначно определить MM Team. Проверь команду в настройках Railway.'};
  if(info.stage!=='ready')return {domains:[],error:'Не удалось получить домены MM Team. Проверь доступ к доменам.'};
  const domains=[],unavailable=[];
  for(const raw of info.domains){
    const host=raw.toLowerCase().trim();
    if(!/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(host))continue;
    const status=info.domainStatus?.[raw]||'';
    if(info.domainIds&&!info.domainIds[host])unavailable.push({host,why:'нет ID домена'});
    else if(/^(?:domain_status_)?active$/.test(status))domains.push(host);
    else unavailable.push({host,why:/ns|nameserver/.test(status)?'ожидает NS':'не активен'});
  }
  const preferred=domains.indexOf('coinstrike-app.online');
  if(preferred>0)domains.unshift(...domains.splice(preferred,1));
  return unavailable.length?{domains,unavailable}:domains.length?{domains}:{domains:[],error:'В MM Team нет доменов для коротких ссылок.'};
}

// The short-link key only needs domain and short-link permissions.
// Do not require /urm/me to work for a key restricted to MM Team.
const mmTeamId=746;
function post(path,teamId,key,body,send,signal=AbortSignal.timeout(15000)){
  return send(apiOrigin+path,{method:'POST',redirect:'error',signal,
    headers:{Authorization:'Bearer '+key.trim(),'X-Team-Id':String(teamId),
      'Content-Type':'application/json',Accept:'application/json'},
    body:JSON.stringify(body)});
}
async function loadDomains(info,read){
  const domains=new Map();
  info.domainIds={};
  for(let page=1;page<=50;page++){
    const result=await read('/tracker/domains/list',{page,pageSize:50,filter:{purposes:['DOMAIN_PURPOSE_SHORT_LINK']}},info.teamId);
    const items=result.domains??result.list;
    if(!Array.isArray(items)&&result.pagination?.total!==0)throw Error();
    for(const domain of items||[]){
      const host=String(domain.name||'').toLowerCase().trim(),id=Number(domain.id);
      if(!host||domain.archivedAt||!['DOMAIN_PURPOSE_SHORT_LINK',3].includes(domain.purpose)||
        !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(host))continue;
      domains.set(host,String(domain.status||'').toLowerCase().trim());
      if(Number.isSafeInteger(id)&&id>0)info.domainIds[host]=id;
    }
    const pages=result.pagination?.totalPages??Math.ceil(result.pagination?.total/50);
    if(pages?page>=pages:(items?.length||0)<50)break;
    if(page===50)throw Error();
  }
  info.domains=[...domains.keys()].sort();
  info.domainStatus=Object.fromEntries(domains);
  info.activeDomains=info.domains.filter(host=>info.domainIds[host]&&/^(?:domain_status_)?active$/.test(info.domainStatus[host]));
  const preferred=info.activeDomains.indexOf('coinstrike-app.online');
  if(preferred>0)info.activeDomains.unshift(...info.activeDomains.splice(preferred,1));
  return {...info,connected:true,stage:'ready',configured:!!info.activeDomains.length,
    message:info.team+' · Активных доменов для коротких ссылок: '+info.activeDomains.length};
}

async function inspectShortLinks(env=process.env,send=fetch){
  const team={id:mmTeamId,name:'MM Team'};
  const info={team:team.name,teamId:team.id,teams:[team],connected:false,configured:false,domains:[],stage:'domains'};
  const key=env.TRAFFBRAZA_API_KEY?.trim();
  if(!key)return {...info,message:'Добавь TRAFFBRAZA_API_KEY в Railway.'};
  if(env.TRAFFBRAZA_TEAM_ID?.trim()&&env.TRAFFBRAZA_TEAM_ID.trim()!==String(mmTeamId))
    return {...info,message:'Команда 746 недоступна в настройках Railway.'};
  const signal=AbortSignal.timeout(12000);
  try{
    return await loadDomains(info,async(path,body,id)=>{
      const response=await post(path,id,key,body,send,signal);
      if(!response.ok)throw {status:response.status};
      return response.json();
    });
  }catch(error){
    const code=Number(error?.status)||0;
    return {...info,code,message:code===403?'Проверь право ключа на просмотр доменов команды 746.':
      code===401?'TraffBraza отклонила API-ключ.':'Не удалось получить домены MM Team. Обнови список.'};
  }
}
let catalog;
function shortConnection(refresh=false){
  const now=Date.now();
  if(!catalog||catalog.until<=now||(refresh&&now-catalog.started>3000)){
    catalog={started:now,until:now+60000,value:inspectShortLinks()};
  }
  return catalog.value;
}

async function checkShortAccess(info,key=process.env.TRAFFBRAZA_API_KEY,send=fetch){
  if(!key||!info.teamId||!info.connected)return 0;
  try{
    const response=await post('/tracker/short-links/list',info.teamId,key,{page:1,pageSize:1},send,AbortSignal.timeout(8000));
    if(!response.ok)return response.status;
    const data=await response.json();
    return data&&typeof data==='object'?200:0;
  }catch{return 0;}
}
const fail=(status,error,safeToRetry=false)=>({status,error,safeToRetry});
// Serialize only at the TraffBraza boundary. Keep query order, valid escapes and
// delimiters intact, including literal + and encoded / in signed destinations.
function targetUri(url){
  const {origin,href}=url;
  return origin+href.slice(origin.length)
    .replace(/%(?![a-f\d]{2})/gi,'%25')
    .replace(/[\[\]{}|^\x60<>"]/g,encodeURIComponent);
}
const comparable=value=>targetUri(new URL(value)).replace(/%[a-f\d]{2}/gi,s=>s.toUpperCase());

async function invalidRequest(response){
  // The upstream message may echo the destination or credentials.
  const data=await response.json().catch(()=>null);
  const text=String(data?.error?.message||data?.error||data?.message||'');
  const fields=[
    [/preview[_ .-]?title/i,'заголовок превью'],
    [/preview[_ .-]?description/i,'описание превью'],
    [/target[_ .-]?url|\buri\b|\burl\b/i,'адрес назначения'],
    [/domain|домен/i,'короткий домен. Обнови список и проверь привязку домена к трекеру'],
    [/\bname\b|названи/i,'название ссылки']
  ];
  const field=fields.find(([pattern])=>pattern.test(text))?.[1];
  const reason=field?'отклонила '+field:'отклонила запрос без указания поля';
  return fail(422,'TraffBraza '+reason+' (HTTP '+response.status+').',true);
}

async function createShortLink(info,domain,targetUrl,fields={},key=process.env.TRAFFBRAZA_API_KEY,send=fetch){
  if(!key?.trim()||!info.connected||info.stage!=='ready')return fail(503,info.message||'Нет подключения к TraffBraza.',true);
  const domainId=info.domainIds?.[domain];
  if(typeof domain!=='string'||!info.domains.includes(domain)||!Number.isSafeInteger(domainId)||domainId<=0||domainId>2147483647||
    !/^(?:domain_status_)?active$/.test(info.domainStatus?.[domain]))return fail(422,'Выбери активный короткий домен команды.',true);
  let target;
  try{
    if(typeof targetUrl!=='string'||targetUrl.length>8000||!/^https?:\/\//i.test(targetUrl)||/[\x00-\x1f\\]/.test(targetUrl))throw Error();
    target=new URL(targetUrl);
    if(target.username||target.password||info.domains.includes(target.hostname))throw Error();
  }catch{return fail(400,'Проверь адрес назначения.',true);}
  const body={domainId,targetUrl:targetUri(target),name:String(fields.name||'').trim()||target.searchParams.get('sub1')||target.hostname};
  for(const field of ['previewTitle','previewDescription']){
    if(typeof fields[field]==='string'&&fields[field].trim())body[field]=fields[field].trim();
  }
  for(const [field,limit,label] of [
    ['targetUrl',4096,'Адрес назначения после кодирования'],['name',255,'Название ссылки'],
    ['previewTitle',300,'Заголовок превью'],['previewDescription',1000,'Описание превью']
  ]){
    if(body[field]&&Array.from(body[field]).length>limit)return fail(400,label+' превышает лимит в '+limit+' символов.',true);
  }
  const unconfirmed=()=>fail(502,'Нет подтверждения от TraffBraza. Проверь историю перед повтором.');
  try{
    const response=await post('/tracker/short-links',info.teamId,key,body,send);
    if(response.status===401)return fail(403,'TraffBraza отклонила API-ключ. Проверь TRAFFBRAZA_API_KEY.',true);
    if(response.status===403)return fail(403,'Проверь права ключа на Short links и просмотр доменов команды.',true);
    if(response.status===429)return fail(429,'Лимит TraffBraza. Повтори позже.',true);
    if([400,422].includes(response.status))return await invalidRequest(response);
    if(!response.ok)return unconfirmed();
    const data=await response.json();
    const link=data?.shortLink;
    if(data?.success===false||typeof link?.shortUrl!=='string'||(key.length>=12&&link.shortUrl.includes(key.trim()))||/[\s\\]/.test(link.shortUrl))return unconfirmed();
    const short=new URL(link.shortUrl);
    if(short.origin!=='https://'+domain||short.username||short.password||short.search||short.hash||short.pathname==='/'||
      (link.domainId!=null&&Number(link.domainId)!==domainId)||
      (link.targetUrl&&comparable(link.targetUrl)!==comparable(body.targetUrl)))return unconfirmed();
    return {status:200,shortUrl:short.href};
  }catch{return unconfirmed();}
}
async function createStoryLink(info,domain,targetUrl,key,send){
  if(!info.connected)return fail(503,info.message||'Не удалось загрузить домены.',true);
  const catalog=storyDomains(info);
  if(!catalog.domains.includes(domain))return fail(422,catalog.error||'Выбери активный домен MM Team.',true);
  return createShortLink(info,domain,targetUrl,{},key,send);
}
module.exports={inspectConnection,connection,storyDomains,inspectShortLinks,shortConnection,checkShortAccess,createStoryLink,createShortLink};
