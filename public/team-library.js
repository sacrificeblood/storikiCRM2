(function(){
  const get=id=>document.getElementById(id);
  const search=get('databaseSearch'),author=get('databaseAuthor'),sort=get('databaseSort');
  const rows=get('databaseRows'),status=get('databaseStatus'),reader=get('databaseDocument');
  const prev=get('databasePrev'),next=get('databaseNext');
  const roles={buyer:'Юзер',assistant:'Ассистент'};
  const pageSize=15;
  let documents=[],page=0,loading=false;
  function node(tag,value,className){
    const element=document.createElement(tag);
    element.textContent=value;
    if(className)element.className=className;
    return element;
  }
  window.copyTextLink=async(button,id)=>{
    const url=location.origin+'/#text='+encodeURIComponent(id);
    const label=[...button.childNodes];
    button.disabled=true;
    try{
      await navigator.clipboard.writeText(url);
      if(button.classList.contains('copy-file'))button.innerHTML=window.crmIcon('check');
      else button.textContent='Ссылка скопирована';
    }catch{
      prompt('Скопируй ссылку на текст',url);
    }finally{
      setTimeout(()=>{button.replaceChildren(...label);button.disabled=false;},1500);
    }
  };
  const share=get('shareDatabaseText');
  reader.addEventListener('close',()=>{
    if(location.hash.startsWith('#text='))history.replaceState(null,'',location.pathname+location.search);
  });
  async function openSharedText(){
    const hash=location.hash;
    if(!hash.startsWith('#text='))return;
    const id=new URLSearchParams(hash.slice(1)).get('text');
    try{
      if(!id)throw Error();
      const response=await fetch('/api/creative-text-library?document='+encodeURIComponent(id));
      if(response.status===401)return location.replace('/login'+hash);
      if(!response.ok)throw Error();
      const doc=(await response.json()).documents.find(item=>item.id===id);
      if(location.hash!==hash)return;
      if(!doc)throw Error();
      openDocument(doc);
    }catch{
      if(location.hash!==hash)return;
      share.hidden=true;
      get('databaseDocumentTitle').textContent='Текст недоступен';
      get('databaseDocumentBody').textContent='Проверь ссылку и доступ к файлу или обнови страницу.';
      reader.showModal();
    }
  }
  window.initSharedText=()=>{
    window.addEventListener('hashchange',()=>location.hash.startsWith('#text=')?openSharedText():reader.close());
    openSharedText();
  };
  function openDocument(doc){
    share.hidden=false;
    share.onclick=()=>window.copyTextLink(share,doc.id);
    get('databaseDocumentTitle').textContent=doc.title+' · '+doc.author;
    const cards=doc.variations.map(variation=>{
      const card=document.createElement('section');
      const heading=node('h4',variation.title+(variation.archived?' · В архиве':''));
      const copy=node('button','Копировать','btn btn-ghost');
      copy.type='button';
      copy.disabled=!variation.content;
      copy.onclick=async()=>{
        try{
          await navigator.clipboard.writeText(variation.content);
          copy.textContent='Скопировано';
        }catch{copy.textContent='Не удалось скопировать';}
      };
      card.append(heading,node('pre',variation.content),copy);
      return card;
    });
    get('databaseDocumentBody').replaceChildren(...cards);
    if(!cards.length)get('databaseDocumentBody').textContent='Вариаций пока нет.';
    reader.showModal();
  }
  window.renderAssistantFiles=files=>{
    const panel=get('assistantFiles');
    panel.hidden=!files.length;
    panel.replaceChildren();
    if(!files.length)return;
    panel.append(node('h3','Тексты ассистента · Только чтение'));
    const table=document.createElement('table');
    table.className='record-table';
    const body=table.createTBody();
    for(const file of files){
      const row=body.insertRow();
      const link=node('button',file.title,'record-link');
      link.type='button';
      link.onclick=async()=>{
        link.disabled=true;
        try{
          const response=await fetch('/api/creative-text-library?document='+encodeURIComponent(file.id));
          const doc=(await response.json()).documents[0];
          if(!doc||doc.archived)throw Error();
          openDocument(doc);
        }catch{alert('Не удалось открыть файл. Обнови страницу.');}
        finally{link.disabled=false;}
      };
      row.insertCell().append(link);
      row.insertCell().append(node('strong',file.author));
    }
    panel.append(table);
  };
  function render(){
    const query=search.value.trim().toLocaleLowerCase();
    const filtered=documents.filter(doc=>(!author.value||doc.authorId===author.value)&&(!query||doc.search.includes(query)));
    if(sort.value==='title')filtered.sort((a,b)=>a.title.localeCompare(b.title,'ru'));
    const count=Math.max(1,Math.ceil(filtered.length/pageSize));
    page=Math.min(page,count-1);
    rows.replaceChildren(...filtered.slice(page*pageSize,(page+1)*pageSize).map(doc=>{
      const row=document.createElement('tr');
      const link=node('button',doc.title,'record-link');
      link.type='button';
      link.onclick=()=>openDocument(doc);
      link.insertAdjacentHTML('afterbegin',window.crmIcon('file'));
      row.insertCell().append(link);
      row.onclick=event=>{if(!event.target.closest('button'))openDocument(doc);};
      if(doc.archived)row.cells[0].append(node('span','В архиве','record-badge'));
      row.insertCell().append(node('span',doc.author),node('small',roles[doc.role]));
      const date=new Date(doc.createdAt);
      row.insertCell().textContent=Number.isNaN(date.getTime())?'—':new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Kyiv'}).format(date);
      row.insertCell().textContent=doc.variations.length;
      return row;
    }));
    status.textContent=filtered.length?'Найдено файлов: '+filtered.length:'Файлы не найдены';
    get('databasePage').textContent=(page+1)+' / '+count;
    prev.disabled=page===0;
    next.disabled=page>=count-1;
  }
  window.refreshTeamDatabase=async()=>{
    if(loading)return;
    loading=true;
    const refresh=get('refreshDatabase');
    refresh.disabled=true;
    status.textContent='Загружаю тексты…';
    try{
      const response=await fetch('/api/creative-text-library',{credentials:'same-origin'});
      if(!response.ok)throw Error('Не удалось загрузить тексты. Попробуй обновить.');
      const data=await response.json();
      documents=data.documents.map(doc=>({
        ...doc,search:[doc.title,doc.author,...doc.variations.flatMap(item=>[item.title,item.content])].join(' ').toLocaleLowerCase()
      }));
      const selected=author.value;
      const authors=[...new Map(documents.map(doc=>[doc.authorId,doc.author])).entries()]
        .sort((a,b)=>a[1].localeCompare(b[1],'ru'));
      author.replaceChildren(new Option('Все авторы',''),...authors.map(([id,name])=>new Option(name,id)));
      author.value=authors.some(([id])=>id===selected)?selected:'';
      render();
    }catch(error){status.textContent=error.message;}
    finally{loading=false;refresh.disabled=false;}
  };
  get('refreshDatabase').onclick=window.refreshTeamDatabase;
  prev.onclick=()=>{page--;render();};
  next.onclick=()=>{page++;render();};
  for(const field of [search,author,sort])field.addEventListener('input',()=>{page=0;render();});
  render();
})();
