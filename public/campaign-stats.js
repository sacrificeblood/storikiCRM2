(()=>{
const view=document.getElementById('statsView'),$=id=>view.querySelector('#'+id);
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Africa/Dar_es_Salaam'}).format(new Date());
const money=v=>v.toLocaleString('en-US',{style:'currency',currency:'USD'});
const sign=v=>v>0?'positive':v<0?'negative':'';
const roi=r=>r.spend?((r.revenue-r.spend)*100/r.spend).toFixed(1)+'%':'—';
const keys=['spend','revenue','profit','roi','cpd','epc','clicks','installs','regs','deposits','sales','count'];
const labels=['Расход FB','Доход','Профит','ROI','CPD','EPC','Клики','Инсталлы','Регистрации','Депозиты','Продажи','Кампании'];
function rates(r){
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
function draw(){
  const list=rows.filter(r=>['buyer','assistant','geo'].every(k=>!$(k).value||(r[k]||'-')===$(k).value)&&r.sub1.toLowerCase().includes($('query').value.trim().toLowerCase()));
  const total={};
  for(const k of keys)if(!['roi','cpd','epc'].includes(k))total[k]=list.reduce((n,r)=>n+r[k],0);
  rates(total);
  const cards=$('statCards');cards.replaceChildren();
  for(const k of ['spend','installs','deposits','revenue','profit','roi','cpd','epc']){
    const box=el('div','',k);box.append(el('span',labels[keys.indexOf(k)]),el('strong',value(total,k),k==='profit'||k==='roi'&&total.spend?sign(total.profit):''));cards.append(box);
  }
  const body=$('statRows');body.replaceChildren();
  list.sort((a,b)=>a[sort]==null||b[sort]==null?Number(a[sort]==null)-Number(b[sort]==null):dir*(a[sort]-b[sort]));
  cards.hidden=!list.length;
  view.querySelector('.statTable').hidden=!list.length;
  keys.forEach((key,i)=>$('statHead').children[i+1].setAttribute('aria-sort',key===sort?(dir>0?'ascending':'descending'):'none'));
  for(const r of [total,...list]){
    const tr=el('tr',''),first=el('td',r===total?(team?'Итого по выборке':'Итого · '+list.length+' sub1'):r.sub1);
    if(r!==total)first.append(el('small',[team?'':r.buyer,team?'':r.assistant,!r.tracked?'Только Facebook':!r.count?'Только трекер':''].filter(Boolean).join(' · ')));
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
    rows=data.rows.filter(r=>r.spend>0).map(r=>rates({...r,sub1:team?[r.buyer,r.assistant||'Без ассиста',r.geo].join(' · '):r.sub1,profit:r.revenue-r.spend,roi:r.spend?r.revenue/r.spend-1:-Infinity}));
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
  $('statHead').firstElementChild.textContent=team?'Баер · Ассист · GEO':'Sub1';
  $('query').placeholder=team?'Баер, ассист или GEO':'Крео, CBO или sub1';
  $('statAdmin').hidden=team||window.currentUser?.role!=='admin';
  load();
};
})();
