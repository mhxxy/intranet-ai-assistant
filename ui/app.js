const $=id=>document.getElementById(id),api=window.desktop,store='intranet-desktop-chats-v2';
function showError(message){$('notice').textContent=message;$('errorMessage').textContent=message;$('errorToast').hidden=false;}
$('dismissError').onclick=()=>{$('errorToast').hidden=true;};
async function exportErrorLog(){try{const saved=await api.exportDiagnostics();$('settingsStatus').textContent=saved?'报错日志已导出。':'暂无报错日志。';if(saved)$('errorToast').hidden=true;}catch(e){showError(e.message);}}
$('exportDiagnostics').onclick=exportErrorLog;$('toastExport').onclick=exportErrorLog;
let chats=[],active=null,busy=false,runId=null,answer=null,config={},raf=false;
try{const data=JSON.parse(localStorage.getItem(store)||'[]');if(Array.isArray(data))chats=data.filter(c=>typeof c.id==='string'&&Array.isArray(c.messages)&&c.messages.every(m=>['user','assistant'].includes(m.role)&&typeof m.content==='string'));}catch{}
active=chats[0]?.id;document.body.classList.toggle('dark',localStorage.getItem('theme')==='dark');
const uid=()=>crypto.randomUUID(),escape=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function inline(s){return escape(s).replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>');}
function markdown(text){return text.split('```').map((part,i)=>{if(i%2)return '<pre><code>'+escape(part.replace(/^[\w.+-]*\n/,''))+'</code></pre>';const lines=part.split('\n');let html='';for(let j=0;j<lines.length;j++){const line=lines[j],h=line.match(/^(#{1,3})\s+(.*)/);if(line.includes('|')&&lines[j+1]&&/^\s*\|?\s*:?-{3,}/.test(lines[j+1])){const cells=s=>s.trim().replace(/^\||\|$/g,'').split('|');html+='<table><thead><tr>'+cells(line).map(c=>'<th>'+inline(c.trim())+'</th>').join('')+'</tr></thead><tbody>';j+=2;while(j<lines.length&&lines[j].includes('|')){html+='<tr>'+cells(lines[j]).map(c=>'<td>'+inline(c.trim())+'</td>').join('')+'</tr>';j++;}j--;html+='</tbody></table>';}else if(h)html+=`<h${h[1].length+1}>${inline(h[2])}</h${h[1].length+1}>`;else if(/^\s*[-*]\s+/.test(line))html+='<ul><li>'+inline(line.replace(/^\s*[-*]\s+/,''))+'</li></ul>';else html+='<p>'+inline(line)+'</p>';}return html;}).join('');}
function persist(){try{localStorage.setItem(store,JSON.stringify(chats));}catch{$('notice').textContent='历史存储空间不足，请先导出聊天再清理历史。';}}
function renderHistory(){
  $('history').replaceChildren();
  const q=$('search').value.trim().toLowerCase();
  const visible=chats.filter(c=>!q||(c.title||'新聊天').toLowerCase().includes(q)||c.messages.some(m=>m.content.toLowerCase().includes(q)))
    .sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned));
  for(const c of visible){
    const row=document.createElement('div');
    row.className='history-item'+(c.id===active?' active':'')+(c.pinned?' pinned':'');
    const title=document.createElement('button');
    title.className='history-title';
    title.textContent=c.title||'新聊天';
    title.title=title.textContent;
    title.disabled=busy;
    title.onclick=()=>{active=c.id;render();requestAnimationFrame(scroll);};
    const pin=document.createElement('button');
    pin.className='pin';
    pin.textContent=c.pinned?'★':'☆';
    pin.title=c.pinned?'取消置顶':'置顶对话';
    pin.setAttribute('aria-label',pin.title);
    pin.disabled=busy;
    pin.onclick=()=>{c.pinned=!c.pinned;persist();renderHistory();};
    const preview=document.createElement('div');
    preview.className='history-preview';
    preview.textContent=[...c.messages].reverse().find(m=>m.content)?.content.replace(/\s+/g,' ').slice(0,110)||'暂无消息';
    const meta=document.createElement('small');
    meta.className='history-meta';
    meta.textContent=c.messages.length+' 条消息 · 本地保存';
    const del=document.createElement('button');
    del.className='delete';
    del.textContent='×';
    del.title='删除聊天';
    del.disabled=busy;
    del.onclick=async()=>{if(await api.confirm('删除这条聊天？删除后无法恢复。')){chats=chats.filter(x=>x.id!==c.id);if(active===c.id)active=chats[0]?.id;persist();render();}};
    row.append(title,pin,preview,meta,del);
    $('history').append(row);
  }
  if(!visible.length){const p=document.createElement('p');p.className='empty';p.textContent=chats.length?'没有找到匹配的对话。':'聊点什么吧，历史会保存在这里。';$('history').append(p);}
}function render(){renderHistory();const c=chats.find(c=>c.id===active);$('welcome').hidden=!!c?.messages.length;document.body.classList.toggle('home',!c?.messages.length);$('setupHint').hidden=!!config.model;$('messages').replaceChildren();for(const m of c?.messages||[]){const node=document.createElement('article');node.className='message '+m.role;const content=document.createElement('div');content.className='content';if(m.role==='user'){content.textContent=m.content;node.append(content);}else{const label=document.createElement('div');label.className='label';label.textContent='NextChat';content.innerHTML=markdown(m.content||(busy?'正在思考…':'未收到回答'));const actions=document.createElement('div');actions.className='message-actions';const copy=document.createElement('button');copy.textContent='复制';copy.onclick=async()=>{await api.copy(m.content);copy.textContent='已复制';setTimeout(()=>copy.textContent='复制',1500);};actions.append(copy);if(m===c.messages[c.messages.length-1]&&!busy){const retry=document.createElement('button');retry.textContent='重新生成';retry.onclick=()=>{c.messages.pop();run(c);};actions.append(retry);}node.append(label,content,actions);}$('messages').append(node);}}
function setBusy(b){busy=b;$('send').hidden=b;$('stop').hidden=!b;$('newChat').disabled=b;$('settingsButton').disabled=b;$('modelButton').disabled=b;$('clearHistory').disabled=b;renderHistory();}
function scroll(){$('conversation').scrollTop=$('conversation').scrollHeight;}
function update(){if(raf)return;raf=true;requestAnimationFrame(()=>{raf=false;const near=$('conversation').scrollHeight-$('conversation').scrollTop-$('conversation').clientHeight<180;render();if(near)scroll();});}
function finish(error){if(error)showError(error);const c=chats.find(c=>c.id===active);if(answer&&!answer.content&&c)c.messages=c.messages.filter(m=>m!==answer);answer=null;runId=null;setBusy(false);persist();render();}
api.onChat(e=>{if(e.id!==runId)return;if(e.type==='token'){answer.content+=e.text;update();}else finish(e.type==='error'?e.error:null);});
async function run(c){$('notice').textContent='';runId=uid();answer={role:'assistant',content:''};const messages=c.messages.filter(m=>m.content).map(m=>({role:m.role,content:m.content}));c.messages.push(answer);setBusy(true);render();scroll();try{await api.start({id:runId,messages});}catch(e){finish(e.message);}}
$('composer').onsubmit=async e=>{e.preventDefault();if(busy)return;const text=$('input').value.trim();if(!text)return;if(!config.model){await openSettings();return;}let c=chats.find(c=>c.id===active);if(!c){c={id:uid(),title:text.slice(0,26),messages:[]};chats.unshift(c);active=c.id;}c.messages.push({role:'user',content:text});$('input').value='';$('input').style.height='auto';persist();run(c);};
$('input').onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();$('composer').requestSubmit();}};$('input').oninput=()=>{$('input').style.height='auto';$('input').style.height=Math.min($('input').scrollHeight,200)+'px';};
$('stop').onclick=()=>api.stop();function newChat(){if(busy)return;active=null;$('notice').textContent='';render();$('input').focus();}$('newChat').onclick=newChat;$('search').oninput=renderHistory;
document.addEventListener('keydown',e=>{if(e.ctrlKey&&e.key.toLowerCase()==='n'){e.preventDefault();newChat();}});
document.querySelectorAll('[data-prompt]').forEach(b=>b.onclick=()=>{$('input').value=b.dataset.prompt;$('input').focus();});
$('themeButton').onclick=()=>{document.body.classList.toggle('dark');localStorage.setItem('theme',document.body.classList.contains('dark')?'dark':'light');};$('collapse').onclick=()=>{document.body.classList.add('collapsed');$('expand').hidden=false;};$('expand').onclick=()=>{document.body.classList.remove('collapsed');$('expand').hidden=true;};
$('exportButton').onclick=async()=>{const c=chats.find(c=>c.id===active);if(!c){$('notice').textContent='当前还没有可以导出的聊天。';return;}try{await api.export({title:c.title,text:c.messages.map(m=>'## '+(m.role==='user'?'我':'助手')+'\n\n'+m.content).join('\n\n')});}catch(e){$('notice').textContent=e.message;}};
function applyConfig(c){config=c;$('modelTitle').textContent=c.model||'选择模型';$('setupHint').hidden=!!c.model;}
async function openSettings(){try{applyConfig(await api.config());$('apiBase').value=config.apiBase;$('apiKey').value='';$('apiKey').type='password';$('toggleKey').textContent='显示';$('apiKey').placeholder=config.hasKey?'已安全保存，留空则保持不变':'输入 API Key（无认证接口可留空）';$('keyHint').textContent=config.hasKey?'已使用 Windows 加密保存 Key。':'仅使用 Windows 加密保存在本机。';$('clearKey').checked=false;$('modelInput').value=config.model;$('systemPrompt').value=config.systemPrompt;$('stream').checked=config.stream;$('settingsStatus').textContent='';$('settingsStatus').className='';if(!$('settings').open)$('settings').showModal();}catch(e){showError(e.message);}}
function formData(){return {apiBase:$('apiBase').value.trim(),apiKey:$('apiKey').value.trim(),clearKey:$('clearKey').checked,model:$('modelInput').value.trim(),systemPrompt:$('systemPrompt').value,stream:$('stream').checked,theme:document.body.classList.contains('dark')?'dark':'light'};}
async function settingAction(action,working){$('settingsStatus').className='';$('settingsStatus').textContent=working;const buttons=['testConnection','loadModels','saveSettings','closeSettings'];buttons.forEach(id=>$(id).disabled=true);try{await action();}catch(e){$('settingsStatus').className='';$('settingsStatus').textContent=e.message;showError(e.message);}finally{buttons.forEach(id=>$(id).disabled=false);}}
['settingsButton','modelButton','setupHint'].forEach(id=>$(id).onclick=openSettings);$('closeSettings').onclick=()=>{$('apiKey').value='';$('settings').close();};$('settings').onclose=()=>{$('apiKey').value='';};
$('toggleKey').onclick=()=>{$('apiKey').type=$('apiKey').type==='password'?'text':'password';$('toggleKey').textContent=$('apiKey').type==='password'?'显示':'隐藏';};
$('apiKey').oninput=()=>{$('keyHint').textContent=$('apiKey').value?'新 Key 尚未保存；测试连接使用输入框中的 Key，聊天使用上次保存的 Key。':config.hasKey?'已使用 Windows 加密保存 Key。':'仅使用 Windows 加密保存在本机。';};
$('loadModels').onclick=()=>settingAction(async()=>{const list=await api.models(formData());$('models').replaceChildren();for(const name of list){const o=document.createElement('option');o.value=name;$('models').append(o);}if(!$('modelInput').value&&list.length)$('modelInput').value=list[0];$('settingsStatus').className='success';$('settingsStatus').textContent=list.length?'已获取 '+list.length+' 个模型，请在模型名称输入框中选择。':'模型列表为空，请向管理员获取模型名称。';},'正在获取模型列表…');
$('testConnection').onclick=()=>settingAction(async()=>{$('settingsStatus').textContent=await api.test(formData());$('settingsStatus').className='success';},'正在连接内网模型，请稍候…');
$('settingsForm').onsubmit=e=>{e.preventDefault();settingAction(async()=>{applyConfig(await api.saveConfig(formData()));$('apiKey').value='';$('settings').close();$('notice').textContent='连接设置已保存。可以开始聊天。';render();$('input').focus();},'正在加密保存…');};
$('clearHistory').onclick=async()=>{if(busy)return;if(await api.confirm('清空本机所有聊天记录？此操作无法撤销。')){chats=[];active=null;persist();render();$('settingsStatus').textContent='聊天记录已清空。';}};
render();api.config().then(c=>{applyConfig(c);if(!c.model)openSettings();}).catch(e=>showError(e.message));

['railHome','chatMode'].forEach(id=>$(id).onclick=newChat);['railSettings','composerSettings','workspaceButton'].forEach(id=>$(id).onclick=openSettings);$('railTheme').onclick=()=>$('themeButton').click();$('railSearch').onclick=()=>{document.body.classList.remove('collapsed');$('search').focus();};$('railHistory').onclick=()=>document.body.classList.remove('collapsed');$('titleSidebar').onclick=()=>document.body.classList.toggle('collapsed');['minimize','maximize','closeWindow'].forEach(id=>$(id).onclick=()=>api.windowAction(id));$('workMode').onclick=()=>{newChat();$('input').value='请帮我完成一项工作任务，先询问目标、现有资料和交付要求。';$('input').focus();};
