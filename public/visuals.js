function setupVisuals(active,find,save){
  const el=id=>document.getElementById(id);
  const dialog=el('visuals'),list=el('visualList'),status=el('visualStatus'),choose=el('visualChoose'),input=el('visualFile');
  let docId,cloud=false,busy=false,version=0;
  const urls=new Set();
  const error=message=>{status.textContent=message;};
  async function api(action,data={}){
    const r=await fetch('/api/visuals',{method:'POST',headers:{'Content-Type':'application/json','X-CRM-User':window.currentUser.id},body:JSON.stringify({action,...data})});
    if(!r.ok)throw Error('Проверь вход в CRM и доступ к хранилищу.');
    return r.json();
  }
  function local(method,id,file){
    return new Promise((resolve,reject)=>{
      const open=indexedDB.open('crm-visuals',1);
      open.onupgradeneeded=()=>open.result.createObjectStore('originals');
      open.onerror=()=>reject(open.error);
      open.onsuccess=()=>{
        const db=open.result,tx=db.transaction('originals',method==='get'?'readonly':'readwrite');
        const store=tx.objectStore('originals'),key=[window.currentUser.id,id];
        const op=method==='put'?store.put(file,key):store[method](key);
        tx.oncomplete=()=>resolve(op.result);
        tx.onabort=()=>reject(tx.error);
        db.close();
      };
    });
  }
  function clear(){
    version++;
    list.replaceChildren();
    for(const url of urls)URL.revokeObjectURL(url);
    urls.clear();
  }
  function button(text,fn){
    const b=document.createElement('button');
    b.type='button';b.className='btn btn-ghost';b.textContent=text;
    b.onclick=async()=>{if(busy)return;b.disabled=true;try{await fn();}catch(e){error(e.message);}finally{b.disabled=false;}};
    return b;
  }
  function update(items){
    const doc=find(docId);
    if(!doc)throw Error('Файл больше не доступен.');
    doc.visuals=items;
    el('showVisuals').textContent='Визуалы · '+items.length;
    save();render();
  }
  function render(){
    clear();
    const current=version;
    for(const item of find(docId)?.visuals||[]){
      const section=document.createElement('section'),actions=document.createElement('div');
      actions.className='story-toolbar';
      const name=document.createElement('p');
      name.textContent=item.name+' · '+(item.source==='local'?'Этот браузер':item.source==='cloud'?'Облако':'Внешняя ссылка')+(item.size?' · '+(item.size/1048576).toFixed(2)+' МБ':'');
      section.append(name,actions);list.append(section);
      if(item.source==='url'){
        const link=document.createElement('a');
        if(!/^https:\/\//i.test(item.url))continue;
        link.href=item.url;link.target='_blank';link.rel='noopener noreferrer';link.textContent='Открыть оригинал';
        actions.append(link);
      }else{
        actions.append(button('Смотреть',async()=>{
          let url;
          if(item.source==='local'){
            const file=await local('get',item.id);
            if(!file)throw Error('Оригинал доступен только в браузере, где его прикрепили. Возможно, данные сайта удалены.');
            if(current!==version)return;
            url=URL.createObjectURL(file);urls.add(url);
          }else url=(await api('get',{id:item.id})).url;
          if(current!==version)return;
          const media=document.createElement(item.type.startsWith('video/')?'video':'img');
          media.controls=true;media.src=url;
          media.onerror=()=>error('Не удалось показать файл. Открой оригинал в отдельной вкладке.');
          const link=document.createElement('a');
          link.textContent='Открыть оригинал';link.href=url;link.target='_blank';link.rel='noopener';
          actions.firstChild.replaceWith(link);section.append(media);
        }));
      }
      actions.append(button('Удалить',async()=>{
        if(!confirm('Удалить вложение «'+item.name+'»?'))return;
        if(item.source==='local')await local('delete',item.id);
        if(item.source==='cloud')await api('delete',{id:item.id});
        if(current===version)update(find(docId).visuals.filter(x=>x.id!==item.id));
      }));
    }
    if(!list.children.length)list.textContent='К этому тексту пока ничего не прикреплено.';
  }
  el('showVisuals').onclick=async()=>{
    if(!active()||busy)return;
    docId=active().id;status.textContent='';choose.disabled=true;
    render();dialog.showModal();
    el('visualMode').textContent='Проверяю хранилище…';
    try{
      cloud=(await api('status')).enabled;
      el('visualMode').textContent=cloud?'Оригиналы до 500 МБ загружаются напрямую в приватное хранилище.':'Файлы сохраняются только в этом браузере. Очистка данных сайта удалит их. Для других устройств используй ссылку на облачный оригинал.';
      choose.disabled=false;
    }catch(e){el('visualMode').textContent=e.message;}
  };
  el('closeVisuals').onclick=()=>{if(!busy)dialog.close();};
  dialog.oncancel=e=>{if(busy)e.preventDefault();};
  dialog.onclose=clear;
  el('visualLink').onclick=()=>{
    if(busy)return;
    const raw=prompt('HTTPS-ссылка на фото или видео');
    if(!raw)return;
    try{
      const url=new URL(raw);
      if(url.protocol!=='https:'||url.username||url.password||raw.length>4096)throw Error();
      update([...(find(docId).visuals||[]),{id:crypto.randomUUID(),name:url.host+url.pathname,url:url.href,source:'url'}]);
    }catch{error('Укажи действительную HTTPS-ссылку.');}
  };
  choose.onclick=()=>input.click();
  input.onchange=async()=>{
    if(busy)return;
    const files=Array.from(input.files);input.value='';busy=choose.disabled=true;
    try{
      for(const file of files){
        if(!input.accept.split(',').includes(file.type)||!file.size||file.size>524288000)throw Error('Выбери поддерживаемое фото или видео до 500 МБ.');
        status.textContent='Сохраняю '+file.name+'…';
        const item={name:file.name,type:file.type,size:file.size,id:crypto.randomUUID(),source:cloud?'cloud':'local'};
        if(cloud){
          const signed=await api('put',{type:item.type,size:item.size});
          const response=await fetch(signed.url,{method:'PUT',body:file,headers:{'Content-Type':file.type}});
          if(!response.ok)throw Error('Ошибка загрузки в облако.');
          item.id=signed.id;
        }else await local('put',item.id,file);
        update([...(find(docId).visuals||[]),item]);
      }
      status.textContent='Оригиналы прикреплены без сжатия.';
    }catch(e){error(e.name==='QuotaExceededError'?'Недостаточно места в браузере. Используй ссылку на оригинал.':e.message);}
    finally{busy=choose.disabled=false;}
  };
}
