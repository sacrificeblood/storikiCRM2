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
// Polling the CRM is not evidence that Facebook has refreshed an account.
const staleAfter=24*60*60*1000;
function lastActivity({synced,lastSpendAt},now){
  return Math.max(0,...[synced,lastSpendAt].filter(t=>t>0&&t<=now+300000));
}
function effectiveKind(account,now){
  if(account.kind!=='active')return account.kind;
  const last=lastActivity(account,now);
  return !account.missing&&last&&now-last<staleAfter?'active':'stale';
}
const stallAfter=30*60*1000;
function delivery(c,at){
  if(c.status!=='ACTIVE')return 'off';
  if(c.spend===0||at-c.since>=stallAfter)return 'idle';
  return c.growth?'growing':'observing';
}
function campaignLive(kind,c,day){
  return kind==='active'&&c.day===day&&c.status==='ACTIVE'&&c.spend>0&&!c.issue&&c.ads?.active!==0;
}
module.exports={campaignLive,delivery,normalized,issue,state,effectiveKind,lastActivity};
