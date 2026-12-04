const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { Server, utils } = require('ssh2');
const { STATUS_CODE } = utils.sftp;
const { connect, executeTool, relativePath, remoteCommand, validateProfile } = require('../remote.cjs');

function fakeSftp(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'nextchat-remote-test-'));
  fs.mkdirSync(path.join(base, 'project'));
  fs.mkdirSync(path.join(base, 'outside'));
  t.after(() => {
    const temp = fs.realpathSync.native(os.tmpdir()) + path.sep;
    if (!fs.realpathSync.native(base).startsWith(temp)) throw Error('临时目录超出预期范围。');
    fs.rmSync(base, { recursive: true, force: true });
  });
  const local = remote => path.join(base, remote.replace(/^\//, ''));
  const virtual = localPath => '/' + path.relative(base, localPath).replaceAll('\\', '/');
  const result = callback => action => { try { callback(null, action()); } catch (error) { callback(error); } };
  return {
    base,
    local,
    client: {
      realpath(remote, callback) { result(callback)(() => remote.startsWith('/project/escape') ? '/outside' + remote.slice('/project/escape'.length) : virtual(fs.realpathSync(local(remote)))); },
      stat(remote, callback) { result(callback)(() => fs.statSync(local(remote))); },
      readdir(remote, callback) { result(callback)(() => fs.readdirSync(local(remote), { withFileTypes: true }).map(item => ({ filename: item.name, attrs: item }))); },
      mkdir(remote, callback) { result(callback)(() => fs.mkdirSync(local(remote))); },
      createReadStream(remote) { return fs.createReadStream(local(remote)); },
      createWriteStream(remote) { return fs.createWriteStream(local(remote)); },
    },
  };
}

test('remote workspace validates OS, login method, and project boundaries', () => {
  const profile = validateProfile({ host: '10.0.0.2', port: '22', username: 'dev', os: 'linux', auth: 'password', password: 'secret', root: '/srv/app' });
  assert.equal(profile.root, '/srv/app');
  assert.equal(profile.password, undefined);
  assert.throws(() => validateProfile({ ...profile, auth: 'password' }), /密码/);
  assert.equal(relativePath('/srv/app', 'src/index.js', 'linux'), '/srv/app/src/index.js');
  assert.throws(() => relativePath('/srv/app', '../secret', 'linux'), /超出/);
  assert.throws(() => relativePath('/srv/app', 'C:\\secret', 'linux'), /相对路径/);
  assert.equal(relativePath('C:/Work/App', 'src/file.txt', 'windows'), 'C:/Work/App/src/file.txt');
  assert.throws(() => relativePath('C:/Work/App', '../secret', 'windows'), /超出/);
  assert.match(remoteCommand({ os: 'linux', root: "/srv/app's" }, 'pwd'), /sh -lc/);
  assert.match(remoteCommand({ os: 'windows', root: 'C:/Work/App' }, 'Get-Location'), /-EncodedCommand/);
});

test('remote SFTP tools require approval and reject symlink escapes', async t => {
  const mock = fakeSftp(t);
  const session = { profile: { os: 'linux', root: '/project', host: '127.0.0.1', username: 'tester' }, sftp: mock.client };
  fs.writeFileSync(mock.local('/project/a.txt'), 'old text', 'utf8');
  fs.writeFileSync(mock.local('/outside/private.txt'), 'private', 'utf8');
  assert.equal((await executeTool(session, 'read_file', { path: 'a.txt' }, () => true)).result, 'old text');
  await assert.rejects(executeTool(session, 'read_file', { path: 'escape/private.txt' }, () => true), /链接/);
  const denied = await executeTool(session, 'replace_text', { path: 'a.txt', old_text: 'old', new_text: 'new' }, () => false);
  assert.equal(denied.denied, true);
  assert.equal(fs.readFileSync(mock.local('/project/a.txt'), 'utf8'), 'old text');
  await executeTool(session, 'replace_text', { path: 'a.txt', old_text: 'old', new_text: 'new' }, () => true);
  assert.equal(fs.readFileSync(mock.local('/project/a.txt'), 'utf8'), 'new text');
  await executeTool(session, 'write_file', { path: 'src/new.txt', content: 'created' }, () => true);
  assert.equal(fs.readFileSync(mock.local('/project/src/new.txt'), 'utf8'), 'created');
  await assert.rejects(executeTool(session, 'write_file', { path: 'escape/new.txt', content: 'bad' }, () => true), /链接/);
  assert.equal(fs.existsSync(mock.local('/outside/new.txt')), false);
});

test('SSH password connection verifies host, opens SFTP project, and runs approved command', async t => {
  const hostKey = utils.generateKeyPairSync('ed25519');
  const userKey = utils.generateKeyPairSync('ed25519');
  const publicKey = utils.parseKey(userKey.public);
  const keyFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'nextchat-ssh-key-test-'));
  const keyPath = path.join(keyFolder, 'id_ed25519');
  fs.writeFileSync(keyPath, userKey.private, 'utf8');
  t.after(() => {
    const temp = fs.realpathSync.native(os.tmpdir()) + path.sep;
    if (!fs.realpathSync.native(keyFolder).startsWith(temp)) throw Error('临时目录超出预期范围。');
    fs.rmSync(keyFolder, { recursive: true, force: true });
  });
  const server = new Server({ hostKeys: [hostKey.private] }, client => {
    client.on('authentication', ctx => {
      if (ctx.username !== 'tester') return ctx.reject();
      if (ctx.method === 'password' && ctx.password === 'test-password') return ctx.accept();
      if (ctx.method === 'publickey' && ctx.key.algo === publicKey.type && ctx.key.data.equals(publicKey.getPublicSSH()) &&
          (!ctx.signature || publicKey.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)) return ctx.accept();
      ctx.reject();
    });
    client.on('ready', () => client.on('session', accept => {
      const channel = accept();
      channel.on('sftp', sftpAccept => {
        const sftp = sftpAccept();
        sftp.on('REALPATH', (id, location) => sftp.name(id, [{ filename: '/project', longname: '/project', attrs: {} }]));
        sftp.on('STAT', (id, location) => location === '/project' ? sftp.attrs(id, { mode: 0o040755, size: 0, uid: 0, gid: 0, atime: 1, mtime: 1 }) : sftp.status(id, STATUS_CODE.NO_SUCH_FILE));
      });
      channel.on('exec', (acceptExec, _rejectExec, info) => {
        const stream = acceptExec();
        stream.write(info.command.includes('pwd') ? 'REMOTE_OK\n' : 'BAD_COMMAND\n');
        stream.exit(0);
        stream.end();
      });
    }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  let verified = false;
  const session = await connect({ host: '127.0.0.1', port: server.address().port, username: 'tester', os: 'linux', auth: 'password', password: 'test-password', root: '/project' }, async (_profile, fingerprint) => {
    verified = /^[a-f0-9]{64}$/.test(fingerprint);
    return true;
  });
  t.after(() => session.close());
  assert.equal(verified, true);
  assert.equal(session.profile.root, '/project');
  const denied = await executeTool(session, 'run_command', { command: 'pwd' }, () => false);
  assert.equal(denied.denied, true);
  const result = await executeTool(session, 'run_command', { command: 'pwd' }, () => true);
  assert.match(result.result, /REMOTE_OK/);
  const keySession = await connect({ host: '127.0.0.1', port: server.address().port, username: 'tester', os: 'linux', auth: 'key', keyPath, root: '/project' }, async () => true);
  t.after(() => keySession.close());
  assert.equal(keySession.profile.root, '/project');
});
