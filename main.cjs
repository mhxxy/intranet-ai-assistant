const {app,BrowserWindow,ipcMain,safeStorage,dialog,clipboard,session}=require('electron');
const fs=require('node:fs'),path=require('node:path');const core=require('./core.cjs');
// Keep the existing user-data folder when changing the visible product name.
const userDataPath=path.join(app.getPath('appData'),'内网助手');
fs.mkdirSync(userDataPath,{recursive:true});
app.setName('NextChat');app.setPath('userData',userDataPath);app.commandLine.appendSwitch('disable-background-networking');app.commandLine.appendSwitch('disable-component-update');app.commandLine.appendSwitch('disable-domain-reliability');
if(process.env.INTRANET_TEST_DATA)app.setPath('userData',process.env.INTRANET_TEST_DATA);
let win,settings={},active=null;const configFile=()=>path.join(app.getPath('userData'),'connection.json');
const logFile=()=>path.join(app.getPath('userData'),'diagnostics.log');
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
 handle('window:action',action=>{if(action==='minimize')win.minimize();if(action==='maximize')win.isMaximized()?win.unmaximize():win.maximize();if(action==='closeWindow')win.close();});
 handle('voice:transcribe',data=>require('./speech.cjs').transcribe(data));
 handle('diagnostics:report',data=>{if(!data||!['voice:record','ui'].includes(data.operation)||typeof data.message!=='string')throw Error('日志内容无效。');logError(data.operation,data.message.slice(0,500));return true;});
 handle('diagnostics:export',async()=>{if(!fs.existsSync(logFile()))return false;const r=await dialog.showSaveDialog(win,{defaultPath:'NextChat-报错日志.txt',filters:[{name:'文本日志',extensions:['txt']}]});if(r.canceled)return false;fs.copyFileSync(logFile(),r.filePath);return true;});
 handle('config:get',()=>publicConfig());
 handle('config:save',data=>{validate(data);const c=resolved(data);if(!c.model.trim())throw Error('请填写或选择模型名称。');if(c.apiKey&&!safeStorage.isEncryptionAvailable())throw Error('Windows 加密服务不可用，未保存 API Key。');settings={apiBase:c.apiBase,model:c.model.trim(),encryptedKey:c.apiKey?safeStorage.encryptString(c.apiKey).toString('base64'):'',systemPrompt:String(c.systemPrompt||'').slice(0,20000),stream:c.stream!==false,theme:c.theme==='dark'?'dark':'light'};fs.mkdirSync(path.dirname(configFile()),{recursive:true});const tmp=configFile()+'.tmp';fs.writeFileSync(tmp,JSON.stringify(settings,null,2));fs.renameSync(tmp,configFile());return publicConfig();});
 handle('models:list',async data=>{validate(data);const c=resolved(data),ac=new AbortController(),timer=setTimeout(()=>ac.abort(),15000);try{const r=await core.request(c,'/models',null,ac.signal);let body='';for await(const part of r){body+=part;if(body.length>2000000){r.destroy();throw Error('模型列表过大。');}}const d=JSON.parse(body);if(!Array.isArray(d.data))throw Error('该接口没有返回 OpenAI 标准模型列表。请手动填写管理员提供的模型 ID；这不代表聊天接口不可用。');return d.data.map(x=>x.id).filter(x=>typeof x==='string').slice(0,500);}finally{clearTimeout(timer);}});
 handle('connection:test',async data=>{validate(data);const c=resolved(data);if(!c.model)throw Error('请先填写模型名称。');const ac=new AbortController(),timer=setTimeout(()=>ac.abort(),45000);let text='';try{await core.complete(c,[{role:'user',content:'请只回答：连接成功'}],t=>text+=t,ac.signal);if(!text)throw Error('已连接，但模型没有返回正文。');return '连接成功，已收到模型回复。';}finally{clearTimeout(timer);}});
 handle('chat:start',async data=>{if(active)throw Error('请先停止当前生成。');if(!Array.isArray(data.messages)||!data.messages.length||data.messages.length>200||JSON.stringify(data.messages).length>1000000||data.messages.some(m=>!['user','assistant'].includes(m.role)||typeof m.content!=='string'))throw Error('对话过长或格式不正确，请新建对话。');const c=resolved({});if(!c.model)throw Error('请先配置模型。');const id=String(data.id),ac=new AbortController();active={id,ac};const timer=setTimeout(()=>ac.abort('timeout'),180000);(async()=>{let length=0;try{await core.complete(c,data.messages,t=>{length+=t.length;if(!win.isDestroyed())win.webContents.send('chat:event',{id,type:'token',text:t});},ac.signal);if(!length)throw Error('模型没有返回正文。');if(!win.isDestroyed())win.webContents.send('chat:event',{id,type:'done'});}catch(e){if(ac.signal.reason==='stopped'){if(!win.isDestroyed())win.webContents.send('chat:event',{id,type:'done'});}else{logError('chat:start',e);if(!win.isDestroyed())win.webContents.send('chat:event',{id,type:'error',error:ac.signal.reason==='timeout'?'请求超过 180 秒。':e.message});}}finally{clearTimeout(timer);if(active?.id===id)active=null;}})();return {id};});
 handle('chat:stop',()=>{active?.ac.abort('stopped');});
 handle('clipboard:write',text=>clipboard.writeText(String(text).slice(0,2000000)));
 handle('history:export',async data=>{const r=await dialog.showSaveDialog(win,{defaultPath:(String(data.title||'对话').replace(/[\\/:*?"<>|]/g,'_'))+'.md',filters:[{name:'Markdown 文档',extensions:['md']}]});if(!r.canceled){fs.writeFileSync(r.filePath,String(data.text),'utf8');return true;}return false;});
 handle('confirm',async message=>(await dialog.showMessageBox(win,{type:'question',message:String(message),buttons:['取消','确定'],defaultId:0,cancelId:0})).response===1);
 win.loadFile(path.join(__dirname,'ui','index.html'));
 win.on('closed',()=>active?.ac.abort());
});
app.on('window-all-closed',()=>app.quit());
