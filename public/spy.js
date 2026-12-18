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
  let docs=[],example=new Map(),matched=0,cursor='',request=null,loading=false,busy=false,scanned=0;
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
    el('Query').value='';
    for(const term of terms)el('Words').append(button(term,()=>{
      const input=el('Query'),tokens=input.value.trim().split(/\s+/).filter(Boolean);
      input.value=(tokens.includes(term)?tokens.filter(t=>t!==term):tokens.concat(term)).join(' ');
      clearResults();
    }));
    clearResults();
  }
  function clearResults(){
    clearTimeout(timer);emptyPages=0;paused=false;
    windowed.disconnect();
    for(const slot of el('Results').children)release(slot);
    scanned=matched=0;request=null;cursor='';el('More').hidden=true;el('Status').textContent='';el('Results').replaceChildren();
  }
  el('Doc').onchange=()=>{
    const variants=docs[el('Doc').value]?.variations||[];
    el('Variant').replaceChildren(...variants.map((v,i)=>new Option(v.title,String(i))));
    el('Variant').disabled=!variants.length;
    selectVariant();
  };
  el('Variant').onchange=selectVariant;
  el('Region').onchange=()=>{el('Geo').value='';clearResults();};
  el('Geo').oninput=()=>{if(el('Geo').value)el('Region').value='';};
  el('Form').oninput=clearResults;
  window.openSpy=async()=>{
    queueNext();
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
      el('Library').textContent='Пример влияет на сортировку. Чтобы ограничить поиск, выбери слова или введи их вручную.';
    }catch{el('Library').textContent='Data Base недоступна. Можно искать вручную.';}
    finally{loading=false;}
  };
  function release(slot){
    const video=slot.querySelector('video');
    if(video){video.pause();video.removeAttribute('src');video.load();}
    slot.replaceChildren();
  }
  const windowed=new IntersectionObserver(entries=>{
    for(const {target:slot,isIntersecting} of entries){
      if(!slot.isConnected)continue;
      if(isIntersecting&&!slot.firstChild){
        slot.append(makeCard(slot.story));
      }else if(!isIntersecting&&slot.firstChild){
        release(slot);
      }
    }
  },{rootMargin:'360px 0px'});
  const dialog=el('Detail');
  dialog.onclose=()=>release(dialog);
  function sourceLinks(ad){
    const nav=document.createElement('div');nav.className='spy-sources';
    if(ad.id&&ad.id!=='undefined'){
      for(const [label,base] of [['Tyver','https://app.tyver.io/?id='],['Facebook','https://www.facebook.com/ads/library/?id=']]){
        const a=document.createElement('a');
        a.href=base+encodeURIComponent(ad.id);a.target='_blank';a.rel='noopener noreferrer';
        a.textContent=label+' ↗';nav.append(a);
      }
    }
    return nav;
  }
  function showStory({ad,text,count,common}){
    const top=sourceLinks(ad);
    top.append(button('Закрыть',()=>dialog.close()));
    const title=document.createElement('strong');
    title.textContent=[ad.page,...ad.countries,ad.cta,ad.date?.slice(0,10),Array.from(text).length+' симв.'].filter(Boolean).join(' · ');
    const body=document.createElement('p');body.dir='auto';body.textContent=text;
    const copy=button('Копировать текст',async()=>{
      try{await navigator.clipboard.writeText(text);copy.textContent='Скопировано';}
      catch{copy.textContent='Выдели текст вручную';}
    });
    dialog.replaceChildren(top,title);
    if(ad.media?.video){
      const video=document.createElement('video');
      video.controls=true;video.playsInline=true;video.preload='metadata';
      if(ad.media.poster)video.poster=ad.media.poster;
      video.src=ad.media.video;dialog.append(video);
    }else if(ad.media?.poster){
      const image=new Image();image.src=ad.media.poster;image.alt='Креатив';dialog.append(image);
    }
    if(example.size){
      const why=document.createElement('small');
      why.textContent='Общих слов: '+count+' · '+common.join(', ');dialog.append(why);
    }
    dialog.append(copy,body);dialog.showModal();dialog.scrollTop=0;
  }
  function makeCard(story){
    const {ad,text}=story,media=ad.media;
    const tile=document.createElement('article');
    const open=button('',()=>showStory(story));
    open.className='spy-photo';
    open.setAttribute('aria-label','Открыть креатив · '+(ad.page||ad.id));
    const fallback=()=>{
      const label=document.createElement('span');label.className='spy-no-image';
      label.textContent=text.slice(0,110)+'…';open.prepend(label);
    };
    const firstFrame=()=>{
      if(!media?.video)return fallback();
      const video=document.createElement('video');
      video.muted=true;video.playsInline=true;video.preload='metadata';
      video.onerror=()=>{if(video.hasAttribute('src')){video.remove();fallback();}};
      video.src=media.video+'#t=0.1';open.prepend(video);
    };
    if(media?.poster){
      const image=new Image();image.alt='';image.referrerPolicy='no-referrer';image.decoding='async';
      image.onerror=()=>{image.remove();if(open.isConnected)firstFrame();};
      image.src=media.poster;open.append(image);
    }else firstFrame();
    if(media?.video){
      const badge=document.createElement('span'),seconds=Math.round(media.duration||0);
      badge.textContent=seconds?'▶ '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'):'▶ Видео';
      open.append(badge);
    }
    const geo=document.createElement('strong');
    geo.textContent=ad.countries.slice(0,3).join(' · ')||ad.page||'Текст';
    open.append(geo);
    tile.append(open,sourceLinks(ad));
    return tile;
  }
  function render(results){
    const list=el('Results');
    const seen=new Set(Array.from(list.children,slot=>slot.story.ad.id+":"+slot.story.text));
    const cards=[];
    for(const ad of results){
      for(const body of ad.bodies){
        const text=body.trim();
        const key=ad.id+':'+text;
        if(Array.from(text).length<1000||seen.has(key))continue;
        seen.add(key);
        const dict=example.size?frequencies(text):new Map();
        const common=[...dict.keys()].filter(w=>example.has(w));
        const score=common.length/Math.sqrt((example.size||1)*(dict.size||1));
        cards.push({ad:{...ad,bodies:undefined},text,score,common:common.slice(0,8),count:common.length});
      }
    }
    if(example.size)cards.sort((a,b)=>b.score-a.score);
    for(const story of cards){
      const slot=document.createElement('div');
      slot.story=story;slot.className=story.ad.media?.tall?'spy-slot tall':'spy-slot';
      list.append(slot);windowed.observe(slot);
    }
    matched+=cards.length;
    // Keep the latest 60 stories or the full incoming page if larger.
    const limit=Math.max(60,cards.length);
    const view=el('View');
    const before=list.getBoundingClientRect().height,top=view.scrollTop;
    while(list.childElementCount>limit){
      const first=list.firstElementChild;
      windowed.unobserve(first);release(first);first.remove();
    }
    view.scrollTop=top-before+list.getBoundingClientRect().height;
    emptyPages=cards.length?0:emptyPages+1;
    paused=emptyPages>=Number(el('Depth').value);
    el('Status').textContent='Подходящих текстов: '+matched+' · Проверено объявлений: '+scanned+
      (matched>list.childElementCount?' · В ленте последние '+list.childElementCount:'')+
      (!cards.length&&!paused?(cursor?' · Ищем дальше…':' · Конец выдачи.'):'');
    el('More').hidden=!cursor;
    el('More').textContent=paused?'Нет новых историй. Прокрути вниз для продолжения.':'';
    queueNext();
  }
  let timer,emptyPages=0,paused=false;
  function queueNext(){
    clearTimeout(timer);
    timer=setTimeout(()=>{
      const view=el('View');
      if(busy||paused||!cursor||view.hidden||document.hidden||dialog.open)return;
      if(el('More').getBoundingClientRect().top<view.getBoundingClientRect().bottom+420)search(true);
    },450);
  }
  el('View').addEventListener('scroll',queueNext,{passive:true});
  function resume(){
    if(paused&&emptyPages>=Number(el('Depth').value)){paused=false;emptyPages=0;queueNext();}
  }
  el('View').addEventListener('wheel',event=>{if(event.deltaY>0)resume();},{passive:true});
  el('View').addEventListener('touchmove',resume,{passive:true});
  dialog.addEventListener('close',queueNext);
  document.addEventListener('visibilitychange',queueNext);
  async function search(more){
    if(busy)return;
    if(!more){
      clearResults();
      request={region:el('Region').value,sort:el('Sort').value,search:el('Query').value.trim(),country:el('Geo').value.trim().toUpperCase(),exact:el('Exact').checked};
    }
    const current=request;
    if(!current)return;
    busy=el('Search').disabled=true;
    const progress=el(more?'More':'Status');progress.textContent='Поиск в Tyver…';
    try{
      const response=await fetch('/api/spy/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...current,cursor})});
      const data=await response.json();
      if(current!==request)return;
      if(!response.ok){paused=true;progress.textContent=data.error||'Ошибка поиска';return;}
      cursor=cursor===data.cursor?'':data.cursor;scanned+=data.scanned;render(data.items);
      if(!more&&!el('View').hidden)el('Status').scrollIntoView({block:'start'});
    }catch{if(current===request){paused=true;progress.textContent='Не удалось загрузить объявления. Повтори поиск.';}}
    finally{busy=el('Search').disabled=false;}
  }
  el('Form').onsubmit=e=>{e.preventDefault();search(false);};

})();
