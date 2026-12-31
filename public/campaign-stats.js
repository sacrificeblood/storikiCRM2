(()=>{
const view=document.getElementById('statsView'),$=id=>view.querySelector('#'+id);
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Africa/Dar_es_Salaam'}).format(new Date());
const money=v=>v.toLocaleString('en-US',{style:'currency',currency:'USD'});
const sign=v=>v>0?'positive':v<0?'negative':'';
const roi=r=>r.spend?((r.revenue-r.spend)*100/r.spend).toFixed(1)+'%':'—';
const keys=['spend','revenue','profit','roi','cpd','epc','clicks','installs','regs','deposits','count'];
const labels=['Расход FB','Доход','Профит','ROI','CPD','EPC','Клики','Инсталлы','Регистрации','Депозиты','Кампании'];
function rates(r){
  r.profit=r.revenue-r.spend;
  r.roi=r.spend?r.profit/r.spend:null;
  r.cpd=r.deposits>0?r.spend/r.deposits:null;
  r.epc=r.clicks>0?r.revenue/r.clicks:null;
  return r;
}
const value=(r,k)=>r[k]===null?'—':['cpd','epc'].includes(k)?money(r[k]):(['profit','roi'].includes(k)&&r.profit>0?'+':'')+(k==='roi'?roi(r):['revenue','profit','spend'].includes(k)?money(r[k]):r[k]);
const el=(tag,text,cls='')=>{const n=document.createElement(tag);n.textContent=text;n.className=cls;return n};
let team=false,rows=[],sort='spend',dir=-1,request=0;
function filters(){
  for(const key of ['buyer','assistant','geo']){
    const field=$(key),old=field.value;
    const options=[...new Set(rows.filter(r=>key!=='assistant'||!$('buyer').value||r.buyer===$('buyer').value).map(r=>r[key]))].sort();
    field.replaceChildren(new Option('Все',''),...options.map(v=>new Option(v||'Без ассиста',v||'-')));
    if([...field.options].some(o=>o.value===old))field.value=old;
  }
}
const expanded=new Set();
function sum(items){
  const result={};
  for(const k of ['spend','revenue','clicks','installs','regs','deposits','count'])
    result[k]=items.reduce((n,r)=>n+r[k],0);
  return rates(result);
}
function compare(a,b){
  if(a[sort]==null||b[sort]==null)return Number(a[sort]==null)-Number(b[sort]==null);
  return dir*(a[sort]-b[sort]);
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
function teamRows(list){
  const visible=[];
  for(const buyer of groups(list,'buyer')){
    const creatives=groups(buyer.items,'creative');
    visible.push({...buyer,level:'buyer',size:creatives.length});
    if(!expanded.has(buyer.name))continue;
    for(const creative of creatives){
      const geos=groups(creative.items,'geo');
      visible.push({...creative,level:'creative',geo:geos.length===1?geos[0].name:''});
      if(geos.length>1)for(const geo of geos)visible.push({...geo,level:'geo'});
    }
  }
  return visible;
}
function draw(){
  const list=rows.filter(r=>['buyer','assistant','geo'].every(k=>!$(k).value||(r[k]||'-')===$(k).value)&&r.sub1.toLowerCase().includes($('query').value.trim().toLowerCase()));
  const total=sum(list);
  const cards=$('statCards');cards.replaceChildren();
  for(const k of ['spend','installs','deposits','revenue','profit','roi','cpd','epc']){
    const box=el('div','',k);box.append(el('span',labels[keys.indexOf(k)]),el('strong',value(total,k),k==='profit'||k==='roi'&&total.spend?sign(total.profit):''));cards.append(box);
  }
  const body=$('statRows');body.replaceChildren();
  const visible=team?teamRows(list):list.sort(compare);
  cards.hidden=!list.length;
  view.querySelector('.statTable').hidden=!list.length;
  keys.forEach((key,i)=>$('statHead').children[i+1].setAttribute('aria-sort',key===sort?(dir>0?'ascending':'descending'):'none'));
  for(const r of [total,...visible]){
    const tr=el('tr','',r.level||''),first=el('td','');
    if(r===total)first.textContent=team?'Итого по выборке':'Итого · '+list.length+' sub1';
    else if(!team){
      first.textContent=r.sub1;
      first.append(el('small',[r.buyer,r.assistant,!r.tracked?'Только Facebook':''].filter(Boolean).join(' · ')));
    }else if(r.level==='buyer'){
      const toggle=el('button',r.name,'buyerToggle');
      toggle.setAttribute('aria-expanded',String(expanded.has(r.name)));
      toggle.append(el('span',r.size+' крео'));
      first.append(toggle);
      tr.onclick=()=>{
        if(expanded.has(r.name))expanded.delete(r.name);else expanded.add(r.name);
        draw();
        Array.from(body.querySelectorAll('.buyerToggle')).find(b=>b.firstChild.textContent===r.name)?.focus({preventScroll:true});
      };
    }else{
      first.textContent=r.name;
      if(r.geo)first.append(el('span',r.geo,'geoTag'));
    }
    tr.append(first);
    for(const k of keys)tr.append(el('td',value(r,k),k==='profit'||k==='roi'&&r.spend?sign(r.profit):''));
    body.append(tr);
  }
  $('statEmpty').hidden=!!list.length;
}
async function load(){
  const seq=++request;
  $('statStatus').textContent='Загружаю трекер и Facebook…';$('statData').hidden=true;
  try{
    const res=await fetch('/api/campaign-stats?'+new URLSearchParams({view:team?'team':'personal',from:$('from').value,to:$('to').value}));
    const data=await res.json().catch(()=>({}));
    if(seq!==request)return;
    if(!res.ok)throw Error(data.error||'Нет доступа к отчёту');
    rows=data.rows.filter(r=>r.spend>0).map(r=>rates({...r,sub1:team?[r.buyer,r.assistant||'Без ассиста',r.creative,r.geo].join(' · '):r.sub1}));
    filters();draw();$('statData').hidden=false;
    $('statStatus').textContent='Данные за '+$('from').value+' — '+$('to').value+' · UTC+3'+(data.unmatchedFB||data.unmatchedTracker?' · Вне формата sub1 — FB '+data.unmatchedFB+', трекер '+data.unmatchedTracker:'');
  }catch(e){if(seq===request)$('statStatus').textContent=e.message;}
}
for(const id of ['from','to']){$(id).oninput=()=>view.querySelectorAll('[data-days]').forEach(btn=>btn.setAttribute('aria-pressed','false'));$(id).value=today;$(id).max=today;}
$('statForm').onsubmit=e=>{e.preventDefault();load();};
for(const b of view.querySelectorAll('[data-days]'))b.onclick=()=>{
  view.querySelectorAll('[data-days]').forEach(btn=>btn.setAttribute('aria-pressed',String(btn===b)));
  const n=Number(b.dataset.days);
  $('to').value=n===0?new Date(Date.parse(today)-86400000).toISOString().slice(0,10):today;
  $('from').value=n<=1?$('to').value:new Date(Date.parse(today)-(n-1)*86400000).toISOString().slice(0,10);load();
};
for(const id of ['buyer','assistant','geo','query'])$(id).oninput=()=>{if(id==='buyer')filters();draw();};
keys.forEach((k,i)=>{
  const th=el('th',''),b=el('button',labels[i]);b.onclick=()=>{dir=sort===k?-dir:-1;sort=k;draw();};th.append(b);$('statHead').append(th);
});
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
    team=shared;
  }
  $('statHead').firstElementChild.textContent=team?'Баер / Крео / GEO':'Sub1';
  $('query').placeholder=team?'Баер, ассист, крео или GEO':'Крео, CBO или sub1';
  $('statAdmin').hidden=team||window.currentUser?.role!=='admin';
  load();
};
})();
