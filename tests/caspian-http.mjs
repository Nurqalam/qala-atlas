// Real production Node/SQLite/filesystem exercise on a NEW disposable target.
// Credentials stay in memory/private profile; request receipts omit bodies/headers.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {pathToFileURL} from 'node:url';
import {installCaspian} from '../scripts/caspian-profile.mjs';
import {createCaspianClient,root,sha} from '../scripts/caspian-http-client.mjs';
import {accountDefinitions,caseDefinitions} from '../lib/caspian-seed.ts';
import {inventory} from '../scripts/operations-verify.mjs';

const args=process.argv.slice(2),option=name=>{const i=args.indexOf(name);return i<0?null:args[i+1];};
const directory=path.resolve(option('--directory')??path.join(root,'outputs','c28-'+Date.now().toString(36).slice(-5)));
assert.ok(directory.startsWith(path.join(path.resolve(root),'outputs')+path.sep),'Tests require a new district output target');
assert.ok(!directory.includes('.selfhost-test-'),'Never test against a retained profile');
await fs.mkdir(directory);
const output=path.join(directory,'proof'),data=path.join(directory,'d');await fs.mkdir(output);
const build=JSON.parse(await fs.readFile(option('--build-pointer')??path.join(root,'outputs/latest-build-node.json'),'utf8'));
assert.equal(build.exitCode,0);assert.equal(build.profile,'node');
const before=await inventory(path.resolve(root));assert.equal(before.sourceTreeSha256,build.source.treeSha256,'Freeze and rebuild before this final HTTP gate');
// Restore remains inside district-v028, outside the trusted copied tool tree.
// This is the unchanged production separation guard, not an alternate path.
assert.ok(path.resolve(build.stage).startsWith(path.join(path.resolve(root),'work')+path.sep));
const {backupNode,restoreNode,validateNodeArchive}=await import(pathToFileURL(path.join(build.stage,'scripts/standalone-archive.mjs')).href);
const startedAt=new Date().toISOString(),checks=[],originals=[],observations={accounts:[],scope:[],media:[],restart:null,archive:null};
let client,restoredClient,failure,installed,accounts,marker,stableState,changedDescription,control,controlRevision,controlPublication;
const primary=['CS28-H1','CS28-H2','CS28-H3','CS28-H4','CS28-SHOP','CS28-OFFICE','CS28-UTILITY'];
const expected={admin:primary,ksk:['CS28-H1','CS28-H2','CS28-UTILITY'],osi:['CS28-H3'],representative:['CS28-H4'],shop:['CS28-SHOP'],office:['CS28-OFFICE'],resident:['CS28-H2'],lift:[]};
const sorted=a=>[...a].sort();
const equalPrivate=(left,right,message)=>assert.ok(sha(JSON.stringify(left))===sha(JSON.stringify(right)),message+'; private values withheld');
const entity=(p,id)=>{const e=p.state.entities.find(e=>e.id===id);assert.ok(e,'Expected visible record '+id);return e;};
const publicRows=(table,columns='*',dataRoot=data)=>{const db=new DatabaseSync(path.join(dataRoot,'application.sqlite'),{readOnly:true});try{return db.prepare('SELECT '+columns+' FROM '+table+' ORDER BY rowid').all().map(r=>({...r}));}finally{db.close();}};
const stableDomain=(dataRoot=data)=>Object.fromEntries(['workspaces','object_types','entities','relations','module_records'].map(t=>[t,publicRows(t,'*',dataRoot)]));
const noForeign=(payload,foreign)=>{const text=typeof payload==='string'?payload:JSON.stringify(payload);for(const id of foreign)assert.ok(!text.includes(id),'Foreign private ID leaked: '+id);assert.ok(!text.includes('password_hash'));assert.ok(!text.includes('token_hash'));};
async function check(name,fn){const start=new Date().toISOString();try{await fn();checks.push({name,status:'PASS',startedAt:start,finishedAt:new Date().toISOString()});console.log('PASS '+name);}catch(error){checks.push({name,status:'FAIL',startedAt:start,finishedAt:new Date().toISOString(),error:error.message});throw error;}}
async function downloadAll(c,phase,person='admin') {
 for(const original of originals){const r=await c.call('/api/documents/'+encodeURIComponent(original.id),{person,binary:true});assert.equal(sha(r.payload),original.sha256);assert.equal(r.payload.length,original.size);}
 return {phase,originals:originals.length,allHashesExact:true};
}
try {
 await check('Atomic explicit installer creates a fresh seven-building ten-account district through production workflows',async()=>{
  installed=await installCaspian({dataRoot:data,outDir:build.artifact.root,evidenceRoot:path.join(directory,'install')});assert.equal(installed.created,true);
  marker=JSON.parse(await fs.readFile(path.join(data,'CASPIAN_PROFILE.json'),'utf8'));assert.equal(marker.ready,true);assert.equal(marker.productVersion,'0.28.0');
  const privateFile=JSON.parse(await fs.readFile(path.join(data,'LOCAL_TEST_CREDENTIALS.json'),'utf8'));accounts=Object.fromEntries(privateFile.accounts.map(a=>[a.email.split('@')[0],a]));
  assert.equal(Object.keys(accounts).length,10);assert.equal(new Set(Object.values(accounts).map(a=>a.password)).size,10);
  client=await createCaspianClient({dataRoot:data,outDir:build.artifact.root,output:path.join(output,'http'),workspaceId:marker.workspaceId,accounts});await client.start();
 });
 await check('Ten real account states and independent cookie jars; no assignment and disabled fail closed',async()=>{
  for(const def of accountDefinitions){
   if(def.disabled){await client.call('/api/auth/login',{person:'anonymous',selector:false,body:accounts[def.key],status:401});observations.accounts.push({key:def.key,login:def.email,status:'disabled-login-refused'});continue;}
   const a=await client.login(def.key);observations.accounts.push({key:def.key,login:def.email,principalId:a.principalId,status:'authenticated'});
   if(def.key==='unassigned'){const p=(await client.call('/api/workspaces',{person:def.key})).payload;assert.deepEqual(p.workspaces,[]);await client.call('/api/workspace',{person:def.key,status:403});await client.call('/api/city/synthetic',{person:def.key,status:403});}
  }
  assert.equal(new Set(Object.values(client.cookies)).size,9);assert.equal(new Set(observations.accounts.filter(a=>a.principalId).map(a=>a.principalId)).size,9);
  assert.equal(publicRows('auth_accounts','principal_id,login,status,admin').length,10);
  await client.call('/api/city/synthetic',{person:'anonymous',status:401});
 });
 await check('Admin sees exactly four homes, independent shop/office and utility; twelve real related cases without old Samal',async()=>{
  const p=await client.get();assert.deepEqual(sorted(p.state.entities.filter(e=>primary.includes(e.id)).map(e=>e.id)),sorted(primary));
  assert.equal(p.state.entities.filter(e=>/^CS28-H[1-4]$/u.test(e.id)).length,4);assert.ok(!p.state.entities.some(e=>e.name.includes('Самал')));assert.ok(!p.state.entities.some(e=>/^building-\d+$/u.test(e.id)));
  for(const c of caseDefinitions){entity(p,c.id);entity(p,c.entityId);for(const id of c.recordIds)entity(p,id);}assert.equal(caseDefinitions.length,12);
  const map=(await client.call('/api/city/synthetic')).payload;assert.deepEqual(sorted(map.features.filter(f=>primary.includes(f.entityId)).map(f=>f.entityId)),sorted(primary));assert.equal(map.features.filter(f=>f.kind==='house').length,4);assert.equal(map.features.filter(f=>f.kind==='office').length,1);assert.equal(map.features.filter(f=>f.kind==='shop').length,1);assert.equal(map.features.filter(f=>f.kind==='utility').length,1);
  const shop=entity(p,'CS28-SHOP'),shopPassport=entity(p,'FACILITY-SHOP'),shopMap=map.features.find(f=>f.entityId===shop.id);assert.equal(shop.data.area,1320);assert.match(shop.description,/двухэтажное/u);assert.equal(shopPassport.data.area,1320);assert.equal(shopPassport.data.dimensions,'30 × 22 м; 2 этажа');assert.equal(shopMap.levels,2);assert.equal(shopMap.height,7);assert.equal(shopMap.area,660);assert.equal(shopMap.bounds[2]-shopMap.bounds[0],30);assert.equal(shopMap.bounds[3]-shopMap.bounds[1],22);assert.equal(entity(p,'CS28-H4').data.roof,'Двускатная, зелёное покрытие');
  const roofH4=entity(p,'ROOF-H4-01');assert.equal(roofH4.data.roofType,'Двускатная');assert.equal(roofH4.data.covering,'Учебное зелёное металлическое покрытие');assert.equal(roofH4.data.drainage,'Наружные желоба и водосточные трубы');assert.equal(roofH4.data.slope,40);assert.equal(roofH4.data.measuredArea,1040);assert.equal(roofH4.data.location,'Всё пятно здания; площадь дана в горизонтальной проекции');
  observations.primaryBuildings=map.features.filter(f=>primary.includes(f.entityId)).map(f=>({id:f.entityId,kind:f.kind,coordinates:f.coordinates,area:f.area}));
 });
 await check('Every assigned account is scoped in HTML, workspace, synthetic map, bbox, search, facets, counters, export and calendar',async()=>{
  const admin=await client.get(),period=marker.createdAt.slice(0,7),from=period+'-01',to=period+'-28';
  for(const person of Object.keys(expected)){
   const p=await client.get(person),allowed=expected[person],foreign=primary.filter(id=>!allowed.includes(id)&&!(person==='lift'&&['CS28-H1','CS28-H3'].includes(id)));
   assert.deepEqual(sorted(p.state.entities.filter(e=>primary.includes(e.id)).map(e=>e.id)),sorted(allowed),person+' principal building projection');
   if(person!=='admin')noForeign(p,foreign);
   const html=(await client.call('/',{person,selector:false})).payload;if(person!=='admin')noForeign(html,foreign);
   const map=(await client.call('/api/city/synthetic',{person})).payload;for(const f of map.features)assert.ok(p.state.entities.some(e=>e.id===f.entityId));if(person!=='admin')noForeign(map,foreign);
   const bbox=(await client.call('/api/city?kind=map&bbox=51.127,43.648,51.133,43.652&limit=200',{person})).payload;if(person!=='admin')noForeign(bbox,foreign);
   const own=allowed[0]??'LIFT-H1-01',relations=(await client.call('/api/city?kind=relations&objectId='+encodeURIComponent(own),{person})).payload;if(person!=='admin')noForeign(relations,foreign);
   for(const edge of relations.relations??[])for(const id of [edge.fromId,edge.toId])assert.ok(p.state.entities.some(e=>e.id===id),'Relation exposes an unavailable endpoint');
   for(const route of ['/api/operations/queue','/api/operations/portfolio']){const operations=(await client.call(route,{person})).payload;if(person!=='admin')noForeign(operations,foreign);}
   const calendar=(await client.call('/api/calendar?from='+from+'&to='+to,{person})).payload;if(person!=='admin')noForeign(calendar,foreign);
   const calendarExport=(await client.call('/api/calendar/export?from='+from+'&to='+to,{person})).payload;if(person!=='admin')noForeign(calendarExport,foreign);
   const exported=(await client.call('/api/export',{person})).payload;if(person!=='admin')noForeign(exported,foreign);
   if(foreign.length){const name=entity(admin,foreign[0]).name,search=(await client.call('/api/city?q='+encodeURIComponent(name),{person})).payload;assert.equal(search.summary.visibleObjects,0);assert.deepEqual(search.items,[]);noForeign(search,foreign);
    await client.call('/api/records/'+foreign[0],{person,status:[403,404]});await client.call('/api/city?kind=object&objectId='+foreign[0],{person,status:404});
    await client.mutate({action:'entity.update',id:foreign[0],version:entity(admin,foreign[0]).version,patch:{description:'Forbidden cross-ID write'}},person,[403,404]);
   }
    if(person!=='admin'){await client.call('/api/admin/accounts',{person,status:403});const subject=observations.accounts.find(a=>a.key===person).principalId;await client.call('/api/admin/accounts/'+subject+'/grants?workspaceId='+encodeURIComponent(marker.workspaceId),{person,status:403});
    const house=person==='osi'?'CS28-H1':'CS28-H3';await client.call('/api/house-financial-report?houseId='+house+'&period='+period,{person,status:[403,404]});
    if(person==='lift')for(const house of ['CS28-H1','CS28-H3']){await client.call('/api/records/'+house,{person,status:[403,404]});await client.call('/api/house-financial-report?houseId='+house+'&period='+period,{person,status:[403,404]});}
   }
   observations.scope.push({person,primaryIds:allowed,visibleEntities:p.state.entities.length,mapFeatures:map.features.length,visibleDocuments:p.state.documents.length,calendarItems:calendar.calendar.items.length,foreignIdsTested:foreign});
  }
 });
 await check('Actual originals have hashes/bytes/MIME; six distinct building illustrations preview and cross-account downloads deny',async()=>{
  const p=await client.get();assert.ok(p.state.documents.length>30);
  for(const d of p.state.documents){const statement=p.state.bankStatements?.find(s=>s.sourceDocumentId===d.id),digest=d.sha256??statement?.sourceSha256;assert.equal(d.demo,false);assert.ok(d.fileKey);assert.ok(d.size>0);assert.match(digest,/^[a-f0-9]{64}$/u);if(statement){assert.equal(statement.sourceSize,d.size);assert.equal(statement.sourceDocumentVersion,d.version);}originals.push({id:d.id,entityId:d.entityId,filename:d.filename,size:d.size,sha256:digest,mime:d.mime,hashSource:d.sha256?'document.sha256':'bankStatement.sourceSha256'});}
  const images=p.state.documents.filter(d=>d.mime==='image/png'&&primary.includes(d.entityId));assert.equal(images.length,6);assert.equal(new Set(images.map(d=>d.sha256)).size,6);
  for(const image of images){const r=await client.call('/api/documents/'+image.id+'?inline=1',{binary:true});assert.equal(sha(r.payload),image.sha256);assert.match(r.response.headers.get('content-disposition'),/^inline;/u);assert.match(r.response.headers.get('cache-control'),/(?:^|,)\s*no-store(?:,|$)/u);}
  await downloadAll(client,'initial');
  const office=p.state.documents.find(d=>d.entityId==='CS28-OFFICE'),shop=p.state.documents.find(d=>d.entityId==='CS28-SHOP');assert.ok(office&&shop);
  for(const [person,foreign]of [['shop',office],['office',shop]]){await client.call('/api/documents/'+foreign.id,{person,status:404});await client.call('/api/documents/'+foreign.id+'?inline=1',{person,status:404});}
  observations.media=images.map(d=>({id:d.id,entityId:d.entityId,sha256:d.sha256,size:d.size,mime:d.mime}));
 });
 await check('Office saves its passport, uploads an actual control image and immutable revision, and changes permitted publication metadata',async()=>{
  let p=await client.get('office'),e=entity(p,'CS28-OFFICE');changedDescription=e.description+' Контроль сохранения HTTP '+randomUUID();
  await client.mutate({action:'entity.update',id:e.id,version:e.version,patch:{description:changedDescription}},'office');
  const existing=p.state.documents.find(d=>d.entityId==='CS28-OFFICE'&&d.mime==='image/png');assert.ok(existing);
  const bytes=(await client.call('/api/documents/'+existing.id,{person:'office',binary:true})).payload;
  async function upload(revisionOf){const form=new FormData();form.set('file',new File([bytes],'control-office.png',{type:'image/png'}));form.set('clientSubmissionId',randomUUID());
   if(revisionOf)for(const [k,v]of Object.entries({revisionOf:revisionOf.id,expectedHeadId:revisionOf.id,expectedVersion:revisionOf.version,reason:'Контроль самостоятельной редакции учебной иллюстрации'}))form.set(k,String(v));
   else for(const [k,v]of Object.entries({entityId:'CS28-OFFICE',title:'Контрольная учебная иллюстрация офиса',category:'Сгенерированное учебное изображение',visibility:'staff',dataClass:'operational',source:'Учебная контрольная загрузка; изображение фасада, не осмотр дефекта'}))form.set(k,v);
   const result=(await client.call('/api/documents',{person:'office',form})).payload,d=result.state.documents.find(d=>d.id===result.documentId);assert.ok(d);assert.equal(d.sha256,sha(bytes));originals.push({id:d.id,entityId:d.entityId,filename:d.filename,size:d.size,sha256:d.sha256,mime:d.mime});return d;}
  control=await upload();controlRevision=await upload(control);assert.notEqual(control.id,controlRevision.id);
  const pub={entityId:'CS28-OFFICE',title:'Контрольная галерея офиса',summary:'Учебная иллюстрация фасада и контроль сохранения',body:'Все данные вымышлены. Это контекст здания, не доказательство работ.',coverDocumentId:existing.id,documentIds:[existing.id,controlRevision.id],visibility:'staff',source:'Учебная HTTP-проверка production пути'};
  p=await client.mutate({action:'publication.save',version:0,publication:pub},'office');controlPublication=p.state.publications.find(v=>v.title===pub.title);assert.ok(controlPublication);
  p=await client.mutate({action:'publication.save',id:controlPublication.id,version:controlPublication.version,publication:{...pub,title:'Контрольная галерея офиса · сохранено',coverDocumentId:controlRevision.id,documentIds:[controlRevision.id,existing.id]}},'office');controlPublication=p.state.publications.find(v=>v.id===controlPublication.id);assert.equal(controlPublication.coverDocumentId,controlRevision.id);
  await client.call('/api/documents/'+control.id+'?inline=1',{person:'office',binary:true});await client.call('/api/documents/'+controlRevision.id+'?inline=1',{person:'office',binary:true});
  await client.call('/api/documents/'+control.id,{person:'shop',status:404});noForeign(await client.get('shop'),[control.id,controlRevision.id,controlPublication.id]);
  const me=observations.accounts.find(a=>a.key==='office');await client.call('/api/auth/logout',{person:'office',body:{},selector:false});await client.call('/api/city/synthetic',{person:'office',status:401});await client.login('office');assert.equal(entity(await client.get('office'),'CS28-OFFICE').description,changedDescription);assert.ok(me.principalId);
 });
 await check('Fresh scope revocation and account disabling invalidate access without touching retained state',async()=>{
  const office=observations.accounts.find(a=>a.key==='office'),url='/api/admin/accounts/'+office.principalId+'/grants?workspaceId='+encodeURIComponent(marker.workspaceId);
  const registry=(await client.call(url)).payload,member=registry.members.find(m=>m.revokedAt===null);assert.ok(member);
  await client.call(url,{body:{action:'revoke',id:member.id,expectedVersion:member.version}});
  await client.call('/api/workspace',{person:'office',status:403});await client.call('/api/city/synthetic',{person:'office',status:403});await client.call('/api/documents/'+control.id,{person:'office',status:[403,404]});
  await client.call(url,{body:{action:'create',grant:{organizationId:member.organizationId,role:member.role,entityIds:member.entityIds,modules:member.modules,validTo:member.validTo}}});await client.get('office');
  const unassigned=observations.accounts.find(a=>a.key==='unassigned'),account=(await client.call('/api/admin/accounts')).payload.accounts.find(a=>a.principalId===unassigned.principalId);assert.ok(account);
  await client.call('/api/admin/accounts/'+account.principalId,{body:{action:'disable',expectedVersion:account.version}});await client.call('/api/workspaces',{person:'unassigned',status:401});
  const now=(await client.call('/api/admin/accounts')).payload.accounts.find(a=>a.principalId===account.principalId);await client.call('/api/admin/accounts/'+account.principalId,{body:{action:'reactivate',expectedVersion:now.version}});await client.login('unassigned');
 });
 await check('Disposable target completes the required H2 incident work before independent incident closure',async()=>{
  const fixture=JSON.parse(await fs.readFile(path.join(data,'CASPIAN_COVERAGE.json'),'utf8')),keys=fixture.keyMap,id=keys['INCIDENT-H2-WATER'],workId=keys['W-H2-WATER'],documentId=keys['D-H2-WATER-ACT'];assert.ok(id&&workId&&documentId);
  let incident=(await client.call('/api/city/incidents?id='+id)).payload;
  const current=()=>incident.selected??incident.items.find(i=>i.id===id);
  assert.equal(current().status,'in_progress');
  incident=(await client.call('/api/city/incidents',{person:'ksk',body:{action:'review',id,version:current().version,revision:incident.revision,key:randomUUID(),reason:'Учебная проверка результата в отдельной разрушаемой тестовой копии'}})).payload;
  await client.call('/api/city/incidents',{body:{action:'close',id,version:current().version,revision:incident.revision,key:randomUUID(),reason:'Проверка отказа при непринятой обязательной работе',confirmation:'Нельзя закрывать случай без приёмки связанного отчёта',documentIds:[documentId]},status:422});
  let p=await client.get(),work=p.state.works.find(w=>w.id===workId),report=p.state.workReports.find(r=>r.workId===workId&&r.status==='submitted');assert.ok(work&&report);assert.equal(work.status,'acceptance');
  p=await client.mutate({action:'work-report.review',id:report.id,version:report.version,workVersion:work.version,decision:'accept',comment:'Администратор независимо принял результат в отдельной тестовой копии; реальная оплата не подтверждается'});work=p.state.works.find(w=>w.id===workId);report=p.state.workReports.find(r=>r.id===report.id);assert.equal(work.status,'completed');assert.equal(report.status,'accepted');
  incident=(await client.call('/api/city/incidents?id='+id)).payload;
  incident=(await client.call('/api/city/incidents',{body:{action:'close',id,version:current().version,revision:incident.revision,key:randomUUID(),reason:'Обязательная работа независимо принята в отдельной учебной копии',confirmation:'Проверены принятый отчёт, собственный акт и результат по вводу Т-2',documentIds:[documentId]}})).payload;
  assert.equal(current().status,'closed');assert.equal(current().closures.at(-1).works[0].workId,workId);
  observations.destructive??=[];observations.destructive.push({family:10,incidentId:id,workId,reportId:report.id,actor:'ksk',reviewer:'admin',preAcceptanceCloseStatus:422,workStatus:work.status,incidentStatus:current().status,closureCount:current().closures.length});
 });
 await check('Disposable bank reset and rematch append history while preserving the immutable source CSV',async()=>{
  let p=await client.get('osi'),statement=p.state.bankStatements.find(s=>s.entityId==='CS28-H3');assert.ok(statement);const id=statement.id,lineId=statement.lines[0].id;
  const event=p.state.bankReconciliationEvents.filter(e=>e.statementId===id&&e.lineId===lineId).at(-1);assert.equal(event.kind,'match');const ledgerId=event.ledgerEntryId,original=originals.find(d=>d.id===statement.sourceDocumentId);assert.ok(ledgerId&&original);
  p=await client.mutate({action:'bank-statement.reset',id,version:statement.version,lineId,reason:'Учебная отмена сверки в отдельной тестовой копии; original не меняется'},'osi');statement=p.state.bankStatements.find(s=>s.id===id);assert.equal(p.state.bankReconciliationEvents.filter(e=>e.statementId===id&&e.lineId===lineId).at(-1).kind,'reset');
  const ledger=p.state.ledger.find(l=>l.id===ledgerId);assert.ok(ledger);
  p=await client.mutate({action:'bank-statement.match',id,version:statement.version,lineId,ledgerEntryId:ledger.id,ledgerVersion:ledger.version,reason:'Повторное сопоставление того же учебного поступления после явной отмены'},'osi');statement=p.state.bankStatements.find(s=>s.id===id);assert.equal(p.state.bankReconciliationEvents.filter(e=>e.statementId===id&&e.lineId===lineId).at(-1).kind,'match');
  assert.equal(statement.sourceSha256,original.sha256);assert.equal(sha((await client.call('/api/documents/'+original.id,{person:'osi',binary:true})).payload),original.sha256);
  observations.destructive.push({family:11,statementId:id,lineId,ledgerEntryId:ledgerId,sourceDocumentId:original.id,sourceSha256:original.sha256,actions:['bank-statement.reset','bank-statement.match'],actor:'osi',secondLineRetainedForWork:statement.lines[1].id});
 });
 await check('Mandate termination rejects later mandate editing while independent technical membership remains explicit',async()=>{
  let p=await client.get('office'),mandate=p.state.mandates.find(m=>m.houseIds.includes('CS28-OFFICE')&&m.termination===null);assert.ok(mandate);assert.equal(p.meta.mandates.permissions[mandate.id].edit,true);
  const keys=['subjectId','organizationId','houseIds','functionKind','basisKind','basisDetails','basisDate','validFrom','validTo','scope','restrictions','documentIds','multiHouseBasis','delegationBasis','actingReason','actingCouncilBasis','parentPowerEndsOn'],input=Object.fromEntries(keys.map(k=>[k,mandate[k]])),today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Oral',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  p=await client.mutate({action:'mandate.terminate',id:mandate.id,version:mandate.version,date:today,reason:'Учебный отзыв только в отдельной тестовой копии; техническое назначение проверяется отдельно',documentIds:mandate.documentIds});mandate=p.state.mandates.find(m=>m.id===mandate.id);assert.ok(mandate.termination);
  await client.mutate({action:'mandate.update',id:mandate.id,version:mandate.version,input:{...input,basisDetails:input.basisDetails+' Запрещённая правка после прекращения'}},'office',403);
  p=await client.get('office');assert.equal(p.meta.mandates.termStates[mandate.id],'terminated');assert.equal(p.meta.mandates.permissions[mandate.id].edit,false);assert.ok(p.meta.permissions['CS28-OFFICE'].edit.includes('overview'));
  observations.destructive.push({family:7,mandateId:mandate.id,actor:'office',terminatedBy:'admin',postTerminationMandateWriteStatus:403,technicalMembershipStillIndependent:true});
 });
 await check('Stop/new production process and repeated initializer preserve user edits, accounts, geometry, histories and all original bytes',async()=>{
  const accountRows=publicRows('auth_accounts'),domain=stableDomain(),profileBytes=await fs.readFile(path.join(data,'CASPIAN_PROFILE.json'));await client.stop();
  const repeated=await installCaspian({dataRoot:data,outDir:build.artifact.root,evidenceRoot:path.join(directory,'install-again')});assert.equal(repeated.created,false);assert.ok(profileBytes.equals(await fs.readFile(path.join(data,'CASPIAN_PROFILE.json'))));equalPrivate(publicRows('auth_accounts'),accountRows,'Account storage changed');equalPrivate(stableDomain(),domain,'Domain rows changed');
  await client.start();await client.login('admin');await client.login('office');assert.equal(entity(await client.get('office'),'CS28-OFFICE').description,changedDescription);equalPrivate(publicRows('auth_accounts'),accountRows,'Account storage changed');equalPrivate(stableDomain(),domain,'Domain rows changed');await downloadAll(client,'restart');
  observations.restart={newProcess:true,processIds:client.processes.map(p=>p.pid),initializerNoop:true,domainRowsPreserved:true,authHashesPreserved:true,originals:originals.length};stableState=(await client.get()).state;
 });
 await check('Offline backup/validate/new-target restore preserves auth hashes and originals, rejects corruption and invalidates archived sessions',async()=>{
  const authRows=publicRows('auth_accounts'),cookie=client.cookies.office,archive=path.join(directory,'data.zip'),restored=path.join(directory,'r');await client.stop();
  const backup=await backupNode({source:data,output:archive}),validated=await validateNodeArchive(archive);assert.equal(backup.status,'PASS');assert.equal(validated.manifest.applicationVersion,'0.28.0');
  const bad=Buffer.from(await fs.readFile(archive));bad[Math.floor(bad.length/2)]^=1;const badFile=path.join(directory,'corrupt.zip');await fs.writeFile(badFile,bad);await assert.rejects(validateNodeArchive(badFile));await assert.rejects(restoreNode({archive:badFile,target:path.join(directory,'bad-target')}));await assert.rejects(fs.stat(path.join(directory,'bad-target')),e=>e.code==='ENOENT');
  const result=await restoreNode({archive,target:restored});assert.equal(result.status,'PASS');assert.equal(result.syntheticProfileFiles,2);equalPrivate(publicRows('auth_accounts','*',restored),authRows,'Restored account hashes differ');assert.equal(publicRows('auth_sessions','*',restored).length,0);
  for(const name of ['CASPIAN_PROFILE.json','CASPIAN_COVERAGE.json'])assert.ok((await fs.readFile(path.join(data,name))).equals(await fs.readFile(path.join(restored,name))),'Profile metadata bytes differ after restore');
  await assert.rejects(fs.stat(path.join(restored,'LOCAL_TEST_CREDENTIALS.json')),e=>e.code==='ENOENT');
  const beforeNoop=stableDomain(restored),restoredNoop=await installCaspian({dataRoot:restored,outDir:build.artifact.root,evidenceRoot:path.join(directory,'restored-install')});assert.equal(restoredNoop.created,false);assert.equal(restoredNoop.credentialsAvailable,false);equalPrivate(stableDomain(restored),beforeNoop,'Restored initializer changed domain');equalPrivate(publicRows('auth_accounts','*',restored),authRows,'Restored initializer changed auth hashes');
  restoredClient=await createCaspianClient({dataRoot:restored,outDir:build.artifact.root,output:path.join(output,'restored-http'),workspaceId:marker.workspaceId,accounts});await restoredClient.start();restoredClient.cookies.office=cookie;await restoredClient.call('/api/workspace',{person:'office',status:401});await restoredClient.login('admin');await restoredClient.login('office');
  const p=await restoredClient.get();assert.deepEqual(p.state,stableState);assert.equal(entity(await restoredClient.get('office'),'CS28-OFFICE').description,changedDescription);await downloadAll(restoredClient,'restore');
  await restoredClient.call('/api/documents/'+control.id,{person:'office',binary:true});await restoredClient.login('shop');await restoredClient.call('/api/documents/'+control.id+'?inline=1',{person:'shop',status:404});
  const map=(await restoredClient.call('/api/city/synthetic',{person:'office'})).payload;assert.equal(map.features.some(f=>f.entityId==='CS28-OFFICE'),true);assert.equal(map.features.some(f=>f.entityId==='CS28-SHOP'),false);
  observations.archive={archiveSha256:sha(await fs.readFile(archive)),restoredTarget:restored,domainAndGeometryPreserved:true,authHashesPreserved:true,oldSessionsInvalid:true,corruptionRejected:true,originals:originals.length,profileMetadataFiles:2,plaintextCredentialsArchived:false,restoredInitializerNoop:true};
 });
} catch(error){failure={message:error.message,stack:error.stack};console.error(error.message);}
finally {
 for(const c of [client,restoredClient])if(c){try{await c.stop();}catch(error){failure??={message:error.message};}await c.flush();}
 const after=await inventory(path.resolve(root));
 const summary={format:'qala-caspian-production-http-v028-v1',status:failure?'FAIL':'PASS',startedAt,finishedAt:new Date().toISOString(),source:build.source,artifact:{root:build.artifact.root,treeSha256:build.artifact.treeSha256},sourceStable:before.sourceTreeSha256===after.sourceTreeSha256,checks,groups:{passed:checks.filter(c=>c.status==='PASS').length,failed:checks.filter(c=>c.status==='FAIL').length},applicationHttp:(client?.requests.length??0)+(restoredClient?.requests.length??0),requests:[...(client?.requests??[]),...(restoredClient?.requests??[])],processes:[...(client?.processes??[]),...(restoredClient?.processes??[])],observations,originals,failure,secretsLogged:false,cleanup:{ownedProcessesStopped:[...(client?.processes??[]),...(restoredClient?.processes??[])].every(p=>p.stoppedAt!==null)},limitations:['HTTP and callback checks do not constitute a visual browser walkthrough. Installer command coverage is separately recorded in install receipts.']};
 await fs.writeFile(path.join(output,'summary.json'),JSON.stringify(summary,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify({status:summary.status,summary:path.join(output,'summary.json'),groups:summary.groups,applicationHttp:summary.applicationHttp,sourceStable:summary.sourceStable,ownedProcessesStopped:summary.cleanup.ownedProcessesStopped}));if(failure||!summary.sourceStable||!summary.cleanup.ownedProcessesStopped)process.exitCode=1;
}
