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
  await assert.rejects(executeComputerTool(computer, 'write_file', { path: 'other.txt', content: 'no' }, () => true), /不支持/);
});
