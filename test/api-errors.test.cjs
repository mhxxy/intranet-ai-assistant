const assert = require('node:assert/strict');
const http = require('node:http');
const { complete } = require('../core.cjs');

const secret = 'private-test-token-123456';
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  assert.equal(req.url, '/v1/chat/completions');
  assert.equal(req.method, 'POST');
  assert.equal(req.headers.authorization, 'Bearer ' + secret);
  assert.equal(Number(req.headers['content-length']), Buffer.byteLength(body));
  assert.equal(req.headers['transfer-encoding'], undefined);
  assert.equal(req.headers.accept, 'text/event-stream');
  res.writeHead(400, {
    'Content-Type': 'application/json',
    'X-Request-ID': 'req-400-test',
  });
  res.end(JSON.stringify({
    error: { message: 'Unknown model; received key ' + secret, code: 'model_not_found' },
  }));
});

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const config = {
      apiBase: 'http://127.0.0.1:' + server.address().port + '/v1',
      apiKey: secret,
      model: 'missing-model',
    };
    await assert.rejects(
      complete(config, [{ role: 'user', content: 'private chat text' }], () => {}),
      error => {
        assert.match(error.message, /HTTP 400/);
        assert.match(error.message, /Unknown model/);
        assert.match(error.message, /model_not_found/);
        assert.match(error.message, /req-400-test/);
        assert.doesNotMatch(error.message, new RegExp(secret));
        assert.equal(error.diagnostic, 'HTTP 400 /chat/completions code=model_not_found requestId=req-400-test');
        assert.doesNotMatch(error.diagnostic, /private chat text/);
        return true;
      },
    );
    console.log('PASS: fixed Content-Length, structured 400 detail, request ID, redacted diagnostics');
  } finally {
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
