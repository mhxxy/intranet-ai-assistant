'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),{execFile}=require('child_process');
const quote=s=>"'"+String(s).replace(/'/g,"''")+"'";
function run(script){return new Promise((resolve,reject)=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from("$ErrorActionPreference='Stop';"+script,'utf16le').toString('base64')],{windowsHide:true,timeout:30000,maxBuffer:1000000},(e,out,err)=>e?reject(Error('Windows 计划任务操作失败：'+err)):resolve(out)));}
function create(root){
fs.mkdirSync(root,{recursive:true});const file=path.join(root,'tasks.json');const load=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):[];const persist=items=>{fs.writeFileSync(file+'.tmp',JSON.stringify(items));fs.renameSync(file+'.tmp',file);};
return {snapshot:()=>({schedules:load()}),async saveSchedule(value){
const items=load();if(value.id){if(!/^NextChat-Reminder-[a-f0-9-]+$/.test(value.id)||!items.some(i=>i.id===value.id))throw Error('提醒不存在');await run(`Unregister-ScheduledTask -TaskName ${quote(value.id)} -Confirm:$false`);const item=items.find(i=>i.id===value.id);item.enabled=false;item.nextRun=null;persist(items);return item;}
if(typeof value.prompt!=='string'||!value.prompt.trim()||value.prompt.length>2000||typeof value.name!=='string'||!value.name.trim())throw Error('请提供提醒标题和内容');
let trigger,nextRun;if(value.schedule==='once'){const date=new Date(value.at);if(!Number.isFinite(+date)||+date<=Date.now())throw Error('请选择未来时间');nextRun=date.toISOString();trigger=`New-ScheduledTaskTrigger -Once -At ([datetime]::Parse(${quote(nextRun)}).ToLocalTime())`;}
else if(value.schedule==='daily'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(value.at)){trigger=`New-ScheduledTaskTrigger -Daily -At ${quote(value.at)}`;}
else if(value.schedule==='interval'&&Number.isInteger(value.minutes)&&value.minutes>=1&&value.minutes<=10080){trigger=`New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(${value.minutes}) -RepetitionInterval (New-TimeSpan -Minutes ${value.minutes})`;}
else throw Error('提醒周期无效');
const id='NextChat-Reminder-'+crypto.randomUUID(),scriptFile=path.join(root,id+'.ps1');
const notification=`[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime] > $null\n[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime] > $null\n$x=New-Object Windows.Data.Xml.Dom.XmlDocument\n$x.LoadXml('<toast><visual><binding template="ToastGeneric"><text></text><text></text></binding></visual></toast>')\n$x.GetElementsByTagName('text').Item(0).InnerText=${quote(value.name)}\n$x.GetElementsByTagName('text').Item(1).InnerText=${quote(value.prompt)}\n$n=[Windows.UI.Notifications.ToastNotification]::new($x)\n[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Microsoft.Windows.PowerShell').Show($n)`;
fs.writeFileSync(scriptFile,'\ufeff'+notification,'utf8');
await run(`$a=New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ${quote('-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "'+scriptFile+'"')};$t=${trigger};$p=New-ScheduledTaskPrincipal -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited;$s=New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries;Register-ScheduledTask -TaskName ${quote(id)} -Action $a -Trigger $t -Principal $p -Settings $s | Out-Null;Get-ScheduledTask -TaskName ${quote(id)} | Out-Null`);
const info=await run(`(Get-ScheduledTaskInfo -TaskName ${quote(id)}).NextRunTime.ToString('o')`);nextRun=info.trim();const saved={...value,id,nextRun,enabled:true};items.push(saved);persist(items);return saved;
}};}
module.exports={create};
