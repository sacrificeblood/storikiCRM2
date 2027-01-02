(()=>{
const view=document.getElementById('statsView'),$=id=>view.querySelector('#'+id);
const dateFormat=new Intl.DateTimeFormat('sv-SE',{timeZone:'Africa/Dar_es_Salaam'});
const today=(offset=0)=>dateFormat.format(Date.now()+offset*86400000);
const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const money=v=>dollars.format(v);
const sign=v=>v>0?'positive':v<0?'negative':'';
const roi=r=>r.spend?((r.revenue-r.spend)*100/r.spend).toFixed(1)+'%':'—';
const keys=['spend','revenue','profit','roi','deposits','cpd','installs','cpi','epc','ctr','cpc','regs','cpr'];
const labels=['Расход FB','Доход','Профит','ROI','Депозиты','CPD','Инсталлы','CPI','EPC','CTR FB','CPC FB','Регистрации','CPR'];
// Match the two amounts shown in each row. Source values remain unrounded for rollups.
const decimal=new Intl.NumberFormat('en-US',{useGrouping:false,maximumFractionDigits:2});
const shownCents=v=>Math.round(Number(decimal.format(v))*100);
function rates(r){
  r.profit=(shownCents(r.revenue)-shownCents(r.spend))/100;
  r.roi=r.spend?r.profit/r.spend:null;
  r.cpd=r.deposits>0?r.spend/r.deposits:null;
  r.cpr=r.regs>0?r.spend/r.regs:null;
  r.cpi=r.installs>0?r.spend/r.installs:null;
  r.ctr=r.impressions>0?100*r.fbClicks/r.impressions:null;
  r.cpc=r.fbClicks>0?r.spend/r.fbClicks:null;
  r.epc=r.clicks>0?r.revenue/r.clicks:null;
  return r;
}
const value=(r,k)=>r[k]===null?'—':k==='ctr'?r.ctr.toFixed(2)+'%':['cpd','epc','cpc','cpi','cpr'].includes(k)?money(r[k]):(['profit','roi'].includes(k)&&r.profit>0?'+':'')+(k==='roi'?roi(r):['revenue','profit','spend'].includes(k)?money(r[k]):r[k]);
const el=(tag,text,cls='')=>{const n=document.createElement(tag);n.textContent=text;n.className=cls;return n};
let team=false,rows=[],sort='spend',dir=-1,request=0;
// A negative display amount means spend without that event. Keep raw rates
// intact so parent rows always use the original counters and total spend.
const eventFor={cpd:'deposits',cpi:'installs',cpr:'regs'};
const eventNames={deposits:'депозитов',installs:'инсталлов',regs:'регистраций'};
function noEvent(r,k){
  return eventFor[k]&&r[eventFor[k]]===0&&r.spend>0;
}
function metric(tag,r,k){
  if(eventNames[k]&&r[k]===0)return el(tag,'—','missing');
  if(noEvent(r,k)){
    const cell=el(tag,'−'+money(r.spend),'negative');
    cell.title='Расход FB без '+eventNames[eventFor[k]];
    return cell;
  }
  const tone=r[k]===null?'missing':['profit','roi'].includes(k)?sign(r.profit):'';
  const cell=el(tag,value(r,k),tone);
  if(k==='installs')cell.title='Уникальные клики трекера';
  if(k==='cpi')cell.title=r.installs==null?'Трекер не передал уникальные клики':
    r.installs>0?'Расход FB / уникальные клики трекера · '+money(r.spend)+' / '+r.installs+' = '+cell.textContent:
    'Нет уникальных кликов трекера';
  if(k==='cpr')cell.title='Расход FB / регистрации трекера';
  if(k==='cpd')cell.title='Расход FB / депозиты трекера';
  return cell;
}
function searchIndex(r){
  const accounts=(r.accounts||[]).flatMap(a=>[a.name,a.id,...(a.campaignIds||[])]);
  return [r.sub1,r.creative,r.geo,r.buyer,r.assistant||'Без ассиста',...accounts]
    .filter(Boolean).join(' ').toLowerCase().replace(/[_\s]+/g,' ');
}
function searchTerms(query){
  return query.toLowerCase().replace(/\bsub1=/g,' ').split(/[\s,;]+/).filter(Boolean)
    .map(t=>t.replace(/_+/g,' '));
}
function matchesSearch(r,terms){
  return terms.every(term=>r.search.includes(term));
}
let buyerGroups=[];
function matchesBuyer(row,selected){
  if(!selected)return true;
  if(!selected.startsWith('tl:'))return row.buyer===selected;
  return !!buyerGroups.find(g=>'tl:'+g.lead===selected)?.buyers.includes(row.buyer);
}
function filters(){
  for(const key of ['buyer','assistant','geo']){
    const field=$(key),old=field.value;
    const options=[...new Set(rows.filter(r=>key!=='assistant'||matchesBuyer(r,$('buyer').value)).map(r=>r[key]))].sort();
    field.replaceChildren(new Option({buyer:'Все баеры',assistant:'Все ассисты',geo:'Все GEO'}[key],''),...options.map(v=>new Option(v||'Без ассиста',v||'-')));
    if(key==='buyer'){
      for(const group of buyerGroups)field.add(new Option(group.buyers.join(' + '),'tl:'+group.lead),1);
    }
    if([...field.options].some(o=>o.value===old))field.value=old;
  }
}
const expanded=new Set();
const searchCollapsed=new Set();
const isOpen=key=>$('query').value.trim()?!searchCollapsed.has(key):expanded.has(key);
function sum(items){
  const result={active:items.some(r=>r.active)};
  for(const k of ['spend','revenue','clicks','installs','regs','deposits','fbClicks','impressions'])
    result[k]=items.reduce((n,r)=>n==null||r[k]==null?null:n+r[k],0);
  return rates(result);
}
function compare(a,b){
  const x=noEvent(a,sort)?-a.spend:a[sort],y=noEvent(b,sort)?-b.spend:b[sort];
  if(x==null||y==null)return Number(x==null)-Number(y==null);
  return dir*(x-y);
}
function groups(items,key){
  const buckets=new Map();
  for(const item of items){
    const name=item[key];
    if(!buckets.has(name))buckets.set(name,[]);
    buckets.get(name).push(item);
  }
  return Array.from(buckets,([name,items])=>({...sum(items),name,items})).sort(compare);
}
function personalRows(list){
  const paid=list.filter(r=>r.spend>0).sort(compare);
  const extra=list.filter(r=>!r.spend);
  if(!extra.length)return paid;
  const branch='tracker:no-fb-spend';
  const summary={...sum(extra),name:'Трекер без расхода FB',level:'buyer',branch,size:extra.length+' sub1'};
  paid.push(summary);
  if(isOpen(branch))paid.push(...extra.sort((a,b)=>compare(a,b)||b.revenue-a.revenue));
  return paid;
}
function teamRows(list){
  const visible=[];
  for(const buyer of groups(list,'buyer')){
    const creatives=groups(buyer.items,'creative');
    visible.push({...buyer,level:'buyer',branch:buyer.name,size:creatives.length+' крео'});
    if(!isOpen(buyer.name))continue;
    for(const creative of creatives){
      const geos=groups(creative.items,'geo');
      const branch=JSON.stringify([buyer.name,creative.name]);
      visible.push({...creative,level:'creative',branch,size:geos.length+' GEO'});
      if(isOpen(branch))for(const geo of geos)visible.push({...geo,level:'geo'});
    }
  }
  return visible;
}
// One floating panel for the whole table, outside the scroll container.
const pop=el('div','','campaignPop');
pop.id='campaignAccounts';
pop.setAttribute('role','tooltip');
pop.hidden=true;
document.body.append(pop);
let anchor,hideTimer;
function closeAccounts(){
  clearTimeout(hideTimer);
  if(anchor)anchor.removeAttribute('aria-describedby');
  anchor=null;
  pop.hidden=true;
}
function scheduleClose(){clearTimeout(hideTimer);hideTimer=setTimeout(closeAccounts,160);}
pop.onmouseenter=()=>clearTimeout(hideTimer);
pop.onmouseleave=scheduleClose;
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeAccounts();});
document.addEventListener('pointerdown',e=>{
  if(anchor&&!anchor.contains(e.target)&&!pop.contains(e.target))closeAccounts();
});
document.addEventListener('scroll',e=>{if(anchor&&e.target!==pop)closeAccounts();},true);
window.addEventListener('resize',closeAccounts);
function sub1Cell(first,r){
  const accounts=r.accounts||[];
  const active=accounts.reduce((n,a)=>n+a.active,0);
  const unknown=accounts.length?accounts.reduce((n,a)=>n+a.unknown,0):r.count;
  const state=active?'live':unknown?'unknown':'off';
  const caption='Активны '+active+' из '+r.count+(unknown?' · Статус неизвестен у '+unknown:'');
  const line=el('div','','subLine');
  const dot=el('button','','campaignDot '+state);
  dot.type='button';
  dot.setAttribute('aria-label','Кампании Facebook · '+caption);
  const name=el('span',r.sub1,'subName');
  name.title=r.sub1;
  const part=r.creative&&r.sub1.toLowerCase().indexOf('_'+r.creative.toLowerCase()+'_');
  if(part>0){
    const start=part+1,end=start+r.creative.length;
    name.replaceChildren(r.sub1.slice(0,start),el('b',r.sub1.slice(start,end)),r.sub1.slice(end));
  }
  function display(){
    clearTimeout(hideTimer);
    if(anchor===dot)return;
    closeAccounts();
    anchor=dot;
    dot.setAttribute('aria-describedby',pop.id);
    pop.replaceChildren(el('strong',r.sub1),el('div',caption,'campaignSummary'),
      el('div','Кампании с расходом за период · статус на момент загрузки','campaignNote'));
    for(const account of accounts){
      const item=el('div','','campaignAccount'),label=el('div',account.name||account.id||'Кабинет не указан');
      if(account.name&&account.id)label.append(el('small',account.id));
      const counts=el('span',account.active+' из '+account.count+' активны');
      if(account.banned)counts.append(el('small','Бан кабинета','negative'));
      else if(account.stale)counts.append(el('small','Кабинет неактивен · нет свежих данных FB'));
      else if(account.inactive)counts.append(el('small','Нет активных кампаний с расходом сегодня'));
      else if(account.unknown)counts.append(el('small','Неизвестно · '+account.unknown));
      item.append(label,counts);pop.append(item);
    }
    pop.hidden=false;
    pop.scrollTop=0;
    const rect=dot.getBoundingClientRect();
    pop.style.left=Math.max(8,Math.min(rect.left,innerWidth-pop.offsetWidth-8))+'px';
    const top=rect.bottom+3+pop.offsetHeight<=innerHeight-8?rect.bottom+3:rect.top-3-pop.offsetHeight;
    pop.style.top=Math.max(8,top)+'px';
  }
  dot.onmouseenter=display;
  dot.onmouseleave=scheduleClose;
  dot.onfocus=dot.onclick=display;
  dot.onblur=scheduleClose;
  if(r.spend>0)line.append(dot);
  line.append(name);
  first.append(line,el('small',[r.buyer,r.assistant,!r.tracked?'Только Facebook':''].filter(Boolean).join(' · '),'subOwner'));
}
function draw(){
  closeAccounts();
  const onlyActive=$('statActive').getAttribute('aria-pressed')==='true';
  const terms=searchTerms($('query').value);
  const list=rows.filter(r=>(!onlyActive||r.active)
    &&matchesBuyer(r,$('buyer').value)
    &&['assistant','geo'].every(k=>!$(k).value||(r[k]||'-')===$(k).value)
    &&matchesSearch(r,terms));
  $('statClear').hidden=!terms.length&&!['buyer','assistant','geo'].some(id=>$(id).value);
  const total=sum(list);
  const cards=$('statCards');cards.replaceChildren();
  const finance=el('div','','finance'),delivery=el('div','','delivery');
  cards.append(finance,delivery);
  for(const k of keys){
    const box=el('div','',k),amount=metric('strong',total,k);
    box.append(el('span',labels[keys.indexOf(k)]),amount);
    amount.style.setProperty('--digits',Math.max(10,amount.textContent.length));
    (keys.indexOf(k)<4?finance:delivery).append(box);
  }
  const body=$('statRows');body.replaceChildren();
  const visible=team?teamRows(list):personalRows(list);
  cards.hidden=!list.length;
  view.querySelector('.statTable').hidden=!list.length;
  columns.forEach((key,i)=>$('statHead').children[i+1].setAttribute('aria-sort',key===sort?(dir>0?'ascending':'descending'):'none'));
  for(const r of visible){
    const tr=el('tr','',r.level||''),first=el('td','');
    if(r.active)tr.classList.add('statLive');
    if(!team&&!r.branch){
      sub1Cell(first,r);
    }else if(r.branch){
      const toggle=el('button',r.name,'buyerToggle');
      toggle.setAttribute('aria-expanded',String(isOpen(r.branch)));
      toggle.dataset.branch=r.branch;
      toggle.append(el('span',r.size));
      first.append(toggle);
      tr.onclick=()=>{
        const state=$('query').value.trim()?searchCollapsed:expanded;
        if(state.has(r.branch))state.delete(r.branch);else state.add(r.branch);
        draw();
        Array.from(body.querySelectorAll('.buyerToggle')).find(b=>b.dataset.branch===r.branch)?.focus({preventScroll:true});
      };
    }else{
      first.textContent=r.name;

    }
    tr.append(first);
    for(const k of columns)tr.append(metric('td',r,k));
    body.append(tr);
  }
  $('statEmpty').textContent=terms.length?'По этому запросу ничего не найдено. Проверь период и фильтры.':onlyActive?'Нет активных кампаний с расходом по этим фильтрам.':'Нет расхода FB или событий трекера за выбранный период. Проверь фильтры и привязку тегов.';
  $('statEmpty').hidden=!!list.length;
}
function showAudit(data){
  const panel=$('statAudit'),audit=data.audit;
  panel.hidden=!audit;
  if(!audit)return;
  const gap=audit.source==null?null:Math.round((audit.source-audit.included)*100)/100;
  const title=panel.querySelector('summary');
  title.textContent='Сверка всей команды до фильтров · '+(gap===null?'нет итога FB':'FB '+money(audit.source)+(gap?' · расхождение '+money(gap):' · совпадает'))+
    (audit.unassigned?' · без привязки '+money(audit.unassigned):'');
  title.className=gap?'negative':'';
  const lines=panel.querySelector('div');
  lines.replaceChildren(el('p','По строкам CRM '+money(audit.included)+'. Кампании без привязки включены в общий расход.'));
  if(!team)for(const r of data.rows.filter(r=>r.buyer==='Без привязки'))lines.append(el('p',money(r.spend)+' · '+r.sub1));
}
let pending,timer,liveTimer,nextUpdate=0,lastStatus='';
function cancelLoad(){
  closeAccounts();
  clearTimeout(timer);
  clearTimeout(liveTimer);
  nextUpdate=0;
  pending?.abort();
  request++;
}
window.closeCampaignStats=cancelLoad;
// Poll visible current and next-day reports. A hidden tab catches up once on return.
function scheduleUpdate(){
  clearTimeout(liveTimer);
  if(!nextUpdate||view.hidden||document.hidden)return;
  liveTimer=setTimeout(()=>{
    if(view.hidden||document.hidden)return;
    if(anchor||dragged||layout.open){
      nextUpdate=Date.now()+3000;
      scheduleUpdate();
      return;
    }
    load(false,true);
  },Math.max(0,nextUpdate-Date.now()));
}
document.addEventListener('visibilitychange',scheduleUpdate);
// Refresh relative dates across midnight in UTC+3. Manual selections stay fixed.
function syncPeriod(){
  const max=today(1);
  $('from').max=$('to').max=max;
  const preset=view.querySelector('[data-days][aria-pressed="true"]')?.dataset.days;
  if(!preset)return;
  const end=preset==='tomorrow'?max:preset==='0'?today(-1):today();
  $('to').value=end;
  $('from').value=Number(preset)>1?today(1-Number(preset)):end;
}
function validPeriod(){
  const from=$('from').value,to=$('to').value;
  if(!from||!to)return 'Выбери обе даты.';
  if(from>to)return 'Дата начала позже даты окончания.';
  if(to>today(1))return 'Последняя доступная дата — завтра.';
  if(Date.parse(to)-Date.parse(from)>90*86400000)return 'Выбери период до 91 дня.';
  return '';
}
function renderReport(data,from,to,requestedRevision,background){
  const table=view.querySelector('.statTable');
  const {scrollLeft,scrollTop}=table;
  const oldColumns=columns;
  if(requestedRevision===revision&&revision===savedRevision&&Array.isArray(data.columns)
    &&data.columns.length===keys.length&&keys.every(k=>data.columns.includes(k))){
    columns=data.columns;
  }
  if(!background||$('statData').hidden||columns.some((k,i)=>k!==oldColumns[i]))renderHead();
  $('statConfigure').disabled=false;
  rows=data.rows.map(r=>rates({...r,search:searchIndex(r)}));
  buyerGroups=data.buyerGroups||[];
  showAudit(data);filters();draw();$('statData').hidden=false;
  if(background){
    table.scrollTop=scrollTop;
    table.scrollLeft=scrollLeft;
  }
  const status=$('statStatus');
  const time=data.loadedAt?new Date(data.loadedAt).toLocaleTimeString('ru-RU',{timeZone:'Africa/Dar_es_Salaam'}):'';
  lastStatus=(time?'Получено в '+time+' · ':'')+'UTC+3';
  status.textContent=lastStatus;
  const extra=data.unmatchedFB||data.unmatchedTracker?'Вне формата sub1 · FB '+data.unmatchedFB+', трекер '+data.unmatchedTracker:'';
  status.title=from+' — '+to+(extra?' · '+extra:'');
  if(to>today())status.append(el('span','FB по датам кабинетов · трекер UTC+3','statExceptions'));
  if(extra)status.append(el('span',extra,'statExceptions'));
}
async function load(refresh=false,background=false){
  cancelLoad();
  const previousEnd=$('to').value;
  syncPeriod();
  const seq=request,from=$('from').value,to=$('to').value;
  if(previousEnd!==to)background=false;
  const error=validPeriod();
  if(!background||error){
    lastStatus='';
    $('statData').hidden=true;
    $('statAudit').open=false;
    $('statStatus').textContent=error||'Загружаю трекер и Facebook…';
  }
  if(error)return;
  pending=new AbortController();
  const params=new URLSearchParams({view:team?'team':'personal',from,to,refresh:refresh?'1':'0',preview:background?'0':'1'});
  let retry=to>=today(),delay=from===to?45000:120000;
  try{
    for(let attempt=0;attempt<2;attempt++){
      const requestedRevision=savedRevision;
      const res=await fetch('/api/campaign-stats?'+params,{signal:pending.signal});
      const data=await res.json().catch(()=>({}));
      if(seq!==request)return;
      if(!res.ok){
        if(res.status===401||res.status===403){
          retry=false;
          lastStatus='';
          rows=[];
          $('statData').hidden=true;
        }
        throw Error(data.error||'Не удалось получить отчёт');
      }
      if(background&&(anchor||dragged||layout.open)){delay=3000;return;}
      renderReport(data,from,to,requestedRevision,background);
      if(!data.stale)return;
      $('statStatus').firstChild.textContent=lastStatus+' · Обновляю…';
      params.set('preview','0');
    }
  }catch(e){
    if(seq===request)$('statStatus').textContent=(lastStatus?lastStatus+' · Не обновлено. ':'')+e.message;
  }finally{
    if(seq===request&&retry){
      nextUpdate=Date.now()+delay;
      scheduleUpdate();
    }
  }
}
function datesChanged(){
  cancelLoad();
  view.querySelectorAll('[data-days]').forEach(btn=>btn.setAttribute('aria-pressed','false'));
  const error=validPeriod();
  $('statData').hidden=true;
  $('statStatus').textContent=error||'Загружаю период…';
  if(!error)timer=setTimeout(()=>load(),400);
}
for(const id of ['from','to']){
  const field=$(id);
  field.oninput=field.onchange=datesChanged;
  field.onfocus=()=>{field.max=today(1);};
}
syncPeriod();
$('statForm').onsubmit=e=>{e.preventDefault();load(true);};
for(const b of view.querySelectorAll('[data-days]'))b.onclick=()=>{
  view.querySelectorAll('[data-days]').forEach(btn=>btn.setAttribute('aria-pressed',String(btn===b)));
  load();
};
$('statActive').onclick=()=>{
  const toggle=$('statActive');
  toggle.setAttribute('aria-pressed',String(toggle.getAttribute('aria-pressed')!=='true'));
  draw();
  view.querySelector('.statTable').scrollTop=0;
};
for(const id of ['buyer','assistant','geo','query'])$(id).oninput=()=>{
  if(id==='buyer')filters();
  searchCollapsed.clear();
  draw();
  const table=view.querySelector('.statTable');
  table.scrollTop=table.scrollLeft=0;
};
$('statClear').onclick=()=>{
  for(const id of ['buyer','assistant','geo','query'])$(id).value='';
  filters();
  $('query').dispatchEvent(new Event('input'));
  $('query').focus();
};
let columns=keys.slice(),draft,dragged,revision=0,savedRevision=0;
let writing=Promise.resolve();
const layout=$('statLayout'),head=$('statHead'),saved=$('statSaved');
const label=k=>labels[keys.indexOf(k)];
function move(order,from,to){
  const next=order.slice();
  next.splice(to,0,...next.splice(from,1));
  return next;
}
function setColumns(next){
  columns=next;
  renderHead();
  draw();
  const id=++revision,actor=window.currentUser.id;
  saved.textContent='Сохраняю…';
  // Serialize drags so slower earlier requests cannot overwrite the last one.
  writing=writing.then(async()=>{
    if(id!==revision)return;
    const response=await fetch('/api/campaign-stats/columns',{method:'PUT',
      headers:{'Content-Type':'application/json','X-CRM-User':actor},
      body:JSON.stringify({columns:next}),keepalive:true});
    if(!response.ok)throw Error();
    savedRevision=id;
    if(id===revision)saved.textContent='Порядок сохранён';
  }).catch(()=>{
    if(id===revision)saved.textContent='Не сохранилось. Нажми «Колонки» и повтори.';
  });
}
function renderHead(){
  head.replaceChildren(el('th',team?'Баер / Крео / GEO':'Sub1'));
  columns.forEach((k,i)=>{
    const th=el('th',''),b=el('button',k==='regs'?'Регистр.':label(k));
    th.scope='col';th.draggable=true;
    th.title='Перетащи колонку или используй Alt + ← / →. Клик для сортировки.';
    b.type='button';b.setAttribute('aria-label',label(k));
    b.onclick=()=>{dir=sort===k?-dir:-1;sort=k;draw();};
    b.onkeydown=e=>{
      if(!e.altKey||!['ArrowLeft','ArrowRight'].includes(e.key))return;
      e.preventDefault();
      const target=i+(e.key==='ArrowLeft'?-1:1);
      if(target<0||target>=columns.length)return;
      setColumns(move(columns,i,target));
      head.children[target+1].firstChild.focus();
    };
    th.ondragstart=e=>{
      dragged=k;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',label(k));
    };
    th.ondragover=e=>{
      if(!dragged||dragged===k)return;
      e.preventDefault();e.dataTransfer.dropEffect='move';
      th.className=columns.indexOf(dragged)<i?'dropRight':'dropLeft';
    };
    th.ondragleave=e=>{if(!th.contains(e.relatedTarget))th.className='';};
    th.ondragend=()=>{dragged=null;for(const cell of head.children)cell.className='';};
    th.ondrop=e=>{
      e.preventDefault();
      const from=columns.indexOf(dragged);dragged=null;
      if(from!==-1&&from!==i)setColumns(move(columns,from,i));
    };
    th.append(b);head.append(th);
  });
}
function editColumns(){
  $('statOrder').replaceChildren(...draft.map((k,i)=>{
    const line=el('div','');
    line.append(el('span',label(k)));
    for(const step of [-1,1]){
      const target=i+step,btn=el('button',step===1?'↓':'↑');
      btn.type='button';btn.disabled=target<0||target>=draft.length;
      btn.setAttribute('aria-label',label(k)+(step===1?' ниже':' выше'));
      btn.onclick=()=>{
        draft=move(draft,i,target);editColumns();
        const buttons=$('statOrder').children[target].querySelectorAll('button');
        const same=buttons[step===1?1:0];
        (same.disabled?buttons[step===1?0:1]:same).focus();
      };
      line.append(btn);
    }
    return line;
  }));
}
$('statConfigure').disabled=true;
$('statConfigure').onclick=()=>{draft=columns.slice();editColumns();layout.showModal();$('statOrder').scrollTop=0;};
$('statReset').onclick=()=>{draft=keys.slice();editColumns();};
$('statCancel').onclick=()=>layout.close();
$('statApply').onclick=()=>{layout.close();setColumns(draft);};
$('statAdmin').ontoggle=async()=>{
  if(!$('statAdmin').open)return;
  const wrap=$('statUsers');wrap.textContent='Загрузка…';
  const res=await fetch('/api/campaign-stats/users');
  if(!res.ok){wrap.textContent='Нет доступа';return;}
  wrap.replaceChildren();
  for(const user of await res.json()){
    const line=el('div',''),input=el('input',''),b=el('button','Сохранить');
    input.value=user.tags.join(', ');input.placeholder='Теги через запятую';
    line.append(el('span',user.name+' · '+(user.role==='buyer'?'баер':'ассист')),input,b);
    b.onclick=async()=>{
      const tags=input.value.toLowerCase().split(/[,\s]+/).filter(Boolean);
      const saved=await fetch('/api/campaign-stats/users/'+encodeURIComponent(user.id),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({tags})});
      b.textContent=saved.ok?'Сохранено':saved.status===409?'Тег занят':'Ошибка';
    };wrap.append(line);
  }
};
window.openCampaignStats=(shared=false)=>{
  if(team!==shared){
    for(const id of ['buyer','assistant','geo','query'])$(id).value='';
    $('statActive').setAttribute('aria-pressed','false');
    team=shared;
  }
  view.classList.toggle('personalStats',!team);
  $('statHead').firstElementChild.textContent=team?'Баер / Крео / GEO':'Sub1';
  $('query').placeholder=team?'Баер, ассист, крео или GEO':'Крео, sub1, кабинет или ID';
  $('statAdmin').hidden=team||window.currentUser?.role!=='admin';
  load();
};
})();
