'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createService } = require('../local-tools.cjs');

function fixture(t, options = {}) {
  const base = path.resolve(os.tmpdir()), root = fs.mkdtempSync(path.join(base, 'nextchat-tools-test-'));
  const file = path.join(root, 'tools.json');
  let timestamp = new Date(2026, 11, 7, 8, 0, 0).getTime();
  const notifications = [], changes = [];
  const settings = { file, now: () => timestamp, notify: value => notifications.push(value), onChange: value => changes.push(value), ...options };
  const service = createService(settings), extra = [];
  t.after(() => {
    service.stop(); extra.forEach(value => value.stop());
    if (!path.resolve(root).startsWith(base + path.sep)) throw Error('Test cleanup is outside the temporary directory');
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { service, file, notifications, changes, advance(ms) { timestamp += ms; }, now: () => timestamp,
    reload() { const other = createService(settings); extra.push(other); return other; } };
}
const interval = changes => ({ name: '每分钟提醒', kind: 'reminder', prompt: '检查任务', schedule: 'interval', minutes: 1, enabled: true, ...changes });
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }

test('Skills, Bots and plugin choices persist without extra credential fields, and references stay valid', t => {
  const { service, file, reload } = fixture(t);
  const skill = service.saveSkill({ name: 'SQL 审查', description: '检查 SQL', instructions: '只读分析 SQL，不运行它。', apiKey: 'not-a-real-key' });
  const bot = service.saveBot({ name: '数据库助手', description: '', instructions: '用中文回答。', skillIds: [skill.id] });
  const prompt = service.instructionsForBot(bot.id);
  assert.match(prompt, /用中文回答/); assert.match(prompt, /SQL 审查/); assert.match(prompt, /只读分析/);
  assert.throws(() => service.remove('skills', skill.id), /仍被 Bot 或定时任务使用/);
  service.setPlugin({ id: 'commands', enabled: false });
  assert.throws(() => service.setPlugin({ id: '__proto__', enabled: true }), /插件配置无效/);
  assert.throws(() => service.saveSkill({ name: 'oversize', instructions: 'x'.repeat(65537) }), /不能超过/);
  assert.throws(() => service.saveBot({ name: 'bad', instructions: 'a', skillIds: ['unknown'] }), /有效的 Skill/);
  assert.equal(fs.readFileSync(file, 'utf8').includes('not-a-real-key'), false);
  const second = reload(); assert.equal(second.snapshot().plugins.commands, false); assert.equal(second.snapshot().bots[0].id, bot.id);
  service.remove('bots', bot.id); assert.equal(service.remove('skills', skill.id), true);
  assert.deepEqual(service.snapshot().skills, []);
});

test('single tasks fire once after sleep and persist consumption before a subsequent startup', async t => {
  const f = fixture(t);
  const task = f.service.saveSchedule({ name: '稍后提醒', kind: 'reminder', prompt: '提交报告', schedule: 'once', at: new Date(f.now() + 60000).toISOString() });
  assert.equal((await f.service.tick()).length, 0);
  f.advance(3600000);
  const results = await f.service.tick();
  assert.equal(results.length, 1); assert.equal(results[0].status, 'success'); assert.equal(results[0].output, '提交报告');
  assert.equal(f.service.snapshot().schedules[0].enabled, false); assert.equal(f.service.snapshot().schedules[0].nextRun, null);
  assert.equal((await f.service.tick()).length, 0); assert.equal((await f.reload().tick()).length, 0);
  assert.equal(f.notifications.length, 1); assert.equal(results[0].scheduleId, task.id);
});

test('daily uses local clock and intervals coalesce missed occurrences', async t => {
  const f = fixture(t);
  const daily = f.service.saveSchedule({ ...interval(), name: '每日任务', schedule: 'daily', at: '09:00' });
  const next = new Date(daily.nextRun); assert.equal(next.getHours(), 9); assert.equal(next.getDate(), new Date(f.now()).getDate());
  f.service.saveSchedule(interval());
  f.advance(3 * 3600000);
  const results = await f.service.tick(); assert.equal(results.length, 2);
  assert.equal((await f.service.tick()).length, 0);
  const schedules = f.service.snapshot().schedules;
  assert.ok(schedules.every(item => Date.parse(item.nextRun) > f.now()));
  const nextDaily = new Date(schedules.find(item => item.id === daily.id).nextRun);
  assert.equal(nextDaily.getHours(), 9); assert.equal(nextDaily.getDate(), new Date(f.now()).getDate() + 1);
  assert.throws(() => f.service.saveSchedule({ ...interval(), minutes: 0 }), /1 至 10080/);
  assert.throws(() => f.service.saveSchedule({ ...interval(), schedule: 'daily', at: '25:00' }), /HH:mm/);
  assert.throws(() => f.service.saveSchedule({ ...interval(), schedule: 'once', at: new Date(f.now() - 1).toISOString() }), /未来/);
});

test('manual model runs compose instructions, exclude overlapping execution, and do not enable paused schedules', async t => {
  const pending = deferred(); let received;
  const f = fixture(t, { complete: input => { received = input; return pending.promise; } });
  const skill = f.service.saveSkill({ name: '报告格式', instructions: '使用表格。' });
  const bot = f.service.saveBot({ name: '报告助手', instructions: '说明依据。', skillIds: [skill.id] });
  const task = f.service.saveSchedule(interval({ kind: 'chat', botId: bot.id, prompt: '生成报告', enabled: false }));
  const run = f.service.runSchedule(task.id); await Promise.resolve();
  assert.equal(f.service.snapshot().results[0].status, 'running');
  assert.equal(received.prompt, '生成报告'); assert.match(received.instructions, /说明依据/); assert.match(received.instructions, /使用表格/);
  await assert.rejects(f.service.runSchedule(task.id), /正在运行/);
  assert.throws(() => f.service.remove('schedule', task.id), /正在运行/);
  assert.throws(() => f.service.remove('bot', bot.id), /仍被定时任务/);
  pending.resolve('报告完成'); const result = await run;
  assert.equal(result.output, '报告完成'); assert.equal(result.status, 'success');
  assert.equal(f.service.snapshot().schedules[0].enabled, false); assert.equal(f.service.snapshot().schedules[0].nextRun, null);
});

test('slow repeating model tasks skip missed ticks while running and advance from completion', async t => {
  const pending = deferred(); const f = fixture(t, { complete: () => pending.promise });
  f.service.saveSchedule(interval({ kind: 'chat' })); f.advance(60000);
  const first = f.service.tick(); await Promise.resolve(); f.advance(180000);
  assert.equal((await f.service.tick()).length, 0);
  pending.resolve('完成'); await first;
  assert.equal(f.service.snapshot().results.length, 1);
  assert.equal(Date.parse(f.service.snapshot().schedules[0].nextRun), f.now() + 60000);
});

test('closing aborts pending model work and failure results are visible', async t => {
  let signal;
  const f = fixture(t, { complete: input => { signal = input.signal; return new Promise(() => {}); } });
  const task = f.service.saveSchedule(interval({ kind: 'chat' }));
  const run = f.service.runSchedule(task.id); await Promise.resolve(); f.service.stop();
  const result = await run; assert.equal(signal.aborted, true); assert.equal(result.status, 'cancelled');
  await assert.rejects(f.service.runSchedule(task.id), /正在关闭/);
  const failure = fixture(t, { complete: async () => { throw Error('模型不可用'); } });
  const failed = await failure.service.runSchedule(failure.service.saveSchedule(interval({ kind: 'chat' })).id);
  assert.equal(failed.status, 'error'); assert.equal(failed.error, '模型不可用');
});

test('startup marks a persisted running result interrupted, and malformed files are not overwritten', async t => {
  const f = fixture(t); const task = f.service.saveSchedule(interval());
  await f.service.runSchedule(task.id);
  const saved = JSON.parse(fs.readFileSync(f.file, 'utf8')); saved.results[0].status = 'running'; saved.results[0].finishedAt = null;
  fs.writeFileSync(f.file, JSON.stringify(saved));
  const restored = f.reload(); assert.equal(restored.snapshot().results[0].status, 'interrupted');
  fs.writeFileSync(f.file, '{broken');
  assert.throws(() => f.reload(), /本地工具配置无法读取/); assert.equal(fs.readFileSync(f.file, 'utf8'), '{broken');
});

test('model work continues beyond three minutes without a scheduler-imposed timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = deferred(); let signal;
  const f = fixture(t, { complete: input => { signal = input.signal; return pending.promise; } });
  const task = f.service.saveSchedule(interval({ kind: 'chat' }));
  const run = f.service.runSchedule(task.id); await Promise.resolve();
  f.advance(10 * 60000); t.mock.timers.tick(10 * 60000); await Promise.resolve();
  assert.equal(signal.aborted, false); assert.equal(f.service.snapshot().results[0].status, 'running');
  pending.resolve('长任务已完成');
  const result = await run; assert.equal(result.status, 'success'); assert.equal(result.output, '长任务已完成');
});

test('editing an active task preserves its current run, and deleting running task/result is rejected', async t => {
  const pending = deferred(); let request;
  const f = fixture(t, { complete: input => { request = input; return pending.promise; } });
  const task = f.service.saveSchedule(interval({ kind: 'chat', name: '原任务', prompt: '原提问' }));
  const run = f.service.runSchedule(task.id); await Promise.resolve();
  const resultId = f.service.snapshot().results[0].id;
  const edited = f.service.saveSchedule({ ...task, name: '更新后的任务', prompt: '新提问', minutes: 5, enabled: false });
  assert.equal(edited.enabled, false); assert.equal(request.prompt, '原提问');
  assert.throws(() => f.service.remove('result', resultId), /运行中的结果不能删除/);
  assert.throws(() => f.service.remove('schedule', task.id), /任务正在运行/);
  pending.resolve('原任务结果'); const result = await run;
  assert.equal(result.name, '原任务'); assert.equal(result.output, '原任务结果');
  const saved = f.service.snapshot().schedules[0]; assert.equal(saved.name, '更新后的任务'); assert.equal(saved.prompt, '新提问'); assert.equal(saved.enabled, false);
  assert.equal(f.service.remove('schedule', task.id), true); assert.equal(f.service.remove('result', resultId), true);
});

test('completion subscribers can remove saved results without corrupting the returned result', async t => {
  let service;
  const f = fixture(t, {
    complete: async () => { throw Error('接口错误'); },
    onChange: snapshot => {
      const completed = snapshot.results.find(result => result.status === 'success' || result.status === 'error');
      if (service && completed) service.remove('result', completed.id);
    },
  });
  service = f.service;
  const success = await service.runSchedule(service.saveSchedule(interval()).id);
  assert.equal(success.status, 'success'); assert.equal(success.output, '检查任务'); assert.deepEqual(service.snapshot().results, []);
  const failure = await service.runSchedule(service.saveSchedule(interval({ kind: 'chat' })).id);
  assert.equal(failure.status, 'error'); assert.equal(failure.error, '接口错误'); assert.deepEqual(service.snapshot().results, []);
});

test('the running notification cannot reenter the same task and immediate cancel sends no model request', async t => {
  let service, nested, calls = 0;
  const f = fixture(t, {
    complete: async () => { calls++; return '不应请求'; },
    onChange: snapshot => {
      const running = snapshot.results.find(result => result.status === 'running');
      if (service && running && !nested) {
        nested = service.runSchedule(running.scheduleId).then(() => 'unexpected', error => error.message);
        service.cancelSchedule(running.scheduleId);
      }
    },
  });
  service = f.service;
  const task = service.saveSchedule(interval({ kind: 'chat' }));
  const result = await service.runSchedule(task.id);
  assert.match(await nested, /正在运行/); assert.equal(result.status, 'cancelled'); assert.equal(calls, 0);
});


test('scheduled model tasks use directly selected Skills after restart and protect references', async t => {
 const {service,reload}=fixture(t,{complete:async({instructions,prompt})=>instructions+'\n'+prompt});
 const skill=service.saveSkill({name:'日报格式',instructions:'先列结论，再列风险。'});
 const task=service.saveSchedule(interval({kind:'chat',prompt:'整理当天日志',skillIds:[skill.id]}));
 assert.throws(()=>service.remove('skills',skill.id),/定时任务/);
 const restored=reload();
 const result=await restored.runSchedule(task.id);
 assert.match(result.output,/先列结论，再列风险/);
 assert.match(result.output,/整理当天日志/);
 assert.throws(()=>service.saveSchedule(interval({skillIds:['missing']})),/有效/);
});
test('delivery records distinguish failed and successful channels while retaining generated output', async t=>{
 const sent=[];const {service,reload,notifications}=fixture(t,{complete:async()=> '生成的日报',deliver:async(channel,text)=>{sent.push(channel);if(channel==='webhook')throw Error('飞书拒绝请求，错误码 19021');}});
 const task=service.saveSchedule(interval({kind:'chat',channels:['webhook','app']}));const result=await service.runSchedule(task.id);
 assert.deepEqual(sent,['webhook','app']);assert.equal(result.output,'生成的日报');assert.equal(result.delivery[0].status,'error');assert.equal(result.delivery[1].status,'sent');assert.match(notifications[0].body,/投递失败/);assert.equal(reload().snapshot().results[0].delivery[0].error,'飞书拒绝请求，错误码 19021');
});
