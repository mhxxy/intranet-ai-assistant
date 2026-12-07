(() => {
  'use strict';
  const records = new Map(); let sequence=0, suppressed=false, geometryHidden=false, layoutFrame=0;
  const node=(tag,className,text)=>{const item=document.createElement(tag);if(className)item.className=className;if(text!==undefined)item.textContent=text;return item;};
  const button=(className,text,label)=>{const item=node('button',className,text);item.type='button';if(label)item.setAttribute('aria-label',label);return item;};
  const holder=node('section','activity-notifications');holder.id='activityNotifications';holder.hidden=true;holder.setAttribute('aria-label','活动通知');
  const history=node('section','activity-notification-history');history.id='activityNotificationHistory';history.hidden=true;history.setAttribute('role','region');history.setAttribute('aria-label','通知记录');
  const head=node('div','activity-history-heading'),title=node('h2','','通知');
  const historyClose=button('activity-history-close','×','关闭通知记录');historyClose.id='notificationHistoryClose';head.append(title,historyClose);
  const actions=node('div','activity-history-controls'),readAll=button('','全部已读'),clear=button('','清空已处理');
  readAll.id='notificationReadAll';clear.id='notificationClear';actions.append(readAll,clear);
  const historyList=node('div','activity-history-list');historyList.id='notificationHistoryList';history.append(head,actions,historyList);
  const bell=button('activity-notification-bell','','通知');bell.id='notificationBell';bell.title='通知';bell.setAttribute('aria-expanded','false');bell.setAttribute('aria-controls',history.id);
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  for(const [key,value]of Object.entries({width:'19',height:'19',viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.6','aria-hidden':'true'}))svg.setAttribute(key,value);
  const outline=document.createElementNS('http://www.w3.org/2000/svg','path');outline.setAttribute('d','M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4');svg.append(outline);
  const badge=node('span','activity-notification-badge');badge.id='notificationBadge';badge.hidden=true;bell.append(svg,badge);
  const rail=document.querySelector('#rail .rail-bottom')||document.getElementById('rail')||document.getElementById('sidebar')||document.body;
  rail.prepend(bell);document.body.append(holder,history);
  const supportsPopover=typeof holder.showPopover==='function';
  if(supportsPopover){holder.setAttribute('popover','manual');history.setAttribute('popover','manual');}
  function openLayer(layer){layer.hidden=false;if(supportsPopover&&!layer.matches(':popover-open'))layer.showPopover();}
  function closeLayer(layer){if(supportsPopover&&layer.matches(':popover-open'))layer.hidePopover();layer.hidden=true;}
  function sorted(){return [...records.values()].sort((a,b)=>b.order-a.order);}
  function pending(item){return item.kind==='approval'&&!item.resolved;}
  function stateLabel(item){return item.resolved?'已处理':pending(item)?'等待确认':({done:'已完成',error:'需查看',reminder:'提醒'}[item.kind]||'通知');}
  function updateBadge(){const count=sorted().filter(item=>item.unread||pending(item)).length;badge.hidden=!count;badge.textContent=count>9?'9+':String(count);bell.setAttribute('aria-label',count?`通知，${count} 条待处理或未读`:'通知');}
  function stopTimer(item){if(item.timer){clearTimeout(item.timer);item.timer=null;item.remaining=Math.max(0,item.remaining-(performance.now()-item.startedAt));}if(item.fadeTimer){clearTimeout(item.fadeTimer);item.fadeTimer=null;item.card?.classList.remove('is-leaving');item.remaining=Math.max(item.remaining,250);}}
  function runTimer(item){
    if(item.persistent||item.dismissed||item.resolved||item.hovered||item.focused||suppressed||geometryHidden||!item.card?.isConnected||item.timer||item.fadeTimer)return;
    item.startedAt=performance.now();item.timer=setTimeout(()=>{item.timer=null;item.remaining=0;item.card?.classList.add('is-leaving');item.fadeTimer=setTimeout(()=>{item.fadeTimer=null;item.dismissed=true;item.card?.remove();renderToasts();},180);},item.remaining);
  }
  function dismiss(item){stopTimer(item);item.dismissed=true;item.unread=false;item.card?.remove();updateBadge();renderToasts();if(!history.hidden)renderHistory();}
  async function act(id){
    const item=records.get(id);if(!item||item.resolved||typeof item.onAction!=='function'||item.acting)return;
    item.acting=true;item.unread=false;updateBadge();closeHistory(false);
    if(!pending(item))dismiss(item);
    try{await item.onAction();}
    catch(error){push({id:'notification-action-'+(++sequence),kind:'error',title:'无法打开相关内容',body:String(error?.message||error)});}
    finally{item.acting=false;}
  }
  function createCard(item){
    const card=node('article','activity-notification');card.dataset.notificationId=item.id;card.setAttribute('role','status');card.setAttribute('aria-live','polite');card.setAttribute('aria-atomic','true');
    const top=node('div','activity-notification-heading'),icon=node('span','activity-notification-icon');icon.setAttribute('aria-hidden','true');
    const copy=node('div','activity-notification-copy'),label=node('small','activity-notification-state'),heading=node('strong','activity-notification-title');copy.append(label,heading);
    const close=button('activity-notification-close','×','关闭通知');close.onclick=()=>dismiss(item);top.append(icon,copy,close);
    const body=node('p','activity-notification-body'),action=button('activity-notification-action','查看');action.onclick=()=>act(item.id);card.append(top,body,action);
    card.addEventListener('pointerenter',()=>{item.hovered=true;stopTimer(item);});card.addEventListener('pointerleave',()=>{item.hovered=false;runTimer(item);});
    card.addEventListener('focusin',()=>{item.focused=true;stopTimer(item);});card.addEventListener('focusout',event=>{if(!card.contains(event.relatedTarget)){item.focused=false;runTimer(item);}});
    item.card=card;return card;
  }
  function updateCard(item){
    const card=item.card||createCard(item);card.dataset.kind=item.kind;
    card.querySelector('.activity-notification-icon').textContent={done:'✓',approval:'!',error:'!',reminder:'◷'}[item.kind]||'•';
    card.querySelector('.activity-notification-state').textContent=stateLabel(item);
    card.querySelector('.activity-notification-title').textContent=item.title;
    card.querySelector('.activity-notification-body').textContent=item.body;
    const action=card.querySelector('.activity-notification-action');action.hidden=typeof item.onAction!=='function'||item.resolved;action.textContent=item.actionLabel||'查看';
    card.querySelector('.activity-notification-close').setAttribute('aria-label','关闭通知：'+item.title);return card;
  }
  function renderToasts(){
    // Pop-up presentation belongs to Windows; retain only the bell history in-app.
    closeLayer(holder);
    for(const item of records.values()){stopTimer(item);item.card?.remove();}
  }
  function renderHistory(){
    const focused=document.activeElement?.closest?.('[data-notification-id]')?.dataset.notificationId;
    historyList.replaceChildren();
    for(const item of sorted()){
      const record=node('article','activity-history-record');record.dataset.notificationId=item.id;record.dataset.kind=item.kind;record.dataset.resolved=String(item.resolved);
      const meta=node('div','activity-history-meta'),label=node('span','activity-notification-state',stateLabel(item)),time=node('time','',new Date(item.createdAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}));time.dateTime=new Date(item.createdAt).toISOString();meta.append(label,time);
      record.append(meta,node('strong','',item.title),node('p','',item.body));
      if(item.onAction||item.kind==='approval'){
        const action=button('activity-history-action',item.resolved?'已处理':item.actionLabel||'查看');action.disabled=item.resolved||typeof item.onAction!=='function';action.onclick=()=>act(item.id);record.append(action);
      }
      historyList.append(record);
    }
    if(!records.size)historyList.append(node('p','activity-history-empty','暂时没有通知。回答完成、计划任务结果和待确认操作会显示在这里。'));
    clear.disabled=!sorted().some(item=>!pending(item));
    if(focused){const row=[...historyList.children].find(item=>item.dataset.notificationId===focused);row?.querySelector('button:not(:disabled)')?.focus({preventScroll:true});}
    positionHistory();
  }
  function positionHistory(){
    if(history.hidden)return;const anchor=bell.getBoundingClientRect(),width=Math.min(390,document.documentElement.clientWidth-24);
    history.style.width=width+'px';history.style.maxHeight=Math.max(160,document.documentElement.clientHeight-72)+'px';
    history.style.left=Math.max(12,Math.min(anchor.right+12,document.documentElement.clientWidth-width-12))+'px';
    history.style.top=Math.max(48,Math.min(anchor.bottom-history.offsetHeight,document.documentElement.clientHeight-history.offsetHeight-12))+'px';
  }
  function positionToasts(){
    const height=document.documentElement.clientHeight;
    const composer=document.querySelector('.composer-area')?.getBoundingClientRect();
    const conversation=document.getElementById('conversation')?.getBoundingClientRect();
    const belowComposer=document.body.classList.contains('home')&&composer&&height-composer.bottom>=160;
    const top=belowComposer?composer.bottom+12:Math.max(48,(conversation?.top||40)+8);
    // Keep the whole input area, including its growing textarea and Stop button, clear.
    const bottom=belowComposer?height-18:composer&&composer.height>0&&composer.top<height?Math.min(height-12,composer.top-12):height-18;
    const available=Math.max(0,bottom-top);
    holder.style.bottom=Math.max(12,height-bottom)+'px';
    holder.style.maxHeight=Math.min(420,available)+'px';
    geometryHidden=available<130;
  }
  function scheduleLayout(){if(!layoutFrame)layoutFrame=requestAnimationFrame(()=>{layoutFrame=0;renderToasts();positionHistory();});}
  function closeHistory(restoreFocus){closeLayer(history);bell.setAttribute('aria-expanded','false');if(restoreFocus)bell.focus({preventScroll:true});}
  bell.onclick=()=>{
    if(!history.hidden){closeHistory(true);return;}
    if(suppressed)return;
    for(const item of records.values())item.unread=false;updateBadge();openLayer(history);bell.setAttribute('aria-expanded','true');renderHistory();historyClose.focus({preventScroll:true});
  };
  historyClose.onclick=()=>closeHistory(true);
  readAll.onclick=()=>{for(const item of records.values())item.unread=false;updateBadge();};
  clear.onclick=()=>{for(const item of sorted())if(!pending(item)){stopTimer(item);item.card?.remove();item.onAction=null;records.delete(item.id);}updateBadge();renderToasts();renderHistory();};
  document.addEventListener('pointerdown',event=>{if(!history.hidden&&!history.contains(event.target)&&!bell.contains(event.target))closeHistory(false);});
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&!history.hidden){event.preventDefault();closeHistory(true);}});
  window.addEventListener('resize',scheduleLayout);
  const resizeObserver=new ResizeObserver(scheduleLayout);
  for(const target of [document.querySelector('.composer-area'),document.getElementById('composer'),document.getElementById('conversation')])if(target)resizeObserver.observe(target);
  new MutationObserver(scheduleLayout).observe(document.body,{attributes:true,attributeFilter:['class']});
  function modalChanged(){
    const blocked=[...document.querySelectorAll('dialog[open]')].some(dialog=>dialog.id==='agentApproval'||dialog.matches(':modal'));
    if(blocked===suppressed)return;suppressed=blocked;if(blocked)closeHistory(false);renderToasts();
  }
  new MutationObserver(modalChanged).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['open']});
  function push(value){
    if(!value||typeof value.id!=='string'||!value.id)return;
    const previous=records.get(value.id);if(previous){stopTimer(previous);previous.card?.classList.remove('is-leaving');}
    const item=previous||{};Object.assign(item,{id:value.id,kind:['done','approval','error','reminder'].includes(value.kind)?value.kind:'done',title:String(value.title||'有新进展'),body:String(value.body||''),actionLabel:String(value.actionLabel||'查看'),onAction:typeof value.onAction==='function'?value.onAction:null,persistent:value.kind==='approval'||!!value.persistent,createdAt:Date.now(),order:++sequence,remaining:10000,resolved:false,dismissed:false,unread:true,hovered:false,focused:false});
    records.set(item.id,item);
    const recent=sorted(),retained=new Set([...recent.filter(pending),...recent.filter(item=>!pending(item))].slice(0,30).map(item=>item.id));
    for(const stale of recent)if(!retained.has(stale.id)){stopTimer(stale);stale.card?.remove();stale.onAction=null;records.delete(stale.id);}
    updateBadge();renderToasts();if(!history.hidden)renderHistory();
  }
  function remove(id){
    const item=records.get(id);if(!item)return;stopTimer(item);item.resolved=true;item.dismissed=true;item.unread=false;item.onAction=null;item.card?.remove();updateBadge();renderToasts();if(!history.hidden)renderHistory();
  }
  window.activityNotifications={push,remove};modalChanged();
})();
