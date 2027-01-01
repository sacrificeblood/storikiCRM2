(function(){
  // `main` is now a real shareable CRM canvas. It must be sent explicitly for
  // buyers and assistants; omitting it falls back to their legacy empty workspace.
  const workspace=()=>window.activeWorkspace?`?canvas=${encodeURIComponent(window.activeWorkspace)}`:'';
  const scoped=(path)=>path+workspace();
  async function responseError(res, fallback){
    const data=await res.json().catch(()=>({}));
    return new Error(data.error||`${fallback} (${res.status})`);
  }
  // ---------- Entities API — one call per entity, never a shared document ----------
  let linkScope,textScope;
  const documents=new Map();
  window.textInfo=id=>{
    const user=window.currentUser;
    const nick=user.name?.trim().toLowerCase();
    const fallback=user.role!=='assistant'?user.name:nick==='seva'?'Джимми (seva)':nick==='stork'?'Лансер Сторк (stork)':user.name;
    return documents.get(id)||{author:fallback,canDelete:true,scope:textScope||'private:'+user.id};
  };
  window.textShareId=id=>window.textInfo(id).scope+':creativeTextDoc:'+id;
  function textHeaders(type,id){
    if(type!=='creativeTextDoc')return {};
    const {scope,version}=window.textInfo(id);
    return {'X-Text-Scope':scope,...(version&&{'X-Text-Version':version})};
  }
  const scopeHeaders=type=>({
    'X-CRM-User':window.currentUser.id,
    ...(type==='linkBuilder'&&linkScope?{'X-Link-Scope':linkScope}:{})
  });
  window.entitiesApi = {
    async loadAll(){
      const res = await fetch('/api/entities'+workspace(), { credentials: 'include',headers:scopeHeaders() });
      if(!res.ok) throw await responseError(res,'Не удалось загрузить данные');
      const data = await res.json();
      if(linkScope===undefined)linkScope=data.linkScope;
      if(textScope===undefined)textScope=data.textScope||'private:'+window.currentUser.id;
      // Loading a backup must not silently advance the open editor's version.
      for(const item of data.entities||[])if(item.type==='creativeTextDoc'&&item.text&&!documents.has(item.data.id))
        documents.set(item.data.id,item.text);
      window.renderAssistantFiles(data.assistantFiles||[]);
      return data.entities || [];
    },
    async saveEntity(type, id, data){
      const res = await fetch('/api/entities/' + encodeURIComponent(type) + '/' + encodeURIComponent(id)+workspace(), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...scopeHeaders(type),...textHeaders(type,id) },
        credentials: 'include',
        body: JSON.stringify(data)
      });
      if(!res.ok) throw await responseError(res,'Не удалось сохранить '+type);
      if(type==='creativeTextDoc'){
        const {text}=await res.json();
        if(text)documents.set(id,text);
      }
      return true;
    },
    async deleteEntity(type, id){
      const res = await fetch('/api/entities/' + encodeURIComponent(type) + '/' + encodeURIComponent(id)+workspace(), {
        method: 'DELETE',headers:{...scopeHeaders(type),...textHeaders(type,id)},
        credentials: 'include',
        keepalive: true
      });
      if(!res.ok) throw await responseError(res,'Не удалось удалить '+type);
      if(type==='creativeTextDoc')documents.delete(id);
      return true;
    },
    async startTaskReminderTimer(id){
      const res = await fetch('/api/tasks/' + encodeURIComponent(id) + '/start-reminder-timer' + workspace(), {
        method: 'POST', credentials: 'include'
      });
      if(!res.ok){
        const data = await res.json().catch(()=>({}));
        throw new Error(data.error || 'Не удалось запустить таймер');
      }
      return await res.json();
    },
    async bulkImport(items){
      const res = await fetch('/api/entities/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ items })
      });
      if(!res.ok) throw await responseError(res,'Не удалось импортировать данные');
      return await res.json();
    },
    async loadTrash(){
      const res = await fetch(scoped('/api/trash'), { credentials: 'include' });
      if(!res.ok) throw await responseError(res,'Не удалось загрузить историю');
      const data = await res.json();
      return data.entries || [];
    },
    async pushTrash(id, type, data, label){
      const res = await fetch(scoped('/api/trash'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        keepalive: true,
        body: JSON.stringify({ id, type, data, label })
      });
      if(!res.ok) throw await responseError(res,'Не удалось сохранить запись в истории');
      return true;
    },
    async deleteTrash(id){
      const res = await fetch(scoped('/api/trash/' + encodeURIComponent(id)), { method: 'DELETE', credentials: 'include' });
      if(!res.ok) throw await responseError(res,'Не удалось удалить запись из истории');
      return true;
    },
    async restoreTrash(id){
      const res = await fetch(scoped('/api/trash/' + encodeURIComponent(id) + '/restore'), { method: 'POST', credentials: 'include' });
      if(!res.ok) throw await responseError(res,'Не удалось восстановить запись');
      return await res.json();
    },
    async legacyGet(key){
      const res = await fetch('/api/kv/' + encodeURIComponent(key), { credentials: 'include' });
      if(res.status === 404) return null;
      if(!res.ok) throw new Error('Legacy fetch failed (' + res.status + ')');
      const data = await res.json();
      return data.value;
    },
    async legacyDelete(key){
      const res = await fetch('/api/kv/' + encodeURIComponent(key), { method: 'DELETE', credentials: 'include' });
      if(!res.ok) throw new Error('Legacy delete failed (' + res.status + ')');
      return true;
    }
  };

  async function startAuthenticatedBoard(){
    try{
      const res=await fetch('/api/auth/me',{credentials:'include'});
      if(!res.ok) return location.replace('/login'+(location.hash.startsWith('#text=')?location.hash:''));
      const {user}=await res.json();
      window.currentUser=user;
      const displayName=user.name||user.email||'';
      document.getElementById('profileLabel').textContent=displayName;
      document.getElementById('profileInitial').textContent=displayName.trim().slice(0,1).toUpperCase();
      const canvases=await (await fetch('/api/canvases',{credentials:'include'})).json();
      const available=canvases.canvases||[];

      const explicitKey=`minon-explicit-canvas:${user.id}`;
      const explicitCanvas=localStorage.getItem(explicitKey);
      const defaultCanvas=user.role==='admin'&&available.some(x=>x.id==='main')?'main':(available[0]?.id||'');
      window.activeWorkspace=explicitCanvas&&available.some(x=>x.id===explicitCanvas)?explicitCanvas:defaultCanvas;
      localStorage.setItem('minon-active-canvas',window.activeWorkspace);
      const current=available.find(x=>x.id===window.activeWorkspace);
      document.getElementById('textAuthorInfo').textContent='Вы вошли как '+window.textInfo().author+
        (user.role==='assistant'?'   /   Баер · '+(current?.owner_name||'нет полотна'):'');
      if(user.role==='admin'||available.length>1||user.role==='assistant'&&current){
        const select=document.getElementById('workspaceSwitcher'); select.style.display='inline-block';
        select.replaceChildren(...available.map(x=>new Option(x.owner_name+' · '+x.name,x.id)));
        select.value=window.activeWorkspace;
        select.addEventListener('change',()=>{localStorage.setItem('minon-active-canvas',select.value);localStorage.setItem(explicitKey,select.value);location.reload();});
      }
      document.body.dataset.role=user.role;
      if(user.role!=='admin'){
        for(const [id,feature] of Object.entries({tabStatsBtn:'reports',tabMonitorBtn:'accs',tabLaunchesBtn:'accs',tabCreativeTextsBtn:'creativeTexts',tabLinkBuilderBtn:'creatives',tabNotesBtn:'notes'})){
          if(user.permissions?.[feature]===false) document.getElementById(id).style.display='none';
        }
      }
      if(user.role==='admin') document.getElementById('peopleBtn').style.display='inline-flex';
      if(user.role==='buyer') document.getElementById('activityBtn').style.display='inline-flex';
      if(user.role!=='admin'){ document.getElementById('trashBtn').style.display='none'; document.getElementById('backupsBtn').style.display='none'; document.getElementById('peopleBtn').style.display='none'; }
      if(user.role!=='admin'&&user.permissions?.tasks===false) document.getElementById('addTaskBtn').style.display='none';
      document.getElementById('peopleBtn').addEventListener('click',()=>location.href='/people.html');
      document.getElementById('activityBtn').addEventListener('click',()=>location.href='/activity.html');
      document.getElementById('logoutBtn').addEventListener('click',async()=>{
        await fetch('/api/auth/logout',{method:'POST',credentials:'include'}); location.replace('/login'+(location.hash.startsWith('#text=')?location.hash:''));
      });
      document.body.dataset.authReady='true';
      window.__startBoard();
      window.initSharedText();
    }catch(e){ location.replace('/login'+(location.hash.startsWith('#text=')?location.hash:'')); }
  }
  startAuthenticatedBoard();
})();
