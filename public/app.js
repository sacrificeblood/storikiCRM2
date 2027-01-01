(function(){
  const STORAGE_KEY = 'crm-board-data-v2';
  const OLD_STORAGE_KEY = 'crm-board-data';
  const MAX_URLS = 4;
  function normalizePostUrls(raw){
    if(!Array.isArray(raw)) return [];
    return raw.filter(u=>u!=null).map(u=>{
      if(typeof u === 'string') return { naming: '', url: u };
      return { naming: u.naming || '', url: u.url || '' };
    }).filter(u=>u.url).slice(0, MAX_URLS);
  }
  let state = { layers: [], fanpages: [], creatives: [], links: [], fanpageRegistry: [], notes: [], noteLinks: [], launchPlans: [], linkBuilders: [], creativeTextDocs: [], reports: {}, deletedItems: [], currentLayerId: null };
  const VIEW_STATE_KEY = 'adboard-view-state-v3';
  function loadViewState(){
    try{
      const raw = localStorage.getItem(VIEW_STATE_KEY);
      if(!raw) return null;
      return JSON.parse(raw);
    }catch(e){ return null; }
  }
  function saveViewState(){
    try{
      localStorage.setItem(VIEW_STATE_KEY, JSON.stringify({
        zoom, panX, panY, currentView,
        currentReportSheet: typeof currentReportSheet !== 'undefined' ? currentReportSheet : undefined
      }));
    }catch(e){ /* private browsing or storage disabled — just skip persistence */ }
  }
  const savedView = loadViewState();

  let currentView = 'link-builder';
  let dragging = null;
  let connecting = null;

  const boardOuter = document.getElementById('board-outer');
  const boardView = document.getElementById('board-view');
  const boardCanvas = document.getElementById('board-canvas');
  const tableView = document.getElementById('table-view');
  const fanpageView = document.getElementById('fanpage-view');
  const reportView = document.getElementById('report-view');
  const notesOuter = document.getElementById('notesOuter');
  const notesView = document.getElementById('notesView');
  const notesCanvas = document.getElementById('notesCanvas');
  const notesSvg = document.getElementById('notesSvg');
  const svg = document.getElementById('board-svg');
  const loadingBox = document.getElementById('loadingBox');
  const tableWrap = document.getElementById('tableWrap');

  let zoom = (savedView && typeof savedView.zoom === 'number') ? savedView.zoom : 1;
  let panX = (savedView && typeof savedView.panX === 'number') ? savedView.panX : 30;
  let panY = (savedView && typeof savedView.panY === 'number') ? savedView.panY : 30;
  let panning = null;
  const ZOOM_MIN = 0.25, ZOOM_MAX = 2.5;

  function clamp(v, lo, hi){ return Math.max(lo, Math.min(hi, v)); }

  function applyTransform(){
    boardCanvas.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
    document.getElementById('zoomPct').textContent = Math.round(zoom*100) + '%';
    saveViewState();
  }

  function toCanvasCoords(clientX, clientY){
    const rect = boardView.getBoundingClientRect();
    return { x: (clientX - rect.left - panX) / zoom, y: (clientY - rect.top - panY) / zoom };
  }

  function zoomBy(factor){
    const rect = boardView.getBoundingClientRect();
    const cx = rect.width/2, cy = rect.height/2;
    const oldZoom = zoom;
    const newZoom = clamp(oldZoom*factor, ZOOM_MIN, ZOOM_MAX);
    panX = cx - (cx-panX) * (newZoom/oldZoom);
    panY = cy - (cy-panY) * (newZoom/oldZoom);
    zoom = newZoom;
    applyTransform();
  }

  function updateBoardViewportHeight(){
    const headerH = document.querySelector('header').offsetHeight;
    const topbarH = document.querySelector('.board-topbar').offsetHeight;
    const h = window.innerHeight - headerH - topbarH - 2;
    boardView.style.height = Math.max(360, h) + 'px';
  }
  window.addEventListener('resize', updateBoardViewportHeight);

  boardView.addEventListener('wheel', (e)=>{
    e.preventDefault();
    const rect = boardView.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;
    const oldZoom = zoom;
    // Scale the zoom step by how big the actual wheel/trackpad delta was, instead of a fixed
    // per-event jump — Mac trackpads fire many small-delta events per gesture, so a flat step
    // per event made zoom feel jumpy. This keeps trackpad pinch/scroll smooth while still giving
    // a normal mouse wheel notch a sensible single step.
    const dy = clamp(e.deltaY, -100, 100);
    const factor = Math.exp(-dy * 0.0016);
    const newZoom = clamp(oldZoom*factor, ZOOM_MIN, ZOOM_MAX);
    panX = mouseX - (mouseX - panX) * (newZoom/oldZoom);
    panY = mouseY - (mouseY - panY) * (newZoom/oldZoom);
    zoom = newZoom;
    applyTransform();
  }, {passive:false});

  boardView.addEventListener('mousedown', (e)=>{
    if(e.target.closest('.note')) return;
    if(e.button !== 0) return;
    panning = { startX: e.clientX, startY: e.clientY, panX0: panX, panY0: panY };
    boardView.classList.add('panning');
  });
  document.addEventListener('mousemove', (e)=>{
    if(panning){
      panX = panning.panX0 + (e.clientX - panning.startX);
      panY = panning.panY0 + (e.clientY - panning.startY);
      applyTransform();
    }
  });
  document.addEventListener('mouseup', ()=>{
    if(panning){ panning = null; boardView.classList.remove('panning'); }
  });

  document.getElementById('zoomInBtn').addEventListener('click', ()=>zoomBy(1.25));
  document.getElementById('zoomOutBtn').addEventListener('click', ()=>zoomBy(0.8));
  document.getElementById('zoomResetBtn').addEventListener('click', ()=>{
    zoom = 1; panX = 30; panY = 30; applyTransform();
  });

  function uid(){ return 'id' + Date.now().toString(36) + Math.random().toString(36).slice(2,7); }
  function hashStr(s){ let h=0; for(let i=0;i<s.length;i++){ h=(h*31+s.charCodeAt(i))|0; } return Math.abs(h); }
  function escapeHtml(s){ const d=document.createElement('div'); d.textContent=String(s==null?'':s); return d.innerHTML; }
  function shortLinkLabel(url){
    try{
      const u = new URL(url);
      let path = u.pathname + u.search;
      if(path.length > 22) path = path.slice(0, 22) + '…';
      return u.hostname.replace(/^www\./,'') + (path === '/' ? '' : path);
    }catch(e){
      return url.length > 34 ? url.slice(0, 34) + '…' : url;
    }
  }

  let toastTimer;
  function showToast(msg,duration=1800){
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer=setTimeout(()=>t.classList.remove('show'),duration);
  }

  // ---------- NOTES BOARD ----------
  let notesZoom = 1, notesPanX = 42, notesPanY = 36, notesPanning = null, notesDragging = null, notesConnecting = null;
  const NOTES_CANVAS_W = 3200, NOTES_CANVAS_H = 2200;
  function notesCoords(clientX, clientY){
    const rect = notesView.getBoundingClientRect();
    return { x:(clientX - rect.left - notesPanX) / notesZoom, y:(clientY - rect.top - notesPanY) / notesZoom };
  }
  function applyNotesTransform(){
    notesCanvas.style.transform = `translate(${notesPanX}px, ${notesPanY}px) scale(${notesZoom})`;
    document.getElementById('notesZoomPct').textContent = Math.round(notesZoom * 100) + '%';
  }
  function focusAllNotes(){
    const notes=state.notes||[];
    if(!notes.length){ notesZoom=1; notesPanX=42; notesPanY=36; applyNotesTransform(); return; }
    const rect=notesView.getBoundingClientRect();
    const left=Math.min(...notes.map(note=>Number(note.x)||0));
    const top=Math.min(...notes.map(note=>Number(note.y)||0));
    const right=Math.max(...notes.map(note=>(Number(note.x)||0)+240));
    const bottom=Math.max(...notes.map(note=>(Number(note.y)||0)+118));
    notesZoom=clamp(Math.min((rect.width-96)/Math.max(1,right-left),(rect.height-96)/Math.max(1,bottom-top),1),.3,1);
    notesPanX=(rect.width-(right-left)*notesZoom)/2-left*notesZoom;
    notesPanY=(rect.height-(bottom-top)*notesZoom)/2-top*notesZoom;
    applyNotesTransform();
  }
  function noteAnchors(from, to){
    const fw=240, fh=118, tw=240, th=118;
    const fc={x:(from.x||0)+fw/2,y:(from.y||0)+fh/2}, tc={x:(to.x||0)+tw/2,y:(to.y||0)+th/2};
    const dx=tc.x-fc.x, dy=tc.y-fc.y;
    if(Math.abs(dx)>=Math.abs(dy)){
      return dx>=0
        ? {a:{x:(from.x||0)+fw,y:fc.y,dx:1,dy:0},b:{x:(to.x||0),y:tc.y,dx:-1,dy:0}}
        : {a:{x:(from.x||0),y:fc.y,dx:-1,dy:0},b:{x:(to.x||0)+tw,y:tc.y,dx:1,dy:0}};
    }
    return dy>=0
      ? {a:{x:fc.x,y:(from.y||0)+fh,dx:0,dy:1},b:{x:tc.x,y:(to.y||0),dx:0,dy:-1}}
      : {a:{x:fc.x,y:(from.y||0),dx:0,dy:-1},b:{x:tc.x,y:(to.y||0)+th,dx:0,dy:1}};
  }
  function curvePath(a,b){
    const distance=Math.hypot(b.x-a.x,b.y-a.y), bend=Math.min(138,Math.max(48,distance*.34));
    return `M ${a.x} ${a.y} C ${a.x+a.dx*bend} ${a.y+a.dy*bend}, ${b.x+b.dx*bend} ${b.y+b.dy*bend}, ${b.x} ${b.y}`;
  }
  function drawNoteLinks(){
    notesSvg.innerHTML = '';
    const defs=document.createElementNS('http://www.w3.org/2000/svg','defs');
    defs.innerHTML='<linearGradient id="mindLinkGradient" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2eea72" stop-opacity=".5"/><stop offset="52%" stop-color="#8dffb5" stop-opacity=".92"/><stop offset="100%" stop-color="#159c4d" stop-opacity=".6"/></linearGradient>';
    notesSvg.appendChild(defs);
    const byId = Object.fromEntries((state.notes||[]).map(n=>[n.id,n]));
    (state.noteLinks||[]).forEach(link=>{
      const from = byId[link.fromId], to = byId[link.toId];
      if(!from || !to) return;
      const {a,b}=noteAnchors(from,to);
      const path = document.createElementNS('http://www.w3.org/2000/svg','path');
      path.setAttribute('d', curvePath(a,b));
      path.classList.add('mind-link');
      path.setAttribute('tabindex','0'); path.setAttribute('aria-label','Удалить связь');
      const remove=()=>{ state.noteLinks=state.noteLinks.filter(item=>item.id!==link.id); saveState(true); renderNotesBoard(); showToast('Связь удалена'); };
      path.addEventListener('dblclick',remove);
      path.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key==='Delete'){e.preventDefault();remove();}});
      notesSvg.appendChild(path);
    });
    if(notesConnecting){
      const a={x:(notesConnecting.from.x||0)+120,y:(notesConnecting.from.y||0)+59,dx:0,dy:1};
      const b={x:notesConnecting.x,y:notesConnecting.y,dx:0,dy:-1};
      const path = document.createElementNS('http://www.w3.org/2000/svg','path');
      path.setAttribute('d', curvePath(a,b));
      path.classList.add('mind-link-preview');
      notesSvg.appendChild(path);
    }
  }
  function renderNotesBoard(){
    notesCanvas.querySelectorAll('.mind-note,.notes-empty').forEach(el=>el.remove());
    notesCanvas.style.width = NOTES_CANVAS_W + 'px'; notesCanvas.style.height = NOTES_CANVAS_H + 'px';
    notesSvg.setAttribute('width', NOTES_CANVAS_W); notesSvg.setAttribute('height', NOTES_CANVAS_H);
    notesSvg.style.width = NOTES_CANVAS_W + 'px'; notesSvg.style.height = NOTES_CANVAS_H + 'px';
    const notes = state.notes || [];
    document.getElementById('notesCount').textContent = notes.length + (notes.length === 1 ? ' заметка' : notes.length > 1 && notes.length < 5 ? ' заметки' : ' заметок');
    notes.forEach(note=>{
      const card = document.createElement('article');
      card.className = 'mind-note'; card.dataset.noteId = note.id;
      card.style.left = (note.x||120) + 'px'; card.style.top = (note.y||100) + 'px';
      const title = document.createElement('div'); title.className='mind-note-title'; title.textContent=note.title || 'Без названия'; card.appendChild(title);
      if(note.text){ const text=document.createElement('div'); text.className='mind-note-text'; text.textContent=note.text; card.appendChild(text); }
      if(note.reminderEnabled&&note.reminderAt){
        const reminder=document.createElement('div'),sent=note.reminderSentFor===note.reminderAt;
        reminder.className='mind-note-reminder'+(sent?' sent':'');
        reminder.textContent=sent?'✓ Отправлено':`⏰ ${note.reminderAt.slice(8,10)}.${note.reminderAt.slice(5,7)} · ${note.reminderAt.slice(11,16)} Киев`;
        card.appendChild(reminder);
      }
      const del = document.createElement('button'); del.className='mind-note-delete'; del.type='button'; del.textContent='×'; del.title='Удалить заметку'; del.setAttribute('aria-label','Удалить заметку');
      del.addEventListener('click', e=>{ e.stopPropagation(); openNotesEditor(note.id); }); card.appendChild(del);
      const connect = document.createElement('button'); connect.className='mind-note-link'; connect.type='button'; connect.textContent='•'; connect.title='Потянуть связь'; connect.setAttribute('aria-label','Связать с другой заметкой');
      connect.addEventListener('mousedown', e=>{ e.preventDefault(); e.stopPropagation(); const p=notesCoords(e.clientX,e.clientY); notesConnecting={from:note,x:p.x,y:p.y}; }); card.appendChild(connect);
      card.addEventListener('mousedown', e=>{
        if(e.target.closest('button')) return;
        const p=notesCoords(e.clientX,e.clientY);
        notesDragging={note,offsetX:p.x-(note.x||0),offsetY:p.y-(note.y||0),startX:e.clientX,startY:e.clientY};
        e.preventDefault(); e.stopPropagation();
      });
      card.addEventListener('dblclick', ()=>openNotesEditor(note.id));
      notesCanvas.appendChild(card);
    });
    if(!notes.length){ const empty=document.createElement('div'); empty.className='notes-empty'; empty.textContent='Здесь появятся твои мысли. Нажми «Новая заметка» или кликни правой кнопкой по доске.'; notesCanvas.appendChild(empty); }
    drawNoteLinks(); applyNotesTransform();
  }
  function mountWorkspaceModal(overlay,modal){
    const children=[...modal.children];
    const heading=children.find(element=>element.matches('h2,h3'));
    const actions=children.find(element=>element.matches('.modal-actions'));
    if(heading&&actions&&children.indexOf(actions)===children.length-1){
      const body=document.createElement('div');
      body.className='workspace-modal-body';
      modal.classList.add('workspace-modal');
      modal.setAttribute('role','dialog');
      modal.setAttribute('aria-modal','true');
      modal.setAttribute('aria-label',heading.textContent);
      for(const child of children){
        if(child!==heading&&child!==actions)body.append(child);
      }
      modal.insertBefore(body,actions);
    }
    overlay.appendChild(modal);
  }
  async function openNotesEditor(noteId, position){
    const existing = noteId ? (state.notes||[]).find(n=>n.id===noteId) : null;
    let telegramRecipients=[];
    try{
      const suffix=window.activeWorkspace?`?canvas=${encodeURIComponent(window.activeWorkspace)}`:'';
      const response=await fetch('/api/telegram-recipients'+suffix,{credentials:'include'});
      if(response.ok) telegramRecipients=(await response.json()).recipients||[];
    }catch(e){ /* Reminder still works without an explicit tag. */ }
    const overlay=document.createElement('div'); overlay.className='overlay';
    const modal=document.createElement('div'); modal.className='modal'; modal.innerHTML=`<h3>${existing?'Изменить заметку':'Новая заметка'}</h3>`;
    const titleField=document.createElement('div'); titleField.className='field'; titleField.innerHTML='<label>Заголовок</label>';
    const title=document.createElement('input'); title.value=existing?existing.title:''; title.placeholder='Например: идея для оффера'; titleField.appendChild(title); modal.appendChild(titleField);
    const textField=document.createElement('div'); textField.className='field'; textField.innerHTML='<label>Текст</label>';
    const text=document.createElement('textarea'); text.rows=6; text.placeholder='Контекст, ссылки, следующие шаги…'; text.value=existing?existing.text||'':''; textField.appendChild(text); modal.appendChild(textField);
    const nowPlusFive=new Date(Date.now()+5*60*1000);
    const reminderParts=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(nowPlusFive).reduce((out,part)=>{out[part.type]=part.value;return out;},{});
    const defaultReminder=`${reminderParts.year}-${reminderParts.month}-${reminderParts.day}T${reminderParts.hour}:${reminderParts.minute}`;
    const reminderAt=existing?.reminderAt||defaultReminder;
    const reminderField=document.createElement('div'); reminderField.className='field';
    reminderField.innerHTML='<label style="display:flex;align-items:center;gap:8px;text-transform:none;letter-spacing:0;font-size:13px;"><input type="checkbox"> Напомнить в Telegram</label>';
    const reminderCheck=reminderField.querySelector('input'); reminderCheck.checked=!!existing?.reminderEnabled;
    const reminderRow=document.createElement('div'); reminderRow.className='note-reminder-row';
    const reminderDate=document.createElement('input'); reminderDate.type='date'; reminderDate.value=reminderAt.slice(0,10); reminderDate.setAttribute('aria-label','Дата напоминания');
    const reminderTime=document.createElement('input'); reminderTime.type='time'; reminderTime.value=reminderAt.slice(11,16); reminderTime.setAttribute('aria-label','Время напоминания по Киеву');
    reminderRow.append(reminderDate,reminderTime); reminderField.appendChild(reminderRow);
    const recipientLabel=document.createElement('label'); recipientLabel.textContent='Кого тегнуть'; recipientLabel.className='note-reminder-recipient-label';
    const reminderRecipient=document.createElement('select'); reminderRecipient.setAttribute('aria-label','Получатель Telegram-напоминания');
    reminderRecipient.innerHTML='<option value="">Без тега</option>'+telegramRecipients.map(person=>`<option value="${escapeHtml(person.id)}">${escapeHtml(person.name)} · ${person.role==='buyer'?'баер':person.role==='assistant'?'ассист':'админ'} · @${escapeHtml(person.telegramUsername)}</option>`).join('');
    reminderRecipient.value=existing?.reminderRecipientId||'';
    recipientLabel.appendChild(reminderRecipient); reminderField.appendChild(recipientLabel);
    const reminderHelp=document.createElement('div'); reminderHelp.className='note-reminder-help'; reminderHelp.textContent='Время Киева. Бот отправит заголовок и текст заметки один раз.'; reminderField.appendChild(reminderHelp);
    const syncReminderInputs=()=>{reminderDate.disabled=!reminderCheck.checked;reminderTime.disabled=!reminderCheck.checked;reminderRecipient.disabled=!reminderCheck.checked;}; reminderCheck.addEventListener('change',syncReminderInputs); syncReminderInputs();
    modal.appendChild(reminderField);
    const actions=document.createElement('div'); actions.className='modal-actions';
    if(existing){ const remove=document.createElement('button'); remove.className='btn btn-danger'; remove.type='button'; remove.textContent='Удалить'; remove.addEventListener('click',()=>{ state.notes=state.notes.filter(n=>n.id!==existing.id); state.noteLinks=state.noteLinks.filter(l=>l.fromId!==existing.id&&l.toId!==existing.id); saveState(true); render(); document.body.removeChild(overlay); showToast('Заметка удалена'); }); actions.appendChild(remove); }
    const spacer=document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancel=document.createElement('button'); cancel.className='btn btn-plain'; cancel.type='button'; cancel.textContent='Отмена'; cancel.addEventListener('click',()=>document.body.removeChild(overlay)); actions.appendChild(cancel);
    const save=document.createElement('button'); save.className='btn btn-fan'; save.type='button'; save.textContent='Сохранить'; save.addEventListener('click',()=>{
      if(!title.value.trim()){ showToast('Введите заголовок'); title.focus(); return; }
      if(reminderCheck.checked&&(!reminderDate.value||!reminderTime.value)){showToast('Укажи дату и время напоминания');return;}
      const nextReminderAt=reminderCheck.checked?`${reminderDate.value}T${reminderTime.value}`:'';
      if(existing){
        existing.title=title.value.trim(); existing.text=text.value.trim(); existing.reminderEnabled=reminderCheck.checked;
        if(reminderCheck.checked){if(existing.reminderAt!==nextReminderAt||existing.reminderRecipientId!==reminderRecipient.value){delete existing.reminderSentFor;delete existing.reminderSentAt;}existing.reminderAt=nextReminderAt;existing.reminderRecipientId=reminderRecipient.value;}
        else {delete existing.reminderAt;delete existing.reminderRecipientId;delete existing.reminderSentFor;delete existing.reminderSentAt;}
      }
      else { const p=position||{x:160,y:120}; state.notes.push({id:uid(),title:title.value.trim(),text:text.value.trim(),x:Math.max(0,Math.round(p.x-120)),y:Math.max(0,Math.round(p.y-58)),createdAt:Date.now(),reminderEnabled:reminderCheck.checked,...(reminderCheck.checked?{reminderAt:nextReminderAt,reminderRecipientId:reminderRecipient.value}:{})}); }
      saveState(true); render(); document.body.removeChild(overlay);
    }); actions.appendChild(save); modal.appendChild(actions); mountWorkspaceModal(overlay,modal); document.body.appendChild(overlay);
    overlay.addEventListener('click',e=>{if(e.target===overlay)document.body.removeChild(overlay)}); title.focus();
  }
  notesView.addEventListener('wheel',e=>{ e.preventDefault(); const rect=notesView.getBoundingClientRect(), mx=e.clientX-rect.left, my=e.clientY-rect.top, next=clamp(notesZoom*Math.exp(-clamp(e.deltaY,-100,100)*.0016),.3,2.5); notesPanX=mx-(mx-notesPanX)*(next/notesZoom); notesPanY=my-(my-notesPanY)*(next/notesZoom); notesZoom=next; applyNotesTransform(); },{passive:false});
  notesView.addEventListener('mousedown',e=>{ if(e.target.closest('.mind-note')||e.button!==0)return; notesPanning={x:e.clientX,y:e.clientY,panX:notesPanX,panY:notesPanY}; notesView.classList.add('panning'); });
  notesView.addEventListener('contextmenu',e=>{ e.preventDefault(); if(!e.target.closest('.mind-note')) openNotesEditor(null,notesCoords(e.clientX,e.clientY)); });
  document.addEventListener('mousemove',e=>{
    if(notesPanning){notesPanX=notesPanning.panX+e.clientX-notesPanning.x;notesPanY=notesPanning.panY+e.clientY-notesPanning.y;applyNotesTransform();}
    if(notesDragging){const p=notesCoords(e.clientX,e.clientY);notesDragging.note.x=Math.round(p.x-notesDragging.offsetX);notesDragging.note.y=Math.round(p.y-notesDragging.offsetY);const el=notesCanvas.querySelector(`[data-note-id="${notesDragging.note.id}"]`);if(el){el.style.left=notesDragging.note.x+'px';el.style.top=notesDragging.note.y+'px';}drawNoteLinks();}
    if(notesConnecting){const p=notesCoords(e.clientX,e.clientY);notesConnecting.x=p.x;notesConnecting.y=p.y;drawNoteLinks();}
  });
  document.addEventListener('mouseup',e=>{
    if(notesPanning){notesPanning=null;notesView.classList.remove('panning');}
    if(notesDragging){const moved=Math.abs(e.clientX-notesDragging.startX)>4||Math.abs(e.clientY-notesDragging.startY)>4;if(moved)saveState();else openNotesEditor(notesDragging.note.id);notesDragging=null;}
    if(notesConnecting){const target=document.elementFromPoint(e.clientX,e.clientY)?.closest('.mind-note');if(target&&target.dataset.noteId!==notesConnecting.from.id){const fromId=notesConnecting.from.id,toId=target.dataset.noteId,exists=state.noteLinks.some(link=>(link.fromId===fromId&&link.toId===toId)||(link.fromId===toId&&link.toId===fromId));if(!exists){state.noteLinks.push({id:uid(),fromId,toId});saveState(true);showToast('Заметки связаны');}}notesConnecting=null;renderNotesBoard();}
  });
  document.getElementById('notesAddBtn').addEventListener('click',()=>openNotesEditor(null,{x:260,y:180}));
  document.getElementById('notesZoomInBtn').addEventListener('click',()=>{notesZoom=clamp(notesZoom*1.25,.3,2.5);applyNotesTransform();});
  document.getElementById('notesZoomOutBtn').addEventListener('click',()=>{notesZoom=clamp(notesZoom*.8,.3,2.5);applyNotesTransform();});
  document.getElementById('notesZoomResetBtn').addEventListener('click',()=>{notesZoom=1;notesPanX=42;notesPanY=36;applyNotesTransform();});
  document.getElementById('notesFocusAllBtn').addEventListener('click',focusAllNotes);

  // ---------- DAILY LAUNCH PLAN ----------
  let tasksSection = 'board';
  let launchPlanDate = todayStr();
  function shiftLaunchPlanDate(days){
    const date = new Date(launchPlanDate + 'T12:00:00'); date.setDate(date.getDate() + days);
    launchPlanDate = date.toISOString().slice(0,10); renderTasksView();
  }
  function formatLaunchPlanDate(dateStr){
    return new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',weekday:'short'}).format(new Date(dateStr+'T12:00:00'));
  }
  function setTasksSection(next){
    tasksSection=next;
    document.getElementById('tasksBoardTabBtn').classList.toggle('active',next==='board');
    document.getElementById('launchPlanTabBtn').classList.toggle('active',next==='launch');
    document.getElementById('tasksBoardSection').style.display=next==='board'?'block':'none';
    document.getElementById('launchPlanView').style.display=next==='launch'?'block':'none';
    if(next==='launch') renderLaunchPlanView();
  }
  function renderLaunchPlanView(){
    document.getElementById('launchPlanDateLabel').textContent=formatLaunchPlanDate(launchPlanDate);
    const plans=(state.launchPlans||[]).filter(plan=>plan.date===launchPlanDate);
    const wrap=document.getElementById('launchPlanTableWrap');
    if(!plans.length){wrap.innerHTML='<div class="launch-plan-empty">На этот день пока нет плана залива.<br>Добавь первую кампанию — она останется в истории даты.</div>';return;}
    const groups=new Map();
    plans.forEach(plan=>{const creative=(plan.creativeName||'Без нейма').trim()||'Без нейма';const list=groups.get(creative)||[];list.push(plan);groups.set(creative,list);});
    wrap.innerHTML=[...groups.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([geo,items])=>{
      const quantity=items.reduce((sum,plan)=>sum+(Number(plan.quantity)||0),0);
      return `<details class="launch-geo-group" open><summary class="launch-geo-summary"><span class="launch-geo-label">КРЕО</span><strong class="launch-creative-name">${escapeHtml(geo)}</strong><span class="launch-geo-count">${items.length} камп. · ${quantity} шт.</span><button class="accs-mini-btn add-launch-geo" type="button" data-creative-name="${escapeHtml(geo)}">+ GEO</button></summary><table class="launch-plan-table"><thead><tr><th>GEO</th><th>Кол-во</th><th>Сетап кампании</th><th>Бюджет</th><th></th></tr></thead><tbody>${items.map(plan=>`<tr data-launch-plan-id="${plan.id}"><td><span class="launch-geo-name">${escapeHtml(plan.geo||'—')}</span></td><td>${escapeHtml(plan.quantity||'—')}</td><td>${escapeHtml(plan.campaignSetup||'—')}</td><td>${escapeHtml(plan.budget||'—')}</td><td class="row-actions"><button class="btn-plain edit-launch-plan" type="button">Изм.</button></td></tr>`).join('')}</tbody></table></details>`;
    }).join('');
    wrap.querySelectorAll('.edit-launch-plan').forEach(button=>button.addEventListener('click',()=>openLaunchPlanEditor(button.closest('tr').dataset.launchPlanId)));
    wrap.querySelectorAll('.add-launch-geo').forEach(button=>button.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();openLaunchPlanEditor(null,button.dataset.creativeName);}));
  }
  function openLaunchPlanEditor(id, presetCreativeName=''){
    const existing=id?(state.launchPlans||[]).find(plan=>plan.id===id):null;
    const overlay=document.createElement('div');overlay.className='overlay';
    const modal=document.createElement('div');modal.className='modal';modal.innerHTML=`<h3>${existing?'Изменить план':'План залива'}</h3>`;
    const fields=[
      ['creativeName','Нейм креатива','Например: AVO_UAE_01','text'],
      ['geo','GEO · можно несколько через запятую','Например: EB, EA, ER','text'],
      ['quantity','Количество','Например: 5 кампаний','number'],
      ['campaignSetup','Сетап кампании','Например: CBO / Android / Broad','text'],
      ['budget','Бюджет','Например: $300','text']
    ];
    const inputs={};
    fields.forEach(([key,label,placeholder,type])=>{const field=document.createElement('div');field.className='field';field.innerHTML=`<label>${label}</label>`;const input=document.createElement('input');input.type=type;input.placeholder=placeholder;input.value=existing?(existing[key]||''):(key==='creativeName'?presetCreativeName:'');if(type==='number')input.min='0';if(key==='campaignSetup'){const listId='launchSetupOptions';let list=document.getElementById(listId);if(!list){list=document.createElement('datalist');list.id=listId;document.body.appendChild(list);}const setups=Array.from(new Map((state.launchPlans||[]).map(plan=>(plan.campaignSetup||'').trim()).filter(Boolean).map(setup=>[setup.toLocaleLowerCase(),setup])).values()).sort((a,b)=>a.localeCompare(b));list.innerHTML=setups.map(setup=>`<option value="${escapeHtml(setup)}"></option>`).join('');input.setAttribute('list',listId);field.querySelector('label').textContent='Сетап кампании · выбери сохранённый или введи новый';}field.appendChild(input);modal.appendChild(field);inputs[key]=input;});
    const actions=document.createElement('div');actions.className='modal-actions';
    if(existing){const remove=document.createElement('button');remove.className='btn btn-danger';remove.type='button';remove.textContent='Удалить';remove.addEventListener('click',()=>{state.launchPlans=state.launchPlans.filter(plan=>plan.id!==existing.id);saveState(true);renderLaunchPlanView();document.body.removeChild(overlay);showToast('План удалён');});actions.appendChild(remove);}
    const spacer=document.createElement('div');spacer.className='spacer';actions.appendChild(spacer);
    const cancel=document.createElement('button');cancel.className='btn btn-plain';cancel.type='button';cancel.textContent='Отмена';cancel.addEventListener('click',()=>document.body.removeChild(overlay));actions.appendChild(cancel);
    const save=document.createElement('button');save.className='btn btn-fan';save.type='button';save.textContent='Сохранить';save.addEventListener('click',()=>{if(!inputs.creativeName.value.trim()){showToast('Введите нейм креатива');inputs.creativeName.focus();return;}const payload=Object.fromEntries(Object.entries(inputs).map(([key,input])=>[key,input.value.trim()]));if(existing)Object.assign(existing,payload);else{const geos=payload.geo.split(',').map(geo=>geo.trim()).filter(Boolean);(geos.length?geos:['']).forEach(geo=>state.launchPlans.push({id:uid(),date:launchPlanDate,...payload,geo,createdAt:Date.now()}));}saveState(true);renderLaunchPlanView();document.body.removeChild(overlay);showToast(existing?'План обновлён':'Планы добавлены');});actions.appendChild(save);
    modal.appendChild(actions);mountWorkspaceModal(overlay,modal);document.body.appendChild(overlay);overlay.addEventListener('click',e=>{if(e.target===overlay)document.body.removeChild(overlay)});inputs.creativeName.focus();
  }
  document.getElementById('tasksBoardTabBtn').addEventListener('click',()=>setTasksSection('board'));
  document.getElementById('launchPlanTabBtn').addEventListener('click',()=>setTasksSection('launch'));
  document.getElementById('addLaunchPlanBtn').addEventListener('click',()=>openLaunchPlanEditor());
  document.getElementById('launchPlanPrevBtn').addEventListener('click',()=>shiftLaunchPlanDate(-1));
  document.getElementById('launchPlanNextBtn').addEventListener('click',()=>shiftLaunchPlanDate(1));
  document.getElementById('launchPlanTodayBtn').addEventListener('click',()=>{launchPlanDate=todayStr();renderTasksView();});

  function ensureAtLeastOneLayer(){
    if(state.layers.length === 0){
      const l = { id: uid(), name: 'Слой 1' };
      state.layers.push(l);
    }
    if(!state.currentLayerId || !state.layers.find(l=>l.id===state.currentLayerId)){
      state.currentLayerId = state.layers[0].id;
    }
  }

  // ---------- ENTITY FLATTEN / RECONSTRUCT ----------
  // The UI works with the same nested `state` shape it always has (state.fanpages,
  // state.reports.accs.agents, etc). Underneath, every save/load talks to the server as a flat
  // list of independent {id, type, data} rows — one row per fanpage, per account, per campaign,
  // per day-entry. Saving one thing can never overwrite a DIFFERENT thing anymore.
  function flattenState(){
    const items = [];
    const push = (type, obj, extra) => { items.push({ id: type+':'+obj.id, type, key: obj.id, data: extra ? {...obj, ...extra} : obj }); };

    (state.layers||[]).forEach(x => push('layer', x));
    (state.fanpages||[]).forEach(x => push('fan', x));
    (state.creatives||[]).forEach(x => push('cre', x));
    (state.links||[]).forEach(x => push('link', x));
    (state.fanpageRegistry||[]).forEach(x => push('freg', x));
    (state.notes||[]).forEach(x => push('note', x));
    (state.noteLinks||[]).forEach(x => push('noteLink', x));
    (state.launchPlans||[]).forEach(x => push('launchPlan', x));
    (state.linkBuilders||[]).forEach(x => push('linkBuilder', x));
    (state.creativeTextDocs||[]).forEach(x => push('creativeTextDoc', x));

    const spendRev = (state.reports && state.reports.spendRev) || {};
    Object.keys(spendRev).forEach(monthKey => {
      Object.keys(spendRev[monthKey]||{}).forEach(day => {
        const key = monthKey + '_' + day;
        items.push({ id: 'spendRevDay:'+key, type: 'spendRevDay', key, data: { monthKey, day, ...spendRev[monthKey][day] } });
      });
    });

    const accs = (state.reports && state.reports.accs) || {};
    (accs.agents||[]).forEach(x => push('accagent', x));
    (accs.socs||[]).forEach(x => push('accsoc', x));
    (accs.accounts||[]).forEach(x => push('acc', x));

    const creoDays = (state.reports && state.reports.creoChecker && state.reports.creoChecker.days) || {};
    Object.keys(creoDays).forEach(dayKey => {
      (creoDays[dayKey].geos||[]).forEach(g => push('creogeo', g, { dayKey }));
      (creoDays[dayKey].creatives||[]).forEach(c => push('creocreative', c, { dayKey }));
    });

    const campDays = (state.reports && state.reports.campaign && state.reports.campaign.days) || {};
    Object.keys(campDays).forEach(dayKey => {
      (campDays[dayKey].geos||[]).forEach(g => push('campgeo', g, { dayKey }));
      (campDays[dayKey].campaigns||[]).forEach(c => push('campcampaign', c, { dayKey }));
    });

    ((state.reports && state.reports.geoCipher) || []).forEach(x => push('geocipher', x));
    ((state.reports && state.reports.tasks) || []).forEach(x => push('task', x));

    return items;
  }

  function applyFlatEntities(items){
    const byType = {};
    items.forEach(it => { (byType[it.type] = byType[it.type]||[]).push(it.data); });

    state.layers = byType.layer || [];
    state.fanpages = byType.fan || [];
    state.creatives = byType.cre || [];
    state.links = (byType.link || []).map(l=>{
      if(l.postUrl){ l.postUrls = [l.postUrl]; delete l.postUrl; }
      l.postUrls = normalizePostUrls(l.postUrls);
      if(!l.createdAt) l.createdAt = Date.now();
      return l;
    });
    state.fanpageRegistry = byType.freg || [];
    state.notes = byType.note || [];
    state.noteLinks = byType.noteLink || [];
    state.launchPlans = byType.launchPlan || [];
    state.linkBuilders = byType.linkBuilder || [];
    state.creativeTextDocs = byType.creativeTextDoc || [];

    state.reports = {};
    state.reports.spendRev = {};
    (byType.spendRevDay||[]).forEach(d => {
      if(!state.reports.spendRev[d.monthKey]) state.reports.spendRev[d.monthKey] = {};
      state.reports.spendRev[d.monthKey][d.day] = { spend: d.spend||0, revenue: d.revenue||0 };
    });

    state.reports.accs = {
      agents: byType.accagent || [],
      socs: byType.accsoc || [],
      accounts: byType.acc || []
    };

    state.reports.creoChecker = { days: {} };
    (byType.creogeo||[]).forEach(g => {
      const dayKey = g.dayKey; const gg = {...g}; delete gg.dayKey;
      if(!state.reports.creoChecker.days[dayKey]) state.reports.creoChecker.days[dayKey] = { geos:[], creatives:[] };
      state.reports.creoChecker.days[dayKey].geos.push(gg);
    });
    (byType.creocreative||[]).forEach(c => {
      const dayKey = c.dayKey; const cc = {...c}; delete cc.dayKey;
      if(!state.reports.creoChecker.days[dayKey]) state.reports.creoChecker.days[dayKey] = { geos:[], creatives:[] };
      state.reports.creoChecker.days[dayKey].creatives.push(cc);
    });

    state.reports.campaign = { days: {} };
    (byType.campgeo||[]).forEach(g => {
      const dayKey = g.dayKey; const gg = {...g}; delete gg.dayKey;
      if(!state.reports.campaign.days[dayKey]) state.reports.campaign.days[dayKey] = { geos:[], campaigns:[] };
      state.reports.campaign.days[dayKey].geos.push(gg);
    });
    (byType.campcampaign||[]).forEach(c => {
      const dayKey = c.dayKey; const cc = {...c}; delete cc.dayKey;
      if(!state.reports.campaign.days[dayKey]) state.reports.campaign.days[dayKey] = { geos:[], campaigns:[] };
      state.reports.campaign.days[dayKey].campaigns.push(cc);
    });

    state.reports.geoCipher = byType.geocipher || [];
    state.reports.tasks = byType.task || [];
  }

  function snapshotFlat(items){
    const m = new Map();
    items.forEach(it => m.set(it.id, { type: it.type, key: it.key, json: JSON.stringify(it.data) }));
    return m;
  }
  let lastSavedSnapshot = new Map();

  // one-time migration: read whatever the OLD single-blob version last saved, and turn it into
  // the same flat {id,type,data} shape the new entities API expects
  function migrateLegacyBlob(parsed){
    const items = [];
    const trash = [];
    const push = (type, obj, extra) => { if(obj && obj.id) items.push({ id: obj.id, type, data: extra ? {...obj, ...extra} : obj }); };

    (parsed.layers||[]).forEach(x => push('layer', x));
    let fanpages = parsed.fanpages || [];
    (parsed.creatives||[]).forEach(x => push('cre', x));
    (parsed.links||[]).forEach(l=>{
      if(l.postUrl){ l.postUrls = [l.postUrl]; delete l.postUrl; }
      l.postUrls = normalizePostUrls(l.postUrls);
      if(!l.createdAt) l.createdAt = Date.now();
      push('link', l);
    });

    let fanpageRegistry = Array.isArray(parsed.fanpageRegistry) ? parsed.fanpageRegistry : null;
    if(!fanpageRegistry){
      fanpageRegistry = fanpages
        .filter(f => f.geo || f.gender || (f.status && f.status !== 'inactive') || f.pageUrl)
        .map(f => ({ id: uid(), name: f.name, geo: f.geo||'', gender: f.gender||'', status: f.status||'inactive', pageUrl: f.pageUrl||'', createdAt: Date.now() }));
      fanpages = fanpages.map(f=>{ const c={...f}; delete c.geo; delete c.gender; delete c.status; delete c.pageUrl; return c; });
    }
    fanpages.forEach(x => push('fan', x));
    fanpageRegistry.forEach(x => push('freg', x));

    const reports = parsed.reports || {};
    const spendRev = reports.spendRev || {};
    Object.keys(spendRev).forEach(monthKey => {
      Object.keys(spendRev[monthKey]||{}).forEach(day => {
        items.push({ id: 'spendRevDay:'+monthKey+'_'+day, type: 'spendRevDay', data: { monthKey, day, ...spendRev[monthKey][day] } });
      });
    });

    let accs = reports.accs;
    if(accs && !Array.isArray(accs) && accs.agents){
      (accs.agents||[]).forEach(x => push('accagent', x));
      (accs.socs||[]).forEach(x => push('accsoc', x));
      (accs.accounts||[]).forEach(x => push('acc', x));
    }else if(Array.isArray(accs)){
      // even older flat shape (agent/soc/adsPower/pixel per account) — best-effort migrate
      const bucketDay = todayStr();
      const agentIdByName = new Map(); const socIdByKey = new Map();
      accs.forEach(rec => {
        const agentName = rec.agent || 'Без агента';
        let agentId = agentIdByName.get(agentName);
        if(!agentId){ agentId = uid(); agentIdByName.set(agentName, agentId); items.push({id:agentId, type:'accagent', data:{id:agentId, name:agentName}}); }
        const socKey = agentId+'|'+(rec.soc||'')+'|'+(rec.adsPowerId||'');
        let socId = socIdByKey.get(socKey);
        if(!socId){
          socId = uid(); socIdByKey.set(socKey, socId);
          items.push({id:socId, type:'accsoc', data:{id:socId, agentId, name:rec.soc||'Без soc', adsPowerId:rec.adsPowerId||'', pixel:rec.pixel||''}});
        }
        const accId = rec.id || uid();
        items.push({id:accId, type:'acc', data:{id:accId, socId, accId:rec.accId||'', dateIssued:rec.dateIssued||bucketDay, dateBan:rec.dateBan||'', status:rec.status||'approved', note:rec.note||''}});
      });
    }

    const creo = reports.creoChecker;
    if(creo && creo.days){
      Object.keys(creo.days).forEach(dayKey => {
        (creo.days[dayKey].geos||[]).forEach(g => push('creogeo', g, {dayKey}));
        (creo.days[dayKey].creatives||[]).forEach(c => push('creocreative', c, {dayKey}));
      });
    }

    const camp = reports.campaign;
    if(camp && camp.days){
      Object.keys(camp.days).forEach(dayKey => {
        (camp.days[dayKey].geos||[]).forEach(g => push('campgeo', g, {dayKey}));
        (camp.days[dayKey].campaigns||[]).forEach(c => push('campcampaign', c, {dayKey}));
      });
    }

    (reports.geoCipher||[]).forEach(x => push('geocipher', x));
    (parsed.creativeTextDocs||[]).forEach(x => push('creativeTextDoc', x));

    (parsed.deletedItems||[]).forEach(t => {
      if(t && t.type && t.data && t.data.id){
        trash.push({ id: t.type+':'+t.data.id, type: t.type, data: t.data, label: t.label||'' });
      }
    });

    return { items, trash };
  }

  async function loadState(){
    try{
      let entities = await window.entitiesApi.loadAll();
      // Migration is gated purely by whether the OLD blob still exists on the server — not by
      // whether the new entities table currently looks empty (a transient read glitch there
      // must never be able to trigger a re-migration that resurrects everything ever deleted).
      let legacy = null;
      try{ legacy = await window.entitiesApi.legacyGet(STORAGE_KEY); }catch(e){ /* fine, nothing to migrate */ }
      if(legacy){
        try{
          const migrated = migrateLegacyBlob(JSON.parse(legacy));
          if(migrated.items.length){
            await window.entitiesApi.bulkImport(migrated.items);
            for(const t of migrated.trash){
              try{ await window.entitiesApi.pushTrash(t.id, t.type, t.data, t.label); }catch(e2){ console.error('trash migrate failed', e2); }
            }
            showToast('Старые данные перенесены в новое хранилище');
          }
          // Whether or not there was anything worth migrating, the old blob must never be read
          // again — deleting it now is what actually prevents any future resurrection.
          await window.entitiesApi.legacyDelete(STORAGE_KEY);
          entities = await window.entitiesApi.loadAll();
        }catch(e2){
          console.error('legacy migration failed', e2);
          showErrorBanner('Не удалось перенести старые данные: ' + (e2.message||e2));
        }
      }else if(entities.length === 0){
        // No legacy blob (so this genuinely isn't a migration case) and the table reads empty —
        // could be real (a fresh board) or a transient hiccup from a serverless DB waking up.
        // One quick, harmless re-read to tell the difference before rendering an empty screen.
        await new Promise(r => setTimeout(r, 400));
        try{ entities = await window.entitiesApi.loadAll(); }catch(e3){ /* keep the original (empty) result */ }
      }

      // One-time repair for rows saved under the OLD, buggy composite id scheme (`type:realId`
      // instead of just `realId`) — an earlier version of migration created ids that way, which
      // silently broke deleting anything that came from that migration: the delete call always
      // targeted the plain id, so it never matched the row's actual (prefixed) primary key.
      const needsRepair = entities.filter(e => e.type && typeof e.id === 'string' && e.id.startsWith(e.type + ':'));
      if(needsRepair.length){
        console.log('repairing', needsRepair.length, 'entities with old composite ids');
        for(const e of needsRepair){
          const plainId = e.id.slice(e.type.length + 1);
          try{
            await window.entitiesApi.saveEntity(e.type, plainId, e.data);
            await window.entitiesApi.deleteEntity(e.type, e.id);
          }catch(err){ console.error('repair failed for', e.id, err); }
        }
        try{ entities = await window.entitiesApi.loadAll(); }catch(e4){ /* keep what we have */ }
      }

      applyFlatEntities(entities);
      lastSavedSnapshot = snapshotFlat(flattenState());

      const trashEntries = await window.entitiesApi.loadTrash();
      state.deletedItems = trashEntries.map(t => ({
        id: t.id, type: t.type, data: t.data, label: t.label,
        deletedAt: t.deleted_at ? new Date(t.deleted_at).getTime() : Date.now()
      }));
    }catch(e){
      console.error('load failed', e);
      showErrorBanner('Не удалось загрузить данные: ' + (e.message||e));
    }

    ensureAtLeastOneLayer();
    state.currentLayerId = state.layers[0] ? state.layers[0].id : null;

    loadingBox.style.display='none';
    const keepAccounts=['accounts','launches'].includes(currentView)&&!location.hash.startsWith('#text=');
    hideAllViews();
    const permissions=window.currentUser?.role==='admin'?{}:window.currentUser?.permissions||{};
    creativeTextMode='library';
    if(keepAccounts&&permissions.accs!==false){
      document.getElementById(currentView==='launches'?'tabLaunchesBtn':'tabMonitorBtn').click();
    }else if(permissions.reports!==false&&!location.hash.startsWith('#text=')){
      document.getElementById('tabStatsBtn').click();
    }else if(permissions.creativeTexts!==false){
      currentView='creative-texts';
      setActiveTab('tabCreativeTextsBtn');
      document.getElementById('creativeTextsView').style.display='flex';
    }else if(permissions.creatives!==false){
      switchToLinkBuilderView();
    }else if(permissions.notes!==false){
      switchToNotesView();
    }
    setupTableDelegation();
    setupFanpageTableDelegation();
    setupAccsDelegation();
    setupCreoDelegation();
    setupCampaignDelegation();
    setupGeoCipherDelegation();
    setupTasksDelegation();
    setupReportDelegation();
    applyTransform();
    render();
  }

  let saveTimer = null;
  let pendingSaves = 0;
  let saveInFlight = false;
  let saveAgainNeeded = false;

  async function flushSave(){
    if(saveInFlight){
      saveAgainNeeded = true;
      return;
    }
    saveInFlight = true;

    const current = flattenState();
    const currentMap = new Map(current.map(e => [e.id, e]));
    const toSave = [];
    const toDelete = [];
    currentMap.forEach((entity, id) => {
      const prev = lastSavedSnapshot.get(id);
      const curJson = JSON.stringify(entity.data);
      if(!prev || prev.json !== curJson) toSave.push({...entity, sentJson:curJson});
    });
    lastSavedSnapshot.forEach((prev, id) => {
      if(!currentMap.has(id)) toDelete.push(prev);
    });

    if(toSave.length === 0 && toDelete.length === 0){
      saveInFlight = false;
      if(saveAgainNeeded){ saveAgainNeeded = false; flushSave(); }
      return;
    }

    pendingSaves++;
    updateSaveIndicator();
    try{
      const results = await Promise.allSettled([
        ...toSave.map(e => window.entitiesApi.saveEntity(e.type, e.key, e.data)),
        ...toDelete.map(e => window.entitiesApi.deleteEntity(e.type, e.key))
      ]);
      const failed = results.filter(r => r.status === 'rejected');
      if(failed.length){
        console.error('some saves failed', failed);
        showToast('Не удалось сохранить часть изменений');
        showErrorBanner('Часть изменений не сохранилась: ' + failed.map(f=>f.reason && f.reason.message).join('; ') + '\n\nПовторите действие через пару секунд.');
      }
      // only mark as saved what actually succeeded
      toSave.forEach((e,i) => { if(results[i].status === 'fulfilled') lastSavedSnapshot.set(e.id, { type:e.type, key:e.key, json:e.sentJson }); });
      toDelete.forEach((e,i) => { if(results[toSave.length+i].status === 'fulfilled') lastSavedSnapshot.delete(e.type+':'+e.key); });
    }catch(e){
      console.error('save failed', e);
      showToast('Ошибка сохранения: ' + (e.message||e));
      showErrorBanner('Не удалось сохранить данные: ' + (e.message||e) + '\n\nВаше последнее действие могло не сохраниться.');
    }finally{
      pendingSaves = Math.max(0, pendingSaves - 1);
      updateSaveIndicator();
      saveInFlight = false;
      if(saveAgainNeeded){
        saveAgainNeeded = false;
        flushSave();
      }
    }
  }

  function saveState(immediate){
    clearTimeout(saveTimer);
    saveTimer = null;
    if(immediate){ flushSave(); } else { saveTimer = setTimeout(()=>{ saveTimer = null; flushSave(); }, 350); }
  }


  function updateSaveIndicator(){
    const el = document.getElementById('saveIndicator');
    if(!el) return;
    el.textContent = pendingSaves > 0 ? 'Сохранение…' : 'Сохранено ✓';
    el.style.color = pendingSaves > 0 ? 'var(--amber)' : 'var(--text-dim)';
  }
  window.addEventListener('beforeunload', (e)=>{
    if(pendingSaves > 0 || saveTimer){
      e.preventDefault();
      e.returnValue = '';
    }
  });

  function activeFanpages(){ return state.fanpages; }
  function activeCreatives(){ return state.creatives; }
  function activeLinks(){ return state.links; }

  // ---------- BOARD RENDER ----------
  function ensurePosition(item, index, side){
    if(typeof item.x === 'number' && typeof item.y === 'number') return;
    item.x = side === 'fan' ? 580 : 40;
    item.y = 30 + index * 112;
  }

  function computeCanvasSize(fans, cres){
    let maxX = 1000, maxY = 700;
    [...fans, ...cres].forEach(n=>{
      maxX = Math.max(maxX, (n.x||0) + 420);
      maxY = Math.max(maxY, (n.y||0) + 320);
    });
    return { w: Math.max(3000, maxX), h: Math.max(2000, maxY) };
  }

  function renderBoard(){
    const fans = activeFanpages();
    const cres = activeCreatives();
    fans.forEach((f,i)=>ensurePosition(f,i,'fan'));
    cres.forEach((c,i)=>ensurePosition(c,i,'cre'));

    boardCanvas.querySelectorAll('.note').forEach(n=>n.remove());

    const { w, h } = computeCanvasSize(fans, cres);
    boardCanvas.style.width = w + 'px';
    boardCanvas.style.height = h + 'px';
    svg.setAttribute('width', w);
    svg.setAttribute('height', h);
    svg.style.width = w + 'px';
    svg.style.height = h + 'px';

    fans.forEach((f, idx) => boardCanvas.appendChild(makeNote(f, 'fan', idx)));
    cres.forEach((c, idx) => boardCanvas.appendChild(makeNote(c, 'cre', idx)));

    updateBoardViewportHeight();
    applyTransform();
    drawStrings();
  }

  function makeNote(item, kind, idx){
    const div = document.createElement('div');
    div.className = 'note ' + kind;
    div.style.left = item.x + 'px';
    div.style.top = item.y + 'px';
    div.dataset.id = item.id;
    div.dataset.kind = kind;

    const del = document.createElement('button');
    del.className='del'; del.textContent='×'; del.title='Удалить';
    del.addEventListener('click', safe((e)=>{ e.stopPropagation(); deleteNode(item.id, kind); }));
    div.appendChild(del);

    const edit = document.createElement('button');
    edit.className='del edit-btn'; edit.textContent='✎'; edit.title='Редактировать';
    edit.addEventListener('mousedown', (e)=>e.stopPropagation());
    edit.addEventListener('click', safe((e)=>{ e.stopPropagation(); openNodeEditor(item.id, kind); }));
    div.appendChild(edit);

    const spacer = document.createElement('div');
    spacer.className = 'icon-spacer';
    div.appendChild(spacer);

    const name = document.createElement('div'); name.className='name'; name.textContent = item.name;
    div.appendChild(name);

    const linkCount = activeLinks().filter(l => kind==='fan' ? l.fanpageId===item.id : l.creativeId===item.id).length;
    const sub = document.createElement('div'); sub.className='sub';
    sub.textContent = (kind==='fan' ? 'Фанпейдж' : 'Креатив') + ' · связей: ' + linkCount;
    div.appendChild(sub);

    if(kind === 'cre' && item.description){
      const desc = document.createElement('div');
      desc.className = 'sub';
      desc.style.cssText = 'margin-top:4px; opacity:0.85; overflow:hidden; text-overflow:ellipsis; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical;';
      desc.textContent = '📝 ' + item.description;
      desc.title = item.description;
      div.appendChild(desc);
    }

    const connector = document.createElement('div');
    connector.className='connector';
    div.appendChild(connector);

    div.addEventListener('mousedown', (e)=>{
      if(e.target === connector || e.target === del || e.target === edit) return;
      const c = toCanvasCoords(e.clientX, e.clientY);
      dragging = { id:item.id, kind, offsetX: c.x - item.x, offsetY: c.y - item.y, startClientX: e.clientX, startClientY: e.clientY, moved:false };
      e.preventDefault();
      e.stopPropagation();
    });

    connector.addEventListener('mousedown', (e)=>{
      e.stopPropagation(); e.preventDefault();
      const anchorX = kind === 'fan' ? item.x : item.x + 190;
      const c = toCanvasCoords(e.clientX, e.clientY);
      connecting = {
        fromId: item.id,
        fromKind: kind,
        x1: anchorX, y1: item.y + 37,
        mouseX: c.x, mouseY: c.y
      };
      div.classList.add('linking-src');
    });

    return div;
  }

  // Geometry for a link's curve + matching label position (label sits exactly on the curve at t=0.5).
  // Sibling connections (same fanpage+creative pair) are offset perpendicular to the connection
  // direction — this keeps them visually separated at any angle, not just for near-horizontal lines.
  function computeGeometry(fanNode, creNode, link){
    const baseX1 = fanNode.x, baseY1 = fanNode.y + 37;
    const baseX2 = creNode.x + 190, baseY2 = creNode.y + 37;

    const siblings = activeLinks().filter(l=>l.fanpageId===link.fanpageId && l.creativeId===link.creativeId);
    const idx = Math.max(0, siblings.findIndex(l=>l.id===link.id));
    const count = siblings.length;
    const mid = (count-1)/2;
    const spread = count > 1 ? (idx - mid) : 0; // e.g. count=2 -> -0.5, 0.5 ; count=3 -> -1,0,1

    const dx = baseX2 - baseX1, dy = baseY2 - baseY1;
    const len = Math.sqrt(dx*dx + dy*dy) || 1;
    const px = -dy/len, py = dx/len; // unit vector perpendicular to the connection

    const jitter = ((hashStr(link.id) % 5) - 2) * 3;
    const anchorOffset = spread * 22 + jitter; // shifts BOTH endpoints, so lines stay parallel end-to-end
    const bowOffset = spread * 34;             // extra curve on top of the parallel shift

    const x1 = baseX1 + px*anchorOffset, y1 = baseY1 + py*anchorOffset;
    const x2 = baseX2 + px*anchorOffset, y2 = baseY2 + py*anchorOffset;

    const midX = (x1+x2)/2, midY = (y1+y2)/2;
    const mx = midX + px*bowOffset;
    const my = midY + py*bowOffset + 32; // small constant sag for a hanging-string feel

    // point on the quadratic bezier at t = 0.5
    const labelX = 0.25*x1 + 0.5*mx + 0.25*x2;
    const labelY = 0.25*y1 + 0.5*my + 0.25*y2;

    return { x1, y1, x2, y2, mx, my, labelX, labelY };
  }

  function drawStrings(){
    svg.innerHTML = '';
    const fanMap = {}; activeFanpages().forEach(f=>fanMap[f.id]=f);
    const creMap = {}; activeCreatives().forEach(c=>creMap[c.id]=c);

    activeLinks().forEach(link => {
      const f = fanMap[link.fanpageId], c = creMap[link.creativeId];
      if(!f || !c) return;
      const geo = computeGeometry(f, c, link);

      const path = document.createElementNS('http://www.w3.org/2000/svg','path');
      path.setAttribute('d', `M ${geo.x1} ${geo.y1} Q ${geo.mx} ${geo.my} ${geo.x2} ${geo.y2}`);
      path.setAttribute('stroke', link.postUrls && link.postUrls.length ? 'var(--green)' : 'var(--teal)');
      path.classList.add('signal-line');
      path.style.pointerEvents = 'stroke';
      path.addEventListener('click', ()=>openLinkModal(link));
      svg.appendChild(path);

      if(link.geo){
        const text = link.geo;
        const w = Math.max(26, text.length * 6.4 + 12);
        const rect = document.createElementNS('http://www.w3.org/2000/svg','rect');
        rect.setAttribute('x', geo.labelX - w/2);
        rect.setAttribute('y', geo.labelY - 12);
        rect.setAttribute('width', w);
        rect.setAttribute('height', 16);
        rect.setAttribute('rx', 4);
        rect.classList.add('link-label-bg');
        svg.appendChild(rect);

        const label = document.createElementNS('http://www.w3.org/2000/svg','text');
        label.setAttribute('x', geo.labelX);
        label.setAttribute('y', geo.labelY - 1);
        label.setAttribute('text-anchor','middle');
        label.classList.add('link-label-text');
        label.style.pointerEvents='none';
        label.textContent = text;
        svg.appendChild(label);
      }
    });

    if(connecting){
      const path = document.createElementNS('http://www.w3.org/2000/svg','path');
      path.setAttribute('d', `M ${connecting.x1} ${connecting.y1} Q ${(connecting.x1+connecting.mouseX)/2} ${(connecting.y1+connecting.mouseY)/2+55} ${connecting.mouseX} ${connecting.mouseY}`);
      path.classList.add('signal-line-preview');
      svg.appendChild(path);
    }
  }

  document.addEventListener('mousemove', (e)=>{
    if(dragging){
      const item = (dragging.kind==='fan' ? state.fanpages : state.creatives).find(i=>i.id===dragging.id);
      if(!item) return;
      const c = toCanvasCoords(e.clientX, e.clientY);
      item.x = c.x - dragging.offsetX;
      item.y = c.y - dragging.offsetY;
      const el = boardCanvas.querySelector(`.note[data-id="${item.id}"][data-kind="${dragging.kind}"]`);
      if(el){ el.style.left = item.x+'px'; el.style.top = item.y+'px'; }
      const { w, h } = computeCanvasSize(activeFanpages(), activeCreatives());
      boardCanvas.style.width = w + 'px'; boardCanvas.style.height = h + 'px';
      svg.setAttribute('width', w); svg.setAttribute('height', h);
      svg.style.width = w + 'px'; svg.style.height = h + 'px';
      drawStrings();
    }
    if(connecting){
      const c = toCanvasCoords(e.clientX, e.clientY);
      connecting.mouseX = c.x;
      connecting.mouseY = c.y;
      drawStrings();
    }
  });

  document.addEventListener('mouseup', (e)=>{
    if(dragging){
      const moved = Math.abs(e.clientX - dragging.startClientX) > 5 || Math.abs(e.clientY - dragging.startClientY) > 5;
      if(!moved){
        openNodeEditor(dragging.id, dragging.kind);
      }
      // note: pure repositioning is NOT saved by itself anymore — only actual creates/edits/
      // deletes trigger a save. A dragged position still gets written the next time any real
      // edit happens (the whole board state is serialized together), just not on every nudge.
      dragging = null;
    }
    if(connecting){
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const wantKind = connecting.fromKind === 'fan' ? 'cre' : 'fan';
      const noteEl = el ? el.closest('.note.' + wantKind) : null;
      boardCanvas.querySelectorAll('.linking-src').forEach(n=>n.classList.remove('linking-src'));
      if(noteEl){
        const targetId = noteEl.dataset.id;
        const fanpageId = connecting.fromKind === 'fan' ? connecting.fromId : targetId;
        const creativeId = connecting.fromKind === 'fan' ? targetId : connecting.fromId;
        openLinkModal(null, fanpageId, creativeId);
      }
      connecting = null;
      drawStrings();
    }
  });

  const MAX_TRASH = 50;
  function pushToTrash(type, data, label){
    if(!Array.isArray(state.deletedItems)) state.deletedItems = [];
    const cleanData = JSON.parse(JSON.stringify(data));
    const trashId = type + ':' + cleanData.id;
    state.deletedItems.unshift({ id: trashId, type, data: cleanData, label, deletedAt: Date.now() });
    if(state.deletedItems.length > MAX_TRASH) state.deletedItems.length = MAX_TRASH;
    // Explicit and immediate: fire the trash write AND the actual deletion of the row right now,
    // rather than leaving the deletion to be inferred later by diffing state against a snapshot.
    // This removes any dependency on save timing/coalescing ever "noticing" the item is gone.
    window.entitiesApi.pushTrash(trashId, type, cleanData, label).catch(e=>{
      console.error('trash push failed', e);
      showErrorBanner('Не удалось сохранить в историю удалений: ' + (e.message||e));
    });
    window.entitiesApi.deleteEntity(type, cleanData.id).then(()=>{
      // now that the server confirms it's gone, stop tracking it so a later save doesn't
      // accidentally try to re-create it from a stale snapshot comparison
      lastSavedSnapshot.delete(trashId);
      showToast('Удалено: ' + (label || type));
    }).catch(e=>{
      console.error('immediate delete failed', e);
      showErrorBanner('Не удалось удалить с сервера: ' + (e.message||e) + '\n\nПопробуйте удалить ещё раз.');
    });
  }

  function deleteNode(id, kind){
    const item = (kind==='fan'?state.fanpages:state.creatives).find(i=>i.id===id);
    if(!item) return;
    const linkedCount = state.links.filter(l => kind==='fan'? l.fanpageId===id : l.creativeId===id).length;
    const msg = linkedCount>0
      ? `Удалить "${item.name}"? Также будет удалено связей: ${linkedCount}.`
      : `Удалить "${item.name}"?`;
    if(!confirm(msg)) return;

    const fanMap = {}; state.fanpages.forEach(f=>fanMap[f.id]=f);
    const creMap = {}; state.creatives.forEach(c=>creMap[c.id]=c);
    const cascaded = state.links.filter(l => kind==='fan'? l.fanpageId===id : l.creativeId===id);
    cascaded.forEach(l=>{
      const fn = fanMap[l.fanpageId] ? fanMap[l.fanpageId].name : '?';
      const cn = creMap[l.creativeId] ? creMap[l.creativeId].name : '?';
      pushToTrash('link', l, fn + ' → ' + cn);
    });
    pushToTrash(kind, item, item.name);

    if(kind==='fan'){
      state.fanpages = state.fanpages.filter(i=>i.id!==id);
      state.links = state.links.filter(l=>l.fanpageId!==id);
    }else{
      state.creatives = state.creatives.filter(i=>i.id!==id);
      state.links = state.links.filter(l=>l.creativeId!==id);
    }
    saveState(true);
    render();
  }

  function restoreTrashItem(trashId){
    const entry = (state.deletedItems||[]).find(t=>t.id===trashId);
    if(!entry) return;
    if(entry.type === 'link'){
      const fanExists = state.fanpages.some(f=>f.id===entry.data.fanpageId);
      const creExists = state.creatives.some(c=>c.id===entry.data.creativeId);
      if(!fanExists || !creExists){
        showToast('Сначала восстановите фанпейдж и креатив для этой связи');
        return;
      }
      state.links.push(entry.data);
    }else if(entry.type === 'fan' || entry.type === 'cre'){
      if(!state.layers.some(l=>l.id===entry.data.layerId)){
        entry.data.layerId = state.currentLayerId;
      }
      (entry.type==='fan' ? state.fanpages : state.creatives).push(entry.data);
    }else if(entry.type === 'freg'){
      state.fanpageRegistry.push(entry.data);
    }else if(entry.type === 'accagent'){
      ensureReportsShape();
      state.reports.accs.agents.push(entry.data);
    }else if(entry.type === 'accsoc'){
      ensureReportsShape();
      if(!state.reports.accs.agents.some(a=>a.id===entry.data.agentId)){
        showToast('Сначала восстановите агента для этого soc');
        return;
      }
      state.reports.accs.socs.push(entry.data);
    }else if(entry.type === 'acc'){
      ensureReportsShape();
      if(!state.reports.accs.socs.some(s=>s.id===entry.data.socId)){
        showToast('Сначала восстановите soc для этого аккаунта');
        return;
      }
      state.reports.accs.accounts.push(entry.data);
    }else if(entry.type === 'creogeo'){
      ensureReportsShape();
      const dayKey = entry.data._creoDay || todayStr();
      const day = ensureCreoDay(dayKey);
      day.geos.push(entry.data);
    }else if(entry.type === 'creocreative'){
      ensureReportsShape();
      const dayKey = entry.data._creoDay || todayStr();
      const day = ensureCreoDay(dayKey);
      if(!day.geos.some(g=>g.id===entry.data.geoId)){
        showToast('Сначала восстановите гео для этого креатива (за ' + fmtDM(dayKey) + ')');
        return;
      }
      day.creatives.push(entry.data);
    }else if(entry.type === 'campgeo'){
      ensureReportsShape();
      const dayKey = entry.data._campDay || todayStr();
      const day = ensureCampDay(dayKey);
      day.geos.push(entry.data);
    }else if(entry.type === 'campcampaign'){
      ensureReportsShape();
      const dayKey = entry.data._campDay || todayStr();
      const day = ensureCampDay(dayKey);
      if(!day.geos.some(g=>g.id===entry.data.geoId)){
        showToast('Сначала восстановите гео для этой кампании (за ' + fmtDM(dayKey) + ')');
        return;
      }
      day.campaigns.push(entry.data);
    }else if(entry.type === 'geocipher'){
      ensureReportsShape();
      state.reports.geoCipher.push(entry.data);
    }else if(entry.type === 'task'){
      ensureReportsShape();
      state.reports.tasks.push(entry.data);
    }
    state.deletedItems = state.deletedItems.filter(t=>t.id!==trashId);
    lastSavedSnapshot.set(trashId, { type: entry.type, key: entry.data.id, json: JSON.stringify(entry.data) });
    window.entitiesApi.restoreTrash(trashId).catch(e=>{
      console.error('restore failed', e);
      showErrorBanner('Не удалось восстановить на сервере: ' + (e.message||e));
    });
    saveState(true);
    render();
    showToast('Восстановлено');
  }

  // ---------- ADD NODE MODAL ----------
  function openNodeEditor(id, kind){
    const arr = kind === 'fan' ? state.fanpages : state.creatives;
    const item = arr.find(i => i.id === id);
    if(!item) return;

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>${kind==='fan' ? 'Фанпейдж' : 'Нейминг креатива'}</h3>`;

    const nameField = document.createElement('div'); nameField.className='field';
    nameField.innerHTML = `<label>Название</label>`;
    const nameInput = document.createElement('input');
    nameInput.value = item.name;
    nameField.appendChild(nameInput);
    modal.appendChild(nameField);

    let descInput = null;
    if(kind === 'cre'){
      const descField = document.createElement('div'); descField.className='field';
      descField.innerHTML = `<label>Описание</label>`;
      descInput = document.createElement('textarea');
      descInput.rows = 3;
      descInput.placeholder = 'Заметки по креативу, суть, для чего он...';
      descInput.style.cssText = 'padding:9px 10px; border:1px solid var(--border); border-radius:6px; font-size:14px; background:var(--panel-2); color:var(--text); font-family:inherit; resize:vertical;';
      descInput.value = item.description || '';
      descField.appendChild(descInput);
      modal.appendChild(descField);
    }

    const actions = document.createElement('div'); actions.className='modal-actions';
    const delBtn = document.createElement('button');
    delBtn.className='btn btn-danger'; delBtn.textContent='Удалить'; delBtn.type='button';
    delBtn.addEventListener('click', safe(()=>{
      document.body.removeChild(overlay);
      deleteNode(id, kind);
    }));
    actions.appendChild(delBtn);
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      if(!nameInput.value.trim()){ showToast('Введите название'); return; }
      item.name = nameInput.value.trim();
      if(kind === 'cre'){ item.description = descInput.value.trim(); }
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    nameInput.focus();
  }

  function addRegistryPrompt(){
    showSimpleModal({
      title: 'Новый фанпейдж (реестр)',
      label: 'Название фанпейджа',
      placeholder: 'Введите название',
      onSubmit: (val) => {
        state.fanpageRegistry.push({ id: uid(), name: val.trim(), status: 'inactive', geo:'', gender:'', pageUrl:'', createdAt: Date.now() });
        saveState(true);
        render();
      }
    });
  }

  function openBulkAddFanpages(){
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>Добавить фанпейджи списком</h3><p class="muted" style="font-size:12.5px;margin-top:-8px;">По одному названию на строку. Можно вставить сразу хоть сотню.</p>`;

    const field = document.createElement('div'); field.className = 'field';
    field.innerHTML = `<label>Названия (каждое с новой строки)</label>`;
    const textarea = document.createElement('textarea');
    textarea.rows = 10;
    textarea.placeholder = 'Например:\nАккаунт 1\nАккаунт 2\nАккаунт 3\n...';
    textarea.style.cssText = 'padding:9px 10px; border:1px solid var(--border); border-radius:6px; font-size:14px; background:var(--panel-2); color:var(--text); font-family:inherit; resize:vertical;';
    field.appendChild(textarea);
    modal.appendChild(field);

    const actions = document.createElement('div'); actions.className = 'modal-actions';
    const spacer = document.createElement('div'); spacer.className = 'spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const addBtn = document.createElement('button'); addBtn.className='btn btn-fan'; addBtn.textContent='Добавить все'; addBtn.type='button';
    addBtn.addEventListener('click', safe(()=>{
      const names = textarea.value.split('\n').map(s=>s.trim()).filter(Boolean);
      if(names.length === 0){ showToast('Список пуст'); return; }
      names.forEach(name => {
        state.fanpageRegistry.push({ id: uid(), name, status: 'inactive', geo:'', gender:'', pageUrl:'', createdAt: Date.now() });
      });
      saveState(true);
      render();
      document.body.removeChild(overlay);
      showToast(`Добавлено фанпейджей: ${names.length}`);
    }));
    actions.appendChild(addBtn);
    modal.appendChild(actions);

    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    textarea.focus();
  }

  function addNodePrompt(kind, pos){
    const label = kind==='fan' ? 'Название фанпейджа' : 'Нейминг креатива';
    showSimpleModal({
      title: kind==='fan' ? 'Новый фанпейдж' : 'Новый нейминг креатива',
      label, placeholder:'Введите название',
      onSubmit: (val) => {
        const arr = kind==='fan' ? state.fanpages : state.creatives;
        const item = { id: uid(), name: val.trim(), layerId: state.currentLayerId };
        if(pos){
          item.x = Math.round(pos.x - 95);
          item.y = Math.round(pos.y - 37);
        }
        arr.push(item);
        saveState(true);
        render();
      }
    });
  }

  // ---------- RIGHT-CLICK CONTEXT MENU ----------
  let ctxKeyHandler = null;
  function removeContextMenu(){
    const m = document.getElementById('ctxMenu');
    if(m) m.remove();
    if(ctxKeyHandler){ document.removeEventListener('keydown', ctxKeyHandler); ctxKeyHandler = null; }
  }
  function showContextMenu(clientX, clientY, canvasPos){
    removeContextMenu();
    const menu = document.createElement('div');
    menu.id = 'ctxMenu';
    menu.className = 'ctx-menu';
    document.body.appendChild(menu);

    const fanBtn = document.createElement('button');
    fanBtn.className = 'ctx-item'; fanBtn.textContent = '+ Фанпейдж здесь';
    fanBtn.addEventListener('click', ()=>{ removeContextMenu(); addNodePrompt('fan', canvasPos); });
    menu.appendChild(fanBtn);

    const creBtn = document.createElement('button');
    creBtn.className = 'ctx-item cre-item'; creBtn.textContent = '+ Нейминг креатива здесь';
    creBtn.addEventListener('click', ()=>{ removeContextMenu(); addNodePrompt('cre', canvasPos); });
    menu.appendChild(creBtn);

    // position, then clamp so it stays on screen
    menu.style.left = clientX + 'px';
    menu.style.top = clientY + 'px';
    const rect = menu.getBoundingClientRect();
    if(rect.right > window.innerWidth) menu.style.left = Math.max(4, window.innerWidth - rect.width - 8) + 'px';
    if(rect.bottom > window.innerHeight) menu.style.top = Math.max(4, window.innerHeight - rect.height - 8) + 'px';

    // close on a subsequent left click, or Escape — NOT on 'contextmenu', since that would
    // immediately kill the very next right-click used to reopen the menu
    setTimeout(()=>{
      document.addEventListener('click', removeContextMenu, { once:true });
      ctxKeyHandler = (e)=>{ if(e.key === 'Escape') removeContextMenu(); };
      document.addEventListener('keydown', ctxKeyHandler);
    }, 0);
  }

  boardView.addEventListener('contextmenu', safe((e)=>{
    if(e.target.closest('.note')){ removeContextMenu(); return; }
    e.preventDefault();
    const canvasPos = toCanvasCoords(e.clientX, e.clientY);
    showContextMenu(e.clientX, e.clientY, canvasPos);
  }));
  // right-clicking anywhere outside the board should also tidy up a stray open menu
  document.addEventListener('contextmenu', (e)=>{
    if(!boardView.contains(e.target)) removeContextMenu();
  });

  function showSimpleModal({title, label, placeholder, onSubmit}){
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>${escapeHtml(title)}</h3>`;
    const wrap = document.createElement('div'); wrap.className='field';
    const lab = document.createElement('label'); lab.textContent = label;
    const inp = document.createElement('input'); inp.placeholder = placeholder || '';
    wrap.appendChild(lab); wrap.appendChild(inp);
    modal.appendChild(wrap);

    const actions = document.createElement('div'); actions.className='modal-actions';
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      if(!inp.value.trim()){ showToast('Введите название'); return; }
      onSubmit(inp.value);
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    inp.addEventListener('keydown', (e)=>{ if(e.key==='Enter') saveBtn.click(); });
    inp.focus();
  }

  // ---------- LAYER MANAGER ----------
  function timeAgo(ts){
    const diff = Math.max(0, Date.now() - ts);
    const min = Math.floor(diff/60000);
    if(min < 1) return 'только что';
    if(min < 60) return min + ' мин назад';
    const hr = Math.floor(min/60);
    if(hr < 24) return hr + ' ч назад';
    const days = Math.floor(hr/24);
    return days + ' дн назад';
  }

  function fmtBytes(n){
    if(n < 1024) return n + ' Б';
    return Math.round(n/1024) + ' КБ';
  }

  const BACKUPS_PASSWORD = '7897';
  function askBackupsPassword(onSuccess){
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.style.maxWidth = '320px';
    modal.innerHTML = `<h3>Бэкапы защищены паролем</h3>`;
    const field = document.createElement('div'); field.className = 'field';
    field.innerHTML = `<label>Пароль</label>`;
    const input = document.createElement('input');
    input.type = 'password';
    input.placeholder = '••••';
    field.appendChild(input);
    modal.appendChild(field);

    const actions = document.createElement('div'); actions.className = 'modal-actions';
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', ()=>document.body.removeChild(overlay));
    actions.appendChild(cancelBtn);
    const okBtn = document.createElement('button'); okBtn.className='btn btn-fan'; okBtn.textContent='Войти'; okBtn.type='button';
    const trySubmit = ()=>{
      if(input.value === BACKUPS_PASSWORD){
        document.body.removeChild(overlay);
        onSuccess();
      }else{
        showToast('Неверный пароль');
        input.value = '';
        input.focus();
      }
    };
    okBtn.addEventListener('click', trySubmit);
    input.addEventListener('keydown', (e)=>{ if(e.key === 'Enter') trySubmit(); });
    actions.appendChild(okBtn);
    modal.appendChild(actions);

    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    input.focus();
  }

  async function openBackupsManager(){
    try{
      showToast('Готовлю файл…');
      const [entities, trash] = await Promise.all([
        window.entitiesApi.loadAll(),
        window.entitiesApi.loadTrash()
      ]);
      const snapshot = {
        exportedAt: new Date().toISOString(),
        entities,
        trash
      };
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const stamp = new Date().toISOString().slice(0,19).replace(/[:T]/g,'-');
      a.download = 'minon-backup-' + stamp + '.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      showToast('Файл скачан');
    }catch(e){
      console.error(e);
      showErrorBanner('Не удалось выгрузить бэкап: ' + (e.message||e));
    }
  }

  function openTrashManager(){
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>История удалений</h3><p class="muted" style="font-size:12.5px;margin-top:-8px;">Последние ${MAX_TRASH} удалённых фанпейджей, креативов и связей — можно вернуть.</p>`;

    const list = document.createElement('div');
    modal.appendChild(list);

    function renderList(){
      list.innerHTML = '';
      const items = state.deletedItems || [];
      if(items.length === 0){
        const empty = document.createElement('div');
        empty.className = 'muted'; empty.style.cssText='font-size:13px; padding:10px 0;';
        empty.textContent = 'Пока ничего не удалялось.';
        list.appendChild(empty);
        return;
      }
      items.forEach(entry => {
        const row = document.createElement('div'); row.className='layer-row';
        const typeLabel = entry.type === 'fan' ? 'Фанпейдж (доска)' : entry.type === 'cre' ? 'Креатив' : entry.type === 'freg' ? 'Фанпейдж (реестр)'
          : entry.type === 'acc' ? 'Аккаунт (Accs)' : entry.type === 'accsoc' ? 'Soc (Accs)' : entry.type === 'accagent' ? 'Агент (Accs)'
          : entry.type === 'creogeo' ? 'Гео (CreoChecker)' : entry.type === 'creocreative' ? 'Креатив (CreoChecker)'
          : entry.type === 'campgeo' ? 'Гео (Campaign)' : entry.type === 'campcampaign' ? 'Кампания (Campaign)'
          : entry.type === 'geocipher' ? 'GEO (Шифр)' : entry.type === 'task' ? 'Задача' : 'Связь';
        const info = document.createElement('div');
        info.style.cssText = 'flex:1; font-size:13px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;';
        info.innerHTML = `<span class="muted" style="font-size:11px;">${typeLabel} · ${timeAgo(entry.deletedAt)}</span><br>${escapeHtml(entry.label||'—')}`;
        row.appendChild(info);
        const restoreBtn = document.createElement('button');
        restoreBtn.textContent = '↺'; restoreBtn.title = 'Восстановить';
        restoreBtn.style.cssText = 'width:28px; height:28px; border-radius:6px; border:1px solid var(--border); background:var(--panel-2); color:var(--green); cursor:pointer; font-size:15px;';
        restoreBtn.addEventListener('click', safe(()=>{
          restoreTrashItem(entry.id);
          renderList();
        }));
        row.appendChild(restoreBtn);
        list.appendChild(row);
      });
    }
    renderList();

    const actions = document.createElement('div'); actions.className='modal-actions';
    if((state.deletedItems||[]).length){
      const clearBtn = document.createElement('button');
      clearBtn.className='btn btn-danger'; clearBtn.textContent='Очистить историю'; clearBtn.type='button';
      clearBtn.addEventListener('click', safe(()=>{
        if(!confirm('Очистить всю историю удалений? Восстановить будет уже нельзя.')) return;
        state.deletedItems = [];
        saveState(true);
        renderList();
      }));
      actions.appendChild(clearBtn);
    }
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const closeBtn = document.createElement('button'); closeBtn.className='btn btn-plain'; closeBtn.textContent='Готово'; closeBtn.type='button';
    closeBtn.addEventListener('click', ()=>document.body.removeChild(overlay));
    actions.appendChild(closeBtn);
    modal.appendChild(actions);

    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
  }

  // ---------- LINK MODAL (geo + up to 4 post urls) ----------
  function openLinkModal(existingLink, fanpageId, creativeId){
    const isEdit = !!existingLink;
    const fan = state.fanpages.find(f=>f.id === (isEdit?existingLink.fanpageId:fanpageId));
    const cre = state.creatives.find(c=>c.id === (isEdit?existingLink.creativeId:creativeId));

    let urls = isEdit
      ? (existingLink.postUrls.length ? existingLink.postUrls.map(u=>({...u})) : [{naming:'', url:''}])
      : [{naming:'', url:''}];

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>${isEdit?'Связь: ':'Новая связь: '}${escapeHtml(fan?fan.name:'?')} → ${escapeHtml(cre?cre.name:'?')}</h3>`;

    const geoField = document.createElement('div'); geoField.className='field';
    geoField.innerHTML = `<label>Гео</label>`;
    const geoInput = document.createElement('input');
    geoInput.placeholder = 'например, US, DE, PL';
    geoInput.value = isEdit ? (existingLink.geo||'') : '';
    geoField.appendChild(geoInput);
    modal.appendChild(geoField);

    const urlsField = document.createElement('div'); urlsField.className='field';
    urlsField.innerHTML = `<label>Ссылки на посты (до ${MAX_URLS})</label>`;
    const urlsList = document.createElement('div');
    urlsList.style.display='flex'; urlsList.style.flexDirection='column'; urlsList.style.gap='8px';
    urlsField.appendChild(urlsList);
    const addUrlBtn = document.createElement('button');
    addUrlBtn.className='add-url-btn'; addUrlBtn.textContent='+ Добавить ссылку';
    addUrlBtn.type='button';
    urlsField.appendChild(addUrlBtn);
    modal.appendChild(urlsField);

    function renderUrlRows(){
      urlsList.innerHTML = '';
      urls.forEach((val, i) => {
        const group = document.createElement('div');
        group.style.cssText = 'border:1px solid var(--border); border-radius:8px; padding:8px; display:flex; flex-direction:column; gap:6px;';

        const topRow = document.createElement('div'); topRow.className='url-row';
        const namingInp = document.createElement('input');
        namingInp.placeholder = `Нейминг для залива ${i+1}`;
        namingInp.value = val.naming || '';
        namingInp.addEventListener('input', ()=>{ urls[i].naming = namingInp.value; });
        topRow.appendChild(namingInp);
        if(urls.length > 1){
          const rm = document.createElement('button');
          rm.className='url-remove'; rm.textContent='×'; rm.type='button'; rm.title='Удалить эту ссылку';
          rm.addEventListener('click', ()=>{ urls.splice(i,1); renderUrlRows(); });
          topRow.appendChild(rm);
        }
        group.appendChild(topRow);

        const urlInp = document.createElement('input');
        urlInp.placeholder = `Ссылка на пост ${i+1}`;
        urlInp.value = val.url || '';
        urlInp.addEventListener('input', ()=>{ urls[i].url = urlInp.value; });
        group.appendChild(urlInp);

        urlsList.appendChild(group);
      });
      addUrlBtn.disabled = urls.length >= MAX_URLS;
    }
    addUrlBtn.addEventListener('click', ()=>{
      if(urls.length < MAX_URLS){ urls.push({naming:'', url:''}); renderUrlRows(); }
    });
    renderUrlRows();

    const actions = document.createElement('div'); actions.className='modal-actions';
    if(isEdit){
      const delBtn = document.createElement('button');
      delBtn.className='btn btn-danger'; delBtn.textContent='Удалить связь'; delBtn.type='button';
      delBtn.addEventListener('click', safe(()=>{
        if(confirm('Удалить эту связь?')){
          pushToTrash('link', existingLink, (fan?fan.name:'?') + ' → ' + (cre?cre.name:'?'));
          state.links = state.links.filter(l=>l.id!==existingLink.id);
          saveState(true);
          render();
          document.body.removeChild(overlay);
        }
      }));
      actions.appendChild(delBtn);
    }
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      const cleanUrls = urls
        .map(u => ({ naming: (u.naming||'').trim(), url: (u.url||'').trim() }))
        .filter(u => u.url)
        .slice(0, MAX_URLS);
      const geo = geoInput.value.trim();
      if(isEdit){
        existingLink.geo = geo;
        existingLink.postUrls = cleanUrls;
      }else{
        state.links.push({ id: uid(), fanpageId, creativeId, geo, postUrls: cleanUrls, layerId: state.currentLayerId, createdAt: Date.now() });
      }
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    geoInput.focus();
  }

  // ---------- TABLE RENDER ----------
  function populateFilterOptions(){
    const fFan = document.getElementById('fFan');
    const fCre = document.getElementById('fCre');
    const fGeo = document.getElementById('fGeo');
    const curFan = fFan.value, curCre = fCre.value, curGeo = fGeo.value;

    const scopeLinks = state.links;

    const fanMap = {}; state.fanpages.forEach(f=>fanMap[f.id]=f);
    const creMap = {}; state.creatives.forEach(c=>creMap[c.id]=c);

    // only offer fanpages/creatives that are actually referenced by a real link — anything
    // that's been deleted from the board (or is an orphaned leftover) won't show up as a filter
    const fanOptions = Array.from(new Set(scopeLinks.map(l=>l.fanpageId)))
      .filter(id => fanMap[id])
      .map(id => ({ id, name: fanMap[id].name }))
      .sort((a,b) => a.name.localeCompare(b.name));
    const creOptions = Array.from(new Set(scopeLinks.map(l=>l.creativeId)))
      .filter(id => creMap[id])
      .map(id => ({ id, name: creMap[id].name }))
      .sort((a,b) => a.name.localeCompare(b.name));

    fFan.innerHTML = '<option value="">Все фанпейджи</option>' +
      fanOptions.map(f=>`<option value="${f.id}">${escapeHtml(f.name)}</option>`).join('');
    fCre.innerHTML = '<option value="">Все креативы</option>' +
      creOptions.map(c=>`<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('');

    const geos = Array.from(new Set(scopeLinks.map(l=>l.geo).filter(Boolean))).sort();
    fGeo.innerHTML = '<option value="">Все гео</option>' +
      geos.map(g=>`<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join('');

    fFan.value = curFan; fCre.value = curCre; fGeo.value = curGeo;
  }

  function copyToClipboard(text){
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).then(
        ()=>showToast('Скопировано'),
        ()=>fallbackCopy(text)
      );
    }else{
      fallbackCopy(text);
    }
  }
  function fallbackCopy(text){
    try{
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showToast('Скопировано');
    }catch(e){
      showToast('Не удалось скопировать: ' + e.message);
    }
  }

  function setupTableDelegation(){
    tableWrap.addEventListener('click', (e)=>{
      const copyBtn = e.target.closest('.link-copy-btn');
      const copyBadge = e.target.closest('.link-copy-badge');
      const copyNamingBtn = e.target.closest('.link-copy-naming-btn');
      const openBtn = e.target.closest('.link-open-btn');
      if(copyBtn){ copyToClipboard(copyBtn.dataset.url); return; }
      if(copyBadge){ copyToClipboard(copyBadge.dataset.naming); return; }
      if(copyNamingBtn){ copyToClipboard(copyNamingBtn.dataset.naming); return; }
      if(openBtn){ window.open(openBtn.dataset.url, '_blank', 'noopener'); return; }

      const editBtn = e.target.closest('.edit-link');
      const delBtn = e.target.closest('.del-link');
      if(!editBtn && !delBtn) return;
      const tr = e.target.closest('tr');
      if(!tr) return;
      const id = tr.dataset.linkId;
      const link = state.links.find(l=>l.id===id);
      if(!link) return;
      if(editBtn){
        openLinkModal(link);
      }else if(delBtn){
        if(confirm('Удалить эту связь?')){
          const fan = state.fanpages.find(f=>f.id===link.fanpageId);
          const cre = state.creatives.find(c=>c.id===link.creativeId);
          pushToTrash('link', link, (fan?fan.name:'?') + ' → ' + (cre?cre.name:'?'));
          state.links = state.links.filter(l=>l.id!==id);
          saveState(true);
          render();
        }
      }
    });
  }

  function deleteRegistryEntry(id){
    const item = state.fanpageRegistry.find(f=>f.id===id);
    if(!item) return;
    if(!confirm(`Удалить запись "${item.name}" из реестра фанпейджей? На доску это не повлияет.`)) return;
    pushToTrash('freg', item, item.name);
    state.fanpageRegistry = state.fanpageRegistry.filter(f=>f.id!==id);
    saveState(true);
    render();
  }

  function openRegistryEditor(id){
    const item = state.fanpageRegistry.find(f=>f.id===id);
    if(!item) return;

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>Фанпейдж (реестр)</h3>`;

    const nameField = document.createElement('div'); nameField.className='field';
    nameField.innerHTML = `<label>Название</label>`;
    const nameInput = document.createElement('input');
    nameInput.value = item.name;
    nameField.appendChild(nameInput);
    modal.appendChild(nameField);

    const geoField = document.createElement('div'); geoField.className='field';
    geoField.innerHTML = `<label>Гео (где находится аккаунт)</label>`;
    const geoInput = document.createElement('input');
    geoInput.placeholder = 'например, US, DE, PL';
    geoInput.value = item.geo || '';
    geoField.appendChild(geoInput);
    modal.appendChild(geoField);

    const genderField = document.createElement('div'); genderField.className='field';
    genderField.innerHTML = `<label>Пол аккаунта</label>`;
    const genderSelect = document.createElement('select');
    genderSelect.innerHTML = `
      <option value="">Не указано</option>
      <option value="M">Мужчина (М)</option>
      <option value="F">Женщина (Ж)</option>
    `;
    genderSelect.value = item.gender || '';
    genderField.appendChild(genderSelect);
    modal.appendChild(genderField);

    const statusField = document.createElement('div'); statusField.className='field';
    statusField.innerHTML = `<label>Статус</label>`;
    const statusSelect = document.createElement('select');
    statusSelect.innerHTML = `
      <option value="active">Используется</option>
      <option value="inactive">Не используется</option>
    `;
    statusSelect.value = item.status === 'active' ? 'active' : 'inactive';
    statusField.appendChild(statusSelect);
    modal.appendChild(statusField);

    const urlField = document.createElement('div'); urlField.className='field';
    urlField.innerHTML = `<label>Ссылка на фанпейдж</label>`;
    const urlInput = document.createElement('input');
    urlInput.placeholder = 'https://facebook.com/...';
    urlInput.value = item.pageUrl || '';
    urlField.appendChild(urlInput);
    modal.appendChild(urlField);

    const actions = document.createElement('div'); actions.className='modal-actions';
    const delBtn = document.createElement('button');
    delBtn.className='btn btn-danger'; delBtn.textContent='Удалить'; delBtn.type='button';
    delBtn.addEventListener('click', safe(()=>{
      document.body.removeChild(overlay);
      deleteRegistryEntry(id);
    }));
    actions.appendChild(delBtn);
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      if(!nameInput.value.trim()){ showToast('Введите название'); return; }
      item.name = nameInput.value.trim();
      item.geo = geoInput.value.trim();
      item.gender = genderSelect.value;
      item.status = statusSelect.value;
      item.pageUrl = urlInput.value.trim();
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    nameInput.focus();
  }

  function setupFanpageTableDelegation(){
    const wrap = document.getElementById('fanpageTableWrap');
    wrap.addEventListener('click', safe((e)=>{
      const copyBtn = e.target.closest('.link-copy-btn');
      const openBtn = e.target.closest('.link-open-btn');
      if(copyBtn){ copyToClipboard(copyBtn.dataset.url); return; }
      if(openBtn){ window.open(openBtn.dataset.url, '_blank', 'noopener'); return; }

      const statusToggle = e.target.closest('.status-toggle');
      const genderToggle = e.target.closest('.gender-toggle');
      if(statusToggle){
        const fp = state.fanpageRegistry.find(f=>f.id===statusToggle.dataset.fanId);
        if(fp){
          fp.status = fp.status === 'active' ? 'inactive' : 'active';
          saveState(true);
          render();
        }
        return;
      }
      if(genderToggle){
        const fp = state.fanpageRegistry.find(f=>f.id===genderToggle.dataset.fanId);
        if(fp){
          fp.gender = fp.gender === 'M' ? 'F' : (fp.gender === 'F' ? '' : 'M');
          saveState(true);
          render();
        }
        return;
      }

      const editBtn = e.target.closest('.edit-fan');
      const delBtn = e.target.closest('.del-fan');
      if(!editBtn && !delBtn) return;
      const tr = e.target.closest('tr');
      if(!tr) return;
      const id = tr.dataset.fanId;
      if(editBtn){ openRegistryEditor(id); }
      else if(delBtn){ deleteRegistryEntry(id); }
    }));
  }

  function populateFanpageFilterOptions(){
    const geoSelect = document.getElementById('fpGeo');
    const cur = geoSelect.value;
    const geos = Array.from(new Set(state.fanpageRegistry.map(f=>f.geo).filter(Boolean))).sort();
    geoSelect.innerHTML = '<option value="">Все</option>' +
      geos.map(g=>`<option value="${escapeHtml(g)}">${escapeHtml(g)}</option>`).join('');
    geoSelect.value = cur;
  }

  function renderFanpageTable(){
    populateFanpageFilterOptions();
    const search = (document.getElementById('fpSearch').value || '').toLowerCase().trim();
    const geoFilter = document.getElementById('fpGeo').value;
    const statusFilter = document.getElementById('fpStatus').value;
    const genderFilter = document.getElementById('fpGender').value;

    let rows = state.fanpageRegistry.slice();
    if(geoFilter) rows = rows.filter(f => f.geo === geoFilter);
    if(statusFilter) rows = rows.filter(f => (f.status === 'active' ? 'active' : 'inactive') === statusFilter);
    if(genderFilter) rows = rows.filter(f => f.gender === genderFilter);
    if(search){
      rows = rows.filter(f =>
        f.name.toLowerCase().includes(search) ||
        (f.geo||'').toLowerCase().includes(search) ||
        (f.pageUrl||'').toLowerCase().includes(search)
      );
    }
    rows.sort((a,b) => a.name.localeCompare(b.name));

    document.getElementById('fpResultCount').textContent = `Найдено: ${rows.length}`;
    const wrap = document.getElementById('fanpageTableWrap');

    if(rows.length === 0){
      wrap.innerHTML = '<div class="empty-state">Записей не найдено. Добавьте новую кнопкой выше — это отдельный реестр, не связанный с карточками на доске.</div>';
      return;
    }

    let html = '<table class="record-table"><thead><tr><th>Название</th><th>Гео</th><th>Пол</th><th>Статус</th><th>Ссылка</th><th>Действия</th></tr></thead><tbody>';
    rows.forEach(f => {
      const isActive = f.status === 'active';
      const statusHtml = !isActive
        ? `<button type="button" class="badge-layer status-toggle" data-fan-id="${f.id}" title="Клик — переключить на «Используется»" style="border-color:var(--danger); color:var(--danger); background:rgba(224,80,127,0.12); cursor:pointer; font-family:inherit;">Не используется</button>`
        : `<button type="button" class="badge-fan status-toggle" data-fan-id="${f.id}" title="Клик — переключить на «Не используется»" style="cursor:pointer; font-family:inherit; border:none;">Используется</button>`;
      const genderLabel = f.gender === 'M' ? 'М' : f.gender === 'F' ? 'Ж' : '— (клик)';
      const genderHtml = `<button type="button" class="badge-cre gender-toggle" data-fan-id="${f.id}" title="Клик — сменить пол (М → Ж → не указано)" style="cursor:pointer; font-family:inherit; border:none;">${genderLabel}</button>`;
      const linkHtml = f.pageUrl
        ? `<a href="${escapeHtml(f.pageUrl)}" target="_blank" rel="noopener" title="${escapeHtml(f.pageUrl)}">${escapeHtml(shortLinkLabel(f.pageUrl))}</a>
           <button type="button" class="link-icon-btn link-copy-btn" data-url="${escapeHtml(f.pageUrl)}" title="Копировать">📋</button>
           <button type="button" class="link-icon-btn link-open-btn" data-url="${escapeHtml(f.pageUrl)}" title="Открыть">↗</button>`
        : '<span class="muted">—</span>';
      html += `<tr data-fan-id="${f.id}">
        <td><span class="badge-fan">${escapeHtml(f.name)}</span></td>
        <td>${escapeHtml(f.geo || '—')}</td>
        <td>${genderHtml}</td>
        <td>${statusHtml}</td>
        <td class="link-cell">${linkHtml}</td>
        <td class="row-actions">
          <button class="btn-plain edit-fan" type="button">✎ Изм.</button>
          <button class="btn-danger del-fan" type="button">✕ Удалить</button>
        </td>
      </tr>`;
    });
    html += '</tbody></table>';
    wrap.innerHTML = html;
  }

  // ---------- REPORT VIEW (Отчётность) ----------
  const REPORT_SHEETS = ['spendRev'];
  let currentReportSheet = 'spendRev';
  let currentReportMonth = null; // 'YYYY-MM' — always defaults to today's month on load

  const MONTH_NAMES = ['Январь','Февраль','Март','Апрель','Май','Июнь','Июль','Август','Сентябрь','Октябрь','Ноябрь','Декабрь'];
  const DOW_NAMES = ['Вс','Пн','Вт','Ср','Чт','Пт','Сб'];

  function defaultMonthKey(){
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0');
  }
  function monthKeyToLabel(key){
    const [y,m] = key.split('-').map(Number);
    return MONTH_NAMES[m-1] + ' ' + y;
  }
  function daysInMonth(key){
    const [y,m] = key.split('-').map(Number);
    return new Date(y, m, 0).getDate();
  }
  function shiftMonth(key, delta){
    let [y,m] = key.split('-').map(Number);
    m += delta;
    while(m<1){ m+=12; y--; }
    while(m>12){ m-=12; y++; }
    return y + '-' + String(m).padStart(2,'0');
  }
  function getDayEntry(sheet, monthKey, day){
    ensureReportsShape();
    if(!state.reports[sheet][monthKey]) state.reports[sheet][monthKey] = {};
    if(!state.reports[sheet][monthKey][day]) state.reports[sheet][monthKey][day] = { spend:0, revenue:0 };
    return state.reports[sheet][monthKey][day];
  }
  function fmtPlain(n){
    return (Math.round(n*100)/100).toLocaleString('ru-RU', { minimumFractionDigits:2, maximumFractionDigits:2 });
  }
  function fmtMoney(n){
    const s = (Math.round(Math.abs(n)*100)/100).toLocaleString('ru-RU', { minimumFractionDigits:2, maximumFractionDigits:2 });
    return (n > 0 ? '+' : (n < 0 ? '−' : '')) + s;
  }
  function fmtPct(n){
    const s = Math.abs(n).toFixed(1) + '%';
    return (n > 0 ? '+' : (n < 0 ? '−' : '')) + s;
  }
  function pnlColor(n){
    return n > 0 ? '#4caf6b' : (n < 0 ? 'var(--danger)' : 'var(--text-dim)');
  }

  function renderReportView(){
    ensureReportsShape();
    document.getElementById('accsView').style.display = 'none';
    document.getElementById('creoView').style.display = 'none';
    document.getElementById('campaignView').style.display = 'none';
    document.getElementById('geoCipherView').style.display = 'none';
    document.getElementById('linkBuilderView').style.display = 'none';
    document.getElementById('reportMonthBar').style.display = 'none';
    document.getElementById('reportTableWrap').style.display = 'none';
    if(currentReportSheet === 'accs'){
      document.getElementById('accsView').style.display = 'block';
      renderAccsView();
    }else if(currentReportSheet === 'creoChecker'){
      document.getElementById('creoView').style.display = 'block';
      renderCreoView();
    }else if(currentReportSheet === 'campaign'){
      document.getElementById('campaignView').style.display = 'block';
      renderCampaignView();
    }else if(currentReportSheet === 'geoCipher'){
      document.getElementById('geoCipherView').style.display = 'block';
      renderGeoCipherView();
    }else if(currentReportSheet === 'linkBuilder'){
      document.getElementById('linkBuilderView').style.display = 'block';
      renderLinkBuilder();
    }else{
      document.getElementById('reportMonthBar').style.display = 'flex';
      document.getElementById('reportTableWrap').style.display = 'block';
      if(!currentReportMonth) currentReportMonth = defaultMonthKey();
      document.getElementById('reportMonthLabel').textContent = monthKeyToLabel(currentReportMonth);
      renderReportTable();
    }
  }

  function recomputeReportRow(day){
    const entry = getDayEntry(currentReportSheet, currentReportMonth, day);
    const spend = Number(entry.spend)||0, revenue = Number(entry.revenue)||0;
    const profit = revenue - spend;
    const roi = spend > 0 ? (profit/spend*100) : null;
    const profitCell = document.querySelector(`.report-profit[data-day="${day}"]`);
    const roiCell = document.querySelector(`.report-roi[data-day="${day}"]`);
    if(profitCell){ profitCell.textContent = fmtMoney(profit); profitCell.style.color = pnlColor(profit); }
    if(roiCell){ roiCell.textContent = roi===null ? '—' : fmtPct(roi); roiCell.style.color = roi===null?'var(--text-dim)':pnlColor(roi); }
  }

  function recomputeReportTotals(){
    const days = daysInMonth(currentReportMonth);
    let totalSpend=0, totalRevenue=0;
    for(let d=1; d<=days; d++){
      const entry = getDayEntry(currentReportSheet, currentReportMonth, d);
      totalSpend += Number(entry.spend)||0;
      totalRevenue += Number(entry.revenue)||0;
    }
    const totalProfit = totalRevenue - totalSpend;
    const totalRoi = totalSpend>0 ? (totalProfit/totalSpend*100) : null;
    const row = document.getElementById('reportTotals');
    if(!row) return;
    row.querySelector('.tot-spend').textContent = fmtPlain(totalSpend);
    row.querySelector('.tot-revenue').textContent = fmtPlain(totalRevenue);
    const tp = row.querySelector('.tot-profit');
    tp.textContent = fmtMoney(totalProfit); tp.style.color = pnlColor(totalProfit);
    const tr = row.querySelector('.tot-roi');
    tr.textContent = totalRoi===null ? '—' : fmtPct(totalRoi);
    tr.style.color = totalRoi===null ? 'var(--text-dim)' : pnlColor(totalRoi);
  }

  function renderReportTable(){
    const wrap = document.getElementById('reportTableWrap');
    const days = daysInMonth(currentReportMonth);
    const [y,m] = currentReportMonth.split('-').map(Number);

    let html = '<table class="report-table record-table"><thead><tr><th>День</th><th>Spend</th><th>Revenue</th><th>Profit</th><th>ROI</th></tr></thead><tbody>';
    for(let d=1; d<=days; d++){
      const entry = getDayEntry(currentReportSheet, currentReportMonth, d);
      const dow = new Date(y, m-1, d).getDay();
      const isWeekend = dow===0 || dow===6;
      const spend = Number(entry.spend)||0, revenue = Number(entry.revenue)||0;
      const profit = revenue - spend;
      const roi = spend > 0 ? (profit/spend*100) : null;
      html += `<tr class="${isWeekend?'weekend-row':''}">
        <td>${d} <span class="muted" style="font-size:11px;">${DOW_NAMES[dow]}</span></td>
        <td><input type="number" step="0.01" class="report-input report-spend" data-day="${d}" value="${entry.spend || ''}" placeholder="0"></td>
        <td><input type="number" step="0.01" class="report-input report-revenue" data-day="${d}" value="${entry.revenue || ''}" placeholder="0"></td>
        <td class="report-profit" data-day="${d}" style="color:${pnlColor(profit)};">${fmtMoney(profit)}</td>
        <td class="report-roi" data-day="${d}" style="color:${roi===null?'var(--text-dim)':pnlColor(roi)};">${roi===null?'—':fmtPct(roi)}</td>
      </tr>`;
    }
    html += '</tbody><tfoot><tr id="reportTotals"><td><strong>Итого за месяц</strong></td><td class="tot-spend">0</td><td class="tot-revenue">0</td><td class="tot-profit">0</td><td class="tot-roi">—</td></tr></tfoot></table>';
    wrap.innerHTML = html;
    recomputeReportTotals();
  }

  function setupReportDelegation(){
    const wrap = document.getElementById('reportTableWrap');
    wrap.addEventListener('input', safe((e)=>{
      const inp = e.target;
      if(!inp.classList.contains('report-input')) return;
      const day = inp.dataset.day;
      const entry = getDayEntry(currentReportSheet, currentReportMonth, day);
      const val = inp.value === '' ? 0 : parseFloat(inp.value);
      if(inp.classList.contains('report-spend')) entry.spend = isNaN(val) ? 0 : val;
      else entry.revenue = isNaN(val) ? 0 : val;
      recomputeReportRow(day);
      recomputeReportTotals();
      saveState();
    }));
  }

  document.getElementById('reportPrevMonth').addEventListener('click', safe(()=>{
    currentReportMonth = shiftMonth(currentReportMonth || defaultMonthKey(), -1);
    document.getElementById('reportMonthLabel').textContent = monthKeyToLabel(currentReportMonth);
    saveViewState();
    renderReportTable();
  }));
  document.getElementById('reportNextMonth').addEventListener('click', safe(()=>{
    currentReportMonth = shiftMonth(currentReportMonth || defaultMonthKey(), 1);
    document.getElementById('reportMonthLabel').textContent = monthKeyToLabel(currentReportMonth);
    saveViewState();
    renderReportTable();
  }));
  document.getElementById('reportTodayBtn').addEventListener('click', safe(()=>{
    currentReportMonth = defaultMonthKey();
    document.getElementById('reportMonthLabel').textContent = monthKeyToLabel(currentReportMonth);
    saveViewState();
    renderReportTable();
  }));
  function setActiveSheetTab(){ /* Report subtabs have been removed from the interface. */ }

  // ---------- ACCS SHEET (Agent -> Soc [AdsPower ID + Pixel] -> Accounts) ----------
  const ACC_STATUSES = {
    approved:      { label: 'Approved',      color: '#4caf6b' },
    perfect:       { label: 'Perfect',       color: '#e876b0' },
    disabled:      { label: 'Disabled',      color: 'var(--danger)' },
    not_spending:  { label: 'Not spending',  color: 'var(--amber)' },
    payment_error: { label: 'Payment error', color: '#e08a3d' }
  };
  const ACCS_UI_STATE_KEY = 'minon-devils-accs-ui-v1';
  function loadAccsUiState(){
    try{
      const saved=JSON.parse(localStorage.getItem(ACCS_UI_STATE_KEY)||'{}');
      return { collapsed:new Set(Array.isArray(saved.collapsed)?saved.collapsed:[]), filters:saved.filters||{} };
    }catch(e){ return { collapsed:new Set(), filters:{} }; }
  }
  const accsUiState=loadAccsUiState();
  let collapsedAccGroups = accsUiState.collapsed;
  let pendingAccFilters = accsUiState.filters;
  ['accSearch','accAgentFilter','accSocFilter','accStatusFilter'].forEach(id=>{
    document.getElementById(id).value=accsUiState.filters[id]||'';
  });
  function saveAccsUiState(){
    try{
      const filters=Object.fromEntries(['accSearch','accAgentFilter','accSocFilter','accStatusFilter'].map(id=>[id,document.getElementById(id).value]));
      localStorage.setItem(ACCS_UI_STATE_KEY,JSON.stringify({collapsed:[...collapsedAccGroups],filters}));
    }catch(e){}
  }
  function todayStr(){
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  }

  function ensureReportsShape(){
    if(!state.reports) state.reports = {};
    if(!state.reports.spendRev) state.reports.spendRev = {};
    if(Array.isArray(state.reports.accs)){
      // migrate the old flat-list shape (agent/soc/adsPower/pixel were per-account) into the
      // new Agent -> Soc (AdsPower+Pixel) -> Account hierarchy
      const old = state.reports.accs;
      const agents = [], socs = [], accounts = [];
      const agentIdByName = new Map();
      const socIdByKey = new Map();
      old.forEach(rec => {
        const agentName = rec.agent || 'Без агента';
        let agentId = agentIdByName.get(agentName);
        if(!agentId){ agentId = uid(); agentIdByName.set(agentName, agentId); agents.push({ id: agentId, name: agentName }); }
        const socKey = agentId + '|' + (rec.soc||'') + '|' + (rec.adsPowerId||'');
        let socId = socIdByKey.get(socKey);
        if(!socId){
          socId = uid();
          socIdByKey.set(socKey, socId);
          socs.push({ id: socId, agentId, name: rec.soc || 'Без soc', adsPowerId: rec.adsPowerId || '', pixel: rec.pixel || '' });
        }
        accounts.push({
          id: rec.id || uid(), socId, accId: rec.accId || '', dateIssued: rec.dateIssued || todayStr(),
          dateBan: rec.dateBan || '', status: rec.status || 'approved', note: rec.note || ''
        });
      });
      state.reports.accs = { agents, socs, accounts };
    }else if(!state.reports.accs || typeof state.reports.accs !== 'object'){
      state.reports.accs = { agents: [], socs: [], accounts: [] };
    }else{
      if(!Array.isArray(state.reports.accs.agents)) state.reports.accs.agents = [];
      if(!Array.isArray(state.reports.accs.socs)) state.reports.accs.socs = [];
      if(!Array.isArray(state.reports.accs.accounts)) state.reports.accs.accounts = [];
    }
    if(!state.reports.creoChecker || typeof state.reports.creoChecker !== 'object'){
      state.reports.creoChecker = { days: {} };
    }else if(!state.reports.creoChecker.days || typeof state.reports.creoChecker.days !== 'object'){
      // migrate from earlier flat/dailyStats shapes into a single "today" day-sheet, best effort
      const legacyGeos = Array.isArray(state.reports.creoChecker.geos) ? state.reports.creoChecker.geos : [];
      const legacyCreatives = Array.isArray(state.reports.creoChecker.creatives) ? state.reports.creoChecker.creatives : [];
      const bucketDay = todayStr();
      const fixedCreatives = legacyCreatives.map(c => {
        let stats = null;
        if(c.dailyStats && typeof c.dailyStats === 'object'){
          const key = c.currentDate && c.dailyStats[c.currentDate] ? c.currentDate : Object.keys(c.dailyStats)[0];
          stats = key ? c.dailyStats[key] : null;
        }
        stats = stats || { spend:c.spend||0, uniqClick:c.uniqClick||0, cpuc:c.cpuc||0, leads:c.leads||0, cpl:c.cpl||0, reg:c.reg||0, cpr:c.cpr||0, purch:c.purch||0, cfd:c.cfd||0, rev:c.rev||0, profit:c.profit||0, roi:c.roi||0 };
        return {
          id: c.id, geoId: c.geoId, name: c.name||'', feed: c.feed||'', dateFeed: c.dateFeed||'',
          os: c.os||'all', status: c.status||'active', offReason: c.offReason||'', firstSeenDate: c.startDate || bucketDay,
          ...stats
        };
      });
      state.reports.creoChecker = { days: { [bucketDay]: { geos: legacyGeos, creatives: fixedCreatives } } };
    }
    if(!state.reports.campaign || typeof state.reports.campaign !== 'object' || !state.reports.campaign.days){
      state.reports.campaign = { days: {} };
    }
    if(!Array.isArray(state.reports.geoCipher)) state.reports.geoCipher = [];
    if(!Array.isArray(state.reports.tasks)) state.reports.tasks = [];
  }

  function accsData(){ ensureReportsShape(); return state.reports.accs; }
  function orderedAgents(acc){
    return acc.agents.slice().sort((a,b)=>{
      const ao=Number.isFinite(a.sortOrder)?a.sortOrder:null, bo=Number.isFinite(b.sortOrder)?b.sortOrder:null;
      if(ao!==null && bo!==null) return ao-bo;
      if(ao!==null) return -1;
      if(bo!==null) return 1;
      return (a.name||'').localeCompare(b.name||'');
    });
  }
  function moveAgent(id, direction){
    const acc=accsData(); const ordered=orderedAgents(acc); const index=ordered.findIndex(agent=>agent.id===id);
    const next=index+direction;
    if(index<0 || next<0 || next>=ordered.length) return;
    [ordered[index],ordered[next]]=[ordered[next],ordered[index]];
    ordered.forEach((agent,position)=>{agent.sortOrder=position;});
    saveState(true); renderAccsView(); showToast('Порядок агентов сохранён');
  }
  function toggleAccountHidden(id){
    const account=accsData().accounts.find(item=>item.id===id);
    if(!account) return;
    account.hidden=!account.hidden;
    saveState(true); renderAccsView(); showToast(account.hidden?'Аккаунт скрыт':'Аккаунт возвращён');
  }

  // ---- Agent CRUD ----
  function openAgentEditor(id){
    const isEdit = !!id;
    const acc = accsData();
    // Older workspaces predate sortOrder. Give those agents a stable position
    // before adding a new one, so the new agent is actually appended.
    if(!isEdit) orderedAgents(acc).forEach((agent, position)=>{ agent.sortOrder=position; });
    const item = isEdit ? acc.agents.find(a=>a.id===id) : { id: uid(), name: '', sortOrder: acc.agents.length };
    if(isEdit && !item) return;

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal'; modal.style.maxWidth = '340px';
    modal.innerHTML = `<h3>${isEdit ? 'Агент' : 'Новый агент'}</h3>`;
    const field = document.createElement('div'); field.className='field';
    field.innerHTML = `<label>Имя агента</label>`;
    const nameInput = document.createElement('input');
    nameInput.placeholder = 'например, Иван';
    nameInput.value = item.name || '';
    field.appendChild(nameInput);
    modal.appendChild(field);

    const actions = document.createElement('div'); actions.className='modal-actions';
    if(isEdit){
      const delBtn = document.createElement('button');
      delBtn.className='btn btn-danger'; delBtn.textContent='Удалить'; delBtn.type='button';
      delBtn.addEventListener('click', safe(()=>{ document.body.removeChild(overlay); deleteAgent(id); }));
      actions.appendChild(delBtn);
    }
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      if(!nameInput.value.trim()){ showToast('Введите имя агента'); return; }
      item.name = nameInput.value.trim();
      if(!isEdit) acc.agents.push(item);
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    nameInput.addEventListener('keydown', (e)=>{ if(e.key==='Enter') saveBtn.click(); });
    nameInput.focus();
  }
  function deleteAgent(id){
    const acc = accsData();
    const item = acc.agents.find(a=>a.id===id);
    if(!item) return;
    const socsUnder = acc.socs.filter(s=>s.agentId===id);
    const socIds = new Set(socsUnder.map(s=>s.id));
    const accsUnder = acc.accounts.filter(a=>socIds.has(a.socId));
    if(!confirm(`Удалить агента "${item.name}" вместе с ${socsUnder.length} soc и ${accsUnder.length} аккаунтами?`)) return;
    accsUnder.forEach(a => pushToTrash('acc', a, item.name + ' / ' + (a.accId||'—')));
    socsUnder.forEach(s => pushToTrash('accsoc', s, item.name + ' / ' + s.name));
    pushToTrash('accagent', item, item.name);
    acc.accounts = acc.accounts.filter(a=>!socIds.has(a.socId));
    acc.socs = acc.socs.filter(s=>s.agentId!==id);
    acc.agents = acc.agents.filter(a=>a.id!==id);
    saveState(true);
    render();
  }

  // ---- Soc CRUD ----
  function openSocEditor(agentId, id){
    const isEdit = !!id;
    const acc = accsData();
    const item = isEdit ? acc.socs.find(s=>s.id===id) : { id: uid(), agentId, name:'', adsPowerId:'', pixel:'' };
    if(isEdit && !item) return;

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>${isEdit?'Soc':'Новый Soc'}</h3>`;

    function field(label, input){
      const f = document.createElement('div'); f.className='field';
      f.innerHTML = `<label>${label}</label>`; f.appendChild(input); modal.appendChild(f); return f;
    }
    const nameInput = document.createElement('input'); nameInput.placeholder='например, Facebook'; nameInput.value = item.name || '';
    field('Soc', nameInput);
    const adsPowerInput = document.createElement('input'); adsPowerInput.placeholder='ID профиля AdsPower'; adsPowerInput.value = item.adsPowerId || '';
    field('Id AdsPower', adsPowerInput);
    const pixelInput = document.createElement('input'); pixelInput.placeholder='ID пикселя'; pixelInput.value = item.pixel || '';
    field('Пиксель', pixelInput);

    const actions = document.createElement('div'); actions.className='modal-actions';
    if(isEdit){
      const delBtn = document.createElement('button');
      delBtn.className='btn btn-danger'; delBtn.textContent='Удалить'; delBtn.type='button';
      delBtn.addEventListener('click', safe(()=>{ document.body.removeChild(overlay); deleteSoc(id); }));
      actions.appendChild(delBtn);
    }
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      if(!nameInput.value.trim()){ showToast('Введите название soc'); return; }
      item.name = nameInput.value.trim();
      item.adsPowerId = adsPowerInput.value.trim();
      item.pixel = pixelInput.value.trim();
      if(!isEdit) accsData().socs.push(item);
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    nameInput.focus();
  }
  function deleteSoc(id){
    const acc = accsData();
    const item = acc.socs.find(s=>s.id===id);
    if(!item) return;
    const accsUnder = acc.accounts.filter(a=>a.socId===id);
    if(!confirm(`Удалить soc "${item.name}" вместе с ${accsUnder.length} аккаунтами?`)) return;
    accsUnder.forEach(a => pushToTrash('acc', a, item.name + ' / ' + (a.accId||'—')));
    pushToTrash('accsoc', item, item.name);
    acc.accounts = acc.accounts.filter(a=>a.socId!==id);
    acc.socs = acc.socs.filter(s=>s.id!==id);
    saveState(true);
    render();
  }

  // ---- Account CRUD ----
  function openAccountEditor(socId, id){
    const isEdit = !!id;
    const acc = accsData();
    const item = isEdit ? acc.accounts.find(a=>a.id===id) : { id: uid(), socId, accId:'', dateIssued: todayStr(), dateBan:'', status:'approved', note:'', hidden:false };
    if(isEdit && !item) return;

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>${isEdit?'Аккаунт':'Новый аккаунт'}</h3>`;

    function field(label, input){
      const f = document.createElement('div'); f.className='field';
      f.innerHTML = `<label>${label}</label>`; f.appendChild(input); modal.appendChild(f); return f;
    }
    const accIdInput = document.createElement('input'); accIdInput.placeholder='ID аккаунта'; accIdInput.value = item.accId || '';
    field('Id Acc', accIdInput);
    const dateIssuedInput = document.createElement('input'); dateIssuedInput.type='date'; dateIssuedInput.value = item.dateIssued || todayStr();
    field('Дата выдачи', dateIssuedInput);
    const dateBanInput = document.createElement('input'); dateBanInput.type='date'; dateBanInput.value = item.dateBan || '';
    field('Date ban', dateBanInput);

    const actions = document.createElement('div'); actions.className='modal-actions';
    if(isEdit){
      const delBtn = document.createElement('button');
      delBtn.className='btn btn-danger'; delBtn.textContent='Удалить'; delBtn.type='button';
      delBtn.addEventListener('click', safe(()=>{ document.body.removeChild(overlay); deleteAccount(id); }));
      actions.appendChild(delBtn);
    }
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      if(!accIdInput.value.trim()){ showToast('Введите Id Acc'); return; }
      item.accId = accIdInput.value.trim();
      item.dateIssued = dateIssuedInput.value;
      item.dateBan = dateBanInput.value;
      if(!isEdit) accsData().accounts.push(item);
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    accIdInput.focus();
  }
  function deleteAccount(id){
    const acc = accsData();
    const item = acc.accounts.find(a=>a.id===id);
    if(!item) return;
    if(!confirm(`Удалить аккаунт "${item.accId||'—'}"?`)) return;
    pushToTrash('acc', item, item.accId || '—');
    acc.accounts = acc.accounts.filter(a=>a.id!==id);
    saveState(true);
    render();
  }

  // ---- click-to-change status ----
  function openStatusPicker(accountId){
    const acc = accsData();
    const item = acc.accounts.find(a=>a.id===accountId);
    if(!item) return;
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal'; modal.style.maxWidth = '300px';
    modal.innerHTML = `<h3>Статус аккаунта</h3>`;
    const list = document.createElement('div');
    list.style.cssText = 'display:flex; flex-direction:column; gap:6px;';
    Object.keys(ACC_STATUSES).forEach(key => {
      const st = ACC_STATUSES[key];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = st.label + (item.status===key ? ' ✓' : '');
      btn.style.cssText = `padding:9px 12px; border-radius:6px; border:1px solid ${st.color}; background:${st.color}18; color:${st.color}; cursor:pointer; font-weight:700; font-size:13px; text-align:left;`;
      btn.addEventListener('click', safe(()=>{
        item.status = key;
        saveState(true);
        render();
        document.body.removeChild(overlay);
      }));
      list.appendChild(btn);
    });
    modal.appendChild(list);
    const actions = document.createElement('div'); actions.className='modal-actions';
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', ()=>document.body.removeChild(overlay));
    actions.appendChild(cancelBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
  }

  // ---- click-to-edit note ----
  function openNotePopup(accountId){
    const acc = accsData();
    const item = acc.accounts.find(a=>a.id===accountId);
    if(!item) return;
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>Заметка — ${escapeHtml(item.accId||'—')}</h3>`;
    const field = document.createElement('div'); field.className='field';
    const textarea = document.createElement('textarea');
    textarea.rows = 5;
    textarea.style.cssText = 'padding:9px 10px; border:1px solid var(--border); border-radius:6px; font-size:14px; background:var(--panel-2); color:var(--text); font-family:inherit; resize:vertical;';
    textarea.value = item.note || '';
    field.appendChild(textarea);
    modal.appendChild(field);
    const actions = document.createElement('div'); actions.className='modal-actions';
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', ()=>document.body.removeChild(overlay));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      item.note = textarea.value.trim();
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    textarea.focus();
  }

  function populateAccFilterOptions(){
    const acc = accsData();
    const agentSel = document.getElementById('accAgentFilter');
    const socSel = document.getElementById('accSocFilter');
    const curAgent = agentSel.value || pendingAccFilters.accAgentFilter || '';
    const curSoc = socSel.value || pendingAccFilters.accSocFilter || '';
    agentSel.innerHTML = '<option value="">Все</option>' + orderedAgents(acc).map(a=>`<option value="${a.id}">${escapeHtml(a.name)}</option>`).join('');
    socSel.innerHTML = '<option value="">Все</option>' + acc.socs.slice().sort((a,b)=>a.name.localeCompare(b.name)).map(s=>`<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('');
    agentSel.value = curAgent; socSel.value = curSoc;
    pendingAccFilters = {};
  }

  function renderAccsView(){
    const acc = accsData();
    populateAccFilterOptions();
    const search = (document.getElementById('accSearch').value || '').toLowerCase().trim();
    const agentFilter = document.getElementById('accAgentFilter').value;
    const socFilter = document.getElementById('accSocFilter').value;
    const statusFilter = document.getElementById('accStatusFilter').value;

    const socById = {}; acc.socs.forEach(s=>socById[s.id]=s);

    let agents = orderedAgents(acc);
    if(agentFilter) agents = agents.filter(a=>a.id===agentFilter);

    let totalShown = 0;
    let html = '';

    agents.forEach((agent, agentIndex) => {
      let socsOfAgent = acc.socs.filter(s=>s.agentId===agent.id);
      if(socFilter) socsOfAgent = socsOfAgent.filter(s=>s.id===socFilter);

      // pre-filter accounts per soc to know whether this agent/soc should show at all
      const socBlocks = [];
      socsOfAgent.sort((a,b)=>a.name.localeCompare(b.name)).forEach(soc => {
        let accountsOfSoc = acc.accounts.filter(a=>a.socId===soc.id && !a.hidden);
        if(statusFilter) accountsOfSoc = accountsOfSoc.filter(a=>a.status===statusFilter);
        if(search){
          const socMatches = soc.name.toLowerCase().includes(search) || (soc.adsPowerId||'').toLowerCase().includes(search) || (soc.pixel||'').toLowerCase().includes(search);
          if(!socMatches){
            accountsOfSoc = accountsOfSoc.filter(a => (a.accId||'').toLowerCase().includes(search) || (a.note||'').toLowerCase().includes(search));
          }
        }
        if(statusFilter || search){
          if(accountsOfSoc.length === 0 && !(search && (soc.name.toLowerCase().includes(search) || (soc.adsPowerId||'').toLowerCase().includes(search) || (soc.pixel||'').toLowerCase().includes(search)) && !statusFilter)) return;
        }
        socBlocks.push({ soc, accountsOfSoc });
      });

      if((socFilter || statusFilter || search) && socBlocks.length === 0){
        if(!(search && agent.name.toLowerCase().includes(search))) return;
      }

      totalShown += socBlocks.reduce((s,b)=>s+b.accountsOfSoc.length, 0);

      const agentKey = 'ag:' + agent.id;
      const agentOpen = !collapsedAccGroups.has(agentKey);
      const agentAccCount = socBlocks.reduce((s,b)=>s+b.accountsOfSoc.length, 0);
      html += `<div class="accs-group">
        <div class="accs-agent-header" data-group-key="${agentKey}">
          <span class="accs-caret ${agentOpen?'open':''}">▸</span>
          <span style="flex:1;">${escapeHtml(agent.name)} <span class="count">— ${socBlocks.length} soc, ${agentAccCount} акк.</span></span>
          <button type="button" class="accs-mini-btn add-soc-btn" data-agent-id="${agent.id}" title="Добавить soc">+ Soc</button>
          <button type="button" class="accs-mini-btn move-agent-up-btn" data-agent-id="${agent.id}" title="Выше" ${agentIndex===0?'disabled':''}>↑</button>
          <button type="button" class="accs-mini-btn move-agent-down-btn" data-agent-id="${agent.id}" title="Ниже" ${agentIndex===agents.length-1?'disabled':''}>↓</button>
          <button type="button" class="accs-mini-btn edit-agent-btn" data-agent-id="${agent.id}" title="Переименовать">✎</button>
          <button type="button" class="accs-mini-btn del-agent-btn" data-agent-id="${agent.id}" title="Удалить">✕</button>
        </div>`;
      if(agentOpen){
        socBlocks.forEach(({soc, accountsOfSoc}) => {
          const socKey = agentKey + '|soc:' + soc.id;
          const socOpen = !collapsedAccGroups.has(socKey);
          html += `<div class="accs-soc-block">
            <div class="accs-soc-header" data-group-key="${socKey}">
              <span class="accs-caret ${socOpen?'open':''}">▸</span>
              <span style="flex:1;">${escapeHtml(soc.name)}
                <span class="count">— AdsPower: ${escapeHtml(soc.adsPowerId||'—')} · Пиксель: ${escapeHtml(soc.pixel||'—')} · ${accountsOfSoc.length} акк.</span>
              </span>
              <button type="button" class="accs-mini-btn add-acc-btn" data-soc-id="${soc.id}" title="Добавить аккаунт">+ Acc</button>
              <button type="button" class="accs-mini-btn edit-soc-btn" data-soc-id="${soc.id}" title="Изменить soc">✎</button>
              <button type="button" class="accs-mini-btn del-soc-btn" data-soc-id="${soc.id}" title="Удалить soc">✕</button>
            </div>`;
          if(socOpen){
            if(accountsOfSoc.length === 0){
              html += `<div class="muted" style="padding:8px 12px 8px 46px; font-size:12px;">Нет аккаунтов — добавьте кнопкой «+ Acc» выше.</div>`;
            }else{
              html += `<table class="accs-table record-table"><thead><tr>
                <th>Id Acc</th><th>Дата выдачи</th><th>Date ban</th><th>Статус</th><th>Заметка</th><th></th>
              </tr></thead><tbody>`;
              accountsOfSoc.forEach(a => {
                const st = ACC_STATUSES[a.status] || ACC_STATUSES.approved;
                html += `<tr data-acc-id="${a.id}">
                  <td>${escapeHtml(a.accId || '—')}</td>
                  <td class="acc-date-cell" data-acc-id="${a.id}">${escapeHtml(a.dateIssued || '—')}</td>
                  <td>${escapeHtml(a.dateBan || '—')}</td>
                  <td><button type="button" class="accs-status-badge status-click" data-acc-id="${a.id}" style="color:${st.color}; border-color:${st.color}; background:${st.color}22;">${st.label}</button></td>
                  <td><button type="button" class="accs-note-btn note-click" data-acc-id="${a.id}" title="${a.note ? escapeHtml(a.note) : 'Добавить заметку'}">${a.note ? '📝' : '+ заметка'}</button></td>
                  <td style="text-align:right;">
                    ${((a.status==='disabled')||a.dateBan) ? `<button type="button" class="accs-mini-btn hide-acc-btn" data-acc-id="${a.id}" title="${a.hidden?'Вернуть':'Скрыть'}">${a.hidden?'↺':'◉'}</button>` : ''}
                    <button type="button" class="accs-mini-btn edit-acc-btn" data-acc-id="${a.id}" title="Изменить">✎</button>
                    <button type="button" class="accs-mini-btn del-acc-btn" data-acc-id="${a.id}" title="Удалить">✕</button>
                  </td>
                </tr>`;
              });
              html += '</tbody></table>';
            }
          }
          html += '</div>';
        });
      }
      html += '</div>';
    });

    document.getElementById('accResultCount').textContent = `Найдено: ${totalShown}`;
    const wrap = document.getElementById('accsTreeWrap');
    wrap.innerHTML = html || '<div class="empty-state">Ничего не найдено. Начните с кнопки «+ Добавить агента» выше.</div>';
  }

  function setupAccsDelegation(){
    const wrap = document.getElementById('accsTreeWrap');
    wrap.addEventListener('click', safe((e)=>{
      const addSocBtn = e.target.closest('.add-soc-btn');
      if(addSocBtn){ openSocEditor(addSocBtn.dataset.agentId, null); return; }
      const moveUpBtn = e.target.closest('.move-agent-up-btn');
      if(moveUpBtn && !moveUpBtn.disabled){ moveAgent(moveUpBtn.dataset.agentId, -1); return; }
      const moveDownBtn = e.target.closest('.move-agent-down-btn');
      if(moveDownBtn && !moveDownBtn.disabled){ moveAgent(moveDownBtn.dataset.agentId, 1); return; }
      const editAgentBtn = e.target.closest('.edit-agent-btn');
      if(editAgentBtn){ openAgentEditor(editAgentBtn.dataset.agentId); return; }
      const delAgentBtn = e.target.closest('.del-agent-btn');
      if(delAgentBtn){ deleteAgent(delAgentBtn.dataset.agentId); return; }

      const addAccBtn = e.target.closest('.add-acc-btn');
      if(addAccBtn){ openAccountEditor(addAccBtn.dataset.socId, null); return; }
      const editSocBtn = e.target.closest('.edit-soc-btn');
      if(editSocBtn){ openSocEditor(null, editSocBtn.dataset.socId); return; }
      const delSocBtn = e.target.closest('.del-soc-btn');
      if(delSocBtn){ deleteSoc(delSocBtn.dataset.socId); return; }

      const statusBtn = e.target.closest('.status-click');
      if(statusBtn){ openStatusPicker(statusBtn.dataset.accId); return; }
      const noteBtn = e.target.closest('.note-click');
      if(noteBtn){ openNotePopup(noteBtn.dataset.accId); return; }
      const editAccBtn = e.target.closest('.edit-acc-btn');
      if(editAccBtn){ openAccountEditor(null, editAccBtn.dataset.accId); return; }
      const delAccBtn = e.target.closest('.del-acc-btn');
      if(delAccBtn){ deleteAccount(delAccBtn.dataset.accId); return; }
      const hideAccBtn = e.target.closest('.hide-acc-btn');
      if(hideAccBtn){ toggleAccountHidden(hideAccBtn.dataset.accId); return; }

      const groupHeader = e.target.closest('.accs-agent-header, .accs-soc-header');
      if(groupHeader){
        const key = groupHeader.dataset.groupKey;
        if(collapsedAccGroups.has(key)) collapsedAccGroups.delete(key);
        else collapsedAccGroups.add(key);
        saveAccsUiState();
        renderAccsView();
        return;
      }
    }));
  }

  document.getElementById('addAccBtn').addEventListener('click', safe(()=>openAgentEditor(null)));
  ['accSearch','accAgentFilter','accSocFilter','accStatusFilter'].forEach(id=>{
    document.getElementById(id).addEventListener('input', ()=>{saveAccsUiState();renderAccsView();});
    document.getElementById(id).addEventListener('change', ()=>{saveAccsUiState();renderAccsView();});
  });
  document.getElementById('clearAccFiltersBtn').addEventListener('click', ()=>{
    ['accSearch','accAgentFilter','accSocFilter','accStatusFilter'].forEach(id=>document.getElementById(id).value='');
    saveAccsUiState();
    renderAccsView();
  });

  // ---------- CREOCHECKER SHEET (each day is its own independent Geo -> Creative sheet) ----------
  const CREO_OS = {
    ios: { label: 'iOS', color: '#5a9fd6' },
    pwa: { label: 'PWA', color: '#a97fe0' },
    all: { label: 'ALL', color: 'var(--amber)' }
  };
  const CREO_STATUS = {
    active: { label: 'Активен', color: '#4caf6b' },
    off:    { label: 'Офф',     color: 'var(--danger)' }
  };
  const CREO_STAT_FIELDS = ['spend','uniqClick','cpuc','leads','cpl','reg','cpr','purch','cfd','rev','profit','roi'];
  const CREO_STAT_LABELS = { spend:'Spend', uniqClick:'Uniq click', cpuc:'Cpuc', leads:'Leads', cpl:'Cpl', reg:'Reg', cpr:'Cpr', purch:'Purch', cfd:'C.FD', rev:'Rev', profit:'Profit', roi:'Roi' };
  let collapsedCreoGroups = new Set();
  let currentCreoDay = null; // 'YYYY-MM-DD' — always defaults to today on load

  function fmtDM(dateStr){
    if(!dateStr) return '';
    const parts = dateStr.split('-');
    if(parts.length !== 3) return dateStr;
    return parts[2] + '.' + parts[1];
  }
  function fmtDMY(dateStr){
    if(!dateStr) return '';
    const parts = dateStr.split('-');
    if(parts.length !== 3) return dateStr;
    return parts[2] + '.' + parts[1] + '.' + parts[0];
  }
  function addOneDay(dateStr){
    const d = new Date((dateStr || todayStr()) + 'T00:00:00');
    d.setDate(d.getDate() + 1);
    return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  }
  function subOneDay(dateStr){
    const d = new Date((dateStr || todayStr()) + 'T00:00:00');
    d.setDate(d.getDate() - 1);
    return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0');
  }
  function nowStamp(){
    const d = new Date();
    const pad = n => String(n).padStart(2,'0');
    return pad(d.getDate())+'.'+pad(d.getMonth()+1)+'.'+d.getFullYear()+' '+pad(d.getHours())+':'+pad(d.getMinutes());
  }

  // every day is a fully independent little database: its own geos[] and creatives[] —
  // nothing here is shared between days except by explicit "перенести на след. день"
  function ensureCreoDay(dayKey){
    if(!state.reports.creoChecker.days) state.reports.creoChecker.days = {};
    if(!state.reports.creoChecker.days[dayKey]){
      state.reports.creoChecker.days[dayKey] = { geos: [], creatives: [] };
    }
    const d = state.reports.creoChecker.days[dayKey];
    if(!Array.isArray(d.geos)) d.geos = [];
    if(!Array.isArray(d.creatives)) d.creatives = [];
    return d;
  }
  function creoDayData(){
    ensureReportsShape();
    if(!currentCreoDay) currentCreoDay = todayStr();
    return ensureCreoDay(currentCreoDay);
  }

  function parseStatsPaste(text){
    const matches = text.match(/\d+(?:[.,]\d+)?/g);
    if(!matches || matches.length < 12) return null;
    const nums = matches.slice(0,12).map(s => parseFloat(s.replace(',', '.')));
    const result = {};
    CREO_STAT_FIELDS.forEach((f,i)=>{ result[f] = nums[i]; });
    // Profit and ROI are always derived from Spend/Rev ourselves — never trusted from the pasted
    // text. If the source spreadsheet's formula was wrong for a particular row (e.g. a row with
    // zero purchases showing a positive "profit" it shouldn't), we'd otherwise just repeat that
    // mistake here instead of fixing it.
    result.profit = result.rev - result.spend;
    result.roi = result.spend > 0 ? (result.profit / result.spend * 100) : 0;
    return result;
  }

  // ---- Geo CRUD (scoped to the current day) ----
  function openCreoGeoEditor(id){
    const isEdit = !!id;
    const data = creoDayData();
    const item = isEdit ? data.geos.find(g=>g.id===id) : { id: uid(), name: '' };
    if(isEdit && !item) return;
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal'; modal.style.maxWidth = '320px';
    modal.innerHTML = `<h3>${isEdit ? 'Гео' : 'Новое гео'}</h3>`;
    const field = document.createElement('div'); field.className='field';
    field.innerHTML = `<label>Название гео</label>`;
    const nameInput = document.createElement('input');
    nameInput.placeholder = 'например, PL'; nameInput.value = item.name || '';
    field.appendChild(nameInput);
    modal.appendChild(field);
    const actions = document.createElement('div'); actions.className='modal-actions';
    if(isEdit){
      const delBtn = document.createElement('button');
      delBtn.className='btn btn-danger'; delBtn.textContent='Удалить'; delBtn.type='button';
      delBtn.addEventListener('click', safe(()=>{ document.body.removeChild(overlay); deleteCreoGeo(id); }));
      actions.appendChild(delBtn);
    }
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      if(!nameInput.value.trim()){ showToast('Введите гео'); return; }
      item.name = nameInput.value.trim();
      if(!isEdit) data.geos.push(item);
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    nameInput.addEventListener('keydown', (e)=>{ if(e.key==='Enter') saveBtn.click(); });
    nameInput.focus();
  }
  function deleteCreoGeo(id){
    const data = creoDayData();
    const item = data.geos.find(g=>g.id===id);
    if(!item) return;
    const creativesUnder = data.creatives.filter(c=>c.geoId===id);
    if(!confirm(`Удалить гео "${item.name}" (за ${fmtDM(currentCreoDay)}) вместе с ${creativesUnder.length} креативами? Другие дни это не затронет.`)) return;
    creativesUnder.forEach(c => pushToTrash('creocreative', {...c, _creoDay: currentCreoDay}, item.name + ' / ' + c.name));
    pushToTrash('creogeo', {...item, _creoDay: currentCreoDay}, item.name);
    data.creatives = data.creatives.filter(c=>c.geoId!==id);
    data.geos = data.geos.filter(g=>g.id!==id);
    saveState(true);
    render();
  }

  // ---- Creative CRUD (scoped to the current day) ----
  function openCreativeEditor(geoId, id){
    const isEdit = !!id;
    const data = creoDayData();
    const item = isEdit ? data.creatives.find(c=>c.id===id) : {
      id: uid(), geoId, name:'', feed:'', dateFeed:'', os:'all', status:'active', offReason:'',
      firstSeenDate: currentCreoDay,
      spend:0, uniqClick:0, cpuc:0, leads:0, cpl:0, reg:0, cpr:0, purch:0, cfd:0, rev:0, profit:0, roi:0
    };
    if(isEdit && !item) return;

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>${isEdit?'Креатив':'Новый креатив'} <span class="muted" style="font-size:11px;font-weight:400;">— лист ${fmtDM(currentCreoDay)}</span></h3>`;
    function field(label, input){
      const f = document.createElement('div'); f.className='field';
      f.innerHTML = `<label>${label}</label>`; f.appendChild(input); modal.appendChild(f); return f;
    }
    const nameInput = document.createElement('input'); nameInput.placeholder='название креатива'; nameInput.value = item.name || '';
    field('Name', nameInput);
    const osSelect = document.createElement('select');
    osSelect.innerHTML = Object.keys(CREO_OS).map(k=>`<option value="${k}">${CREO_OS[k].label}</option>`).join('');
    osSelect.value = item.os || 'all';
    field('OS', osSelect);

    const actions = document.createElement('div'); actions.className='modal-actions';
    if(isEdit){
      const delBtn = document.createElement('button');
      delBtn.className='btn btn-danger'; delBtn.textContent='Удалить'; delBtn.type='button';
      delBtn.addEventListener('click', safe(()=>{ document.body.removeChild(overlay); deleteCreative(id); }));
      actions.appendChild(delBtn);
    }
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      if(!nameInput.value.trim()){ showToast('Введите название'); return; }
      item.name = nameInput.value.trim();
      item.os = osSelect.value;
      if(!isEdit) data.creatives.push(item);
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    nameInput.focus();
  }
  function deleteCreative(id){
    const data = creoDayData();
    const item = data.creatives.find(c=>c.id===id);
    if(!item) return;
    if(!confirm(`Удалить креатив "${item.name}" с листа ${fmtDM(currentCreoDay)}? Копии на других днях (если переносили) это не затронет.`)) return;
    pushToTrash('creocreative', {...item, _creoDay: currentCreoDay}, item.name + ' (' + fmtDM(currentCreoDay) + ')');
    data.creatives = data.creatives.filter(c=>c.id!==id);
    saveState(true);
    render();
  }

  // ---- перенос креатива на завтрашний лист (создаёт лист, если его ещё нет) ----
  function transferCreativeToNextDay(id){
    const today = creoDayData();
    const item = today.creatives.find(c=>c.id===id);
    if(!item) return;
    const nextDayKey = addOneDay(currentCreoDay);
    const nextDay = ensureCreoDay(nextDayKey);
    const geoName = (today.geos.find(g=>g.id===item.geoId) || {}).name || 'Без гео';
    let targetGeo = nextDay.geos.find(g=>g.name===geoName);
    if(!targetGeo){ targetGeo = { id: uid(), name: geoName }; nextDay.geos.push(targetGeo); }
    const already = nextDay.creatives.some(c => c.name===item.name && c.geoId===targetGeo.id && c.firstSeenDate===(item.firstSeenDate||currentCreoDay));
    if(already){ showToast(`«${item.name}» уже есть на листе ${fmtDM(nextDayKey)}`); return; }
    nextDay.creatives.push({
      id: uid(), geoId: targetGeo.id, name: item.name, feed: item.feed || '', dateFeed: item.dateFeed || '',
      os: item.os, status: 'active', offReason: '', firstSeenDate: item.firstSeenDate || currentCreoDay,
      spend:0, uniqClick:0, cpuc:0, leads:0, cpl:0, reg:0, cpr:0, purch:0, cfd:0, rev:0, profit:0, roi:0
    });
    saveState(true);
    render();
    showToast(`«${item.name}» перенесён на лист ${fmtDM(nextDayKey)} (с пустыми показателями)`);
  }

  // ---- Feed popup (auto-stamps Date Feed when the text actually changes) ----
  function openFeedEditor(id){
    const data = creoDayData();
    const item = data.creatives.find(c=>c.id===id);
    if(!item) return;
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>Feed — ${escapeHtml(item.name||'—')}</h3><p class="muted" style="font-size:12px;margin-top:-8px;">Date Feed проставится сама, как только вы измените текст.</p>`;
    const field = document.createElement('div'); field.className='field';
    const textarea = document.createElement('textarea');
    textarea.rows = 4;
    textarea.style.cssText = 'padding:9px 10px; border:1px solid var(--border); border-radius:6px; font-size:14px; background:var(--panel-2); color:var(--text); font-family:inherit; resize:vertical;';
    textarea.value = item.feed || '';
    field.appendChild(textarea);
    modal.appendChild(field);
    if(item.dateFeed){
      const dateNote = document.createElement('div');
      dateNote.className = 'muted'; dateNote.style.fontSize='11.5px';
      dateNote.textContent = 'Последнее обновление: ' + item.dateFeed;
      modal.appendChild(dateNote);
    }
    const actions = document.createElement('div'); actions.className='modal-actions';
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', ()=>document.body.removeChild(overlay));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      const newVal = textarea.value.trim();
      if(newVal !== (item.feed||'')){
        item.feed = newVal;
        item.dateFeed = nowStamp();
      }
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    textarea.focus();
  }

  // ---- click-to-change status (Active / Off + reason) ----
  function openCreativeStatusEditor(id){
    const data = creoDayData();
    const item = data.creatives.find(c=>c.id===id);
    if(!item) return;
    let pendingStatus = item.status || 'active';

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal'; modal.style.maxWidth = '340px';
    modal.innerHTML = `<h3>Статус — ${escapeHtml(item.name||'—')}</h3>`;

    const toggleRow = document.createElement('div');
    toggleRow.style.cssText = 'display:flex; gap:8px; margin-bottom:14px;';
    const activeBtn = document.createElement('button');
    const offBtn = document.createElement('button');
    function paintToggle(){
      activeBtn.style.cssText = `flex:1; padding:9px; border-radius:6px; cursor:pointer; font-weight:700; font-size:13px; border:1px solid ${CREO_STATUS.active.color}; background:${pendingStatus==='active'?CREO_STATUS.active.color+'33':'transparent'}; color:${CREO_STATUS.active.color};`;
      offBtn.style.cssText = `flex:1; padding:9px; border-radius:6px; cursor:pointer; font-weight:700; font-size:13px; border:1px solid ${CREO_STATUS.off.color}; background:${pendingStatus==='off'?CREO_STATUS.off.color+'33':'transparent'}; color:${CREO_STATUS.off.color};`;
    }
    activeBtn.type='button'; activeBtn.textContent = 'Активен';
    offBtn.type='button'; offBtn.textContent = 'Офф';
    activeBtn.addEventListener('click', ()=>{ pendingStatus='active'; paintToggle(); });
    offBtn.addEventListener('click', ()=>{ pendingStatus='off'; paintToggle(); reasonInput.focus(); });
    paintToggle();
    toggleRow.appendChild(activeBtn); toggleRow.appendChild(offBtn);
    modal.appendChild(toggleRow);

    const field = document.createElement('div'); field.className='field';
    field.innerHTML = `<label>Причина офф (коротко)</label>`;
    const reasonInput = document.createElement('input');
    reasonInput.placeholder = 'например, слабый CTR';
    reasonInput.value = item.offReason || '';
    field.appendChild(reasonInput);
    modal.appendChild(field);

    const actions = document.createElement('div'); actions.className='modal-actions';
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', ()=>document.body.removeChild(overlay));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      item.status = pendingStatus;
      item.offReason = pendingStatus === 'off' ? reasonInput.value.trim() : '';
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
  }

  // ---- paste-in-one-line stats (updates THIS day's row; pasting again just overwrites it,
  // it never creates or advances a day by itself) ----
  function openStatsPasteModal(id){
    const data = creoDayData();
    const item = data.creatives.find(c=>c.id===id);
    if(!item) return;
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>Вставить показатели — ${escapeHtml(item.name||'—')} (${fmtDM(currentCreoDay)})</h3>
      <p class="muted" style="font-size:12px;margin-top:-8px;">Вставьте строку в порядке: Spend, Uniq click, Cpuc, Leads, Cpl, Reg, Cpr, Purch, C.FD, Rev, Profit, Roi. Можно вставлять сколько угодно раз за день — это просто обновит эту же строку. Например:<br>
      <span style="color:var(--text-dim);">$560,31 1937 $0,29 491 $1,14 124 $4,52 15 $37,35 $810,00 $249,69 44,6%</span></p>`;
    const field = document.createElement('div'); field.className='field';
    const textarea = document.createElement('textarea');
    textarea.rows = 3;
    textarea.style.cssText = 'padding:9px 10px; border:1px solid var(--border); border-radius:6px; font-size:13px; background:var(--panel-2); color:var(--text); font-family:inherit; resize:vertical;';
    textarea.placeholder = 'Вставьте сюда всю строку показателей';
    field.appendChild(textarea);
    modal.appendChild(field);
    const preview = document.createElement('div');
    preview.style.cssText = 'font-size:11.5px; color:var(--text-dim); margin-top:6px; min-height:16px;';
    modal.appendChild(preview);
    textarea.addEventListener('input', ()=>{
      const parsed = parseStatsPaste(textarea.value);
      preview.textContent = parsed ? ('Распознано: ' + CREO_STAT_FIELDS.map(f=>CREO_STAT_LABELS[f]+'='+parsed[f]).join(', ')) : (textarea.value.trim() ? 'Не удалось распознать 12 чисел — проверьте строку' : '');
    });
    const actions = document.createElement('div'); actions.className='modal-actions';
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', ()=>document.body.removeChild(overlay));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Вставить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      const parsed = parseStatsPaste(textarea.value);
      if(!parsed){ showToast('Не удалось распознать 12 чисел в строке'); return; }
      Object.assign(item, parsed);
      saveState(true);
      render();
      document.body.removeChild(overlay);
      showToast('Показатели за ' + fmtDM(currentCreoDay) + ' обновлены');
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    textarea.focus();
  }

  function fmtStat(n, isMoney){
    const num = Number(n)||0;
    return isMoney ? ('$'+fmtPlain(num)) : (Number.isInteger(num) ? String(num) : fmtPlain(num));
  }

  function populateCreoFilterOptions(){
    const data = creoDayData();
    const geoSel = document.getElementById('creoGeoFilter');
    const cur = geoSel.value;
    geoSel.innerHTML = '<option value="">Все</option>' + data.geos.slice().sort((a,b)=>a.name.localeCompare(b.name)).map(g=>`<option value="${g.id}">${escapeHtml(g.name)}</option>`).join('');
    geoSel.value = cur;
  }

  function renderCreoDayBar(){
    document.getElementById('creoDayLabel').textContent = fmtDMY(currentCreoDay);
  }

  function renderCreoView(){
    if(!currentCreoDay) currentCreoDay = todayStr();
    renderCreoDayBar();
    const data = creoDayData();
    populateCreoFilterOptions();
    const search = (document.getElementById('creoSearch').value || '').toLowerCase().trim();
    const geoFilter = document.getElementById('creoGeoFilter').value;
    const osFilter = document.getElementById('creoOsFilter').value;

    let geos = data.geos.slice();
    if(geoFilter) geos = geos.filter(g=>g.id===geoFilter);

    let totalShown = 0;
    let html = '';

    geos.sort((a,b)=>a.name.localeCompare(b.name)).forEach(geo => {
      let creatives = data.creatives.filter(c=>c.geoId===geo.id);
      if(osFilter) creatives = creatives.filter(c=>c.os===osFilter);
      if(search){
        const geoMatches = geo.name.toLowerCase().includes(search);
        if(!geoMatches){
          creatives = creatives.filter(c =>
            (c.name||'').toLowerCase().includes(search) ||
            (c.feed||'').toLowerCase().includes(search)
          );
        }
      }
      if((geoFilter || osFilter || search) && creatives.length === 0){
        if(!(search && geo.name.toLowerCase().includes(search) && !osFilter)) return;
      }

      totalShown += creatives.length;
      const geoKey = 'geo:' + geo.id;
      const geoOpen = !collapsedCreoGroups.has(geoKey);
      html += `<div class="accs-group">
        <div class="accs-agent-header" data-group-key="${geoKey}">
          <span class="accs-caret ${geoOpen?'open':''}">▸</span>
          <span style="flex:1;">${escapeHtml(geo.name)} <span class="count">— ${creatives.length} креативов</span></span>
          <button type="button" class="accs-mini-btn add-creative-btn" data-geo-id="${geo.id}" title="Добавить креатив">+ Креатив</button>
          <button type="button" class="accs-mini-btn edit-geo-btn" data-geo-id="${geo.id}" title="Изменить">✎</button>
          <button type="button" class="accs-mini-btn del-geo-btn" data-geo-id="${geo.id}" title="Удалить">✕</button>
        </div>`;
      if(geoOpen){
        if(creatives.length === 0){
          html += `<div class="muted" style="padding:8px 12px 8px 30px; font-size:12px;">Нет креативов на этом дне — добавьте кнопкой «+ Креатив» выше.</div>`;
        }else{
          html += `<div class="creo-table-scroll record-scroll"><table class="creo-table record-table"><thead><tr>
            <th>Name</th><th>С какого дня</th><th>Feed</th><th>Date Feed</th><th>OS</th><th>Статус</th><th>Причина офф</th>
            <th>Spend</th><th>Uniq click</th><th>Cpuc</th><th>Leads</th><th>Cpl</th><th>Reg</th><th>Cpr</th>
            <th>Purch</th><th>C.FD</th><th>Rev</th><th>Profit</th><th>ROI%</th><th></th>
          </tr></thead><tbody>`;
          creatives.forEach(c => {
            const os = CREO_OS[c.os] || CREO_OS.all;
            const st = CREO_STATUS[c.status] || CREO_STATUS.active;
            const spend = Number(c.spend)||0, rev = Number(c.rev)||0;
            const profit = rev - spend;
            const roi = spend > 0 ? (profit / spend * 100) : 0;
            const profitColor = pnlColor(profit);
            html += `<tr data-creative-id="${c.id}">
              <td><strong>${escapeHtml(c.name||'—')}</strong></td>
              <td>${escapeHtml(fmtDM(c.firstSeenDate) || '—')}</td>
              <td><button type="button" class="creo-feed-btn feed-click" data-creative-id="${c.id}" title="${c.feed?escapeHtml(c.feed):'Добавить feed'}">${c.feed?escapeHtml(c.feed):'+ feed'}</button></td>
              <td>${escapeHtml(c.dateFeed||'—')}</td>
              <td><span class="os-badge" style="color:${os.color}; border-color:${os.color}; background:${os.color}22;">${os.label}</span></td>
              <td><button type="button" class="os-badge status-click" data-creative-id="${c.id}" style="color:${st.color}; border-color:${st.color}; background:${st.color}22; cursor:pointer; font-family:inherit;">${st.label}</button></td>
              <td>${c.status==='off' && c.offReason ? escapeHtml(c.offReason) : '<span class="muted">—</span>'}</td>
              <td>${fmtStat(c.spend,true)}</td>
              <td>${fmtStat(c.uniqClick,false)}</td>
              <td>${fmtStat(c.cpuc,true)}</td>
              <td>${fmtStat(c.leads,false)}</td>
              <td>${fmtStat(c.cpl,true)}</td>
              <td>${fmtStat(c.reg,false)}</td>
              <td>${fmtStat(c.cpr,true)}</td>
              <td>${fmtStat(c.purch,false)}</td>
              <td>${fmtStat(c.cfd,true)}</td>
              <td>${fmtStat(c.rev,true)}</td>
              <td style="color:${profitColor}; font-weight:700;">${fmtStat(profit,true)}</td>
              <td style="color:${profitColor}; font-weight:700;">${roi.toFixed(1)}%</td>
              <td>
                <button type="button" class="creo-paste-btn paste-stats-btn" data-creative-id="${c.id}">📋 Вставить</button>
                <button type="button" class="accs-mini-btn transfer-day-btn" data-creative-id="${c.id}" title="Перенести на следующий день">→ на завтра</button>
                <button type="button" class="accs-mini-btn edit-creative-btn" data-creative-id="${c.id}" title="Изменить">✎</button>
                <button type="button" class="accs-mini-btn del-creative-btn" data-creative-id="${c.id}" title="Удалить">✕</button>
              </td>
            </tr>`;
          });
          html += '</tbody></table></div>';
        }
      }
      html += '</div>';
    });

    document.getElementById('creoResultCount').textContent = `Найдено: ${totalShown}`;
    const wrap = document.getElementById('creoTreeWrap');
    wrap.innerHTML = html || '<div class="empty-state">На этом дне пока пусто. Начните с кнопки «+ Добавить гео» выше — или перенесите креатив с предыдущего дня.</div>';
  }

  function setupCreoDelegation(){
    const wrap = document.getElementById('creoTreeWrap');
    wrap.addEventListener('click', safe((e)=>{
      const addCreativeBtn = e.target.closest('.add-creative-btn');
      if(addCreativeBtn){ openCreativeEditor(addCreativeBtn.dataset.geoId, null); return; }
      const editGeoBtn = e.target.closest('.edit-geo-btn');
      if(editGeoBtn){ openCreoGeoEditor(editGeoBtn.dataset.geoId); return; }
      const delGeoBtn = e.target.closest('.del-geo-btn');
      if(delGeoBtn){ deleteCreoGeo(delGeoBtn.dataset.geoId); return; }

      const feedBtn = e.target.closest('.feed-click');
      if(feedBtn){ openFeedEditor(feedBtn.dataset.creativeId); return; }
      const statusBtn = e.target.closest('.status-click');
      if(statusBtn){ openCreativeStatusEditor(statusBtn.dataset.creativeId); return; }
      const transferBtn = e.target.closest('.transfer-day-btn');
      if(transferBtn){ transferCreativeToNextDay(transferBtn.dataset.creativeId); return; }
      const pasteBtn = e.target.closest('.paste-stats-btn');
      if(pasteBtn){ openStatsPasteModal(pasteBtn.dataset.creativeId); return; }
      const editCreativeBtn = e.target.closest('.edit-creative-btn');
      if(editCreativeBtn){ openCreativeEditor(null, editCreativeBtn.dataset.creativeId); return; }
      const delCreativeBtn = e.target.closest('.del-creative-btn');
      if(delCreativeBtn){ deleteCreative(delCreativeBtn.dataset.creativeId); return; }

      const groupHeader = e.target.closest('.accs-agent-header');
      if(groupHeader){
        const key = groupHeader.dataset.groupKey;
        if(collapsedCreoGroups.has(key)) collapsedCreoGroups.delete(key);
        else collapsedCreoGroups.add(key);
        renderCreoView();
        return;
      }
    }));
  }

  document.getElementById('addGeoBtn').addEventListener('click', safe(()=>openCreoGeoEditor(null)));
  document.getElementById('creoPrevDay').addEventListener('click', safe(()=>{
    currentCreoDay = subOneDay(currentCreoDay || todayStr());
    saveViewState();
    renderCreoView();
  }));
  document.getElementById('creoNextDay').addEventListener('click', safe(()=>{
    // browsing forward always works even if nothing was ever transferred — the day sheet
    // is created (empty) the moment you look at it
    currentCreoDay = addOneDay(currentCreoDay || todayStr());
    ensureCreoDay(currentCreoDay);
    saveViewState();
    renderCreoView();
  }));
  document.getElementById('creoTodayBtn').addEventListener('click', safe(()=>{
    currentCreoDay = todayStr();
    saveViewState();
    renderCreoView();
  }));
  ['creoSearch','creoGeoFilter','creoOsFilter'].forEach(id=>{
    document.getElementById(id).addEventListener('input', renderCreoView);
    document.getElementById(id).addEventListener('change', renderCreoView);
  });
  document.getElementById('clearCreoFiltersBtn').addEventListener('click', ()=>{
    ['creoSearch','creoGeoFilter','creoOsFilter'].forEach(id=>document.getElementById(id).value='');
    renderCreoView();
  });

  // ---------- CAMPAIGN SHEET (Creative -> Campaigns, day-sheets like CreoChecker, + duplication) ----------
  const CAMP_STATUS = {
    active: { label: 'Актив',   color: '#4caf6b' },
    reject: { label: 'Реджект', color: 'var(--danger)' },
    paused: { label: 'Пауза',   color: 'var(--amber)' }
  };
  let collapsedCampGroups = new Set();
  let currentCampDay = null; // always defaults to today on load

  function campData(){
    ensureReportsShape();
    if(!currentCampDay) currentCampDay = todayStr();
    if(!state.reports.campaign.days[currentCampDay]){
      state.reports.campaign.days[currentCampDay] = { geos: [], campaigns: [] };
    }
    const d = state.reports.campaign.days[currentCampDay];
    if(!Array.isArray(d.geos)) d.geos = [];
    if(!Array.isArray(d.campaigns)) d.campaigns = [];
    return d;
  }
  function ensureCampDay(dayKey){
    if(!state.reports.campaign.days[dayKey]){
      state.reports.campaign.days[dayKey] = { geos: [], campaigns: [] };
    }
    const d = state.reports.campaign.days[dayKey];
    if(!Array.isArray(d.geos)) d.geos = [];
    if(!Array.isArray(d.campaigns)) d.campaigns = [];
    return d;
  }

  // The historic data key is still `geos` for compatibility. In the interface these
  // records are creatives; each campaign inside a creative carries its own GEO.
  // ---- Creative CRUD ----
  function openCampGeoEditor(id){
    const isEdit = !!id;
    const data = campData();
    const item = isEdit ? data.geos.find(g=>g.id===id) : { id: uid(), name: '' };
    if(isEdit && !item) return;
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal'; modal.style.maxWidth = '320px';
    modal.innerHTML = `<h3>${isEdit ? 'Крео' : 'Новое крео'}</h3>`;
    const field = document.createElement('div'); field.className='field';
    field.innerHTML = `<label>Название крео</label>`;
    const nameInput = document.createElement('input');
    nameInput.placeholder = 'например, BOpassbak00082'; nameInput.value = item.name || '';
    field.appendChild(nameInput);
    modal.appendChild(field);
    const actions = document.createElement('div'); actions.className='modal-actions';
    if(isEdit){
      const delBtn = document.createElement('button');
      delBtn.className='btn btn-danger'; delBtn.textContent='Удалить'; delBtn.type='button';
      delBtn.addEventListener('click', safe(()=>{ document.body.removeChild(overlay); deleteCampGeo(id); }));
      actions.appendChild(delBtn);
    }
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      if(!nameInput.value.trim()){ showToast('Введите название крео'); return; }
      item.name = nameInput.value.trim();
      if(!isEdit) data.geos.push(item);
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    nameInput.addEventListener('keydown', (e)=>{ if(e.key==='Enter') saveBtn.click(); });
    nameInput.focus();
  }
  function deleteCampGeo(id){
    const data = campData();
    const item = data.geos.find(g=>g.id===id);
    if(!item) return;
    const campsUnder = data.campaigns.filter(c=>c.geoId===id);
    if(!confirm(`Удалить крео "${item.name}" (за ${fmtDM(currentCampDay)}) вместе с ${campsUnder.length} кампаниями? Другие дни это не затронет.`)) return;
    campsUnder.forEach(c => pushToTrash('campcampaign', {...c, _campDay: currentCampDay}, item.name + ' / ' + c.name));
    pushToTrash('campgeo', {...item, _campDay: currentCampDay}, item.name);
    data.campaigns = data.campaigns.filter(c=>c.geoId!==id);
    data.geos = data.geos.filter(g=>g.id!==id);
    saveState(true);
    render();
  }

  // ---- automation: collect FP/domain suggestions the user has already typed ----
  function collectCampAutocomplete(){
    const domains = new Set();
    const bids = new Set();
    const pixels = new Set();
    Object.values(state.reports.campaign.days || {}).forEach(day => {
      (day.campaigns||[]).forEach(c => {
        if(c.domain) domains.add(c.domain);
        if(c.bidBudget) bids.add(c.bidBudget);
        if(c.pixel) pixels.add(c.pixel);
      });
    });
    ((state.reports.accs && state.reports.accs.socs) || []).forEach(s => { if(s.pixel) pixels.add(s.pixel); });
    const fpNames = (state.fanpageRegistry || []).map(f=>f.name).filter(Boolean);
    const fpList = document.getElementById('fpAutocomplete');
    fpList.innerHTML = fpNames.map(n=>`<option value="${escapeHtml(n)}">`).join('');
    const domList = document.getElementById('domainAutocomplete');
    domList.innerHTML = Array.from(domains).map(n=>`<option value="${escapeHtml(n)}">`).join('');
    const bidList = document.getElementById('bidBudgetAutocomplete');
    bidList.innerHTML = Array.from(bids).map(n=>`<option value="${escapeHtml(n)}">`).join('');
    const pixelList = document.getElementById('pixelAutocomplete');
    pixelList.innerHTML = Array.from(pixels).map(n=>`<option value="${escapeHtml(n)}">`).join('');
  }

  // ---- Campaign CRUD ----
  function openCampaignEditor(geoId, id){
    const isEdit = !!id;
    const data = campData();
    const item = isEdit ? data.campaigns.find(c=>c.id===id) : {
      id: uid(), geoId, name:'', status:'active', comment:'', task:'',
      geo:'', bidBudget:'', adsetsCount:1, dateFeed: todayStr(),
      account:'', pixel:'', domain:'', fp:''
    };
    if(isEdit && !item) return;
    collectCampAutocomplete();

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>${isEdit?'Кампания':'Новая кампания'} <span class="muted" style="font-size:11px;font-weight:400;">— лист ${fmtDM(currentCampDay)}</span></h3>`;
    function field(label, input){
      const f = document.createElement('div'); f.className='field';
      f.innerHTML = `<label>${label}</label>`; f.appendChild(input); modal.appendChild(f); return f;
    }
    const nameInput = document.createElement('input'); nameInput.placeholder='название кампании'; nameInput.value = item.name || '';
    field('Название кампании', nameInput);
    const geoInput = document.createElement('input'); geoInput.placeholder='например, Bolivia'; geoInput.value = item.geo || item.creative || '';
    field('GEO', geoInput);
    const bidInput = document.createElement('input'); bidInput.placeholder='например, 1-1-1 500$ CBO bid100'; bidInput.value = item.bidBudget || '';
    bidInput.setAttribute('list', 'bidBudgetAutocomplete');
    field('БИД/Бюджет', bidInput);
    const adsetsInput = document.createElement('input'); adsetsInput.type='number'; adsetsInput.min='0'; adsetsInput.value = item.adsetsCount ?? 1;
    field('Кол-во адсетов', adsetsInput);
    const dateInput = document.createElement('input'); dateInput.type='date'; dateInput.value = item.dateFeed || currentCampDay;
    field('Дата залива', dateInput);
    const accountInput = document.createElement('input'); accountInput.placeholder='ID аккаунта / кабинета'; accountInput.value = item.account || item.cabinet || '';
    field('Аккаунт', accountInput);
    const pixelInput = document.createElement('input'); pixelInput.placeholder='ID пикселя'; pixelInput.value = item.pixel || '';
    pixelInput.setAttribute('list', 'pixelAutocomplete');
    field('Пиксель', pixelInput);
    const domainInput = document.createElement('input'); domainInput.placeholder='например, apple.com'; domainInput.value = item.domain || '';
    domainInput.setAttribute('list', 'domainAutocomplete');
    field('Домен', domainInput);
    const fpInput = document.createElement('input'); fpInput.placeholder='фанпейдж'; fpInput.value = item.fp || '';
    fpInput.setAttribute('list', 'fpAutocomplete');
    field('FP', fpInput);

    const actions = document.createElement('div'); actions.className='modal-actions';
    if(isEdit){
      const delBtn = document.createElement('button');
      delBtn.className='btn btn-danger'; delBtn.textContent='Удалить'; delBtn.type='button';
      delBtn.addEventListener('click', safe(()=>{ document.body.removeChild(overlay); deleteCampaign(id); }));
      actions.appendChild(delBtn);
    }
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      if(!nameInput.value.trim()){ showToast('Введите название кампании'); return; }
      item.name = nameInput.value.trim();
      item.geo = geoInput.value.trim();
      item.bidBudget = bidInput.value.trim();
      item.adsetsCount = Number(adsetsInput.value) || 0;
      item.dateFeed = dateInput.value || currentCampDay;
      item.account = accountInput.value.trim();
      item.pixel = pixelInput.value.trim();
      item.domain = domainInput.value.trim();
      item.fp = fpInput.value.trim();
      if(!isEdit) data.campaigns.push(item);
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    nameInput.focus();
  }
  function deleteCampaign(id){
    const data = campData();
    const item = data.campaigns.find(c=>c.id===id);
    if(!item) return;
    if(!confirm(`Удалить кампанию "${item.name}" с листа ${fmtDM(currentCampDay)}?`)) return;
    pushToTrash('campcampaign', {...item, _campDay: currentCampDay}, item.name + ' (' + fmtDM(currentCampDay) + ')');
    data.campaigns = data.campaigns.filter(c=>c.id!==id);
    saveState(true);
    render();
  }

  // ---- дублирование: в том же дне, или на завтра ----
  function duplicateCampaignSameDay(id){
    const data = campData();
    const item = data.campaigns.find(c=>c.id===id);
    if(!item) return;
    const copy = { ...item, id: uid(), name: item.name + ' (копия)' };
    data.campaigns.push(copy);
    saveState(true);
    render();
    showToast('Кампания продублирована');
  }
  function transferCampaignToNextDay(id){
    const today = campData();
    const item = today.campaigns.find(c=>c.id===id);
    if(!item) return;
    const nextDayKey = addOneDay(currentCampDay);
    const nextDay = ensureCampDay(nextDayKey);
    const geoName = (today.geos.find(g=>g.id===item.geoId) || {}).name || 'Без крео';
    let targetGeo = nextDay.geos.find(g=>g.name===geoName);
    if(!targetGeo){ targetGeo = { id: uid(), name: geoName }; nextDay.geos.push(targetGeo); }
    nextDay.campaigns.push({
      ...item, id: uid(), geoId: targetGeo.id, dateFeed: nextDayKey
    });
    saveState(true);
    render();
    showToast(`«${item.name}» перенесена на лист ${fmtDM(nextDayKey)}`);
  }

  // ---- click-to-edit: статус+коммент, задача ----
  function openCampStatusEditor(id){
    const data = campData();
    const item = data.campaigns.find(c=>c.id===id);
    if(!item) return;
    let pendingStatus = item.status || 'active';
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal'; modal.style.maxWidth = '360px';
    modal.innerHTML = `<h3>Статус — ${escapeHtml(item.name||'—')}</h3>`;
    const toggleRow = document.createElement('div');
    toggleRow.style.cssText = 'display:flex; gap:6px; margin-bottom:14px;';
    const buttons = {};
    Object.keys(CAMP_STATUS).forEach(key=>{
      const st = CAMP_STATUS[key];
      const btn = document.createElement('button');
      btn.type='button'; btn.textContent = st.label;
      buttons[key] = btn;
      btn.addEventListener('click', ()=>{ pendingStatus = key; paint(); });
      toggleRow.appendChild(btn);
    });
    function paint(){
      Object.keys(CAMP_STATUS).forEach(key=>{
        const st = CAMP_STATUS[key];
        buttons[key].style.cssText = `flex:1; padding:8px; border-radius:6px; cursor:pointer; font-weight:700; font-size:12.5px; border:1px solid ${st.color}; background:${pendingStatus===key?st.color+'33':'transparent'}; color:${st.color};`;
      });
    }
    paint();
    modal.appendChild(toggleRow);
    const field = document.createElement('div'); field.className='field';
    field.innerHTML = `<label>Коммент (коротко)</label>`;
    const commentInput = document.createElement('input');
    commentInput.placeholder = 'например, реджект 19.08 2:00';
    commentInput.value = item.comment || '';
    field.appendChild(commentInput);
    modal.appendChild(field);
    const actions = document.createElement('div'); actions.className='modal-actions';
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', ()=>document.body.removeChild(overlay));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      item.status = pendingStatus;
      item.comment = commentInput.value.trim();
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
  }
  function openCampTaskEditor(id){
    const data = campData();
    const item = data.campaigns.find(c=>c.id===id);
    if(!item) return;
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>Задача — ${escapeHtml(item.name||'—')}</h3>`;
    const field = document.createElement('div'); field.className='field';
    const textarea = document.createElement('textarea');
    textarea.rows = 4;
    textarea.style.cssText = 'padding:9px 10px; border:1px solid var(--border); border-radius:6px; font-size:14px; background:var(--panel-2); color:var(--text); font-family:inherit; resize:vertical;';
    textarea.value = item.task || '';
    field.appendChild(textarea);
    modal.appendChild(field);
    const actions = document.createElement('div'); actions.className='modal-actions';
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', ()=>document.body.removeChild(overlay));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      item.task = textarea.value.trim();
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    textarea.focus();
  }

  function populateCampFilterOptions(){
    const data = campData();
    const geoSel = document.getElementById('campGeoFilter');
    const cur = geoSel.value;
    geoSel.innerHTML = '<option value="">Все</option>' + data.geos.slice().sort((a,b)=>a.name.localeCompare(b.name)).map(g=>`<option value="${g.id}">${escapeHtml(g.name)}</option>`).join('');
    geoSel.value = cur;
  }

  function renderCampaignView(){
    if(!currentCampDay) currentCampDay = todayStr();
    document.getElementById('campDayLabel').textContent = fmtDMY(currentCampDay);
    const data = campData();
    populateCampFilterOptions();
    const search = (document.getElementById('campSearch').value || '').toLowerCase().trim();
    const geoFilter = document.getElementById('campGeoFilter').value;
    const statusFilter = document.getElementById('campStatusFilter').value;

    let geos = data.geos.slice();
    if(geoFilter) geos = geos.filter(g=>g.id===geoFilter);

    let totalShown = 0;
    let html = '';

    geos.sort((a,b)=>a.name.localeCompare(b.name)).forEach(geo => {
      let camps = data.campaigns.filter(c=>c.geoId===geo.id);
      if(statusFilter) camps = camps.filter(c=>c.status===statusFilter);
      if(search){
        const geoMatches = geo.name.toLowerCase().includes(search);
        if(!geoMatches){
          camps = camps.filter(c =>
            (c.name||'').toLowerCase().includes(search) ||
            (c.geo||c.creative||'').toLowerCase().includes(search) ||
            (c.account||c.cabinet||'').toLowerCase().includes(search) ||
            (c.domain||'').toLowerCase().includes(search) ||
            (c.fp||'').toLowerCase().includes(search) ||
            (c.task||'').toLowerCase().includes(search) ||
            (c.comment||'').toLowerCase().includes(search)
          );
        }
      }
      if((geoFilter || statusFilter || search) && camps.length === 0){
        if(!(search && geo.name.toLowerCase().includes(search) && !statusFilter)) return;
      }

      totalShown += camps.length;
      const totalAdsets = camps.reduce((s,c)=>s+(Number(c.adsetsCount)||0), 0);
      const geoKey = 'geo:' + geo.id;
      const geoOpen = !collapsedCampGroups.has(geoKey);
      html += `<div class="accs-group">
        <div class="accs-agent-header" data-group-key="${geoKey}">
          <span class="accs-caret ${geoOpen?'open':''}">▸</span>
          <span style="flex:1;">${escapeHtml(geo.name)} <span class="count">— ${camps.length} кампаний, ${totalAdsets} адсетов</span></span>
          <button type="button" class="accs-mini-btn add-camp-btn" data-geo-id="${geo.id}" title="Добавить кампанию">+ Кампания</button>
          <button type="button" class="accs-mini-btn edit-camp-geo-btn" data-geo-id="${geo.id}" title="Изменить крео">✎</button>
          <button type="button" class="accs-mini-btn del-camp-geo-btn" data-geo-id="${geo.id}" title="Удалить крео">✕</button>
        </div>`;
      if(geoOpen){
        if(camps.length === 0){
          html += `<div class="muted" style="padding:8px 12px 8px 30px; font-size:12px;">Нет кампаний на этом дне — добавьте кнопкой «+ Кампания» выше.</div>`;
        }else{
          html += `<div class="creo-table-scroll record-scroll"><table class="camp-table record-table"><thead><tr>
            <th>Название кампании</th><th>Статус / Коммент</th><th>Задача</th><th>GEO</th><th>БИД/Бюджет</th>
            <th>Кол-во адсетов</th><th>Дата залива</th><th>Аккаунт</th><th>Пиксель</th><th>Домен</th><th>FP</th><th></th>
          </tr></thead><tbody>`;
          camps.forEach(c => {
            const st = CAMP_STATUS[c.status] || CAMP_STATUS.active;
            const rowClass = c.status==='reject' ? 'camp-row-reject' : c.status==='paused' ? 'camp-row-paused' : 'camp-row-active';
            const domainHtml = c.domain
              ? `<a class="camp-domain-link" href="${c.domain.match(/^https?:\/\//) ? escapeHtml(c.domain) : 'https://'+escapeHtml(c.domain)}" target="_blank" rel="noopener">${escapeHtml(c.domain)}</a>`
              : '<span class="muted">—</span>';
            html += `<tr data-campaign-id="${c.id}" class="${rowClass}">
              <td><strong>${escapeHtml(c.name||'—')}</strong></td>
              <td>
                <button type="button" class="os-badge status-camp-click" data-campaign-id="${c.id}" style="color:${st.color}; border-color:${st.color}; background:${st.color}22; cursor:pointer; font-family:inherit;">${st.label}</button>
                ${c.comment ? `<div class="muted" style="font-size:10.5px; margin-top:2px;">${escapeHtml(c.comment)}</div>` : ''}
              </td>
              <td><button type="button" class="camp-task-btn task-click" data-campaign-id="${c.id}" title="${c.task?escapeHtml(c.task):'Добавить задачу'}">${c.task?escapeHtml(c.task):'+ задача'}</button></td>
              <td>${escapeHtml(c.geo||c.creative||'—')}</td>
              <td>${escapeHtml(c.bidBudget||'—')}</td>
              <td>${Number(c.adsetsCount)||0}</td>
              <td>${escapeHtml(fmtDMY(c.dateFeed)||'—')}</td>
              <td>${escapeHtml(c.account||c.cabinet||'—')}</td>
              <td>${escapeHtml(c.pixel||'—')}</td>
              <td>${domainHtml}</td>
              <td>${escapeHtml(c.fp||'—')}</td>
              <td>
                <button type="button" class="accs-mini-btn dup-same-day-btn" data-campaign-id="${c.id}" title="Дублировать в этом же дне">⧉ Дубль</button>
                <button type="button" class="accs-mini-btn transfer-camp-day-btn" data-campaign-id="${c.id}" title="Перенести на следующий день">→ на завтра</button>
                <button type="button" class="accs-mini-btn edit-camp-btn" data-campaign-id="${c.id}" title="Изменить">✎</button>
                <button type="button" class="accs-mini-btn del-camp-btn" data-campaign-id="${c.id}" title="Удалить">✕</button>
              </td>
            </tr>`;
          });
          html += '</tbody></table></div>';
        }
      }
      html += '</div>';
    });

    document.getElementById('campResultCount').textContent = `Найдено: ${totalShown}`;
    const wrap = document.getElementById('campTreeWrap');
    wrap.innerHTML = html || '<div class="empty-state">На этом дне пока пусто. Начните с кнопки «+ Добавить крео» выше — или перенесите кампанию с предыдущего дня.</div>';
  }

  function setupCampaignDelegation(){
    const wrap = document.getElementById('campTreeWrap');
    wrap.addEventListener('click', safe((e)=>{
      const addCampBtn = e.target.closest('.add-camp-btn');
      if(addCampBtn){ openCampaignEditor(addCampBtn.dataset.geoId, null); return; }
      const editGeoBtn = e.target.closest('.edit-camp-geo-btn');
      if(editGeoBtn){ openCampGeoEditor(editGeoBtn.dataset.geoId); return; }
      const delGeoBtn = e.target.closest('.del-camp-geo-btn');
      if(delGeoBtn){ deleteCampGeo(delGeoBtn.dataset.geoId); return; }

      const statusBtn = e.target.closest('.status-camp-click');
      if(statusBtn){ openCampStatusEditor(statusBtn.dataset.campaignId); return; }
      const taskBtn = e.target.closest('.task-click');
      if(taskBtn){ openCampTaskEditor(taskBtn.dataset.campaignId); return; }
      const dupBtn = e.target.closest('.dup-same-day-btn');
      if(dupBtn){ duplicateCampaignSameDay(dupBtn.dataset.campaignId); return; }
      const transferBtn = e.target.closest('.transfer-camp-day-btn');
      if(transferBtn){ transferCampaignToNextDay(transferBtn.dataset.campaignId); return; }
      const editCampBtn = e.target.closest('.edit-camp-btn');
      if(editCampBtn){ openCampaignEditor(null, editCampBtn.dataset.campaignId); return; }
      const delCampBtn = e.target.closest('.del-camp-btn');
      if(delCampBtn){ deleteCampaign(delCampBtn.dataset.campaignId); return; }

      const groupHeader = e.target.closest('.accs-agent-header');
      if(groupHeader){
        const key = groupHeader.dataset.groupKey;
        if(collapsedCampGroups.has(key)) collapsedCampGroups.delete(key);
        else collapsedCampGroups.add(key);
        renderCampaignView();
        return;
      }
    }));
  }

  document.getElementById('addCampGeoBtn').addEventListener('click', safe(()=>openCampGeoEditor(null)));
  document.getElementById('campPrevDay').addEventListener('click', safe(()=>{
    currentCampDay = subOneDay(currentCampDay || todayStr());
    saveViewState();
    renderCampaignView();
  }));
  document.getElementById('campNextDay').addEventListener('click', safe(()=>{
    currentCampDay = addOneDay(currentCampDay || todayStr());
    ensureCampDay(currentCampDay);
    saveViewState();
    renderCampaignView();
  }));
  document.getElementById('campTodayBtn').addEventListener('click', safe(()=>{
    currentCampDay = todayStr();
    saveViewState();
    renderCampaignView();
  }));
  ['campSearch','campGeoFilter','campStatusFilter'].forEach(id=>{
    document.getElementById(id).addEventListener('input', renderCampaignView);
    document.getElementById(id).addEventListener('change', renderCampaignView);
  });
  document.getElementById('clearCampFiltersBtn').addEventListener('click', ()=>{
    ['campSearch','campGeoFilter','campStatusFilter'].forEach(id=>document.getElementById(id).value='');
    renderCampaignView();
  });

  // ---------- ШИФР GEO (flat reference table: Geo / Solo / Europe — no day-splitting, it's a lookup) ----------
  function openGeoCipherEditor(id){
    const isEdit = !!id;
    const item = isEdit ? state.reports.geoCipher.find(g=>g.id===id) : { id: uid(), geo:'', solo:'', europe:'' };
    if(isEdit && !item) return;

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal'; modal.style.maxWidth = '360px';
    modal.innerHTML = `<h3>${isEdit?'GEO':'Новое GEO'}</h3>`;
    function field(label, input){
      const f = document.createElement('div'); f.className='field';
      f.innerHTML = `<label>${label}</label>`; f.appendChild(input); modal.appendChild(f); return f;
    }
    const geoInput = document.createElement('input'); geoInput.placeholder='например, Bolivia'; geoInput.value = item.geo || '';
    field('Geo', geoInput);
    const soloInput = document.createElement('input'); soloInput.placeholder='например, BO'; soloInput.value = item.solo || '';
    field('Solo (шифр для наименований)', soloInput);
    const europeInput = document.createElement('input'); europeInput.placeholder='впишите значение'; europeInput.value = item.europe || '';
    field('Europe', europeInput);

    const actions = document.createElement('div'); actions.className='modal-actions';
    if(isEdit){
      const delBtn = document.createElement('button');
      delBtn.className='btn btn-danger'; delBtn.textContent='Удалить'; delBtn.type='button';
      delBtn.addEventListener('click', safe(()=>{ document.body.removeChild(overlay); deleteGeoCipher(id); }));
      actions.appendChild(delBtn);
    }
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      if(!geoInput.value.trim()){ showToast('Введите Geo'); return; }
      item.geo = geoInput.value.trim();
      item.solo = soloInput.value.trim();
      item.europe = europeInput.value.trim();
      if(!isEdit) state.reports.geoCipher.push(item);
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    geoInput.focus();
  }
  function deleteGeoCipher(id){
    const item = state.reports.geoCipher.find(g=>g.id===id);
    if(!item) return;
    if(!confirm(`Удалить GEO "${item.geo}"?`)) return;
    pushToTrash('geocipher', item, item.geo);
    state.reports.geoCipher = state.reports.geoCipher.filter(g=>g.id!==id);
    saveState(true);
    render();
  }

  function setupGeoCipherDelegation(){
    const wrap = document.getElementById('geoCipherTableWrap');
    wrap.addEventListener('click', safe((e)=>{
      const editBtn = e.target.closest('.edit-gc');
      const delBtn = e.target.closest('.del-gc');
      if(!editBtn && !delBtn) return;
      const tr = e.target.closest('tr');
      if(!tr) return;
      const id = tr.dataset.gcId;
      if(editBtn){ openGeoCipherEditor(id); }
      else if(delBtn){ deleteGeoCipher(id); }
    }));
  }

  function renderGeoCipherView(){
    const search = (document.getElementById('gcSearch').value || '').toLowerCase().trim();

    let rows = state.reports.geoCipher.slice();
    if(search){
      rows = rows.filter(g =>
        (g.geo||'').toLowerCase().includes(search) ||
        (g.solo||'').toLowerCase().includes(search) ||
        (g.europe||'').toLowerCase().includes(search)
      );
    }
    rows.sort((a,b)=>a.geo.localeCompare(b.geo));

    document.getElementById('gcResultCount').textContent = `Найдено: ${rows.length}`;
    const wrap = document.getElementById('geoCipherTableWrap');
    if(rows.length === 0){
      wrap.innerHTML = '<div class="empty-state">Пока пусто. Добавьте GEO кнопкой выше.</div>';
      return;
    }
    let html = '<table class="record-table"><thead><tr><th>Geo</th><th>Solo</th><th>Europe</th><th>Действия</th></tr></thead><tbody>';
    rows.forEach(g => {
      const europeHtml = g.europe ? `<span class="badge-layer">${escapeHtml(g.europe)}</span>` : '<span class="muted">—</span>';
      html += `<tr data-gc-id="${g.id}">
        <td><span class="badge-fan">${escapeHtml(g.geo)}</span></td>
        <td>${g.solo ? `<span class="badge-cre">${escapeHtml(g.solo)}</span>` : '<span class="muted">—</span>'}</td>
        <td>${europeHtml}</td>
        <td class="row-actions">
          <button class="btn-plain edit-gc" type="button">✎ Изм.</button>
          <button class="btn-danger del-gc" type="button">✕ Удалить</button>
        </td>
      </tr>`;
    });
    html += '</tbody></table>';
    wrap.innerHTML = html;
  }

  document.getElementById('addGeoCipherBtn').addEventListener('click', safe(()=>openGeoCipherEditor(null)));
  ['gcSearch'].forEach(id=>{
    document.getElementById(id).addEventListener('input', renderGeoCipherView);
    document.getElementById(id).addEventListener('change', renderGeoCipherView);
  });
  document.getElementById('clearGcFiltersBtn').addEventListener('click', ()=>{
    ['gcSearch'].forEach(id=>document.getElementById(id).value='');
    renderGeoCipherView();
  });

  // ---------- DASHBOARD (read-only overview, computed live from current state) ----------
  // ---------- TASKS (Trello-style board for delegating work to the assistant) ----------
  const TASK_COLUMNS = [
    { key: 'todo', label: 'To Do' },
    { key: 'in_progress', label: 'In Progress' },
    { key: 'confirm', label: 'Подтвердить выполнение' },
    { key: 'done', label: 'Done' }
  ];

  function tasksData(){ ensureReportsShape(); return state.reports.tasks; }
  function canEditExistingTasks(){
    const user=window.currentUser;
    return !user || user.role==='admin' || user.permissions?.tasks!==false;
  }

  let serverClockOffset = 0;
  function appNow(){ return new Date(Date.now() + serverClockOffset); }
  function kyivDateFor(date){
    const parts = new Intl.DateTimeFormat('en', { timeZone:'Europe/Kyiv', year:'numeric', month:'2-digit', day:'2-digit' })
      .formatToParts(date).reduce((out, p)=>{ out[p.type]=p.value; return out; }, {});
    return `${parts.year}-${parts.month}-${parts.day}`;
  }
  function kyivDate(){ return kyivDateFor(appNow()); }
  async function syncServerClock(){
    const response = await fetch('/api/time', { credentials:'include', cache:'no-store' });
    if(!response.ok) throw new Error('Не удалось получить время сервера');
    const data = await response.json();
    const serverMs = new Date(data.now).getTime();
    if(Number.isFinite(serverMs)) serverClockOffset = serverMs - Date.now();
    if(currentView === 'tasks') refreshReminderCountdowns();
  }
  function monthKeyFromDate(date){ return String(date || '').slice(0, 7); }
  function taskIsDailyDone(task){ return !!task.dailyReminder && task.completedForDate === kyivDate(); }
  // Finished one-off tasks go to archive when the next month starts. Daily tasks remain
  // current: their completion applies only to the Kiev calendar day.
  function taskIsArchived(task){
    return !task.dailyReminder && task.column === 'done' &&
      !!task.completedAt && monthKeyFromDate(task.completedAt) < monthKeyFromDate(kyivDate());
  }
  function visibleTaskColumn(task){
    if(task.dailyReminder && taskIsDailyDone(task)) return 'done';
    if(task.dailyReminder && task.column === 'done') return 'todo';
    return task.column || 'todo';
  }

  function kyivClock(){
    return new Intl.DateTimeFormat('en', { timeZone:'Europe/Kyiv', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23' })
      .formatToParts(appNow()).reduce((out, p)=>{ out[p.type]=p.value; return out; }, {});
  }
  function dailyDueSeconds(task){
    const [hours, minutes] = String(task.reminderTime || '10:00').split(':').map(Number);
    return Number.isInteger(hours) && Number.isInteger(minutes) ? hours * 3600 + minutes * 60 : null;
  }
  function currentKyivSeconds(){
    const now = kyivClock();
    return Number(now.hour) * 3600 + Number(now.minute) * 60 + Number(now.second);
  }
  function reminderCountdown(task){
    if(!task.dailyReminder) return '';
    if(task.remindersEnabled === false) return 'Напоминания выключены';
    const manualStartedAt = Date.parse(task.manualReminderStartedAt || '');
    if(Number.isFinite(manualStartedAt)){
      const cycle = 5 * 60 * 1000;
      const elapsed = appNow().getTime() - manualStartedAt;
      const next = elapsed < cycle ? cycle - elapsed : cycle - (elapsed % cycle);
      const seconds = Math.max(0, Math.ceil(next / 1000));
      return `Таймер: ${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;
    }
    const due = dailyDueSeconds(task);
    if(due == null) return '';
    const current = currentKyivSeconds();
    let seconds;
    if(taskIsDailyDone(task)) seconds = due + 86400 - current;
    else if(current < due) seconds = due - current;
    else {
      const sinceDue = current - due;
      seconds = 300 - (sinceDue % 300);
      if(seconds === 300) seconds = 0;
    }
    const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), s = seconds % 60;
    const formatted = h ? `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}` : `${m}:${String(s).padStart(2,'0')}`;
    if(taskIsDailyDone(task)) return `Следующее завтра: ${formatted}`;
    return seconds === 0 ? 'Напоминание сейчас' : `До напоминания: ${formatted}`;
  }
  function refreshReminderCountdowns(){
    if(currentView !== 'tasks') return;
    document.querySelectorAll('[data-reminder-countdown]').forEach(el=>{
      const task = tasksData().find(t=>t.id===el.dataset.reminderCountdown);
      if(task) el.textContent = reminderCountdown(task);
    });
  }

  function renderDailyTasks(tasks, matches){
    const role=window.currentUser?.role||'admin';
    const canManageTasks=role==='admin';
    const canCompleteDaily=['admin','buyer','assistant'].includes(role);
    const canStartDailyTimer=role==='admin'||role==='buyer';
    const wrap = document.getElementById('dailyTasksWrap');
    const dailyTasks = tasks.filter(t=>t.dailyReminder).filter(matches);
    const cards = dailyTasks.map(t=>{
      const done = taskIsDailyDone(t);
      return `<div class="daily-task-card" data-task-id="${t.id}">
        <div class="daily-task-card-title">${escapeHtml(t.title)}</div>
        ${t.description ? `<div class="daily-task-card-desc">${escapeHtml(t.description)}</div>` : ''}
        <div class="task-meta"><span class="task-reminder-badge">⏰ ${escapeHtml(t.reminderTime||'10:00')} Киев</span><span class="task-countdown" data-reminder-countdown="${t.id}">${escapeHtml(reminderCountdown(t))}</span></div>
        <div class="daily-task-actions" style="margin-top:8px;">
          ${canCompleteDaily ? `<button type="button" class="task-complete-btn daily-complete-btn" data-task-id="${t.id}" ${done?'disabled':''}>${done?'✓ Выполнено':'✓ Выполнить'}</button>` : ''}
          ${canManageTasks ? `
          <button type="button" class="task-reminder-toggle ${t.remindersEnabled === false ? '' : 'on'} daily-reminder-toggle" data-task-id="${t.id}">${t.remindersEnabled === false ? '🔕 Выкл.' : '🔔 Вкл.'}</button>
          ` : ''}
          ${canStartDailyTimer ? `
          <button type="button" class="timer-lever ${t.manualReminderStartedAt ? 'on' : ''} daily-timer-lever" data-task-id="${t.id}" ${t.manualReminderStartedAt ? 'disabled' : ''}><span class="lever-dot"></span>${t.manualReminderStartedAt ? 'Таймер запущен' : 'Запустить 5 мин'}</button>
          ` : ''}
          ${done ? '<span class="daily-task-done">Готово сегодня</span>' : ''}
        </div>
      </div>`;
    }).join('');
    wrap.innerHTML = `<section class="daily-tasks-panel"><div class="daily-tasks-title"><span>⏰ Ежедневные задачи</span>${canManageTasks?'<button type="button" class="btn btn-ghost daily-add-btn" style="padding:5px 8px;">+ Добавить</button>':''}</div><div class="daily-tasks-list">${cards || '<div class="tasks-empty">Нет ежедневных задач</div>'}</div></section>`;
  }

  function openTaskEditor(id, dailyPreset){
    const isEdit = !!id;
    const canManageDaily=!window.currentUser||window.currentUser.role==='admin';
    const tasks = tasksData();
    const item = isEdit ? tasks.find(t=>t.id===id) : { id: uid(), title:'', description:'', column:'todo', createdAt: Date.now(), dailyReminder:!!dailyPreset, remindersEnabled:!!dailyPreset, reminderTime:'10:00' };
    if(isEdit && !item) return;

    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    const modal = document.createElement('div');
    modal.className = 'modal';
    modal.innerHTML = `<h3>${isEdit?'Задача':'Новая задача'}</h3>`;
    const titleField = document.createElement('div'); titleField.className='field';
    titleField.innerHTML = `<label>Название</label>`;
    const titleInput = document.createElement('input');
    titleInput.placeholder = 'например, Проверить крео по Bolivia';
    titleInput.value = item.title || '';
    titleField.appendChild(titleInput);
    modal.appendChild(titleField);

    const descField = document.createElement('div'); descField.className='field';
    descField.innerHTML = `<label>Описание (необязательно)</label>`;
    const descArea = document.createElement('textarea');
    descArea.rows = 4;
    descArea.style.cssText = 'padding:9px 10px; border:1px solid var(--border); border-radius:6px; font-size:14px; background:var(--panel-2); color:var(--text); font-family:inherit; resize:vertical;';
    descArea.value = item.description || '';
    descField.appendChild(descArea);
    modal.appendChild(descField);

    const reminderField = document.createElement('div'); reminderField.className='field';
    reminderField.innerHTML = `<label style="display:flex; gap:8px; align-items:center; text-transform:none; letter-spacing:0; font-size:13px;"><input type="checkbox"> Ежедневное напоминание</label><div class="muted" style="font-size:11px; margin-top:4px;">После указанного времени Telegram пишет каждые 5 минут, пока задача не отмечена выполненной. Время Киева.</div>`;
    const reminderCheck = reminderField.querySelector('input');
    reminderCheck.checked = !!item.dailyReminder;
    const timeInput = document.createElement('input'); timeInput.type='time'; timeInput.value=item.reminderTime||'10:00';
    timeInput.style.cssText='margin-top:8px; padding:8px; border:1px solid var(--border); border-radius:6px; background:var(--panel-2); color:var(--text);';
    timeInput.disabled = !reminderCheck.checked;
    reminderCheck.addEventListener('change', ()=>{ timeInput.disabled=!reminderCheck.checked; });
    reminderField.appendChild(timeInput);
    if(canManageDaily) modal.appendChild(reminderField);

    const actions = document.createElement('div'); actions.className='modal-actions';
    if(isEdit && (!window.currentUser || window.currentUser.role==='admin')){
      const delBtn = document.createElement('button');
      delBtn.className='btn btn-danger'; delBtn.textContent='Удалить'; delBtn.type='button';
      delBtn.addEventListener('click', safe(()=>{ document.body.removeChild(overlay); deleteTask(id); }));
      actions.appendChild(delBtn);
    }
    const spacer = document.createElement('div'); spacer.className='spacer'; actions.appendChild(spacer);
    const cancelBtn = document.createElement('button'); cancelBtn.className='btn btn-plain'; cancelBtn.textContent='Отмена'; cancelBtn.type='button';
    cancelBtn.addEventListener('click', safe(()=>document.body.removeChild(overlay)));
    actions.appendChild(cancelBtn);
    const saveBtn = document.createElement('button'); saveBtn.className='btn btn-fan'; saveBtn.textContent='Сохранить'; saveBtn.type='button';
    saveBtn.addEventListener('click', safe(()=>{
      if(!titleInput.value.trim()){ showToast('Введите название задачи'); return; }
      item.title = titleInput.value.trim();
      item.description = descArea.value.trim();
      item.dailyReminder = reminderCheck.checked;
      item.remindersEnabled = reminderCheck.checked ? item.remindersEnabled !== false : false;
      item.reminderTime = timeInput.value || '10:00';
      if(!isEdit) tasks.push(item);
      saveState(true);
      render();
      document.body.removeChild(overlay);
    }));
    actions.appendChild(saveBtn);
    modal.appendChild(actions);
    mountWorkspaceModal(overlay,modal);
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e)=>{ if(e.target===overlay) document.body.removeChild(overlay); });
    titleInput.focus();
  }

  function deleteTask(id){
    const tasks = tasksData();
    const item = tasks.find(t=>t.id===id);
    if(!item) return;
    if(!confirm(`Удалить задачу "${item.title}"?`)) return;
    pushToTrash('task', item, item.title);
    state.reports.tasks = tasks.filter(t=>t.id!==id);
    saveState(true);
    render();
  }

  function moveTask(id, direction){
    const tasks = tasksData();
    const item = tasks.find(t=>t.id===id);
    if(!item) return;
    const idx = TASK_COLUMNS.findIndex(c=>c.key===visibleTaskColumn(item));
    const newIdx = idx + direction;
    if(newIdx < 0 || newIdx >= TASK_COLUMNS.length) return;
    item.column = TASK_COLUMNS[newIdx].key;
    if(item.dailyReminder && newIdx === TASK_COLUMNS.length-1) item.completedForDate = kyivDate();
    if(newIdx === TASK_COLUMNS.length-1) item.completedAt = kyivDate();
    if(newIdx !== TASK_COLUMNS.length-1) { delete item.completedAt; if(item.dailyReminder) delete item.completedForDate; }
    saveState(true);
    render();
  }

  function completeTask(id){
    const item = tasksData().find(t=>t.id===id);
    if(!item) return;
    item.column = 'done';
    item.completedAt = kyivDate();
    if(item.dailyReminder){
      // Completing a daily item always completes the current Kyiv calendar day.
      // Its countdown then advances to tomorrow, even when it was completed early.
      item.completedForDate = kyivDate();
      delete item.manualReminderStartedAt;
    }
    saveState(true);
    render();
  }

  function toggleTaskReminders(id){
    const item = tasksData().find(t=>t.id===id);
    if(!item || !item.dailyReminder) return;
    item.remindersEnabled = item.remindersEnabled === false;
    if(item.remindersEnabled === false) delete item.manualReminderStartedAt;
    saveState(true);
    render();
  }

  function startTaskReminderTimer(id, button){
    if(button) button.disabled = true;
    window.entitiesApi.startTaskReminderTimer(id).then(result=>{
      const item = tasksData().find(t=>t.id===id);
      if(item){
        item.manualReminderStartedAt = result.startedAt;
        item.remindersEnabled = true;
        delete item.completedForDate;
        delete item.completedAt;
        if(item.column==='done') item.column='todo';
        saveState(true);
      }
      render();
      showToast(result.reactivated?'Задача снова активна: напоминание через 5 минут':'Таймер запущен: первое напоминание через 5 минут');
    }).catch(e=>{
      showErrorBanner(e.message || 'Не удалось запустить таймер');
    }).finally(()=>{
      if(button) button.disabled = false;
    });
  }

  function renderTasksView(){
    const role=window.currentUser?.role||'admin';
    const canManageTasks=role==='admin';
    const canConfirmTasks=role==='admin'||role==='buyer';
    const tasks = tasksData();
    const wrap = document.getElementById('tasksBoardWrap');
    const search = (document.getElementById('taskSearchInput').value || '').trim().toLowerCase();
    const filter = document.getElementById('taskViewFilter').value || 'active';
    const matches = t => !search || `${t.title||''}\n${t.description||''}`.toLowerCase().includes(search);
    const archiveTasks = tasks.filter(taskIsArchived).filter(matches);
    const activeTasks = tasks.filter(t=>!t.dailyReminder && !taskIsArchived(t)).filter(matches);
    const shown = filter === 'archive' ? [] : activeTasks;
    renderDailyTasks(tasks, matches);
    let html = '<div class="tasks-board">';
    TASK_COLUMNS.forEach((col, colIdx) => {
      const colTasks = shown.filter(t=>visibleTaskColumn(t)===col.key);
      html += `<div class="tasks-column">
        <div class="tasks-column-header"><span>${escapeHtml(col.label)}</span><span class="count">${colTasks.length}</span></div>`;
      if(colTasks.length === 0){
        html += `<div class="tasks-empty">Пусто</div>`;
      }else{
        colTasks.forEach(t => {
          html += `<div class="task-card" data-task-id="${t.id}">
            <div class="task-title">${escapeHtml(t.title)}</div>
            ${t.description ? `<div class="task-desc">${escapeHtml(t.description)}</div>` : ''}
            <div class="task-meta">${t.dailyReminder ? `<span class="task-reminder-badge">⏰ ежедневно ${escapeHtml(t.reminderTime||'10:00')} Киев</span><span class="task-countdown" data-reminder-countdown="${t.id}">${escapeHtml(reminderCountdown(t))}</span>` : ''}</div>
            <div class="task-move-row">
              <button type="button" class="task-move-btn move-left-btn" data-task-id="${t.id}" ${colIdx===0?'disabled':''} title="Назад">←</button>
              <button type="button" class="task-move-btn move-right-btn" data-task-id="${t.id}" ${colIdx>=TASK_COLUMNS.length-2?'disabled':''} title="Вперёд">→</button>
              ${canConfirmTasks && col.key==='confirm' ? `<button type="button" class="task-complete-btn complete-task-btn" data-task-id="${t.id}">✓ Подтвердить</button>` : ''}
              ${canManageTasks && t.dailyReminder ? `<button type="button" class="task-reminder-toggle ${t.remindersEnabled === false ? '' : 'on'}" data-task-id="${t.id}" title="Включить или выключить напоминания">${t.remindersEnabled === false ? '🔕 Выкл.' : '🔔 Вкл.'}</button>` : ''}
              ${canManageTasks?`<button type="button" class="task-del-btn" data-task-id="${t.id}" title="Удалить">✕</button>`:''}
            </div>
          </div>`;
        });
      }
      html += '</div>';
    });
    html += '</div>';
    if(filter !== 'active'){
      html += `<details class="tasks-archive" ${filter==='archive'?'open':''}><summary>Архив выполненных задач (${archiveTasks.length})</summary>`;
      html += archiveTasks.length ? archiveTasks.map(t=>`<div class="task-card" data-task-id="${t.id}" style="margin-top:10px;"><div class="task-title">${escapeHtml(t.title)}</div>${t.description ? `<div class="task-desc">${escapeHtml(t.description)}</div>` : ''}<div class="task-meta">Выполнено: ${escapeHtml(t.completedAt||'—')}</div></div>`).join('') : '<div class="tasks-empty">В архиве ничего не найдено</div>';
      html += '</details>';
    }
    wrap.innerHTML = html;
    setTasksSection(tasksSection);
  }

  function setupTasksDelegation(){
    const wrap = document.getElementById('tasksBoardWrap');
    const dailyWrap = document.getElementById('dailyTasksWrap');
    wrap.addEventListener('click', safe((e)=>{
      const moveLeft = e.target.closest('.move-left-btn');
      if(moveLeft && !moveLeft.disabled){ moveTask(moveLeft.dataset.taskId, -1); return; }
      const moveRight = e.target.closest('.move-right-btn');
      if(moveRight && !moveRight.disabled){ moveTask(moveRight.dataset.taskId, 1); return; }
      const completeBtn = e.target.closest('.complete-task-btn');
      if(completeBtn){ completeTask(completeBtn.dataset.taskId); return; }
      const reminderBtn = e.target.closest('.task-reminder-toggle');
      if(reminderBtn){ toggleTaskReminders(reminderBtn.dataset.taskId); return; }
      const delBtn = e.target.closest('.task-del-btn');
      if(delBtn){ deleteTask(delBtn.dataset.taskId); return; }
      const card = e.target.closest('.task-card');
      if(card && canEditExistingTasks()){ openTaskEditor(card.dataset.taskId); return; }
    }));
    dailyWrap.addEventListener('click', safe((e)=>{
      const completeBtn = e.target.closest('.daily-complete-btn');
      if(completeBtn && !completeBtn.disabled){ completeTask(completeBtn.dataset.taskId); return; }
      const reminderBtn = e.target.closest('.daily-reminder-toggle');
      if(reminderBtn){ toggleTaskReminders(reminderBtn.dataset.taskId); return; }
      const timerLever = e.target.closest('.daily-timer-lever');
      if(timerLever && !timerLever.disabled){ startTaskReminderTimer(timerLever.dataset.taskId, timerLever); return; }
      const addBtn = e.target.closest('.daily-add-btn');
      if(addBtn){ openTaskEditor(null, true); return; }
      const card = e.target.closest('.daily-task-card');
      if(card && canEditExistingTasks()){ openTaskEditor(card.dataset.taskId); }
    }));
  }
  document.getElementById('addTaskBtn').addEventListener('click', safe(()=>{ if(window.currentUser?.role==='admin'||window.currentUser?.permissions?.tasks!==false) openTaskEditor(null); }));
  document.getElementById('taskSearchInput').addEventListener('input', ()=>{ if(currentView==='tasks') renderTasksView(); });
  document.getElementById('taskViewFilter').addEventListener('change', ()=>{ if(currentView==='tasks') renderTasksView(); });
  syncServerClock().catch(()=>{});
  setInterval(refreshReminderCountdowns, 1000);
  setInterval(()=>syncServerClock().catch(()=>{}), 60 * 1000);

  function renderTable(){
    populateFilterOptions();
    const search = (document.getElementById('fSearch').value || '').toLowerCase().trim();
    const fFan = document.getElementById('fFan').value;
    const fCre = document.getElementById('fCre').value;
    const fGeo = document.getElementById('fGeo').value;

    const fanMap = {}; state.fanpages.forEach(f=>fanMap[f.id]=f);
    const creMap = {}; state.creatives.forEach(c=>creMap[c.id]=c);

    let rows = state.links.map(l => ({
      link: l,
      fan: fanMap[l.fanpageId],
      cre: creMap[l.creativeId]
    }));

    if(fFan) rows = rows.filter(r=>r.fan && r.fan.id===fFan);
    if(fCre) rows = rows.filter(r=>r.cre && r.cre.id===fCre);
    if(fGeo) rows = rows.filter(r=>r.link.geo===fGeo);
    if(search){
      rows = rows.filter(r =>
        (r.fan && r.fan.name.toLowerCase().includes(search)) ||
        (r.cre && r.cre.name.toLowerCase().includes(search)) ||
        (r.link.geo||'').toLowerCase().includes(search) ||
        (r.link.postUrls||[]).some(u=>u.url.toLowerCase().includes(search) || (u.naming||'').toLowerCase().includes(search))
      );
    }
    rows.sort((a,b)=>(b.link.createdAt||0)-(a.link.createdAt||0));

    document.getElementById('resultCount').textContent = `Найдено: ${rows.length}`;

    if(rows.length === 0){
      tableWrap.innerHTML = '<div class="empty-state">Связей не найдено. Создайте связь на доске, соединив фанпейдж с креативом.</div>';
      return;
    }

    let html = '<table class="record-table"><thead><tr><th>Фанпейдж</th><th>Креатив</th><th>Гео</th><th>Ссылки на посты</th><th>Действия</th></tr></thead><tbody>';
    rows.forEach(r => {
      const fanName = r.fan ? `<span class="badge-fan">${escapeHtml(r.fan.name)}</span>` : '<span class="muted">удалён</span>';
      const creName = r.cre ? `<span class="badge-cre">${escapeHtml(r.cre.name)}</span>` : '<span class="muted">удалён</span>';
      const urls = r.link.postUrls || [];
      const urlsHtml = urls.length
        ? urls.map((u,i)=>{
            const cbId = 'exp-' + r.link.id + '-' + i;
            const shortNaming = u.naming
              ? (u.naming.length > 24 ? escapeHtml(u.naming.slice(0,24)) + '…' : escapeHtml(u.naming))
              : ('Ссылка ' + (i+1));
            return `<div class="link-entry">
              <input type="checkbox" class="link-expand-cb" id="${cbId}">
              <div class="link-row">
                <span class="num">${i+1}.</span>
                <label class="link-toggle-btn" for="${cbId}" title="Показать полностью">▸</label>
                <button type="button" class="badge-layer link-naming-short link-copy-badge" data-naming="${escapeHtml(u.naming||'')}" title="Клик — скопировать нейминг">${shortNaming}</button>
                <button type="button" class="link-icon-btn link-open-btn" data-url="${escapeHtml(u.url)}" title="Открыть ссылку в новой вкладке">↗</button>
              </div>
              <div class="link-full-details">
                ${u.naming ? `<div><strong>Нейминг:</strong> ${escapeHtml(u.naming)}</div>` : ''}
                <div><strong>Ссылка:</strong> <a href="${escapeHtml(u.url)}" target="_blank" rel="noopener">${escapeHtml(u.url)}</a></div>
                <div class="link-actions">
                  ${u.naming ? `<button type="button" class="link-action-btn link-copy-naming-btn" data-naming="${escapeHtml(u.naming)}">📋 Копировать нейминг</button>` : ''}
                  <button type="button" class="link-action-btn link-copy-btn" data-url="${escapeHtml(u.url)}">📋 Копировать ссылку</button>
                  <button type="button" class="link-action-btn link-open-btn" data-url="${escapeHtml(u.url)}">↗ Открыть</button>
                </div>
              </div>
            </div>`;
          }).join('')
        : '<span class="muted">—</span>';
      html += `<tr data-link-id="${r.link.id}">
        <td>${fanName}</td>
        <td>${creName}</td>
        <td>${escapeHtml(r.link.geo || '—')}</td>
        <td class="link-cell">${urlsHtml}</td>
        <td class="row-actions">
          <button class="btn-plain edit-link" type="button">✎ Изм.</button>
          <button class="btn-danger del-link" type="button">✕ Удалить</button>
        </td>
      </tr>`;
    });
    html += '</tbody></table>';
    tableWrap.innerHTML = html;
  }

  // ---------- IMAGE UNIQUIFIER (local-only processing) ----------
  const uniqueUi={
    file:null,previewUrl:'',results:[],running:false,
    drop:document.getElementById('uniqueDrop'),input:document.getElementById('uniqueFileInput'),
    preview:document.getElementById('uniquePreview'),count:document.getElementById('uniqueCount'),
    start:document.getElementById('uniqueStartBtn'),progress:document.getElementById('uniqueProgress'),
    track:document.getElementById('uniqueProgressTrack'),bar:document.getElementById('uniqueProgressBar'),
    status:document.getElementById('uniqueProgressStatus'),percent:document.getElementById('uniqueProgressPercent'),
    resultsWrap:document.getElementById('uniqueResults'),resultsNote:document.getElementById('uniqueResultsNote'),
    downloadAll:document.getElementById('uniqueDownloadAllBtn')
  };
  function clearUniqueResults(){
    uniqueUi.results.forEach(item=>URL.revokeObjectURL(item.url));
    uniqueUi.results=[];
    uniqueUi.resultsWrap.innerHTML='<div class="unique-empty">Выбери изображение и количество вариантов</div>';
    uniqueUi.resultsNote.textContent='Здесь появятся результаты';
    uniqueUi.downloadAll.hidden=true;
  }
  function setUniqueProgress(done,total,label){
    const value=total?Math.round(done/total*100):0;
    uniqueUi.progress.hidden=false;
    uniqueUi.track.setAttribute('aria-valuenow',String(value));
    uniqueUi.bar.style.width=value+'%';
    uniqueUi.percent.textContent=value+'%';
    uniqueUi.status.textContent=label||`Готово ${done} из ${total}`;
  }
  function loadUniqueFile(file){
    if(!file) return;
    if(!file.type.startsWith('image/') && !/\.(heic|heif)$/i.test(file.name||'')){
      showErrorBanner('Выбери файл изображения'); return;
    }
    if(uniqueUi.previewUrl) URL.revokeObjectURL(uniqueUi.previewUrl);
    uniqueUi.file=file;
    uniqueUi.previewUrl=URL.createObjectURL(file);
    uniqueUi.preview.src=uniqueUi.previewUrl;
    uniqueUi.drop.classList.add('has-file');
    clearUniqueResults();
    uniqueUi.progress.hidden=true;
    uniqueUi.resultsNote.textContent=`${file.name} · ${(file.size/1024/1024).toFixed(2)} МБ`;
  }
  async function decodeUniqueImage(file){
    if('createImageBitmap' in window){
      try{return await createImageBitmap(file,{imageOrientation:'from-image'});}catch(error){/* use the image-element fallback below */}
    }
    return new Promise((resolve,reject)=>{
      const url=URL.createObjectURL(file),img=new Image();
      img.onload=()=>{URL.revokeObjectURL(url);resolve(img);};
      img.onerror=()=>{URL.revokeObjectURL(url);reject(new Error('Этот формат не поддерживается браузером. Сохрани изображение как JPEG, PNG или WebP.'));};
      img.src=url;
    });
  }
  function seededRandom(seed){
    let value=seed>>>0;
    return ()=>{value=(value*1664525+1013904223)>>>0;return value/4294967296;};
  }
  function canvasBlob(canvas,mime,quality){
    return new Promise(resolve=>canvas.toBlob(resolve,mime,quality));
  }
  async function makeUniqueVariant(source,index,mime){
    const width=source.width||source.naturalWidth,height=source.height||source.naturalHeight;
    if(!width||!height) throw new Error('Не удалось определить размер изображения');
    if(width*height>50000000) throw new Error('Изображение слишком большое для обработки в браузере (максимум 50 Мп)');
    const canvas=document.createElement('canvas'); canvas.width=width; canvas.height=height;
    const ctx=canvas.getContext('2d',{alpha:true,willReadFrequently:false});
    if(!ctx) throw new Error('Браузер не поддерживает обработку этого изображения');
    const seedBytes=new Uint32Array(1); crypto.getRandomValues(seedBytes);
    const random=seededRandom(seedBytes[0]^index);
    const scale=1+(.00035+random()*.00055),shiftX=(random()-.5)*.7,shiftY=(random()-.5)*.7;
    ctx.save();
    ctx.filter=`brightness(${(99.85+random()*.3).toFixed(2)}%) contrast(${(99.9+random()*.2).toFixed(2)}%) saturate(${(99.8+random()*.4).toFixed(2)}%)`;
    ctx.translate(width/2+shiftX,height/2+shiftY); ctx.scale(scale,scale);
    ctx.drawImage(source,-width/2,-height/2,width,height); ctx.restore();
    ctx.save(); ctx.globalAlpha=.012;
    for(let n=0;n<Math.min(96,Math.max(24,Math.round(width*height/180000)));n++){
      ctx.fillStyle=`rgb(${Math.floor(random()*256)},${Math.floor(random()*256)},${Math.floor(random()*256)})`;
      ctx.fillRect(Math.floor(random()*width),Math.floor(random()*height),1,1);
    }
    ctx.restore();
    const quality=(mime==='image/jpeg'||mime==='image/webp') ? .92+random()*.025 : undefined;
    let blob=await canvasBlob(canvas,mime,quality);
    if(!blob && mime!=='image/png') blob=await canvasBlob(canvas,'image/png');
    if(!blob) throw new Error('Браузер не смог сохранить готовое изображение');
    return blob;
  }
  function uniqueOutput(file){
    if(file.type==='image/jpeg') return {mime:'image/jpeg',ext:'jpg'};
    if(file.type==='image/webp') return {mime:'image/webp',ext:'webp'};
    return {mime:'image/png',ext:'png'};
  }
  function renderUniqueResults(){
    uniqueUi.resultsWrap.innerHTML=uniqueUi.results.map((item,index)=>`<article class="unique-result"><img src="${item.url}" alt="Уникальная версия ${index+1}"><div class="unique-result-name">${escapeHtml(item.name)}</div><a class="btn btn-ghost" href="${item.url}" download="${escapeHtml(item.name)}">Скачать</a></article>`).join('');
    uniqueUi.resultsNote.textContent=`Готово файлов: ${uniqueUi.results.length}`;
    uniqueUi.downloadAll.hidden=!uniqueUi.results.length;
  }
  async function runUniquifier(){
    if(uniqueUi.running) return;
    if(!uniqueUi.file){showToast('Сначала выбери изображение');uniqueUi.input.click();return;}
    const total=clamp(parseInt(uniqueUi.count.value,10)||1,1,30); uniqueUi.count.value=total;
    uniqueUi.running=true; uniqueUi.start.disabled=true; uniqueUi.start.setAttribute('aria-busy','true'); uniqueUi.input.disabled=true;
    clearUniqueResults(); setUniqueProgress(0,total,'Открываю изображение…');
    let source;
    try{
      source=await decodeUniqueImage(uniqueUi.file);
      const output=uniqueOutput(uniqueUi.file),base=(uniqueUi.file.name||'image').replace(/\.[^.]+$/,'').replace(/[^a-zа-яё0-9_-]+/gi,'-').slice(0,70)||'image';
      for(let index=0;index<total;index++){
        setUniqueProgress(index,total,`Создаю версию ${index+1} из ${total}…`);
        await new Promise(requestAnimationFrame);
        const blob=await makeUniqueVariant(source,index,output.mime);
        uniqueUi.results.push({url:URL.createObjectURL(blob),name:`${base}-unique-${String(index+1).padStart(2,'0')}.${blob.type==='image/png'?'png':output.ext}`});
        renderUniqueResults(); setUniqueProgress(index+1,total,`Готово ${index+1} из ${total}`);
      }
      showToast(`Создано уникальных версий: ${total}`);
    }catch(error){
      showErrorBanner(error?.message||'Не удалось обработать изображение');
      setUniqueProgress(uniqueUi.results.length,total,'Обработка остановлена');
    }finally{
      if(source&&typeof source.close==='function') source.close();
      uniqueUi.running=false; uniqueUi.start.disabled=false; uniqueUi.start.removeAttribute('aria-busy'); uniqueUi.input.disabled=false;
    }
  }
  uniqueUi.input.addEventListener('change',()=>loadUniqueFile(uniqueUi.input.files?.[0]));
  uniqueUi.drop.addEventListener('keydown',event=>{if((event.key==='Enter'||event.key===' ')&&!uniqueUi.running){event.preventDefault();uniqueUi.input.click();}});
  ['dragenter','dragover'].forEach(type=>uniqueUi.drop.addEventListener(type,event=>{event.preventDefault();if(!uniqueUi.running)uniqueUi.drop.classList.add('dragover');}));
  ['dragleave','drop'].forEach(type=>uniqueUi.drop.addEventListener(type,event=>{event.preventDefault();uniqueUi.drop.classList.remove('dragover');}));
  uniqueUi.drop.addEventListener('drop',event=>{if(!uniqueUi.running)loadUniqueFile(event.dataTransfer?.files?.[0]);});
  uniqueUi.start.addEventListener('click',runUniquifier);
  uniqueUi.downloadAll.addEventListener('click',()=>uniqueUi.results.forEach((item,index)=>setTimeout(()=>{const link=document.createElement('a');link.href=item.url;link.download=item.name;link.click();},index*140)));

  // ---------- LINK BUILDER ----------
  let activeLinkCreativeId=null;
  const LINK_BUILDER_ARCHIVE_MS=3*24*60*60*1000;
  function linkCreativeShouldArchive(creative,now=Date.now()){
    const lastActivity=Number(creative.updatedAt||creative.createdAt||0);
    return !creative.archivedAt&&Number.isFinite(lastActivity)&&lastActivity>0&&now-lastActivity>=LINK_BUILDER_ARCHIVE_MS;
  }
  function linkBuilderCode(creative){
    const value=String(creative.code||'').trim();
    return /^\d{4}$/.test(value)?value:'0000';
  }
  function newLinkBuilderCode(){
    const used=new Set((state.linkBuilders||[]).filter(item=>item.id!=='__link_builder_settings__').map(linkBuilderCode));let code;
    do{code=String(Math.floor(1000+Math.random()*9000));}while(used.has(code));
    return code;
  }
  function linkBuilderSettings(){
    if(!Array.isArray(state.linkBuilders))state.linkBuilders=[];
    let item=state.linkBuilders.find(entry=>entry.id==='__link_builder_settings__');
    if(!item){item={id:'__link_builder_settings__',code:'',name:'',rows:[],settings:{}};state.linkBuilders.push(item);}
    if(!item.settings||typeof item.settings!=='object')item.settings={};
    if(!item.settings.options||typeof item.settings.options!=='object'||Array.isArray(item.settings.options)){
      const savedOptions=state.linkBuilderOptions;
      item.settings.options=savedOptions&&typeof savedOptions==='object'&&!Array.isArray(savedOptions)?savedOptions:{domains:[],bundles:[],sub9:[],buyers:[],pixels:[]};
    }
    if(!item.settings.defaults)item.settings.defaults=state.linkBuilderDefaults||{prefix:'IT',domain:'',bundleName:'',sub9:'',pixel:'',buyer:'',date:todayStr()};
    item.settings.options.buyers=Array.isArray(item.settings.options.buyers)?item.settings.options.buyers:[];
    item.settings.options.pixels=Array.isArray(item.settings.options.pixels)?item.settings.options.pixels:[];
    return item.settings;
  }
  function linkBuilderOptions(){
    const settings=linkBuilderSettings();
    if(!settings.options)settings.options={domains:[],bundles:[],sub9:[],buyers:[],pixels:[]};
    ['domains','sevenDomains','bundles','sub9','buyers','pixels'].forEach(key=>{if(!Array.isArray(settings.options[key]))settings.options[key]=[];});
    const options=settings.options;
    return options;
  }
  function domainHost(value){
    const raw=String(value||'').trim();
    try{return new URL(/^https?:\/\//i.test(raw)?raw:'https://'+raw).hostname.toLowerCase().replace(/^www\./,'').replace(/\.$/,'');}
    catch{return '';}
  }
  function isLinkiHost(value){return domainHost(value)==='lucknrf.live';}
  function knownPlatform(value,options){
    const host=domainHost(value);
    if(!host)return '';
    if(isLinkiHost(value))return 'LinkiGroup';
    const matches=d=>domainHost(d)===host;
    const found=['LinkiGroup','7kWTF'].filter(name=>options[domainKey(name)]?.some(matches));
    return found.length===1?found[0]:'';
  }
  // Keep the user's current selection out of other team members' forms.
  let chosenPlatform='';
  function formPlatform(defaults){
    const options=linkBuilderOptions();
    if(!chosenPlatform&&defaults?.domain){
      const preset=knownPlatform(defaults.domain,options)||defaults.platform;
      if(preset&&supportedPlatform(preset))return preset;
    }
    return chosenPlatform||['LinkiGroup','7kWTF'].find(name=>options[domainKey(name)].length)||'LinkiGroup';
  }
  function formDomain(platform,defaults){
    const options=linkBuilderOptions();
    const assigned=knownPlatform(defaults.domain,options)||defaults.platform||'LinkiGroup';
    return (platform===assigned&&defaults.domain)||options[domainKey(platform)][0]||'';
  }
  function storyDestination(platform,defaults,shortHosts){
    const options=linkBuilderOptions();
    const preferred=formDomain(platform,defaults);
    return [preferred,...options[domainKey(platform)]].map(v=>String(v||'').trim()).find(value=>{
      const host=domainHost(value),assigned=knownPlatform(value,options);
      return host&&!shortHosts.includes(host)&&(!assigned||assigned===platform);
    })||'';
  }
  function missingDestinations(items,platform,domain){
    return items.filter(item=>!String(item.linkDomains?.[platform]?.domain||domain||'').trim());
  }
  function alignDomain(prefix){
    const input=document.getElementById(prefix==='lb'?'lbDefaultDomain':'storyBuilderDomain');
    const assigned=knownPlatform(input.value,linkBuilderOptions());
    if(assigned&&assigned!==platformOf(prefix)){
      document.getElementById(prefix+'Platform').value=assigned;
      syncPlatform(prefix,false);
      showToast('Платформа по домену · '+assigned);
    }
    chosenPlatform=platformOf(prefix);
    return chosenPlatform;
  }
  const supportedPlatform=value=>!value||value==='LinkiGroup'||value==='7kWTF';
  const activeBuilder=item=>item.id!=='__link_builder_settings__'&&(item.rows||[]).every(row=>supportedPlatform(row.platform));
  const isSeven=value=>value==='7kWTF';
  const domainKey=value=>isSeven(value)?'sevenDomains':'domains';
  const platformOf=prefix=>document.getElementById(prefix+'Platform').value;
  function syncPlatform(prefix,reset){
    const story=prefix==='storyBuilder',platform=platformOf(prefix),seven=isSeven(platform);
    const input=document.getElementById(story?'storyBuilderDomain':'lbDefaultDomain');
    const pixelInput=document.getElementById(story?'storyBuilderPixel':'lbDefaultPixel');
    pixelInput.closest('label').firstChild.textContent=platform==='7kWTF'?'Pixel / pixelId':'Pixel / fbp';
    if(reset)input.value=story?storyDestination(platform,linkBuilderDefaults(),mmHosts()):formDomain(platform,linkBuilderDefaults());
    if(reset||!story)closeBuilderDomainMenu(prefix);
    if(!story){
      document.getElementById('lbFormat').textContent=platform+' · sub1=GEO_CBO0000_крео_geo_баер_ассист_дата'+(platform==='7kWTF'?' · pixelId и sub9 обязательны':'');
      pixelInput.required=seven;
      if(pixelInput.options.length)pixelInput.options[0].textContent=seven?'Выбери пиксель':'Без пикселя';
    }
  }
  for(const prefix of ['lb','storyBuilder']){
    document.getElementById(prefix==='lb'?'lbDefaultDomain':'storyBuilderDomain').addEventListener('change',()=>alignDomain(prefix));
    document.getElementById(prefix+'Platform').onchange=()=>{
      chosenPlatform=platformOf(prefix);
      syncPlatform(prefix,true);
      if(prefix==='lb')saveTemplateFieldDefaults();
      else document.getElementById('storyBuilderMessage').textContent='';
    };
  }
  for(const [prefix,ids] of [['lb',['lbPlatform','lbStory','lbDefaultDomain','lbDubDomain']],['storyBuilder',['storyBuilderPlatform','storyBuilderDomain','storyBuilderDubDomain']]]){
    for(const id of ids)document.getElementById(id).addEventListener('change',()=>renderGeoDomains(prefix));
  }
  for(const prefix of ['lb','storyBuilder']){
    document.getElementById(prefix+'GeoDomains').addEventListener('toggle',()=>renderGeoDomains(prefix));
  }
  document.getElementById('lbGeoList').addEventListener('input',()=>renderGeoDomains('lb'));
  function domainPicker(prefix){
    const input=document.getElementById(prefix==='lb'?'lbDefaultDomain':'storyBuilderDomain');
    return {input,menu:document.getElementById(prefix+'DomainMenu'),toggle:document.getElementById(prefix+'DomainToggle')};
  }
  function closeBuilderDomainMenu(prefix){
    const {input,menu}=domainPicker(prefix);
    menu.hidden=true;
    input.setAttribute('aria-expanded','false');
    input.removeAttribute('aria-activedescendant');
  }
  // Saved with the buyer's dictionary. Notes are display-only, never URL components.
  function domainNoteKey(kind,value){
    return kind+':'+String(value||'').trim().replace(/^https?:\/\//i,'').replace(/\/$/,'').toLowerCase();
  }
  function domainNote(kind,value){
    return linkBuilderSettings().domainNotes?.[domainNoteKey(kind,value)]||'';
  }
  function saveDomainNote(kind,previous,value,note){
    const settings=linkBuilderSettings();
    const notes=settings.domainNotes||={};
    delete notes[domainNoteKey(kind,previous)];
    if(note.trim())notes[domainNoteKey(kind,value)]=note.trim();
  }
  function domainLabel(kind,value){
    const note=domainNote(kind,value);
    return note?value+' — '+note:value;
  }

  // The standalone builder keeps changes for this launch only. A file keeps
  // preferences on its own variations, independently for each platform.
  const launchDomains=new Map();
  function launchGeos(){
    return [...new Set(document.getElementById('lbGeoList').value.split(/[,;\s]+/).filter(Boolean).map(storyGeo))];
  }
  function storyVariants(doc){
    const variants=new Map();
    for(const item of doc?.variations||[]){
      const geo=storyGeo(item.title);
      if(geo&&!isDefaultText(item)&&!item.archivedAt&&!variants.has(geo))variants.set(geo,item);
    }
    return variants;
  }
  function launchDoc(){
    const story=document.getElementById('lbStory').value;
    return story?textDocById(JSON.parse(story)[0]):null;
  }
  function launchDomainKey(doc,geo,platform){
    return JSON.stringify([doc?.id||'',geo,platform]);
  }
  function geoPreferences(story,doc,item,geo,platform){
    const draft=!story&&launchDomains.get(launchDomainKey(doc,geo,platform));
    return draft||item?.linkDomains?.[platform]||{};
  }
  function saveGeoPreferences(story,doc,item,geo,platform,choice){
    if(!story){
      launchDomains.set(launchDomainKey(doc,geo,platform),choice);
      return;
    }
    if(choice.domain||choice.dubDomain||choice.mmDomain){
      item.linkDomains||={};
      item.linkDomains[platform]=choice;
    }else if(item.linkDomains){
      delete item.linkDomains[platform];
      if(!Object.keys(item.linkDomains).length)delete item.linkDomains;
    }
    saveState(true);
  }
  function geoRow(geo,values,choice){
    const row=makeLinkRow(geo,{...values,domain:choice.domain||values.domain});
    if(choice.dubDomain)row.dubDomain=choice.dubDomain;
    return row;
  }
  function mmHosts(){return [...mmDomains,...mmUnavailable.map(d=>d.host)];}
  function renderGeoDomains(prefix){
    const story=prefix==='storyBuilder',platform=platformOf(prefix);
    const box=document.getElementById(prefix+'GeoDomains');
    const kind=domainKey(platform);
    const domain=document.getElementById(story?'storyBuilderDomain':'lbDefaultDomain').value.trim();
    const mm=story?usingMM():launchMM();
    const shortKey=mm?'mmDomain':'dubDomain';
    const dub=document.getElementById(prefix+'DubDomain').value||(mm?'':dubCatalog?.fallback)||'';
    document.getElementById(prefix+'DomainNote').textContent=domainNote(kind,domain);
    const doc=story?activeTextDoc():launchDoc();
    const variants=storyVariants(doc);
    const geos=story?[...variants.keys()]:launchGeos();
    box.hidden=!geos.length;
    if(!geos.length){box.querySelector('.geo-domain-list').replaceChildren();return;}
    const existing=doc?storyIndex(doc,platform):new Map();
    const choices=new Map();
    for(const geo of geos){
      const prior=existing.get(geo);
      if(!prior||(story&&mm&&prior.row&&!prior.url&&!prior.row.mmAttempt))choices.set(geo,geoPreferences(story,doc,variants.get(geo),geo,platform));
    }
    const list=box.querySelector('.geo-domain-list');
    const oldScroll=list.scrollTop;
    const summary=box.querySelector('summary');
    function updateSummary(){
      if(story){
        const missing=geos.filter(geo=>!existing.has(geo)&&!(choices.get(geo)?.domain||domain));
        summary.textContent='Домены по GEO · '+(missing.length?'без адреса назначения: '+missing.join(', '):'адреса указаны для '+geos.length+' из '+geos.length);
        return;
      }
      const custom=[...choices.values()].filter(choice=>choice.domain||choice[shortKey]).length;
      summary.textContent='Домены по GEO · '+(custom?'настроено '+custom+' из ':'')+geos.length;
    }
    updateSummary();
    if(!box.open){list.replaceChildren();return;}
    const rows=[];
    const domains=linkBuilderOptions()[kind];
    const shortDomains=mm?mmDomains:[...(dubCatalog?.domains||[]),dubCatalog?.fallback,dub];
    function picker(label,options,selected,base,format){
      const select=document.createElement('select');
      select.setAttribute('aria-label',label);
      select.add(new Option('По умолчанию'+(base?' · '+format(base):''),''));
      for(const value of new Set([...options,selected].filter(Boolean)))select.add(new Option(format(value),value));
      select.value=selected||'';
      return select;
    }
    for(const geo of geos){
      const item=variants.get(geo),link=existing.get(geo);
      const row=document.createElement('div');
      row.className='geo-domain-row';
      rows.push(row);
      const title=document.createElement('strong');
      title.textContent=geo;
      row.append(title);
      if(link&&!choices.has(geo)){
        const info=document.createElement('span');
        info.textContent=[link.url?'Уже создана':'Ожидает сокращения',link.row?.domain&&domainLabel(kind,link.row.domain),link.url].filter(Boolean).join(' · ');
        row.append(info);
        continue;
      }
      const choice=choices.get(geo);
      const target=picker('Домен ссылки · '+geo,domains,choice.domain,domain,value=>domainLabel(kind,value));
      if(link){
        target.replaceChildren(new Option(link.row.domain,link.row.domain));
        target.disabled=true;
      }
      if(story&&!domain&&!link)target.options[0].text='Выбери адрес назначения';
      const saved=choice[shortKey];
      const short=picker('Короткий домен · '+geo,shortDomains,saved,dub,value=>value);
      if(mm&&saved&&!shortDomains.includes(saved)){
        short.selectedOptions[0].text=saved+' · недоступен';
        short.selectedOptions[0].disabled=true;
      }
      const note=document.createElement('small');
      function refresh(){
        row.dataset.custom=String(!!(target.value||short.value));
        target.title=target.selectedOptions[0].text;
        short.title=short.selectedOptions[0].text;
        note.textContent=domainNote(kind,target.value||domain);
      }
      target.onchange=short.onchange=()=>{
        const next={...choice,domain:link?choice.domain:target.value,[shortKey]:short.value};
        if(link){link.row.mmDomain=short.value||dub;renderMMQueue();}
        choices.set(geo,next);
        saveGeoPreferences(story,doc,item,geo,platform,next);
        refresh();
        updateSummary();
      };
      refresh();
      row.append(target,short,note);
    }
    list.replaceChildren(...rows);
    list.scrollTop=oldScroll;
  }
  function domainChoices(platform,query=''){
    const kind=domainKey(platform);
    const search=query.trim().toLowerCase();
    return linkBuilderOptions()[kind].map(value=>({value,label:domainLabel(kind,value)}))
      .filter(option=>!search||option.label.toLowerCase().includes(search));
  }
  function bindDomainPicker(prefix){
    const {input,menu,toggle}=domainPicker(prefix);
    const close=()=>closeBuilderDomainMenu(prefix);
    let active=-1,filtered=false,initial=input.value;
    // Only actual typing filters the list. Opening it with a preset must show all domains.
    function open(query=''){
      const choices=domainChoices(platformOf(prefix),query);
      filtered=!!query.trim();
      active=-1;
      input.removeAttribute('aria-activedescendant');
      menu.innerHTML=choices.length?choices.map(({value,label},i)=>
        '<button type="button" tabindex="-1" role="option" id="'+menu.id+'-'+i+'" aria-selected="'+(value===input.value)+'" data-domain-value="'+escapeHtmlAttr(value)+'">'+escapeHtml(label)+'</button>'
      ).join(''):'<p>'+(query?'Нет совпадений. Можно ввести новый домен.':'В справочнике нет доменов этой платформы. Можно ввести адрес вручную.')+'</p>';
      const rect=input.getBoundingClientRect();
      const below=window.innerHeight-rect.bottom;
      const above=rect.top;
      const up=below<340&&above>below;
      menu.classList.toggle('opens-up',up);
      menu.style.maxHeight=Math.max(100,Math.min(320,(up?above:below)-24))+'px';
      menu.hidden=false;
      menu.scrollTop=0;
      input.setAttribute('aria-expanded','true');
    }
    function choose(option){
      input.value=initial=option.dataset.domainValue;
      input.dispatchEvent(new Event('change',{bubbles:true}));
      close();
    }
    input.addEventListener('focus',()=>{initial=input.value;open();});
    // A partial search or a matching note must never become the destination URL.
    input.addEventListener('change',()=>{
      const value=input.value.trim();
      if(filtered&&value&&!value.includes('.')&&domainChoices(platformOf(prefix),value).length){
        input.value=initial;
      }
    },true);
    input.addEventListener('click',()=>{if(menu.hidden)open();});
    input.addEventListener('input',()=>open(input.value));
    input.addEventListener('blur',close);
    input.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&!menu.hidden){
        event.preventDefault();event.stopPropagation();input.value=initial;close();return;
      }
      if(event.key==='Enter'&&!menu.hidden){
        event.preventDefault();
        if(active>=0)choose(menu.children[active]);
        else close();
        return;
      }
      if(!['ArrowDown','ArrowUp'].includes(event.key))return;
      event.preventDefault();
      if(menu.hidden)open();
      const options=menu.querySelectorAll('[role=option]');
      if(!options.length)return;
      options[active]?.classList.remove('highlighted');
      active=event.key==='ArrowDown'?(active+1)%options.length:active<=0?options.length-1:active-1;
      const option=options[active];
      option.classList.add('highlighted');
      input.setAttribute('aria-activedescendant',option.id);
      option.scrollIntoView({block:'nearest'});
    });
    // Keep the input focused until the choice is committed, including after a search.
    for(const el of [toggle,menu])el.addEventListener('mousedown',event=>event.preventDefault());
    toggle.addEventListener('click',()=>{
      if(!menu.hidden&&!filtered)return close();
      if(document.activeElement!==input)input.focus({preventScroll:true});
      else open();
    });
    menu.addEventListener('click',event=>{
      const option=event.target.closest('[data-domain-value]');
      if(option)choose(option);
    });
  }
  function buyerSub9Values(buyer){
    const key=String(buyer||'').trim().toLowerCase();
    return [...new Set(linkBuilderOptions().buyers
      .filter(pair=>String(pair?.buyer||'').trim().toLowerCase()===key)
      .map(pair=>String(pair?.sub9||'').trim()).filter(Boolean))];
  }
  function cleanAssistantTag(value){
    return String(value||'').trim().replace(/^[@_]+|_+$/g,'').replace(/\s+/g,'-');
  }
  function buyerAssistantTag(buyer){
    const key=String(buyer||'').trim().toLowerCase();
    const pair=linkBuilderOptions().buyers.find(item=>String(item?.buyer||'').trim().toLowerCase()===key&&cleanAssistantTag(item?.assistantTag));
    return cleanAssistantTag(pair?.assistantTag);
  }
  function buyerPixel(buyer){
    const key=String(buyer||'').trim().toLowerCase();
    const pair=linkBuilderOptions().buyers.find(item=>String(item?.buyer||'').trim().toLowerCase()===key&&String(item?.pixel||'').trim());
    return String(pair?.pixel||'').trim();
  }
  function setBuyerPixel(buyer,pixel){
    const key=String(buyer||'').trim().toLowerCase(),clean=String(pixel||'').trim();
    linkBuilderOptions().buyers.forEach(pair=>{
      if(String(pair?.buyer||'').trim().toLowerCase()===key)pair.pixel=clean;
    });
    (state.linkBuilders||[]).filter(activeBuilder).forEach(creative=>{
      let touched=false;
      (creative.rows||[]).forEach(row=>{
        if(String(row.buyer||'').trim().toLowerCase()===key){row.pixel=clean;touched=true;}
      });
      if(touched&&!creative.archivedAt)creative.updatedAt=Date.now();
    });
    const defaults=linkBuilderDefaults();
    if(String(defaults.buyer||'').trim().toLowerCase()===key)defaults.pixel=clean;
    if(clean){const pixels=linkBuilderOptions().pixels;if(!pixels.includes(clean))pixels.unshift(clean);}
  }
  function syncTemplatePixel(buyer){
    const pixel=buyerProfile(buyer).pixel,select=document.getElementById('lbDefaultPixel');
    if(select){
      if(pixel&&!Array.from(select.options).some(option=>option.value===pixel))select.add(new Option(pixel,pixel));
      select.value=pixel;
    }
    return pixel;
  }
  function setBuyerAssistantTag(buyer,tag){
    const key=String(buyer||'').trim().toLowerCase(),clean=cleanAssistantTag(tag);
    linkBuilderOptions().buyers.forEach(pair=>{
      if(String(pair?.buyer||'').trim().toLowerCase()===key)pair.assistantTag=clean;
    });
    (state.linkBuilders||[]).filter(activeBuilder).forEach(creative=>{
      let touched=false;
      (creative.rows||[]).forEach(row=>{
        if(String(row.buyer||'').trim().toLowerCase()===key){row.assistantTag=clean;touched=true;}
      });
      if(touched&&!creative.archivedAt)creative.updatedAt=Date.now();
    });
    const defaults=linkBuilderDefaults();
    if(String(defaults.buyer||'').trim().toLowerCase()===key)defaults.assistantTag=clean;
  }
  function syncTemplateAssistantTag(buyer){
    const tag=buyerAssistantTag(buyer),input=document.getElementById('lbAssistantTag');
    if(input)input.value=tag;
    return tag;
  }
  function syncTemplateSub9Options(buyer,current){
    const select=document.getElementById('lbDefaultSub9');
    if(!select)return String(current||'').trim();
    const values=buyerSub9Values(buyer);
    const available=values.length?values:linkBuilderOptions().sub9;
    const selected=values.includes(String(current||'').trim())?String(current).trim():
      values.length?values[0]:available.includes(current)?current:'';
    const unique=[...new Set([...available,selected].map(value=>String(value||'').trim()).filter(Boolean))];
    select.innerHTML='<option value="">Выбрать sub9</option>'+unique.map(value=>'<option value="'+escapeHtmlAttr(value)+'">'+escapeHtml(value)+'</option>').join('');
    select.value=selected;
    return selected;
  }
  function rememberLinkBuilderValue(kind,value,platform){
    const clean=String(value||'').trim();if(!clean)return;
    const key=kind==='domain'?domainKey(isLinkiHost(clean)?'LinkiGroup':platform):'sub9';
    const values=linkBuilderOptions()[key];
    if(!values.some(item=>String(item).toLowerCase()===clean.toLowerCase()))values.unshift(clean);
    linkBuilderOptions()[key]=kind==='domain'?values:values.slice(0,500);
  }
  function linkBuilderDefaults(){
    const settings=linkBuilderSettings();
    if(!settings.defaults)settings.defaults={prefix:'IT',domain:'',bundleName:'',sub9:'',pixel:'',date:todayStr()};
    const defaults=settings.defaults;
    if(!supportedPlatform(defaults.platform)){
      defaults.platform='LinkiGroup';
      defaults.domain='';
    }
    const options=linkBuilderOptions();
    if(!defaults.domain)defaults.domain=options[domainKey(defaults.platform)][0]||'';

    if(!defaults.date||defaults.date<todayStr())defaults.date=todayStr();
    return defaults;
  }
  function linkBuilderSub1(creative,row){
    const geo=String(row.geo||'').trim().toLowerCase().replace(/\s+/g,'-');
    const prefix=String(row.geo||'').trim().toUpperCase().replace(/\s+/g,'-');
    const variation=String(creative.name||row.textVariation||'creative').trim().replace(/^_+|_+$/g,'')||'creative';
    const buyer=String(row.buyer||row.bundleName||row.tail||'').trim().replace(/^_+|_+$/g,'');
    const assistantTag=cleanAssistantTag(row.assistantTag??buyerAssistantTag(buyer));
    if(!geo||!prefix||!buyer)return '';
    return [prefix,'CBO'+linkBuilderCode(creative),variation,geo,buyer,assistantTag,row.date||todayStr()].filter(Boolean).join('_');
  }
  function linkBuilderParams(creative,row){
    if(!supportedPlatform(row.platform))return '';
    const sub1=linkBuilderSub1(creative,row);if(!sub1)return '';
    const parts=['sub1='+(isSeven(row.platform)?encodeURIComponent(sub1):sub1),'sub2={{adset.name}}','sub3={{ad.name}}','sub4={{ad.id}}','sub5={{placement}}','sub6=extra_data'];
    if(isSeven(row.platform)){
      const pixel=String(row.pixel||'').trim();
      if(!/^\d+$/.test(pixel))return '';
      const fields=['pixelId='+pixel,...parts,'sub7={{campaign.id}}','sub8={{adset.id}}'];
      const sub9=String(row.sub9??'').trim();
      // Keep already issued Dub destinations readable without rewriting their targets.
      if(!sub9)return row.dubUrl&&row.dubTarget?fields.join('&'):'';
      fields.push('sub9='+encodeURIComponent(sub9));
      return fields.join('&');
    }
    if(String(row.sub9||'').trim())parts.push('sub9='+String(row.sub9).trim());
    if(String(row.pixel||'').trim())parts.push('fbp='+String(row.pixel).trim());
    return parts.join('&');
  }
  function linkBuilderUrl(creative,row){
    const params=linkBuilderParams(creative,row);if(!params)return '';
    let domain=String(row.domain||'').trim();if(!domain)return '';
    if(!/^https?:\/\//i.test(domain))domain='https://'+domain;
    domain=domain.replace(/[?&]+$/,'');
    return domain+(domain.includes('?')?'&':'?')+params;
  }
  async function copyBuilderText(value,label){
    if(!value)return showToast('Заполни GEO, домен и баера');
    const message=label==='Ссылка'?'Ссылка скопирована ✓':label==='Параметры'?'Параметры скопированы ✓':label+' скопирован ✓';
    try{await navigator.clipboard.writeText(value);showToast(message);}
    catch(e){const input=document.createElement('textarea');input.value=value;input.style.position='fixed';input.style.opacity='0';document.body.appendChild(input);input.select();document.execCommand('copy');input.remove();showToast(message);}
  }
  function getLinkCreative(id){return (state.linkBuilders||[]).find(item=>item.id===id);}
  function presetBuyer(){
    const defaults=linkBuilderDefaults(),pairs=linkBuilderOptions().buyers;
    return defaults.buyer||pairs.find(item=>item.pixel)?.buyer||pairs[0]?.buyer||'';
  }
  function makeLinkRow(geo,values){
    return {id:uid(),...(values.shortProvider==='mm'?{shortProvider:'mm',mmDomain:values.mmDomain}:{}),platform:values.platform||"LinkiGroup",geo:String(geo||'').trim().toUpperCase(),buyer:values.buyer||presetBuyer(),assistantTag:cleanAssistantTag(values.assistantTag??buyerAssistantTag(values.buyer)),domain:values.domain||'',pixel:values.pixel??buyerPixel(values.buyer),sub9:values.sub9||buyerProfile(values.buyer).sub9||'',date:values.date||todayStr()};
  }
  function linkBuilderRowHtml(creative,row){
    const full=linkBuilderUrl(creative,row),short=full?shortLinkLabel(full):'Заполни обязательные поля';
    const dubUrl=row.dubTarget===full && row.dubUrl;
    const pending=dubPending.has(row.id);
    const dubButton='<button type="button" class="btn btn-ghost" data-link-action="dub" data-creative-id="'+escapeHtmlAttr(creative.id)+'" data-row-id="'+escapeHtmlAttr(row.id)+'" '+(!full||pending?'disabled':'')+'>'+ (pending?'Создание…':dubUrl?'Копировать '+(row.shortProvider==='mm'?'MM Team':'Dub'):row.shortProvider==='mm'?(row.mmAttempt===full?'Проверить создание':'Создать в MM Team'):'Создать Dub-ссылку')+'</button>';
    return '<tr data-row-id="'+row.id+'">'+
      '<td><span class="lb-geo-chip">'+escapeHtml(row.geo||'—')+'</span><input class="lb-geo-input" data-link-field="geo" value="'+escapeHtml(row.geo||'')+'" placeholder="IT" aria-label="GEO"></td>'+
      '<td><input list="'+(row.platform==='7kWTF'?'lbSevenDomains':'lbDomains')+'" data-link-field="domain" value="'+escapeHtml(row.domain||'')+'" placeholder="kingbes.guru" aria-label="Домен"><small class="domain-note">'+escapeHtml(domainNote(domainKey(row.platform),row.domain))+'</small></td>'+
      '<td><input list="lbBuyers" data-link-field="buyer" value="'+escapeHtml(row.buyer||row.bundleName||row.tail||'')+'" placeholder="Баер" aria-label="Баер"></td>'+
      '<td><input list="lbSub9" data-link-field="sub9" value="'+escapeHtml(row.sub9||'')+'" placeholder="7017" aria-label="sub9"></td>'+
      '<td class="lb-output-cell"><div class="lb-output-line"><span class="lb-link-preview '+(full?'ready':'missing')+'">'+escapeHtml(short)+'</span><button class="btn btn-fan lb-copy" type="button" data-link-action="copy-full" data-creative-id="'+creative.id+'" data-row-id="'+row.id+'" '+(full?'':'disabled')+'>Копировать</button><button class="btn btn-ghost lb-copy-sub1" type="button" data-link-action="copy-sub1" data-creative-id="'+creative.id+'" data-row-id="'+row.id+'" '+(full?'':'disabled')+'>sub1</button><button class="btn btn-ghost lb-copy-params" type="button" data-link-action="copy-params" data-creative-id="'+creative.id+'" data-row-id="'+row.id+'" '+(full?'':'disabled')+'>Параметры</button></div>'+
      dubButton+(dubUrl?' <code>'+escapeHtml(cleanDubLink(dubUrl))+'</code>':'')+
      '<details class="lb-row-details"><summary>Настройки URL</summary><div class="lb-details-grid">'+
      '<label>Тег ассиста<input data-link-field="assistantTag" value="'+escapeHtmlAttr(row.assistantTag??buyerAssistantTag(row.buyer))+'" placeholder="puzhuk" aria-label="Тег ассиста"></label>'+
      '<label>Pixel / fbp<input list="lbPixels" data-link-field="pixel" value="'+escapeHtml(row.pixel||'')+'" placeholder="необязательно"></label>'+
      '<label>Дата<input type="date" data-link-field="date" value="'+escapeHtml(row.date||todayStr())+'"></label></div>'+
      '<code class="lb-url">'+(full?escapeHtml(full):'Домен, GEO и баер нужны для сборки ссылки.')+'</code>'+
      '</details></td>'+
      '<td class="lb-actions"><button class="lb-icon lb-remove" type="button" data-link-action="delete-row" data-creative-id="'+creative.id+'" data-row-id="'+row.id+'" title="Удалить GEO">×</button></td></tr>';
  }
  const LINK_DICTIONARY_META={
    sevenDomains:{title:'7kWTF',label:'ДОМЕН 7KWTF',placeholder:'example.com',defaultField:'lbDefaultDomain',defaultKey:'domain'},
    domains:{title:'Домены',label:'ДОМЕН',placeholder:'Например: 777nbr.guru',defaultField:'lbDefaultDomain',defaultKey:'domain'},
    sub9:{title:'Sub9',label:'SUB9',placeholder:'Например: 7017',defaultField:'lbDefaultSub9',defaultKey:'sub9'},
    buyers:{title:'Баер → Sub9 → ассист → пиксель',label:'БАЕР, SUB9, АССИСТ, ПИКСЕЛЬ',placeholder:'minon, 7238, puzhuk, 1388935322813601',defaultField:'lbBuyerName',defaultKey:'buyer'},
    pixels:{title:'Пиксели',label:'PIXEL / FBP',placeholder:'Вставь ID пикселя',defaultField:'lbDefaultPixel',defaultKey:'pixel'}
  };
  let activeLinkDictionaryKind='domains';
  let linkDictionarySearchQuery='';
  function escapeHtmlAttr(value){return escapeHtml(value).replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
  function renderLinkDictionary(){
    const options=linkBuilderOptions(),meta=LINK_DICTIONARY_META[activeLinkDictionaryKind];
    document.querySelectorAll('[data-dictionary-kind]').forEach(button=>{
      button.classList.toggle('active',button.dataset.dictionaryKind===activeLinkDictionaryKind);
      button.setAttribute('aria-selected',button.dataset.dictionaryKind===activeLinkDictionaryKind?'true':'false');
    });
    const title=document.getElementById('lbDictionaryCurrentTitle');
    if(title)title.textContent=meta.label;
    const single=document.getElementById('lbDictionarySingle');
    if(single){single.placeholder=meta.placeholder;single.setAttribute('aria-label','Добавить '+meta.label);}
    const values=options[activeLinkDictionaryKind]||[];
    const isDomain=['domains','sevenDomains'].includes(activeLinkDictionaryKind);
    document.getElementById('lbDictionaryNewNote').hidden=!isDomain;
    const count=document.getElementById('lbDictionaryCount');
    const matching=values.map((value,index)=>({value,index})).filter(({value})=>{
      if(!linkDictionarySearchQuery)return true;
      const searchable=activeLinkDictionaryKind==='buyers'?
        [value?.buyer,value?.sub9,value?.assistantTag,value?.pixel].join(' '):isDomain?domainLabel(activeLinkDictionaryKind,value):String(value||'');
      return searchable.toLowerCase().includes(linkDictionarySearchQuery);
    });
    if(count)count.textContent=linkDictionarySearchQuery?matching.length+' из '+values.length:values.length+' знач.';
    const list=document.getElementById('lbDictionaryList');
    if(!list)return;
    list.innerHTML=matching.length?matching.map(({value,index})=>{
      if(activeLinkDictionaryKind==='buyers'){
        const pair=value||{};
        return '<div class="lb-dictionary-item lb-dictionary-item--buyer" data-dictionary-index="'+index+'"><input data-buyer-edit="buyer" value="'+escapeHtmlAttr(pair.buyer||'')+'" placeholder="Баер" aria-label="Имя байера"><input data-buyer-edit="sub9" value="'+escapeHtmlAttr(pair.sub9||'')+'" placeholder="sub9" aria-label="Значение Sub9"><input data-buyer-edit="assistantTag" value="'+escapeHtmlAttr(pair.assistantTag||'')+'" placeholder="Тег ассиста" aria-label="Тег ассиста"><input data-buyer-edit="pixel" value="'+escapeHtmlAttr(pair.pixel||'')+'" placeholder="Пиксель / fbp" aria-label="Пиксель баера"><button class="btn btn-ghost" type="button" data-dictionary-action="save" data-dictionary-index="'+index+'">Сохранить</button><button class="btn btn-danger" type="button" data-dictionary-action="delete" data-dictionary-index="'+index+'">Удалить</button></div>';
      }
      return '<div class="lb-dictionary-item" data-dictionary-index="'+index+'">'+
      '<input data-dictionary-edit value="'+escapeHtmlAttr(value)+'" aria-label="Значение '+meta.label+'">'+
      (isDomain?'<input data-domain-note value="'+escapeHtmlAttr(domainNote(activeLinkDictionaryKind,value))+'" placeholder="Заметка о домене" aria-label="Заметка о домене '+escapeHtmlAttr(value)+'">':'')+
      '<button class="btn btn-ghost" type="button" data-dictionary-action="save" data-dictionary-index="'+index+'">Сохранить</button>'+
      '<button class="btn btn-ghost" type="button" data-dictionary-action="use" data-dictionary-index="'+index+'">Подставить</button>'+
      '<button class="btn btn-danger" type="button" data-dictionary-action="delete" data-dictionary-index="'+index+'">Удалить</button></div>';
    }).join(''):values.length?'<div class="lb-dictionary-empty">По запросу ничего не найдено.</div>':'<div class="lb-dictionary-empty">В справочнике пока нет значений. Добавь одно или вставь список.</div>';
  }
  function addLinkDictionaryValues(kind,raw){
    if(!LINK_DICTIONARY_META[kind])return 0;
    if(kind==='buyers'){
      const rows=String(raw||'').split(/[\n;]+/).map(line=>line.trim()).filter(Boolean);
      const pairs=linkBuilderOptions().buyers;
      let added=0;
      rows.forEach(line=>{const parts=line.split(/[,\t]/).map(v=>v.trim());if(parts.length<2||!parts[0]||!parts[1])return;
        const existing=pairs.find(p=>String(p.buyer||'').trim().toLowerCase()===parts[0].toLowerCase()&&String(p.sub9||'').trim()===parts[1]);
        if(existing){
          if(parts[2]&&cleanAssistantTag(parts[2])!==cleanAssistantTag(existing.assistantTag)){setBuyerAssistantTag(parts[0],parts[2]);added++;}
          if(parts[3]&&parts[3]!==String(existing.pixel||'').trim()){setBuyerPixel(parts[0],parts[3]);added++;}
          return;
        }
        pairs.unshift({buyer:parts[0],sub9:parts[1],assistantTag:cleanAssistantTag(parts[2]||buyerAssistantTag(parts[0])),pixel:parts[3]||buyerPixel(parts[0])});
        if(parts[2])setBuyerAssistantTag(parts[0],parts[2]);
        if(parts[3])setBuyerPixel(parts[0],parts[3]);
        added++;
      });
      return added;
    }
    const incoming=String(raw||'').split(/[\n,;]+/).map(value=>value.trim()).filter(Boolean);
    const values=linkBuilderOptions()[kind],seen=new Set(values.map(value=>String(value).toLowerCase()));
    let added=0;
    incoming.forEach(value=>{const key=value.toLowerCase();if(seen.has(key))return;values.unshift(value);seen.add(key);added++;});
    if(!['domains','sevenDomains'].includes(kind))linkBuilderOptions()[kind]=values.slice(0,500);
    return added;
  }
  function reconcileSub9(previous,replacement){
    const options=linkBuilderOptions(),defaults=linkBuilderDefaults();
    const key=value=>String(value||'').trim().toLowerCase();
    const old=String(previous.sub9||'').trim();
    const next=String(replacement?.sub9||'').trim();
    if(key(defaults.buyer)===key(previous.buyer)&&(!defaults.sub9||String(defaults.sub9)===old)){
      if(replacement)defaults.buyer=replacement.buyer;
      defaults.sub9=next||buyerSub9Values(previous.buyer)[0]||'';
    }
    if(!options.buyers.some(pair=>String(pair.sub9)===old)&&String(defaults.sub9)!==old)
      options.sub9=options.sub9.filter(value=>String(value)!==old);
    if(next)rememberLinkBuilderValue('sub9',next);
  }
  function saveLinkDictionary(){
    if(['sub9','buyers'].includes(activeLinkDictionaryKind)&&!document.getElementById('storyBuilder').hidden)syncStoryBuyer(true);
    saveState(true);
    renderLinkBuilder();
    if(storyDrawer.open){
      const field=document.getElementById('storyBuilderDomain');
      if(!field.value.trim())field.value=storyDestination(platformOf('storyBuilder'),linkBuilderDefaults(),mmHosts());
      renderStoryBuilder();
    }
  }
  document.querySelectorAll('[data-dictionary-kind]').forEach(button=>button.addEventListener('click',()=>{
    if(activeLinkDictionaryKind!==button.dataset.dictionaryKind){
      document.getElementById('lbDictionarySingle').value='';
      document.getElementById('lbDictionaryNewNote').value='';
    }
    activeLinkDictionaryKind=button.dataset.dictionaryKind;
    linkDictionarySearchQuery='';
    document.getElementById('lbDictionarySearch').value='';
    renderLinkDictionary();
  }));
  document.getElementById('lbDictionarySearch').addEventListener('input',event=>{
    linkDictionarySearchQuery=event.target.value.trim().toLowerCase();
    renderLinkDictionary();
  });
  document.getElementById('lbDictionaryAddBtn').addEventListener('click',()=>{
    const input=document.getElementById('lbDictionarySingle'),note=document.getElementById('lbDictionaryNewNote');
    const value=input.value.trim();
    if(!note.hidden&&note.value.trim()&&/[,;\n]/.test(value)){
      showToast('С заметкой можно добавить один домен за раз');return;
    }
    const added=addLinkDictionaryValues(activeLinkDictionaryKind,value);
    if(!added){showToast(input.value.trim()?'Это значение уже есть в справочнике':'Введи значение');input.focus();return;}
    if(!note.hidden&&note.value.trim())saveDomainNote(activeLinkDictionaryKind,value,value,note.value);
    note.value='';input.value='';saveLinkDictionary();showToast('Добавлено в справочник');
  });
  for(const id of ['lbDictionarySingle','lbDictionaryNewNote'])document.getElementById(id).addEventListener('keydown',event=>{
    if(event.key==='Enter'){event.preventDefault();document.getElementById('lbDictionaryAddBtn').click();}
  });
  document.getElementById('lbDictionaryBulkAddBtn').addEventListener('click',()=>{
    const input=document.getElementById('lbDictionaryBulk'),added=addLinkDictionaryValues(activeLinkDictionaryKind,input.value);
    if(!added){showToast(input.value.trim()?'Такие значения уже есть':'Вставь список значений');input.focus();return;}
    input.value='';saveLinkDictionary();showToast('Добавлено значений: '+added);
  });
  document.getElementById('lbDictionaryList').addEventListener('click',event=>{
    const button=event.target.closest('[data-dictionary-action]');if(!button)return;
    const kind=activeLinkDictionaryKind,index=Number(button.dataset.dictionaryIndex),values=linkBuilderOptions()[kind];
    if(!Number.isInteger(index)||index<0||index>=values.length)return;
    const settings=linkBuilderSettings(),defaults=linkBuilderDefaults(),meta=LINK_DICTIONARY_META[kind];
    if(kind==='buyers'&&button.dataset.dictionaryAction==='save'){
      const row=button.closest('.lb-dictionary-item'),buyer=row.querySelector('[data-buyer-edit="buyer"]').value.trim(),sub9=row.querySelector('[data-buyer-edit="sub9"]').value.trim(),assistantTag=cleanAssistantTag(row.querySelector('[data-buyer-edit="assistantTag"]').value),pixel=row.querySelector('[data-buyer-edit="pixel"]').value.trim();
      if(!buyer){showToast('Укажи имя баера');return;}
      if(values.some((pair,i)=>i!==index&&String(pair.buyer||'').trim().toLowerCase()===buyer.toLowerCase()&&String(pair.sub9||'').trim()===sub9)){showToast('Такая пара баер → SUB9 уже есть');return;}
      const previous=values[index];
      values[index]={buyer,sub9,assistantTag,pixel};
      reconcileSub9(previous,values[index]);
      if((previous.assistantTag||'')!==assistantTag)setBuyerAssistantTag(buyer,assistantTag);
      if((previous.pixel||'')!==pixel)setBuyerPixel(buyer,pixel);
      saveLinkDictionary();showToast('Настройки баера сохранены');return;
    }
    if(button.dataset.dictionaryAction==='use'){
      if(['domains','sevenDomains'].includes(kind))chosenPlatform=defaults.platform=kind==='sevenDomains'?'7kWTF':'LinkiGroup';
      defaults[meta.defaultKey]=kind==='buyers'?values[index].buyer:values[index];
      const defaultField=document.getElementById(meta.defaultField);
      if(defaultField)defaultField.value=kind==='buyers'?values[index].buyer:values[index];
      if(kind==='buyers'){
        defaults.sub9=syncTemplateSub9Options(values[index].buyer,values[index].sub9);
        defaults.assistantTag=syncTemplateAssistantTag(values[index].buyer);
        defaults.pixel=syncTemplatePixel(values[index].buyer);
      }
      if(kind==='pixels')linkBuilderDefaults().pixel=values[index];
      if(storyDrawer.open&&['domains','sevenDomains'].includes(kind)){
        document.getElementById('storyBuilderPlatform').value=chosenPlatform;
        document.getElementById('storyBuilderDomain').value=values[index];
      }
      saveLinkDictionary();showToast(meta.label+' подставлен в шаблон');return;
    }
    if(button.dataset.dictionaryAction==='delete'){
      if(kind==='sub9'){
        const bound=settings.options.buyers.filter(pair=>String(pair.sub9)===String(values[index]));
        if(bound.length>1&&!confirm('Удалить sub9 '+values[index]+' у всех привязанных баеров: '+bound.map(pair=>pair.buyer).join(', ')+'?'))return;
      }
      const removed=values.splice(index,1)[0];
      if(['domains','sevenDomains'].includes(kind))saveDomainNote(kind,removed,removed,'');
      if(kind==='buyers')reconcileSub9(removed);
      if(kind==='sub9'){
        for(const pair of settings.options.buyers)if(String(pair.sub9)===String(removed))pair.sub9='';
        if(String(defaults.sub9)===String(removed))defaults.sub9='';
      }
      if(defaults[meta.defaultKey]===removed)defaults[meta.defaultKey]='';
      settings.options[kind]=values;
      saveLinkDictionary();showToast('Значение удалено из справочника');return;
    }
    if(button.dataset.dictionaryAction==='save'){
      if(kind==='buyers')return;
      const input=button.closest('.lb-dictionary-item').querySelector('[data-dictionary-edit]');
      const value=input.value.trim();if(!value){showToast('Значение не может быть пустым');input.focus();return;}
      const previous=values[index];
      const duplicate=values.some((item,itemIndex)=>itemIndex!==index&&String(item).toLowerCase()===value.toLowerCase());
      if(duplicate){showToast('Такое значение уже есть в справочнике');return;}
      const note=button.closest('.lb-dictionary-item').querySelector('[data-domain-note]');
      if(note)saveDomainNote(kind,previous,value,note.value);
      values[index]=value;
      if(kind==='sub9')for(const pair of settings.options.buyers)if(String(pair.sub9)===String(previous))pair.sub9=value;
      if(defaults[meta.defaultKey]===previous)defaults[meta.defaultKey]=value;
      settings.options[kind]=values;saveLinkDictionary();showToast('Значение обновлено');
    }
  });

  function collectLaunchDomains(){
    // Preserve dictionary order: the first entry is the fallback for that platform.
    const options=linkBuilderOptions();
    const seen={};
    for(const kind of ['domains','sevenDomains']){
      seen[kind]=new Set(options[kind].map(value=>String(value).trim().toLowerCase()));
    }
    for(const creative of (state.linkBuilders||[]).filter(activeBuilder)){
      for(const row of creative.rows||[]){
        const value=String(row.domain||'').trim();
        const kind=domainKey(isLinkiHost(value)?'LinkiGroup':row.platform);
        if(!value||seen[kind].has(value.toLowerCase()))continue;
        seen[kind].add(value.toLowerCase());
        options[kind].push(value);
      }
    }
  }
  function renderLinkBuilder(){
    renderDubControls();
    const wrap=document.getElementById('linkBuilderList');
    const archiveWrap=document.getElementById('linkBuilderArchive');
    const priorSettings=(state.linkBuilders||[]).find(entry=>entry.id==='__link_builder_settings__');
    const priorOptions=JSON.stringify(priorSettings?.settings?.options||null);
    collectLaunchDomains();
    const options=linkBuilderOptions(),defaults=linkBuilderDefaults();
    const buyerName=presetBuyer();
    let changed=priorOptions!==JSON.stringify(options);
    const now=Date.now();
    (state.linkBuilders||[]).filter(activeBuilder).forEach(creative=>{
      if(!/^\d{4}$/.test(String(creative.code||'').trim())){creative.code=newLinkBuilderCode();changed=true;}
      (creative.rows||[]).forEach(row=>{
        if(!row.buyer){row.buyer=row.bundleName||row.tail||buyerName;changed=true;}

        const linkedPixel=buyerPixel(row.buyer);
        if(row.pixel==null&&linkedPixel){row.pixel=linkedPixel;changed=true;}
      });
      if(linkCreativeShouldArchive(creative,now)){creative.archivedAt=now;changed=true;}
    });
    if(changed)saveState(true);
    const allCreatives=(state.linkBuilders||[]).filter(activeBuilder);
    const creatives=allCreatives.filter(item=>!item.archivedAt).slice().sort((a,b)=>Number(b.updatedAt||0)-Number(a.updatedAt||0));
    const archived=allCreatives.filter(item=>item.archivedAt).slice().sort((a,b)=>Number(b.archivedAt||0)-Number(a.archivedAt||0));
    const selectedBuyer=defaults.buyer||buyerName;
    document.getElementById('lbPlatform').value=formPlatform();
    syncPlatform('lb',false);
    document.getElementById('lbSevenDomains').replaceChildren(...options.sevenDomains.map(d=>new Option(domainLabel('sevenDomains',d),d)));
    const formDefaults={lbBuyerName:selectedBuyer,lbAssistantTag:defaults.assistantTag??buyerAssistantTag(selectedBuyer),lbDefaultDomain:formDomain(formPlatform(),defaults),lbDefaultSub9:defaults.sub9,lbDefaultPixel:defaults.pixel||buyerPixel(selectedBuyer),lbDefaultDate:defaults.date||todayStr()};
    const dateInput=document.getElementById('lbDefaultDate');
    if(dateInput&&document.activeElement!==dateInput)dateInput.value=formDefaults.lbDefaultDate||'';
    document.getElementById('lbDomains').replaceChildren(...options.domains.map(d=>new Option(domainLabel('domains',d),d)));
    document.getElementById('lbBuyers').innerHTML=[...new Set(options.buyers.map(pair=>String(pair.buyer||'').trim()).filter(Boolean))].map(buyer=>'<option value="'+escapeHtmlAttr(buyer)+'"></option>').join('');
    document.getElementById('lbSub9').innerHTML=[...new Set([...options.sub9,...options.buyers.map(pair=>pair.sub9)].map(value=>String(value||'').trim()).filter(Boolean))].map(v=>'<option value="'+escapeHtmlAttr(v)+'"></option>').join('');
    document.getElementById('lbPixels').innerHTML=[...new Set([...options.pixels,...options.buyers.map(pair=>pair.pixel)].filter(Boolean))].map(v=>'<option value="'+escapeHtmlAttr(v)+'"></option>').join('');
    const setPresetOptions=(selectId,values,current,emptyLabel)=>{
      const select=document.getElementById(selectId);
      if(!select)return;
      const unique=Array.from(new Set([...values,current].map(value=>String(value||'').trim()).filter(Boolean)));
      select.innerHTML='<option value="">'+emptyLabel+'</option>'+unique.map(value=>'<option value="'+escapeHtmlAttr(value)+'">'+escapeHtml(value)+'</option>').join('');
      select.value=unique.some(value=>value===current)?current:'';
    };
    const domainInput=document.getElementById('lbDefaultDomain');
    if(domainInput&&document.activeElement!==domainInput)domainInput.value=formDefaults.lbDefaultDomain||'';
    setPresetOptions('lbBuyerName',options.buyers.map(pair=>pair.buyer),formDefaults.lbBuyerName,'Выбрать байера');
    const assistantInput=document.getElementById('lbAssistantTag');
    if(assistantInput&&document.activeElement!==assistantInput)assistantInput.value=formDefaults.lbAssistantTag||'';
    syncTemplateSub9Options(formDefaults.lbBuyerName,formDefaults.lbDefaultSub9);
    setPresetOptions('lbDefaultPixel',[...options.pixels,...options.buyers.map(pair=>pair.pixel)],formDefaults.lbDefaultPixel,isSeven(formPlatform())?'Выбери пиксель':'Без пикселя');
    renderLinkDictionary();
    renderGeoDomains('lb');
    if(archiveWrap)archiveWrap.innerHTML='<details class="lb-archive-panel"><summary>Архив крео <span>'+archived.length+'</span></summary><div class="lb-archive-list">'+
      (archived.length?archived.map(creative=>'<div class="lb-archive-item"><div><strong>'+escapeHtml(creative.name||'Без названия')+'</strong><small>CBO'+escapeHtml(creative.code||'0000')+' · '+(creative.rows||[]).length+' GEO · в архиве с '+new Date(creative.archivedAt).toLocaleDateString('ru-RU')+'</small></div><button class="btn btn-ghost" type="button" data-link-restore="'+escapeHtmlAttr(creative.id)+'">Восстановить</button></div>').join(''):'<p class="lb-archive-empty">Здесь появятся крео без изменений более 3 дней.</p>')+
      '</div></details>';
    if(!creatives.length){wrap.innerHTML=archived.length?'<div class="lb-empty-state"><span>◷</span><strong>Активных крео нет</strong><small>Старые крео находятся в архиве ниже. Их можно восстановить.</small></div>':'<div class="lb-empty-state"><span>✳</span><strong>Пока нет готовых ссылок</strong><small>Заполни GEO и шаблон выше — CRM создаст все ссылки одним нажатием.</small></div>';return;}
    if(!activeLinkCreativeId||!creatives.some(item=>item.id===activeLinkCreativeId))activeLinkCreativeId=creatives[0].id;
    wrap.innerHTML=creatives.map(creative=>{
      const rows=Array.isArray(creative.rows)?creative.rows:[];
      const opened=creative.id===activeLinkCreativeId;
      return '<details class="lb-creative" data-creative-id="'+creative.id+'" '+(opened?'open':'')+'><summary class="lb-creative-summary">'+
        '<span class="lb-summary-main"><span class="lb-kicker">'+(escapeHtml(rows[0]?.platform||'LinkiGroup'))+'</span><strong>'+escapeHtml(creative.name||'Без названия')+'</strong><code>'+escapeHtml(creative.code||'')+'</code></span>'+
        '<span class="lb-summary-meta">'+rows.length+' GEO · '+rows.filter(row=>linkBuilderUrl(creative,row)).length+' ссылок</span><span class="lb-summary-caret">⌄</span></summary>'+
        '<div class="lb-creative-content"><div class="lb-creative-tools">'+
        '<label>Текст / вариация<input data-link-creative-field="name" value="'+escapeHtml(creative.name||'')+'" placeholder="lobok_[story]"></label>'+
        '<label>Добавить GEO списком<input data-link-bulk placeholder="IT, ES, FR"></label>'+
        '<button class="btn btn-ghost" type="button" data-link-action="add-geos" data-creative-id="'+creative.id+'">Добавить GEO</button>'+
        '<button class="btn btn-ghost" type="button" data-link-action="add-row" data-creative-id="'+creative.id+'">+ Одна строка</button>'+
        '<button class="btn btn-danger" type="button" data-link-action="delete-creative" data-creative-id="'+creative.id+'">Удалить крео</button></div>'+
        '<div class="lb-table-wrap record-scroll"><table class="lb-table record-table"><thead><tr><th>GEO</th><th>Домен</th><th>Баер</th><th>sub9</th><th>Готовая ссылка</th><th></th></tr></thead><tbody>'+
        (rows.length?rows.map(row=>linkBuilderRowHtml(creative,row)).join(''):'<tr><td colspan="6" class="lb-empty-row">В этом крео пока нет GEO.</td></tr>')+
        '</tbody></table></div></div></details>';
    }).join('');
    wrap.querySelectorAll('.lb-creative').forEach(detail=>detail.addEventListener('toggle',()=>{if(detail.open)activeLinkCreativeId=detail.dataset.creativeId;}));
  }
  function readLinkTemplate(){
    const field=id=>document.getElementById(id)?.value||'';
    const name=field('linkCreativeName').trim();
    const geos=launchGeos();
    const values={
      platform:alignDomain('lb'),buyer:field('lbBuyerName').trim(),
      assistantTag:cleanAssistantTag(field('lbAssistantTag')),
      domain:field('lbDefaultDomain').trim(),
      sub9:field('lbDefaultSub9').trim(),
      pixel:field('lbDefaultPixel').trim(),
      date:field('lbDefaultDate')||todayStr()
    };
    if(!name){showToast('Укажи текст или вариацию крео');document.getElementById('linkCreativeName')?.focus();return null;}
    if(!geos.length){showToast('Добавь один или несколько GEO');document.getElementById('lbGeoList')?.focus();return null;}
    if(!values.buyer){showToast('Выбери баера в справочнике');return null;}
    if(isSeven(values.platform)&&!/^\d+$/.test(values.pixel)){showToast('Выбери числовой пиксель для '+values.platform);return null;}
    if(!values.sub9){showToast('Укажи sub9');document.getElementById('lbDefaultSub9')?.focus();return null;}
    return {name,geos,values};
  }
  function saveLinkTemplateDefaults(values){
    rememberBuyerPixel(values);
    linkBuilderSettings().defaults={...values};
    rememberLinkBuilderValue('domain',values.domain,values.platform);
    rememberLinkBuilderValue('sub9',values.sub9);
  }
  function saveTemplateFieldDefaults(pixelChanged=false){
    const defaults=linkBuilderDefaults();
    const field=(id,fallback='')=>document.getElementById(id)?.value??fallback;
    const values={
      platform:platformOf('lb'),buyer:field('lbBuyerName',defaults.buyer).trim(),
      assistantTag:cleanAssistantTag(field('lbAssistantTag',defaults.assistantTag??buyerAssistantTag(defaults.buyer))),
      domain:field('lbDefaultDomain',defaults.domain).trim(),
      sub9:field('lbDefaultSub9',defaults.sub9).trim(),
      pixel:field('lbDefaultPixel',defaults.pixel).trim(),
      date:field('lbDefaultDate')||todayStr()
    };
    if(pixelChanged)rememberBuyerPixel(values,true);
    Object.assign(defaults,values);
    rememberLinkBuilderValue('domain',values.domain,values.platform);
    rememberLinkBuilderValue('sub9',values.sub9);
    if(values.pixel){
      const pixels=linkBuilderOptions().pixels;
      if(!pixels.some(value=>String(value).toLowerCase()===values.pixel.toLowerCase()))pixels.unshift(values.pixel);
    }
    saveState(true);
  }
  let dubCatalog=null;
  let loadingDubDomains=false;
  function storyChoices(select){
    const selected=select.value;
    select.replaceChildren(new Option('Без привязки',''));
    for(const doc of state.creativeTextDocs||[]){
      for(const variation of doc.variations||[]){
        if(isDefaultText(variation))continue;
        select.add(new Option(doc.title+' / '+variation.title,JSON.stringify([doc.id,variation.id])));
      }
    }
    select.value=selected;
    if(select.selectedIndex<0)select.selectedIndex=0;
  }
  const launchMM=()=>document.getElementById('lbProvider').value==='mm';
  function renderLaunchDomains(){
    if(!launchMM())return;
    const field=document.getElementById('lbDubDomain');
    const preferred=linkBuilderSettings().mmDomain;
    field.replaceChildren(...mmDomains.map(host=>new Option(host,host)));
    if(mmDomains.includes(preferred))field.value=preferred;
    if(!mmDomains.length)field.add(new Option(mmLoading?'Загрузка…':'Нет активных доменов',''));
    field.disabled=mmLoading||!mmDomains.length;
    document.getElementById('refreshDubList').disabled=mmLoading;
    document.getElementById('lbShortStatus').textContent=mmError||mmUnavailable.map(d=>d.host+' · '+d.why).join(', ');
  }
  document.getElementById('lbProvider').onchange=()=>{
    renderDubControls();
    renderGeoDomains('lb');
  };
  document.getElementById('refreshDubList').onclick=()=>launchMM()?loadMMDomains(true):loadDubDomains();
  function renderDubControls(){
    const saved=linkBuilderSettings().dubDomain||'';
    for(const id of ['lbDubDomain','shortDubDomain']){
      if(id==='lbDubDomain'&&launchMM()){renderLaunchDomains();continue;}
      const select=document.getElementById(id);
      if(id==='lbDubDomain'){select.disabled=false;document.getElementById('refreshDubList').disabled=false;document.getElementById('lbShortStatus').textContent='';}
      select.replaceChildren(new Option(dubCatalog?.fallback||'Основной домен Dub',''));
      for(const domain of new Set([...(dubCatalog?.domains||[]),...(saved?[saved]:[])]))select.add(new Option(domain,domain));
      select.value=saved;
    }
    for(const id of ['lbStory','shortStory'])storyChoices(document.getElementById(id));
    renderManualDubHistory();
    if(launchMM()&&!mmLoading&&!mmDomains.length&&!mmUnavailable.length&&!mmError)loadMMDomains();
    if((!launchMM()||shortenerMode)&&dubCatalog===null&&!loadingDubDomains)loadDubDomains();
  }
  async function loadDubDomains(){
    if(loadingDubDomains)return;
    loadingDubDomains=true;
    try{dubCatalog=await shortenerApi('dub/domains');}
    catch(error){dubCatalog={domains:[]};showToast(error.message);}
    finally{loadingDubDomains=false;renderDubControls();renderGeoDomains('lb');renderStoryBuilder();}
  }
  for(const id of ['lbDubDomain','shortDubDomain']){
    document.getElementById(id).addEventListener('change',event=>{
      linkBuilderSettings()[id==='lbDubDomain'&&launchMM()?'mmDomain':'dubDomain']=event.target.value;saveState(true);renderDubControls();
    });
  }
  document.querySelectorAll('[data-refresh-dub]').forEach(button=>button.addEventListener('click',loadDubDomains));
  const dubPending=new Set();
  async function shortenCreativeRow(creative,row){
    const assigned=knownPlatform(row.domain,linkBuilderOptions());
    if(assigned&&assigned!==(row.platform||'LinkiGroup'))return showToast('Создай ссылку для '+assigned);
    const targetUrl=linkBuilderUrl(creative,row);
    if(!targetUrl || dubPending.has(row.id))return;
    dubPending.add(row.id);
    try{
      const canvas=shortenerCanvasQuery();
      const response=await fetch('/api/shortener/dub'+canvas,{
        method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({targetUrl,platform:row.platform||"LinkiGroup",sub1:linkBuilderSub1(creative,row),domain:row.dubDomain??creative.dubDomain??linkBuilderSettings().dubDomain,referenceId:row.id})
      });
      const data=await response.json();
      if(!response.ok || !data.shortUrl)throw new Error(data.error||'Не удалось получить ссылку Dub');
      storeShort(creative,row,targetUrl,data.shortUrl,'dub');
    }catch(error){
      showToast(row.geo+' · '+error.message);
    }finally{
      dubPending.delete(row.id);
      if(currentView==='link-builder')renderLinkBuilder();
    }
  }
  async function createLinkBatch(){
    const button=document.getElementById('createLinkBatchBtn');
    if(button.disabled)return;
    const form=readLinkTemplate();if(!form)return;
    const linked=launchDoc(),variants=storyVariants(linked);
    const mm=launchMM(),shortDomain=document.getElementById('lbDubDomain').value;
    const rows=form.geos.map(geo=>{
      const choice=geoPreferences(false,linked,variants.get(geo),geo,form.values.platform);
      const row=geoRow(geo,form.values,choice);
      if(mm)Object.assign(row,{shortProvider:'mm',mmDomain:choice.mmDomain||shortDomain});
      return row;
    });
    const creative={id:uid(),code:newLinkBuilderCode(),name:form.name,rows,updatedAt:Date.now()};
    creative.story=document.getElementById('lbStory').value;
    if(creative.story){
      const doc=textDocById(JSON.parse(creative.story)[0]);
      if(!doc)return showToast('Выбери файл');
      const existing=storyIndex(doc,form.values.platform);
      creative.rows=creative.rows.filter(row=>!existing.has(storyGeo(row.geo)));
      if(!creative.rows.length)return showToast('Все GEO уже есть для этой платформы');
    }
    if(creative.rows.some(row=>!row.domain)){
      showToast('Укажи домен по умолчанию или выбери домен для каждого GEO');
      document.getElementById('lbDefaultDomain').focus();return;
    }
    if(mm){
      if(mmLoading||creative.rows.some(row=>!mmDomains.includes(row.mmDomain)))return showToast(mmError||'Выбери активный короткий домен для каждого GEO.');
      if(creative.rows.some(row=>mmHosts().includes(domainHost(row.domain))))return showToast('Укажи сайт назначения отдельно от короткого домена.');
      creative.mmDomain=shortDomain;
    }
    creative.dubDomain=linkBuilderSettings().dubDomain||'';
    state.linkBuilders.unshift(creative);activeLinkCreativeId=creative.id;saveLinkTemplateDefaults(form.values);saveState(true);renderLinkBuilder();
    const nameField=document.getElementById('linkCreativeName'),geoField=document.getElementById('lbGeoList');
    if(nameField)nameField.value='';if(geoField)geoField.value='';
    launchDomains.clear();
    renderGeoDomains('lb');
    button.disabled=true;
    try{
      for(const row of creative.rows.slice()){
        if(!getLinkCreative(creative.id))return;
        if(mm)await createMMRow(creative,row,'launch');
        else await shortenCreativeRow(creative,row);
      }
      showToast('Готово коротких ссылок: '+creative.rows.filter(row=>row.dubUrl).length+' из '+creative.rows.length);
    }catch(error){showToast(error.message);}
    finally{button.disabled=false;renderLinkBuilder();}
  }
  document.getElementById('lbBuyerName').addEventListener('change',event=>{syncTemplateSub9Options(event.target.value,document.getElementById('lbDefaultSub9')?.value);syncTemplateAssistantTag(event.target.value);syncTemplatePixel(event.target.value);saveTemplateFieldDefaults();});
  bindDomainPicker('lb');
  bindDomainPicker('storyBuilder');
  ['lbAssistantTag','lbDefaultDomain','lbDefaultSub9','lbDefaultPixel','lbDefaultDate'].forEach(id=>{
    document.getElementById(id).addEventListener('change',()=>saveTemplateFieldDefaults(id==='lbDefaultPixel'));
  });
  document.getElementById('createLinkBatchBtn').addEventListener('click',createLinkBatch);
  document.getElementById('linkCreativeName').addEventListener('keydown',event=>{if(event.key==='Enter')createLinkBatch();});
  document.getElementById('lbGeoList').addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();createLinkBatch();}});
  document.getElementById('linkBuilderList').addEventListener('change',event=>{
    const creativeInput=event.target.closest('[data-link-creative-field]');
    if(creativeInput){const creative=getLinkCreative(creativeInput.closest('[data-creative-id]')?.dataset.creativeId);if(!creative)return;creative.name=creativeInput.value.trim()||'creative';creative.updatedAt=Date.now();saveState(true);renderLinkBuilder();return;}
    const input=event.target.closest('[data-link-field]');if(!input)return;
    const card=input.closest('[data-creative-id]'),rowId=input.closest('[data-row-id]')?.dataset.rowId;
    const creative=getLinkCreative(card?.dataset.creativeId),row=creative?.rows?.find(item=>item.id===rowId);if(!row)return;
    if(input.dataset.linkField==='domain'){
      const assigned=knownPlatform(input.value,linkBuilderOptions());
      if(assigned&&assigned!==(row.platform||'LinkiGroup')){
        input.value=row.domain||'';
        return showToast('Домен относится к '+assigned+'. Создай ссылку на этой платформе.');
      }
    }
    row[input.dataset.linkField]=input.value.trim();
    if(['domain','sub9'].includes(input.dataset.linkField))rememberLinkBuilderValue(input.dataset.linkField,row[input.dataset.linkField],row.platform);
    if(input.dataset.linkField==='buyer'){
      const values=buyerSub9Values(row.buyer);
      if(values.length&&!values.includes(row.sub9))row.sub9=values[0];
      row.assistantTag=buyerAssistantTag(row.buyer);
      row.pixel=buyerPixel(row.buyer);
    }
    if(input.dataset.linkField==='assistantTag')row.assistantTag=cleanAssistantTag(row.assistantTag);
    if(input.dataset.linkField==='pixel'){const pixels=linkBuilderOptions().pixels;if(row.pixel&&!pixels.some(value=>String(value).toLowerCase()===row.pixel.toLowerCase()))pixels.unshift(row.pixel);}
    creative.updatedAt=Date.now();saveState(true);renderLinkBuilder();
  });
  document.getElementById('linkBuilderList').addEventListener('click',event=>{
    const button=event.target.closest('[data-link-action]');if(!button)return;
    const creative=getLinkCreative(button.dataset.creativeId);
    if(button.dataset.linkAction==='delete-creative'){if(!creative)return;state.linkBuilders=state.linkBuilders.filter(item=>item.id!==creative.id);activeLinkCreativeId=state.linkBuilders[0]?.id||null;saveState(true);renderLinkBuilder();return;}
    if(!creative)return;
    if(!Array.isArray(creative.rows))creative.rows=[];
    if(button.dataset.linkAction==='add-row'){const defs=linkBuilderDefaults(),last=creative.rows[creative.rows.length-1];creative.rows.push(makeLinkRow('',last||defs));creative.updatedAt=Date.now();saveState(true);renderLinkBuilder();return;}
    if(button.dataset.linkAction==='add-geos'){
      const card=button.closest('.lb-creative'),input=card?.querySelector('[data-link-bulk]');
      if(!input){showToast('Поле GEO не найдено. Обнови страницу и повтори попытку.');return;}
      const geos=Array.from(new Set(input.value.split(/[,\n;\s]+/).map(value=>value.trim().toUpperCase()).filter(Boolean)));
      if(!geos.length){showToast('Вставь GEO через запятую');input.focus();return;}
      const existing=new Set(creative.rows.map(row=>String(row.geo||'').toUpperCase()));
      const defaults=creative.rows[creative.rows.length-1]||linkBuilderDefaults();
      geos.forEach(geo=>{if(!existing.has(geo)){creative.rows.push(makeLinkRow(geo,defaults));existing.add(geo);}});
      creative.updatedAt=Date.now();saveState(true);renderLinkBuilder();showToast('GEO добавлены');return;
    }
    const row=creative.rows.find(item=>item.id===button.dataset.rowId);if(!row)return;
    if(button.dataset.linkAction==='dub'){
      if(row.dubUrl && row.dubTarget===linkBuilderUrl(creative,row))copyBuilderText(cleanDubLink(row.dubUrl),'Короткая ссылка');
      else if(row.shortProvider==='mm'){
        if(row.mmAttempt===linkBuilderUrl(creative,row)){
          if(!confirm('Запрос уже отправлялся. Проверь историю TraffBraza. Подтверждаешь, что ссылки нет и можно разрешить повтор?'))return;
          delete row.mmAttempt;saveState(true);renderLinkBuilder();return;
        }
        if(!mmDomains.includes(row.mmDomain)){
          const domain=document.getElementById('lbDubDomain').value;
          if(!launchMM()||!mmDomains.includes(domain))return showToast('Выбери активный домен MM Team в форме запуска.');
          row.mmDomain=domain;
        }
        createMMRow(creative,row,'launch').catch(error=>showToast(error.message)).finally(renderLinkBuilder);
      }
      else shortenCreativeRow(creative,row);
      return;
    }
    if(button.dataset.linkAction==='delete-row'){creative.rows=creative.rows.filter(item=>item.id!==row.id);creative.updatedAt=Date.now();saveState(true);renderLinkBuilder();return;}
    if(button.dataset.linkAction==='copy-full')copyBuilderText(linkBuilderUrl(creative,row),'Ссылка');
    if(button.dataset.linkAction==='copy-sub1')copyBuilderText(linkBuilderSub1(creative,row),'sub1');
    if(button.dataset.linkAction==='copy-params')copyBuilderText(linkBuilderParams(creative,row),'Параметры');
  });
  document.getElementById('linkBuilderArchive')?.addEventListener('click',event=>{
    const button=event.target.closest('[data-link-restore]');if(!button)return;
    const creative=getLinkCreative(button.dataset.linkRestore);if(!creative)return;
    creative.archivedAt=null;creative.updatedAt=Date.now();activeLinkCreativeId=creative.id;
    saveState(true);renderLinkBuilder();showToast('Крео восстановлено из архива');
  });
  setInterval(()=>{
    if(currentView==='link-builder'&&(state.linkBuilders||[]).some(item=>activeBuilder(item)&&linkCreativeShouldArchive(item)))renderLinkBuilder();
  },60*60*1000);

  // ---------- META REPORT GENERATOR ----------
  const META_REPORT_URL_TEMPLATES={
    performance:'https://adsmanager.facebook.com/adsmanager/reporting/business_view?act={AD_ACCOUNT_ID}&ads_manager_write_regions=true&business_id={BUSINESS_ID}&global_scope_id={BUSINESS_ID}&breakdowns=campaign_name%2Cadset_name%2Cad_name%2Caccount_id&default_attribution_windows=&empty_comparison_time_range=true&filter_set=had_delivery-STRING%1EEQUAL%1E%221%22&limit=50&locked_dimensions=1&metrics=spend%2Cctr%2Ccpm%2Cactions%3Alink_click%2Cactions%3Alead%2Cactions%3Aomni_purchase%2Cactions%3Aomni_complete_registration%2Cclicks%2Ccpc&report_name=&sort_spec=spend~desc&target_currency=USD&view_type=TABLE',
    leads:'https://adsmanager.facebook.com/adsmanager/reporting/business_view?act={AD_ACCOUNT_ID}&ads_manager_write_regions=true&business_id={BUSINESS_ID}&global_scope_id={BUSINESS_ID}&breakdowns=account_name%2Ccampaign_name%2Cadset_name&default_attribution_windows=&empty_comparison_time_range=true&filter_set=had_delivery-STRING%1EEQUAL%1E%221%22&locked_dimensions=2&metrics=spend%2Cactions%3Alead%2Ccost_per_action_type%3Alead%2Cactions%3Aomni_complete_registration%2Cactions%3Aomni_purchase%2Cadset_delivery&report_name=&time_range=2026-09-23_2026-09-24%2Ctoday&target_currency=USD'
  };
  let generatedMetaReportUrl='';
  function metaId(value){ return String(value||'').trim(); }
  function buildMetaReportUrl(adAccountId,businessManagerId,variant){
    const template=META_REPORT_URL_TEMPLATES[variant]||META_REPORT_URL_TEMPLATES.performance;
    return template
      .replaceAll('{AD_ACCOUNT_ID}',adAccountId)
      .replaceAll('{BUSINESS_ID}',businessManagerId);
  }
  function generateMetaReport(){
    const adAccountId=metaId(document.getElementById('metaAdAccountId').value);
    const businessManagerId=metaId(document.getElementById('metaBusinessManagerId').value);
    if(!adAccountId || !businessManagerId){ showToast('Заполни Ad Account ID и Business Manager ID'); return; }
    generatedMetaReportUrl=buildMetaReportUrl(adAccountId,businessManagerId,document.getElementById('metaReportVariant').value);
    document.getElementById('metaReportLink').textContent=generatedMetaReportUrl;
    document.getElementById('metaReportDebug').textContent=generatedMetaReportUrl;
    document.getElementById('metaReportResult').hidden=false;
  }
  document.getElementById('generateMetaReportBtn').addEventListener('click',generateMetaReport);
  ['metaAdAccountId','metaBusinessManagerId'].forEach(id=>document.getElementById(id).addEventListener('keydown',event=>{ if(event.key==='Enter') generateMetaReport(); }));
  document.getElementById('copyMetaReportBtn').addEventListener('click',()=>copyBuilderText(generatedMetaReportUrl,'Ссылка'));
  document.getElementById('openMetaReportBtn').addEventListener('click',()=>{ if(!generatedMetaReportUrl) return; window.open(generatedMetaReportUrl,'_blank','noopener,noreferrer'); });

  // ---------- CREATIVE TEXT DOCS ----------
  let activeTextDocId=null, activeTextVariationId=null, creativeTextSaveTimer=null, creativeTextMode='library';
  function textDocDateKey(value){
    const date=new Date(value);
    if(!Number.isFinite(date.getTime())) return '';
    const offset=date.getTimezoneOffset()*60000;
    return new Date(date.getTime()-offset).toISOString().slice(0,10);
  }
  function textDocDateLabel(value){
    const date=new Date(value);
    return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric'}).format(date) : 'Дата создания не указана';
  }
  function textDocById(id){ return (state.creativeTextDocs||[]).find(doc=>doc.id===id); }
  function activeTextDoc(){ return textDocById(activeTextDocId) || (state.creativeTextDocs||[])[0] || null; }
  function isDefaultText(item){
    return !!item&&(item.isDefault===true||String(item.title||'').trim().toLowerCase()==='default');
  }
  function ensureDefaultText(doc){
    const items=doc.variations||(doc.variations=[]);
    let item=items.find(v=>isDefaultText(v)&&!v.archivedAt);
    if(!item){
      item={id:uid(),title:'Default',content:'',updatedAt:Date.now()};
      items.unshift(item);
    }else if(items[0]!==item){
      items.splice(items.indexOf(item),1);
      items.unshift(item);
    }
    item.isDefault=true;
    item.parentId='';
  }
  function activeTextVariation(doc){ return doc && (doc.variations||[]).find(item=>item.id===activeTextVariationId) || (doc&&doc.variations||[]).find(item=>!item.archivedAt) || null; }
  function variationTreeHtml(items,parentId='',depth=0){
    return items.filter(item=>String(item.parentId||'')===parentId).map(item=>`<div class="creative-text-tree-node" style="--tree-depth:${depth}"><button class="creative-text-variation ${item.id===activeTextVariationId?'active':''}" data-text-variation-id="${item.id}" type="button">${window.crmIcon('file')}${escapeHtml(item.title||'Вариация')}</button><button ${isDefaultText(item)?'hidden disabled':''} class="creative-text-variation-delete" data-text-action="delete-variation" data-text-variation-id="${item.id}" type="button" title="Удалить вариацию">×</button></div>${variationTreeHtml(items,item.id,depth+1)}`).join('');
  }
  setupVisuals(activeTextDoc,textDocById,()=>saveState(true));
  function renderCreativeTexts(){
    const docs=state.creativeTextDocs||[];
    document.getElementById('openCreativeTextArchiveBtn').hidden=window.currentUser?.role!=='admin';
    const doc=activeTextDoc();
    if(doc) activeTextDocId=doc.id;
    if(doc&&creativeTextMode==='editor')ensureDefaultText(doc);
    const variation=activeTextVariation(doc);
    if(variation) activeTextVariationId=variation.id;
    const docTitle=document.getElementById('creativeTextDocTitle');
    docTitle.value=doc ? (doc.title||'Без названия') : '';
    docTitle.disabled=!doc;
    const share=document.getElementById('shareText');
    share.hidden=!doc||!['buyer','assistant'].includes(window.currentUser?.role);
    share.onclick=()=>window.copyTextLink(share,window.textShareId(doc.id));
    document.getElementById('showVisuals').textContent='Визуалы · '+(doc?.visuals?.length||0);
    document.getElementById('deleteCreativeTextDocBtn').disabled=!doc||!window.textInfo(doc.id).canDelete;
    document.getElementById('documentAuthor').textContent=doc?'Автор · '+(window.textInfo(doc.id).author||'—'):'';
    document.getElementById('addCreativeTextVariationBtn').disabled=!doc;
    document.getElementById('addCreativeTextChildBtn').disabled=!variation||isDefaultText(variation);
    document.getElementById('creativeTextLibrary').style.display=creativeTextMode==='library'?'block':'none';
    document.getElementById('creativeTextWorkspace').style.display=creativeTextMode==='editor'&&doc?'block':'none';
    if(creativeTextMode==='library')renderFileList();
    document.getElementById('creativeTextVariationList').innerHTML=doc ? `<div class="creative-text-tree-title">Вариации</div>${variationTreeHtml((doc.variations||[]).filter(item=>!item.archivedAt).map(item=>({...item,parentId:doc.variations.some(parent=>parent.id===item.parentId&&!parent.archivedAt)?item.parentId:''})))||'<p class="creative-text-muted">Добавь первую вариацию.</p>'}` : '';
    const archived=(doc?.variations||[]).filter(item=>item.archivedAt);
    if(archived.length){
      const archive=document.createElement('details');
      archive.open=!!variation?.archivedAt;
      const title=document.createElement('summary');
      title.textContent='Архив крео ('+archived.length+')';
      archive.appendChild(title);
      for(const item of archived){
        const button=document.createElement('button');
        button.type='button';button.className='creative-text-doc';
        button.dataset.textVariationId=item.id;
        button.textContent=item.title;
        archive.appendChild(button);
      }
      document.getElementById('creativeTextVariationList').appendChild(archive);
    }
    const archiveToggle=document.getElementById('archiveStoryVariation');
    archiveToggle.disabled=!variation||isDefaultText(variation);
    archiveToggle.textContent=variation?.archivedAt?'Вернуть из архива':'В архив';
    document.getElementById('openStoryLinks').disabled=!variation;
    document.getElementById('pullStoryLink').disabled=!variation;
    const editor=document.getElementById('creativeTextEditor');
    renderStoryBuilder();
    editor.innerHTML=variation ? `<input class="creative-text-title" data-text-edit="title" ${isDefaultText(variation)?'readonly':''} value="${escapeHtml(variation.title||'Вариация')}" aria-label="Название вариации"><textarea class="creative-text-body" data-text-edit="content" placeholder="${isDefaultText(variation)?'Вставь оригинал на своём языке. Ссылки здесь не создаются.':'Вставь сюда текст для крео…'}">${escapeHtml(variation.content||'')}</textarea><div class="creative-text-status">${isDefaultText(variation)?'Оригинал · без ссылок · ':''}Автосохранение</div>` : '<div class="creative-text-empty"><strong>Выбери или создай вариацию</strong><span>Внутри можно хранить отдельный текст для каждого варианта крео.</span></div>';
    const area=editor.querySelector('textarea');
    if(area){
      const count=document.createElement('span');
      editor.querySelector('.creative-text-status').append(count);
      const update=()=>count.textContent=area.value.length.toLocaleString('ru')+' симв.';
      area.addEventListener('input',update);
      update();
    }
  }
  function addNamedVariations(doc,input){
    const seen=new Set(doc.variations.map(item=>item.title.trim().toLowerCase()));
    const added=[];
    for(const value of input.split(/[,;\n]+/)){
      const title=value.trim(),key=title.toLowerCase();
      if(!title||key==='default'||seen.has(key))continue;
      seen.add(key);
      added.push({id:uid(),title,content:'',updatedAt:Date.now()});
    }
    doc.variations.push(...added);
    return added;
  }
  const variationDialog=document.getElementById('variationDialog');
  document.getElementById('variationForm').addEventListener('submit',event=>{
    if(event.submitter?.value==='cancel')return;
    event.preventDefault();
    const doc=activeTextDoc(),input=document.getElementById('namedVariations');
    if(!doc)return;
    const added=addNamedVariations(doc,input.value);
    if(!added.length){input.setCustomValidity('Введи новые названия вариаций');input.reportValidity();return;}
    input.value='';variationDialog.close();activeTextVariationId=added[0].id;saveState(true);renderCreativeTexts();
  });
  document.getElementById('namedVariations').addEventListener('input',event=>event.target.setCustomValidity(''));
  function createTextDocument(){
    const input=document.getElementById('newCreativeTextDocName');
    const title=input.value.trim();
    if(!title){ showToast('Сначала дай название файлу'); input.focus(); return; }
    const doc={id:uid(),title,createdAt:Date.now(),variations:[]};
    ensureDefaultText(doc);
    const names=document.getElementById('initialVariations');
    addNamedVariations(doc,names.value);
    names.value='';
    state.creativeTextDocs.push(doc); activeTextDocId=doc.id; activeTextVariationId=doc.variations[0].id; creativeTextMode='editor'; input.value=''; saveState(true); renderCreativeTexts();
  }
  function createTextChildVariation(){
    const doc=activeTextDoc(), parent=activeTextVariation(doc); if(!doc || !parent) return;
    if(!Array.isArray(doc.variations)) doc.variations=[];
    const item={id:uid(),title:`Подвариация ${doc.variations.filter(entry=>entry.parentId===parent.id).length+1}`,content:'',parentId:parent.id,updatedAt:Date.now()};
    doc.variations.push(item); activeTextVariationId=item.id; saveState(true); renderCreativeTexts();
  }
  const fileQuery=document.getElementById('fileQuery');
  const fileOrder=document.getElementById('fileOrder');
  const fileDate=document.getElementById('creativeTextDateFilter');
  const newFileDialog=document.getElementById('newFileDialog');
  const fileList=document.getElementById('creativeTextDocList');
  function renderFileList(){
    const docs=state.creativeTextDocs||[];
    const query=fileQuery.value.trim().toLowerCase();
    const filtered=docs.filter(doc=>
      (!fileDate.value||textDocDateKey(doc.createdAt)===fileDate.value)&&
      (!query||String(window.textInfo(doc.id).author||'').toLowerCase().includes(query)||String(doc.title).toLowerCase().includes(query)||(doc.variations||[]).some(v=>String(v.title).toLowerCase().includes(query))));
    filtered.sort((a,b)=>fileOrder.value==='title'
      ?String(a.title).localeCompare(String(b.title),'ru',{numeric:true})
      :(fileOrder.value==='old'?1:-1)*(Number(a.createdAt||0)-Number(b.createdAt||0)));
    document.getElementById('fileCount').textContent=filtered.length===docs.length?docs.length:filtered.length+' из '+docs.length;
    const canShare=['buyer','assistant'].includes(window.currentUser?.role);
    fileList.innerHTML=filtered.map(doc=>{
      const titles=(doc.variations||[]).map(v=>v.title||'Вариация');
      const id=escapeHtmlAttr(doc.id);
      const preview=titles.slice(0,3).map(t=>'<span>'+escapeHtml(t)+'</span>').join('');
      return `<tr data-file="${id}">
        <td><button class="record-link" data-text-doc-id="${id}" type="button">${window.crmIcon('file')}${escapeHtml(doc.title||'Без названия')}</button><small>${escapeHtml(window.textInfo(doc.id).author||'—')}</small></td>
        <td><div class="variant-preview" title="${escapeHtmlAttr(titles.join(', '))}"><b>${titles.length}</b>${preview}${titles.length>3?'+'+(titles.length-3):''}</div></td>
        <td>${textDocDateLabel(doc.createdAt)}</td>
        <td>${canShare?`<button class="copy-file" type="button" title="Скопировать ссылку" aria-label="Скопировать ссылку на ${escapeHtmlAttr(doc.title||'файл')}">${window.crmIcon('link')}</button>`:''}</td></tr>`;
    }).join('')||`<tr><td colspan="4" class="empty-files">${docs.length?'Файлы не найдены. Измени запрос или сбрось фильтры.':'Здесь появятся твои тексты. Нажми «Новый файл», чтобы начать.'}</td></tr>`;
  }
  document.getElementById('newFile').onclick=()=>newFileDialog.showModal();
  document.getElementById('cancelFile').onclick=()=>newFileDialog.close();
  document.getElementById('newFileForm').onsubmit=event=>{
    event.preventDefault();
    const name=document.getElementById('newCreativeTextDocName');
    if(!name.value.trim()){name.value='';name.reportValidity();return;}
    newFileDialog.close();
    createTextDocument();
  };
  fileQuery.oninput=renderFileList;
  fileDate.onchange=fileOrder.onchange=renderFileList;
  document.getElementById('clearCreativeTextDateFilterBtn').onclick=()=>{
    fileQuery.value=fileDate.value='';
    fileOrder.value='recent';
    renderFileList();
  };
  document.getElementById('addCreativeTextVariationBtn').addEventListener('click',()=>{
    const input=document.getElementById('namedVariations');
    input.value='';input.setCustomValidity('');variationDialog.showModal();input.focus();
  });
  document.getElementById('addCreativeTextChildBtn').addEventListener('click',createTextChildVariation);
  document.getElementById('backToCreativeTextLibraryBtn').addEventListener('click',()=>{ creativeTextMode='library'; renderCreativeTexts(); });
  document.getElementById('creativeTextDocTitle').addEventListener('change',event=>{
    const doc=activeTextDoc(); if(!doc) return;
    doc.title=event.target.value.trim()||'Без названия'; saveState(true); renderCreativeTexts();
  });
  document.getElementById('deleteCreativeTextDocBtn').addEventListener('click',()=>{
    const doc=activeTextDoc(); if(!doc || !confirm(`Удалить файл «${doc.title||'Без названия'}» вместе со всеми вариациями?`)) return;
    state.creativeTextDocs=state.creativeTextDocs.filter(item=>item.id!==doc.id); activeTextDocId=null; activeTextVariationId=null; creativeTextMode='library'; saveState(true); renderCreativeTexts();
  });
  fileList.onclick=event=>{
    const row=event.target.closest('[data-file]');
    if(!row)return;
    const copy=event.target.closest('.copy-file');
    if(copy)return window.copyTextLink(copy,window.textShareId(row.dataset.file));
    activeTextDocId=row.dataset.file;
    activeTextVariationId=null;
    creativeTextMode='editor';
    renderCreativeTexts();
  };
  document.getElementById('creativeTextVariationList').addEventListener('click',event=>{
    const btn=event.target.closest('[data-text-variation-id]'); if(!btn) return;
    const doc=activeTextDoc(); if(!doc) return;
    if(btn.dataset.textAction==='delete-variation'){
      const item=(doc.variations||[]).find(entry=>entry.id===btn.dataset.textVariationId);
      if(!item || isDefaultText(item) || !confirm(`Удалить «${item.title||'Вариация'}»?`)) return;
      const removeIds=new Set([item.id]);
      let changed=true;
      while(changed){ changed=false; doc.variations.forEach(entry=>{ if(removeIds.has(entry.parentId) && !removeIds.has(entry.id)){ removeIds.add(entry.id); changed=true; } }); }
      doc.variations=doc.variations.filter(entry=>!removeIds.has(entry.id)); activeTextVariationId=null; saveState(true); renderCreativeTexts(); return;
    }
    activeTextVariationId=btn.dataset.textVariationId; renderCreativeTexts();
  });
  document.getElementById('creativeTextEditor').addEventListener('input',event=>{
    const field=event.target.dataset.textEdit; if(!field) return;
    const item=activeTextVariation(activeTextDoc()); if(!item) return;
    if(field==='title'&&(isDefaultText(item)||event.target.value.trim().toLowerCase()==='default')){
      event.target.value=item.title;showToast('Default зарезервирован для оригинала');return;
    }
    if(field==='content'&&!isDefaultText(item))detectPreviousLink(item);
    item[field]=event.target.value; item.updatedAt=Date.now();
    if(field==='content'&&!isDefaultText(item)&&!item.linkInserted&&!item.savedLinkId&&storyMacro().test(item.content)){
      const doc=activeTextDoc(),link=storyIndex(doc,formPlatform()).get(storyGeo(item.title));
      if(link?.url)applyStoryUrl(doc,item,link.url);
    }
    clearTimeout(creativeTextSaveTimer); creativeTextSaveTimer=setTimeout(()=>saveState(true),450);
  });
  document.getElementById('creativeTextEditor').addEventListener('change',event=>{
    if(!event.target.dataset.textEdit) return;
    clearTimeout(creativeTextSaveTimer); saveState(true);
    if(event.target.dataset.textEdit==='title') renderCreativeTexts();
  });
  const archiveButton=document.getElementById('openCreativeTextArchiveBtn');
  archiveButton.addEventListener('click',async()=>{
    const panel=document.getElementById('creativeTextArchive'),list=document.getElementById('creativeTextArchiveList');
    panel.hidden=false;list.textContent='Загружаю архив…';
    try{
      const response=await fetch('/api/creative-text-archive',{credentials:'same-origin'});
      const data=await response.json();if(!response.ok)throw new Error(data.error||'Не удалось загрузить архив');
      list.replaceChildren();
      for(const doc of data.documents||[]){
        const details=document.createElement('details'),summary=document.createElement('summary');
        summary.textContent=[doc.title,doc.author||doc.email,textDocDateLabel(doc.createdAt),doc.deletedAt?'Удалён из личных текстов':''].filter(Boolean).join(' · ');
        details.appendChild(summary);
        for(const variation of doc.variations||[]){
          const title=document.createElement('h4'),content=document.createElement('pre');
          title.textContent=variation.title||'Вариация';content.textContent=variation.content||'';
          details.append(title,content);
        }
        list.appendChild(details);
      }
      if(!list.childElementCount)list.textContent='Архив пока пуст.';
    }catch(error){list.textContent=error.message;}
  });
  document.getElementById('closeCreativeTextArchiveBtn').addEventListener('click',()=>{document.getElementById('creativeTextArchive').hidden=true;});

  // ---------- SHORTENER ----------
  function buyerProfile(buyer){
    const key=String(buyer||'').trim().toLowerCase();
    const defaults=linkBuilderDefaults();
    const same=item=>key&&String(item.buyer||'').trim().toLowerCase()===key;
    const clean=value=>String(value||'').trim();
    const valid=value=>/^\d+$/.test(value);
    const pairs=linkBuilderOptions().buyers.filter(same);
    const saved=[...new Set(pairs.map(item=>clean(item.pixel)).filter(valid))];
    const preset=same(defaults)?clean(defaults.pixel):'';
    const subs=buyerSub9Values(buyer);
    const preferred=same(defaults)?clean(defaults.sub9):'';
    const sub9=subs.length&&!subs.includes(preferred)?subs[0]:preferred;
    if(saved.length===1)return {pixel:saved[0],sub9,source:'Основной пиксель баера'};
    if(valid(preset)&&(!saved.length||saved.includes(preset)))return {pixel:preset,sub9,source:'Пиксель из шаблона'};
    const rows=state.linkBuilders.filter(activeBuilder).flatMap(item=>item.rows||[]).filter(same);
    const ids=saved.length?saved:[...new Set(rows.map(row=>clean(row.pixel)).filter(valid))];
    if(ids.length===1)return {pixel:ids[0],sub9,source:'Пиксель из ссылок баера'};
    return {pixel:'',sub9,source:ids.length?'Несколько пикселей. Выбери нужный ID.':'Укажи ID пикселя для этого баера.',ids};
  }
  function rememberBuyerPixel(values,replace=false){
    if(!values.buyer||!values.sub9||!/^\d+$/.test(values.pixel))return;
    const pairs=linkBuilderOptions().buyers;
    const matches=pairs.filter(item=>item.buyer?.trim().toLowerCase()===values.buyer.toLowerCase());
    if(!replace&&matches.some(item=>String(item.pixel||'').trim()))return;
    matches.forEach(item=>item.pixel=values.pixel);
  }
  function syncStoryBuyer(reset){
    const buyer=document.getElementById('storyBuilderBuyer').value;
    const profile=buyerProfile(buyer);
    const pixel=document.getElementById('storyBuilderPixel');
    const sub=document.getElementById('storyBuilderSub9');
    if(reset||pixel.value===pixel.dataset.autoPixel)pixel.value=profile.pixel;
    if(reset||sub.value===sub.dataset.autoSub)sub.value=profile.sub9;
    pixel.dataset.autoPixel=profile.pixel;
    sub.dataset.autoSub=profile.sub9;
    const options=linkBuilderOptions();
    const fill=(id,values)=>document.getElementById(id).replaceChildren(...[...new Set(values.filter(Boolean))].map(v=>new Option(v,v)));
    fill('storyBuilderSub9Options',[profile.sub9,...buyerSub9Values(buyer),...options.sub9]);
    fill('storyBuilderPixels',[profile.pixel,...(profile.ids||[]),...options.pixels,...options.buyers.map(item=>item.pixel)]);
    document.getElementById('storyPixelHint').textContent=pixel.value===profile.pixel?profile.source:pixel.value?'Введён вручную':'Укажи ID пикселя';
  }
  const storyProvider=document.getElementById('storyProvider');
  const usingMM=()=>storyProvider.value==='mm';
  let mmDomains=[],mmUnavailable=[],mmError='',mmLoading=false;
  async function loadMMDomains(refresh=false){
    if(mmLoading)return;
    mmLoading=true;mmError='';
    if(launchMM())renderLaunchDomains();
    renderStoryShortDomains();
    try{
      const data=await shortenerApi('traffbraza/domains',refresh?{headers:{'X-Refresh-Domains':'1'}}:{});
      mmDomains=data.domains||[];mmUnavailable=data.unavailable||[];
    }catch(error){mmDomains=[];mmUnavailable=[];mmError=error.message;}
    finally{
      mmLoading=false;
      if(launchMM()){renderLaunchDomains();renderGeoDomains('lb');}
      if(storyDrawer.open&&usingMM()){renderStoryShortDomains();renderGeoDomains('storyBuilder');}
    }
  }
  function renderStoryShortDomains(reset=false){
    const mm=usingMM(),domain=document.getElementById('storyBuilderDubDomain');
    document.getElementById('mmTools').hidden=!mm;
    const button=document.getElementById('createStoryLinksBtn');
    button.textContent='Создать ссылки для файла';
    if(mm){
      const selected=reset||domain.dataset.explicit!=='yes'?'':domain.value;
      if(!selected||!mmDomains.includes(selected))delete domain.dataset.explicit;
      domain.replaceChildren(...mmDomains.map(name=>new Option(name,name)));
      if(mmDomains.includes(selected))domain.value=selected;
      else if(mmDomains.includes(linkBuilderSettings().mmDomain))domain.value=linkBuilderSettings().mmDomain;
      if(!mmDomains.length)domain.add(new Option(mmLoading?'Загрузка…':'Нет доменов',''));
      for(const {host,why} of mmUnavailable){
        const option=new Option(host+' · '+why,'');
        option.disabled=true;domain.add(option);
      }
      document.getElementById('mmUnavailable').textContent=mmUnavailable.map(d=>d.host+' · '+d.why).join(', ');
      document.getElementById('mmReload').disabled=mmLoading;
      document.getElementById('mmStatus').textContent=mmError||(mmLoading?'Проверяю домены MM Team…':
        mmDomains.length?'TraffBraza API · MM Team':'Нет активных коротких доменов MM Team.');
    }else{
      const selected=(!reset&&domain.value)||linkBuilderSettings().dubDomain||'';
      domain.replaceChildren(new Option(dubCatalog?.fallback||'Основной домен Dub',''));
      for(const value of new Set([...(dubCatalog?.domains||[]),selected].filter(Boolean)))domain.add(new Option(value,value));
      domain.value=selected;
    }
    renderMMQueue();
  }
  document.getElementById('storyBuilderDubDomain').addEventListener('change',event=>{event.target.dataset.explicit='yes';});
  storyProvider.onchange=()=>{
    document.getElementById('storyBuilderMessage').textContent='';
    renderStoryShortDomains(true);
    renderGeoDomains('storyBuilder');
    if(usingMM())loadMMDomains();
    else if(!dubCatalog)loadDubDomains();
  };
  document.getElementById('mmReload').onclick=()=>loadMMDomains(true);
  document.getElementById('storyBuilderPlatform').addEventListener('change',renderMMQueue);

  // Retain the original storage fields so old links, matching and exports still work.
  function storeShort(creative,row,target,url,provider){
    const current=getLinkCreative(creative.id),item=current?.rows?.find(r=>r.id===row.id);
    if(!item||linkBuilderUrl(current,item)!==target)throw Error('Адрес изменился. Сверь ссылку в истории.');
    if(item.dubTarget===target&&item.dubUrl&&item.dubUrl!==url)throw Error('Ссылка для этого GEO уже сохранена.');
    Object.assign(item,{shortProvider:provider,dubTarget:target,dubUrl:url});
    delete item.mmAttempt;
    const doc=textDocById(current.storyDocId)||(state.creativeTextDocs||[]).find(d=>d.variations.some(v=>JSON.stringify([d.id,v.id])===current.story));
    if(doc)fillStory(doc,item.geo,cleanDubLink(url));
    saveState(true);
  }
  function checkedMMUrl(value,domain){
    const raw=String(value||'').trim();
    const url=new URL(raw);
    if(!mmDomains.includes(domain)||url.origin!=='https://'+domain||url.username||url.password||
      url.pathname==='/'||url.search||url.hash||/[\s\\]/.test(raw))throw Error('Вставь короткую ссылку https://'+domain+'/…');
    return url.href;
  }
  async function createMMRow(creative,row,source='story'){
    const target=linkBuilderUrl(creative,row),domain=row.mmDomain;
    const assigned=knownPlatform(row.domain,linkBuilderOptions());
    if(assigned&&assigned!==(row.platform||'LinkiGroup'))throw Error('Создай ссылку для '+assigned);
    if(!target||!mmDomains.includes(domain)||!row.sub9)throw Error('Проверь параметры '+row.geo);
    if(row.mmAttempt===target)throw Error(row.geo+' · Сверь ссылку в истории TraffBraza. Повторная отправка остановлена.');
    if(dubPending.has(row.id))throw Error('Создание уже запущено.');
    dubPending.add(row.id);
    row.mmAttempt=target;saveState(true);
    try{
      const result=await fetch('/api/shortener/traffbraza/'+source+shortenerCanvasQuery(),{
        method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({targetUrl:target,domain,platform:row.platform||'LinkiGroup',sub1:linkBuilderSub1(creative,row)})
      }).then(r=>r.json());
      if(result?.safeToRetry){
        const current=getLinkCreative(creative.id)?.rows?.find(r=>r.id===row.id);
        if(current?.mmAttempt===target)delete current.mmAttempt;
        if(row.mmAttempt===target)delete row.mmAttempt;
        saveState(true);
      }
      if(!result?.shortUrl)throw Error(row.geo+' · '+domain+' · '+(result?.error||'Нет ответа. Проверь историю CRM-TB.'));
      storeShort(creative,row,target,checkedMMUrl(result.shortUrl,domain),'mm');
    }finally{dubPending.delete(row.id);}
  }
  function renderMMQueue(){
    const queue=document.getElementById('mmQueue'),doc=activeTextDoc();
    const drafts=new Map([...queue.querySelectorAll('input')].map(input=>[input.dataset.row,input.value]));
    queue.hidden=true;
    queue.replaceChildren();
    if(!usingMM()||!doc||storyProvider.disabled)return;
    const variants=storyVariants(doc);
    for(const [geo,{creative,row,url}] of storyIndex(doc,platformOf('storyBuilder'))){
      if(!variants.has(geo)||!row||row.shortProvider!=='mm'||url)continue;
      const target=linkBuilderUrl(creative,row);
      const box=document.createElement('div'),title=document.createElement('strong');
      title.textContent=geo+' · '+row.mmDomain;
      const open=document.createElement('a');
      open.href='https://pmp.prod.4tm.im/short-links';
      open.target='_blank';open.rel='noopener noreferrer';open.textContent='CRM-TB ↗';
      const field=document.createElement('input');
      field.dataset.row=row.id;field.value=drafts.get(row.id)||'';
      field.type='url';field.placeholder='https://'+row.mmDomain+'/s/…';
      field.setAttribute('aria-label','Короткая ссылка · '+geo);
      const action=(label,fn)=>{
        const b=document.createElement('button');b.className='btn btn-ghost';b.type='button';b.textContent=label;b.onclick=fn;return b;
      };
      const feedback=document.createElement('small');
      feedback.setAttribute('role','status');
      const copy=action('Копировать длинную',()=>copyBuilderText(target,'Ссылка'));
      const save=action('Подставить',()=>{
        try{
          const ready=checkedMMUrl(field.value,row.mmDomain);
          if(savedStoryLinks().some(item=>item.url===ready&&item.target!==target))throw Error('Ссылка уже привязана к другому адресу.');
          storeShort(creative,row,target,ready,'mm');
          document.getElementById('storyBuilderMessage').textContent=geo+' · Ссылка сохранена.';
          renderMMQueue();renderGeoDomains('storyBuilder');
        }catch(error){feedback.textContent=error.message;}
      });
      box.append(title,copy,open,field,save,feedback);
      if(row.mmAttempt===target){
        feedback.textContent='Перед повтором проверь историю CRM-TB.';
        box.append(action('Проверил, ссылки нет',()=>{delete row.mmAttempt;saveState(true);renderMMQueue();}));
      }
      queue.append(box);queue.hidden=false;
    }
  }

  function renderStoryBuilder(){
    const panel=document.getElementById('storyBuilder'),doc=activeTextDoc(),variation=activeTextVariation(doc);
    panel.hidden=creativeTextMode!=='editor'||!variation||(window.currentUser?.role!=='admin'&&window.currentUser?.permissions?.creatives===false);
    if(panel.hidden)return;
    const ref=JSON.stringify([doc.id,variation.id]);
    document.getElementById('storyBuilderGeos').value=[...storyVariants(doc).keys()].join(', ');
    const options=linkBuilderOptions(),defaults=linkBuilderDefaults();
    const reset=panel.dataset.story!==ref;
    if(reset){
      panel.dataset.story=ref;
      document.getElementById('storyBuilderPlatform').value=formPlatform(defaults);
      const buyer=presetBuyer();
      const fields={storyBuilderName:doc.title||'',storyBuilderDomain:storyDestination(platformOf('storyBuilder'),defaults,mmHosts()),storyBuilderBuyer:buyer};

      for(const [id,value] of Object.entries(fields))document.getElementById(id).value=value;
      document.getElementById('storyBuilderMessage').textContent='';
    }
    const fill=(id,values)=>{document.getElementById(id).replaceChildren(...[...new Set(values.filter(Boolean))].map(value=>new Option(value,value)));};
    syncPlatform('storyBuilder',false);
    fill('storyBuilderBuyers',[defaults.buyer,...options.buyers.map(item=>item.buyer)]);
    syncStoryBuyer(reset);
    renderStoryShortDomains(reset);
    if(storyDrawer.open)renderGeoDomains('storyBuilder');
    if(!usingMM()&&dubCatalog===null&&!loadingDubDomains)loadDubDomains();
  }
  document.getElementById('storyBuilderBuyer').addEventListener('input',()=>{
    syncStoryBuyer(true);
    document.getElementById('storyBuilderMessage').textContent='';
  });
  document.getElementById('storyBuilderPixel').addEventListener('input',()=>{
    document.getElementById('storyPixelHint').textContent='Обязательный числовой ID';
    document.getElementById('storyBuilderMessage').textContent='';
  });
  async function createStoryLinks(){
    const doc=activeTextDoc(),variation=activeTextVariation(doc),message=document.getElementById('storyBuilderMessage');
    if(!doc||!variation||storyProvider.disabled)return;
    const field=id=>document.getElementById(id).value.trim();
    const name=field('storyBuilderName');
    const mm=usingMM(),shortDomain=field('storyBuilderDubDomain');
    const variants=storyVariants(doc);
    const targetField=document.getElementById('storyBuilderDomain');
    if(!targetField.value.trim()&&missingDestinations([...variants.values()],platformOf('storyBuilder'),'').length){
      targetField.value=storyDestination(platformOf('storyBuilder'),linkBuilderDefaults(),mmHosts());
      renderGeoDomains('storyBuilder');
    }
    const platform=alignDomain('storyBuilder');
    const existing=storyIndex(doc,platform),pending=[],jobs=[];
    let reused=0,changed=false;
    for(const [geo,item] of variants){
      const link=existing.get(geo);
      if(!link)pending.push(item);
      else if(link.url){
        reused++;
        if(fillStory(doc,geo,link.url))changed=true;
      }else if(link.row)jobs.push(link);
    }
    if(changed)saveState(true);
    if(!pending.length&&!jobs.length){
      message.textContent=reused?'Уже есть ссылок: '+reused+'. Дубли не созданы.':'Добавь вариации GEO. Default хранит оригинал без ссылок.';
      return;
    }
    if(mm&&(mmLoading||!mmDomains.includes(shortDomain))){
      message.textContent=mmError||'Сначала обнови домены MM Team.';return;
    }
    if(mm&&[...pending,...jobs.filter(j=>!j.row.mmAttempt).map(j=>variants.get(storyGeo(j.row.geo)))].some(item=>item?.linkDomains?.[platform]?.mmDomain&&!mmDomains.includes(item.linkDomains[platform].mmDomain))){
      message.textContent='Домен одного из GEO больше недоступен. Обнови выбор в «Домены по GEO».';return;
    }
    if(pending.length){
      const buyer=field('storyBuilderBuyer');
      const values={platform:platformOf('storyBuilder'),domain:field('storyBuilderDomain'),buyer,sub9:field('storyBuilderSub9'),pixel:field('storyBuilderPixel'),date:todayStr(),assistantTag:buyerAssistantTag(buyer)};
      const missing=missingDestinations(pending,platform,values.domain);
      if(missing.length){
        message.textContent='Укажи адрес назначения '+platform+' для GEO '+missing.map(item=>item.title).join(', ')+'. Это сайт, который откроется после перехода по короткой ссылке.';
        targetField.focus();return;
      }
      if(mm&&pending.some(item=>mmHosts().includes(domainHost(item.linkDomains?.[platform]?.domain||values.domain)))){
        message.textContent='Для назначения выбери сайт '+platform+'. Домен MM Team используется для сокращения.';
        return;
      }
      if(!name||!buyer||(!values.sub9)||!/^\d+$/.test(values.pixel)){
        const [id,hint]=!name?['Name','название крео']:!buyer?['Buyer','баера']:!values.sub9?['Sub9','sub9']:['Pixel','числовой ID пикселя'];
        message.textContent='Укажи '+hint+'.';
        document.getElementById('storyBuilder'+id).focus();return;
      }
      const creative={id:uid(),code:newLinkBuilderCode(),name,storyDocId:doc.id,dubDomain:mm?linkBuilderSettings().dubDomain:shortDomain,rows:pending.map(item=>({
        ...geoRow(item.title,values,item.linkDomains?.[platform]||{}),storyVariationId:item.id,
        ...(mm?{shortProvider:'mm',mmDomain:item.linkDomains?.[platform]?.mmDomain||shortDomain}:{})
      })),updatedAt:Date.now()};
      rememberBuyerPixel(values);
      const defaults=linkBuilderDefaults();Object.assign(defaults,values);
      rememberLinkBuilderValue('domain',values.domain,values.platform);rememberLinkBuilderValue('sub9',values.sub9);
      const buyers=linkBuilderOptions().buyers;
      if(values.sub9&&!buyers.some(item=>item.buyer===values.buyer&&item.sub9===values.sub9))buyers.push({buyer:values.buyer,sub9:values.sub9,assistantTag:values.assistantTag,pixel:values.pixel});
      if(values.pixel&&!linkBuilderOptions().pixels.includes(values.pixel))linkBuilderOptions().pixels.unshift(values.pixel);
      if(!mm)linkBuilderSettings().dubDomain=creative.dubDomain;
      state.linkBuilders.unshift(creative);activeLinkCreativeId=creative.id;saveState(true);
      for(const row of creative.rows)jobs.push({creative,row});
    }
    if(mm){
      for(const {row} of jobs){
        row.shortProvider='mm';
        if(!row.mmAttempt)row.mmDomain=variants.get(storyGeo(row.geo))?.linkDomains?.[platform]?.mmDomain||shortDomain;
      }
      saveState(true);
    }
    message.textContent=mm?'Создаю ссылки в TraffBraza…':'Сокращаю через Dub…';
    const button=document.getElementById('createStoryLinksBtn');
    button.disabled=true;
    const selector=document.getElementById('storyBuilderPlatform');
    selector.disabled=true;
    storyProvider.disabled=true;
    document.getElementById('mmQueue').hidden=true;
    try{
      for(const {creative,row} of jobs){
        if(!textDocById(doc.id)||!storyDrawer.open||activeTextDoc()?.id!==doc.id)break;
        if(mm){
          message.textContent='MM Team · '+row.geo+' · '+row.mmDomain;
          await createMMRow(creative,row);
        }else await shortenCreativeRow(creative,row);
      }
      if(activeTextDoc()?.id===doc.id){
        const links=storyIndex(activeTextDoc(),platform);
        const failed=jobs.filter(({row})=>!links.get(storyGeo(row.geo))?.url);
        message.textContent='Готово: '+(jobs.length-failed.length)+'. Уже были: '+reused+'.'+
          (failed.length?' Не удалось сократить: '+failed.map(job=>job.row.geo).join(', ')+'. Повтори создание.':'');
      }
    }catch(error){
      message.textContent=error.message;
    }finally{
      button.disabled=false;selector.disabled=false;storyProvider.disabled=false;
      if(storyDrawer.open){renderGeoDomains('storyBuilder');renderMMQueue();}
    }
  }
  document.getElementById('createStoryLinksBtn').addEventListener('click',createStoryLinks);
  function cleanDubLink(url){return String(url||'').split(/[?#]/,1)[0];}
  function savedStoryLinks(includeUnavailable=false){
    const items=[];
    for(const creative of state.linkBuilders||[]){
      for(const row of creative.rows||[]){
        const target=linkBuilderUrl(creative,row);
        const url=target&&row.dubTarget===target?cleanDubLink(row.dubUrl):'';
        if(url||includeUnavailable)items.push({
          id:row.id,platform:row.platform,creativeName:creative.name,
          storyDocId:creative.storyDocId,story:creative.story,date:row.date,
          geo:row.geo,target,url,changed:!!row.dubUrl&&!url
        });
      }
      for(const item of creative.settings?.manualDubLinks||[]){
        if(item.url)items.push({...item,creativeName:item.name,url:cleanDubLink(item.url)});
      }
    }
    return items;
  }
  function storyGeo(value){return String(value||'').trim().toUpperCase();}
  function storyIndex(doc,platform){
    const index=new Map();
    function add(entry){
      if(!supportedPlatform(entry.row?.platform||entry.platform))return;
      if(platform&&(entry.row?.platform||entry.platform||'LinkiGroup')!==platform)return;
      const key=storyGeo(entry.geo);
      if(key&&(!index.has(key)||(!index.get(key).url&&entry.url)))index.set(key,entry);
    }
    const refs=new Set(doc.variations.map(v=>JSON.stringify([doc.id,v.id])));
    for(const creative of state.linkBuilders||[]){
      for(const item of creative.settings?.manualDubLinks||[]){
        if(refs.has(item.story)&&item.url)add({...item,url:cleanDubLink(item.url)});
      }
      if(creative.storyDocId!==doc.id&&!refs.has(creative.story))continue;
      for(const row of creative.rows||[]){
        const target=linkBuilderUrl(creative,row);
        add({id:row.id,geo:row.geo,creative,row,url:target&&row.dubTarget===target?cleanDubLink(row.dubUrl):''});
      }
    }
    const savedIds=new Set(doc.variations.map(v=>v.savedLinkId).filter(Boolean));
    if(savedIds.size)for(const item of savedStoryLinks())if(savedIds.has(item.id))add(item);
    return index;
  }
  function storyMacro(){return /\{\{[ \t\u00a0\u200b]*link[ \t\u00a0\u200b]*\}\}/gi;}
  // Older automatic insertions stored only the URL. Check before editing it away.
  const checkedLinks=new WeakSet();
  function detectPreviousLink(item){
    if(item.linkInserted||item.savedLinkId||checkedLinks.has(item))return;
    checkedLinks.add(item);
    if(item.content?.includes('https://')&&savedStoryLinks().some(link=>
      link.url&&storyGeo(link.geo)===storyGeo(item.title)&&item.content.includes(link.url)
    ))item.linkInserted=true;
  }
  function applyStoryUrl(doc,item,url,manual=false){
    if(isDefaultText(item)||!url)return false;
    if(!manual){
      detectPreviousLink(item);
      if(item.linkInserted||item.savedLinkId)return false;
    }
    const before=item.content||'';
    const pattern=manual?storyMacro():new RegExp(storyMacro().source,'i');
    const after=before.replace(pattern,()=>url);
    if(before===after)return false;
    item.content=after;
    item.linkInserted=true;
    item.updatedAt=Date.now();
    if(activeTextDoc()?.id===doc.id&&activeTextVariation(doc)?.id===item.id){
      const area=document.querySelector('#creativeTextEditor [data-text-edit="content"]');
      if(area){
        const pos=area.selectionStart,scroll=area.scrollTop;
        area.value=after;
        const caret=before.slice(0,pos).replace(pattern,()=>url).length;
        area.setSelectionRange(caret,caret);
        area.scrollTop=scroll;
      }
    }
    return true;
  }
  function fillStory(doc,geo,url){
    let changed=false;
    for(const item of doc.variations){
      if(!item.archivedAt&&storyGeo(item.title)===storyGeo(geo)&&applyStoryUrl(doc,item,url))changed=true;
    }
    return changed;
  }
  function renderManualDubHistory(){
    const list=document.getElementById('manualDubHistory');
    list.replaceChildren();
    const links=linkBuilderSettings().manualDubLinks||[];
    if(!links.length)list.textContent='Ссылок пока нет.';
    for(const item of [...links].reverse()){
      const line=document.createElement('p');
      line.textContent=[item.name,item.geo,cleanDubLink(item.url)].filter(Boolean).join(' · ')+' ';
      const copy=document.createElement('button');copy.type='button';copy.className='btn btn-ghost';
      copy.textContent='Копировать';copy.onclick=()=>copyBuilderText(cleanDubLink(item.url),'Ссылка');
      line.appendChild(copy);list.appendChild(line);
    }
  }
  const storyDrawer=document.getElementById('storyLinksDrawer');
  const storyDictionary=document.getElementById('lbDictionaryPanel');
  const dictionaryHome=storyDictionary.parentElement;
  document.getElementById('openStoryLinks').addEventListener('click',()=>{
    document.getElementById('storyDictionaryMount').appendChild(storyDictionary);
    document.getElementById('storyBuilder').removeAttribute('data-story');
    collectLaunchDomains();
    renderLinkDictionary();renderStoryBuilder();
    storyDrawer.showModal();
    renderGeoDomains('storyBuilder');
    if(usingMM())loadMMDomains();
  });
  document.getElementById('closeStoryLinks').addEventListener('click',()=>storyDrawer.close());
  storyDrawer.addEventListener('close',()=>dictionaryHome.prepend(storyDictionary));
  document.getElementById('archiveStoryVariation').addEventListener('click',()=>{
    const variation=activeTextVariation(activeTextDoc());
    if(!variation)return;
    if(isDefaultText(variation))return;
    variation.archivedAt=variation.archivedAt?null:Date.now();
    if(variation.archivedAt)activeTextVariationId=null;
    saveState(true);renderCreativeTexts();
  });
  // Pull is a file-wide action. The last platform opened in a builder is not
  // evidence of which platform owns an existing link.
  function storyPullPlan(doc){
    const refs=new Set(doc.variations.map(item=>JSON.stringify([doc.id,item.id])));
    const title=storyGeo(doc.title);
    const groups=new Map();
    const result={groups,inserted:0,withoutMacro:0,missing:[],pending:[],changed:[]};
    for(const item of doc.variations){
      if(item.archivedAt||isDefaultText(item))continue;
      if(!storyMacro().test(item.content||'')){
        if((item.linkInserted||item.savedLinkId)&&/https?:\/\//i.test(item.content||''))result.inserted++;
        else result.withoutMacro++;
        continue;
      }
      const geo=storyGeo(item.title);
      if(!geo){result.missing.push('без GEO');continue;}
      if(!groups.has(geo))groups.set(geo,{items:[],links:new Map(),priority:0});
      groups.get(geo).items.push(item);
    }
    if(!groups.size)return result;
    for(const link of savedStoryLinks(true)){
      const group=groups.get(storyGeo(link.geo));
      if(!group||!supportedPlatform(link.platform))continue;
      const saved=link.id&&group.items.some(item=>item.savedLinkId===link.id);
      const bound=(link.storyDocId&&link.storyDocId===doc.id)||refs.has(link.story);
      const named=title&&storyGeo(link.creativeName)===title;
      if(!saved&&!bound&&!named)continue;
      if(!link.url){
        if(link.changed)group.changed=true;
        else group.pending=true;
        continue;
      }
      // A matching name on a different file needs explicit confirmation.
      const priority=saved?4:bound?3:link.storyDocId||link.story?1:2;
      if(priority<group.priority)continue;
      if(priority>group.priority)group.links.clear();
      group.priority=priority;
      group.links.set(link.url,link);
    }
    for(const [geo,group] of groups){
      if(!group.links.size){
        (group.changed?result.changed:group.pending?result.pending:result.missing).push(geo);
        groups.delete(geo);
      }else if(group.links.size===1&&group.priority>1){
        group.selected=group.links.values().next().value;
      }
    }
    return result;
  }
  function pullStoryLinks(){
    const doc=activeTextDoc();
    if(!doc)return;
    const plan=storyPullPlan(doc);
    function apply(){
      if(activeTextDoc()!==doc)return showToast('Файл изменился. Подтяни ссылки ещё раз.');
      let updated=0,skipped=0;
      for(const group of plan.groups.values()){
        const link=group.selected;
        if(!link){skipped+=group.items.length;continue;}
        for(const item of group.items){
          if(applyStoryUrl(doc,item,link.url,true)){
            item.savedLinkId=link.id;
            updated++;
          }
        }
      }
      if(updated)saveState(true);
      const lines=['Обновлено текстов: '+updated];
      if(plan.inserted)lines.push('Уже со ссылкой: '+plan.inserted);
      if(plan.withoutMacro)lines.push('Без {{link}}: '+plan.withoutMacro);
      if(skipped)lines.push('Пропущено: '+skipped);
      if(plan.missing.length)lines.push('Нет ссылки для этого файла: '+plan.missing.join(', '));
      if(plan.pending.length)lines.push('Ссылки ещё не готовы: '+plan.pending.join(', '));
      if(plan.changed.length)lines.push('Адрес изменился после сокращения: '+plan.changed.join(', '));
      showToast(lines.join(' · '),lines.length>1?6000:2200);
    }
    const choices=[...plan.groups].filter(([,group])=>!group.selected);
    if(!choices.length)return apply();
    const dialog=document.getElementById('storyLinkChoices');
    const list=dialog.querySelector('.story-link-choices');
    list.replaceChildren();
    for(const [geo,group] of choices){
      const label=document.createElement('label');
      label.textContent=geo+(group.priority===1?' · одноимённый файл':'');
      const select=document.createElement('select');
      select.add(new Option('Пропустить',''));
      for(const link of group.links.values()){
        const caption=[link.platform||'LinkiGroup',link.url,domainHost(link.target),link.date].filter(Boolean);
        select.add(new Option(caption.join(' · '),link.url));
      }
      select.onchange=()=>{group.selected=group.links.get(select.value);};
      label.append(select);
      list.append(label);
    }
    const ready=plan.groups.size-choices.length;
    dialog.querySelector('p').textContent=(ready?'Ссылки для '+ready+' GEO подставятся автоматически. ':'')+
      'Выбери ссылку для каждого GEO ниже или оставь «Пропустить». Изменятся только метки {{link}}.';
    dialog.returnValue='';
    dialog.onclose=()=>{
      dialog.onclose=null;
      if(dialog.returnValue==='apply')apply();
    };
    dialog.showModal();
  }
  document.getElementById('pullStoryLink').addEventListener('click',pullStoryLinks);
  document.getElementById('copyStory').addEventListener('click',()=>{
    const content=activeTextVariation(activeTextDoc())?.content;
    if(content)copyBuilderText(content,'Текст');
  });
  document.getElementById('shortDubBtn').addEventListener('click',async event=>{
    const button=event.currentTarget,target=document.getElementById('shortTargetUrl').value.trim();
    const story=document.getElementById('shortStory').value,name=document.getElementById('shortNaming').value.trim(),geo=document.getElementById('shortGeo').value.trim().toUpperCase();
    if(story&&(!name||!geo))return showToast('Укажи нейминг и GEO для сторика');
    const doc=story&&textDocById(JSON.parse(story)[0]);
    if(doc&&storyIndex(doc).has(geo))return showToast('Для '+geo+' уже есть ссылка в этом файле');
    const settings=linkBuilderSettings(),domain=settings.dubDomain||'',referenceId=uid();
    button.disabled=true;
    try{
      const {shortUrl:url}=await shortenerApi('dub',{method:'POST',body:JSON.stringify({targetUrl:target,domain,referenceId,manual:true})});
      if(settings!==linkBuilderSettings())return;
      const history=settings.manualDubLinks||(settings.manualDubLinks=[]);
      if(!history.some(item=>item.story===story&&item.name===name&&item.geo===geo&&item.url===url))
        history.push({id:referenceId,story,name,geo,target,url});
      if(doc)fillStory(doc,geo,cleanDubLink(url));
      saveState(true);
      const a=document.getElementById('shortResultUrl');a.href=url;a.textContent=url;
      document.getElementById('shortResult').hidden=false;
      renderManualDubHistory();
      showToast('Ссылка Dub создана');
    }catch(error){showToast(error.message);}
    finally{button.disabled=false;}
  });
  let shortenerDomains=[],shortenerLinks=[],shortenerMode=false;
  function shortenerCanvasQuery(){const id=typeof window.activeWorkspace==='string'?window.activeWorkspace:window.activeWorkspace?.canvasId||window.activeCanvasId||'';return id?'?canvas='+encodeURIComponent(id):'';}
  async function shortenerApi(path,options={}){const r=await fetch('/api/shortener/'+path+shortenerCanvasQuery(),{credentials:'same-origin',headers:{'Content-Type':'application/json'},...options});const data=await r.json().catch(()=>({}));if(!r.ok)throw new Error(data.error||'Не удалось выполнить действие');return data;}
  function shortUrl(item){return 'https://'+item.domain+'/'+item.slug;}
  function renderShortener(){const ds=document.getElementById('shortDomainSelect'),selected=ds.value;ds.innerHTML=shortenerDomains.length?shortenerDomains.map(d=>'<option value="'+escapeHtmlAttr(d.id)+'">'+escapeHtml(d.domain)+'</option>').join(''):'<option value="">Добавь домен ниже</option>';if(shortenerDomains.some(d=>d.id===selected))ds.value=selected;document.getElementById('shortenBtn').disabled=!ds.value;document.getElementById('shortDeleteDomainBtn').disabled=!ds.value;const sources=[];(state.linkBuilders||[]).filter(c=>c.id!=='__link_builder_settings__').forEach(c=>(c.rows||[]).forEach(row=>{const url=linkBuilderUrl(c,row);if(url)sources.push({url,label:(c.name||'Крео')+' · '+(row.geo||'GEO')+' · '+url});}));const sel=document.getElementById('shortReadyLinks'),old=sel.value;sel.innerHTML='<option value="">Крео и GEO</option>'+sources.map((x,i)=>'<option value="'+i+'">'+escapeHtml(x.label)+'</option>').join('');if(old&&Number(old)<sources.length)sel.value=old;sel.dataset.sources=JSON.stringify(sources);document.getElementById('shortLinksList').innerHTML=shortenerLinks.length?shortenerLinks.map(x=>'<div class="shortener-row" data-short-id="'+escapeHtmlAttr(x.id)+'"><a href="'+escapeHtmlAttr(shortUrl(x))+'" target="_blank" rel="noopener">'+escapeHtml(shortUrl(x))+'</a><small title="'+escapeHtmlAttr(x.target_url)+'">'+escapeHtml(x.target_url)+'</small><span>'+escapeHtml(x.domain)+'</span><span>↗ '+Number(x.click_count||0)+'</span><div class="shortener-row-actions"><button class="btn btn-ghost" data-short-action="copy" type="button">Копировать</button><button class="btn btn-ghost" data-short-action="delete" type="button">Удалить</button></div></div>').join(''):'<div class="shortener-empty">Пока ссылок нет. Создай первую выше.</div>';}
  async function loadShortener(){try{const [d,l]=await Promise.all([shortenerApi('domains'),shortenerApi('links')]);shortenerDomains=d.domains||[];shortenerLinks=l.links||[];renderShortener();}catch(e){document.getElementById('shortenerMessage').textContent=e.message;}}
  // Explicit admin requests stay separate from story auto-fill.
  const tbPanel=document.getElementById('tbTrial');
  const tbCreate=document.getElementById('tbCreate');
  const tbStatus=document.getElementById('tbStatus');
  const tbResult=document.getElementById('tbResult');
  const tbShort=document.getElementById('tbShort');
  const tbTeam=document.getElementById('tbTeam');
  const tbTeamField=document.getElementById('tbTeamField');
  let tbBusy=false,tbRequest=0;
  tbTeam.addEventListener('change',()=>{
    resetTraffBrazaResult();
    loadTraffBraza();
  });
  async function loadTraffBraza(){
    tbPanel.hidden=window.currentUser?.role!=='admin';
    if(tbPanel.hidden||tbBusy)return;
    tbCreate.disabled=true;
    tbCreate.hidden=true;
    const domains=document.getElementById('tbDomains');
    const manual=document.getElementById('tbManual');
    domains.hidden=true;
    manual.hidden=false;
    const request=++tbRequest;
    const teamId=tbTeam.value;
    tbStatus.textContent='Проверяю ключ и домены команды…';
    try{
      const info=await shortenerApi('traffbraza/status',teamId?{headers:{'X-TB-Team':teamId}}:{});
      if(request!==tbRequest)return;
      const teams=info.teams||[];
      tbTeamField.hidden=teams.length<2;
      tbTeam.replaceChildren(new Option('Выбери команду',''),...teams.map(t=>new Option(t.name+' · '+t.id,String(t.id))));
      tbTeam.value=String(info.teamId||'');
      tbStatus.textContent=info.message+(info.access===200?' · Список ссылок доступен':info.access===403?' · Проверь право Short links':'');
      const picker=document.getElementById('tbDomain');
      picker.replaceChildren(...(info.activeDomains||[]).map(host=>new Option(host,host)));
      tbCreate.disabled=tbCreate.hidden=!info.configured;
      manual.hidden=!!info.configured;
      const names=info.domains||[];
      domains.hidden=!names.length;
      domains.querySelector('ul').replaceChildren(...names.map(name=>{
        const li=document.createElement('li');
        li.textContent=name+(info.domainStatus?.[name]?' · '+info.domainStatus[name]:'');
        return li;
      }));
    }catch(error){if(request===tbRequest)tbStatus.textContent=error.message;}
  }
  document.getElementById('tbCopyLong').addEventListener('click',event=>{
    const field=document.getElementById('shortTargetUrl');
    if(!field.value.trim()){field.focus();return showToast('Вставь или выбери длинную ссылку');}
    copyShort(field.value.trim(),event.currentTarget);
  });
  function resetTraffBrazaResult(){
    tbResult.hidden=true;
    tbShort.removeAttribute('href');
    tbShort.textContent='';
  }
  document.getElementById('shortTargetUrl').addEventListener('input',resetTraffBrazaResult);
  tbCreate.addEventListener('click',async()=>{
    const field=document.getElementById('shortTargetUrl');
    const targetUrl=field.value.trim();
    if(!targetUrl){tbStatus.textContent='Сначала вставь длинную ссылку или выбери готовую выше.';field.focus();return;}
    if(tbBusy)return;
    tbBusy=true;
    tbTeam.disabled=true;
    tbCreate.disabled=true;
    resetTraffBrazaResult();
    tbStatus.textContent='Создаю ссылку в TraffBraza…';
    try{
      const {shortUrl}=await shortenerApi('traffbraza',{method:'POST',body:JSON.stringify({
        targetUrl,teamId:tbTeam.value,domain:document.getElementById('tbDomain').value,
        name:document.getElementById('tbName').value,previewTitle:document.getElementById('tbPreviewTitle').value,
        previewDescription:document.getElementById('tbPreviewDescription').value
      })});
      if(!shortUrl||new URL(shortUrl).protocol!=='https:')throw Error('TraffBraza не вернула короткую ссылку.');
      tbShort.href=shortUrl;
      tbShort.textContent=shortUrl;
      tbResult.hidden=false;
      tbStatus.textContent=targetUrl===field.value.trim()?'Ссылка создана.':'Ссылка создана для предыдущего адреса.';
    }catch(error){tbStatus.textContent=error.message;}
    finally{tbBusy=false;tbTeam.disabled=false;tbCreate.disabled=false;}
  });
  document.getElementById('tbCopy').addEventListener('click',event=>copyShort(tbShort.textContent,event.currentTarget));
  function setShortenerMode(value){
    document.getElementById('linkBuilderView').scrollTop=0;
    shortenerMode=!!value;document.getElementById('linkBuilderMainPanel').hidden=shortenerMode;document.getElementById('shortenerPanel').hidden=!shortenerMode;document.getElementById('linkBuilderModeBtn').classList.toggle('active',!shortenerMode);document.getElementById('shortenerModeBtn').classList.toggle('active',shortenerMode);if(shortenerMode){renderDubControls();loadShortener();loadTraffBraza();}}
  document.getElementById('linkBuilderModeBtn').addEventListener('click',()=>setShortenerMode(false));document.getElementById('shortenerModeBtn').addEventListener('click',()=>setShortenerMode(true));
  document.getElementById('shortAddDomainBtn').addEventListener('click',async()=>{const input=document.getElementById('shortNewDomain');try{await shortenerApi('domains',{method:'POST',body:JSON.stringify({domain:input.value})});input.value='';await loadShortener();showToast('Домен добавлен');}catch(e){document.getElementById('shortenerMessage').textContent=e.message;}});
  document.getElementById('shortNewDomain').addEventListener('keydown',e=>{if(e.key==='Enter')document.getElementById('shortAddDomainBtn').click();});
  document.getElementById('shortDeleteDomainBtn').addEventListener('click',async()=>{const id=document.getElementById('shortDomainSelect').value;if(!id||!confirm('Удалить домен и его короткие ссылки?'))return;try{await shortenerApi('domains/'+encodeURIComponent(id),{method:'DELETE'});await loadShortener();}catch(e){showToast(e.message);}});
  document.getElementById('shortUseReadyBtn').addEventListener('click',()=>{const s=document.getElementById('shortReadyLinks'),v=s.value&&JSON.parse(s.dataset.sources||'[]')[Number(s.value)];if(v){resetTraffBrazaResult();document.getElementById('shortTargetUrl').value=v.url;}else showToast('Выбери готовую ссылку');});
  document.getElementById('shortenBtn').addEventListener('click',async()=>{const message=document.getElementById('shortenerMessage');message.textContent='';try{const r=await shortenerApi('links',{method:'POST',body:JSON.stringify({targetUrl:document.getElementById('shortTargetUrl').value,domainId:document.getElementById('shortDomainSelect').value,slug:document.getElementById('shortSlug').value})});const url=shortUrl(r.link),a=document.getElementById('shortResultUrl');a.href=url;a.textContent=url;document.getElementById('shortResult').hidden=false;document.getElementById('shortSlug').value='';shortenerLinks.unshift(r.link);renderShortener();showToast('Ссылка сокращена');}catch(e){message.textContent=e.message;}});
  async function copyShort(value,button){try{await navigator.clipboard.writeText(value);if(button){button.dataset.copyLabel ||= button.textContent;button.textContent='Скопировано ✓';setTimeout(()=>button.textContent=button.dataset.copyLabel,1300);}showToast('Ссылка скопирована ✓');}catch(e){await copyBuilderText(value,'Ссылка');}}
  document.getElementById('shortCopyResultBtn').addEventListener('click',()=>copyShort(document.getElementById('shortResultUrl').textContent,document.getElementById('shortCopyResultBtn')));document.getElementById('shortRefreshBtn').addEventListener('click',loadShortener);
  document.getElementById('shortLinksList').addEventListener('click',async e=>{const b=e.target.closest('[data-short-action]');if(!b)return;const row=b.closest('[data-short-id]'),item=shortenerLinks.find(x=>x.id===row?.dataset.shortId);if(!item)return;if(b.dataset.shortAction==='copy')return copyShort(shortUrl(item),b);if(!confirm('Удалить короткую ссылку?'))return;try{await shortenerApi('links/'+encodeURIComponent(item.id),{method:'DELETE'});shortenerLinks=shortenerLinks.filter(x=>x.id!==item.id);renderShortener();}catch(err){showToast(err.message);}});

  // ---------- VIEW SWITCH ----------
  function render(){
    try{
      if(currentView === 'report'){currentView='link-builder';saveViewState();}
      if(currentView === 'link-builder'){ renderLinkBuilder(); if(shortenerMode)renderShortener(); }
      else if(currentView === 'board'){ renderBoard(); }
      else if(currentView === 'notes'){ renderNotesBoard(); }
      else if(currentView === 'creative-texts'){ renderCreativeTexts(); }
      else if(currentView === 'fanpage'){ renderFanpageTable(); }
      else if(currentView === 'table'){ renderTable(); }
    }catch(e){
      console.error(e);
      showErrorBanner((e && e.message) ? e.message : String(e));
    }
  }

  function setActiveTab(id){
    ['tabNotesBtn','tabCreativeTextsBtn','tabLinkBuilderBtn','tabDatabaseBtn','tabStatsBtn','tabTeamStatsBtn','tabMonitorBtn','tabLaunchesBtn'].forEach(btnId=>{
      document.getElementById(btnId).classList.toggle('active', btnId===id);
    });
    const titles={tabLaunchesBtn:'Кампании',tabMonitorBtn:'Аккаунты',tabTeamStatsBtn:'Итоги команды',tabStatsBtn:'Статистика кампаний',tabDatabaseBtn:'Data Base',tabNotesBtn:'Заметки',tabCreativeTextsBtn:'Тексты крео',tabLinkBuilderBtn:'Ссылки и справочники'};
    const pageTitle=document.getElementById('pageTitle');
    if(pageTitle) pageTitle.textContent=titles[id]||'Storiki CRM';
  }
  function hideAllViews(){
    boardOuter.style.display='none'; tableView.style.display='none';
    fanpageView.style.display='none'; reportView.style.display='none';
    notesOuter.style.display='none';
    document.getElementById('statsView').hidden=true;
    window.closeCampaignStats?.();
    window.closeAccountMonitor();
    document.getElementById('databaseView').hidden=true;
    document.getElementById('tasksView').style.display='none';
    document.getElementById('uniqueView').style.display='none';
    document.getElementById('linkBuilderView').style.display='none';
    document.getElementById('creativeTextsView').style.display='none';
    document.getElementById('metaReportView').style.display='none';
  }
  function switchToLinkBuilderView(){
    currentView='link-builder';
    setActiveTab('tabLinkBuilderBtn');
    hideAllViews(); document.getElementById('linkBuilderView').style.display='block';
    saveViewState(); render();
  }
  function switchToNotesView(){
    currentView = 'notes';
    setActiveTab('tabNotesBtn');
    hideAllViews(); notesOuter.style.display='flex'; requestAnimationFrame(focusAllNotes);
    saveViewState();
    render();
  }
  function switchToCreativeTextsView(){
    currentView='creative-texts'; creativeTextMode='library';
    setActiveTab('tabCreativeTextsBtn');
    hideAllViews(); document.getElementById('creativeTextsView').style.display='flex';
    saveViewState(); render();
  }
  document.getElementById('tabStatsBtn').addEventListener('click',()=>{
    currentView='stats';hideAllViews();setActiveTab('tabStatsBtn');
    document.getElementById('statsView').hidden=false;window.openCampaignStats();
  });
  document.getElementById('tabLaunchesBtn').addEventListener('click',()=>{
    currentView='launches';hideAllViews();setActiveTab('tabLaunchesBtn');
    window.openAccountMonitor(true);
  });
  document.getElementById('tabMonitorBtn').addEventListener('click',()=>{
    currentView='accounts';hideAllViews();setActiveTab('tabMonitorBtn');
    window.openAccountMonitor();
  });
  document.getElementById('tabTeamStatsBtn').addEventListener('click',()=>{
    currentView='team-stats';hideAllViews();setActiveTab('tabTeamStatsBtn');
    document.getElementById('statsView').hidden=false;window.openCampaignStats(true);
  });
  document.getElementById('tabDatabaseBtn').addEventListener('click',()=>{
    currentView='database';
    hideAllViews();setActiveTab('tabDatabaseBtn');
    document.getElementById('databaseView').hidden=false;
    window.refreshTeamDatabase();
  });
  document.getElementById('tabLinkBuilderBtn').addEventListener('click', switchToLinkBuilderView);
  document.getElementById('tabNotesBtn').addEventListener('click', switchToNotesView);
  document.getElementById('tabCreativeTextsBtn').addEventListener('click', switchToCreativeTextsView);
  const sidebarToggle=document.getElementById('sidebarToggle');
  try{ if(localStorage.getItem('storiki-sidebar-collapsed')==='1') document.body.classList.add('sidebar-collapsed'); }catch(e){}
  sidebarToggle.addEventListener('click',()=>{
    if(matchMedia('(max-width:760px)').matches)return;
    const collapsed=document.body.classList.toggle('sidebar-collapsed');
    sidebarToggle.setAttribute('aria-label',collapsed?'Развернуть меню':'Свернуть меню');
    try{ localStorage.setItem('storiki-sidebar-collapsed',collapsed?'1':'0'); }catch(e){}
  });

  function showErrorBanner(message){
    let banner = document.getElementById('errorBanner');
    if(!banner){
      banner = document.createElement('div');
      banner.id = 'errorBanner';
      banner.style.cssText = 'position:fixed; top:0; left:0; right:0; z-index:9999; background:#4a1420; border-bottom:2px solid var(--danger); color:#ffd7de; padding:12px 18px; font-size:13.5px; display:flex; align-items:flex-start; gap:12px; box-shadow:0 4px 20px rgba(0,0,0,0.5); max-height:40vh; overflow-y:auto;';
      const text = document.createElement('div');
      text.id = 'errorBannerText';
      text.style.cssText = 'flex:1; white-space:pre-wrap; font-family:monospace; line-height:1.5;';
      banner.appendChild(text);
      const closeBtn = document.createElement('button');
      closeBtn.textContent = '✕ Закрыть';
      closeBtn.type = 'button';
      closeBtn.style.cssText = 'background:none; border:1px solid var(--danger); color:#ffd7de; padding:5px 10px; border-radius:5px; cursor:pointer; white-space:nowrap; font-size:12px;';
      closeBtn.addEventListener('click', ()=>{ banner.remove(); });
      banner.appendChild(closeBtn);
      document.body.appendChild(banner);
    }
    const textEl = document.getElementById('errorBannerText');
    const stamp = new Date().toLocaleTimeString('ru-RU');
    textEl.textContent = `[${stamp}] Ошибка: ${message}\n\nСкопируйте этот текст и отправьте его — так я смогу починить именно эту причину, а не гадать.`;
  }

  function safe(fn){
    return function(...args){
      try{ return fn.apply(this, args); }
      catch(e){
        console.error(e);
        showErrorBanner((e && e.message) ? e.message : String(e));
        showToast('Ошибка: ' + (e && e.message ? e.message : e));
      }
    };
  }

  // (Доска creation buttons moved off the always-visible header — Доска itself is no longer
  // a reachable tab, so these listeners are gone too. The underlying board code/data stays
  // intact in case it's ever needed again.)
  document.getElementById('trashBtn').addEventListener('click', safe(openTrashManager));
  document.getElementById('backupsBtn').addEventListener('click', safe(()=>askBackupsPassword(openBackupsManager)));
  ['fSearch','fFan','fCre','fGeo'].forEach(id=>{
    document.getElementById(id).addEventListener('input', renderTable);
    document.getElementById(id).addEventListener('change', renderTable);
  });
  document.getElementById('clearFiltersBtn').addEventListener('click', ()=>{
    ['fSearch','fFan','fCre','fGeo'].forEach(id=>document.getElementById(id).value='');
    renderTable();
  });

  ['fpSearch','fpGeo','fpStatus','fpGender'].forEach(id=>{
    document.getElementById(id).addEventListener('input', renderFanpageTable);
    document.getElementById(id).addEventListener('change', renderFanpageTable);
  });
  document.getElementById('clearFpFiltersBtn').addEventListener('click', ()=>{
    ['fpSearch','fpGeo','fpStatus','fpGender'].forEach(id=>document.getElementById(id).value='');
    renderFanpageTable();
  });
  document.getElementById('addFanFromListBtn').addEventListener('click', safe(addRegistryPrompt));
  document.getElementById('bulkAddFanBtn').addEventListener('click', safe(openBulkAddFanpages));

  window.addEventListener('error', (e)=>{
    console.error(e.error || e.message);
    showErrorBanner((e.error && e.error.message) ? e.error.message : String(e.message||e));
  });
  window.addEventListener('unhandledrejection', (e)=>{
    console.error(e.reason);
    showErrorBanner((e.reason && e.reason.message) ? e.reason.message : String(e.reason));
  });

  window.__startBoard = loadState;
})();
