(function(){
  const root=document.documentElement;
  try{root.dataset.theme=localStorage.getItem('storiki-theme')==='light'?'light':'dark';}
  catch{root.dataset.theme='dark';}
  document.addEventListener('DOMContentLoaded',()=>{
    const menu=document.getElementById('commandMenu');
    if(!menu)return;
    const query=document.getElementById('commandQuery');
    const results=document.getElementById('commandResults');
    function render(){
      const term=query.value.trim().toLowerCase();
      const sections=[...document.querySelectorAll('#app header .tabs button,#peopleBtn,#activityBtn')]
        .filter(button=>getComputedStyle(button).display!=='none'&&button.textContent.toLowerCase().includes(term));
      results.replaceChildren(...sections.map(section=>{
        const item=document.createElement('button');
        item.type='button';item.textContent=section.textContent.trim();
        item.onclick=()=>{menu.close();section.click();};
        return item;
      }));
      if(!sections.length)results.textContent='Разделы не найдены';
    }
    function open(){if(menu.open)return;query.value='';render();menu.showModal();query.focus();}
    document.getElementById('commandOpen').onclick=open;
    query.addEventListener('input',render);
    menu.addEventListener('keydown',event=>{
      const buttons=[...results.querySelectorAll('button')];
      if(event.key==='Enter'&&document.activeElement===query){event.preventDefault();buttons[0]?.click();}
      if(!['ArrowDown','ArrowUp'].includes(event.key)||!buttons.length)return;
      event.preventDefault();
      const index=buttons.indexOf(document.activeElement);
      buttons[(index<0?0:(index+(event.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length)].focus();
    });
    document.addEventListener('keydown',event=>{
      if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'&&!document.querySelector('dialog[open]')){
        event.preventDefault();open();
      }
    });
    document.getElementById('themeToggle').onclick=()=>{
      root.dataset.theme=root.dataset.theme==='dark'?'light':'dark';
      localStorage.setItem('storiki-theme',root.dataset.theme);
    };
  });
})();

// Shared 24px outline icons. Buttons retain their text labels when the rail collapses.
(function(){
  const paths={
    refresh:'M20 10a8 8 0 1 0-1.7 7M20 4v6h-6',
    columns:'M3 5h18v14H3zM9 5v14m6-14v14',
    sun:'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5',
    moon:'M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z',
    download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
    file:'M14 3H5v18h14V8l-5-5v5h5M9 12h6m-6 4h4',
    stack:'m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
    link:'m10 14 4-4M8 10l-3 3a4.25 4.25 0 0 0 6 6l3-3M16 14l3-3a4.25 4.25 0 0 0-6-6l-3 3',
    note:'M4 4h16v10l-6 6H4zM14 20v-6h6M8 9h7',
    plus:'M12 5v14M5 12h14',check:'m5 12 4 4 10-10',
    search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6',
    back:'m10 5-7 7 7 7M3 12h17',menu:'M3 6h18M3 12h18M3 18h18',
    panel:'M3 4h18v16H3zM9 4v16',close:'M6 6l12 12M18 6 6 18',
    theme:'M21 12A9 9 0 1 1 3 12a9 9 0 0 1 18 0ZM12 3v18m3-16v14m3-13v12',
    exit:'M10 4H4v16h6m5-13 5 5-5 5M9 12h11',
    activity:'M2 12h5l3-8 4 16 3-8h5',
    history:'M3 5v5h5M3 10a9 9 0 1 1 1 7M12 7v5l3 2',
    people:'M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM3 20a7 6 0 0 1 14 0m0-16q7 4 0 8m1 2q4 1 4 6',
    backup:'M4 5h16v5H4zM5 10v10h14V10M10 14h4',
    copy:'M9 9h11v12H9zM5 15H4V3h11v2',
  };
  window.crmIcon=name=>`<svg class="ui-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
  document.addEventListener('DOMContentLoaded',()=>{
    const get=id=>document.getElementById(id);
    if(!get('navigation'))return;
    const small=matchMedia('(max-width:760px)');
    const toggle=get('sidebarToggle');
    const opener=get('mobileNav');
    const drawer=get('navigation');
    const shade=get('menuShade');
    const main=document.querySelector('.crm-content');
    const collapsed=()=>document.body.classList.contains('sidebar-collapsed');
    const buttons={tabCreativeTextsBtn:'file',tabDatabaseBtn:'stack',tabLinkBuilderBtn:'link',tabNotesBtn:'note',activityBtn:'activity',peopleBtn:'people',trashBtn:'history',backupsBtn:'backup',logoutBtn:'exit',newFile:'plus',commandOpen:'search',mobileNav:'menu',themeToggle:'theme',backToCreativeTextLibraryBtn:'back',copyStory:'copy',shareText:'link'};
    Object.assign(buttons,{statRefresh:'refresh',fmRefresh:'refresh',statConfigure:'columns',refreshDatabase:'refresh',
      notesAddBtn:'plus',openStoryLinks:'link',pullStoryLink:'download',openCreativeTextArchiveBtn:'backup',
      addCreativeTextVariationBtn:'plus',refreshShortDomains:'refresh'});
    for(const field of document.querySelectorAll('.search-field'))field.insertAdjacentHTML('afterbegin',window.crmIcon('search'));
    for(const [id,icon] of Object.entries(buttons)){
      const button=get(id);
      if(!button)continue;
      if(id==='themeToggle'){
        button.innerHTML=window.crmIcon('sun')+window.crmIcon('moon');
        continue;
      }
      if(drawer.contains(button))button.title=button.textContent.trim();
      button.insertAdjacentHTML('afterbegin',window.crmIcon(icon));
    }
    document.querySelector('.file-query').insertAdjacentHTML('afterbegin',window.crmIcon('search'));
    if(/Mac/.test(navigator.platform))get('commandOpen').querySelector('kbd').textContent='⌘ K';
    function setDrawer(open){
      document.body.classList.toggle('nav-open',open);
      opener.setAttribute('aria-expanded',String(open));
      shade.hidden=!open;
      main.inert=open;
      drawer.inert=small.matches&&!open;
      toggle.innerHTML=window.crmIcon(small.matches?'close':'panel');
      toggle.title=small.matches?'Закрыть меню':collapsed()?'Развернуть меню':'Свернуть меню';
      toggle.setAttribute('aria-label',toggle.title);
      if(open)toggle.focus();
      else if(small.matches)opener.focus({preventScroll:true});
    }
    opener.onclick=()=>setDrawer(true);
    shade.onclick=()=>setDrawer(false);
    toggle.addEventListener('click',()=>setDrawer(false));
    drawer.addEventListener('click',e=>{
      if(small.matches&&e.target.closest('button:not(#sidebarToggle)'))setDrawer(false);
    },true);
    document.addEventListener('keydown',e=>{
      if(e.key==='Escape'&&!shade.hidden)setDrawer(false);
    });
    small.addEventListener('change',()=>setDrawer(false));
    setDrawer(false);
  });
})();
