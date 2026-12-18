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
