(()=>{
const $=id=>document.getElementById(id);
const url=(suffix='',refresh=false)=>'/api/account-monitor'+suffix+'?'+new URLSearchParams({canvas:window.activeWorkspace||'',refresh:refresh?'1':'0',launches:launches?'1':'0'});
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
let launches=false,accounts=[],archive=false,timer,busy=false,seq=0,stamp=0;
function priority(a,c){
  if(a.missing||a.kind==='stale')return 0;
  const problem=campaignProblem(c);
  if(problem)return problem==='review'?1:3;
  return idle(a,c)?2:0;
}
function groupOf(a){
  // Use the entire authorized canvas even if search or the idle filter hides spend.
  const rows=a.campaigns;
  if(a.archived)return 'archive';
  if(a.kind==='stale')return 'stale';
  if(a.kind==='banned')return 'ban';
  if(!a.missing&&a.kind==='active'&&rows.some(c=>c.status==='ACTIVE'&&c.spend>0&&!c.issue&&c.ads?.active!==0))return 'live';
  if(a.kind==='payment'||rows.some(c=>priority(a,c)===3))return 'error';
  if(rows.some(c=>idle(a,c)))return 'idle';
  return 'other';
}
const groups={
  live:'Активные',idle:'Проверить расход',ban:'Заблокированные',
  error:'Требуют вмешательства',other:'Остальные кабинеты',stale:'Нет свежих данных FB',archive:'Без соцпрофиля'
};
const expanded=new Map();
const searchExpanded=new Map();
const userOpen=new Map();
const profileKey=a=>JSON.stringify([a.user?.id,a.profile?.id||'0']);
const preview=el('div','','fmPreview');
preview.hidden=true;
preview.id='fmCampaignPreview';
preview.setAttribute('role','tooltip');
view.append(preview);
let trigger,closeTimer;
function closePreview(){
  clearTimeout(closeTimer);
  trigger?.removeAttribute('aria-describedby');
  trigger=null;
  preview.hidden=true;
  preview.classList.remove('placementInfo');
  preview.replaceChildren();
}
const leavePreview=()=>{clearTimeout(closeTimer);closeTimer=setTimeout(closePreview,200);};
preview.onmouseenter=()=>clearTimeout(closeTimer);
preview.onmouseleave=leavePreview;
document.addEventListener('keydown',event=>{if(event.key==='Escape')closePreview();});
document.addEventListener('pointerdown',event=>{
  if(trigger&&!trigger.contains(event.target)&&!preview.contains(event.target))closePreview();
});
document.addEventListener('scroll',event=>{
  if(trigger&&(event.target===document||event.target.contains?.(trigger)))closePreview();
},true);
let viewport;
window.addEventListener('resize',()=>{
  if(trigger&&viewport!==innerWidth+'x'+innerHeight)closePreview();
});
const liveCampaign=c=>c.live&&c.ads?.active!==0;
function positionPreview(target,alignStart=false){
    preview.hidden=false;
    const box=target.getBoundingClientRect(),gap=6;
    preview.style.left=Math.max(8,Math.min(innerWidth-preview.offsetWidth-8,alignStart?box.left:box.left-preview.offsetWidth/2))+'px';
    const below=innerHeight-box.bottom,above=box.top;
    preview.style.maxHeight=Math.max(60,Math.min(384,Math.max(above,below)-16))+'px';
    preview.style.top=(below>=preview.offsetHeight+gap||below>=above?box.bottom+gap:box.top-preview.offsetHeight-gap)+'px';
    preview.scrollTop=0;
}
// Only the visible campaign name opens the fixed placement card. Keep the
// identifier, row background and status cells outside its pointer target.
function campaignName(a,c,owner){
  const cell=el('div','','fmCampaignTitle');
  const name=el('button',c.name,'launchName');
  name.type='button';
  cell.append(name,el('small',[c.buyer||owner,c.assistant,c.id].filter(Boolean).join(' · ')));
  function show(){
    clearTimeout(closeTimer);
    if(trigger===name)return;
    closePreview();
    trigger=name;
    viewport=innerWidth+'x'+innerHeight;
    name.setAttribute('aria-describedby',preview.id);
    preview.classList.add('placementInfo');
    preview.append(el('strong',c.name));
    for(const [label,value] of [['Рекламный кабинет',a.name],['ID кабинета',a.id],
      ['Соцпрофиль',a.profile?.name||'Без соцпрофиля'],['Пользователь',a.user?.name]]){
      const line=el('div','','fmPreviewRow launchDetail');
      line.append(el('span',label),el('span',value||'—'));preview.append(line);
    }
    positionPreview(name,true);
  }
  name.onmouseenter=name.onfocus=name.onclick=show;
  name.onmouseleave=name.onblur=()=>{if(trigger===name)closePreview();};
  return cell;
}
function campaignCount(items,title){
  const pairs=items.flatMap(({a,rows})=>rows.map(c=>({a,c})));
  const active=pairs.filter(({c})=>liveCampaign(c)).length;
  const cell=el('span','');
  if(!pairs.length){cell.textContent='—';return cell;}
  const dot=el('button','','fmDot'+(active?' live':''));
  dot.type='button';
  const caption='Активны '+active+' из '+pairs.length;
  dot.setAttribute('aria-label','Кампании · '+title+' · '+caption);
  cell.append(dot,el('b',String(active),active?'fmLiveCount':''),el('span',' / '+pairs.length,'fmAllCount'));
  function show(){
    clearTimeout(closeTimer);
    if(trigger===dot)return;
    closePreview();
    trigger=dot;
    viewport=innerWidth+'x'+innerHeight;
    dot.setAttribute('aria-describedby',preview.id);
    preview.append(el('strong',title+' · '+caption));
    const sorted=pairs.slice().sort((x,y)=>Number(liveCampaign(y.c))-Number(liveCampaign(x.c))||y.c.spend-x.c.spend);
    for(const {a,c} of sorted){
      const item=el('div','','fmPreviewRow');
      const name=el('span',c.name);
      const reason=campaignReason(a,c);
      const note=reason||(!liveCampaign(c)?c.status==='ACTIVE'?(c.spend?'Нет свежего расхода':'Без расхода'):campaignLabel(c.status):'');
      const status=liveCampaign(c)?['Активна',note||((c.delivery==='idle')?'Расход не растёт':'')].filter(Boolean).join(' · '):note;
      name.append(el('small',[items.length>1?a.name:'',status].filter(Boolean).join(' · '),reason?'fmDanger':liveCampaign(c)?'fmLiveCount':''));
      item.append(name,el('span',a.missing?'—':money(c.spend)));
      preview.append(item);
    }
    positionPreview(dot);
  }
  dot.onmouseenter=dot.onfocus=show;
  dot.onmouseleave=dot.onblur=leavePreview;
  dot.onclick=e=>{e.stopPropagation();show();};
  return cell;
}
function profileBranch(key,items,filtered){
  const wrap=el('div','','fmBranch fmProfile');
  wrap.dataset.group=key;
  const state=filtered?searchExpanded:expanded;
  const panel=el('div','');
  const profile=items[0].a.profile;
  const accounts=items.filter(i=>!i.a.profileOnly);
  const active=items.some(i=>i.a.active);
  const head=el('div','','fmGrid fmAccountHead fmProfileHead');

  const name=el('button',profile?.name||'Без соцпрофиля','fmName');
  name.dataset.row='profile:'+key;
  name.append(el('small',[profile&&'ID '+profile.id,'РК · '+accounts.length].filter(Boolean).join(' · ')));
  const status=archive?'В архиве':active?'Активен':'Проверить';
  const stateCell=el('span','');
  if(profile)stateCell.append(badge(status,active?'active':'unknown'));
  if(profile?.expired)stateCell.append(el('small','Истёк доступ к соцпрофилю','fmWarn'));
  const added=items[0].a.profileOnly?'≈ '+date(items[0].a.added):'';
  name.type='button';head.onclick=()=>toggle(panel.hidden);
  head.append(name,stateCell,el('span',added),
    el('span',''),campaignCount(items,profile?.name||'Без соцпрофиля'),el('strong',money(items.reduce((n,i)=>n+i.spend,0))));
  function toggle(on,remember=true){
    if(remember)state.set(key,on);
    panel.hidden=!on;name.setAttribute('aria-expanded',String(on));
    if(on&&!panel.childElementCount){
      if(!accounts.length)panel.append(el('small','На этом полотне нет доступных РК','fmCheck'));
      else panel.append(...accounts.map(({a,rows})=>createAccount(a,rows)));
    }
  }
  wrap.append(head,panel);
  toggle(state.get(key)??(filtered||archive||!!profile&&(active||items.some(i=>groupOf(i.a)==='idle'))),false);
  return wrap;
}
function userBranch(user,profiles,filtered){
  const wrap=el('div','','fmBranch'),head=el('button','','fmBranchHead'),panel=el('div','');
  const items=profiles.flatMap(([,rows])=>rows);
  profiles.sort((a,b)=>Number(!!b[1][0].a.profile)-Number(!!a[1][0].a.profile));
  const count=profiles.filter(([,rows])=>rows[0].a.profile).length;
  head.dataset.row='user:'+user.id;head.type='button';
  head.append(el('span',user.name,'fmName'),el('span',user.role==='assistant'?'Ассистент':'Баер'),
    el('span','Соцаккаунты · '+count),el('span','РК · '+items.filter(i=>!i.a.profileOnly).length),
    el('strong',money(items.reduce((sum,i)=>sum+i.spend,0))));
  function toggle(on){
    panel.hidden=!on;head.setAttribute('aria-expanded',String(on));
    if(on&&!panel.childElementCount)panel.append(...profiles.map(([key,rows])=>profileBranch(key,rows,filtered)));
  }
  const state=filtered?searchExpanded:userOpen;
  head.onclick=()=>{state.set(user.id,panel.hidden);toggle(panel.hidden);};
  wrap.append(head,panel);toggle(state.get(user.id)??true);
  return wrap;
}
function campaignReason(a,c){
  if(a.kind==='banned')return 'Бан кабинета';
  if(a.missing||a.kind==='stale')return labels.stale;
  if(['payment','closed','gone','review','unknown'].includes(a.kind))return labels[a.kind];
  if(['BANNED','BLOCKED','DISABLED'].includes(c.status))return 'Заблокирована';
  return labels[campaignProblem(c)];
}
function campaignLabel(status){
  return ({PAUSED:'На паузе',DELETED:'Удалена',ARCHIVED:'В архиве',PENDING_REVIEW:'На проверке',UNKNOWN:'Нет статуса'})[status]||status;
}
function campaignRow(a,c){
  const row=el('div','','fmCampaign');
  row.dataset.row='campaign:'+a.id+':'+c.id;
  const name=campaignName(a,c,'Без привязки');
  const status=el('span','');
  const active=c.status==='ACTIVE';
  const reason=['banned','payment','closed','gone'].includes(a.kind)?a.kind:campaignProblem(c);
  const issue=campaignReason(a,c);
  const activity=el('div','');
  if(a.kind==='stale'||a.missing&&a.kind!=='banned'){status.append(badge(labels.stale,'unknown'));}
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
    status.append(badge(campaignLabel(c.status),'unknown'));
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
  const header=el('div','','fmGrid fmAccountHead');
  const title=el('button',a.name,'fmName');
  title.dataset.row='account:'+a.id;
  title.dataset.account=a.id;
  title.type='button';
  title.append(el('small',[a.id,...new Set(rows.map(c=>c.buyer||'Без привязки'))].join(' · ')));
  const kind=el('span','');
  const status=a.kind==='banned'?labels.banned:a.inactive?'Более 5 дней':a.active?'Активен':a.kind==='unknown'&&a.status?a.status:labels[a.kind];
  kind.append(badge(status,a.active?'active':a.inactive&&a.kind!=='banned'?'unknown':a.kind));
  if(a.kind==='stale'&&!a.inactive)kind.append(el('small',a.synced?'FB · '+date(a.synced):'Нет даты синхронизации'));
  else if(a.missing)kind.append(el('small',labels.stale));
  else if(a.synced)kind.title='Синхронизация FB · '+date(a.synced);
  const added=el('span',date(a.added));
  if(a.observed)added.append(el('small','Замечен в CRM'));
  else if(a.estimated)added.append(el('small','По подключению'));
  if(a.activityAt>a.added)added.append(el('small','Расход · '+date(a.activityAt)));
  const estimate=a.lastBan&&a.banSource==='estimate';
  const ban=el('span',(estimate?'≈ ':'')+date(a.lastBan));
  if(estimate)ban.title='Оценка по последнему изменению в TraffBraza';
  if(a.lastBan&&!a.bannedAt&&a.kind!=='banned')ban.append(el('small','Снят'));
  const count=campaignCount([{a,rows}],a.name);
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
    title.setAttribute('aria-expanded',String(on));panel.hidden=!on;
    if(on){
      opened.add(a.id);
      const sorted=[...rows].sort((x,y)=>priority(a,y)-priority(a,x)||y.spend-x.spend);
      panel.replaceChildren(...sorted.map(c=>campaignRow(a,c)));
      if(!sorted.length)panel.append(el('small','Кампаний пока нет','fmCheck'));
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
  closePreview();
  if(launches)return drawLaunches(preserve);
  const status=$('fmStatus').value,q=$('fmSearch').value.trim().toLowerCase();
  const items=[];
  let archived=0,active=0;
  for(const a of accounts){
    const accountMatch=[a.user?.name,a.profile?.name,a.profile?.id,a.id,a.name].join(' ').toLowerCase().includes(q);
    const rows=a.campaigns.filter(c=>(accountMatch||(c.name+' '+c.id).toLowerCase().includes(q))&&(!$('fmIdle').checked||idle(a,c)));
    if(!rows.length&&(!accountMatch||$('fmIdle').checked))continue;
    if(status==='active'?!a.active:status==='other'?a.active||['banned','payment','stale'].includes(a.kind):status&&a.kind!==status)continue;
    if(!a.profileOnly){if(a.archived)archived++;else active++;}
    if(archive!==a.archived)continue;
    items.push({a,rows,spend:a.missing?0:total(rows)});
  }
  $('fmCurrent').textContent='Кабинеты · '+active;$('fmArchive').textContent='Без соцпрофиля · '+archived;
  $('fmCurrent').setAttribute('aria-pressed',String(!archive));$('fmArchive').setAttribute('aria-pressed',String(archive));
  const order=Object.keys(groups);
  const rank=a=>a.active&&(!a.campaigns.length||groupOf(a)==='other')?0:order.indexOf(groupOf(a));
  items.sort((x,y)=>rank(x.a)-rank(y.a)||y.spend-x.spend||y.a.added-x.a.added||x.a.name.localeCompare(y.a.name));
  const all=items.flatMap(x=>x.rows);
  const noSpend=items.reduce((n,{a,rows})=>n+rows.filter(c=>idle(a,c)).length,0);
  const errors=items.reduce((n,{a,rows})=>n+rows.filter(c=>priority(a,c)===3).length,0);
  const summary=$('fmSummary');
  summary.replaceChildren();
  for(const [label,value,tone] of [['Соцаккаунты',new Set(items.map(i=>i.a.profile?.id).filter(Boolean)).size],['РК',items.filter(i=>!i.a.profileOnly).length],['Кампании',all.length],['С ошибкой',errors,'fmDanger'],
    ['Проверить расход',noSpend,'fmWarn'],['Расход сегодня',money(items.reduce((n,x)=>n+x.spend,0))]]){
    const item=el('span',label+' ');
    item.append(el('strong',String(value),value&&tone||''));
    summary.append(item);
  }
  const sections=Object.create(null),users=new Map();
  for(const item of items){
    const a=item.a,user=a.user||{id:'legacy',name:'Кабинеты',role:'buyer'};
    const key=profileKey(a);
    if(!users.has(user.id))users.set(user.id,{user,profiles:[]});
    if(!sections[key]){
      sections[key]=[];
      users.get(user.id).profiles.push([key,sections[key]]);
    }
    sections[key].push(item);
  }
  const filtered=!!(q||status||$('fmIdle').checked);
  const restore=preserve&&list.childElementCount?rememberTree(sections,filtered?searchExpanded:expanded):null;
  if(!preserve)searchExpanded.clear();
  list.replaceChildren(...[...users.values()].sort((a,b)=>Number(b.user.role==='buyer')-Number(a.user.role==='buyer'))
    .map(({user,profiles})=>userBranch(user,profiles,filtered)));
  if(!items.length)list.append(el('p',archive?'Нет кабинетов без соцпрофиля по этим фильтрам':'Нет кабинетов по этим фильтрам','fmEmpty'));
  restore?.();
}
const calendar=new Intl.DateTimeFormat('sv-SE',{timeZone:'Africa/Dar_es_Salaam'});
const dayKey=t=>t?calendar.format(t):'';
const launchDates=$('launchDates'),launchView=$('launchView'),launchDate=$('launchDate');
let period='week',activity='all',launchOrigin='all',lastDay='';
const dayState=new Map(),cabinetState=new Map(),searchState=new Map();
function launchList(accounts,from,to,query,today=dayKey(Date.now()),origin='all'){
  const result=[];
  for(const a of accounts){
    const parent=[a.name,a.id,a.profile?.name,a.profile?.id,a.user?.name].join(' ').toLowerCase();
    for(const c of a.campaigns){
      if(query&&!parent.includes(query)&&![c.name,c.id,c.buyer,c.assistant].join(' ').toLowerCase().includes(query))continue;
      const time=c.createdAt||c.firstSeenAt||0,created=dayKey(time);
      const paid={...c.dailySpend};
      if(c.day&&c.spend>0)paid[c.day]=c.spend;
      // A paid day carries once. A carry by itself never starts a new chain.
      const days=new Set([created]),carryDays=new Set();
      for(const [date,amount] of Object.entries(paid)){
        if(!(amount>0))continue;
        const next=new Date(Date.parse(date)+86400000).toISOString().slice(0,10);
        days.add(date);
        days.add(next);
        carryDays.add(next);
      }
      for(const day of days){
        if(day>today||from&&(day<from||day>to))continue;
        const fresh=!!created&&day===created;
        const carried=!fresh&&carryDays.has(day);
        if(origin==='new'&&!fresh||origin==='carried'&&!carried)continue;
        const spend=paid[day]??(day===c.day&&!a.missing?c.spend:null);
        result.push({a,c,time,day,spend,carried,live:liveCampaign(c)});
      }
    }
  }
  return result.sort((x,y)=>y.day.localeCompare(x.day)||y.time-x.time||x.c.id.localeCompare(y.c.id));
}
function launchRow({a,c,time,live,carried,spend},today){
  const row=el('div','','launchGrid launchRow');
  const name=campaignName(a,c,a.user?.name);
  const status=el('span','');
  status.append(badge(live?'Активна':'Неактивна',live?'active':'unknown'));
  const reason=campaignReason(a,c)||(c.removedAt?'Нет в списке FB':c.status!=='ACTIVE'?campaignLabel(c.status):
    c.day!==today?'Нет данных за сегодня':!c.spend?'Без расхода':c.delivery==='idle'?'Расход не растёт':'');
  if(reason)status.append(el('small',reason,priority(a,c)===3||a.kind==='banned'?'fmDanger':''));
  const created=el('span',(time&&!c.createdAt?'≈ ':'')+date(time));
  if(carried)created.append(el('small','Перенос','launchOrigin'));
  created.title=c.createdAt?'Создана в Facebook':time?'Впервые замечена в TraffBraza':'Дата неизвестна';
  row.append(name,status,created,el('strong',spend==null?'—':money(spend)));
  return row;
}
// Called for one day after filtering. Never merge different cabinet IDs
// that happen to share a display name, or sum several days of the same launch.
function groupCabinets(rows){
  const groups=new Map();
  for(const item of rows){
    const id=item.a.id;
    if(!groups.has(id))groups.set(id,{account:item.a,items:[],active:0,spend:0,missing:0});
    const group=groups.get(id);
    group.items.push(item);
    if(item.live)group.active++;
    if(item.spend==null)group.missing++;
    else group.spend+=item.spend;
  }
  return [...groups.values()].sort((a,b)=>Number(b.active>0)-Number(a.active>0)||b.spend-a.spend||
    a.account.name.localeCompare(b.account.name));
}
function cabinetBranch(day,{account,items,active,spend,missing},today,searching){
  const key=JSON.stringify([day,account.id]);
  const state=searching?searchState:cabinetState;
  const branch=el('details','','launchCabinet');
  const head=el('summary','','launchGrid');
  const label=el('div','','launchCabinetName');
  label.append(el('b',account.name),el('small','ID '+account.id));
  const count=el('span','Активны '+active+' из '+items.length,active?'fmLiveCount':'fmAllCount');
  const amount=el('strong',missing===items.length?'—':(missing?'≥ ':'')+money(spend));
  if(missing)amount.title='Нет данных о расходе по '+missing+' из '+items.length+' кампаний';
  head.append(label,count,amount);
  branch.append(head);
  function populate(){
    if(branch.open&&branch.childElementCount===1)branch.append(...items.map(r=>launchRow(r,today)));
  }
  branch.open=state.get(key)??(searching||active>0||activity!=='all'||launchOrigin!=='all');
  head.onclick=()=>state.set(key,!branch.open);
  populate();
  branch.ontoggle=populate;
  return branch;
}
function drawLaunches(preserve){
  const today=dayKey(Date.now());
  const ago=n=>dayKey(Date.parse(today)-n*86400000);
  lastDay=today;
  launchDate.max=today;
  if(period!=='date')launchDate.value=period==='today'?today:period==='yesterday'?ago(1):'';
  const from=period==='week'?ago(6):launchDate.value;
  const to=launchDate.value||today;
  for(const btn of launchDates.querySelectorAll('button'))btn.setAttribute('aria-pressed',String(btn.dataset.period===period));
  const q=$('launchSearch').value.trim().toLowerCase();
  for(const btn of launchView.querySelectorAll('[data-origin]')){
    btn.setAttribute('aria-pressed',String(btn.dataset.origin===launchOrigin));
  }
  const items=launchList(accounts,from,to,q,today,launchOrigin);
  const unique=new Set(items.map(r=>r.c));
  const active=[...unique].filter(liveCampaign).length;
  const totals={all:unique.size,active,off:unique.size-active};
  for(const btn of launchView.querySelectorAll('[data-live]')){
    const key=btn.dataset.live;
    btn.textContent=({all:'Все',active:'Активные',off:'Неактивные'})[key]+' · '+totals[key];
    btn.setAttribute('aria-pressed',String(key===activity));
  }
  const byDate=new Map();
  for(const item of items){
    if(activity!=='all'&&item.live!==(activity==='active'))continue;
    if(!byDate.has(item.day))byDate.set(item.day,[]);
    byDate.get(item.day).push(item);
  }
  const scroll=$('launchScroll'),top=scroll.scrollTop;
  const content=document.createDocumentFragment();
  const visible=[...byDate.values()].flat();
  $('launchSummary').textContent=[$('fmCanvas').textContent,'Кампаний · '+new Set(visible.map(x=>x.c)).size,'Кабинетов · '+new Set(visible.map(x=>x.a.id)).size].filter(Boolean).join('   /   ');
  for(const [day,rows] of byDate){
    const details=el('details',''),head=el('summary',day?day.split('-').reverse().join('.'):'Без даты');
    const cabinets=groupCabinets(rows);
    head.append(el('span','Кабинетов · '+cabinets.length),el('span','Кампаний · '+rows.length),
      el('span','Активны · '+rows.filter(r=>r.live).length,'fmLiveCount'));
    details.append(head);
    const populate=()=>{
      if(details.open&&details.childElementCount===1)details.append(...cabinets.map(group=>cabinetBranch(day,group,today,!!q)));
    };
    const state=q?searchState:dayState;
    details.open=state.get(day)??(!!q||period!=='all'||!content.childElementCount);
    populate();
    head.onclick=()=>state.set(day,!details.open);
    details.ontoggle=populate;
    content.append(details);
  }
  if(!byDate.size)content.append(el('p','Нет кампаний за выбранный период по этим фильтрам','fmEmpty'));
  $('launchRows').replaceChildren(content);
  scroll.scrollTop=preserve?top:0;
}
for(const b of launchDates.querySelectorAll('button'))b.onclick=()=>{
  period=b.dataset.period;dayState.clear();draw();
};
launchDate.onchange=()=>{period=launchDate.value?'date':'all';dayState.clear();draw();};
$('launchSearch').oninput=()=>{searchState.clear();draw();};
for(const b of launchView.querySelectorAll('[data-origin]'))b.onclick=()=>{launchOrigin=b.dataset.origin;draw();};
for(const b of launchView.querySelectorAll('[data-live]'))b.onclick=()=>{activity=b.dataset.live;draw();};
async function load(force=false){
  if(view.hidden||busy)return;
  const current=++seq;busy=true;clearTimeout(timer);
  $('fmRefresh').disabled=true;
  $('fmTime').textContent=accounts.length?'Обновление…':launches?'Загружаю кампании…':'Загружаю кабинеты…';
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
    const nextStamp=JSON.stringify([data.at,data.accounts.map(a=>[a.id,a.user?.id,a.user?.name,a.profile?.id,a.kind,a.archived,a.active,a.campaigns.map(c=>[c.id,c.live])])]);
    const changed=stamp!==nextStamp;
    stamp=nextStamp;
    if(changed||!accounts.length)accounts=data.accounts;
    $('fmTime').textContent=(data.updating?'Обновляю · ':data.failed?'Сбой синхронизации · ':data.partial?'Часть данных недоступна · ':'Проверено ')+date(data.at);
    if(data.updating)delay=10000;
    if(changed||(launches?lastDay!==dayKey(Date.now()):!list.childElementCount))draw(true);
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
window.closeAccountMonitor=()=>{
  $('launchRows').replaceChildren();$('launchSummary').textContent='';
  dayState.clear();cabinetState.clear();searchState.clear();closePreview();view.hidden=true;accounts=[];stamp=0;opened.clear();userOpen.clear();expanded.clear();searchExpanded.clear();list.replaceChildren();$('fmSummary').textContent='';seq++;busy=false;clearTimeout(timer);};
window.openAccountMonitor=(showLaunches=false)=>{
  launches=showLaunches;
  $('fmAccountTabs').hidden=$('fmAccountView').hidden=launches;
  launchDates.hidden=launchView.hidden=!launches;
  if(launches){
    $('launchSearch').value='';
    period='week';activity='all';launchOrigin='all';
    drawLaunches(false);
    $('launchRows').replaceChildren();
    $('launchSummary').textContent='';
  }
  view.hidden=false;
  $('fmCanvas').textContent=$('workspaceSwitcher')?.selectedOptions[0]?.textContent||window.currentUser?.name||'';
  load();
};
})();
