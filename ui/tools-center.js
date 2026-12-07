(() => {
  'use strict';
  const api = window.desktop;
  const names = { bots:'Bots', skills:'Skills', schedules:'定时任务', plugins:'本地插件' };
  const singular = { bots:'Bot', skills:'Skill', schedules:'任务' };
  let state = { skills:[], bots:[], schedules:[], plugins:{}, results:[] }, tab='bots', selected=null, creating=false, busy=false;
  const pendingRuns = new Set();
  const node = (tag, className, text) => { const item=document.createElement(tag); if(className)item.className=className; if(text!==undefined)item.textContent=text; return item; };
  const button = (id,text,fn) => { const item=node('button','',text); item.id=id; item.type='button'; if(fn)item.onclick=fn; return item; };
  const dialog=node('dialog','tools-center');dialog.id='toolsCenter';dialog.setAttribute('aria-labelledby','toolsCenterTitle');
  const heading=node('div','tools-center-heading'), headingCopy=node('div');
  const title=node('h2','','本地工具');title.id='toolsCenterTitle';
  headingCopy.append(title,node('p','','管理常用助手、技能和计划，让重复工作更省心。'));
  const close=button('toolsClose','×',()=>dialog.close());close.setAttribute('aria-label','关闭本地工具');heading.append(headingCopy,close);
  const tabs=node('div','tools-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','本地工具分类');
  for(const kind of Object.keys(names)){
    const item=button('toolsTab'+kind[0].toUpperCase()+kind.slice(1),names[kind],()=>selectTab(kind));item.dataset.kind=kind;item.setAttribute('role','tab');item.setAttribute('aria-controls','toolsContent');tabs.append(item);
    item.onkeydown=event=>{const keys=Object.keys(names),index=keys.indexOf(tab),next=event.key==='ArrowRight'?(index+1)%keys.length:event.key==='ArrowLeft'?(index+keys.length-1)%keys.length:null;if(next!==null){event.preventDefault();selectTab(keys[next]);tabs.children[next].focus();}};
  }
  const layout=node('div','tools-layout');layout.id='toolsContent';layout.setAttribute('role','tabpanel');
  const library=node('section','tools-library'), libraryActions=node('div','tools-library-actions');
  const add=button('toolsCreate','＋ 新建',()=>{selected=null;creating=true;paintList();paintEditor();document.getElementById('toolsName')?.focus();});
  const importSkill=button('toolsImportSkill','导入 Skill',()=>mutate(async()=>{
    const before=new Set(state.skills.map(item=>item.id)),result=await api.toolsImportSkill();if(result===false||result===null)return;
    await refresh();selected=result?.id||state.skills.find(item=>!before.has(item.id))?.id||selected;creating=false;paint();notice('Skill 已导入。');
  }));
  libraryActions.append(add,importSkill);
  const search=node('input','tools-search');search.id='toolsSearch';search.type='search';search.placeholder='搜索名称或描述';search.setAttribute('aria-label','搜索本地工具');search.oninput=paintList;
  const list=node('div','tools-list');list.id='toolsList';library.append(libraryActions,search,list);
  const editor=node('section','tools-editor');editor.id='toolsEditor';layout.append(library,editor);
  const footer=node('div','tools-center-footer'), status=node('p','tools-status');status.id='toolsStatus';status.setAttribute('role','status');
  footer.append(status,node('small','','数据保存在本机。定时任务需保持应用运行；模型任务需要连接已配置的内网模型。'));
  dialog.append(heading,tabs,layout,footer);document.body.append(dialog);
  function notice(text,error=false){status.textContent=text;status.classList.toggle('error',error);}
  async function refresh(){state=await api.toolsSnapshot();}
  async function mutate(fn){if(busy)return;busy=true;dialog.classList.add('tools-busy');setBusy();try{await fn();}catch(error){notice(error.message,true);}finally{busy=false;dialog.classList.remove('tools-busy');setBusy();}}
  function setBusy(){for(const item of dialog.querySelectorAll('[data-tools-mutation],.tools-editor-form input,.tools-editor-form select,.tools-editor-form textarea,.tools-tabs button,.tools-list button'))item.disabled=busy;add.disabled=busy;importSkill.disabled=busy;}
  const mutationButton=(id,text,fn)=>{const item=button(id,text,()=>mutate(fn));item.dataset.toolsMutation='true';return item;};
  function current(){return (state[tab]||[]).find(item=>item.id===selected);}
  function selectTab(kind){tab=kind;selected=null;creating=false;search.value='';notice('');paint();}
  function paint(){
    for(const item of tabs.children){const active=item.dataset.kind===tab;item.setAttribute('aria-selected',String(active));item.tabIndex=active?0:-1;}
    layout.setAttribute('aria-labelledby','toolsTab'+tab[0].toUpperCase()+tab.slice(1));
    library.hidden=tab==='plugins';layout.classList.toggle('tools-plugin-layout',tab==='plugins');importSkill.hidden=tab!=='skills';
    if(tab!=='plugins'&&!creating&&!current())selected=state[tab]?.[0]?.id||null;
    paintList();paintEditor();setBusy();
  }
  function paintList(){
    list.replaceChildren();if(tab==='plugins')return;
    const query=search.value.trim().toLocaleLowerCase();
    const items=(state[tab]||[]).filter(item=>!query||(item.name+' '+(item.description||item.prompt||'')).toLocaleLowerCase().includes(query));
    for(const item of items){
      const row=button('', '',()=>{selected=item.id;creating=false;paintList();paintEditor();});row.removeAttribute('id');row.className='tools-list-item';row.dataset.toolId=item.id;row.disabled=busy;row.setAttribute('aria-current',String(selected===item.id&&!creating));
      row.append(node('strong','',item.name),node('small','',tab==='schedules'?(item.enabled?'已启用':'已暂停')+' · '+({once:'单次',daily:'每天',interval:'间隔'}[item.schedule]||item.schedule):item.description||'点击查看与编辑'));
      list.append(row);
    }
    if(!items.length)list.append(node('p','tools-empty',query?'没有匹配的内容。':`还没有${singular[tab]}，点击“新建”开始。`));
  }
  function field(form,id,label,type='text',value='',options={}){
    const wrapper=node('label','tools-field'),caption=node('span','',label);let input;
    if(type==='textarea'){input=node('textarea');input.rows=options.rows||6;}
    else if(type==='select'){input=node('select');for(const [key,text]of options.items||[]){const option=node('option','',text);option.value=key;input.append(option);}}
    else{input=node('input');input.type=type;}
    input.id=id;input.name=id;input.value=value??'';if(options.required)input.required=true;if(options.max)input.maxLength=options.max;if(options.placeholder)input.placeholder=options.placeholder;
    wrapper.append(caption,input);form.append(wrapper);return input;
  }
  function checkbox(form,id,label,checked){const wrapper=node('label','tools-check'),input=node('input');input.type='checkbox';input.id=id;input.checked=!!checked;wrapper.append(input,node('span','',label));form.append(wrapper);return input;}
  const dateLabel=value=>value?new Date(value).toLocaleString():'尚未运行';
  function localDate(value){const date=new Date(value||Date.now()+600000);return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);}
  function paintEditor(){
    editor.replaceChildren();if(tab==='plugins'){paintPlugins();return;}
    const saved=current();if(!creating&&!saved){editor.append(node('h3','',`创建你的第一个${singular[tab]}`),node('p','tools-editor-intro',tab==='bots'?'把常用角色和多个技能组合成专用助手。':tab==='skills'?'将常用工作方法保存为 Skill，下次对话直接使用。':'安排本地提醒，或让内网模型定时生成结果。'));return;}
    const value=creating?{}:saved,form=node('form','tools-editor-form');form.id='toolsForm';
    editor.append(node('h3','',creating?`新建${singular[tab]}`:value.name),form);
    const name=field(form,'toolsName','名称','text',value.name,{required:true,max:100});
    if(tab!=='schedules')field(form,'toolsDescription','描述','text',value.description,{max:500,placeholder:'简要说明适合处理什么问题'});
    if(tab==='skills'){
      field(form,'toolsSkillInstructions','技能指令','textarea',value.instructions,{required:true,max:65536,rows:10,placeholder:'例如：先检查报错和日志，再给出排查步骤；修改前解释原因。'});
      form.append(node('small','tools-help','Skill 是本地保存的指令，可导入、导出和复用；不会自行执行脚本。'));
    }else if(tab==='bots'){
      field(form,'toolsBotInstructions','助手角色与工作方式','textarea',value.instructions,{required:true,max:65536,rows:7,placeholder:'例如：你是运维助手，优先定位根因，并用中文给出具体操作建议。'});
      const skills=node('fieldset','tools-bot-skills');skills.id='toolsBotSkills';skills.append(node('legend','','关联 Skills'));
      for(const skill of state.skills){const check=checkbox(skills,'toolsBotSkill-'+skill.id,skill.name,(value.skillIds||[]).includes(skill.id));check.value=skill.id;}
      if(!state.skills.length)skills.append(node('small','tools-help','先到 Skills 新建技能，也可以直接保存助手。'));form.append(skills);
    }else paintScheduleFields(form,value);
    const actions=node('div','tools-form-actions');
    const save=button('toolsSave','保存');save.type='submit';save.className='primary';save.dataset.toolsMutation='true';actions.append(save);
    if(!creating){
      if(tab==='skills'||tab==='bots')actions.append(button('toolsUse',tab==='bots'?'开始对话':'使用 Skill',()=>{dialog.close();window.dispatchEvent(new CustomEvent(tab==='bots'?'use-local-bot':'use-local-skill',{detail:value.id}));}));
      if(tab==='skills')actions.append(mutationButton('toolsExportSkill','导出 Skill',async()=>{const result=await api.toolsExportSkill(value.id);if(result!==false)notice('Skill 已导出。');}));
      if(tab==='schedules'){
        const run=button('toolsRunNow','立即运行',()=>runNow(value.id));run.disabled=pendingRuns.has(value.id)||state.results.some(result=>result.scheduleId===value.id&&result.status==='running');actions.append(run);
        if(api.toolsStop){const stop=mutationButton('toolsStopNow','停止本次运行',async()=>{await api.toolsStop(value.id);await refresh();paintResults();notice('已请求停止本次运行。');});stop.hidden=!run.disabled;actions.append(stop);}
        actions.append(mutationButton('toolsPause',value.enabled?'暂停任务':'启用任务',async()=>{const latest=state.schedules.find(item=>item.id===value.id);await api.toolsSave({kind:'schedules',value:{...latest,enabled:!latest.enabled}});await refresh();paint();notice(latest.enabled?'任务已暂停。':'任务已启用。');}));
      }
      const remove=mutationButton('toolsDelete','删除',async()=>{
        if(!await window.confirmAction({title:`删除${singular[tab]}？`,message:`“${value.name}”将从本机删除。已被其他工具引用的内容需先解除关联。`,confirmLabel:'删除',danger:true}))return;
        await api.toolsRemove({kind:tab,id:value.id});await refresh();selected=null;creating=false;paint();notice('已删除。');
      });remove.className='tools-danger';actions.append(remove);
    }
    form.append(actions);form.onsubmit=event=>{event.preventDefault();if(!form.reportValidity())return;mutate(async()=>{
      const kind=tab,data={id:value.id,name:name.value.trim()};
      if(kind==='skills'||kind==='bots'){data.description=document.getElementById('toolsDescription').value.trim();data.instructions=document.getElementById(kind==='skills'?'toolsSkillInstructions':'toolsBotInstructions').value;if(kind==='bots')data.skillIds=[...document.querySelectorAll('#toolsBotSkills input:checked')].map(item=>item.value);}
      else Object.assign(data,readScheduleFields());
      const before=new Set((state[kind]||[]).map(item=>item.id)),result=await api.toolsSave({kind,value:data});await refresh();selected=result?.id||data.id||state[kind].find(item=>!before.has(item.id))?.id||null;creating=false;paint();notice('已保存。');
    });};
    if(tab==='schedules'&&!creating){const results=node('div','tools-results');results.id='toolsResults';editor.append(results);paintResults();}
    setBusy();
  }
  function paintScheduleFields(form,value){
    const taskKind=field(form,'toolsScheduleKind','到点执行什么','select',value.kind||'reminder',{items:[['reminder','发送固定提醒（不调用模型）'],['chat','按 Skill 生成内容（调用内网模型）']]});
    field(form,'toolsSchedulePrompt','提醒内容或模型问题','textarea',value.prompt,{required:true,max:20000,rows:4});
    field(form,'toolsScheduleBot','使用 Bot（模型任务可选）','select',value.botId||'',{items:[['','使用默认助手'],...state.bots.map(bot=>[bot.id,bot.name])]});
    const skillBox=node('fieldset','tools-bot-skills');skillBox.id='toolsScheduleSkills';skillBox.append(node('legend','','执行时使用的 Skills'));
    for(const skill of state.skills){const input=checkbox(skillBox,'scheduleSkill-'+skill.id,skill.name,(value.skillIds||[]).includes(skill.id));input.value=skill.id;}
    form.append(skillBox);
    const description=node('p','tools-help');form.append(description);
    const explain=()=>{const model=taskKind.value==='chat';skillBox.hidden=!model;document.getElementById('toolsScheduleBot').parentElement.hidden=!model;description.textContent=model?'到点将任务内容、Bot 和所选 Skill 一起交给内网模型，保存生成结果。模型回答不代表已创建新提醒或已向飞书发送。':'到点直接发送填写的提醒内容，不让模型解释如何创建提醒。';};taskKind.onchange=explain;explain();
    const channels=node('fieldset','tools-bot-skills');channels.id='toolsScheduleChannels';channels.append(node('legend','','结果发送到（可多选）'));
    for(const [key,label]of [['windows','Windows 本机通知'],['webhook','飞书群机器人 Webhook'],['app','飞书企业自建应用']]){const input=checkbox(channels,'scheduleChannel-'+key,label,(value.channels||['windows']).includes(key));input.value=key;}
    channels.append(button('configureFeishu','配置飞书接入',()=>window.feishuSettings.open()));form.append(channels);
    const mode=field(form,'toolsScheduleMode','运行频率','select',value.schedule||'once',{items:[['once','单次'],['daily','每天'],['interval','按间隔']]});
    const at=field(form,'toolsScheduleAt','运行时间','datetime-local',localDate(value.schedule==='once'?value.at:undefined));
    const minutes=field(form,'toolsScheduleMinutes','间隔分钟数','number',value.minutes||60);minutes.min='1';minutes.max='10080';minutes.step='1';
    const update=()=>{const isInterval=mode.value==='interval';at.parentElement.hidden=isInterval;at.required=!isInterval;minutes.parentElement.hidden=!isInterval;minutes.required=isInterval;if(mode.value==='daily'){at.type='time';at.value=value.schedule==='daily'?value.at:'09:00';}else if(mode.value==='once'){at.type='datetime-local';at.value=localDate(value.schedule==='once'?value.at:undefined);}};
    mode.onchange=update;update();checkbox(form,'toolsScheduleEnabled','启用此任务',value.enabled!==false);
    form.append(node('small','tools-help','使用本机时间。任务仅在应用运行期间触发，不会自动执行系统命令。'));
    if(value.id)form.append(node('p','tools-schedule-meta',`下次运行：${value.nextRun?dateLabel(value.nextRun):'未安排'}\n上次运行：${dateLabel(value.lastRun)}`));
  }
  function readScheduleFields(){const get=id=>document.getElementById(id).value,schedule=get('toolsScheduleMode');return {kind:get('toolsScheduleKind'),prompt:get('toolsSchedulePrompt').trim(),botId:get('toolsScheduleBot'),channels:[...document.querySelectorAll('#toolsScheduleChannels input:checked')].map(item=>item.value),skillIds:[...document.querySelectorAll('#toolsScheduleSkills input:checked')].map(item=>item.value),schedule,at:schedule==='once'?new Date(get('toolsScheduleAt')).toISOString():schedule==='daily'?get('toolsScheduleAt'):'',minutes:schedule==='interval'?Number(get('toolsScheduleMinutes')):null,enabled:document.getElementById('toolsScheduleEnabled').checked};}
  async function runNow(id){
    if(pendingRuns.has(id))return;pendingRuns.add(id);notice('任务已提交，结果会保存在下方运行记录中。');const run=document.getElementById('toolsRunNow');if(run)run.disabled=true;
    try{await api.toolsRun(id);await refresh();if(tab==='schedules'&&selected===id)paintResults();notice('任务运行结束，请查看运行记录。');}
    catch(error){notice(error.message,true);}finally{pendingRuns.delete(id);if(tab==='schedules'&&selected===id){const currentRun=document.getElementById('toolsRunNow');if(currentRun)currentRun.disabled=state.results.some(result=>result.scheduleId===id&&result.status==='running');}}
  }
  function paintResults(){
    const results=document.getElementById('toolsResults');if(!results)return;results.replaceChildren(node('h4','','运行记录'));
    const items=state.results.filter(item=>item.scheduleId===selected).slice(0,20),labels={running:'运行中',success:'已完成',error:'失败',cancelled:'已取消',interrupted:'已中断'};
    for(const item of items){const record=node('details','tools-result');record.dataset.resultId=item.id;record.append(node('summary','',`${item.status==='success'?((item.delivery||[]).some(d=>d.status==='error')?'内容已完成 · 投递失败':item.kind==='chat'?'内容已生成':'提醒已触发'):(labels[item.status]||item.status)} · ${dateLabel(item.startedAt)}`));const output=node('pre','',item.error||item.output||(item.status==='running'?'正在运行…':'暂无输出'));record.append(output);for(const delivery of item.delivery||[]){record.append(node('p','tools-help',(delivery.channel==='app'?'飞书自建应用':'飞书群机器人')+'：'+(delivery.status==='sent'?'接口已接收':delivery.error||'发送失败')));}if(item.output)record.append(button('', '打开结果',()=>{dialog.close();window.dispatchEvent(new CustomEvent('open-local-result',{detail:item.id}));}));results.append(record);}
    if(!items.length)results.append(node('p','tools-empty','还没有运行记录，可以点击“立即运行”验证。'));
    const run=document.getElementById('toolsRunNow');if(run)run.disabled=pendingRuns.has(selected)||items.some(item=>item.status==='running');
    const stop=document.getElementById('toolsStopNow');if(stop)stop.hidden=!run?.disabled;
    const schedule=state.schedules.find(item=>item.id===selected),pause=document.getElementById('toolsPause');if(pause&&schedule)pause.textContent=schedule.enabled?'暂停任务':'启用任务';
    const meta=editor.querySelector('.tools-schedule-meta');if(meta&&schedule)meta.textContent=`下次运行：${schedule.nextRun?dateLabel(schedule.nextRun):'未安排'}\n上次运行：${dateLabel(schedule.lastRun)}`;
  }
  function paintPlugins(){
    editor.append(node('h3','','本地能力开关'),node('p','tools-editor-intro','选择 Agent 可以使用的本地能力。关闭后对应工具将不可用；开启后仍需确认具体写入、清理和命令操作。'));
    const descriptions={files:['文件工具','查看、搜索和编辑当前工作对象中的项目文件。'],commands:['命令执行','在当前工作对象中执行本机或远程命令。'],storage:['磁盘工具','检查本机磁盘占用，并使用清理工具。']};
    for(const [id,[name,description]]of Object.entries(descriptions)){
      const card=node('div','tools-plugin-card'),copy=node('div');copy.append(node('strong','',name),node('p','',description));
      const label=node('label','tools-plugin-toggle'),enabled=node('input');enabled.type='checkbox';enabled.id='toolsPlugin'+id[0].toUpperCase()+id.slice(1);enabled.checked=state.plugins[id]!==false;enabled.setAttribute('aria-label','启用'+name);enabled.dataset.toolsMutation='true';label.append(enabled,node('span','','启用'));
      enabled.onchange=()=>mutate(async()=>{const desired=enabled.checked;try{await api.toolsPlugin({id,enabled:desired});await refresh();notice(`${name}已${desired?'启用':'关闭'}。`);}finally{enabled.checked=state.plugins[id]!==false;}});
      card.append(copy,label);editor.append(card);
    }
  }
  api.onToolsChange?.(async snapshot=>{try{if(snapshot&&Array.isArray(snapshot.skills))state=snapshot;else await refresh();if(dialog.open){paintList();if(tab==='schedules')paintResults();if(tab==='plugins')for(const id of ['files','commands','storage']){const control=document.getElementById('toolsPlugin'+id[0].toUpperCase()+id.slice(1));if(control)control.checked=state.plugins[id]!==false;}}}catch(error){notice(error.message,true);}});
  window.toolsCenter={open:async(kind='bots')=>{
    tab=Object.hasOwn(names,kind)?kind:'bots';creating=false;selected=null;search.value='';notice('正在读取本地工具…');
    if(!dialog.open)dialog.showModal();
    try{await refresh();paint();notice('');}catch(error){editor.replaceChildren(node('p','tools-empty','本地工具暂时无法读取。'));notice(error.message,true);}
  }};
})();
