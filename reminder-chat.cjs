'use strict';
const core=require('./core.cjs');
const schema={type:'object',properties:{action:{type:'string',enum:['create','list','cancel']},name:{type:'string'},prompt:{type:'string'},schedule:{type:'string',enum:['once','daily','interval']},at:{type:'string',description:'单次 ISO 日期必须含时区；每日 HH:mm'},minutes:{type:'integer'},id:{type:'string'}},required:['action'],additionalProperties:false};
async function complete(config,history,emit,signal,service,request=core.request){
 const messages=[{role:'system',content:[config.systemPrompt,'你能通过 manage_reminder 创建、查询、取消本机 Windows 提醒。当前本机时间：'+new Date().toString()+'. 必须根据用户明确要求和对话上下文操作；缺少内容或时间先询问。不得声称没有提醒工具，也不得在工具执行前声称成功。工具只处理 Windows 通知，不处理飞书发送。提醒由 Windows 任务计划程序执行。'].filter(Boolean).join('\n')},...history];
 const res=await request(config,'/chat/completions',{model:config.model,messages,stream:false,tools:[{type:'function',function:{name:'manage_reminder',description:'管理本机 Windows 定时提醒',parameters:schema}}],tool_choice:'auto'},signal);
 let raw='';for await(const chunk of res){raw+=chunk;if(raw.length>4000000){res.destroy();throw Error('提醒响应过大');}}
 const message=JSON.parse(raw).choices?.[0]?.message;if(!message)throw Error('提醒接口没有返回有效消息');
 if(!message.tool_calls?.length){emit('尚未创建系统提醒：模型没有返回创建指令。请完整输入：提醒我在 2026年12月18日9点打电话。也请确认接口支持工具调用。');return;}
 if(message.tool_calls.length!==1)throw Error('请一次管理一个提醒，避免重复创建。');
 const call=message.tool_calls[0];if(call.function?.name!=='manage_reminder')throw Error('不支持的提醒工具');
 const args=JSON.parse(call.function.arguments);if(signal?.aborted)throw Error('已停止');
 if(args.action==='list'){const items=(await service.snapshot()).schedules.filter(s=>s.kind==='reminder');emit(items.length?items.map(s=>`${s.name}｜${s.enabled?s.nextRun:'已暂停'}｜ID: ${s.id}`).join('\n'):'暂无提醒。');return;}
 if(args.action==='cancel'){const item=(await service.snapshot()).schedules.find(s=>s.id===args.id&&s.kind==='reminder');if(!item)throw Error('没有找到该提醒，请先查询提醒列表。');await service.saveSchedule({...item,enabled:false});emit('已取消提醒：'+item.name);return;}
 if(args.action!=='create')throw Error('提醒操作无效');
 if(args.schedule==='once'&&(!/(Z|[+-]\d{2}:\d{2})$/.test(args.at||'')||!Number.isFinite(Date.parse(args.at))||Date.parse(args.at)<=Date.now()))throw Error('提醒时间必须是包含时区的未来时间，请重新指定。');
 const saved=await service.saveSchedule({name:args.name,prompt:args.prompt,kind:'reminder',schedule:args.schedule,at:args.at,minutes:args.minutes,channels:['windows'],enabled:true,skillIds:[],botId:''});
 emit(`已创建 Windows 提醒：${saved.name}\n内容：${saved.prompt}\n下次提醒：${new Date(saved.nextRun).toLocaleString()}\n已核验 Windows 系统任务：${saved.id}。可在 Windows 任务计划程序查看，或在聊天中查询和取消提醒。关闭应用也能触发；需要用户已登录，关机期间不能弹出通知。`);
}
function relevant(messages){return messages.some(m=>/提醒|闹钟|定时通知/.test(typeof m.content==='string'?m.content:''));}
module.exports={complete,relevant};
