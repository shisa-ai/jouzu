import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyPublishedTarball } from './published-input.mjs';
import { downloadPublishedInput } from './prepare-published-runtime.mjs';
const bytes=Buffer.from('tarball fixture');
const metadata={name:'jouzu',version:'0.1.18',dist:{tarball:'https://registry.npmjs.org/jouzu/-/jouzu-0.1.18.tgz',integrity:'sha512-'+createHash('sha512').update(bytes).digest('base64')}};
test('registry propagation retries only the missing exact input',async()=>{
 const urls=[], delays=[];
 const responses=[new Response(null,{status:503}),Response.json(metadata),new Response(null,{status:404}),new Response(bytes)];
 const result=await downloadPublishedInput(metadata.version,async(url,options)=>{
  assert.equal(options.redirect,'error');assert.ok(options.signal instanceof AbortSignal);
  urls.push(url);return responses.shift();
 },ms=>delays.push(ms));
 const manifest='https://registry.npmjs.org/jouzu/0.1.18';
 assert.deepEqual(urls,[manifest,manifest,metadata.dist.tarball,metadata.dist.tarball]);
 assert.deepEqual(delays,[5000,5000]);assert.deepEqual(result.bytes,bytes);
});
test('wait for npm metadata and tarball visibility beyond the initial transient retries',async()=>{
 let elapsed=0,metadataReads=0;
 const result=await downloadPublishedInput(metadata.version,url=>{
  const tarball=url===metadata.dist.tarball;
  if(elapsed<(tarball?540000:420000)) return new Response(null,{status:404});
  if(tarball) return new Response(bytes);
  metadataReads++;
  return Response.json(metadata);
 },ms=>{elapsed+=ms;});
 assert.equal(metadataReads,1);assert.deepEqual(result.bytes,bytes);
});
test('a missing version stops after twelve minutes without requesting another version',async()=>{
 let elapsed=0;
 await assert.rejects(downloadPublishedInput(metadata.version,url=>{
  assert.equal(url,'https://registry.npmjs.org/jouzu/0.1.18');
  return new Response(null,{status:404});
 },ms=>{elapsed+=ms;}),/HTTP 404/);
 assert.equal(elapsed,720000);
});
test('other transient retries stop at four attempts; permanent errors fail immediately',async()=>{
 for(const [status,expected] of [[429,4],[502,4],[403,1],[301,1]]){
  let calls=0;const delays=[];
  await assert.rejects(downloadPublishedInput(metadata.version,()=>{calls++;return new Response(null,{status});},ms=>delays.push(ms)),new RegExp(`HTTP ${status}`));
  assert.equal(calls,expected);assert.deepEqual(delays,expected===1?[]:[5000,10000,20000]);
 }
});
test('never retry corrupted bytes, invalid metadata, oversized bodies or redirect errors',async()=>{
 for(const [responses,pattern] of [
  [[Response.json(metadata),new Response('changed')],/integrity mismatch/],
  [[new Response('{')],SyntaxError],[[new Response(Buffer.alloc(1024*1024+1))],/size limit/],
  [[new TypeError('redirect')],/redirect/],
 ]){
  await assert.rejects(downloadPublishedInput(metadata.version,()=>{
   const next=responses.shift();if(next instanceof Error)throw next;return next;
  },()=>assert.fail('unexpected retry')),pattern);
 }
 await assert.rejects(downloadPublishedInput('latest',()=>assert.fail('unexpected download')),/exact release/);
});
test('records the official npm input without a launcher-specific version',()=>{
 const receipt=verifyPublishedTarball(bytes,metadata,'0.1.18');
 assert.equal(receipt.name,'jouzu');assert.equal(receipt.version,'0.1.18');assert.equal(receipt.integrity,metadata.dist.integrity);
});
test('rejects changed bytes and wrong versions',()=>{
 assert.throws(()=>verifyPublishedTarball(Buffer.from('changed'),metadata,'0.1.18'),/integrity mismatch/);
 assert.throws(()=>verifyPublishedTarball(bytes,metadata,'0.1.17'),/identity mismatch/);
});
test('rejects alternative package identities and download sources',()=>{
 assert.throws(()=>verifyPublishedTarball(bytes,{...metadata,name:'jouzu-launcher'},'0.1.18'),/identity mismatch/);
 for(const tarball of ['http://registry.npmjs.org/jouzu/-/jouzu-0.1.18.tgz','https://example.com/jouzu.tgz','https://registry.npmjs.org/other/-/other-0.1.18.tgz','https://user:password@registry.npmjs.org/jouzu/-/jouzu-0.1.18.tgz']){
  assert.throws(()=>verifyPublishedTarball(bytes,{...metadata,dist:{...metadata.dist,tarball}},'0.1.18'),/official/);
 }
});
test('requires a complete SHA512 integrity value',()=>{
 for(const integrity of ['', 'sha1-abc', 'sha512-abc'])assert.throws(()=>verifyPublishedTarball(bytes,{...metadata,dist:{...metadata.dist,integrity}},'0.1.18'),/integrity/);
});
