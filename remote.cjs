const fs = require('node:fs');
const dns = require('node:dns').promises;
const path = require('node:path');
const { Client } = require('ssh2');
const core = require('./core.cjs');

const MAX_FILE = 128 * 1024;
const MAX_OUTPUT = 32 * 1024;

function validateProfile(input) {
  if (!input || typeof input !== 'object') throw Error('远程连接参数无效。');
  const host = String(input.host || '').trim();
  const username = String(input.username || '').trim();
  const root = String(input.root || '').trim().replaceAll('\\', '/').replace(/\/+$/, '');
  const port = Number(input.port || 22);
  const os = input.os;
  const auth = input.auth;
  if (!host || host.length > 253 || !/^[\w.:-]+$/.test(host)) throw Error('请填写有效的主机名或 IP。');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('SSH 端口无效。');
  if (!username || username.length > 128 || /[\r\n\0]/.test(username)) throw Error('请填写远程用户名。');
  if (!['linux', 'windows'].includes(os)) throw Error('请选择远程系统。');
  if (!['password', 'key', 'agent'].includes(auth)) throw Error('请选择登录方式。');
  if (!root || root.length > 1000 || root.includes('\0') || root.includes('\n') ||
      !(root.startsWith('/') || /^[A-Za-z]:\//.test(root))) throw Error('请填写远程项目的绝对路径。');
  if (os === 'linux' && !root.startsWith('/')) throw Error('Linux 项目路径应以 / 开头。');
  if (auth === 'password' && !String(input.password || '')) throw Error('请输入 SSH 密码。');
  if (auth === 'key' && !String(input.keyPath || '')) throw Error('请选择私钥文件。');
  return { host, port, username, root, os, auth };
}

function call(sftp, name, ...args) {
  return new Promise((resolve, reject) => sftp[name](...args, (error, value) => error ? reject(error) : resolve(value)));
}

function inside(root, target, os) {
  const norm = value => path.posix.normalize(value).replace(/\/$/, '')[os === 'windows' ? 'toLowerCase' : 'toString']();
  const base = norm(root), file = norm(target);
  return file === base || file.startsWith(base + '/');
}

function relativePath(root, relative, os) {
  if (typeof relative !== 'string' || relative.length > 500 || relative.includes('\0') ||
      relative.includes('\\') || relative.includes(':') || relative.startsWith('/'))
    throw Error('只能使用项目内的相对路径，目录分隔符请用 /。');
  const target = path.posix.normalize(path.posix.join(root, relative || '.'));
  if (!inside(root, target, os)) throw Error('路径超出远程项目目录。');
  return target;
}

async function safePath(sftp, root, relative, os, mustExist = true) {
  const target = relativePath(root, relative, os);
  let existing = target;
  for (;;) {
    try {
      const actual = await call(sftp, 'realpath', existing);
      if (!inside(root, actual, os)) throw Error('路径通过链接指向项目目录之外。');
      if (mustExist && existing !== target) throw Error('文件或目录不存在。');
      return target;
    } catch (error) {
      if (!['ENOENT', 'NO_SUCH_FILE', 2].includes(error.code)) throw error;
      const parent = path.posix.dirname(existing);
      if (parent === existing) throw Error('无法解析远程路径。');
      existing = parent;
    }
  }
}

async function readText(sftp, file) {
  const stat = await call(sftp, 'stat', file);
  if (!stat.isFile()) throw Error('目标不是普通文件。');
  if (stat.size > MAX_FILE) throw Error('文件超过 128 KB，请缩小读取范围。');
  const chunks = [];
  let size = 0;
  for await (const part of sftp.createReadStream(file)) {
    size += part.length;
    if (size > MAX_FILE) throw Error('文件超过 128 KB，请缩小读取范围。');
    chunks.push(part);
  }
  const bytes = Buffer.concat(chunks);
  let content;
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw Error('文件不是有效的 UTF-8 文本。'); }
  if (content.includes('\0')) throw Error('不能读取二进制文件。');
  return content;
}

async function writeText(sftp, file, content) {
  await new Promise((resolve, reject) => {
    const stream = sftp.createWriteStream(file, { flags: 'w' });
    stream.once('error', reject);
    stream.once('close', resolve);
    stream.end(Buffer.from(content, 'utf8'));
  });
}

async function mkdirParents(sftp, root, file, os) {
  const relative = path.posix.relative(root, path.posix.dirname(file));
  if (!relative || relative === '.') return;
  let current = root;
  for (const part of relative.split('/')) {
    current = path.posix.join(current, part);
    try { await call(sftp, 'mkdir', current); }
    catch (error) {
      const stat = await call(sftp, 'stat', current).catch(() => { throw error; });
      if (!stat.isDirectory()) throw error;
    }
    await safePath(sftp, root, path.posix.relative(root, current), os);
  }
}

function remoteCommand(profile, command) {
  if (profile.os === 'linux') {
    const quoted = `'${profile.root.replaceAll("'", "'\\''")}'`;
    return `cd ${quoted} && sh -lc ${`'${command.replaceAll("'", "'\\''")}'`}`;
  }
  let root = profile.root.replace(/^\/([A-Za-z]:\/)/, '$1').replaceAll('/', '\\');
  const script = `Set-Location -LiteralPath '${root.replaceAll("'", "''")}'; if (-not $?) { exit 1 }; ${command}`;
  return `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`;
}

async function execRemote(conn, profile, command, signal) {
  if (signal?.aborted) throw Error('已停止。');
  return new Promise((resolve, reject) => {
    let output = '', errors = '', done = false, stream;
    const finish = (error, result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', aborted);
      error ? reject(error) : resolve(result);
    };
    const aborted = () => { stream?.close(); finish(Error('已停止。')); };
    const timer = setTimeout(() => { stream?.close(); finish(Error('远程命令超过 60 秒。')); }, 60000);
    signal?.addEventListener('abort', aborted, { once: true });
    conn.exec(remoteCommand(profile, command), (error, channel) => {
      if (error) return finish(error);
      stream = channel;
      stream.on('data', chunk => { output = (output + chunk).slice(0, MAX_OUTPUT); });
      stream.stderr.on('data', chunk => { errors = (errors + chunk).slice(0, MAX_OUTPUT); });
      stream.on('error', finish);
      stream.on('close', code => finish(null, `退出码：${code}\n输出：\n${output}\n错误输出：\n${errors}`.slice(0, MAX_OUTPUT)));
      if (signal?.aborted) aborted();
    });
  });
}

async function connect(input, verifyHost) {
  const profile = validateProfile(input);
  const addresses = await dns.lookup(profile.host, { all: true });
  if (!addresses.length || addresses.some(item => !core.privateAddress(item.address)))
    throw Error('远程工作空间只允许连接内网或本机地址。');
  const options = { host: addresses[0].address, port: profile.port, username: profile.username,
    readyTimeout: 20000, hostHash: 'sha256', hostVerifier: (fingerprint, callback) => {
      Promise.resolve(verifyHost(profile, fingerprint)).then(ok => callback(!!ok), () => callback(false));
    } };
  if (profile.auth === 'password') options.password = String(input.password);
  if (profile.auth === 'key') {
    const file = fs.realpathSync.native(String(input.keyPath));
    if (fs.statSync(file).size > 1024 * 1024) throw Error('私钥文件过大。');
    options.privateKey = fs.readFileSync(file);
    if (input.passphrase) options.passphrase = String(input.passphrase);
  }
  if (profile.auth === 'agent') {
    options.agent = process.env.SSH_AUTH_SOCK || (process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : '');
    if (!options.agent) throw Error('未检测到 SSH agent。请先启动 agent 并添加私钥，或改用私钥文件登录。');
  }
  const conn = new Client();
  await new Promise((resolve, reject) => {
    conn.once('ready', resolve);
    conn.once('error', reject);
    conn.once('close', () => reject(Error('SSH 连接已关闭。')));
    conn.connect(options);
  }).catch(error => { conn.end(); throw Error(`SSH 连接失败：${error.message}`); });
  let sftp;
  try {
    sftp = await new Promise((resolve, reject) => conn.sftp((error, client) => error ? reject(error) : resolve(client)));
    const root = await call(sftp, 'realpath', profile.root);
    const stat = await call(sftp, 'stat', root);
    if (!stat.isDirectory()) throw Error('远程项目路径不是文件夹。');
    profile.root = root;
    return { profile, conn, sftp, display: `${profile.username}@${profile.host}:${profile.root}`,
      close: () => conn.end() };
  } catch (error) { conn.end(); throw error; }
}

async function executeTool(session, name, args, approve, signal) {
  if (signal?.aborted) throw Error('已停止。');
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('工具参数格式不正确。');
  const { sftp, conn, profile } = session;
  const root = profile.root, os = profile.os;
  if (name === 'list_files') {
    const dir = await safePath(sftp, root, args.path, os);
    const stat = await call(sftp, 'stat', dir);
    if (!stat.isDirectory()) throw Error('目标不是文件夹。');
    const entries = (await call(sftp, 'readdir', dir)).slice(0, 200);
    return { result: entries.map(item => `${item.attrs.isDirectory() ? '[目录]' : item.attrs.isSymbolicLink() ? '[链接]' : '[文件]'} ${item.filename}`).join('\n') || '(空目录)' };
  }
  if (name === 'read_file') {
    const file = await safePath(sftp, root, args.path, os);
    const content = await readText(sftp, file);
    if (!args.start_line && !args.max_lines && content.length <= MAX_OUTPUT) return { result: content };
    const lines = content.split('\n');
    const start = Number.isInteger(args.start_line) && args.start_line > 0 ? args.start_line : 1;
    const count = Number.isInteger(args.max_lines) && args.max_lines > 0 ? Math.min(args.max_lines, 300) : 200;
    if (start > lines.length) throw Error(`文件只有 ${lines.length} 行。`);
    const selected = lines.slice(start - 1, start - 1 + count).join('\n');
    const excerpt = selected.slice(0, MAX_OUTPUT - 100);
    return { result: `第 ${start}–${Math.min(lines.length, start + count - 1)} 行，共 ${lines.length} 行：\n${excerpt}${selected.length > excerpt.length ? '\n[输出已截断，请缩小行数]' : ''}` };
  }
  if (name === 'replace_text' || name === 'write_file') {
    const file = await safePath(sftp, root, args.path, os, name === 'replace_text');
    if (file === root) throw Error('不能覆盖项目目录。');
    const stat = await call(sftp, 'stat', file).catch(error => {
      if (['ENOENT', 'NO_SUCH_FILE', 2].includes(error.code)) return null;
      throw error;
    });
    if (stat && !stat.isFile()) throw Error('目标不是普通文件。');
    if (name === 'replace_text' && !stat) throw Error('文件不存在。');
    const before = stat ? await readText(sftp, file) : null;
    let after;
    if (name === 'replace_text') {
      if (typeof args.old_text !== 'string' || !args.old_text || typeof args.new_text !== 'string') throw Error('替换内容无效。');
      if (before.split(args.old_text).length !== 2) throw Error('旧文本必须在文件中恰好出现一次。');
      after = before.replace(args.old_text, args.new_text);
    } else after = args.content;
    if (typeof after !== 'string' || Buffer.byteLength(after) > MAX_FILE) throw Error('写入内容必须是小于 128 KB 的文本。');
    const title = name === 'replace_text' ? '修改远程文件' : stat ? '覆盖远程文件' : '创建远程文件';
    const allowed = await approve(title, `远程主机：${profile.username}@${profile.host}\n项目：${root}\n文件：${args.path}\n\n${name === 'replace_text' ? `原文：\n${String(args.old_text).slice(0, 1200)}\n\n替换为：\n${String(args.new_text).slice(0, 1200)}` : `新内容（前 1200 字）：\n${after.slice(0, 1200)}`}`);
    if (!allowed) return { denied: true, result: '用户取消了远程文件修改。' };
    if (signal?.aborted) throw Error('已停止。');
    await safePath(sftp, root, args.path, os, false);
    const now = await call(sftp, 'stat', file).catch(error => {
      if (['ENOENT', 'NO_SUCH_FILE', 2].includes(error.code)) return null;
      throw error;
    });
    if (!!now !== !!stat || (stat && await readText(sftp, file) !== before)) throw Error('确认期间远程文件已变化，请重新读取。');
    await mkdirParents(sftp, root, file, os);
    await writeText(sftp, file, after);
    return { result: `已写入远程文件 ${args.path}` };
  }
  if (name === 'run_command') {
    if (typeof args.command !== 'string' || !args.command.trim() || args.command.length > 2000) throw Error('命令不能为空或超过 2000 字。');
    const allowed = await approve('运行远程命令', `远程主机：${profile.username}@${profile.host}\n项目目录：${root}\n\n${os === 'windows' ? 'PowerShell' : 'Shell'} 命令：\n${args.command}\n\n命令将使用远程账号权限运行。`);
    if (!allowed) return { denied: true, result: '用户取消了远程命令。' };
    return { result: await execRemote(conn, profile, args.command, signal) };
  }
  throw Error(`不支持的工具：${name}`);
}

module.exports = { validateProfile, inside, relativePath, safePath, remoteCommand, connect, executeTool };
