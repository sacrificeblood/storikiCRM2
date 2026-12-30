(async()=>{
  const id=location.hash.match(/^#lanos-([0-9a-f-]{36})$/)?.[1];
  if(!id||location.pathname!=='/short-links')return;
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  let job;
  for(let i=0;i<4&&!job;i++){
    if(i)await pause(200);
    job=await chrome.runtime.sendMessage({type:'ready',id});
  }
  if(!job)return;
  const {target,domain}=job;
  const waitFor=async(check,message,ms=6500)=>{
    const end=Date.now()+ms;
    do{
      const value=check();
      if(value)return value;
      await pause(160);
    }while(Date.now()<end);
    throw Error(message);
  };
  const visible=e=>e&&e.getClientRects().length;
  const exact=(root,selector,label)=>[...root.querySelectorAll(selector)].find(e=>visible(e)&&e.innerText.trim()===label);
  const teamOK=()=>/^MM Team(?: \(MM Team\))?$/i.test(document.querySelector('input[placeholder="Select team..."]')?.value?.trim()||'');
  function match(){
    for(const row of document.querySelectorAll('tbody tr')){
      const cells=row.cells;
      if(!visible(row)||cells.length<4||cells[3].innerText.trim()!==domain)continue;
      const value=cells[2].querySelector('p')?.textContent.trim();
      if(!value)continue;
      try{
        const url=new URL(value);
        if(url.href!==new URL(target).href)continue;
        const short=new URL(cells[0].querySelector('p').textContent.trim());
        if(short.origin==='https://'+domain&&/^\/s\/[a-zA-Z0-9_-]+$/.test(short.pathname))return short.origin+short.pathname;
      }catch{}
    }
  }
  let submitted=false;
  async function run(){
    const open=await waitFor(()=>exact(document,'button','Создать короткую ссылку'),'Войди в CRM-TB и открой «Короткие ссылки».');
    await waitFor(teamOK,'В CRM-TB выбери MM Team и повтори.');
    const old=match();
    if(old)return old;
    open.click();
    const dialog=await waitFor(()=>[...document.querySelectorAll('[role=dialog]')].find(e=>visible(e)&&e.innerText.includes('Длинная ссылка')),'Не найдена форма CRM-TB.');
    const dest=dialog.querySelector('textarea[placeholder*="example.com/offer"]');
    const host=dialog.querySelector('input[placeholder="Выберите домен"]');
    if(!dest||!host||dest.value)throw Error('Проверь поля формы CRM-TB.');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(dest,target);
    dest.dispatchEvent(new Event('input',{bubbles:true}));
    host.focus();
    host.click();
    const option=await waitFor(()=>exact(document,'[role=listbox] [role=option]',domain),'Домен недоступен в MM Team.');
    option.click();
    const create=await waitFor(()=>{
      const b=exact(dialog,'button','Создать');
      return !b?.disabled&&dest.value===target&&host.value===domain&&b;
    },'Проверь адрес и выбранный домен в CRM-TB.');
    if(!teamOK()||!await chrome.runtime.sendMessage({type:'confirm',id}))throw Error('Проверь команду MM Team и повтори.');
    if(!teamOK()||dest.value!==target||host.value!==domain||!visible(create))throw Error('Параметры формы изменились.');
    submitted=true;
    create.click();
    return waitFor(()=>teamOK()&&match(),'Нет подтверждения. Проверь историю CRM-TB перед повтором.',11000);
  }
  let result;
  try{result={shortUrl:await run()};}
  catch(error){result={error:error.message,safeToRetry:!submitted};}
  await chrome.runtime.sendMessage({type:'done',result,id});
})();
