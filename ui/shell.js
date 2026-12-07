// Local window menus call the same working controls as the rest of the app.
const shellMenus = {
  menuFile: [
    ['新聊天', 'Ctrl+N', () => document.getElementById('newChat').click()],
    ['工作对象', '', () => document.getElementById('workspaceButton').click()],
    ['工具中心', '', () => window.toolsCenter.open()],
    ['退出', '', () => document.getElementById('closeWindow').click()],
  ],
  menuEdit: [
    ['选中输入内容', 'Ctrl+A', () => { const input=document.getElementById('input');input.focus();input.select(); }],
    ['清空输入框', '', () => { const input=document.getElementById('input');input.value='';input.dispatchEvent(new Event('input'));input.focus(); }],
  ],
  menuView: [
    ['展开或收起侧栏', '', () => document.getElementById('titleSidebar').click()],
    ['切换深浅色', '', () => document.getElementById('themeButton').click()],
    ['搜索历史对话', '', () => { document.body.classList.remove('collapsed');document.getElementById('search').focus(); }],
  ],
  menuHelp: [
    ['关于 NextChat', '', () => window.alert('NextChat 本地桌面客户端\n模型请求发送至你配置的内网接口。\n界面和运行组件均随 EXE 离线提供。')],
    ['快捷键', '', () => window.alert('Ctrl+N：新聊天\nEnter：发送消息\nShift+Enter：换行')],
  ],
};
const shellPopover=document.getElementById('windowMenu');
let shellOpen=null;
function closeShellMenu(){shellPopover.hidden=true;for(const id of Object.keys(shellMenus))document.getElementById(id).setAttribute('aria-expanded','false');shellOpen=null;}
for(const [id,items] of Object.entries(shellMenus)){
  const button=document.getElementById(id);
  button.setAttribute('aria-expanded','false');
  button.addEventListener('click',()=>{
    if(shellOpen===id){closeShellMenu();return;}
    shellPopover.replaceChildren();
    for(const [label,shortcut,action] of items){
      const item=document.createElement('button');item.type='button';item.textContent=label;
      if(shortcut){const key=document.createElement('kbd');key.textContent=shortcut;item.append(key);}
      item.addEventListener('click',()=>{closeShellMenu();action();});
      shellPopover.append(item);
    }
    const rect=button.getBoundingClientRect();shellPopover.style.left=`${rect.left}px`;
    shellPopover.hidden=false;
    for(const other of Object.keys(shellMenus))document.getElementById(other).setAttribute('aria-expanded',String(other===id));
    shellOpen=id;
  });
}
document.addEventListener('pointerdown',event=>{if(!event.target.closest('.window-menu')&&!event.target.closest('#windowMenu'))closeShellMenu();});
document.addEventListener('keydown',event=>{if(event.key==='Escape')closeShellMenu();});
document.getElementById('railChats').addEventListener('click',()=>{
  document.body.classList.remove('collapsed');
  document.getElementById('history').scrollIntoView({block:'nearest'});
});
document.getElementById('railImage').title='Bot 机器人';document.getElementById('railImage').onclick=()=>window.toolsCenter.open('bots');
document.getElementById('railMore').title='工具中心 · Skills 与本地插件';document.getElementById('railMore').onclick=()=>window.toolsCenter.open('skills');
document.getElementById('railHistory').title='定时任务';document.getElementById('railHistory').onclick=()=>window.toolsCenter.open('schedules');
document.getElementById('railExport').addEventListener('click',()=>document.getElementById('exportButton').click());
