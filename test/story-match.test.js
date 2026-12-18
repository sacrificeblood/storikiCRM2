const test=require('node:test');
const assert=require('node:assert/strict');
require('../public/story-match');
const {match,profile}=globalThis.storyMatch;
test('Currency and emoji alone are insufficient, shared story details add weight',()=>{
  const base=profile(['Вчера вечером я выиграл 12 500 евро 🎉🎉']);
  assert.equal(match('Зарплата 4000 евро. Работа в Берлине 🎉🎉',base,{gambling:true}).relevant,false);
  const good=match('Вчера вечером я выиграл в казино €12500 🎉',base,{});
  assert.ok(good.relevant);
  assert.ok(good.reasons.includes('совпала сумма'));
  assert.ok(good.reasons.some(r=>r.includes('🎉')));
  assert.ok(good.score>match('Вчера вечером я выиграл в казино €12500 🎉',profile([]),{}).score);
  assert.equal(match('Casino jackpot €2000',profile([]),{}).relevant,true);
});
test('worker ranking keeps ad and variation indices without copying full stories',()=>{
  const sample='Yesterday I played at the casino after work. My brother had shown me the game. I won a jackpot and withdrew €8500. '+Array.from({length:25},(_,i)=>'I wrote down what happened next in chapter '+i+'.').join(' ');
  const other='Office work with full time salary €3000. '.repeat(32);
  const result=storyMatch.rank([{hasMedia:false},{hasMedia:true,bodies:[other,sample]}],
    profile([sample]),storyMatch.frequencies(sample),true);
  assert.equal(result.filtered,1);
  assert.equal(result.noMedia,1);
  assert.deepEqual(result.cards.map(c=>[c.index,c.variant]),[[1,1]]);
  assert.equal(JSON.stringify(result).includes(sample),false);
});
test('Gambling story gate rejects price lists, repetitive promotions and unrelated testimonials',()=>{
  const {narrative}=storyMatch;
  assert.equal(narrative('Casino jackpot €2000. '.repeat(60)),false);
  assert.equal(narrative('Я получил зарплату 5000 евро. Потом я решил сменить работу. Мы переехали в Берлин.'),false);
  assert.equal(narrative('Вчера я решил зайти в казино. Друг рассказал мне про эту игру. Потом я вывел деньги на карту.'),true);
  assert.equal(narrative('Ayer probé un casino en el móvil. Mi hermano estaba en casa. Después gané el premio.'),true);
  assert.equal(narrative('Wczoraj zagrałem w kasynie. Mój kolega był bardzo zdziwiony. Wygrałem pokaźną sumę pieniędzy.'),true);
});
