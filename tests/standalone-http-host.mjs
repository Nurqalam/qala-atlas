// Isolated fault instrumentation around real adapters. No identity/business mocks.
import fs from 'node:fs';
import { startStandalone } from '../scripts/standalone-server.mjs';
const config=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const instance=await startStandalone(config);
let nextPut, nextBatch, resume;
const bucket=instance.runtime.bucket, db=instance.runtime.db;
const put=bucket.put.bind(bucket), batch=db.batch.bind(db);
bucket.put=async(...args)=>{
  const fault=nextPut;nextPut=null;
  if(fault==='fail') throw new Error('Isolated filesystem write failure');
  const result=await put(...args);
  if(fault==='pause') {process.send({event:'paused'});await new Promise(resolve=>{resume=resolve;});}
  return result;
};
db.batch=async(...args)=>{
  const result=await batch(...args);
  // Only the next mutating batch, not preceding read snapshots.
  if(nextBatch==='lost'&&args[0].some(statement=>/^UPDATE workspaces SET revision=/u.test(statement.sql))) {nextBatch=null;throw new Error('Isolated lost native commit result');}
  return result;
};
let closing=false;
process.on('message',async message=>{
  if(message.action==='fault') {nextPut=message.put??null;nextBatch=message.batch??null;process.send({event:'armed',id:message.id});}
  if(message.action==='resume') {resume?.();resume=null;}
  if(message.action==='shutdown'&&!closing) {closing=true;await instance.close();process.send({event:'closed'});process.disconnect();}
});
process.send({event:'ready',pid:process.pid});
