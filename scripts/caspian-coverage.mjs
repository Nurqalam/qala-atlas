// Read-only metadata projection. Never opens or decodes the credentials file.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {accountDefinitions,caseDefinitions,caspianStructuralCoverage} from '../lib/caspian-seed.ts';
const root=path.resolve(fileURLToPath(new URL('../',import.meta.url)));
export function observedCaspianCoverage({state,profile,accounts=[],members=[]}) {
 const structural=caspianStructuralCoverage(state),documents=new Map(state.documents.map(d=>[d.id,d]));
 const originalHash=d=>d.sha256??state.bankStatements?.find(s=>s.sourceDocumentId===d.id)?.sourceSha256??null;
 return {format:'qala-caspian-observed-v028-v1',status:'OBSERVED',observedAt:new Date().toISOString(),profile,
  counts:{entities:state.entities.length,relations:state.relations.length,works:state.works.length,documents:state.documents.length,publications:state.publications?.length??0,requests:state.requests?.length??0,mandates:state.mandates?.length??0,recurringPlans:state.recurringPlans?.length??0,accounts:accounts.length},
  structural,
  cases:caseDefinitions.map(c=>({fixtureKey:c.id,actualEntityId:state.entities.some(e=>e.id===c.id)?c.id:null,buildingId:c.entityId,title:c.title,recordIds:c.recordIds.filter(id=>state.entities.some(e=>e.id===id)),originals:state.documents.filter(d=>d.linkedRecordIds?.includes(c.id)).map(d=>({id:d.id,sha256:originalHash(d),size:d.size,mime:d.mime})),workflowStatus:'Use actual command receipts and persisted work/report records; structure alone is not PASS'})),
  originals:[...documents.values()].map(d=>({id:d.id,entityId:d.entityId,filename:d.filename,mime:d.mime,size:d.size,sha256:originalHash(d),hashSource:d.sha256?'document.sha256':d.bankStatementId?'bankStatement.sourceSha256':null,fileKey:d.fileKey,revision:d.revision??null,demo:d.demo,linkedRecordIds:d.linkedRecordIds??[]})),
  workflows:{works:state.works.map(w=>({id:w.id,entityId:w.entityId,status:w.status,version:w.version,responsibility:w.responsibility??null,acceptedReportId:w.acceptedReportId??null})),reports:(state.workReports??[]).map(r=>({id:r.id,workId:r.workId,status:r.status,version:r.version})),requests:(state.requests??[]).map(r=>({id:r.id,entityId:r.entityId,status:r.status})),plans:(state.recurringPlans??[]).map(p=>({id:p.id,entityId:p.entityId,status:p.status,version:p.version})),occurrences:(state.planOccurrences??[]).map(o=>({id:o.id,planId:o.planId,workId:o.workId,date:o.date})),events:{work:state.workEvents?.length??0,request:state.requestEvents?.length??0,mandate:state.mandateEvents?.length??0,city:state.cityIncidentEvents?.length??0,audit:state.audit.length}},
  accountMatrix:accountDefinitions.map(def=>{const a=accounts.find(item=>item.login===def.email);return {key:def.key,login:def.email,label:def.label,admin:def.admin,expectedRoots:def.roots,expectedModules:def.modules,actualAccount:a??null,memberships:members.filter(m=>m.principal_id===a?.principal_id).map(m=>({id:m.id,organizationId:m.organization_id,role:m.role,entityIds:JSON.parse(m.entity_ids),modules:JSON.parse(m.modules),revokedAt:m.revoked_at,version:m.version})),httpProjectionVerified:false};}),
  secretsIncluded:false,limitations:['This file reports actual persisted metadata. Scenario and access PASS require matching production HTTP receipts. Passwords, password hashes and session stores are excluded.']};
}
export async function readCaspianCoverage(dataRoot) {
 dataRoot=path.resolve(dataRoot);assert.ok(dataRoot.startsWith(root+path.sep));
 const profile=JSON.parse(await fs.readFile(path.join(dataRoot,'CASPIAN_PROFILE.json'),'utf8'));
 const db=new DatabaseSync(path.join(dataRoot,'application.sqlite'),{readOnly:true});
 try {
  const w=db.prepare('SELECT id,name,mode,schema_version,revision,created_at FROM workspaces WHERE id=?').get(profile.workspaceId);assert.ok(w);
  const payloads=table=>db.prepare('SELECT payload FROM '+table+' WHERE workspace_id=?').all(w.id).map(r=>JSON.parse(r.payload));
  const state={schemaVersion:w.schema_version,revision:w.revision,name:w.name,mode:w.mode,types:payloads('object_types'),entities:payloads('entities'),relations:payloads('relations'),works:[],documents:[],tariffs:[],ledger:[],audit:[]};
  for(const r of db.prepare('SELECT collection,payload FROM module_records WHERE workspace_id=? ORDER BY rowid').all(w.id))(state[r.collection]??=[]).push(JSON.parse(r.payload));
  const accounts=db.prepare('SELECT principal_id,login,display_name,status,admin,version FROM auth_accounts ORDER BY login').all().map(r=>({...r}));
  const members=db.prepare('SELECT id,principal_id,organization_id,role,entity_ids,modules,revoked_at,version FROM workspace_members WHERE workspace_id=? ORDER BY id').all(w.id).map(r=>({...r}));
  return observedCaspianCoverage({state,profile,accounts,members});
 } finally {db.close();}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 const [data,output]=process.argv.slice(2);assert.ok(data&&output,'Usage: caspian-coverage.mjs ABS_PROFILE ABS_NEW_OUTPUT');
 const target=path.resolve(output),delivery=path.resolve(root,'../handoff-v028/codex-result');assert.ok(target.startsWith(path.join(root,'outputs')+path.sep)||target.startsWith(delivery+path.sep));
 const result=await readCaspianCoverage(data);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,JSON.stringify(result,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({status:result.status,output:target,counts:result.counts,secretsIncluded:false}));
}
