(()=>{
const $=id=>document.getElementById(id);
const url=(suffix='',refresh=false)=>'/api/account-monitor'+suffix+'?'+new URLSearchParams({canvas:window.activeWorkspace||'',refresh:refresh?'1':'0'});
const view=$('fbMonitor'),list=$('fmRows'),opened=new Set();
const dates=new Intl.DateTimeFormat('ru-RU',{timeZone:'Africa/Dar_es_Salaam',day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'});
const dollars=new Intl.NumberFormat('en-US',{currency:'USD',style:'currency'});
const date=v=>v?dates.format(v):'—';
const money=n=>dollars.format(n);
const el=(tag,text,cls='')=>{const node=document.createElement(tag);node.textContent=text;node.className=cls;return node;};
const labels={stale:'Нет свежих данных',gone:'Недоступен',error:'Ошибка объявления',campaign:'Ошибка кампании',rejected:'Отклонено',noAds:'Нет активных объявлений',active:'Активен',banned:'Забанен',payment:'Ошибка оплаты',closed:'Закрыт',review:'Проверка',unknown:'Нет статуса',page:'Бан фанпейджа'};
const badge=(text,kind)=>el('span',text,'fmBadge '+kind);
const total=rows=>rows.reduce((n,c)=>n+c.spend,0);
const idle=(a,c)=>!a.missing&&a.kind==='active'&&c.delivery==='idle'&&!campaignProblem(c);
function campaignProblem(c){
  if(c.issue)return c.issue;
  if(c.status==='WITH_ISSUES')return 'campaign';
  if(c.status==='DISAPPROVED')return 'rejected';
  if(c.status!=='ACTIVE'||!c.ads)return '';
  const info=c.ads;
  const issue=['payment','page','rejected','error'].find(code=>info.issues.some(i=>i.code===code));
  if(issue)return issue;
  if(info.count>0&&info.active===0)return info.issues.some(i=>i.code==='review')?'review':'noAds';
  return '';
}
let accounts=[],archive=false,timer,busy=false,seq=0,stamp=0;
function priority(a,c){
  if(a.missing||a.kind==='stale')return 0;
  const problem=campaignProblem(c);
  if(problem)return problem==='review'?1:3;
  return idle(a,c)?2:0;
}
function groupOf(a){
  // Use the entire authorized canvas even if search or the idle filter hides spend.
  const rows=a.campaigns;
  if(a.archived)return a.kind==='stale'?'staleArchive':'archive';
  if(a.kind==='stale')return 'stale';
  if(a.kind==='banned')return 'ban';
  if(!a.missing&&a.kind==='active'&&rows.some(c=>c.status==='ACTIVE'&&c.spend>0&&!c.issue&&c.ads?.active!==0))return 'live';
  if(a.kind==='payment'||rows.some(c=>priority(a,c)===3))return 'error';
  if(rows.some(c=>idle(a,c)))return 'idle';
  return 'other';
}
const groups={
  live:'Активные',idle:'Проверить расход',ban:'Недавние блокировки',
  error:'Требуют вмешательства',other:'Остальные кабинеты',stale:'Нет свежих данных FB',archive:'Блокировка от 72 часов',
  staleArchive:'Нет свежих данных FB от 72 часов'
};
const expanded=new Map();
const searchExpanded=new Map();
function branch(key,items,filtered){
  const wrap=el('div','','fmBranch '+key);
  wrap.dataset.group=key;
  const state=filtered?searchExpanded:expanded;
  const panel=el('div','');
  const count=items.reduce((n,i)=>n+i.rows.length,0);
  const head=el('button','','fmBranchHead');
  head.dataset.row='group:'+key;
  head.type='button';head.onclick=()=>toggle(panel.hidden);
  head.append(el('span',groups[key],'fmName'),el('span',String(items.length),'fmCount'),
    el('span','Кампаний · '+count),el('strong',money(items.reduce((n,i)=>n+i.spend,0))));
  function toggle(on,remember=true){
    if(remember)state.set(key,on);
    panel.hidden=!on;head.setAttribute('aria-expanded',String(on));
    if(on&&!panel.childElementCount)panel.append(...items.map(({a,rows})=>createAccount(a,rows)));
  }
  wrap.append(head,panel);
  toggle(state.get(key)??(filtered||key==='live'||key==='idle'),false);
  return wrap;
}
function campaignRow(a,c){
  const row=el('div','','fmCampaign');
  row.dataset.row='campaign:'+a.id+':'+c.id;
  const name=el('div',c.name);
  name.append(el('small',[c.buyer||'Без привязки',c.assistant,c.id].filter(Boolean).join(' · ')));
  const status=el('span','');
  const active=c.status==='ACTIVE';
  const reason=['banned','payment','closed','gone'].includes(a.kind)?a.kind:campaignProblem(c);
  const issue=reason==='banned'?'Бан кабинета':labels[reason];
  const activity=el('div','');
  if(a.kind==='stale'||a.missing){status.append(badge(labels.stale,'unknown'));}
  else if(issue){
    const review=reason==='review';
    status.append(badge(review?'На проверке':issue,review?'review':'banned'));
    if(!review)row.classList.add('fmProblem');
    if(a.kind==='banned')activity.textContent='Неактивна';
    else if(active&&c.ads?.active===0){
      if(reason!=='noAds')activity.textContent=labels.noAds;
    }else if(active&&c.delivery==='growing')activity.textContent='Рост в '+date(c.growth);
  }
  else if(!active){
    const state={PAUSED:'На паузе',DELETED:'Удалена',ARCHIVED:'В архиве',PENDING_REVIEW:'На проверке',UNKNOWN:'Нет статуса'};
    status.append(badge(state[c.status]||c.status,'unknown'));
  }else if(idle(a,c)){
    row.classList.add('fmIdleCampaign');
    status.append(badge(c.spend?'Расход не растёт':'Без расхода','idle'));
    activity.textContent='С '+date(c.since);
  }else if(c.delivery==='growing'){
    status.append(badge('Есть расход','active'));activity.textContent='Рост в '+date(c.growth);
  }else{
    status.append(badge('Активна','unknown'));activity.textContent='Наблюдаем с '+date(c.since);
  }
  if(c.ads){
    const info=c.ads;
    name.append(el('small','Объявления · активны '+info.active+' из '+info.count));
    for(const item of info.issues){
      const detail=item.code===reason?item.page:labels[item.code]+(item.page?' · '+item.page:'');
      if(detail)name.append(el('small',detail,item.code==='review'?'fmWarn':'fmDanger'));
    }
  }
  row.append(name,status,activity,el('span',a.missing?'—':money(c.spend)));
  return row;
}
function createAccount(a,rows){
  const wrap=el('div','','fmAccount');
  const header=el('button','','fmGrid fmAccountHead');
  header.dataset.row='account:'+a.id;
  header.dataset.account=a.id;
  header.type='button';
  const title=el('span',a.name,'fmName');
  title.append(el('small',[a.id,...new Set(rows.map(c=>c.buyer||'Без привязки'))].join(' · ')));
  const kind=el('span','');
  kind.append(badge(a.kind==='unknown'&&a.status?a.status:labels[a.kind],a.kind));
  if(a.kind==='stale')kind.append(el('small',a.synced?'FB · '+date(a.synced):'Нет даты синхронизации'));
  else if(a.missing)kind.append(el('small',labels.stale));
  else if(a.synced)kind.title='Синхронизация FB · '+date(a.synced);
  const added=el('span',date(a.added));
  if(a.observed)added.append(el('small','Замечен в CRM'));
  const estimate=a.lastBan&&a.banSource==='estimate';
  const ban=el('span',(estimate?'≈ ':'')+date(a.lastBan));
  if(estimate)ban.title='Оценка по последнему изменению в TraffBraza';
  if(a.bannedAt&&!a.archived&&a.kind==='banned')ban.append(el('small','До архива ≈ '+Math.max(1,Math.ceil((a.bannedAt+72*3600000-Date.now())/3600000))+' ч'));
  if(a.lastBan&&!a.bannedAt)ban.append(el('small','Снят'));
  const count=el('span',rows.length+' всего');
  const stopped=rows.filter(c=>idle(a,c)).length;
  const errors=rows.filter(c=>priority(a,c)===3).length;
  if(errors)count.append(el('small','С ошибкой · '+errors,'fmDanger'));
  if(stopped)count.append(el('small','Проверить расход · '+stopped,'fmWarn'));
  header.append(title,kind,added,ban,count,el('strong',a.missing?'—':money(total(rows))));
  const panel=el('div','','fmChildren');
  async function checkAds(){
    if(a.kind==='stale'||a.missing||a.adsChecked||a.checking||a.campaigns.every(c=>c.ads))return;
    a.checking=true;
    const note=el('small','Проверяю объявления…','fmCheck');
    panel.prepend(note);
    try{
      const response=await fetch(url('/'+encodeURIComponent(a.id)+'/ads'));
      if(!response.ok)throw Error();
      const ads=new Map((await response.json()).map(entry=>[entry.id,entry]));
      for(const c of a.campaigns)if(!c.ads)c.ads=ads.get(c.id);
      a.adsChecked=true;
      // Rebuild counters and filters together, even if the group did not change.
      if(ads.size&&accounts.includes(a))draw(true);
      else note.textContent='По этим кампаниям нет данных объявлений.';
    }catch{note.textContent='Статусы объявлений недоступны. Показаны данные кампаний.';}
    finally{a.checking=false;}
  }
  function toggle(on){
    header.setAttribute('aria-expanded',String(on));panel.hidden=!on;
    if(on){
      opened.add(a.id);
      const sorted=[...rows].sort((x,y)=>priority(a,y)-priority(a,x)||y.spend-x.spend);
      panel.replaceChildren(...sorted.map(c=>campaignRow(a,c)));
    }else opened.delete(a.id);
  }
  toggle(opened.has(a.id));
  if(!panel.hidden)checkAds();
  header.onclick=()=>{
    toggle(panel.hidden);
    if(!panel.hidden)checkAds();
  };
  wrap.append(header,panel);
  return wrap;
}
// Only follow accounts the user can still see in an unfolded branch.
function followAccounts(sections,previous,state){
  for(const [key,items] of Object.entries(sections)){
    if(items.some(({a})=>previous.has(String(a.id))&&previous.get(String(a.id))!==key))state.set(key,true);
  }
}
function rememberTree(sections,state){
  const scroller=list.parentElement;
  const top=scroller.querySelector('.fmHeader').getBoundingClientRect().bottom;
  const bottom=scroller.getBoundingClientRect().bottom;
  const left=scroller.scrollLeft,scrollTop=scroller.scrollTop;
  const previous=new Map(),anchors=[];
  const focus=document.activeElement;
  for(const row of list.querySelectorAll('[data-row]')){
    if(row.closest('[hidden]'))continue;
    const open=row.dataset.account&&row.getAttribute('aria-expanded')==='true';
    if(open)previous.set(row.dataset.account,row.closest('.fmBranch').dataset.group);
    const rect=row.getBoundingClientRect();
    if(rect.bottom<=top||rect.top>=bottom)continue;
    // Keep the clicked account in place, or the campaign being read deep in the list.
    const rank=open?(row===focus?0:1):row.classList.contains('fmCampaign')?2:3;
    anchors.push({key:row.dataset.row,y:rect.top,rank});
  }
  followAccounts(sections,previous,state);
  return ()=>{
    const rows=new Map(Array.from(list.querySelectorAll('[data-row]'),row=>[row.dataset.row,row]));
    const anchor=anchors.sort((a,b)=>a.rank-b.rank).find(a=>rows.has(a.key));
    scroller.scrollLeft=left;
    if(anchor)scroller.scrollTop+=rows.get(anchor.key).getBoundingClientRect().top-anchor.y;
    else scroller.scrollTop=scrollTop;
    if(focus?.dataset.row)rows.get(focus.dataset.row)?.focus({preventScroll:true});
  };
}
function draw(preserve=false){
  const status=$('fmStatus').value,q=$('fmSearch').value.trim().toLowerCase();
  const items=[];
  let archived=0,active=0;
  for(const a of accounts){
    const accountMatch=(a.id+' '+a.name).toLowerCase().includes(q);
    const rows=a.campaigns.filter(c=>(accountMatch||(c.name+' '+c.id).toLowerCase().includes(q))&&(!$('fmIdle').checked||idle(a,c)));
    if(!rows.length)continue;
    if(a.archived)archived++;else active++;
    if(archive!==a.archived)continue;
    if(status==='other'?['active','banned','payment','stale'].includes(a.kind):status&&a.kind!==status)continue;
    items.push({a,rows,spend:a.missing?0:total(rows)});
  }
  $('fmCurrent').textContent='Кабинеты · '+active;$('fmArchive').textContent='Архив · '+archived;
  $('fmCurrent').setAttribute('aria-pressed',String(!archive));$('fmArchive').setAttribute('aria-pressed',String(archive));
  items.sort((x,y)=>y.spend-x.spend||x.a.name.localeCompare(y.a.name));
  const all=items.flatMap(x=>x.rows);
  const noSpend=items.reduce((n,{a,rows})=>n+rows.filter(c=>idle(a,c)).length,0);
  const errors=items.reduce((n,{a,rows})=>n+rows.filter(c=>priority(a,c)===3).length,0);
  const summary=$('fmSummary');
  summary.replaceChildren();
  for(const [label,value,tone] of [['Кабинеты',items.length],['Кампании',all.length],['С ошибкой',errors,'fmDanger'],
    ['Проверить расход',noSpend,'fmWarn'],['Расход сегодня',money(items.reduce((n,x)=>n+x.spend,0))]]){
    const item=el('span',label+' ');
    item.append(el('strong',String(value),value&&tone||''));
    summary.append(item);
  }
  const sections=Object.fromEntries(Object.keys(groups).map(k=>[k,[]]));
  for(const item of items)sections[groupOf(item.a)].push(item);
  for(const key of ['ban','archive'])sections[key].sort((x,y)=>y.a.bannedAt-x.a.bannedAt);
  for(const key of ['stale','staleArchive'])sections[key].sort((x,y)=>(y.a.synced||0)-(x.a.synced||0));
  const filtered=!!(q||status||$('fmIdle').checked);
  const restore=preserve&&list.childElementCount?rememberTree(sections,filtered?searchExpanded:expanded):null;
  if(!preserve)searchExpanded.clear();
  list.replaceChildren(...Object.entries(sections).filter(([,entries])=>entries.length).map(([key,entries])=>branch(key,entries,filtered)));
  if(!items.length)list.append(el('p',archive?'В архиве нет подходящих кабинетов':'Нет кабинетов по этим фильтрам','fmEmpty'));
  restore?.();
}
async function load(force=false){
  if(view.hidden||busy)return;
  const current=++seq;busy=true;clearTimeout(timer);
  $('fmRefresh').disabled=true;
  $('fmTime').textContent=accounts.length?'Обновление…':'Загружаю кабинеты…';
  let delay=60000;
  try{
    const res=await fetch(url('',force));
    if(current!==seq)return;
    if(!res.ok){
      if([401,403,404].includes(res.status)){accounts=[];stamp=0;opened.clear();draw();}
      throw Error(res.status===403?'Нет доступа к аккаунтам':'Не удалось обновить кабинеты');
    }
    const data=await res.json();
    if(current!==seq)return;
    const nextStamp=JSON.stringify([data.at,data.accounts.map(a=>[a.id,a.kind,a.archived,a.campaigns.map(c=>c.id)])]);
    const changed=stamp!==nextStamp;
    stamp=nextStamp;
    if(changed||!accounts.length)accounts=data.accounts;
    $('fmTime').textContent=(data.updating?'Обновляю · ':data.failed?'Сбой синхронизации · ':'Проверено ')+date(data.at);
    if(data.updating)delay=10000;
    if(changed||!list.childElementCount)draw(true);
  }catch(e){if(current===seq)$('fmTime').textContent=e.message+' · данные могут устареть';}
  finally{
    if(current===seq){busy=false;$('fmRefresh').disabled=false;timer=setTimeout(()=>load(),delay);}
  }
}
for(const id of ['fmSearch','fmStatus','fmIdle'])$(id).oninput=()=>{
  const cleared=!$('fmSearch').value.trim()&&!$('fmStatus').value&&!$('fmIdle').checked;
  if(cleared){
    for(const header of list.querySelectorAll('[data-account][aria-expanded=true]')){
      if(!header.closest('[hidden]'))expanded.set(header.closest('.fmBranch').dataset.group,true);
    }
  }
  searchExpanded.clear();
  draw(cleared);
};
$('fmRefresh').onclick=()=>load(true);
$('fmCurrent').onclick=()=>{archive=false;draw();};
$('fmArchive').onclick=()=>{archive=true;$('fmStatus').value='';$('fmIdle').checked=false;draw();};
window.closeAccountMonitor=()=>{view.hidden=true;accounts=[];stamp=0;opened.clear();expanded.clear();searchExpanded.clear();list.replaceChildren();$('fmSummary').textContent='';seq++;busy=false;clearTimeout(timer);};
window.openAccountMonitor=()=>{
  view.hidden=false;
  $('fmCanvas').textContent=$('workspaceSwitcher')?.selectedOptions[0]?.textContent||window.currentUser?.name||'';
  load();
};
})();
