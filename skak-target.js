// Preserve raw Meta tokens in the other parameters. URLSearchParams.set
// would re-serialize the entire query, including all the curly braces.
function prepareSkakTarget(target,body){
  const params=target.searchParams;
  if(body.manual===true||body.platform==='LinkiGroup')return null;
  const legacy=!body.platform&&body.referenceId&&params.has('sub7')&&params.has('sub8');
  if(body.platform!=='SkakApp'&&!legacy)return null;
  const name=body.sub1??params.get('sub1');
  if(typeof name!=='string'||!/^.+_CBO\d{4}_.+_.+_.+_\d{4}-\d{2}-\d{2}$/u.test(name)||/[&#]|\{\{/.test(name))
    throw Error('Нет нейминга SkakApp. Обнови вкладку CRM и повтори создание.');
  const fields=target.search.slice(1).split('&').filter(field=>new URLSearchParams(field).keys().next().value!=='sub1');
  fields.splice(fields[0]?.startsWith('fbp=')?1:0,0,'sub1='+encodeURIComponent(name));
  target.search=fields.join('&');
  return name;
}
module.exports=prepareSkakTarget;
