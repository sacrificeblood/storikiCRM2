// Keep only the current request in memory. No cookies, storage or API keys.
const crm='https://storikicrm2-production-b33b.up.railway.app';
const form='https://pmp.prod.4tm.im/short-links';
let pending=null;
function finish(reply){
  const item=pending;
  if(!item)return;
  pending=null;
  clearTimeout(item.timer);
  item.reply(reply);
}
chrome.tabs.onRemoved.addListener(id=>{
  if(pending?.tab===id)finish({error:'Вкладка закрыта. Проверь историю CRM-TB.'});
});
chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
  if(sender.frameId!==0||!sender.tab||!sender.url)return;
  if(msg.type==='create'&&new URL(sender.url).origin===crm){
    if(pending){reply({error:'Уже идёт создание в MM Team.'});return;}
    const {target,domain}=msg.job||{};
    try{
      const url=new URL(target);
      if(!/^https?:$/.test(url.protocol)||url.username||url.password||target.length>8000||
        !url.searchParams.has('sub1')||!url.searchParams.get('sub9')||
        !/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(domain))throw Error();
    }catch{reply({error:'Проверь длинную ссылку, sub1, sub9 и домен.'});return;}
    const id=crypto.randomUUID();
    const item=pending={id,reply,job:{target,domain},timer:setTimeout(()=>finish({error:'Нет подтверждения. Проверь историю CRM-TB.'}),45000)};
    chrome.tabs.create({url:form+'#lanos-'+id,active:true}).then(tab=>{
      if(pending===item)item.tab=tab.id;
    }).catch(()=>finish({error:'Не удалось открыть CRM-TB.'}));
    return true;
  }
  if(!pending||msg.id!==pending.id||sender.url.split(/[?#]/)[0]!==form||sender.tab.id!==pending.tab)return;
  if(msg.type==='ready'&&!pending.started){
    pending.started=true;
    reply(pending.job);
  }else if(msg.type==='confirm'&&pending.started){
    reply(!pending.confirmed);
    pending.confirmed=true;
  }else if(msg.type==='done'&&pending.started){
    const result=msg.result;
    finish(result);
    reply(true);
    if(result?.shortUrl)chrome.tabs.remove(sender.tab.id).catch(()=>{});
  }
});
