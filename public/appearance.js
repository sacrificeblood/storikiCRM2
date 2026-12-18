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
