const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns').promises;
const net = require('node:net');

function privateAddress(ip) {
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (net.isIP(ip) === 4) {
    const p = ip.split('.').map(Number);
    return p[0] === 10 || p[0] === 127 || p[0] === 192 && p[1] === 168 ||
      p[0] === 172 && p[1] >= 16 && p[1] <= 31 ||
      p[0] === 169 && p[1] === 254 || p[0] === 100 && p[1] >= 64 && p[1] <= 127;
  }
  return ip === '::1' || /^(fc|fd|fe[89ab])/i.test(ip);
}

function normalize(value) {
  let u;
  try { u = new URL(String(value).trim()); }
  catch { throw Error('请填写完整地址，例如 http://192.168.1.100:8000/v1'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash)
    throw Error('地址只支持 HTTP/HTTPS，不能包含账号、查询参数或 #。');
  u.pathname = u.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  if (!u.pathname || u.pathname === '/') u.pathname = '/v1';
  return u.toString().replace(/\/$/, '');
}

function safeDetail(value, apiKey) {
  if (typeof value !== 'string') return '';
  let text = value.replace(/[\r\n\t\x00-\x1f]+/g, ' ').slice(0, 1000);
  if (apiKey) text = text.split(apiKey).join('[已隐藏的 Key]');
  return text.replace(/Bearer\s+\S+/gi, 'Bearer [已隐藏]')
    .replace(/sk-[A-Za-z0-9_-]{12,}/gi, '[已隐藏的 Key]')
    .replace(/https?:\/\/\S+/gi, '[地址已隐藏]')
    .trim().slice(0, 350);
}

function apiError(status, route, headers, body, apiKey) {
  const hints = {
    400: '请求参数被拒绝。请核对模型名称、接口路径，以及网关是否支持流式输出',
    401: '服务端拒绝认证。请核对 Key 是否有效、是否属于这个网关，以及网关是否要求 Bearer 认证',
    403: '服务端拒绝访问，请核对账号或模型权限',
    404: '接口路径不存在，请核对 API 地址；模型列表也可能未开放',
    429: '模型繁忙，请稍后重试',
  };
  let data;
  try { data = JSON.parse(body); } catch { /* 不展示 HTML 或纯文本错误页。 */ }
  const error = data?.error;
  const detailText = typeof error === 'string' ? error : error?.message || data?.message || data?.detail ||
    (String(headers['content-type'] || '').startsWith('text/plain') ? body : '');
  const detail = safeDetail(detailText, apiKey);
  const code = safeDetail(error?.code || data?.code, apiKey).replace(/[^\w.-]/g, '').slice(0, 80);
  const requestId = ['x-request-id', 'x-correlation-id', 'x-trace-id']
    .map(k => headers[k]).find(v => typeof v === 'string' && /^[\w.-]{1,100}$/.test(v));
  const message = `HTTP ${status}（${route}）：${hints[status] || '模型服务未正常响应'}。` +
    (detail ? `服务端信息：${detail}。` : '') +
    (code ? `错误码：${code}。` : '') +
    (requestId ? `请求编号：${requestId}。` : '');
  const result = Error(message);
  result.status = status;
  result.diagnostic = `HTTP ${status} ${route}` +
    (code ? ` code=${code}` : '') + (requestId ? ` requestId=${requestId}` : '');
  return result;
}

function networkError(error, signal) {
  const code = String(error?.code || 'UNKNOWN').replace(/[^A-Z0-9_]/g, '').slice(0, 60);
  const messages = {
    ENOTFOUND: '无法解析服务器名称，请检查内网 DNS 或 VPN。',
    EAI_AGAIN: 'DNS 暂时不可用，请稍后重试。',
    ECONNREFUSED: '服务器拒绝连接，请检查地址和端口。',
    ETIMEDOUT: '连接超时，请检查内网路由、防火墙和服务状态。',
    ECONNRESET: '连接被服务端中断，请检查网关日志。',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'HTTPS 证书无法验证，请让管理员检查证书链。',
    SELF_SIGNED_CERT_IN_CHAIN: 'HTTPS 证书链包含未受信任的证书，请让管理员安装受信任的证书。',
    CERT_HAS_EXPIRED: 'HTTPS 证书已过期，请联系管理员更新证书。',
    ERR_TLS_CERT_ALTNAME_INVALID: 'HTTPS 证书与服务器名称不匹配，请联系管理员。',
  };
  const result = Error(signal?.aborted ? '请求已停止或超时。' :
    messages[code] || '连接失败，请检查内网地址、服务端口及 HTTPS 证书。');
  result.diagnostic = `network code=${code}`;
  return result;
}

async function request(config, route, payload, signal) {
  const u = new URL(normalize(config.apiBase) + route);
  const hostname = u.hostname.replace(/^\[|\]$/g, '');
  let addresses;
  try { addresses = await dns.lookup(hostname, { all: true }); }
  catch (error) { throw networkError(error, signal); }
  if (!addresses.length || addresses.some(x => !privateAddress(x.address)))
    throw Error('仅允许内网、回环和专用地址。该地址解析到公网，已阻止连接。');
  const selected = addresses[0];
  const body = payload == null ? null : JSON.stringify(payload);
  const headers = {
    Accept: payload?.stream ? 'text/event-stream' : 'application/json',
    ...(body === null ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }),
    ...(config.apiKey ? { Authorization: 'Bearer ' + config.apiKey } : {}),
  };
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? https : http).request(u, {
      method: body === null ? 'GET' : 'POST', signal, headers,
      lookup: (_host, opts, cb) => opts?.all ? cb(null, [selected]) : cb(null, selected.address, selected.family),
    }, res => {
      if (res.statusCode >= 200 && res.statusCode < 300) { resolve(res); return; }
      const chunks = [];
      let bytes = 0;
      const fail = () => reject(apiError(res.statusCode, route, res.headers, Buffer.concat(chunks).toString('utf8'), config.apiKey));
      res.on('data', chunk => {
        if (bytes >= 8192) return;
        chunks.push(chunk.subarray(0, 8192 - bytes));
        bytes += chunk.length;
      });
      res.on('end', fail);
      res.on('error', fail);
    });
    req.on('error', error => reject(networkError(error, signal)));
    if (body !== null) req.write(body);
    req.end();
  });
}

async function complete(config, messages, onToken, signal) {
  const res = await request(config, '/chat/completions', {
    model: config.model,
    messages: [...(config.systemPrompt ? [{ role: 'system', content: config.systemPrompt }] : []), ...messages],
    stream: config.stream !== false,
  }, signal);
  res.setEncoding('utf8');
  let total = 0;
  const emit = text => {
    if (typeof text !== 'string') return;
    total += text.length;
    if (total > 2000000) { res.destroy(); throw Error('回答过长，已停止。'); }
    onToken(text);
  };
  if (!(res.headers['content-type'] || '').includes('text/event-stream')) {
    let raw = '';
    for await (const chunk of res) {
      raw += chunk;
      if (raw.length > 4000000) { res.destroy(); throw Error('响应过大。'); }
    }
    let data;
    try { data = JSON.parse(raw); }
    catch { throw Error('响应格式不兼容：服务端没有返回 JSON。'); }
    if (typeof data.choices?.[0]?.message?.content !== 'string')
      throw Error('响应格式不兼容：没有 choices[0].message.content。');
    emit(data.choices[0].message.content);
    return;
  }
  let buffer = '', lines = [];
  function event() {
    if (!lines.length) return;
    const source = lines.join('\n');
    lines = [];
    if (source === '[DONE]') return;
    let data;
    try { data = JSON.parse(source); }
    catch { throw Error('流式响应格式不正确。'); }
    if (data.error) throw Error('模型在生成过程中返回错误，请联系模型管理员。');
    emit(data.choices?.[0]?.delta?.content);
  }
  function line(value) {
    if (!value) event();
    else if (value.startsWith('data:')) lines.push(value.slice(5).trimStart());
  }
  try {
    for await (const chunk of res) {
      buffer += chunk;
      if (buffer.length > 4000000) throw Error('流式数据过大。');
      let i;
      while ((i = buffer.indexOf('\n')) !== -1) {
        line(buffer.slice(0, i).replace(/\r$/, ''));
        buffer = buffer.slice(i + 1);
      }
    }
    if (buffer) line(buffer.replace(/\r$/, ''));
    event();
  } finally { res.destroy(); }
}

function isImageModel(model) {
  return /^(gpt-image(?:-|$)|chatgpt-image(?:-|$))/i.test(String(model || ''));
}

async function generateImage(config, prompt, signal) {
  if (!isImageModel(config.model)) throw Error('当前模型不是图片生成模型。');
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 10000)
    throw Error('图片描述不能为空，且不能超过 10000 字。');
  const res = await request(config, '/images/generations', {
    model: config.model,
    prompt: prompt.trim(),
    n: 1,
  }, signal);
  const chunks = [];
  let length = 0;
  for await (const chunk of res) {
    length += chunk.length;
    if (length > 50 * 1024 * 1024) {
      res.destroy();
      throw Error('图片响应超过 50 MB，已停止接收。');
    }
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Error('图片接口没有返回有效 JSON。'); }
  const item = data?.data?.[0];
  if (typeof item?.b64_json !== 'string') {
    if (item?.url) throw Error('图片接口只返回了网址；当前离线客户端需要返回 b64_json 图片数据。');
    throw Error('图片接口没有返回 data[0].b64_json。');
  }
  const encoded = item.b64_json;
  if (!encoded || encoded.length > 45 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
    throw Error('图片数据不是有效的 Base64，或大小超过限制。');
  const bytes = Buffer.from(encoded, 'base64');
  let mime;
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) mime = 'image/png';
  else if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) mime = 'image/jpeg';
  else if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') mime = 'image/webp';
  else throw Error('图片格式不受支持；仅支持 PNG、JPEG、WebP。');
  return { bytes, mime };
}

module.exports = { normalize, privateAddress, request, complete, isImageModel, generateImage };
