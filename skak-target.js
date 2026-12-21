// Preserve raw Meta tokens in the other parameters. URLSearchParams.set
// would re-serialize the entire query, including all the curly braces.
function prepareSkakTarget(target,body){
  const params=target.searchParams;
  if(body.manual===true)return null;
  const linkiHost=target.hostname.toLowerCase().replace(/^www\./,'').replace(/\.$/,'')==='lucknrf.live';
  if(body.platform==='LinkiGroup'||linkiHost){
    if(params.has('sub7')||params.has('sub8')||!params.get('sub9')?.trim())
      throw Error('Для LinkiGroup нужен sub9 баера без sub7 и sub8. Обнови CRM и проверь платформу.');
    return null;
  }
  const legacy=!body.platform&&body.referenceId&&params.has('sub7')&&params.has('sub8');
  const seven=body.platform==='7kWTF';
  if(!seven&&body.platform!=='SkakApp'&&!legacy)return null;
  if(seven&&(!/^\d+$/.test(params.get('pixelId')||'')||params.has('fbp')))
    throw Error('Для 7kWTF нужен числовой pixelId.');
  const name=body.sub1??params.get('sub1');
  if(typeof name!=='string'||!/^.+_CBO\d{4}_.+_.+_.+_\d{4}-\d{2}-\d{2}$/u.test(name)||/[&#]|\{\{/.test(name))
    throw Error('Нет нейминга крео. Обнови вкладку CRM и повтори создание.');
  if(params.getAll('sub9').length!==1||!params.get('sub9').trim())
    throw Error('Нужен sub9 баера. Обнови CRM и выбери sub9.');
  const fields=target.search.slice(1).split('&').filter(field=>new URLSearchParams(field).keys().next().value!=='sub1');
  fields.splice(fields[0]?.startsWith(seven?'pixelId=':'fbp=')?1:0,0,'sub1='+encodeURIComponent(name));
  target.search=fields.join('&');
  return name;
}
module.exports=prepareSkakTarget;
