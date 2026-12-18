(function(root){
  const currency=/(?:\p{Sc}|\b(?:usd|eur|gbp|pln|ron|cad|aud|nzd|mxn|brl|inr|php|pkr|bdt|rupiah|rupees?|reais|pesos?|euros?|dollars?|lei|złoty\p{L}*)\b|zł|евро|рубл|грив|доллар|деньг|money|pieniądz|dinero|dinheiro|Geld)/iu;
  const sum=/(?:\p{Sc}\s*\d|\d[\d.,\s]*\s*(?:\p{Sc}|zł|euro|usd|gbp|eur|руб|pln|pesos|lei|rupee)|\d{1,3}[ ,.\u00a0]\d{3}(?!\d)|\d{4,7}(?!\d))/iu;
  const game=/casino|casinò|kasyn|kasino|สล็อต|カジノ|카지노|казино|казиното|спин[ыаов]|джекпот|слот[ыаов]|рулетк|jackpot|\bslots?\b|\bspins?\b|aposta|tragamonedas|ruleta|roulette|roleta|plinko|aviator|chicken road|🎰|🎲|🃏|کازینو|ক্যাসিনো|जैकपॉट/iu;
  const payout=/withdraw|cash.?out|winnings|\bwon\b|выигр|вывел|выплат|wygra|wypłac|auszahl|gewonn|gagné|ganhei|gané|saquei|câștig|vincita|vinto|výhr|nyert|uitbet|gewonnen|جیت|জিত|जीत/iu;
  // Require a gambling context and a sequence of events. Amounts and emoji only rank matches.
  const gambling=/casino|casinò|kasyn|kasino|казино|джекпот|слот(?:ы|ах|ов|а|е)|рулетк|jackpot|\b(?:slots?|free spins?|spins?|sportsbook|betting|bookmaker|poker|blackjack|roulette|ruleta|roleta|plinko|aviator|baccarat|pachinko|pokies|apuestas?|apostas?|tragamonedas|scommess[ae]|paris sportifs|automatenspiele|fruitautomaat|gokkast|gokken|pariuri|sázky|hazard|păcănele|bahis)\b|chicken road|букмекер|фриспин|игров(?:ой|ые) автомат|ставк[аиу] на|カジノ|スロット|카지노|สล็อต|คาสิโน|کازینو|جوا|ক্যাসিনো|कैसिनो|जैकपॉट|赌场|老虎機|เกมสล็อต|sòng bạc/iu;
  const person=/(?:^|[^\p{L}])(?:i|my|we|our|me|myself|я|меня|мне|мой|моя|ми|мені|аз|моята|ich|mein\w*|mir|je|mon|ma|moi|yo|mi|mis|eu|meu|minha|ja|moj\w*|mój|mnie|mam|io|mia|mio|ik|mijn|jag|min|jeg|mig|ben|benim|én|já|jsem|som|saya|aku|sinu|ako|ko|tôi|mình|میں|مجھے|আমি|আমার|मैं|मेरे|أنا)(?!\p{L})|ฉัน|ผม|私は|我|저는/iu;
  const time=/yesterday|last (?:week|night|month)|one day|then |after |later|suddenly|finally|years? ago|вчера|однажды|сначала|потом|через |вдруг|тогда|недел|спустя|вчора|потім|преди|след това|wczoraj|potem|tydzień|nagle|pewnego dnia|gestern|dann |später|plötzlich|hier |ensuite|puis |un jour|ayer|después|entonces|un día|ontem|depois|então|ieri|poi |dopo|gisteren|toen |včera|týden|najprv|apoi|dün|sonra|kemarin|lalu|kemudian|kahapon|hôm qua|เมื่อวาน|کل |গতকাল|पहले|कल |昨日|昨天/iu;
  const action=/played|deposited|tried|opened|clicked|started|received|installed|signed up|decided|couldn.t believe|попробова|заш[её]л|откры[лт]|решил|поставил|играл|зарегистрир|получил|скачал|wpłaci|grałem|grałam|zagra|spróbowa|postanowi|versucht|gespielt|eingezahlt|jug[ué]|probé|empecé|deposit[eé]|jogu|tentei|joué|essayé|giocato|gespeeld|jucat|oynad|bermain|mencoba|naglaro|খেল|کھیل|खेल|เล่น|プレイ/iu;
  function narrative(raw){
    const text=raw.normalize('NFKC').toLowerCase().replace(/https?:\/\/\S+|\S+@\S+/gu,' ');
    if(!gambling.test(text))return false;
    const lines=text.split(/[.!?。！？।۔\n]+/u).map(s=>s.trim()).filter(s=>s.length>=18);
    const distinct=[...new Set(lines)];
    if(distinct.length<3||distinct.length*2<lines.length)return false;
    const personal=distinct.filter(s=>person.test(s)).length;
    const event=action.test(text)||payout.test(text);
    return (personal>=2&&event)||(personal>=1&&time.test(text)&&event)||
      (time.test(text)&&action.test(text)&&payout.test(text));
  }
  function features(raw){
    const text=raw.normalize('NFKC').toLowerCase().replace(/https?:\/\/\S+|\{\{.*?\}\}|\S+@\S+/gu,' ');
    const tokens=(text.match(/[\p{L}\p{M}]{2,}/gu)||[]).slice(0,1000);
    const phrases=new Set();
    for(let i=2;i<tokens.length;i++){
      const phrase=tokens.slice(i-2,i+1).join(' ');
      if(phrase.length>=15)phrases.add(phrase);
    }
    const emoji=new Map();
    for(const e of text.match(/\p{Extended_Pictographic}/gu)||[])emoji.set(e,(emoji.get(e)||0)+1);
    const amounts=new Set((text.match(/\d{1,3}(?:[ ,.\u00a0]\d{3})+|\d{3,8}/gu)||[]).map(n=>n.replace(/\D/g,'')));
    return {phrases,amounts,emoji,money:currency.test(text),sum:sum.test(text),game:game.test(text),payout:payout.test(text)};
  }
  function profile(texts){
    const phrases=new Set(),emoji=new Map();
    const amounts=new Set();
    let count=0;
    for(const text of new Set(texts)){
      if(!text?.trim())continue;
      const f=features(text);count++;
      if(f.money)for(const amount of f.amounts)amounts.add(amount);
      for(const phrase of f.phrases)if(phrases.size<60000)phrases.add(phrase);
      for(const [e,n] of f.emoji)emoji.set(e,(emoji.get(e)||0)+n);
    }
    return {count,phrases,emoji,amounts};
  }
  function match(text,base,ad){
    const f=features(text),reasons=[];
    let shared=0;
    for(const p of f.phrases)if(base.phrases.has(p))shared++;
    const common=[...f.emoji.keys()].filter(e=>base.emoji.has(e));
    const repeat=common.some(e=>base.emoji.get(e)>1||f.emoji.get(e)>1);
    const category=ad.gambling===true;
    const points=(ok,n,label)=>{if(ok)reasons.push(label);return ok?n:0;};
    const score=points(f.game,4,'игра')+points(f.payout,2,'выигрыш или вывод')+
      points(category,1,'категория Tyver')+points(f.money,2,'деньги')+points(f.sum,1,'сумма')+
      points(f.money&&[...f.amounts].some(a=>base.amounts.has(a)),2,'совпала сумма')+
      points(common.length,repeat?2:1,(repeat?'повторяются ':'совпали ')+common.slice(0,5).join(' '))+
      points(shared,Math.min(6,shared*2),'совпадений фраз: '+shared);
    const relevant=(f.game||f.payout||(category&&shared>=2))&&score>=6;
    return {score,reasons,relevant};
  }
  const banned=new Set('это как что она его для уже или мне было меня так только когда еще чтобы the and for that this with was you from have had but not are link https www com'.split(' '));
  function words(text){
    const clean=text.toLowerCase().replace(/https?:\/\/\S+|\S+@\S+|\{\{.*?\}\}/gu,' ');
    return (clean.match(/[\p{L}\p{M}]{3,}/gu)||[]).filter(w=>!banned.has(w)&&w.length<36);
  }
  function frequencies(text){
    const map=new Map();
    for(const word of words(text))map.set(word,(map.get(word)||0)+1);
    return map;
  }
  function rank(items,base,example){
    const cards=[];
    let noMedia=0,filtered=0;
    items.forEach((ad,index)=>{
      if(!(ad.hasMedia??ad.media)){noMedia++;return;}
      ad.bodies.forEach((body,variant)=>{
        const text=body.trim();
        if(text.length<1000)return;
        if(!narrative(text)){filtered++;return;}
        const result=match(text,base,ad);
        const dict=example.size?frequencies(text):new Map();
        const common=[...dict.keys()].filter(w=>example.has(w));
        const score=result.score+10*common.length/Math.sqrt((example.size||1)*(dict.size||1));
        cards.push({index,variant,reasons:result.reasons,score,common:common.slice(0,8),count:common.length});
      });
    });
    cards.sort((a,b)=>b.score-a.score);
    return {cards,filtered,noMedia};
  }
  root.storyMatch={profile,match,rank,frequencies,narrative};
})(globalThis);
