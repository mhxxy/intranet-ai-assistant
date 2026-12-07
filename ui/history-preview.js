(() => {
  const history = document.getElementById('history');
  const card = document.createElement('div'); card.id = 'recentChatPreview'; card.hidden = true; card.setAttribute('role','tooltip');
  const title=document.createElement('strong'), question=document.createElement('p'), answer=document.createElement('p'), meta=document.createElement('small');
  question.className='recent-preview-question'; answer.className='recent-preview-answer';card.append(title,question,answer,meta);document.body.append(card);
  let entries=[],anchor=null;
  function hide(){card.hidden=true;if(anchor)anchor.removeAttribute('aria-describedby');anchor=null;}
  function show(button){
    const chat=entries.find(c=>c.id===button.dataset.chatId);if(!chat)return;
    const questions=chat.messages.filter(m=>m.role==='user'),lastQuestion=questions.at(-1);
    const start=chat.messages.lastIndexOf(lastQuestion),lastAnswer=chat.messages.slice(start+1).find(m=>m.role==='assistant');
    title.textContent=chat.title||'新聊天';question.textContent=lastQuestion?.content?.slice(0,170)||'暂无提问';
    answer.textContent=lastAnswer?.content?.slice(0,260)||'等待回复';meta.textContent=`${questions.length} 次提问 · 点击打开对话`;
    anchor=button;button.setAttribute('aria-describedby',card.id);card.hidden=false;
    const rect=button.getBoundingClientRect();card.style.left=Math.min(rect.right+14,window.innerWidth-card.offsetWidth-12)+'px';card.style.top=Math.max(46,Math.min(rect.top,window.innerHeight-card.offsetHeight-12))+'px';
  }
  history.addEventListener('pointerover',e=>{const b=e.target.closest('.history-title');if(b)show(b);else hide();});
  history.addEventListener('pointerleave',hide);history.addEventListener('focusin',e=>{const b=e.target.closest('.history-title');if(b)show(b);});
  history.addEventListener('focusout',hide);history.addEventListener('click',hide);
  document.addEventListener('keydown',e=>{if(e.key==='Escape')hide();});
  window.addEventListener('resize',hide);history.addEventListener('scroll',hide);
  window.recentChatPreview={update(chats){entries=chats;if(anchor&&!anchor.isConnected)hide();}};
})();
