const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');

const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function sshSession(name) {
  const conn = new EventEmitter();
  return {
    conn, display: `tester@${name}:/project`, profile: { host: name, os: 'linux', root: '/project' }, closed: 0,
    close() { this.closed++; conn.emit('close'); },
  };
}
async function harness(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nextchat-workspace-main-'));
  fs.writeFileSync(path.join(root, 'connection.json'), JSON.stringify({ model: 'test-tools', apiBase: 'http://127.0.0.1:8317/v1' }));
  const handlers = new Map(), paths = { appData: root, userData: root };
  const controls = { opened: [], targets: [], chooseCount: 0, connectCount: 0 };
  let window;
  class BrowserWindow extends EventEmitter {
    constructor() {
      super(); window = this; this.destroyed = false;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.send = () => {};
    }
    removeMenu() {}
    loadFile() {}
    isDestroyed() { return this.destroyed; }
  }
  const electron = {
    app: { getPath: name => paths[name], setPath: (name, value) => { paths[name] = value; }, setName() {}, commandLine: { appendSwitch() {} }, whenReady: () => Promise.resolve(), on() {} },
    BrowserWindow, Menu: {}, ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, safeStorage: {}, clipboard: {},
    session: { defaultSession: { webRequest: { onBeforeRequest() {} }, setPermissionCheckHandler() {}, setPermissionRequestHandler() {} } },
    dialog: { showOpenDialog: async () => { controls.chooseCount++; return controls.choose ? controls.choose() : { canceled: true }; } },
    shell: { openPath: async value => { controls.opened.push(value); return ''; } },
  };
  const agent = {
    workspace: selected => fs.realpathSync.native(selected),
    runAgent: (_config, _history, target, _status, _approval, signal) => {
      controls.targets.push(target);
      return new Promise((_resolve, reject) => {
        const abort = () => reject(Error('已停止。'));
        if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true });
      });
    },
  };
  const mocks = {
    electron,
    './attachments.cjs':require('../attachments.cjs'),
    './feishu.cjs': require('../feishu.cjs'),
    './local-tools.cjs': require('../local-tools.cjs'),
    './desktop-notifications.cjs': require('../desktop-notifications.cjs'),
    './core.cjs': { normalize: value => value, isImageModel: () => false },
    './agent.cjs': agent,
    './remote.cjs': { connect: async (...args) => { controls.connectCount++; return controls.connect(...args); } },
  };
  const mainFile = path.resolve(__dirname, '../main.cjs');
  vm.runInNewContext(fs.readFileSync(mainFile, 'utf8'), {
    require: name => Object.hasOwn(mocks, name) ? mocks[name] : require(name),
    process: { ...process, env: { ...process.env, INTRANET_TEST_DATA: root } },
    __dirname: path.dirname(mainFile), AbortController, Buffer, URL, setTimeout, clearTimeout,
  }, { filename: mainFile });
  await tick();
  const invoke = (name, data) => handlers.get(name)({ sender: window.webContents, senderFrame: { url: 'file://test/index.html' } }, data);
  t.after(async () => {
    window.emit('closed'); await tick();
    const resolved = path.resolve(root), temporary = path.resolve(os.tmpdir());
    assert.ok(resolved.startsWith(temporary + path.sep));
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  return { root, window, controls, invoke };
}
const request = id => ({ id, messages: [{ role: 'user', content: 'inspect project' }] });

test('active Agent allows viewing/opening current computer but rejects workspace mutations with an explanation', async t => {
  const h = await harness(t);
  assert.equal((await h.invoke('agent:start', request('running'))).ok, true);
  const current = await h.invoke('agent:workspace:get');
  assert.equal(current.data.kind, 'computer');
  assert.equal((await h.invoke('agent:workspace:computer')).ok, true);
  assert.equal((await h.invoke('agent:workspace:open-folder', { path: 'ignored-renderer-path.exe' })).ok, true);
  assert.equal(h.controls.opened[0], fs.realpathSync.native(current.data.root));
  for (const method of ['agent:workspace:choose', 'agent:remote:connect', 'agent:remote:disconnect']) {
    const result = await h.invoke(method, {});
    assert.equal(result.ok, false); assert.match(result.error, /完成或停止/);
  }
  assert.equal(h.controls.chooseCount, 0); assert.equal(h.controls.connectCount, 0);
});

test('folder selection serializes workspace changes and blocks Agent starts until selection finishes', async t => {
  const h = await harness(t), choice = deferred();
  h.controls.choose = () => choice.promise;
  const selecting = h.invoke('agent:workspace:choose');
  const start = await h.invoke('agent:start', request('during-selection'));
  assert.equal(start.ok, false); assert.match(start.error, /正在切换工作对象/);
  const competing = await h.invoke('agent:remote:connect', {});
  assert.equal(competing.ok, false); assert.match(competing.error, /正在选择或连接/);
  choice.resolve({ canceled: false, filePaths: [h.root] });
  assert.equal((await selecting).data.root, fs.realpathSync.native(h.root));
  assert.equal((await h.invoke('agent:start', request('after-selection'))).ok, true);
  assert.equal(h.controls.targets[0], fs.realpathSync.native(h.root));
  await h.invoke('chat:stop', 'after-selection'); await tick();
  h.controls.choose = async () => ({ canceled: true });
  assert.equal((await h.invoke('agent:workspace:choose')).ok, true);
  assert.equal((await h.invoke('agent:workspace:computer')).data.kind, 'computer');
});

test('SSH replacement cannot be reset by the old connection closing and rejected connections release the transition lock', async t => {
  const h = await harness(t), first = sshSession('one'), second = sshSession('two'), connection = deferred();
  h.controls.connect = () => connection.promise;
  const connecting = h.invoke('agent:remote:connect', {});
  assert.match((await h.invoke('agent:start', request('during-connect'))).error, /正在切换工作对象/);
  connection.resolve(first); assert.equal((await connecting).data.host, 'one');
  h.controls.connect = async () => second;
  assert.equal((await h.invoke('agent:remote:connect', {})).data.host, 'two');
  assert.equal(first.closed, 1);
  assert.equal((await h.invoke('agent:workspace:get')).data.host, 'two');
  assert.match((await h.invoke('agent:workspace:open-folder')).error, /远程项目无法/);
  h.controls.connect = async () => { throw Error('SSH unavailable'); };
  assert.match((await h.invoke('agent:remote:connect', {})).error, /SSH unavailable/);
  assert.equal((await h.invoke('agent:remote:disconnect')).data.kind, 'computer');
  assert.equal(second.closed, 1);
});

test('a new SSH session is closed if the window closes before the connection is committed', async t => {
  const h = await harness(t), connection = deferred(), session = sshSession('late');
  h.controls.connect = () => connection.promise;
  const pending = h.invoke('agent:remote:connect', {});
  h.window.destroyed = true;
  connection.resolve(session);
  const result = await pending;
  assert.equal(result.ok, false); assert.match(result.error, /窗口已关闭/);
  assert.equal(session.closed, 1);
  assert.equal((await h.invoke('agent:workspace:get')).data.kind, 'computer');
});
