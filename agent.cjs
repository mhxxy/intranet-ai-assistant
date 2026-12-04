const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const core = require('./core.cjs');

const execFileAsync = promisify(execFile);
const MAX_FILE = 128 * 1024;
const MAX_OUTPUT = 32 * 1024;

const tools = [
  { type: 'function', function: { name: 'list_files', description: '列出项目目录中的文件和子目录。path 为相对路径，空字符串表示项目根目录。', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'read_file', description: '读取项目内的 UTF-8 文本文件，单个文件上限 128 KB。可指定起始行和行数分段读取。', parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'integer' }, max_lines: { type: 'integer' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'replace_text', description: '在项目文件中把唯一匹配的旧文本替换为新文本。写入前用户会确认。', parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'] } } },
  { type: 'function', function: { name: 'write_file', description: '创建或完整覆盖项目内的 UTF-8 文本文件。写入前用户会确认。', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'run_command', description: '在项目根目录运行一条 PowerShell 命令，最长 60 秒。运行前用户会确认。', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } },
];

function workspace(root) {
  if (typeof root !== 'string' || !root) throw Error('请先选择项目文件夹。');
  const real = fs.realpathSync.native(root);
  if (!fs.statSync(real).isDirectory()) throw Error('项目路径不是文件夹。');
  return real;
}

function within(root, target) {
  const a = path.resolve(root).toLowerCase();
  const b = path.resolve(target).toLowerCase();
  return b === a || b.startsWith(a.endsWith(path.sep) ? a : a + path.sep);
}

function hasEntry(file) {
  try { fs.lstatSync(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function resolvePath(root, relative, mustExist = true) {
  if (typeof relative !== 'string' || relative.length > 500 || relative.includes('\0') ||
      path.isAbsolute(relative) || path.win32.isAbsolute(relative) || relative.includes(':'))
    throw Error('只能使用项目内的相对路径。');
  const target = path.resolve(root, relative || '.');
  if (!within(root, target)) throw Error('路径超出所选项目目录。');
  let existing = target;
  while (!hasEntry(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  if (mustExist && existing !== target) throw Error('文件或目录不存在。');
  let real;
  try { real = fs.realpathSync.native(existing); }
  catch { throw Error('路径包含无法解析的链接。'); }
  if (!within(root, real)) throw Error('路径通过链接指向项目目录之外。');
  return target;
}

function readText(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw Error('目标不是普通文件。');
  if (stat.size > MAX_FILE) throw Error('文件超过 128 KB，请缩小读取范围。');
  const bytes = fs.readFileSync(file);
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw Error('文件不是有效的 UTF-8 文本。'); }
  const content = bytes.toString('utf8');
  if (content.includes('\0')) throw Error('不能读取二进制文件。');
  return content;
}

function preview(value) { return String(value).slice(0, 1200); }

async function executeTool(root, name, args, approve, signal) {
  if (signal?.aborted) throw Error('已停止。');
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('工具参数格式不正确。');
  if (name === 'list_files') {
    const dir = resolvePath(root, args.path);
    if (!fs.statSync(dir).isDirectory()) throw Error('目标不是文件夹。');
    const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 200);
    return { result: entries.map(item => `${item.isDirectory() ? '[目录]' : item.isSymbolicLink() ? '[链接]' : '[文件]'} ${item.name}`).join('\n') || '(空目录)' };
  }
  if (name === 'read_file') {
    const file = resolvePath(root, args.path);
    const content = readText(file);
    if (!args.start_line && !args.max_lines && content.length <= MAX_OUTPUT) return { result: content };
    const lines = content.split('\n');
    const start = Number.isInteger(args.start_line) && args.start_line > 0 ? args.start_line : 1;
    const count = Number.isInteger(args.max_lines) && args.max_lines > 0 ? Math.min(args.max_lines, 300) : 200;
    if (start > lines.length) throw Error(`文件只有 ${lines.length} 行。`);
    const selected = lines.slice(start - 1, start - 1 + count).join('\n');
    const excerpt = selected.slice(0, MAX_OUTPUT - 100);
    return { result: `第 ${start}–${Math.min(lines.length, start + count - 1)} 行，共 ${lines.length} 行：\n${excerpt}${selected.length > excerpt.length ? '\n[输出已截断，请缩小行数]' : ''}` };
  }
  if (name === 'replace_text') {
    const file = resolvePath(root, args.path);
    if (typeof args.old_text !== 'string' || !args.old_text || typeof args.new_text !== 'string') throw Error('替换内容无效。');
    const before = readText(file);
    if (before.split(args.old_text).length !== 2) throw Error('旧文本必须在文件中恰好出现一次。');
    const after = before.replace(args.old_text, args.new_text);
    if (Buffer.byteLength(after) > MAX_FILE) throw Error('修改后文件超过 128 KB。');
    const allowed = await approve('修改文件', `文件：${args.path}\n\n原文：\n${preview(args.old_text)}\n\n替换为：\n${preview(args.new_text)}`);
    if (!allowed) return { denied: true, result: '用户取消了文件修改。' };
    if (signal?.aborted) throw Error('已停止。');
    if (readText(resolvePath(root, args.path)) !== before) throw Error('确认期间文件已变化，请重新读取后再修改。');
    fs.writeFileSync(file, after, 'utf8');
    return { result: `已修改 ${args.path}` };
  }
  if (name === 'write_file') {
    if (typeof args.content !== 'string' || Buffer.byteLength(args.content) > MAX_FILE) throw Error('写入内容必须是小于 128 KB 的文本。');
    const file = resolvePath(root, args.path, false);
    if (file === root) throw Error('不能覆盖项目目录。');
    const exists = hasEntry(file);
    if (exists && !fs.statSync(file).isFile()) throw Error('目标不是普通文件。');
    const before = exists ? readText(file) : null;
    const allowed = await approve(exists ? '覆盖文件' : '创建文件', `文件：${args.path}\n新内容（前 1200 字）：\n${preview(args.content)}`);
    if (!allowed) return { denied: true, result: '用户取消了文件写入。' };
    if (signal?.aborted) throw Error('已停止。');
    resolvePath(root, args.path, false);
    if (exists && readText(file) !== before) throw Error('确认期间文件已变化，请重新读取后再修改。');
    if (!exists && hasEntry(file)) throw Error('确认期间文件已出现，请重新检查后再写入。');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, args.content, 'utf8');
    return { result: `已写入 ${args.path}` };
  }
  if (name === 'run_command') {
    if (typeof args.command !== 'string' || !args.command.trim() || args.command.length > 2000) throw Error('命令不能为空或超过 2000 字。');
    const allowed = await approve('运行命令', `项目目录：${root}\n\nPowerShell 命令：\n${args.command}`);
    if (!allowed) return { denied: true, result: '用户取消了命令执行。' };
    if (signal?.aborted) throw Error('已停止。');
    try {
      const { stdout, stderr } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', args.command], { cwd: root, timeout: 60000, maxBuffer: MAX_OUTPUT, windowsHide: true, signal });
      return { result: `退出码：0\n输出：\n${stdout}\n错误输出：\n${stderr}`.slice(0, MAX_OUTPUT) };
    } catch (error) {
      if (signal?.aborted) throw Error('已停止。');
      return { result: `退出码：${error.code || '错误'}\n输出：\n${error.stdout || ''}\n错误输出：\n${error.stderr || error.message}`.slice(0, MAX_OUTPUT) };
    }
  }
  throw Error(`不支持的工具：${name}`);
}

async function runAgent(config, history, root, onStatus, approve, signal, request = core.request, remoteExecutor) {
  const remote = root && typeof root === 'object' && root.kind === 'remote';
  const project = remote ? root : workspace(root);
  if (remote && (!remoteExecutor || !project.display || !['linux', 'windows'].includes(project.os))) throw Error('远程工作空间未连接。');
  if (!Array.isArray(history) || !history.length || history.length > 40 ||
      history.some(m => !['user', 'assistant'].includes(m.role) || typeof m.content !== 'string'))
    throw Error('对话记录格式不正确。');
  const messages = [
    { role: 'system', content: `你是编程 Agent。${remote ? `远程 ${project.os === 'windows' ? 'Windows' : 'Linux'} 工作空间：${project.display}` : `本地 Windows 项目目录：${project}`}。可通过工具查看项目、修改文本文件、运行命令；所有文件工具路径必须为项目内相对路径，使用 / 分隔。run_command 使用${remote && project.os === 'linux' ? ' Linux Shell' : ' PowerShell'}。修改文件或运行命令前，客户端会要求用户确认。用户拒绝后停止，不要假装操作完成。先检查相关代码，再做最小修改，验证后清楚报告结果。不得虚构文件内容、命令结果或已完成的操作。` },
    ...history.slice(-24),
  ];
  for (let turn = 0; turn < 16; turn++) {
    if (signal?.aborted) throw Error('已停止。');
    onStatus('正在询问内网模型…');
    const response = await request(config, '/chat/completions', {
      model: config.model, messages, tools: remote && project.os === 'linux' ? tools.map(item => item.function.name === 'run_command' ? { ...item, function: { ...item.function, description: item.function.description.replace('PowerShell', 'Linux Shell') } } : item) : tools, tool_choice: 'auto', stream: false,
    }, signal);
    let raw = '';
    for await (const chunk of response) {
      raw += chunk;
      if (raw.length > 4 * 1024 * 1024) throw Error('模型响应过大。');
    }
    let message;
    try { message = JSON.parse(raw).choices?.[0]?.message; }
    catch { throw Error('模型没有返回有效 JSON。'); }
    if (!message || typeof message !== 'object') throw Error('模型响应缺少 message。');
    const calls = message.tool_calls;
    if (!Array.isArray(calls) || !calls.length) {
      if (typeof message.content !== 'string' || !message.content.trim()) throw Error('模型没有返回正文或工具调用。');
      return message.content;
    }
    if (calls.length > 6) throw Error('一次请求的工具调用过多。');
    messages.push({ role: 'assistant', content: typeof message.content === 'string' ? message.content : null, tool_calls: calls });
    for (const call of calls) {
      const name = call?.function?.name;
      if (typeof call?.id !== 'string' || typeof name !== 'string' || typeof call?.function?.arguments !== 'string') throw Error('模型工具调用格式不正确。');
      onStatus(`正在执行 ${name}…`);
      let result;
      try {
        const args = JSON.parse(call.function.arguments);
        result = await (remote ? remoteExecutor(project, name, args, approve, signal) : executeTool(project, name, args, approve, signal));
      } catch (error) {
        if (signal?.aborted) throw Error('已停止。');
        result = { result: `工具执行失败：${error.message}` };
      }
      onStatus(`${name}：${result.denied ? '用户已取消' : '已完成'}`);
      if (result.denied) return '你取消了这项操作，我已停止继续执行。';
      messages.push({ role: 'tool', tool_call_id: call.id, content: result.result.slice(0, MAX_OUTPUT) });
    }
  }
  throw Error('Agent 已达到 16 轮工具调用上限，请拆分任务继续。');
}

module.exports = { tools, workspace, resolvePath, executeTool, runAgent };
