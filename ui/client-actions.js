(() => {
 const api=window.desktop,byId=id=>document.getElementById(id);
 const menu=document.createElement('div');menu.id='composerMenu';menu.hidden=true;menu.setAttribute('role','menu');
 for(const [id,label,action] of [
  ['attachTextFile','添加文本文件',async()=>{try{const file=await api.attachText();if(file){const input=byId('input');input.value+=(input.value?'\n\n':'')+'文件：'+file.name+'\n'+file.text;input.dispatchEvent(new Event('input'));input.focus();}}catch(e){showError(e.message);}}],
  ['composerSkills','选择 Skill',()=>window.toolsCenter.open('skills')],
  ['composerBots','选择 Bot',()=>window.toolsCenter.open('bots')],
 ]){const button=document.createElement('button');button.id=id;button.type='button';button.textContent=label;button.setAttribute('role','menuitem');button.onclick=()=>{menu.hidden=true;action();};menu.append(button);}document.body.append(menu);
 byId('composerSettings').onclick=()=>{menu.hidden=!menu.hidden;if(!menu.hidden){const rect=byId('composerSettings').getBoundingClientRect();menu.style.left=Math.max(10,Math.min(rect.left,innerWidth-210))+'px';menu.style.top=Math.max(45,rect.top-menu.offsetHeight-10)+'px';}};
 document.addEventListener('pointerdown',event=>{if(!menu.contains(event.target)&&!byId('composerSettings').contains(event.target))menu.hidden=true;});
 const dialog=document.createElement('dialog');dialog.id='modelSwitcher';dialog.setAttribute('aria-labelledby','modelSwitcherTitle');
 dialog.innerHTML='<div class="settings-top"><div><h2 id="modelSwitcherTitle">选择模型</h2><p>切换当前连接使用的模型。</p></div><button id="closeModelSwitcher" type="button" aria-label="关闭模型选择">×</button></div><div class="model-switcher-body"><input id="modelSwitcherSearch" aria-label="筛选或输入模型 ID" placeholder="搜索模型，或输入完整模型 ID"><div id="modelSwitcherStatus" role="status"></div><div id="modelSwitcherList"></div><div class="model-switcher-actions"><button id="refreshModelSwitcher" type="button">刷新模型</button><button id="applyTypedModel" type="button">使用输入的模型</button></div><small>接口地址与 Key 请在左下角设置中修改。</small></div>';
 document.body.append(dialog);let current={},models=[],loading=false;
 function list(){const query=byId('modelSwitcherSearch').value.trim().toLowerCase(),host=byId('modelSwitcherList');host.replaceChildren();const names=[...new Set([current.model,...models].filter(Boolean))].filter(name=>name.toLowerCase().includes(query));for(const name of names){const button=document.createElement('button');button.type='button';button.textContent=name+(name===current.model?' ✓':'');button.dataset.model=name;button.onclick=()=>select(name);host.append(button);}if(!names.length){const empty=document.createElement('p');empty.textContent='没有匹配项，可以输入模型 ID 后手动使用。';host.append(empty);}}
 async function select(model){if(loading||!model.trim())return;loading=true;try{current=await api.saveConfig({...current,model:model.trim()});applyConfig(current);dialog.close();}catch(e){byId('modelSwitcherStatus').textContent=e.message;}finally{loading=false;}}
 async function load(){if(loading)return;loading=true;byId('modelSwitcherStatus').textContent='正在获取模型…';try{models=await api.models(current);byId('modelSwitcherStatus').textContent=`获取到 ${models.length} 个模型`;list();}catch(e){byId('modelSwitcherStatus').textContent=e.message;}finally{loading=false;}}
 byId('modelButton').onclick=async()=>{try{current=await api.config();models=[];byId('modelSwitcherSearch').value='';byId('modelSwitcherStatus').textContent='';list();dialog.showModal();if(current.apiBase)load();else byId('modelSwitcherStatus').textContent='请先在左下角设置中配置模型连接。';}catch(e){showError(e.message);}};
 byId('closeModelSwitcher').onclick=()=>dialog.close();byId('modelSwitcherSearch').oninput=list;
 byId('refreshModelSwitcher').onclick=load;byId('applyTypedModel').onclick=()=>select(byId('modelSwitcherSearch').value);
 byId('modelSwitcherSearch').onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();select(event.target.value);}};
 document.addEventListener('keydown',event=>{if(event.key==='Escape')menu.hidden=true;});
})();
