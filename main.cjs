const {app,BrowserWindow,Menu,ipcMain,safeStorage,dialog,clipboard,session,shell}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');const {pathToFileURL}=require('node:url');const core=require('./core.cjs'),agent=require('./agent.cjs'),remote=require('./remote.cjs');
const {spawn}=require('node:child_process');
// Keep the existing user-data folder when changing the visible product name.
const userDataPath=path.join(app.getPath('appData'),'内网助手');
fs.mkdirSync(userDataPath,{recursive:true});
app.setName('NextChat');app.setPath('userData',userDataPath);app.commandLine.appendSwitch('disable-background-networking');app.commandLine.appendSwitch('disable-component-update');app.commandLine.appendSwitch('disable-domain-reliability');
if(process.env.INTRANET_TEST_DATA)app.setPath('userData',process.env.INTRANET_TEST_DATA);
const localComputer=()=>({kind:'computer',display:'本机电脑',root:fs.existsSync('C:\\')?'C:\\':path.parse(os.homedir()).root,tempDir:os.tmpdir()});
let win,settings={},agentRoot=localComputer(),remoteSession=null;const activeRuns=new Map();const configFile=()=>path.join(app.getPath('userData'),'connection.json');
function hasAgentRun(){return [...activeRuns.values()].some(run=>run.kind==='agent');}
function startRun(id,kind){
 if(typeof id!=='string'||!id||id.length>100)throw Error('任务 ID 无效。');
 if(activeRuns.has(id))throw Error('任务已在运行。');
 if(activeRuns.size>=4)throw Error('同时最多运行 4 个任务，请等待其中一个完成。');
 const ac=new AbortController();activeRuns.set(id,{kind,ac});return ac;
}
let approvalQueue=Promise.resolve();
const pendingApprovals=new Map();
async function confirmAgentOperation(ac,taskId,title,detail){
 let release;const turn=new Promise(resolve=>{release=resolve;});
 const previous=approvalQueue;approvalQueue=turn;await previous;
 try{
  if(ac.signal.aborted)return false;
  const id=crypto.randomUUID();
  return await new Promise(resolve=>{
   const finish=allowed=>{if(!pendingApprovals.has(id))return;pendingApprovals.delete(id);ac.signal.removeEventListener('abort',abort);resolve(allowed===true&&!ac.signal.aborted);};
   const abort=()=>finish(false);
   pendingApprovals.set(id,finish);ac.signal.addEventListener('abort',abort,{once:true});
   if(ac.signal.aborted||win.isDestroyed()){finish(false);return;}
   win.webContents.send('agent:approval',{id,taskId,title,detail});
  });
 }finally{release();}
}
const logFile=()=>path.join(app.getPath('userData'),'diagnostics.log');
const hostsFile=()=>path.join(app.getPath('userData'),'ssh-known-hosts.json');
function workspaceState(){if(remoteSession)return {kind:'remote',display:remoteSession.display,os:remoteSession.profile.os,host:remoteSession.profile.host,root:remoteSession.profile.root};return agentRoot?.kind==='computer'?{kind:'computer',display:'本机电脑',root:agentRoot.root}:agentRoot?{kind:'local',display:agentRoot,root:agentRoot}:null;}
function sendWorkspace(){if(win&&!win.isDestroyed())win.webContents.send('workspace:event',workspaceState());}
function openInEditor(file){
 const locations=[
  process.env.LOCALAPPDATA&&path.join(process.env.LOCALAPPDATA,'Programs','Microsoft VS Code','Code.exe'),
  process.env.ProgramFiles&&path.join(process.env.ProgramFiles,'Microsoft VS Code','Code.exe'),
  process.env['ProgramFiles(x86)']&&path.join(process.env['ProgramFiles(x86)'],'Microsoft VS Code','Code.exe'),
 ].filter(Boolean);
 const editor=locations.find(location=>fs.existsSync(location))||'notepad.exe';
 return new Promise((resolve,reject)=>{
  const child=spawn(editor,[file],{detached:true,stdio:'ignore',windowsHide:false});
  child.once('error',reject);
  child.once('spawn',()=>{child.unref();resolve(true);});
 });
}
async function verifyHost(profile,fingerprint){
 const id=`${profile.host}:${profile.port}`;let known={};try{known=JSON.parse(fs.readFileSync(hostsFile(),'utf8'));}catch(error){if(error.code!=='ENOENT')throw Error('已保存的 SSH 主机指纹无法读取，请检查本机文件。');}
 if(known[id]){if(known[id]!==fingerprint){await dialog.showMessageBox(win,{type:'error',title:'SSH 主机指纹变更',message:`${id} 的主机指纹与首次连接时不同。连接已拒绝。`,detail:'请先向管理员核对服务器身份。',buttons:['确定']});return false;}return true;}
 const result=await dialog.showMessageBox(win,{type:'warning',title:'确认远程主机身份',message:`首次连接 ${id}`,detail:`服务器 SHA-256 主机指纹：\n${fingerprint}\n\n请向管理员核对后，再决定是否信任此主机。`,buttons:['取消','已核对，信任并连接'],defaultId:0,cancelId:0,noLink:true});
 if(result.response!==1)return false;known[id]=fingerprint;const tmp=hostsFile()+'.tmp';fs.writeFileSync(tmp,JSON.stringify(known,null,2),'utf8');fs.renameSync(tmp,hostsFile());return true;
}
function logError(scope,error){try{const message=String(error?.diagnostic||error?.message||error).replace(/Bearer\s+\S+/gi,'Bearer [已隐藏]').replace(/sk-[A-Za-z0-9_-]{12,}/gi,'[已隐藏的 Key]').replace(/https?:\/\/\S+/gi,'[地址已隐藏]').replace(/[\r\n]+/g,' ').slice(0,500);const file=logFile();fs.mkdirSync(path.dirname(file),{recursive:true});if(fs.existsSync(file)&&fs.statSync(file).size>1048576){const old=file+'.1';if(fs.existsSync(old))fs.unlinkSync(old);fs.renameSync(file,old);}fs.appendFileSync(file,JSON.stringify({time:new Date().toISOString(),operation:scope,message})+'\n','utf8');}catch{}}
function read(){if(!fs.existsSync(configFile()))return;settings=JSON.parse(fs.readFileSync(configFile(),'utf8'));}
function key(){if(!settings.encryptedKey)return '';try{return safeStorage.decryptString(Buffer.from(settings.encryptedKey,'base64'));}catch{throw Error('无法解密已保存的 Key，请在设置中重新填写并保存。');}}
function resolved(data){const value={...settings,...data};value.apiBase=core.normalize(value.apiBase);value.apiKey=data?.clearKey?'':String(data?.apiKey||key()).trim();delete value.encryptedKey;delete value.clearKey;return value;}
function publicConfig(){return {apiBase:settings.apiBase||'',model:settings.model||'',hasKey:!!settings.encryptedKey,systemPrompt:settings.systemPrompt||'你是企业内部 AI 助手，请用中文清晰准确地回答。',stream:settings.stream!==false,theme:settings.theme||'light'};}
function validate(data){if(!data||typeof data!=='object')throw Error('设置格式不正确。');if(String(data.apiKey||'').length>16384||String(data.model||'').length>500)throw Error('输入内容过长。');}
function handle(name,fn){ipcMain.handle(name,async(e,...args)=>{if(e.sender!==win.webContents||!e.senderFrame.url.startsWith('file://'))throw Error('不允许的调用');try{return {ok:true,data:await fn(...args)};}catch(err){logError(name,err);return {ok:false,error:err.message};}});}
app.whenReady().then(()=>{
 try{read();}catch{dialog.showErrorBox('无法读取设置','本地设置文件无法读取，请在设置中重新配置。');settings={};}
 session.defaultSession.webRequest.onBeforeRequest((details,cb)=>cb({cancel:!details.url.startsWith('file://')&&!details.url.startsWith('devtools://')}));
 session.defaultSession.setPermissionCheckHandler((wc,permission)=>wc===win?.webContents&&permission==='media');
 session.defaultSession.setPermissionRequestHandler((wc,permission,cb,details)=>cb(wc===win?.webContents&&permission==='media'&&details.mediaTypes?.every(t=>t==='audio')));
 win=new BrowserWindow({width:1440,height:920,frame:false,minWidth:860,minHeight:620,title:'NextChat',backgroundColor:'#ffffff',autoHideMenuBar:true,icon:path.join(__dirname,'app.ico'),webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,spellcheck:false}});
 win.removeMenu();win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',e=>e.preventDefault());
 win.webContents.on('context-menu',(_event,params)=>{
  const selected=!!params.selectionText?.trim(),editable=!!params.isEditable,flags=params.editFlags||{};
  if(!selected&&!editable)return;
  const items=[];
  if(editable)items.push({label:'剪切',role:'cut',enabled:!!flags.canCut});
  items.push({label:'复制',role:'copy',enabled:selected||!!flags.canCopy});
  if(editable)items.push({label:'粘贴',role:'paste',enabled:!!flags.canPaste});
  items.push({type:'separator'},{label:'全选',role:'selectAll',enabled:editable||!!flags.canSelectAll});
  Menu.buildFromTemplate(items).popup({window:win});
 });
 handle('window:action',action=>{if(action==='minimize')win.minimize();if(action==='maximize')win.isMaximized()?win.unmaximize():win.maximize();if(action==='closeWindow')win.close();});
 handle('voice:transcribe',data=>require('./speech.cjs').transcribe(data));
 handle('diagnostics:report',data=>{if(!data||!['voice:record','ui'].includes(data.operation)||typeof data.message!=='string')throw Error('日志内容无效。');logError(data.operation,data.message.slice(0,500));return true;});
 handle('diagnostics:export',async()=>{if(!fs.existsSync(logFile()))return false;const r=await dialog.showSaveDialog(win,{defaultPath:'NextChat-报错日志.txt',filters:[{name:'文本日志',extensions:['txt']}]});if(r.canceled)return false;fs.copyFileSync(logFile(),r.filePath);return true;});
 handle('config:get',()=>publicConfig());
 handle('config:save',data=>{validate(data);const c=resolved(data);if(!c.model.trim())throw Error('请填写或选择模型名称。');if(c.apiKey&&!safeStorage.isEncryptionAvailable())throw Error('Windows 加密服务不可用，未保存 API Key。');settings={apiBase:c.apiBase,model:c.model.trim(),encryptedKey:c.apiKey?safeStorage.encryptString(c.apiKey).toString('base64'):'',systemPrompt:String(c.systemPrompt||'').slice(0,20000),stream:c.stream!==false,theme:c.theme==='dark'?'dark':'light'};fs.mkdirSync(path.dirname(configFile()),{recursive:true});const tmp=configFile()+'.tmp';fs.writeFileSync(tmp,JSON.stringify(settings,null,2));fs.renameSync(tmp,configFile());return publicConfig();});
 handle('models:list',async data=>{validate(data);const c=resolved(data),ac=new AbortController(),timer=setTimeout(()=>ac.abort(),15000);try{const r=await core.request(c,'/models',null,ac.signal);let body='';for await(const part of r){body+=part;if(body.length>2000000){r.destroy();throw Error('模型列表过大。');}}const d=JSON.parse(body);if(!Array.isArray(d.data))throw Error('该接口没有返回 OpenAI 标准模型列表。请手动填写管理员提供的模型 ID；这不代表聊天接口不可用。');return d.data.map(x=>x.id).filter(x=>typeof x==='string').slice(0,500);}finally{clearTimeout(timer);}});
 handle('connection:test',async data=>{validate(data);const c=resolved(data);if(!c.model)throw Error('请先填写模型名称。');if(core.isImageModel(c.model))throw Error('图片模型不能使用文字聊天测试。请点击“保存并开始”，然后在聊天框输入图片描述。');const ac=new AbortController(),timer=setTimeout(()=>ac.abort(),45000);let text='';try{await core.complete(c,[{role:'user',content:'请只回答：连接成功'}],t=>text+=t,ac.signal);if(!text)throw Error('已连接，但模型没有返回正文。');return '连接成功，已收到模型回复。';}finally{clearTimeout(timer);}});
 handle('image:generate',async data=>{
  validate(data);const c=resolved({});
  if(!c.model)throw Error('请先配置模型。');
  if(!core.isImageModel(c.model))throw Error('当前模型不是图片生成模型。');
  const id=data?.id,ac=startRun(id,'image'),timer=setTimeout(()=>ac.abort('timeout'),180000);
  try{
   const result=await core.generateImage(c,String(data?.prompt||''),ac.signal);
   if(ac.signal.reason==='stopped')return {stopped:true};
   if(ac.signal.aborted)throw Error('图片生成超过 180 秒，请稍后重试。');
   const dir=path.join(app.getPath('userData'),'generated-images');fs.mkdirSync(dir,{recursive:true});
   const extension=result.mime==='image/jpeg'?'jpg':result.mime==='image/webp'?'webp':'png';
   const file=path.join(dir,`${Date.now()}-${crypto.randomUUID()}.${extension}`);
   fs.writeFileSync(file,result.bytes);return {src:pathToFileURL(file).href,mime:result.mime};
  }catch(error){
   if(ac.signal.reason==='stopped')return {stopped:true};
   if(ac.signal.reason==='timeout')throw Error('图片生成超过 180 秒，请稍后重试。');
   throw error;
  }finally{clearTimeout(timer);activeRuns.delete(id);}
 });
 handle('chat:start',async data=>{
  if(!data||!Array.isArray(data.messages)||!data.messages.length||data.messages.length>200||JSON.stringify(data.messages).length>1000000||data.messages.some(m=>!['user','assistant'].includes(m.role)||typeof m.content!=='string'))throw Error('对话过长或格式不正确，请新建对话。');
  const c=resolved({});if(!c.model)throw Error('请先配置模型。');
  if(core.isImageModel(c.model))throw Error('图片模型请直接输入图片描述；程序会使用图片生成接口。');
  const id=data.id,ac=startRun(id,'chat'),timer=setTimeout(()=>ac.abort('timeout'),180000);
  (async()=>{
   let length=0;
   try{
    await core.complete(c,data.messages,text=>{length+=text.length;if(!win.isDestroyed())win.webContents.send('chat:event',{id,type:'token',text});},ac.signal);
    if(!length)throw Error('模型没有返回正文。');
    if(!win.isDestroyed())win.webContents.send('chat:event',{id,type:'done'});
   }catch(error){
    if(ac.signal.reason==='stopped'){if(!win.isDestroyed())win.webContents.send('chat:event',{id,type:'done'});}
    else{logError('chat:start',error);if(!win.isDestroyed())win.webContents.send('chat:event',{id,type:'error',error:ac.signal.reason==='timeout'?'请求超过 180 秒。':error.message});}
   }finally{clearTimeout(timer);activeRuns.delete(id);}
  })();return {id};
 }); handle('agent:workspace:get',()=>workspaceState());
 handle('agent:workspace:computer',()=>{if(hasAgentRun())throw Error('任务进行中，暂不能切换工作对象。');remoteSession?.close();remoteSession=null;agentRoot=localComputer();sendWorkspace();return workspaceState();});
 handle('agent:workspace:choose',async()=>{if(hasAgentRun())throw Error('任务进行中，暂不能切换工作空间。');const result=await dialog.showOpenDialog(win,{title:'选择本地项目文件夹',properties:['openDirectory']});if(result.canceled||!result.filePaths?.[0])return workspaceState();const selected=agent.workspace(result.filePaths[0]);remoteSession?.close();remoteSession=null;agentRoot=selected;sendWorkspace();return workspaceState();});
 handle('agent:key:choose',async()=>{const result=await dialog.showOpenDialog(win,{title:'选择 SSH 私钥文件',properties:['openFile']});return result.canceled?'':result.filePaths?.[0]||'';});
 handle('agent:remote:connect',async data=>{if(hasAgentRun())throw Error('任务进行中，暂不能切换工作空间。');const session=await remote.connect(data,verifyHost);remoteSession?.close();remoteSession=session;agentRoot='';session.conn.on('close',()=>{if(remoteSession===session){remoteSession=null;agentRoot=localComputer();sendWorkspace();}});sendWorkspace();return workspaceState();});
 handle('agent:remote:disconnect',()=>{if(hasAgentRun())throw Error('任务进行中，暂不能断开远程工作空间。');remoteSession?.close();remoteSession=null;agentRoot=localComputer();sendWorkspace();return workspaceState();});
 handle('agent:start',async data=>{
  if(!agentRoot&&!remoteSession)throw Error('请先选择本地项目或连接远程工作空间。');
  if(!data||typeof data.id!=='string'||data.id.length>100||!Array.isArray(data.messages)||JSON.stringify(data.messages).length>1000000)throw Error('Agent 请求格式不正确。');
  const c=resolved({});if(!c.model)throw Error('请先配置模型。');
  if(core.isImageModel(c.model))throw Error('Codex 需要文字模型，请在设置中切换模型。');
  const id=data.id,ac=startRun(id,'agent'),session=remoteSession;
  const target=session?{kind:'remote',display:session.display,os:session.profile.os}:agentRoot;
  (async()=>{
   try{
    const text=await agent.runAgent(c,data.messages,target,status=>{
     if(!win.isDestroyed())win.webContents.send('agent:event',typeof status==='string'?{id,type:'status',text:status}:{id,type:'tool',detail:status});
    },(title,detail)=>confirmAgentOperation(ac,id,title,detail),ac.signal,core.request,
    session?(_target,name,args,approve,signal)=>remote.executeTool(session,name,args,approve,signal):undefined);
    if(!win.isDestroyed())win.webContents.send('agent:event',{id,type:'done',text});
   }catch(error){
    logError('agent:start',error);
    if(!win.isDestroyed())win.webContents.send('agent:event',{id,type:'error',error:error.message});
   }finally{activeRuns.delete(id);}
  })();return {id};
 });
 handle('agent:open:file',async data=>{
  if(!data||typeof data.path!=='string'||typeof data.root!=='string')throw Error('文件路径无效。');
  if(remoteSession||!agentRoot)throw Error('远程文件无法直接用本机编辑器打开。');
  const current=agentRoot.kind==='computer'?agentRoot.root:agentRoot;
  if(agent.workspace(current)!==agent.workspace(data.root))throw Error('工作对象已切换，请先切回原项目。');
  const file=agent.resolvePath(agent.workspace(current),data.path);
  if(!fs.statSync(file).isFile())throw Error('目标不是普通文件。');
  return openInEditor(file);
 });
 handle('agent:open:url',async value=>{
  if(typeof value!=='string'||value.length>2048)throw Error('网页地址无效。');
  let url;try{url=new URL(value);}catch{throw Error('网页地址无效。');}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('只能在浏览器打开 HTTP 或 HTTPS 网页。');
  await shell.openExternal(url.toString());return true;
 });
 handle('agent:approval:respond',data=>{
  if(!data||typeof data.id!=='string'||typeof data.allow!=='boolean')throw Error('确认结果无效。');
  const answer=pendingApprovals.get(data.id);if(!answer)return false;
  answer(data.allow);return true;
 });
 handle('chat:stop',id=>{
  if(typeof id==='string')activeRuns.get(id)?.ac.abort('stopped');
  else for(const run of activeRuns.values())run.ac.abort('stopped');
 }); handle('clipboard:write',text=>clipboard.writeText(String(text).slice(0,2000000)));
 handle('history:export',async data=>{const r=await dialog.showSaveDialog(win,{defaultPath:(String(data.title||'对话').replace(/[\\/:*?"<>|]/g,'_'))+'.md',filters:[{name:'Markdown 文档',extensions:['md']}]});if(!r.canceled){fs.writeFileSync(r.filePath,String(data.text),'utf8');return true;}return false;});
 handle('confirm',async message=>(await dialog.showMessageBox(win,{type:'question',message:String(message),buttons:['取消','确定'],defaultId:0,cancelId:0})).response===1);
 win.loadFile(path.join(__dirname,'ui','index.html'));
 win.on('closed',()=>{for(const run of activeRuns.values())run.ac.abort();remoteSession?.close();});
});
app.on('window-all-closed',()=>app.quit());
