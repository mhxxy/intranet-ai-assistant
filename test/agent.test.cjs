const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { executeTool, executeComputerTool, resolvePath, runAgent } = require('../agent.cjs');

function project(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nextchat-agent-test-'));
  const root = fs.realpathSync.native(base);
  t.after(() => {
    if (!root.toLowerCase().startsWith(fs.realpathSync.native(os.tmpdir()).toLowerCase() + path.sep))
      throw Error('Test folder escaped the temporary directory');
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

test('file tools stay inside selected project and require approval for writes', async t => {
  const root = project(t);
  fs.writeFileSync(path.join(root, 'hello.txt'), 'old value', 'utf8');
  assert.throws(() => resolvePath(root, '../outside.txt'), /超出/);
  assert.throws(() => resolvePath(root, 'C:\\Windows\\win.ini'), /相对路径/);
  assert.equal((await executeTool(root, 'read_file', { path: 'hello.txt' }, () => true)).result, 'old value');
  const denied = await executeTool(root, 'replace_text', { path: 'hello.txt', old_text: 'old', new_text: 'new' }, () => false);
  assert.equal(denied.denied, true);
  assert.equal(fs.readFileSync(path.join(root, 'hello.txt'), 'utf8'), 'old value');
  await executeTool(root, 'replace_text', { path: 'hello.txt', old_text: 'old', new_text: 'new' }, () => true);
  assert.equal(fs.readFileSync(path.join(root, 'hello.txt'), 'utf8'), 'new value');
  await executeTool(root, 'write_file', { path: 'src/new.txt', content: 'created' }, () => true);
  assert.equal(fs.readFileSync(path.join(root, 'src/new.txt'), 'utf8'), 'created');
  await assert.rejects(
    executeTool(root, 'write_file', { path: 'appeared.txt', content: 'agent' }, () => {
      fs.writeFileSync(path.join(root, 'appeared.txt'), 'someone else', 'utf8');
      return true;
    }), /文件已出现/,
  );
  assert.equal(fs.readFileSync(path.join(root, 'appeared.txt'), 'utf8'), 'someone else');
  const commandDenied = await executeTool(root, 'run_command', { command: 'Write-Output AGENT_OK' }, () => false);
  assert.equal(commandDenied.denied, true);
  const commandResult = await executeTool(root, 'run_command', { command: 'Write-Output AGENT_OK' }, () => true);
  assert.match(commandResult.result, /AGENT_OK/);
});

test('agent loops through a tool call and returns the model answer', async t => {
  const root = project(t);
  fs.writeFileSync(path.join(root, 'note.txt'), 'hello from project', 'utf8');
  const replies = [
    { choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call1', type: 'function', function: { name: 'read_file', arguments: '{"path":"note.txt"}' } }] } }] },
    { choices: [{ message: { role: 'assistant', content: '文件内容是 hello from project。' } }] },
  ];
  let calls = 0;
  const request = async (_config, route, payload) => {
    assert.equal(route, '/chat/completions');
    assert.equal(payload.stream, false);
    if (calls === 1) assert.equal(payload.messages.at(-1).content, 'hello from project');
    return Readable.from([JSON.stringify(replies[calls++])]);
  };
  const statuses = [];
  const result = await runAgent({ model: 'local-model' }, [{ role: 'user', content: '读 note.txt' }], root, text => statuses.push(text), () => true, new AbortController().signal, request);
  assert.equal(result, '文件内容是 hello from project。');
  assert.equal(calls, 2);
  assert.ok(statuses.some(text => text.includes('read_file')));
});

test('computer mode inspects storage and only cleans confirmed old user temp files', async t => {
  const root = project(t);
  const tempDir = path.join(root, 'Temp');
  fs.mkdirSync(tempDir);
  const oldFile = path.join(tempDir, 'old.tmp');
  const recentFile = path.join(tempDir, 'recent.tmp');
  fs.writeFileSync(oldFile, 'old temporary data');
  fs.writeFileSync(recentFile, 'recent temporary data');
  const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
  fs.utimesSync(oldFile, twoDaysAgo, twoDaysAgo);
  const computer = { kind: 'computer', root, tempDir };
  const inspection = await executeComputerTool(computer, 'inspect_storage', {}, () => { throw Error('inspection must not ask for approval'); });
  assert.match(inspection.result, /1 个/);
  const denied = await executeComputerTool(computer, 'clean_user_temp', {}, () => false);
  assert.equal(denied.denied, true);
  assert.equal(fs.existsSync(oldFile), true);
  const cleaned = await executeComputerTool(computer, 'clean_user_temp', {}, () => true);
  assert.match(cleaned.result, /已删除 1 个/);
  assert.equal(fs.existsSync(oldFile), false);
  assert.equal(fs.existsSync(recentFile), true);
  assert.equal((await executeComputerTool({ ...computer, root: path.parse(root).root }, 'empty_recycle_bin', {}, () => false)).denied, true);
  const deniedWrite = await executeComputerTool(computer, 'write_file', { path: 'other.txt', content: 'first' }, () => false);
  assert.equal(deniedWrite.denied, true);
  assert.equal(fs.existsSync(path.join(root, 'other.txt')), false);
  await executeComputerTool(computer, 'write_file', { path: 'other.txt', content: 'created' }, () => true);
  assert.equal(fs.readFileSync(path.join(root, 'other.txt'), 'utf8'), 'created');
  const longCommand = `Write-Output '${'x'.repeat(2400)}'`;
  const longResult = await executeComputerTool(computer, 'run_command', { command: longCommand }, () => true);
  assert.match(longResult.result, /退出码：0/);
});

test('agent continues past the former 16 tool rounds and keeps a compact progress summary', async t => {
  const root = project(t);
  const systemPrompt = 'Bot：你是项目审查助手。\nSkill：报告中注明证据来源。';
  let calls = 0;
  const details = [];
  const request = async (_config, _route, payload) => {
    calls++;
    if (calls > 40) {
      assert.match(payload.messages[0].content, /已完成的较早操作摘要/);
      assert.ok(payload.messages[0].content.includes(systemPrompt), 'Bot/Skill instructions survive transcript compaction');
      return Readable.from([JSON.stringify({ choices: [{ message: { role: 'assistant', content: '全部完成。' } }] })]);
    }
    return Readable.from([JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [
      { id: 'call' + calls, type: 'function', function: { name: 'list_files', arguments: '{"path":""}' } }
    ] } }] })]);
  };
  const result = await runAgent({ model: 'local-model', systemPrompt }, [{ role: 'user', content: '持续检查' }], root,
    status => { if (status?.kind === 'tool') details.push(status); }, () => true, new AbortController().signal, request);
  assert.equal(result, '全部完成。');
  assert.equal(calls, 41);
  assert.equal(details.length, 40);
  assert.equal(details[0].name, 'list_files');
});

test('disabled file tools are omitted and model-requested writes never reach approval or execution', async t => {
  const root = project(t);
  const fileTools = ['list_files', 'read_file', 'write_file', 'replace_text'];
  const systemPrompt = 'Bot：你是数据库项目助手。\nSkill：先列出验证步骤，再总结结果。';
  for (const kind of ['local', 'computer', 'remote']) {
    await t.test(kind, async () => {
      const file = `${kind}-must-not-exist.txt`;
      const target = kind === 'local' ? root : kind === 'computer' ? { kind, root, tempDir: root } : { kind, display: 'tester@machine:/project', os: 'linux' };
      let requests = 0, approvals = 0, remoteExecutions = 0;
      const request = async (_config, route, payload) => {
        assert.equal(route, '/chat/completions');
        assert.equal(payload.messages[0].role, 'system');
        assert.ok(payload.messages[0].content.includes(systemPrompt), 'combined Bot/Skill instructions belong in the system message');
        assert.equal(payload.messages[1].content, '创建文件并完成说明', 'instructions do not replace the user request');
        const advertised = payload.tools.map(tool => tool.function.name);
        for (const name of fileTools) assert.equal(advertised.includes(name), false, name + ' must not be advertised');
        assert.ok(advertised.includes('run_command'), 'unrelated enabled tools remain available');
        requests++;
        if (requests === 1) return Readable.from([JSON.stringify({ choices: [{ message: {
          role: 'assistant', content: null, tool_calls: [{ id: 'disabled-write', type: 'function', function: {
            name: 'write_file', arguments: JSON.stringify({ path: file, content: 'must never be written' }),
          } }],
        } }] })]);
        assert.equal(requests, 2, 'Agent should recover after the blocked call');
        const result = payload.messages.at(-1);
        assert.equal(result.role, 'tool');
        assert.equal(result.tool_call_id, 'disabled-write');
        assert.match(result.content, /工具执行失败.*停用/);
        return Readable.from([JSON.stringify({ choices: [{ message: { role: 'assistant', content: '文件工具已关闭，未修改文件。' } }] })]);
      };
      const result = await runAgent({ model: 'local-model', systemPrompt, disabledTools: fileTools },
        [{ role: 'user', content: '创建文件并完成说明' }], target, () => {},
        () => { approvals++; return true; }, new AbortController().signal, request,
        async () => { remoteExecutions++; return { result: 'unexpected remote write' }; });
      assert.equal(result, '文件工具已关闭，未修改文件。');
      assert.equal(requests, 2);
      assert.equal(approvals, 0, 'disabled tools must not request permission');
      assert.equal(remoteExecutions, 0, 'disabled calls must not be delegated to SSH');
      assert.equal(fs.existsSync(path.join(root, file)), false, 'disabled writes must not create a file');
    });
  }
});

test('turning off every plugin sends a plain model request without an empty tool schema', async t => {
  const root = project(t);
  let requests = 0;
  const result = await runAgent({ model: 'local-model', disabledTools: [
    'list_files', 'read_file', 'write_file', 'replace_text', 'run_command', 'inspect_storage', 'clean_user_temp', 'empty_recycle_bin',
  ] }, [{ role: 'user', content: '解释排查思路' }], { kind: 'computer', root, tempDir: root }, () => {},
  () => { assert.fail('no approval should be requested'); }, new AbortController().signal,
  async (_config, _route, payload) => {
    requests++;
    assert.equal(Object.hasOwn(payload, 'tools'), false);
    assert.equal(Object.hasOwn(payload, 'tool_choice'), false);
    return Readable.from([JSON.stringify({ choices: [{ message: { role: 'assistant', content: '可以先查看报错信息。' } }] })]);
  });
  assert.equal(requests, 1);
  assert.equal(result, '可以先查看报错信息。');
});
