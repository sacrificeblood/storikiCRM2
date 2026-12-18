// Personal keys are forwarded only to Tyver, never stored in the workspace.
module.exports=async function searchTyver(req,res){
  res.set('Cache-Control','no-store');
  const {key,search,country='',cursor='',exact=false}=req.body||{};
  const fail=(status,error)=>res.status(status).json({error});
  if(typeof key!=='string'||!/^tyv_[!-~]{1,500}$/.test(key))return fail(400,'Вставь личный API-ключ Tyver (tyv_…).');
  if(typeof search!=='string'||search.trim().length<2||search.length>240||
    typeof country!=='string'||!/^([A-Z]{2})?$/.test(country)||
    typeof cursor!=='string'||cursor.length>4096)return fail(400,'Проверь запрос и двухбуквенный код страны.');
  const url=new URL('https://api.tyver.io/public/v1/creatives/');
  url.searchParams.set('search',exact?'"'+search.replaceAll('"','').trim()+'"':search.trim());
  if(country)url.searchParams.set('countries',country);
  if(cursor)url.searchParams.set('cursor',cursor);
  try{
    const response=await fetch(url,{headers:{'X-Tyver-Authorization':key},redirect:'error',signal:AbortSignal.timeout(20000)});
    if(!response.ok){
      const message={401:'Ключ Tyver не принят.',402:'Проверь тариф и лимиты Tyver.',403:'Проверь доступ к API в тарифе Tyver.',422:'Tyver отклонил запрос. Проверь слова и GEO.',429:'Достигнут лимит Tyver. Повтори позже.'};
      return fail(502,message[response.status]||'Ошибка Tyver ('+response.status+').');
    }
    const {data}=await response.json();
    if(!Array.isArray(data?.items))return fail(502,'Неизвестный формат ответа Tyver.');
    res.json({cursor:data.cursor||'',total:data.total,items:data.items.map(ad=>({
      id:String(ad.provider_id),page:ad.provider_page_name,countries:ad.countries||[],
      bodies:(ad.bodies||[]).filter(body=>typeof body==='string'&&body.trim()),
      active:ad.is_active,date:ad.last_active_date
    }))});
  }catch{return fail(502,'Нет ответа от Tyver. Попробуй ещё раз.');}
};
