const assert=require('node:assert/strict'),http=require('node:http');
const core=require('../core.cjs');
(async()=>{
assert.equal(core.normalize('http://127.0.0.1:123/chat/completions'),'http://127.0.0.1:123/v1');
for(const ip of ['127.0.0.1','10.0.0.1','192.168.1.2','172.16.0.1','::1'])assert(core.privateAddress(ip));
for(const ip of ['8.8.8.8','172.32.0.1','1.1.1.1'])assert(!core.privateAddress(ip));
const server=http.createServer(async(req,res)=>{let raw='';for await(const c of req)raw+=c;if(req.url==='/v1/models'){res.end(JSON.stringify({data:[{id:'test-model'}]}));return;}const body=JSON.parse(raw);assert.equal(req.headers.authorization,'Bearer local-test');if(body.model==='error'){res.writeHead(401);res.end();return;}if(!body.stream){res.end(JSON.stringify({choices:[{message:{content:'离线测试成功'}}]}));return;}res.writeHead(200,{'Content-Type':'text/event-stream'});const data=Buffer.from('data: '+JSON.stringify({choices:[{delta:{content:'中文流式正常'}}]})+'\r\n\r\ndata: [DONE]\r\n\r\n');for(let i=0;i<data.length;i+=2)res.write(data.subarray(i,i+2));res.end();});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const config={apiBase:'http://127.0.0.1:'+server.address().port,apiKey:'local-test',model:'test-model'};
try{let text='';await core.complete(config,[{role:'user',content:'测试'}],t=>text+=t);assert.equal(text,'中文流式正常');text='';await core.complete({...config,stream:false},[],t=>text+=t);assert.equal(text,'离线测试成功');await assert.rejects(core.complete({...config,model:'error'},[],()=>{}),/HTTP 401（\/chat\/completions）：服务端拒绝认证/);await assert.rejects(core.request({apiBase:'http://8.8.8.8'},'/models'),/公网/);console.log('PASS: normalization, private address policy, fragmented UTF8 SSE, JSON, authentication errors, public endpoint blocked');}finally{server.close();}
})().catch(e=>{console.error(e);process.exit(1)});
