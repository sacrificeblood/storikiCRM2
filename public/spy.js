(()=>{
  const el=name=>document.getElementById('spy'+name);
  const banned=new Set('это как что она его для уже или мне было меня так только когда еще чтобы the and for that this with was you from have had but not are link https www com'.split(' '));
  function words(text){
    const clean=text.toLowerCase().replace(/https?:\/\/\S+|\S+@\S+|\{\{.*?\}\}/gu,' ');
    return (clean.match(/[\p{L}\p{M}]{3,}/gu)||[]).filter(w=>!banned.has(w)&&w.length<36);
  }
  function frequencies(text){
    const map=new Map();
    for(const word of words(text))map.set(word,(map.get(word)||0)+1);
    return map;
  }
  let docs=[],example=new Map(),results=[],cursor='',request=null,loading=false,busy=false,total=0;
  function button(label,action){
    const b=document.createElement('button');
    b.className='btn btn-ghost';b.type='button';b.textContent=label;b.onclick=action;return b;
  }
  function selectVariant(){
    const variant=docs[el('Doc').value]?.variations[el('Variant').value];
    const body=variant?.content||'';
    example=frequencies(body);
    el('Example').hidden=!body;
    el('Example').querySelector('p').textContent=body;
    el('Words').replaceChildren();
    const terms=[...example].sort((a,b)=>b[1]-a[1]||b[0].length-a[0].length).slice(0,12).map(([term])=>term);
    el('Query').value=terms.slice(0,3).join(' ');
    for(const term of terms)el('Words').append(button(term,()=>{
      const input=el('Query'),tokens=input.value.trim().split(/\s+/).filter(Boolean);
      input.value=(tokens.includes(term)?tokens.filter(t=>t!==term):tokens.concat(term)).join(' ');
      clearResults();
    }));
    clearResults();
  }
  function clearResults(){
    request=null;results=[];cursor='';el('More').hidden=true;el('Status').textContent='';el('Results').replaceChildren();
  }
  el('Doc').onchange=()=>{
    const variants=docs[el('Doc').value]?.variations||[];
    el('Variant').replaceChildren(...variants.map((v,i)=>new Option(v.title,String(i))));
    el('Variant').disabled=!variants.length;
    selectVariant();
  };
  el('Variant').onchange=selectVariant;
  el('Form').oninput=clearResults;
  el('Key').oninput=clearResults;
  window.openSpy=async()=>{
    if(loading)return;
    loading=true;
    try{
      const res=await fetch('/api/creative-text-library');
      if(!res.ok)throw Error();
      const data=await res.json();
      const old=docs[el('Doc').value];
      const previous=old?.variations[el('Variant').value];
      docs=data.documents;
      el('Doc').replaceChildren(new Option('Без примера',''),...docs.map((d,i)=>new Option(d.title+' · '+d.author,String(i))));
      const index=docs.findIndex(d=>d.id===old?.id);
      if(index>=0)el('Doc').value=String(index);
      if(old&&(index<0||docs[index].variations[el('Variant').value]?.content!==previous?.content))el('Doc').onchange();
      el('Library').textContent='Выбери пример или введи запрос вручную. Нажатие на слово добавляет или убирает его из запроса.';
    }catch{el('Library').textContent='Data Base недоступна. Можно искать вручную.';}
    finally{loading=false;}
  };
  function render(){
    const list=el('Results');list.replaceChildren();
    const seen=new Set();
    const cards=[];
    for(const ad of results){
      for(const body of ad.bodies){
        const text=body.trim();
        if(text.length<Number(el('Min').value)||seen.has(text))continue;
        seen.add(text);
        const dict=frequencies(text);
        const common=[...dict.keys()].filter(w=>example.has(w));
        const score=common.length/Math.sqrt((example.size||1)*(dict.size||1));
        cards.push({ad,text,score,common});
      }
    }
    cards.sort((a,b)=>b.score-a.score||b.text.length-a.text.length);
    for(const {ad,text,common} of cards){
      const card=document.createElement('article');card.className='spy-card';
      const title=document.createElement('strong');
      title.textContent=[ad.page||'Tyver',ad.countries.join(', '),ad.date?.slice(0,10),text.length+' симв.'].filter(Boolean).join(' · ');
      const details=document.createElement('details'),summary=document.createElement('summary'),full=document.createElement('p');
      summary.dir=full.dir='auto';
      summary.textContent=text.length>220?text.slice(0,220)+'…':text;
      full.textContent=text;
      if(text.length>220){
        details.append(summary,full);
        details.ontoggle=()=>summary.textContent=details.open?'Свернуть':text.slice(0,220)+'…';
      }
      card.append(title,text.length>220?details:full);
      if(example.size){
        const why=document.createElement('small');
        why.textContent='Общих слов: '+common.length+(common.length?' · '+common.slice(0,8).join(', '):'');
        card.append(why);
      }
      const actions=document.createElement('div');actions.className='spy-actions';
      actions.append(button('Копировать текст',async event=>{
        const b=event.currentTarget;
        try{await navigator.clipboard.writeText(text);b.textContent='Скопировано';}
        catch{b.textContent='Выдели текст вручную';}
      }));
      if(/^\d+$/.test(ad.id)){
        const a=document.createElement('a');a.href='https://www.facebook.com/ads/library/?id='+ad.id;
        a.target='_blank';a.rel='noopener noreferrer';a.textContent='Meta Ad Library ↗';actions.append(a);
      }
      card.append(actions);list.append(card);
    }
    el('Status').textContent='Текстов: '+cards.length+' · Объявлений загружено: '+results.length+' из '+(total??results.length)+
      (!cards.length&&results.length?' · Уменьши длину текста или загрузи ещё.':'');
    el('More').hidden=!cursor;
  }
  el('Min').oninput=()=>{if(request&&!busy)render();};
  async function search(more){
    if(busy)return;
    const key=el('Key').value.trim();
    if(!key){el('Status').textContent='Добавь API-ключ Tyver.';el('Key').focus();return;}
    if(!more){
      clearResults();
      request={search:el('Query').value.trim(),country:el('Geo').value.trim().toUpperCase(),exact:el('Exact').checked};
    }
    const current=request;
    if(!current)return;
    busy=el('Search').disabled=el('More').disabled=true;
    el('Status').textContent='Поиск в Tyver…';
    try{
      const response=await fetch('/api/spy/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...current,key,cursor})});
      const data=await response.json();
      if(current!==request)return;
      if(!response.ok){el('Status').textContent=data.error||'Ошибка поиска';return;}
      results.push(...data.items);cursor=data.cursor;total=data.total;render();
    }catch{if(current===request)el('Status').textContent='Не удалось загрузить объявления. Повтори поиск.';}
    finally{busy=el('Search').disabled=el('More').disabled=false;}
  }
  el('Form').onsubmit=e=>{e.preventDefault();search(false);};
  el('More').onclick=()=>search(true);
})();
