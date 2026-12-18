importScripts('/story-match.js?v=2');
let base=storyMatch.profile([]),words=new Map();
self.onmessage=({data})=>{
  if(data.sample){
    base=storyMatch.profile(data.sample);
    words=storyMatch.frequencies(data.selected);
    return;
  }
  self.postMessage({id:data.id,result:storyMatch.rank(data.bodies,base,words,data.strict)});
};
