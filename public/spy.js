(()=>{
  const el=name=>document.getElementById('spy'+name);
  const {frequencies}=storyMatch;
  let worker,sequence=0;
  const waiting=new Map();
  function useLocalRanking(){
    worker?.terminate();worker=null;
    for(const run of waiting.values())run();
    waiting.clear();
  }
  function rankPage(items){
    const profile=reference,words=example;
    const local=()=>storyMatch.rank(items,profile(),words);
    if(!worker)return Promise.resolve(local());
    return new Promise(resolve=>{
      const id=++sequence;
      waiting.set(id,result=>resolve(result||local()));
      try{worker.postMessage({id,bodies:items.map(ad=>({bodies:ad.bodies,hasMedia:!!ad.media,gambling:ad.gambling}))});}
      catch{useLocalRanking();}
    });
  }
  try{
    worker=new Worker('/spy-worker.js?v=2');
    worker.onmessage=({data})=>{waiting.get(data.id)?.(data.result);waiting.delete(data.id);};
    worker.onerror=useLocalRanking;
  }catch{useLocalRanking();}
  function setReference(texts,selected=''){
    const sample=selected?[selected]:texts;
    worker?.postMessage({sample,selected});
    let cached;
    reference=()=>cached||(cached=storyMatch.profile(sample));
  }
  let libraryAt=0,personal=[],reference=()=>storyMatch.profile([]);
  let docs=[],example=new Map(),matched=0,cursor='',request=null,loading=false,busy=false,scanned=0;
  function button(label,action){
    const b=document.createElement('button');
    b.className='btn btn-ghost';b.type='button';b.textContent=label;b.onclick=action;return b;
  }
  function selectVariant(){
    const variant=docs[el('Doc').value]?.variations[el('Variant').value];
    const body=variant?.content||'';
    example=frequencies(body);
    setReference(personal,body);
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
    dirty=true;
    controller?.abort();armed=false;page=0;starts=[''];pages.clear();el('Pages').hidden=true;
    cancelAnimationFrame(timer);timer=0;emptyPages=0;paused=false;
    windowed.disconnect();
    for(const slot of el('Results').children)release(slot);
    noMedia=filtered=scanned=matched=0;request=null;cursor='';el('More').hidden=true;el('Status').textContent='';el('Results').replaceChildren();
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
  async function loadLibrary(){
    if(loading)return;
    if(docs.length&&Date.now()-libraryAt<120000)return;
    loading=true;
    try{
      el('Library').textContent='Загружаю образцы…';
      const res=await fetch('/api/creative-text-library');
      if(!res.ok)throw Error();
      const data=await res.json();
      const old=docs[el('Doc').value];
      const previous=old?.variations[el('Variant').value];
      docs=data.documents;libraryAt=Date.now();
      if(!personal.length){
        personal=docs.filter(doc=>!doc.archived).flatMap(doc=>doc.variations.filter(v=>!v.archived&&v.content?.trim()).map(v=>v.content));
        if(!example.size)setReference(personal);
        el('Profile').textContent='Data Base · '+personal.length;
      }
      el('Doc').replaceChildren(new Option('Автоматически',''),...docs.map((d,i)=>new Option(d.title+' · '+d.author,String(i))));
      const index=docs.findIndex(d=>d.id===old?.id);
      if(index>=0)el('Doc').value=String(index);
      if(old&&(index<0||docs[index].variations[el('Variant').value]?.content!==previous?.content))el('Doc').onchange();
      el('Library').textContent='Пример влияет на сортировку. Чтобы ограничить поиск, выбери слова или введи их вручную.';
    }catch{el('Library').textContent='Data Base недоступна. Можно искать вручную.';}
    finally{loading=false;}
  };
  function release(slot){
    const video=slot.querySelector('video');
    if(video)video.finishPreview?.();
    if(video){video.pause();video.removeAttribute('src');video.load();}
    for(const image of slot.querySelectorAll('img')){image.onerror=null;image.removeAttribute('src');}
    slot.replaceChildren();
  }
  const gallery=el('Results');
  new ResizeObserver(([entry])=>{
    const width=entry.contentRect.width;
    if(!width)return;
    const gap=width<520?8:16;
    const cols=Math.max(width<320?1:2,Math.round((width+gap)/220));
    gallery.style.setProperty('--columns',cols);
    gallery.style.setProperty('--tile',((width+gap)/cols-gap)+'px');
    gallery.style.setProperty('--gap',gap+'px');
  }).observe(gallery);
  // Decode at most two posterless clips at once. Skip tiles already scrolled away.
  const previewQueue=[];
  let decoding=0;
  function pumpPreviews(){
    while(decoding<2&&previewQueue.length){
      const job=previewQueue.shift();
      if(!job.stage.isConnected)continue;
      decoding++;
      let done=false;
      function finish(){
        if(done)return;
        done=true;clearTimeout(timeout);decoding--;queueMicrotask(pumpPreviews);
      }
      const timeout=setTimeout(finish,8000);
      job.start(finish);
    }
  }
  const windowed=new IntersectionObserver(entries=>{
    const bottom=el('View').getBoundingClientRect().bottom;
    for(const {target:slot,isIntersecting,boundingClientRect} of entries){
      if(!slot.isConnected)continue;
      if(isIntersecting&&!slot.firstChild){
        slot.append(makeCard(slot.story,boundingClientRect.top<bottom&&boundingClientRect.bottom>0));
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
  function showStory({ad,text,count,common,reasons}){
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
    if(ad.media){
      const viewer=document.createElement('div');viewer.className='spy-viewer';
      dialog.append(viewer);mountMedia(viewer,ad,true);
    }
    const explanation=document.createElement('small');
    explanation.textContent=reasons.join(' · ');dialog.append(explanation);
    if(example.size){
      const why=document.createElement('small');
      why.textContent='Общих слов: '+count+' · '+common.join(', ');dialog.append(why);
    }
    dialog.append(copy,body);dialog.showModal();dialog.scrollTop=0;
  }
  function mountMedia(container,ad,detail=false,visible=false){
    const slides=ad.media?.slides?.length?ad.media.slides.slice():[ad.media];
    if(!detail&&!slides[0]?.poster&&slides.some(s=>s.poster))slides.unshift(...slides.splice(slides.findIndex(s=>s.poster),1));
    let i=0,revision=0;
    const stage=document.createElement('div');stage.className='spy-stage';
    const label=document.createElement('span');label.className='spy-label';
    container.append(stage,label);
    function paint(attempt=0){
      const generation=++revision;
      release(stage);stage.classList.remove('spy-unavailable');
      const media=slides[i],urls=[...(media?.posters||[media?.poster].filter(Boolean))];
      const seconds=Math.round(media?.duration||0);
      label.textContent=[slides.length>1?(i+1)+'/'+slides.length:'',media?.video?(seconds?'▶ '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0'):'▶ Видео'):''].filter(Boolean).join(' · ');
      label.hidden=!label.textContent;
      function failed(){
        if(generation!==revision||!container.isConnected)return;
        if(attempt+1<slides.length){i=(i+1)%slides.length;paint(attempt+1);return;}
        stage.textContent='Медиа недоступно';
        stage.classList.add('spy-unavailable');
      }
      function next(){
        if(generation!==revision)return;
        if(urls.length){
          const image=new Image();image.alt='Креатив';image.referrerPolicy='no-referrer';image.decoding='async';
          image.onerror=()=>{image.remove();if(container.isConnected)next();};
          image.fetchPriority=detail||visible?'high':'low';
          image.src=urls.shift();stage.append(image);return;
        }
        if(media?.video&&!detail){
          previewQueue.push({stage,start:finish=>play(false,finish)});
          queueMicrotask(pumpPreviews);
          return;
        }
        failed();
      }
      function play(controls,finish){
        const video=document.createElement('video');
        video.finishPreview=finish;
        video.muted=!controls;video.playsInline=true;video.controls=controls;
        video.preload='metadata';
        if(!controls)video.onloadeddata=()=>{
          finish();
          if(!video.isConnected||!video.videoWidth)return;
          const canvas=document.createElement('canvas');
          canvas.width=400;canvas.height=Math.min(880,Math.round(400*video.videoHeight/video.videoWidth));
          const context=canvas.getContext('2d');
          if(!context)return;
          context.drawImage(video,0,0,canvas.width,canvas.height);
          video.replaceWith(canvas);video.removeAttribute('src');video.load();
        };
        video.onerror=()=>{finish?.();if(video.hasAttribute('src')){video.remove();if(controls)next();else failed();}};
        video.src=media.video+(controls?'':'#t=0.1');stage.append(video);
      }
      if(detail&&media?.video)play(true);else next();
    }
    if(detail&&slides.length>1){
      const change=delta=>{i=(i+delta+slides.length)%slides.length;paint();};
      container.append(button('← Назад',()=>change(-1)),button('Далее →',()=>change(1)));
    }
    paint();
  }
  function makeCard(story,visible){
    const {ad}=story;
    const tile=document.createElement('article');
    const open=button('',()=>showStory(story));
    open.className='spy-photo';
    open.setAttribute('aria-label','Открыть креатив · '+(ad.page||ad.id));
    mountMedia(open,ad,false,visible);
    const geo=document.createElement('strong');
    geo.textContent=[ad.countries.slice(0,2).join(' '),ad.days?ad.days+' дн.':'',ad.impressions?'◉ '+Number(ad.impressions).toLocaleString('ru'):''].filter(Boolean).join(' · ')||'Текст';
    open.append(geo);
    tile.append(open,sourceLinks(ad));
    return tile;
  }
  function render(results,ranking){
    const list=el('Results');
    const seen=new Set(Array.from(list.children,slot=>slot.story.ad.id+':'+slot.story.text));
    const cards=[];
    noMedia+=ranking.noMedia;filtered+=ranking.filtered;
    for(const row of ranking.cards){
      const ad=results[row.index],text=ad.bodies[row.variant].trim();
      const key=ad.id+':'+text;
      if(seen.has(key))continue;
      seen.add(key);
      cards.push({...row,ad:{...ad,bodies:undefined},text});
    }
    const fragment=document.createDocumentFragment();
    for(const story of cards){
      const slot=document.createElement('div');
      slot.story=story;slot.className=story.ad.media?.tall?'spy-slot tall':'spy-slot';
      fragment.append(slot);windowed.observe(slot);
    }
    list.append(fragment);
    matched+=cards.length;
    // Keep enough of the previous grid to anchor the viewport during early loading.
    const limit=Math.max(60,cards.length+Math.min(24,list.childElementCount-cards.length));
    const view=el('View');
    if(list.childElementCount>limit){
      const before=list.getBoundingClientRect().height,top=view.scrollTop;
      while(list.childElementCount>limit){
        const first=list.firstElementChild;
        windowed.unobserve(first);release(first);first.remove();
      }
      view.scrollTop=top-before+list.getBoundingClientRect().height;
    }
    emptyPages=cards.length?0:emptyPages+1;
    paused=emptyPages>=Number(el('Depth').value);
    el('Status').textContent='Подходящих текстов: '+matched+' · Проверено объявлений: '+scanned+
      (filtered?' · Отсеяно по тексту: '+filtered:'')+(noMedia?' · Без медиа: '+noMedia:'')+
      (matched>list.childElementCount?' · В ленте последние '+list.childElementCount:'')+
      (!cards.length&&!paused?(cursor?' · Ищем дальше…':' · Конец выдачи.'):'');
    el('More').hidden=!cursor;
    el('More').textContent=paused?'Нет новых историй. Прокрути вниз для продолжения.':'';
    queueNext();
  }
  let noMedia=0,filtered=0;
  let timer,emptyPages=0,paused=false;
  function queueNext(){
    if(!armed||timer)return;
    timer=requestAnimationFrame(()=>{
      timer=0;
      const view=el('View');
      if(!armed||busy||paused||!cursor||view.hidden||document.hidden||dialog.open)return;
      const remaining=view.scrollHeight-view.clientHeight-view.scrollTop;
      if(remaining<Math.max(480,view.clientHeight*1.25))search(page+1,true);
    });
  }
  el('View').addEventListener('scroll',queueNext,{passive:true});
  function resume(){
    if(busy||!cursor||dialog.open)return;
    armed=true;queueNext();
    if(paused&&emptyPages>=Number(el('Depth').value)){paused=false;emptyPages=0;queueNext();}
  }
  el('View').addEventListener('wheel',event=>{if(event.deltaY>0)resume();},{passive:true});
  el('View').addEventListener('touchmove',resume,{passive:true});
  el('View').addEventListener('keydown',event=>{
    if(['PageDown','End','ArrowDown'].includes(event.key)&&!event.target.closest('input,select'))resume();
  });
  dialog.addEventListener('close',queueNext);
  document.addEventListener('visibilitychange',queueNext);
  let page=0,starts=[''],pages=new Map(),armed=false,restored=false,controller;
  let profileId;
  const userKey=()=>profileId;
  let database;
  function snapshots(){
    if(!database)database=new Promise((resolve,reject)=>{
      const open=indexedDB.open('crm-spy-search',1);
      open.onupgradeneeded=()=>open.result.createObjectStore('last');
      open.onsuccess=()=>resolve(open.result);
      open.onerror=()=>reject(open.error);
    });
    return database;
  }
  async function savePage(){
    if(!userKey()||!page)return;
    const value={page,starts:[...starts],pages:new Map(pages),request,depth:el('Depth').value,
      doc:docs[el('Doc').value]?.id,variant:el('Variant').value};
    try{
      const db=await snapshots();
      const tx=db.transaction('last','readwrite');
      tx.objectStore('last').put(value,userKey());
      tx.oncomplete=()=>{if(page===value.page)el('Saved').textContent='Сохранено в этом браузере';};
      tx.onabort=()=>el('Saved').textContent='Не удалось сохранить страницу';
    }catch{el('Saved').textContent='Сохранение недоступно';}
  }
  async function restorePage(){
    if(restored||!userKey())return;
    restored=true;
    try{
      const db=await snapshots();
      const saved=await new Promise((resolve,reject)=>{
        const read=db.transaction('last').objectStore('last').get(userKey());
        read.onsuccess=()=>resolve(read.result);read.onerror=()=>reject(read.error);
      });
      if(!saved||request||busy||dirty||!saved.pages.has(saved.page))return;
      if(saved.doc&&!docs.length)await loadLibrary();
      if(dirty||request)return;
      const index=docs.findIndex(doc=>doc.id===saved.doc);
      if(index>=0){
        el('Doc').value=String(index);el('Doc').onchange();
        el('Variant').value=saved.variant;selectVariant();
      }
      request=saved.request;pages=saved.pages;starts=saved.starts;
      el('Region').value=request.region;el('Sort').value=request.sort;el('Query').value=request.search;
      el('Geo').value=request.country;el('Exact').checked=request.exact;
      el('Depth').value=saved.depth;
      await displayPage(saved.page,pages.get(saved.page),false,true);
    }catch{el('Saved').textContent='Не удалось открыть сохранённую страницу';}
  }
  let dirty=false;
  const ranked=new WeakMap();
  let renderId=0,showingNearby=false;
  async function nearbyStories(number,token){
    const neighbors=[...pages.keys()].filter(n=>n!==number).sort((a,b)=>Math.abs(a-number)-Math.abs(b-number));
    for(const n of neighbors){
      const data=pages.get(n);
      const source=reference;
      const cached=ranked.get(data);
      const result=cached?.reference===source?cached.result:await rankPage(data.items);
      if(token!==renderId||!request||source!==reference)return;
      ranked.set(data,{reference:source,result});
      if(!result.cards.length)continue;
      showingNearby=true;
      const list=el('Results');
      const notice=button('На странице '+number+' совпадений нет. Ниже — сохранённые истории со страницы '+n+' · Перейти →',()=>search(n));
      notice.style.whiteSpace='normal';
      el('Status').replaceChildren(notice);
      for(const row of result.cards.slice(0,12)){
        const ad=data.items[row.index];
        const slot=document.createElement('div');
        slot.story={...row,ad:{...ad,bodies:undefined},text:ad.bodies[row.variant].trim()};
        slot.className=ad.media?.tall?'spy-slot tall':'spy-slot';
        list.append(slot);windowed.observe(slot);
      }
      el('More').textContent=cursor?'Прокрути вниз для продолжения поиска.':'Конец выдачи.';
      return;
    }
  }
  async function displayPage(number,data,append,restore=false){
    const current=request,token=++renderId;
    let ranking=ranked.get(data);
    if(!ranking||ranking.reference!==reference){
      const source=reference;
      const result=await rankPage(data.items);
      if(token!==renderId||current!==request)return;
      ranking={reference:source,result};
      ranked.set(data,ranking);
    }
    if(!append||showingNearby){
      showingNearby=false;
      windowed.disconnect();
      for(const slot of el('Results').children)release(slot);
      el('Results').replaceChildren();
      noMedia=filtered=scanned=matched=emptyPages=0;
    }
    page=number;
    pages.delete(page);pages.set(page,data);
    while(pages.size>3)pages.delete(pages.keys().next().value);
    cursor=data.cursor===starts[page-1]?'':data.cursor;
    if(starts[page]!==cursor)starts.length=page;
    if(cursor)starts[page]=cursor;
    scanned+=data.scanned;
    armed=false;
    render(data.items,ranking.result);
    el('Pages').hidden=false;
    el('Page').textContent='Страница '+page;
    const numbers=el('Numbers');numbers.replaceChildren();
    const from=Math.max(1,Math.min(page-2,starts.length-4));
    for(let n=from;n<=Math.min(starts.length,from+4);n++){
      const control=button(String(n),()=>search(n));
      if(n===page){control.setAttribute('aria-current','page');control.disabled=true;}
      numbers.append(control);
    }
    el('Prev').disabled=page===1;el('Next').disabled=!cursor;
    el('Saved').textContent=restore?'Восстановлено без запроса к Tyver':'';
    if(!append&&!el('View').hidden)el('Status').scrollIntoView({block:'start'});
    if(!matched&&(restore||paused||!cursor))await nearbyStories(number,token);
    if(token!==renderId||current!==request)return;
    if(!restore){
      savePage();
      if(emptyPages>0&&!paused&&cursor){armed=true;queueNext();}
    }
  }
  async function search(number,append=false){
    if(busy)return;
    if(number===0){
      clearResults();
      request={region:el('Region').value,sort:el('Sort').value,search:el('Query').value.trim(),country:el('Geo').value.trim().toUpperCase(),exact:el('Exact').checked};
      number=1;
    }
    const current=request;
    if(!current||number<1||starts[number-1]===undefined)return;
    if(pages.has(number))return displayPage(number,pages.get(number),append);
    busy=el('Search').disabled=true;armed=false;
    controller=new AbortController();
    const signal=controller.signal;
    const progress=el(page?'Saved':'Status');
    try{
      for(let attempt=0;attempt<3;attempt++){
        progress.textContent='Загружаю страницу '+number+'…';
        const response=await fetch('/api/spy/search',{method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({...current,cursor:starts[number-1]})});
        const data=await response.json();
        if(current!==request)return;
        if(response.status===429&&attempt<2&&data.retryAfter<=60){
          for(let seconds=data.retryAfter;seconds>0;seconds--){
            progress.textContent='Пауза Tyver · повтор через '+seconds+' с';
            await new Promise(resolve=>setTimeout(resolve,1000));
            if(signal.aborted||document.hidden||el('View').hidden){progress.textContent='Загрузка приостановлена';return;}
          }
          continue;
        }
        if(!response.ok){
          paused=true;
          progress.textContent=data.retryAfter?'Повтори через '+data.retryAfter+' с. Страница сохранена.':data.error||'Ошибка поиска';
          return;
        }
        await displayPage(number,data,append);
        return;
      }
    }catch{if(current===request)progress.textContent='Не удалось загрузить объявления. Повтори поиск.';}
    finally{busy=el('Search').disabled=false;}
  }
  el('Theme').onclick=()=>{
    const root=document.documentElement;
    root.dataset.theme=root.dataset.theme==='light'?'dark':'light';
    try{localStorage.setItem('storiki-theme',root.dataset.theme);}catch{}
  };
  el('Reference').ontoggle=()=>{if(el('Reference').open)loadLibrary();};
  async function start(){
    const profile=await window.spyProfileRequest;
    delete window.spyProfileRequest;
    profileId=profile?.id;
    personal=profile?.texts||[];
    if(!example.size)setReference(personal);
    el('Profile').textContent=profile?'Мои тексты · '+personal.length:'Профиль недоступен';
    el('Search').disabled=false;
    if(!personal.length&&!docs.length)await loadLibrary();
    await restorePage();
  }
  start();
  el('Form').onsubmit=e=>{e.preventDefault();search(0);};
  el('Prev').onclick=()=>search(page-1);
  el('Next').onclick=()=>search(page+1);
})();
