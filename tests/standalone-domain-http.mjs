import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

/** Additional application paths run through the parent's real production Node
 * listener and its independently authenticated cookie jars. No identity mocks,
 * direct SQL mutations, handler replacements or alternate authorization paths. */
export async function runDomainCases({check,call,get,mutate,upload,revision,readRows,memberA,sha,originals}) {
  const day=offset=>{const value=new Date();value.setUTCDate(value.getUTCDate()+offset);return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Oral',year:'numeric',month:'2-digit',day:'2-digit'}).format(value);};
  const row=(collection,id)=>{const value=readRows('module_records').find(item=>item.collection===collection&&item.id===id);assert.ok(value,collection+' persisted row');return value.payload;};
  const item=(payload,collection,id)=>{const value=(payload.state[collection]??[]).find(record=>record.id===id);assert.ok(value,collection+' visible record');return value;};
  const noForeign=(payload,id,text)=>{assert.ok(!JSON.stringify(payload).includes(id),'Foreign record ID must stay out of projection');if(text)assert.ok(!JSON.stringify(payload).includes(text),'Foreign private text must stay out of projection');};

  await check('Node administrative grant API creates, versions, revokes and reactivates one explicitly selected membership',async()=>{
    const account=readRows('auth_accounts').find(value=>value.login==='unassigned@synthetic.invalid');assert.ok(account);
    const path='/api/admin/accounts/'+encodeURIComponent(account.principal_id)+'/grants?workspaceId='+encodeURIComponent(memberA.workspace_id);
    let response=await call(path);assert.deepEqual(response.payload.members,[]);
    const grant={organizationId:memberA.organization_id,role:'manager',entityIds:['building-19'],modules:['overview','works','documents'],validTo:null};
    response=await call(path,{body:{action:'create',grant}});const initial=response.payload.member;assert.equal(initial.version,1);
    let view=await get('unassigned');assert.ok(view.state.entities.some(value=>value.id==='building-19'));assert.ok(!view.state.entities.some(value=>value.id==='building-18'));assert.equal(view.meta.membershipId,initial.id);assert.equal(view.meta.isOwner,false);
    await call(path,{body:{action:'create',grant},status:409});await call(path,{person:'unassigned',body:{action:'update',id:initial.id,expectedVersion:initial.version,grant},status:403});
    const narrowed={...grant,modules:['overview','works']};response=await call(path,{body:{action:'update',id:initial.id,expectedVersion:initial.version,grant:narrowed}});assert.equal(response.payload.member.version,2);
    view=await get('unassigned');assert.equal(view.meta.membershipVersion,2);assert.ok(!view.meta.permissions['building-19'].read.includes('documents'));
    await call(path,{body:{action:'update',id:initial.id,expectedVersion:1,grant},status:409});
    response=await call(path,{body:{action:'revoke',id:initial.id,expectedVersion:2}});assert.equal(response.payload.member.version,3);await call('/api/workspace',{person:'unassigned',status:403});
    response=await call(path,{body:{action:'create',grant}});assert.equal(response.payload.member.id,initial.id);assert.equal(response.payload.member.version,4);
    await call(path,{body:{action:'revoke',id:initial.id,expectedVersion:4}});await call('/api/workspace',{person:'unassigned',status:403});
    await call('/api/admin/accounts/'+encodeURIComponent(account.principal_id)+'/grants?workspaceId=ws_'+'f'.repeat(32),{status:404});
  });

  await check('Node request lifecycle uses applicant/admin cookies, exact private reply original and personal receipts',async()=>{
    const privateText='Synthetic Node private correspondence '+randomUUID();
    const body={action:'request.submit',version:0,clientSubmissionId:randomUUID(),input:{entityId:'building-18',kind:'protocol_copy',title:'Synthetic Node protocol copy',text:privateText,applicantRelation:'representative',relationBasis:'Синтетический заявитель; реальное право и юридическое вручение не подтверждаются.'}};
    let payload=await mutate(body,'a'),request=payload.state.requests.find(value=>value.text===privateText);assert.ok(request);const id=request.id;
    assert.equal(request.status,'submitted');assert.equal(request.basisDecision,'pending');
    const revisionBeforeReplay=payload.state.revision,stored=row('requests',id);
    payload=await mutate(body,'a');assert.equal(payload.state.revision,revisionBeforeReplay);assert.equal(row('requests',id),stored);
    await mutate({...body,input:{...body.input,text:privateText+' changed'}},'a',409);
    await mutate({action:'request.assign',id,version:request.version,assigneeId:'owner',dueDate:day(5),deadlineBasis:'Ручная синтетическая контрольная дата.',reason:'Попытка самоназначения запрещена.'},'a',403);
    payload=await mutate({action:'request.assign',id,version:request.version,assigneeId:'owner',dueDate:day(5),deadlineBasis:'Ручная синтетическая контрольная дата.',reason:'Независимый административный обработчик.'});request=item(payload,'requests',id);
    await mutate({action:'request.basis.review',id,version:request.version,decision:'confirmed',reason:'Самопроверка запрещена.'},'a',403);
    payload=await mutate({action:'request.basis.review',id,version:request.version,decision:'confirmed',reason:'Материалы проверены в синтетическом сценарии; действительное право не устанавливается.'});request=item(payload,'requests',id);
    const original=await upload('building-18','request-private-original','admin',{visibility:'members'});
    payload=await mutate({action:'request.respond',id,version:request.version,text:'Синтетический ответ с точным оригиналом, без юридического подтверждения вручения.',documentIds:[original.id]});request=item(payload,'requests',id);
    assert.equal(request.status,'answered');assert.deepEqual(request.history.at(-1).documentIds,[original.id]);
    const answered=row('requests',id);await revision(original,'request-members-revision-denied','a',403);await revision(original,'request-original-later','admin');assert.equal(row('requests',id),answered);
    const applicant=await get('a'),notice=applicant.meta.requests.inbox.items.find(value=>value.requestId===id&&value.kind==='responded');assert.ok(notice);assert.equal(notice.readAt,null);
    payload=await mutate({action:'request.inbox.read',id:notice.id,read:true},'a');assert.ok(payload.meta.requests.inbox.items.find(value=>value.id===notice.id).readAt);
    await mutate({action:'request.inbox.read',id:notice.id,read:true},'b',404);
    noForeign(await get('b'),id,privateText);noForeign((await call('/api/export',{person:'b'})).payload,id,privateText);
    await mutate({action:'request.respond',id,version:request.version,text:'Недопустимый чужой ответ.'},'b',404);
    await call('/api/documents/'+original.id,{person:'b',status:404});
    request=item(await get('a'),'requests',id);payload=await mutate({action:'request.close',id,version:request.version,text:'Заявитель завершил синтетическое обращение.'},'a');assert.equal(item(payload,'requests',id).status,'closed');
  });

  await check('Node mandate create/replay/submit/independent review preserves historical original and excludes B',async()=>{
    const original=await upload('building-18','mandate-private-original','admin',{visibility:'members'});
    const privateText='Synthetic Node mandate grounds '+randomUUID();
    const input={subjectId:memberA.id,organizationId:memberA.organization_id,houseIds:['building-18'],functionKind:'representative',basisKind:'power_of_attorney',basisDetails:privateText,basisDate:day(0),validFrom:day(0),validTo:day(30),scope:'Получение эксплуатационных сведений по указанному дому в синтетической проверке.',restrictions:'Не подтверждает действительную доверенность и не выдаёт технический доступ.',documentIds:[original.id],multiHouseBasis:'',delegationBasis:'',actingReason:'',actingCouncilBasis:'',parentPowerEndsOn:null};
    const create={action:'mandate.create',version:0,clientSubmissionId:randomUUID(),input};
    let payload=await mutate(create,'a'),mandate=payload.state.mandates.find(value=>value.basisDetails===privateText);assert.ok(mandate);const id=mandate.id;
    assert.equal(mandate.status,'draft');const saved=row('mandates',id),initialRevision=payload.state.revision;
    payload=await mutate(create,'a');assert.equal(payload.state.revision,initialRevision);assert.equal(row('mandates',id),saved);
    await mutate({...create,input:{...input,scope:input.scope+' changed'}},'a',409);
    payload=await mutate({action:'mandate.submit',id,version:mandate.version},'a');mandate=item(payload,'mandates',id);assert.equal(mandate.status,'submitted');
    await mutate({action:'mandate.submit',id,version:1},'a',409);
    await mutate({action:'mandate.review',id,version:mandate.version,decision:'checked',reason:'Самопроверка запрещена.'},'a',403);
    payload=await mutate({action:'mandate.review',id,version:mandate.version,decision:'checked',reason:'Независимо проверены синтетические материалы. Юридическая подлинность не подтверждена.'});mandate=item(payload,'mandates',id);assert.equal(mandate.status,'checked');
    assert.deepEqual(mandate.history.find(entry=>entry.kind==='submitted').snapshot.documentIds,[original.id]);
    const checked=row('mandates',id);await revision(original,'mandate-members-revision-denied','a',403);await revision(original,'mandate-original-later','admin');assert.equal(row('mandates',id),checked);
    noForeign(await get('b'),id,privateText);noForeign((await call('/api/export',{person:'b'})).payload,id,privateText);
    await mutate({action:'mandate.submit',id,version:mandate.version},'b',404);await call('/api/documents/'+original.id,{person:'b',status:404});
    const notice=(await get('a')).meta.mandates.inbox.items.find(value=>value.mandateId===id&&value.kind==='checked');assert.ok(notice);await mutate({action:'mandate.inbox.read',id:notice.id,read:true},'a');await mutate({action:'mandate.inbox.read',id:notice.id,read:true},'b',404);
  });

  await check('Node bank multipart import/reconciliation preserves immutable CSV and denies foreign finance/original access',async()=>{
    const today=day(0),reference=randomUUID();
    const bytes=new TextEncoder().encode('date;description;reference;amount;balance\r\n'+today+';Synthetic Node source;'+reference+';+10,00;10,00\r\n');
    const makeForm=()=>{const form=new FormData();form.set('file',new File([bytes],'standalone-bank.csv',{type:'text/csv'}));form.set('input',JSON.stringify({entityId:'building-18',fund:'current',accountLabel:'Synthetic Node account',periodFrom:today,periodTo:today,openingBalanceMinor:0,closingBalanceMinor:1000,overlapReason:'Отдельная синтетическая проверка Node-профиля.'}));form.set('mapping',JSON.stringify({date:0,description:1,reference:2,amount:3,balance:4}));form.set('delimiter',';');form.set('source','Изолированный Node0.27; реальных банковских сведений нет.');form.set('dataClass','operational');return form;};
    let payload=(await call('/api/bank-statements',{person:'a',form:makeForm()})).payload;
    let statement=item(payload,'bankStatements',payload.importedStatementId);const original=item(payload,'documents',statement.sourceDocumentId);
    const importedSource=row('documents',original.id);
    assert.equal(statement.sourceSha256,sha(bytes));assert.equal(statement.lines.length,1);assert.equal(statement.lines[0].amountMinor,1000);
    originals.push({id:original.id,bytes,sha256:sha(bytes)});
    assert.equal(sha((await call('/api/documents/'+original.id,{person:'a',binary:true})).payload),sha(bytes));
    await call('/api/bank-statements',{person:'a',form:makeForm(),status:409});
    await call('/api/bank-statements',{person:'b',form:makeForm(),status:403});
    await call('/api/documents/'+original.id,{person:'b',status:404});await call('/api/documents/'+original.id+'?inline=1',{person:'b',status:404});await call('/api/records/'+statement.id,{person:'b',status:404});
    noForeign(await get('b'),statement.id,reference);noForeign((await call('/api/export',{person:'b'})).payload,statement.id,reference);
    await mutate({action:'bank-statement.exception',id:statement.id,version:statement.version,lineId:statement.lines[0].id,reason:'Чужой сотрудник не вправе менять сверку.'},'b',403);
    payload=await mutate({action:'bank-statement.exception',id:statement.id,version:statement.version,lineId:statement.lines[0].id,reason:'Синтетическая строка отмечена исключением; реальный платёж не подтверждается.'},'a');statement=item(payload,'bankStatements',statement.id);
    payload=await mutate({action:'bank-statement.close',id:statement.id,version:statement.version,workspaceRevision:payload.state.revision,reason:'Закрытие синтетического контроля с явным признанием различий, не банковская квитанция.',acceptDifferences:true},'a');statement=item(payload,'bankStatements',statement.id);assert.equal(statement.status,'closed');
    assert.equal(row('documents',original.id),importedSource,'Reconciliation must preserve the imported source document');
    const before=row('bankStatements',statement.id),sourceBefore=row('documents',original.id);
    await revision(original,'bank-revision-forbidden','a',422);assert.equal(row('bankStatements',statement.id),before);assert.equal(row('documents',original.id),sourceBefore);
    assert.equal(sha((await call('/api/documents/'+original.id,{person:'admin',binary:true})).payload),sha(bytes));
  });
}
