(() => {
  const dialog=document.createElement('dialog');dialog.id='confirmDialog';dialog.setAttribute('aria-labelledby','confirmTitle');dialog.setAttribute('aria-describedby','confirmDescription');
  const close=document.createElement('button');close.id='confirmClose';close.type='button';close.textContent='×';close.setAttribute('aria-label','取消并关闭');
  const icon=document.createElement('div');icon.className='confirm-icon';icon.setAttribute('aria-hidden','true');icon.textContent='?';
  const title=document.createElement('h2');title.id='confirmTitle';
  const description=document.createElement('p');description.id='confirmDescription';
  const actions=document.createElement('div');actions.className='confirm-buttons';
  const cancel=document.createElement('button');cancel.id='confirmCancel';cancel.type='button';cancel.textContent='取消';
  const accept=document.createElement('button');accept.id='confirmAccept';accept.type='button';
  actions.append(cancel,accept);dialog.append(close,icon,title,description,actions);document.body.append(dialog);
  let resolveActive=null,queue=Promise.resolve();
  function finish(result){if(!resolveActive)return;const done=resolveActive;resolveActive=null;dialog.close();done(result);}
  close.onclick=cancel.onclick=()=>finish(false);accept.onclick=()=>finish(true);
  dialog.addEventListener('cancel',event=>{event.preventDefault();finish(false);});
  dialog.addEventListener('close',()=>{if(resolveActive){const done=resolveActive;resolveActive=null;done(false);}});
  window.confirmAction=options=>{
    const result=queue.then(()=>new Promise(resolve=>{
      resolveActive=resolve;title.textContent=options.title||'确认操作';description.textContent=options.message;
      accept.textContent=options.confirmLabel||'确认';dialog.classList.toggle('destructive',!!options.danger);
      icon.textContent=options.danger?'−':'?';dialog.showModal();cancel.focus();
    }));queue=result.catch(()=>false);return result;
  };
})();
