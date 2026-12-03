const assert = require('node:assert/strict');
const http = require('node:http');
const { generateImage, isImageModel } = require('../core.cjs');

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  assert.equal(req.url, '/v1/images/generations');
  assert.equal(req.method, 'POST');
  assert.equal(req.headers.authorization, 'Bearer image-test');
  const payload = JSON.parse(body);
  assert.equal(payload.model, 'gpt-image-2');
  assert.equal(payload.prompt, 'a blue switch');
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ data: [{ b64_json: png }] }));
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    assert.equal(isImageModel('gpt-image-2'), true);
    assert.equal(isImageModel('gpt-6-sol'), false);
    const result = await generateImage({ apiBase: 'http://127.0.0.1:' + server.address().port, apiKey: 'image-test', model: 'gpt-image-2' }, 'a blue switch');
    assert.equal(result.mime, 'image/png');
    assert.equal(result.bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    await assert.rejects(generateImage({ apiBase: 'http://127.0.0.1:' + server.address().port, model: 'gpt-6-sol' }, 'test'), /不是图片生成模型/);
    console.log('PASS: image model endpoint, payload, Base64 PNG validation, text model guard');
  } finally { server.close(); }
})().catch(error => { console.error(error); process.exit(1); });
