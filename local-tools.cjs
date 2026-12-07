'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const DEFAULT_PLUGINS = Object.freeze({ files: true, commands: true, storage: true });
const LIMITS = { skills: 50, bots: 30, schedules: 50, results: 100, output: 32768, file: 16 * 1024 * 1024 };
const clone = value => JSON.parse(JSON.stringify(value));
function object(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('配置格式不正确。'); }
function text(value, label, max, required = true) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw Error(`${label}不能为空，且不能超过 ${max} 个字符。`);
  return value;
}
function id(value) { if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw Error('配置 ID 无效。'); return value; }
function iso(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) throw Error('日期格式无效。');
  return new Date(value).toISOString();
}
function skillFields(value) {
  object(value);
  return { name: text(value.name, 'Skill 名称', 100).trim(), description: text(value.description ?? '', '描述', 1000, false), instructions: text(value.instructions, 'Skill 指令', 65536) };
}
function botFields(value, skills) {
  object(value);
  const skillIds = value.skillIds ?? [];
  if (!Array.isArray(skillIds) || skillIds.length > 20 || new Set(skillIds).size !== skillIds.length || skillIds.some(key => !skills.some(skill => skill.id === key))) throw Error('请选择有效的 Skill，每个 Bot 最多关联 20 个。');
  const instructions = text(value.instructions ?? '', 'Bot 指令', 65536, false);
  if (!instructions.trim() && !skillIds.length) throw Error('请填写 Bot 指令或选择至少一个 Skill。');
  return { name: text(value.name, 'Bot 名称', 100).trim(), description: text(value.description ?? '', '描述', 1000, false), instructions, skillIds: [...skillIds] };
}
function scheduleFields(value, bots, skills = []) {
  object(value);
  if (!['reminder', 'chat'].includes(value.kind)) throw Error('任务类型只能是提醒或模型任务。');
  if (!['once', 'daily', 'interval'].includes(value.schedule)) throw Error('请选择有效的执行周期。');
  const skillIds = value.skillIds ?? [];
  if (!Array.isArray(skillIds) || skillIds.length > 20 || skillIds.some(key => !skills.some(skill => skill.id === key))) throw Error('请选择有效的任务 Skill。');
  const botId = value.botId || '';
  if (botId && !bots.some(bot => bot.id === botId)) throw Error('所选 Bot 不存在。');
  if (value.enabled !== undefined && typeof value.enabled !== 'boolean') throw Error('启用状态无效。');
  const channels=value.channels??['windows'];
  if(!Array.isArray(channels)||!channels.length||channels.some(c=>!['windows','webhook','app'].includes(c)))throw Error('请选择有效的通知渠道。');
  let at = '', minutes = null;
  if (value.schedule === 'once') at = iso(value.at);
  if (value.schedule === 'daily') {
    if (typeof value.at !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.at)) throw Error('每日执行时间应为 HH:mm。');
    at = value.at;
  }
  if (value.schedule === 'interval') {
    minutes = Number(value.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) throw Error('执行间隔应为 1 至 10080 分钟的整数。');
  }
  return { name: text(value.name, '任务名称', 100).trim(), kind: value.kind, prompt: text(value.prompt, '任务内容', 20000), botId, channels:[...new Set(channels)], skillIds: [...new Set(skillIds)],
    schedule: value.schedule, at, minutes, enabled: value.enabled !== false };
}
function nextTime(schedule, timestamp) {
  if (schedule.schedule === 'once') return schedule.at;
  if (schedule.schedule === 'interval') return new Date(timestamp + schedule.minutes * 60000).toISOString();
  const date = new Date(timestamp), [hours, minutes] = schedule.at.split(':').map(Number);
  date.setHours(hours, minutes, 0, 0);
  if (date.getTime() <= timestamp) date.setDate(date.getDate() + 1);
  return date.toISOString();
}

function createService({ file, complete, deliver, notify = () => {}, onChange = () => {}, now = Date.now } = {}) {
  if (typeof file !== 'string' || !file) throw Error('本地工具配置路径无效。');
  const filePath = path.resolve(file);
  const clock = () => { const value = Number(now()); if (!Number.isFinite(value)) throw Error('系统时间无效。'); return value; };
  const dateNow = () => new Date(clock()).toISOString();
  let state = { version: 1, skills: [], bots: [], schedules: [], plugins: { ...DEFAULT_PLUGINS }, results: [] };
  const active = new Map();
  let timer = null, stopped = false;
  function snapshot() { return clone(state); }
  function sendNotification(value) { try { Promise.resolve(notify(value)).catch(() => {}); } catch {} }
  function publish() {
    const data = JSON.stringify(state, null, 2);
    if (Buffer.byteLength(data) > LIMITS.file) throw Error('本地工具配置过大，请清理旧结果或减少指令内容。');
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    try { fs.writeFileSync(temporary, data, { encoding: 'utf8', mode: 0o600 }); fs.renameSync(temporary, filePath); }
    catch (error) { try { fs.unlinkSync(temporary); } catch {} throw Error(`无法保存本地工具配置：${error.message}`); }
    try { Promise.resolve(onChange(snapshot())).catch(() => {}); } catch {}
  }
  function mutate(change) {
    const previous = clone(state);
    try { const result = change(); publish(); return clone(result); }
    catch (error) { state = previous; throw error; }
  }
  if (fs.existsSync(filePath)) {
    try {
      if (fs.statSync(filePath).size > LIMITS.file) throw Error('文件过大');
      const saved = JSON.parse(fs.readFileSync(filePath, 'utf8')); object(saved);
      if (saved.version !== 1) throw Error('版本不受支持');
      for (const key of ['skills', 'bots', 'schedules', 'results']) {
        if (!Array.isArray(saved[key]) || saved[key].length > LIMITS[key]) throw Error(`${key} 数量无效`);
        if (new Set(saved[key].map(item => id(item?.id))).size !== saved[key].length) throw Error(`${key} 存在重复 ID`);
      }
      state.skills = saved.skills.map(item => ({ id: id(item.id), ...skillFields(item), updatedAt: iso(item.updatedAt) }));
      state.bots = saved.bots.map(item => ({ id: id(item.id), ...botFields(item, state.skills), updatedAt: iso(item.updatedAt) }));
      state.schedules = saved.schedules.map(item => {
        const result = { id: id(item.id), ...scheduleFields(item, state.bots, state.skills), nextRun: item.nextRun === null ? null : iso(item.nextRun), lastRun: item.lastRun === null ? null : iso(item.lastRun), updatedAt: iso(item.updatedAt) };
        if (result.enabled !== !!result.nextRun) throw Error('定时任务的下一次执行时间无效');
        return result;
      });
      object(saved.plugins);
      for (const key of Object.keys(DEFAULT_PLUGINS)) {
        if (typeof saved.plugins[key] !== 'boolean') throw Error('插件启用状态无效');
        state.plugins[key] = saved.plugins[key];
      }
      state.results = saved.results.map(item => {
        if (!['running', 'success', 'error', 'cancelled', 'interrupted'].includes(item.status) || !['reminder', 'chat'].includes(item.kind)) throw Error('任务结果状态无效');
        return { id: id(item.id), scheduleId: id(item.scheduleId), name: text(item.name, '任务名称', 100), kind: item.kind, startedAt: iso(item.startedAt), finishedAt: item.finishedAt === null ? null : iso(item.finishedAt), status: item.status,
          delivery: Array.isArray(item.delivery)?item.delivery:[], output: text(item.output, '结果', LIMITS.output, false), error: text(item.error, '错误', 2000, false) };
      });
    } catch (error) { throw Error(`本地工具配置无法读取，请备份并检查文件 ${filePath}。原因：${error.message}`); }
    let recovered = false;
    for (const result of state.results) if (result.status === 'running') {
      result.status = 'interrupted'; result.finishedAt = dateNow(); result.error = '上次运行因客户端关闭而中断，未自动重复执行。'; recovered = true;
    }
    if (recovered) publish();
  }
  function upsert(kind, input, fields) {
    const existing = input.id ? state[kind].find(item => item.id === id(input.id)) : null;
    if (input.id && !existing) throw Error('该配置已不存在，请刷新后重试。');
    if (!existing && state[kind].length >= LIMITS[kind]) throw Error(`最多可保存 ${LIMITS[kind]} 项配置。`);
    return mutate(() => {
      const value = { id: existing?.id || randomUUID(), ...fields, updatedAt: dateNow() };
      const index = state[kind].findIndex(item => item.id === value.id);
      if (index >= 0) state[kind][index] = value; else state[kind].push(value);
      return value;
    });
  }
  function saveSkill(input) { return upsert('skills', input, skillFields(input)); }
  function saveBot(input) { return upsert('bots', input, botFields(input, state.skills)); }
  function saveSchedule(input) {
    const fields = scheduleFields(input, state.bots, state.skills), existing = input.id ? state.schedules.find(item => item.id === input.id) : null;
    const samePlan = existing && existing.enabled && fields.enabled && ['schedule', 'at', 'minutes'].every(key => existing[key] === fields[key]);
    const nextRun = fields.enabled ? (samePlan ? existing.nextRun : nextTime(fields, clock())) : null;
    if (fields.enabled && fields.schedule === 'once' && !samePlan && Date.parse(nextRun) <= clock()) throw Error('单次任务请选择未来的执行时间。');
    return upsert('schedules', input, { ...fields, nextRun, lastRun: existing?.lastRun || null });
  }
  function remove(kind, key) {
    kind = ({ skill: 'skills', bot: 'bots', schedule: 'schedules', result: 'results' })[kind] || kind;
    if (!['skills', 'bots', 'schedules', 'results'].includes(kind)) throw Error('配置类型无效。');
    id(key);
    if (kind === 'skills' && (state.bots.some(bot => bot.skillIds.includes(key)) || state.schedules.some(task => task.skillIds.includes(key)))) throw Error('此 Skill 仍被 Bot 或定时任务使用，请先解除关联。');
    if (kind === 'bots' && state.schedules.some(task => task.botId === key)) throw Error('此 Bot 仍被定时任务使用，请先修改任务的 Bot。');
    if (kind === 'schedules' && active.has(key)) throw Error('任务正在运行，请等待完成或先停止任务。');
    if (kind === 'results' && state.results.some(result => result.id === key && result.status === 'running')) throw Error('运行中的结果不能删除。');
    return mutate(() => { const before = state[kind].length; state[kind] = state[kind].filter(item => item.id !== key); return state[kind].length !== before; });
  }
  function setPlugin(value) {
    object(value);
    if (!Object.hasOwn(DEFAULT_PLUGINS, value.id) || typeof value.enabled !== 'boolean') throw Error('插件配置无效。');
    return mutate(() => { state.plugins[value.id] = value.enabled; return state.plugins; });
  }
  function instructionsForBot(key) {
    if (!key) return '';
    const bot = state.bots.find(item => item.id === key);
    if (!bot) throw Error('Bot 已被删除，请重新选择。');
    return [bot.instructions, ...bot.skillIds.map(skillId => {
      const skill = state.skills.find(item => item.id === skillId);
      return skill ? `Skill：${skill.name}\n${skill.instructions}` : '';
    })].filter(Boolean).join('\n\n');
  }
  function trimResults() {
    while (state.results.length > LIMITS.results) {
      const index = state.results.findLastIndex(result => result.status !== 'running');
      if (index < 0) throw Error('正在运行的任务过多。');
      state.results.splice(index, 1);
    }
  }
  async function execute(key, automatic) {
    if (stopped) throw Error('客户端正在关闭，不能开始新任务。');
    const task = state.schedules.find(item => item.id === key);
    if (!task) throw Error('定时任务不存在。');
    if (active.has(key)) throw Error('此任务正在运行，请等待本次完成。');
    if (active.size >= 4) throw Error('最多同时运行 4 个定时任务，请稍后重试。');
    const frozen = clone(task), instructions = task.kind === 'chat' ? [instructionsForBot(task.botId), ...task.skillIds.map(key => {const skill=state.skills.find(item=>item.id===key);return `Skill：${skill.name}\n${skill.instructions}`;})].filter(Boolean).join('\n\n') : '';
    if(instructions.length>128000)throw Error('任务指令过长，请减少关联的 Skill。');
    const startedAt = dateNow(), resultId = randomUUID(), controller = new AbortController();
    // Claim the task before publishing its running status: subscribers may react immediately.
    active.set(key, { controller });
    try {
      mutate(() => {
        task.lastRun = startedAt;
        if (automatic) {
          if (task.schedule === 'once') { task.enabled = false; task.nextRun = null; }
          else task.nextRun = nextTime(task, clock());
        }
        state.results.unshift({ id: resultId, scheduleId: key, name: task.name, kind: task.kind, startedAt, finishedAt: null, status: 'running', output: '', error: '' });
        trimResults(); return true;
      });
    } catch (error) { active.delete(key); throw error; }
    let rejectAbort, completedResult;
    try {
      if (controller.signal.aborted) throw Error('任务已停止。');
      let output;
      if (frozen.kind === 'reminder') output = frozen.prompt;
      else {
        if (typeof complete !== 'function') throw Error('模型接口尚未连接。');
        const aborted = new Promise((resolve, reject) => {
          rejectAbort = () => reject(Error('任务已停止。'));
          controller.signal.addEventListener('abort', rejectAbort, { once: true });
        });
        output = await Promise.race([Promise.resolve().then(() => {
          if (controller.signal.aborted) throw Error('任务已停止。');
          return complete({ prompt: frozen.prompt, instructions, signal: controller.signal });
        }), aborted]);
      }
      if (controller.signal.aborted) throw Error('任务已停止。');
      if (typeof output !== 'string' || !output.trim()) throw Error('模型没有返回文本结果。');
      mutate(()=>{const item=state.results.find(item=>item.id===resultId);item.output=output.slice(0,LIMITS.output);return true;});
      const delivery=[];
      for(const channel of frozen.channels){
        if(controller.signal.aborted)throw Error('任务已停止。');
        if(channel==='windows')continue;
        try{if(!deliver)throw Error('飞书发送尚未配置');await deliver(channel,frozen.name+'\n'+output,controller.signal);delivery.push({channel,status:'sent'});}
        catch(error){delivery.push({channel,status:'error',error:String(error.message).slice(0,300)});}
      }
      completedResult = mutate(() => {
        const result = state.results.find(item => item.id === resultId);
        result.delivery=delivery;
        result.status = 'success'; result.finishedAt = dateNow(); result.output = output.length > LIMITS.output ? output.slice(0, LIMITS.output - 18) + '\n[结果过长，已截断]' : output;
        return result;
      });
      if(frozen.channels.includes('windows')||delivery.some(item=>item.status==='error'))sendNotification({ title: frozen.name, body: delivery.some(item=>item.status==='error') ? '内容已生成，但飞书投递失败，请查看运行记录。' : frozen.kind === 'reminder' ? frozen.prompt.slice(0,240) : '模型任务已完成，可在工具中心查看结果。', scheduleId: key, resultId, status: 'success' });
    } catch (error) {
      completedResult = mutate(() => {
        const result = state.results.find(item => item.id === resultId);
        result.status = controller.signal.aborted ? 'cancelled' : 'error'; result.finishedAt = dateNow(); result.error = String(error.message || error).slice(0,2000); return result;
      });
      if (!stopped && controller.signal.reason !== 'stopped') sendNotification({ title: frozen.name, body: String(error.message || error).slice(0,240), scheduleId: key, resultId, status: 'error' });
    } finally {
      if (rejectAbort) controller.signal.removeEventListener('abort', rejectAbort);
      active.delete(key);
      const currentTask = state.schedules.find(item => item.id === key);
      // Skip repetitions missed while the same task was running, rather than running a backlog.
      if (currentTask?.enabled && currentTask.schedule !== 'once' && Date.parse(currentTask.nextRun) <= clock()) mutate(() => { currentTask.nextRun = nextTime(currentTask, clock()); return true; });
    }
    // A completion subscriber may already have deleted or pruned the saved result.
    return completedResult;
  }
  async function tick() {
    if (stopped) return [];
    const due = state.schedules.filter(task => task.enabled && task.nextRun && Date.parse(task.nextRun) <= clock() && !active.has(task.id));
    const results = [];
    for (const task of due) {
      if (active.size >= 4) break;
      results.push(execute(task.id, true));
    }
    return Promise.all(results);
  }
  function start() {
    if (timer) return;
    stopped = false;
    const runDue = () => { tick().catch(error => sendNotification({ title: '定时任务运行失败', body: error.message, status: 'error' })); };
    timer = setInterval(runDue, 1000); timer.unref?.(); runDue();
  }
  function stop() {
    stopped = true; if (timer) clearInterval(timer); timer = null;
    for (const { controller } of active.values()) controller.abort('closed');
  }
  function cancelSchedule(key) { const run = active.get(key); if (!run) return false; run.controller.abort('stopped'); return true; }
  return { snapshot, saveSkill, saveBot, saveSchedule, remove, setPlugin, instructionsForBot, runSchedule: key => execute(id(key), false), tick, start, stop, cancelSchedule };
}

module.exports = { createService, DEFAULT_PLUGINS };
