// A trusted click starts one batch. The page never receives CRM-TB credentials.
let available=0,expires=0;
document.documentElement.dataset.mmBridge='1';
document.addEventListener('click',event=>{
  if(!event.isTrusted||!event.target.closest('#createStoryLinksBtn'))return;
  available=Number(document.getElementById('createStoryLinksBtn').dataset.mmCount)||0;
  expires=Date.now()+10*60*1000;
},true);
window.addEventListener('message',async event=>{
  const data=event.data;
  if(event.origin!==location.origin||event.source!==window||data?.type!=='mm:start')return;
  let reply;
  if(available<1||Date.now()>expires)reply={error:'Запусти создание кнопкой в тексте.'};
  else{
    available--;
    try{reply=await chrome.runtime.sendMessage({type:'create',job:data.job});}
    catch{reply={error:'Связь с расширением потеряна. Проверь историю CRM-TB.'};}
  }
  window.postMessage({type:'mm:result',id:data.id,reply},location.origin);
});
