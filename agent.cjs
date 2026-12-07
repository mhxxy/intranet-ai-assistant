const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const core = require('./core.cjs');

const execFileAsync = promisify(execFile);
const MAX_FILE = 1024 * 1024;
const MAX_OUTPUT = 32 * 1024;
const TEMP_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_TEMP_ENTRIES = 10000;

const tools = [
  { type: 'function', function: { name: 'list_files', description: '列出项目目录中的文件和子目录。path 为相对路径，空字符串表示项目根目录。', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'read_file', description: '读取项目内的 UTF-8 文本文件，单个文件上限 1 MB。可指定起始行和行数分段读取。', parameters: { type: 'object', properties: { path: { type: 'string' }, start_line: { type: 'integer' }, max_lines: { type: 'integer' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'replace_text', description: '在项目文件中把唯一匹配的旧文本替换为新文本。写入前用户会确认。', parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'] } } },
  { type: 'function', function: { name: 'write_file', description: '创建或完整覆盖项目内最多 1 MB 的 UTF-8 文本文件。写入前用户会确认。', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'run_command', description: '在项目根目录运行一条 PowerShell 命令。长代码请用 write_file 分文件写入；命令运行前用户会确认，可手动停止。', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } },
];
const computerTools = [
  { type: 'function', function: { name: 'inspect_storage', description: '只读检查本机系统盘的总容量、可用空间，以及当前用户临时文件中超过 24 小时的可清理候选。不会删除文件。', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'clean_user_temp', description: '仅删除当前用户临时目录中超过 24 小时的普通文件；跳过链接、最近使用的文件和无法删除的文件。执行前用户会看到候选数量并确认。', parameters: { type: 'object', properties: {} } } },
  { type: 'function', function: { name: 'empty_recycle_bin', description: '清空本机系统盘的回收站。执行前用户会确认；回收站内容无法通过此操作恢复。', parameters: { type: 'object', properties: {} } } },
  ...tools.map(item => ({
    ...item, function: { ...item.function, description: item.function.description.replaceAll('项目目录', '本机系统盘').replaceAll('项目内', '本机系统盘内').replaceAll('项目根目录', '本机系统盘根目录') }
  })),
];

function diskSpace(root) {
  const stats = fs.statfsSync(root, { bigint: true });
  return { total: stats.blocks * stats.bsize, free: stats.bavail * stats.bsize };
}

function megabytes(bytes) { return `${(Number(bytes) / 1024 / 1024).toFixed(1)} MB`; }

function oldTempFiles(root, tempDir, now = Date.now()) {
  const realRoot = workspace(root);
  const realTemp = workspace(tempDir);
  if (!within(realRoot, realTemp) || realTemp === realRoot) throw Error('临时目录不在本机系统盘的独立目录内。');
  const pending = [{ dir: realTemp, depth: 0 }], candidates = [];
  let seen = 0, truncated = false, skipped = 0;
  const cutoff = now - TEMP_AGE_MS;
  while (pending.length) {
    const { dir, depth } = pending.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
    catch { skipped++; continue; }
    for (const entry of entries) {
      if (++seen > MAX_TEMP_ENTRIES) { truncated = true; pending.length = 0; break; }
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) { skipped++; continue; }
      if (entry.isDirectory()) {
        if (depth < 12) pending.push({ dir: file, depth: depth + 1 });
        else skipped++;
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        const stat = fs.lstatSync(file);
        if (stat.isFile() && stat.mtimeMs < cutoff && within(realTemp, fs.realpathSync.native(file)))
          candidates.push({ file, size: stat.size });
      } catch { skipped++; }
    }
  }
  return { root: realTemp, candidates, bytes: candidates.reduce((sum, item) => sum + item.size, 0), truncated, skipped, cutoff };
}

async function executeComputerTool(computer, name, args, approve, signal) {
  if (signal?.aborted) throw Error('已停止。');
  if (!computer || computer.kind !== 'computer') throw Error('本机工作对象无效。');
  const root = workspace(computer.root);
  if (name === 'inspect_storage') {
    const space = diskSpace(root);
    const scan = oldTempFiles(root, computer.tempDir || os.tmpdir());
    return { result: `本机盘符：${root}\n总容量：${megabytes(space.total)}\n可用空间：${megabytes(space.free)}\n当前用户临时文件（超过 24 小时）：${scan.candidates.length} 个，约 ${megabytes(scan.bytes)}${scan.truncated ? '\n扫描达到 10000 项上限，实际可能更多。' : ''}\n回收站可单独清理；个人目录和下载文件未列为自动清理对象。` };
  }
  if (name === 'clean_user_temp') {
    const scan = oldTempFiles(root, computer.tempDir || os.tmpdir());
    const allowed = await approve('清理本机临时文件', `仅处理：${scan.root}\n候选：${scan.candidates.length} 个超过 24 小时的普通文件，约 ${megabytes(scan.bytes)}。\n跳过链接、最近使用和无法删除的文件；不处理下载或文档目录。`);
    if (!allowed) return { denied: true, result: '用户取消了临时文件清理。' };
    const before = diskSpace(root).free;
    let removed = 0, failed = 0, bytes = 0;
    for (const item of scan.candidates) {
      if (signal?.aborted) throw Error('已停止。');
      try {
        const stat = fs.lstatSync(item.file);
        if (!stat.isFile() || stat.mtimeMs >= scan.cutoff || !within(scan.root, fs.realpathSync.native(item.file))) { failed++; continue; }
        fs.unlinkSync(item.file); removed++; bytes += stat.size;
      } catch { failed++; }
    }
    const after = diskSpace(root).free;
    return { result: `临时文件已删除 ${removed} 个，文件大小合计 ${megabytes(bytes)}；跳过或失败 ${failed + scan.skipped} 个。\n清理前可用：${megabytes(before)}；清理后可用：${megabytes(after)}；实际增加：${megabytes(after - before)}。${scan.truncated ? '\n扫描达到 10000 项上限，可再次检查。' : ''}` };
  }
  if (name === 'empty_recycle_bin') {
    if (!/^[A-Za-z]:\\$/.test(root)) throw Error('仅支持本机盘符的回收站。');
    const drive = root[0].toUpperCase();
    const allowed = await approve('清空本机回收站', `将清空 ${drive}: 盘当前用户的回收站；其中的文件无法通过回收站恢复。`);
    if (!allowed) return { denied: true, result: '用户取消了清空回收站。' };
    const before = diskSpace(root).free;
    try {
      await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Clear-RecycleBin -DriveLetter ${drive} -Force -ErrorAction Stop`], { timeout: 60000, maxBuffer: MAX_OUTPUT, windowsHide: true, signal });
    } catch (error) { throw Error(`清空回收站失败：${String(error.stderr || error.message).slice(0, 300)}`); }
    const after = diskSpace(root).free;
    return { result: `已清空 ${drive}: 盘当前用户回收站。清理前可用：${megabytes(before)}；清理后可用：${megabytes(after)}；实际增加：${megabytes(after - before)}。` };
  }
  if (!tools.some(item => item.function.name === name)) throw Error(`本机模式不支持的工具：${name}`);
  return executeTool(root, name, args, approve, signal, { computer: true });
}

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
  if (stat.size > MAX_FILE) throw Error('文件超过 1 MB，请拆分文件或缩小读取范围。');
  const bytes = fs.readFileSync(file);
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw Error('文件不是有效的 UTF-8 文本。'); }
  const content = bytes.toString('utf8');
  if (content.includes('\0')) throw Error('不能读取二进制文件。');
  return content;
}


async function executeTool(root, name, args, approve, signal, options = {}) {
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
    if (Buffer.byteLength(after) > MAX_FILE) throw Error('修改后文件超过 1 MB。');
    const allowed = await approve('修改文件', `文件：${args.path}\n\n原文：\n${args.old_text}\n\n替换为：\n${args.new_text}`);
    if (!allowed) return { denied: true, result: '用户取消了文件修改。' };
    if (signal?.aborted) throw Error('已停止。');
    if (readText(resolvePath(root, args.path)) !== before) throw Error('确认期间文件已变化，请重新读取后再修改。');
    fs.writeFileSync(file, after, 'utf8');
    return { result: `已修改 ${args.path}` };
  }
  if (name === 'write_file') {
    if (typeof args.content !== 'string' || Buffer.byteLength(args.content) > MAX_FILE) throw Error('写入内容必须是小于 1 MB 的文本。');
    const file = resolvePath(root, args.path, false);
    if (file === root) throw Error('不能覆盖项目目录。');
    const exists = hasEntry(file);
    if (exists && !fs.statSync(file).isFile()) throw Error('目标不是普通文件。');
    const before = exists ? readText(file) : null;
    const allowed = await approve(exists ? '覆盖文件' : '创建文件', `文件：${args.path}\n新内容：\n${args.content}`);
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
    if (typeof args.command !== 'string' || !args.command.trim() || args.command.length > 32768) throw Error('命令不能为空或超过 32768 字；请把长代码写入文件后再运行。');
    const allowed = await approve(options.computer ? '运行本机命令' : '运行命令', `${options.computer ? '此命令可能读取、修改或删除本机文件，请核对后再允许。\n本机工作目录' : '项目目录'}：${root}\n\nPowerShell 命令：\n${args.command}`);
    if (!allowed) return { denied: true, result: '用户取消了命令执行。' };
    if (signal?.aborted) throw Error('已停止。');
    try {
      const { stdout, stderr } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', args.command], { cwd: root, maxBuffer: MAX_OUTPUT, windowsHide: true, signal });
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
  const computer = root && typeof root === 'object' && root.kind === 'computer';
  const project = remote || computer ? root : workspace(root);
  if (remote && (!remoteExecutor || !project.display || !['linux', 'windows'].includes(project.os))) throw Error('远程工作空间未连接。');
  if (computer) workspace(project.root);
  if (!Array.isArray(history) || !history.length || history.length > 40 ||
      history.some(m => !['user', 'assistant'].includes(m.role) || (typeof m.content !== 'string' && !Array.isArray(m.content))))
    throw Error('对话记录格式不正确。');
  const messages = [
    { role: 'system', content: computer
      ? `你是本机 Windows Agent，工作对象是 ${project.root}。直接处理用户提出的本机任务，不需要 SSH 或项目文件夹。开发项目时先用 list_files/read_file 了解目录，再用 write_file/replace_text 逐个文件实现，完成后用 run_command 验证；不要因为任务较大或命令长度限制就只给出建议。文件工具的路径是系统盘根目录下的相对路径。检查磁盘时优先使用 inspect_storage。清理空间时先调查再行动；clean_user_temp 只处理超过 24 小时的当前用户临时文件，empty_recycle_bin 只清理当前用户回收站。不要删除、移动或修改下载、桌面、文档、图片、视频、浏览器资料或其他个人数据，除非用户针对明确路径和操作确认。命令执行和文件写入会显示具体内容并由用户决定是否允许。不要使用模糊路径、通配符或递归删除处理个人数据。用户拒绝后立即停止。报告实际操作和验证结果，不得虚构。`
      : `你是编程 Agent。${remote ? `远程 ${project.os === 'windows' ? 'Windows' : 'Linux'} 工作空间：${project.display}` : `本地 Windows 项目目录：${project}`}。可通过工具查看项目、修改文本文件、运行命令；所有文件工具路径必须为项目内相对路径，使用 / 分隔。开发较大项目时使用 write_file 分文件完成，不要用单条超长命令生成整个程序。run_command 使用${remote && project.os === 'linux' ? ' Linux Shell' : ' PowerShell'}。修改文件或运行命令前，客户端会要求用户确认。用户拒绝后停止，不要假装操作完成。先检查相关代码，持续实现直到任务完成，验证后清楚报告结果。不得虚构文件内容、命令结果或已完成的操作。` },
    ...history.slice(-24),
  ];
  if(config.systemPrompt)messages[0].content+='\n\n用户配置的 Bot / Skill 指令：\n'+config.systemPrompt;
  const originalInstructions = messages[0].content;
  const disabledTools=new Set(config.disabledTools||[]);
  const enabledTools=(computer?computerTools:tools).filter(item=>!disabledTools.has(item.function.name)).map(item=>remote&&project.os==='linux'&&item.function.name==='run_command'?{...item,function:{...item.function,description:item.function.description.replace('PowerShell','Linux Shell')}}:item);
  const completedWork = [];
  while (true) {
    if (signal?.aborted) throw Error('已停止。');
    // Keep a compact summary of older tool calls so long tasks retain their progress.
    while (messages.length > 60) {
      const firstToolTurn = messages.findIndex((item, index) => index > 1 && item.role === 'assistant' && Array.isArray(item.tool_calls));
      if (firstToolTurn < 0) break;
      const end = firstToolTurn + 1 + messages[firstToolTurn].tool_calls.length;
      if (end >= messages.length) break;
      const old = messages.splice(firstToolTurn, 1 + messages[firstToolTurn].tool_calls.length);
      for (const [index, call] of old[0].tool_calls.entries()) {
        let location = '';
        try { const args = JSON.parse(call.function.arguments); location = args.path || ''; } catch {}
        completedWork.push(`${call.function.name}${location ? ' '+location : ''}: ${String(old[index + 1]?.content || '').slice(0, 160)}`);
      }
      if (completedWork.length > 60) completedWork.splice(0, completedWork.length - 60);
      messages[0].content = originalInstructions + '\n已完成的较早操作摘要：\n' + completedWork.join('\n');
    }
    onStatus('正在询问内网模型…');
    const response = await request(config, '/chat/completions', {
      model: config.model, messages, ...(enabledTools.length?{tools:enabledTools,tool_choice:'auto'}:{}), stream: false,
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
      let result,args;
      try {
        args = JSON.parse(call.function.arguments);
        if(disabledTools.has(name))throw Error('此工具已在本地插件中停用。');
        result = await (remote ? remoteExecutor(project, name, args, approve, signal) : computer ? executeComputerTool(project, name, args, approve, signal) : executeTool(project, name, args, approve, signal));
      } catch (error) {
        if (signal?.aborted) throw Error('已停止。');
        result = { result: `工具执行失败：${error.message}`, error:true };
      }
      onStatus(`${name}：${result.denied ? '用户已取消' : result.error ? '未完成' : '已完成'}`);
      const input = name === 'run_command' ? args?.command : name === 'write_file' ? args?.content :
        name === 'replace_text' ? `原文：\n${args?.old_text || ''}\n\n新文：\n${args?.new_text || ''}` : '';
      const output = String(result.result || '');
      onStatus({ kind: 'tool', name,
        path: typeof args?.path === 'string' ? args.path : '',
        input: String(input || '').slice(0, 12000), inputTruncated: String(input || '').length > 12000,
        output: output.slice(0, 12000), outputTruncated: output.length > 12000,
        root: remote ? '' : computer ? project.root : project,
        denied: !!result.denied, error: !!result.error,
      });
      if (result.denied) return '你取消了这项操作，我已停止继续执行。';
      messages.push({ role: 'tool', tool_call_id: call.id, content: result.result.slice(0, 12000) });
    }
  }
}

module.exports = { tools, computerTools, workspace, resolvePath, executeTool, executeComputerTool, runAgent };
