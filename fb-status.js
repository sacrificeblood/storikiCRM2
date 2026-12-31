const normalized=v=>String(v??'').trim().toUpperCase().replace(/[ -]+/g,'_');
function issue(value){
  const code=normalized(value);
  if(/(?:PAGE|FANPAGE)_(?:BANNED|BLOCKED|DISABLED|RESTRICTED|UNPUBLISHED)/.test(code))return 'page';
  if(/PAYMENT_(?:FAILED|ERROR|ISSUE|REQUIRED)|BILLING_(?:ERROR|ISSUE)|UNSETTLED|PENDING_BILLING_INFO/.test(code))return 'payment';
  return '';
}
function state(value){
  const code=normalized(value).replace(/^(?:AD_)?ACCOUNT_STATUS_/,'');
  if(code==='GONE')return 'gone';
  if(['1','ACTIVE'].includes(code))return 'active';
  if(['2','DISABLED','BLOCKED','BANNED'].includes(code))return 'banned';
  if(['3','8','PENDING_SETTLEMENT'].includes(code)||issue(code)==='payment')return 'payment';
  if(['101','100','CLOSED','PENDING_CLOSURE'].includes(code))return 'closed';
  if(['7','9','PENDING_RISK_REVIEW','IN_GRACE_PERIOD','RESTRICTED'].includes(code))return 'review';
  return 'unknown';
}
module.exports={normalized,issue,state};
