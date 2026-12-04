const $=id=>document.getElementById(id),api=window.desktop,store='intranet-desktop-chats-v2';
function showError(message){$('notice').textContent=message;$('errorMessage').textContent=message;$('errorToast').hidden=false;}
$('dismissError').onclick=()=>{$('errorToast').hidden=true;};
async function exportErrorLog(){try{const saved=await api.exportDiagnostics();$('settingsStatus').textContent=saved?'报错日志已导出。':'暂无报错日志。';if(saved)$('errorToast').hidden=true;}catch(e){showError(e.message);}}
$('exportDiagnostics').onclick=exportErrorLog;$('toastExport').onclick=exportErrorLog;
let chats=[],active=null,busy=false,config={},raf=false,mode='chat',agentWorkspace='',workspaceInfo=null;
const runsByChat=new Map(),runsById=new Map();
let approvalRequest=null;
try{const data=JSON.parse(localStorage.getItem(store)||'[]');if(Array.isArray(data))chats=data.filter(c=>typeof c.id==='string'&&Array.isArray(c.messages)&&c.messages.every(m=>['user','assistant'].includes(m.role)&&typeof m.content==='string'));}catch{}
active=chats.find(c=>(c.mode||'chat')==='chat')?.id;document.body.classList.toggle('dark',localStorage.getItem('nextchat-shell-theme')!=='light');
const uid=()=>crypto.randomUUID(),escape=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function inline(s){return escape(s).replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>');}
function markdown(text){return text.split('```').map((part,i)=>{if(i%2)return '<pre><code>'+escape(part.replace(/^[\w.+-]*\n/,''))+'</code></pre>';const lines=part.split('\n');let html='';for(let j=0;j<lines.length;j++){const line=lines[j],h=line.match(/^(#{1,3})\s+(.*)/);if(line.includes('|')&&lines[j+1]&&/^\s*\|?\s*:?-{3,}/.test(lines[j+1])){const cells=s=>s.trim().replace(/^\||\|$/g,'').split('|');html+='<table><thead><tr>'+cells(line).map(c=>'<th>'+inline(c.trim())+'</th>').join('')+'</tr></thead><tbody>';j+=2;while(j<lines.length&&lines[j].includes('|')){html+='<tr>'+cells(lines[j]).map(c=>'<td>'+inline(c.trim())+'</td>').join('')+'</tr>';j++;}j--;html+='</tbody></table>';}else if(h)html+=`<h${h[1].length+1}>${inline(h[2])}</h${h[1].length+1}>`;else if(/^\s*[-*]\s+/.test(line))html+='<ul><li>'+inline(line.replace(/^\s*[-*]\s+/,''))+'</li></ul>';else html+='<p>'+inline(line)+'</p>';}return html;}).join('');}
function persist(){try{localStorage.setItem(store,JSON.stringify(chats));}catch{$('notice').textContent='历史存储空间不足，请先导出聊天再清理历史。';}}
function renderHistory(){
  $('history').replaceChildren();
  const q=$('search').value.trim().toLowerCase();
  const visible=chats.filter(c=>(c.mode||'chat')===mode).filter(c=>!q||(c.title||'新聊天').toLowerCase().includes(q)||c.messages.some(m=>m.content.toLowerCase().includes(q)))
    .sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned));
  for(const c of visible){
    const row=document.createElement('div');
    row.className='history-item'+(c.id===active?' active':'')+(c.pinned?' pinned':'')+(runsByChat.has(c.id)?' running':'');
    const title=document.createElement('button');
    title.className='history-title';
    title.textContent=c.title||'新聊天';
    title.title=title.textContent;
    title.onclick=()=>{active=c.id;c.unread=false;refreshActivity();render();requestAnimationFrame(scroll);$('input').focus();};
    const pin=document.createElement('button');
    pin.className='pin';
    pin.textContent=c.pinned?'★':'☆';
    pin.title=c.pinned?'取消置顶':'置顶对话';
    pin.setAttribute('aria-label',pin.title);
    pin.onclick=()=>{c.pinned=!c.pinned;persist();renderHistory();};
    const preview=document.createElement('div');
    preview.className='history-preview';
    preview.textContent=[...c.messages].reverse().find(m=>m.content)?.content.replace(/\s+/g,' ').slice(0,110)||'暂无消息';
    const meta=document.createElement('small');
    meta.className='history-meta';
    meta.textContent=(runsByChat.has(c.id)?'运行中 · ':c.unread?'有新回复 · ':'')+c.messages.length+' 条消息 · 本地保存';
    const del=document.createElement('button');
    del.className='delete';
    del.textContent='×';
    del.title='删除聊天';
    del.disabled=runsByChat.has(c.id);
    del.onclick=async()=>{if(await api.confirm('删除这条聊天？删除后无法恢复。')){chats=chats.filter(x=>x.id!==c.id);if(active===c.id){active=chats.find(x=>(x.mode||'chat')===mode)?.id;refreshActivity();}persist();render();}};
    row.append(title,pin,preview,meta,del);
    $('history').append(row);
  }
  if(!visible.length){const p=document.createElement('p');p.className='empty';p.textContent=chats.length?'没有找到匹配的对话。':'聊点什么吧，历史会保存在这里。';$('history').append(p);}
}function render(){
  renderHistory();
  const c=chats.find(item=>item.id===active);
  $('welcome').hidden=!!c?.messages.length;
  document.body.classList.toggle('home',!c?.messages.length);
  $('setupHint').hidden=!!config.model;
  $('messages').replaceChildren();
  for(const [index,m] of (c?.messages||[]).entries()){
    const node=document.createElement('article');
    node.className='message '+m.role;
    const content=document.createElement('div');
    content.className='content';
    if(m.role==='user'){
      content.textContent=m.content;
      node.append(content);
      if(!busy){
        const actions=document.createElement('div');
        actions.className='message-actions user-actions';
        const edit=document.createElement('button');
        edit.type='button';edit.textContent='编辑提问';edit.title='修改这条提问并重新生成回答';
        edit.onclick=()=>editMessage(c,index,node);
        actions.append(edit);node.append(actions);
      }
    }else{
      const label=document.createElement('div');
      label.className='label';label.textContent=c.mode==='agent'?'Codex':'NextChat';
      if(m.kind==='image'&&m.src){
        const image=document.createElement('img');
        image.className='generated-image';image.src=m.src;image.alt=m.prompt||'生成的图片';image.loading='lazy';
        content.append(image);
        const caption=document.createElement('small');caption.className='image-caption';caption.textContent='图片已保存到本机';content.append(caption);
      }else content.innerHTML=markdown(m.content||(busy?'正在思考…':'未收到回答'));
      const actions=document.createElement('div');
      actions.className='message-actions';
      const copy=document.createElement('button');
      copy.type='button';copy.textContent=m.kind==='image'?'复制描述':'复制';
      copy.onclick=async()=>{await api.copy(m.kind==='image'?(m.prompt||m.content):m.content);copy.textContent='已复制';setTimeout(()=>copy.textContent=m.kind==='image'?'复制描述':'复制',1500);};
      actions.append(copy);
      if(m===c.messages[c.messages.length-1]&&!busy){
        const followup=document.createElement('button');
        followup.type='button';followup.textContent='继续提问';
        followup.onclick=()=>{$('input').focus();$('input').scrollIntoView({block:'nearest'});};
        actions.append(followup);
        if(m.kind!=='image'){
          const retry=document.createElement('button');
          retry.type='button';retry.textContent='重新生成';
          retry.onclick=()=>regenerate(c);
          actions.append(retry);
        }
      }
      node.append(label,content);
      if(Array.isArray(m.steps)&&m.steps.length){
        const details=document.createElement('details');details.className='agent-steps';
        const summary=document.createElement('summary');summary.textContent=`操作记录（${m.steps.length}）`;details.append(summary);
        for(const step of m.steps){
          if(typeof step==='string'){const line=document.createElement('p');line.textContent=step;details.append(line);continue;}
          if(!step||step.kind!=='tool')continue;
          const item=document.createElement('details');item.className='tool-step';
          const head=document.createElement('summary');head.textContent=`${step.name}${step.path?' · '+step.path:''}${step.denied?' · 已取消':''}`;item.append(head);
          if(step.input){const heading=document.createElement('strong');heading.textContent=step.name==='run_command'?'执行的命令':'写入或替换的代码';item.append(heading);const code=document.createElement('pre');code.textContent=step.input+(step.inputTruncated?'\n[记录已截断，可在编辑器查看完整文件]':'');item.append(code);}
          if(step.output){const heading=document.createElement('strong');heading.textContent=step.name==='read_file'?'读取的文件内容':'执行结果';item.append(heading);const code=document.createElement('pre');code.textContent=step.output+(step.outputTruncated?'\n[记录已截断]':'');item.append(code);}
          const controls=document.createElement('div');controls.className='tool-step-actions';
          if(step.path&&step.root){const open=document.createElement('button');open.type='button';open.textContent='在编辑器打开';open.onclick=()=>api.openAgentFile({root:step.root,path:step.path}).catch(e=>showError(e.message));controls.append(open);}
          const url=((step.output||'')+'\n'+(step.input||'')).match(/https?:\/\/[^\s<>"']+/i)?.[0]?.replace(/[),.;]+$/,'');
          if(url){const open=document.createElement('button');open.type='button';open.textContent='在浏览器打开';open.title=url;open.onclick=()=>api.openAgentUrl(url).catch(e=>showError(e.message));controls.append(open);}
          if(controls.childElementCount)item.append(controls);
          details.append(item);
        }
        node.append(details);
      }
      node.append(actions);
    }
    $('messages').append(node);
  }
}
function rerunConversation(c){
  if(c.mode==='agent')return runCodeAgent(c);
  if(isImageModel(config.model))return runImage(c,c.messages.at(-1)?.content||'');
  return run(c);
}
async function regenerate(c){
  if(busy||active!==c.id)return;
  if(c.mode==='agent'&&!await api.confirm('重新生成 Agent 回答可能再次执行工具操作。继续？'))return;
  c.messages.pop();persist();render();
  rerunConversation(c);
}
function editMessage(c,index,node){
  if(busy||active!==c.id)return;
  const current=c.messages[index];
  if(!current||current.role!=='user')return;
  const form=document.createElement('form');form.className='message-edit';
  const textarea=document.createElement('textarea');
  textarea.value=current.content;textarea.rows=3;textarea.setAttribute('aria-label','编辑提问');
  const actions=document.createElement('div');actions.className='message-edit-actions';
  const cancel=document.createElement('button');cancel.type='button';cancel.textContent='取消';cancel.onclick=()=>render();
  const save=document.createElement('button');save.type='submit';save.textContent='保存并重新提问';
  actions.append(cancel,save);form.append(textarea,actions);node.replaceChildren(form);
  textarea.focus();textarea.setSelectionRange(textarea.value.length,textarea.value.length);
  form.onsubmit=async event=>{
    event.preventDefault();if(busy||active!==c.id)return;
    const text=textarea.value.trim();if(!text){textarea.focus();return;}
    const laterTurns=c.messages.slice(index+1).filter(item=>item.role==='user').length;
    if(laterTurns&&!await api.confirm(`修改这条提问后，后续 ${laterTurns} 条追问及其回答将从当前对话移除。继续？`))return;
    c.messages=c.messages.slice(0,index+1);
    c.messages[index].content=text;
    if(c.messages.findIndex(item=>item.role==='user')===index)c.title=text.slice(0,26);
    persist();render();scroll();
    rerunConversation(c);
  };
}
function hasAgentWork(){return [...runsById.values()].some(run=>run.type==='agent');}
function refreshActivity(){
  const current=runsByChat.get(active);
  busy=!!current;
  $('send').hidden=busy;$('stop').hidden=!busy;
  $('clearHistory').disabled=runsByChat.size>0;
  $('chooseWorkspace').disabled=hasAgentWork();$('workspaceButton').disabled=hasAgentWork();
  $('notice').textContent=current?.status||'';
  renderHistory();
}
function registerRun(c,type,answer){
  const run={id:uid(),chatId:c.id,type,answer,status:type==='image'?'正在生成图片，请稍候…':'正在询问内网模型…'};
  runsByChat.set(c.id,run);runsById.set(run.id,run);
  if(answer)c.messages.push(answer);
  refreshActivity();render();scroll();return run;
}
function scroll(){$('conversation').scrollTop=$('conversation').scrollHeight;}
function update(){if(raf)return;raf=true;requestAnimationFrame(()=>{raf=false;const near=$('conversation').scrollHeight-$('conversation').scrollTop-$('conversation').clientHeight<180;render();if(near)scroll();});}
function finishRun(run,error,text){
  if(runsById.get(run.id)!==run)return;
  const c=chats.find(item=>item.id===run.chatId);
  if(run.answer){
    if(text)run.answer.content=text;
    else if(error)run.answer.content=error==='已停止。'?error:`任务失败：${error}`;
    else if(!run.answer.content&&c)c.messages=c.messages.filter(item=>item!==run.answer);
  }
  runsById.delete(run.id);runsByChat.delete(run.chatId);
  if(active!==run.chatId&&c)c.unread=true;
  persist();refreshActivity();if(active===run.chatId){if(error&&error!=='已停止。')showError(error);render();scroll();}
}
api.onChat(e=>{
  const run=runsById.get(e.id);if(!run||run.type!=='chat')return;
  if(e.type==='token'){run.answer.content+=e.text;if(active===run.chatId)update();}
  else finishRun(run,e.type==='error'?e.error:null);
});
async function run(c){
  const answer={role:'assistant',content:''};
  const messages=c.messages.filter(m=>m.content&&!m.kind).map(m=>({role:m.role,content:m.content}));
  const task=registerRun(c,'chat',answer);
  try{await api.start({id:task.id,messages});}catch(e){finishRun(task,e.message);}
}
async function runCodeAgent(c){
  const answer={role:'assistant',kind:'agent',content:'',steps:[]};
  const messages=c.messages.filter(m=>m.content&&['user','assistant'].includes(m.role)).map(m=>({role:m.role,content:m.content}));
  const task=registerRun(c,'agent',answer);
  try{await api.startAgent({id:task.id,messages});}catch(e){finishRun(task,e.message);}
}
api.onAgent(e=>{
  const run=runsById.get(e.id);if(!run||run.type!=='agent')return;
  if(e.type==='status'){
    run.status=e.text;
    if(active===run.chatId)$('notice').textContent=e.text;
  }else if(e.type==='tool'){
    run.answer.steps.push(e.detail);if(run.answer.steps.length>80)run.answer.steps.shift();
    if(active===run.chatId){render();scroll();}
  }else{
    if(approvalRequest?.taskId===e.id){approvalRequest=null;if($('agentApproval').open)$('agentApproval').close();}
    finishRun(run,e.type==='error'?e.error:null,e.text);
  }
});
function showCode(element,source){
  element.replaceChildren();
  const visible=source.slice(0,65536),tokens=/(#.*$|\/\/.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\$[A-Za-z_]\w*|\b(?:const|let|var|function|class|return|if|else|import|from|def|async|await|try|catch|throw|for|while|new|true|false|null|None|Set-Content|Get-Content|Write-Output)\b|\b\d+(?:\.\d+)?\b)/gm;
  let cursor=0,match;
  const fragment=document.createDocumentFragment();
  while((match=tokens.exec(visible))){
    if(match.index>cursor)fragment.append(document.createTextNode(visible.slice(cursor,match.index)));
    const span=document.createElement('span');span.className=/^(#|\/\/)/.test(match[0])?'code-comment':/^['"]/.test(match[0])?'code-string':/^\d/.test(match[0])?'code-number':'code-keyword';
    span.textContent=match[0];fragment.append(span);cursor=tokens.lastIndex;
  }
  if(cursor<visible.length)fragment.append(document.createTextNode(visible.slice(cursor)));
  if(source.length>visible.length)fragment.append(document.createTextNode(source.slice(visible.length)));
  element.append(fragment);
}
api.onAgentApproval(request=>{
  approvalRequest=request;
  $('agentApprovalTitle').textContent=request.title;
  const detail=String(request.detail||'');
  const marker=/(?:PowerShell|Shell) 命令：\n|新内容：\n|原文：\n/.exec(detail);
  const context=marker?detail.slice(0,marker.index).trim():'';
  $('agentApprovalDescription').textContent=context||'请核对操作范围和内容，再决定是否执行。';
  $('agentApprovalLabel').textContent=marker?marker[0].trim().replace('：',''):'操作范围与内容';
  showCode($('agentApprovalCode'),marker?detail.slice(marker.index+marker[0].length):detail);
  if(!$('agentApproval').open)$('agentApproval').show();
  $('approvalDeny').focus();
});
async function respondApproval(allow){
  const request=approvalRequest;if(!request)return;
  approvalRequest=null;if($('agentApproval').open)$('agentApproval').close();
  try{await api.respondAgentApproval({id:request.id,allow});}catch(e){showError(e.message);}
}
$('approvalDeny').onclick=()=>respondApproval(false);
$('approvalClose').onclick=()=>respondApproval(false);
$('approvalAllow').onclick=()=>respondApproval(true);
$('agentApproval').addEventListener('cancel',event=>{event.preventDefault();respondApproval(false);});
$('approvalCopy').onclick=()=>api.copy($('agentApprovalCode').textContent).then(()=>{$('approvalCopy').textContent='已复制';setTimeout(()=>$('approvalCopy').textContent='复制',1400);}).catch(e=>showError(e.message));
function isImageModel(model){return /^(gpt-image(?:-|$)|chatgpt-image(?:-|$))/i.test(String(model||''));}
async function runImage(c,prompt){
  const answer={role:'assistant',kind:'image',content:''};
  const task=registerRun(c,'image',answer);
  try{
    const result=await api.generateImage({id:task.id,prompt});
    if(result.stopped){finishRun(task,'已停止。');return;}
    Object.assign(answer,{content:'已生成图片：'+prompt,prompt,src:result.src,mime:result.mime});
    finishRun(task);
  }catch(e){finishRun(task,e.message);}
}
$('composer').onsubmit=async e=>{
  e.preventDefault();if(busy)return;const text=$('input').value.trim();if(!text)return;
  if(runsById.size>=4){showError('同时最多运行 4 个任务，请等待其中一个完成。');return;}
  if(!config.model){await openSettings();return;}
  if(mode==='agent'&&isImageModel(config.model)){showError('Codex 需要文字模型，请在设置中切换模型。');return;}
  let c=chats.find(c=>c.id===active);if(!c){c={id:uid(),mode,title:text.slice(0,26),messages:[]};chats.unshift(c);active=c.id;}
  c.messages.push({role:'user',content:text});$('input').value='';$('input').style.height='auto';persist();
  if(mode==='agent')runCodeAgent(c);else if(isImageModel(config.model))runImage(c,text);else run(c);
};
$('input').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('composer').requestSubmit();}};$('input').oninput=()=>{$('input').style.height='auto';$('input').style.height=Math.min($('input').scrollHeight,200)+'px';};
$('stop').onclick=()=>{const task=runsByChat.get(active);if(task)api.stop(task.id).catch(e=>showError(e.message));};function newChat(){active=null;refreshActivity();render();$('input').focus();}$('newChat').onclick=newChat;$('search').oninput=renderHistory;
document.addEventListener('keydown',e=>{if(e.ctrlKey&&e.key.toLowerCase()==='n'){e.preventDefault();newChat();}});
document.querySelectorAll('[data-prompt]').forEach(b=>b.onclick=()=>{$('input').value=b.dataset.prompt;$('input').focus();});
$('themeButton').onclick=()=>{document.body.classList.toggle('dark');const theme=document.body.classList.contains('dark')?'dark':'light';localStorage.setItem('theme',theme);localStorage.setItem('nextchat-shell-theme',theme);};$('collapse').onclick=()=>{document.body.classList.add('collapsed');$('expand').hidden=false;};$('expand').onclick=()=>{document.body.classList.remove('collapsed');$('expand').hidden=true;};
$('exportButton').onclick=async()=>{const c=chats.find(c=>c.id===active);if(!c){$('notice').textContent='当前还没有可以导出的聊天。';return;}try{await api.export({title:c.title,text:c.messages.map(m=>'## '+(m.role==='user'?'我':'助手')+'\n\n'+m.content).join('\n\n')});}catch(e){$('notice').textContent=e.message;}};
function applyConfig(c){config=c;$('modelTitle').textContent=c.model||'选择模型';$('setupHint').hidden=!!c.model;$('input').placeholder=mode==='agent'?'例如：检查并清理本机 C 盘空间':isImageModel(c.model)?'描述你想生成的图片…':'向NextChat提问';$('contextLabel').textContent=isImageModel(c.model)?'图片生成 · 图片保存到本机':'多轮对话 · 本地保存';}
let availableModels=[],modelOptionIndex=-1;
function closeModelOptions(){$('modelOptions').hidden=true;$('modelInput').setAttribute('aria-expanded','false');$('modelInput').removeAttribute('aria-activedescendant');modelOptionIndex=-1;}
function selectModel(name){$('modelInput').value=name;$('modelInput').focus();closeModelOptions();}
function highlightModelOption(index){const options=[...$('modelOptions').querySelectorAll('[role="option"]')];if(!options.length)return;modelOptionIndex=(index+options.length)%options.length;options.forEach((option,i)=>option.setAttribute('aria-selected',String(i===modelOptionIndex)));$('modelInput').setAttribute('aria-activedescendant',options[modelOptionIndex].id);options[modelOptionIndex].scrollIntoView({block:'nearest'});}
function openModelOptions(query=''){
  if(!availableModels.length)return;
  const panel=$('modelOptions'),matches=availableModels.filter(name=>name.toLowerCase().includes(query.toLowerCase()));
  panel.replaceChildren();modelOptionIndex=-1;$('modelInput').removeAttribute('aria-activedescendant');
  const count=document.createElement('div');count.className='model-options-count';count.textContent=query?`匹配 ${matches.length} / ${availableModels.length} 个模型 · 可滚动查看`:`共 ${availableModels.length} 个模型 · 可滚动查看全部`;panel.append(count);
  for(const [i,name] of matches.entries()){const option=document.createElement('button');option.type='button';option.id='model-option-'+i;option.className='model-option';option.setAttribute('role','option');option.setAttribute('aria-selected','false');option.textContent=name;option.title=name;option.onclick=()=>selectModel(name);panel.append(option);}
  if(!matches.length){const empty=document.createElement('div');empty.className='model-options-empty';empty.textContent='没有匹配的模型，可继续手动填写。';panel.append(empty);}
  panel.hidden=false;$('modelInput').setAttribute('aria-expanded','true');
  const dialog=$('settings').getBoundingClientRect(),input=$('modelInput').getBoundingClientRect();panel.classList.toggle('above',dialog.bottom-input.bottom<280&&input.top-dialog.top>280);
}
function clearModelOptions(){availableModels=[];closeModelOptions();$('modelOptions').replaceChildren();$('modelHelp').textContent='接口不支持模型列表时，可以手动输入。';}
$('modelInput').onfocus=()=>openModelOptions();
$('modelInput').onclick=()=>openModelOptions();
$('modelInput').oninput=()=>openModelOptions($('modelInput').value.trim());
$('modelInput').onkeydown=e=>{if(e.key==='Escape'){closeModelOptions();return;}if(e.key==='ArrowDown'||e.key==='ArrowUp'){if(!availableModels.length)return;e.preventDefault();if($('modelOptions').hidden)openModelOptions();highlightModelOption(modelOptionIndex+(e.key==='ArrowDown'?1:-1));}else if(e.key==='Enter'&&!$('modelOptions').hidden&&modelOptionIndex>=0){e.preventDefault();selectModel($('modelOptions').querySelectorAll('[role="option"]')[modelOptionIndex].textContent);}};
$('toggleModels').onclick=()=>{$('modelOptions').hidden?openModelOptions():closeModelOptions();};
document.addEventListener('pointerdown',e=>{if(!e.target.closest('.model-picker'))closeModelOptions();});
$('apiBase').oninput=clearModelOptions;
async function openSettings(){try{applyConfig(await api.config());$('apiBase').value=config.apiBase;$('apiKey').value='';$('apiKey').type='password';$('toggleKey').textContent='显示';$('apiKey').placeholder=config.hasKey?'已安全保存，留空则保持不变':'输入 API Key（无认证接口可留空）';$('keyHint').textContent=config.hasKey?'已使用 Windows 加密保存 Key。':'仅使用 Windows 加密保存在本机。';$('clearKey').checked=false;$('modelInput').value=config.model;$('systemPrompt').value=config.systemPrompt;$('stream').checked=config.stream;$('settingsStatus').textContent='';$('settingsStatus').className='';closeModelOptions();if(!$('settings').open)$('settings').showModal();}catch(e){showError(e.message);}}
function formData(){return {apiBase:$('apiBase').value.trim(),apiKey:$('apiKey').value.trim(),clearKey:$('clearKey').checked,model:$('modelInput').value.trim(),systemPrompt:$('systemPrompt').value,stream:$('stream').checked,theme:document.body.classList.contains('dark')?'dark':'light'};}
async function settingAction(action,working){$('settingsStatus').className='';$('settingsStatus').textContent=working;const buttons=['testConnection','loadModels','saveSettings','closeSettings'];buttons.forEach(id=>$(id).disabled=true);try{await action();}catch(e){$('settingsStatus').className='';$('settingsStatus').textContent=e.message;showError(e.message);}finally{buttons.forEach(id=>$(id).disabled=false);}}
['settingsButton','modelButton','setupHint'].forEach(id=>$(id).onclick=openSettings);$('closeSettings').onclick=()=>{$('apiKey').value='';$('settings').close();};$('settings').onclose=()=>{$('apiKey').value='';closeModelOptions();};
$('toggleKey').onclick=()=>{$('apiKey').type=$('apiKey').type==='password'?'text':'password';$('toggleKey').textContent=$('apiKey').type==='password'?'显示':'隐藏';};
$('apiKey').oninput=()=>{$('keyHint').textContent=$('apiKey').value?'新 Key 尚未保存；测试连接使用输入框中的 Key，聊天使用上次保存的 Key。':config.hasKey?'已使用 Windows 加密保存 Key。':'仅使用 Windows 加密保存在本机。';};
$('loadModels').onclick=()=>settingAction(async()=>{availableModels=[...new Set(await api.models(formData()))];$('modelHelp').textContent=availableModels.length?`共 ${availableModels.length} 个模型；点击 ▾ 查看全部，或输入关键字筛选。`:'模型列表为空；也可以手动填写模型名称。';$('settingsStatus').className='success';$('settingsStatus').textContent=availableModels.length?`已获取 ${availableModels.length} 个模型，列表可滚动查看。`:'模型列表为空，请向管理员获取模型名称。';if(availableModels.length)openModelOptions();else closeModelOptions();},'正在获取模型列表…');
$('testConnection').onclick=()=>{if(isImageModel(formData().model)){$('settingsStatus').className='';$('settingsStatus').textContent='图片模型无法用文字聊天测试；请保存设置后输入图片描述进行验证。';return;}settingAction(async()=>{$('settingsStatus').textContent=await api.test(formData());$('settingsStatus').className='success';},'正在连接内网模型，请稍候…');};
$('settingsForm').onsubmit=e=>{e.preventDefault();settingAction(async()=>{applyConfig(await api.saveConfig(formData()));$('apiKey').value='';$('settings').close();$('notice').textContent='连接设置已保存。可以开始聊天。';render();$('input').focus();},'正在加密保存…');};
$('clearHistory').onclick=async()=>{if(runsById.size)return;if(await api.confirm('清空本机所有聊天记录？此操作无法撤销。')){chats=[];active=null;persist();refreshActivity();render();$('settingsStatus').textContent='聊天记录已清空。';}};
render();api.config().then(c=>{applyConfig(c);if(!c.model)openSettings();}).catch(e=>showError(e.message));

function updateWorkspace(info){
  workspaceInfo=info||null;agentWorkspace=info?.display||'本机电脑';
  $('agentWorkspaceKind').textContent=info?.kind==='remote'?'Codex · 远程项目':info?.kind==='local'?'Codex · 本地项目':'Codex · 本机电脑';
  $('agentWorkspacePath').textContent=info?.kind==='computer'?`当前系统盘：${info.root}`:agentWorkspace;
  $('agentWorkspacePath').title=agentWorkspace;
  $('workspaceButton').textContent=info?.kind==='remote'?`远程 · ${info.host}`:info?.kind==='local'?agentWorkspace.replaceAll(String.fromCharCode(92),'/').split('/').pop():'本机电脑';
  $('workspaceButton').title=agentWorkspace+' · 点击切换工作对象';
  $('disconnectRemote').hidden=info?.kind!=='remote';
}
api.onWorkspace(updateWorkspace);
const computerSection=document.createElement('section');computerSection.className='workspace-computer';
const computerHeading=document.createElement('h3');computerHeading.textContent='本机电脑';
const computerDescription=document.createElement('p');computerDescription.textContent='直接处理这台电脑的系统任务，例如检查和清理 C 盘；无需填写 SSH。';
const computerButton=document.createElement('button');computerButton.id='useLocalComputer';computerButton.type='button';computerButton.textContent='使用本机电脑';
computerSection.append(computerHeading,computerDescription,computerButton);
$('workspaces').querySelector('.workspace-dialog-body').prepend(computerSection);
$('sidebar').querySelector('.projects-label').textContent='工作对象';
$('workspaces').querySelector('.settings-top h2').textContent='切换工作对象';
$('workspaces').querySelector('.settings-top p').textContent='默认使用本机电脑；需要处理项目或远程机器时再切换。';
$('chooseWorkspace').textContent='切换工作对象';
function openWorkspaces(){
  if(hasAgentWork())return;
  $('remoteStatus').textContent=workspaceInfo?.kind==='remote'?`已连接：${workspaceInfo.display}`:'';
  if(!$('workspaces').open)$('workspaces').showModal();
}
async function chooseWorkspace(){
  try{const previous=agentWorkspace,info=await api.chooseAgentWorkspace();updateWorkspace(info);if(info?.kind==='local'){$('workspaces').close();await setMode('agent');if(previous!==info.display)newChat();}return info;}
  catch(error){showError(error.message);return null;}
}
async function setMode(next){
  mode=next;document.body.classList.toggle('agent-mode',mode==='agent');
  $('notice').textContent='';
  $('brandLabel').textContent=mode==='agent'?'Codex':'NextChat';$('brandMenu').hidden=true;$('brandSwitcher').setAttribute('aria-expanded','false');
  $('brandChat').setAttribute('aria-current',String(mode==='chat'));$('brandCodex').setAttribute('aria-current',String(mode==='agent'));
  $('chatMode').classList.toggle('selected',mode==='chat');$('workMode').classList.toggle('selected',mode==='agent');
  $('agentWorkspaceBar').hidden=mode!=='agent';$('welcome').querySelector('h1').textContent=mode==='agent'?'让 Codex 帮你处理问题':'今天想聊点什么？';
  $('welcome').querySelector('p').textContent=mode==='agent'?'直接描述本机任务；执行清理或系统命令前会显示具体操作。':'从一个问题开始，让思路更清晰。';
  $('input').placeholder=mode==='agent'?'例如：检查并清理本机 C 盘空间':isImageModel(config.model)?'描述你想生成的图片…':'向NextChat提问';
  active=chats.find(c=>(c.mode||'chat')===mode)?.id;refreshActivity();render();
  if(mode==='agent'){
    const before=workspaceInfo,latest=await api.agentWorkspace();
    if(mode==='agent'&&workspaceInfo===before)updateWorkspace(latest);
  }
}
['railHome'].forEach(id=>$(id).onclick=newChat);$('chatMode').onclick=()=>setMode('chat');$('workMode').onclick=()=>setMode('agent');
['railSettings','composerSettings'].forEach(id=>$(id).onclick=openSettings);
$('workspaceButton').onclick=openWorkspaces;$('chooseWorkspace').onclick=openWorkspaces;$('pickLocalWorkspace').onclick=chooseWorkspace;
$('useLocalComputer').onclick=async()=>{try{const previous=agentWorkspace;const info=await api.useLocalComputer();updateWorkspace(info);$('workspaces').close();await setMode('agent');if(previous!==info.display)newChat();}catch(error){showError(error.message);}};
$('closeWorkspaces').onclick=()=>$('workspaces').close();
function updateRemoteFields(){
  const auth=$('remoteAuth').value;
  $('remotePasswordRow').hidden=auth!=='password';$('remoteKeyRow').hidden=auth!=='key';
  $('remotePassword').required=auth==='password';
  $('remoteRoot').placeholder=$('remoteOS').value==='windows'?'C:/Users/user/project':'/home/user/project';
}
$('remoteAuth').onchange=updateRemoteFields;$('remoteOS').onchange=updateRemoteFields;updateRemoteFields();
$('pickRemoteKey').onclick=async()=>{try{$('remoteKeyPath').value=await api.chooseRemoteKey();}catch(error){showError(error.message);}};
$('remoteForm').onsubmit=async event=>{
  event.preventDefault();if(hasAgentWork())return;
  $('connectRemote').disabled=true;$('remoteStatus').textContent='正在连接 SSH 并核验项目路径…';
  try{
    const info=await api.connectRemote({host:$('remoteHost').value.trim(),port:$('remotePort').value,username:$('remoteUser').value.trim(),os:$('remoteOS').value,auth:$('remoteAuth').value,root:$('remoteRoot').value.trim(),password:$('remotePassword').value,keyPath:$('remoteKeyPath').value,passphrase:$('remotePassphrase').value});
    const previous=agentWorkspace;$('remotePassword').value='';$('remotePassphrase').value='';updateWorkspace(info);$('workspaces').close();await setMode('agent');if(previous!==info.display)newChat();$('notice').textContent=`已连接 ${info.display}`;
  }catch(error){$('remoteStatus').textContent=error.message;showError(error.message);}
  finally{$('connectRemote').disabled=false;}
};
$('disconnectRemote').onclick=async()=>{try{const previous=agentWorkspace;const info=await api.disconnectRemote();updateWorkspace(info);if(previous!==info.display)newChat();$('remoteStatus').textContent='已断开远程连接，当前使用本机电脑。';}catch(error){showError(error.message);}};
$('brandSwitcher').onclick=()=>{const opening=$('brandMenu').hidden;$('brandMenu').hidden=!opening;$('brandSwitcher').setAttribute('aria-expanded',String(opening));};
$('brandChat').onclick=()=>setMode('chat');$('brandCodex').onclick=()=>setMode('agent');
document.addEventListener('pointerdown',event=>{if(!event.target.closest('#brandSwitcher')&&!event.target.closest('#brandMenu')){$('brandMenu').hidden=true;$('brandSwitcher').setAttribute('aria-expanded','false');}});
document.addEventListener('keydown',event=>{if(event.key==='Escape'){$('brandMenu').hidden=true;$('brandSwitcher').setAttribute('aria-expanded','false');}});
$('railTheme').onclick=()=>$('themeButton').click();$('railSearch').onclick=()=>{document.body.classList.remove('collapsed');$('search').focus();};$('railHistory').onclick=()=>document.body.classList.remove('collapsed');$('titleSidebar').onclick=()=>document.body.classList.toggle('collapsed');['minimize','maximize','closeWindow'].forEach(id=>$(id).onclick=()=>api.windowAction(id));
