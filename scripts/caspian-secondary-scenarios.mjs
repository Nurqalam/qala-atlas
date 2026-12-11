import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

/** Retained teaching examples are created by production commands, never stored final-state JSON. */
export async function populateSecondaryScenarios({client,coverage,documents,members,day}) {
  coverage.keyMap ??= {};
  coverage.secondary ??= {commands:[],checks:[]};
  const keyMap=coverage.keyMap, commands=coverage.secondary.commands, checks=coverage.secondary.checks;
  const record=(caseKey,key,id)=>{
    assert.ok(id,'Actual ID required for '+key);keyMap[key]=id;
    const item=coverage.cases?.[caseKey];
    if(item){item.recordIds??=[];if(!item.recordIds.includes(id))item.recordIds.push(id);}
    return id;
  };
  const mutate=async(body,person='admin')=>{const result=await client.mutate(body,person);commands.push({actor:person,action:body.action,id:body.id??null,revision:result.state.revision});return result;};
  const doc=key=>{assert.ok(documents[key]?.id,'Missing original '+key);return documents[key].id;};
  const latest=(result,collection,id)=>id?result.state[collection].find(r=>r.id===id):result.state[collection].at(-1);

  // A genuine announcement, recorded protocol and independently answered instruction.
  const meetingInput={entityId:'CS28-H2',title:'Учебное собрание Т-2 · освещение и доступный двор',initiator:'management',initiatorName:'КСК «Каспий-Тест» · учебная инициатива',basis:'Учебная процедура по собственному протоколу TEST-H2-YARD, реальные собственники и подписи отсутствуют',format:'in_person',scheduledAt:day(-1)+'T10:00:00+05:00',votingEndsAt:null,location:'Условный двор Т-2; локальные учебные материалы',agenda:'Осмотр освещения, доступного маршрута и план обслуживания',noticeDate:day(-3),noticeMethod:'Учебное размещение в локальной системе, внешняя рассылка не производилась',noticeDocumentIds:[doc('D-H2-YARD-SCHEDULE')],protocolDocumentId:doc('D-H2-YARD-PROTOCOL'),protocolNumber:'TEST-H2-YARD-01',protocolDate:day(-1),chair:'Учебный председатель собрания',secretary:'Учебный секретарь',decisions:'Учебное решение: вести план осмотра освещения и доступного маршрута, назначить техническую службу КСК; не утверждение реальных платежей',publicationNote:'Учебный материал для доступных участников Т-2; ЭЦП не подключена'};
  let result=await mutate({action:'governance.meeting.save',version:0,input:meetingInput});let meeting=latest(result,'governanceMeetings');
  record('CS28-H2-C02','MEETING-H2-YARD',meeting.id);
  result=await mutate({action:'governance.meeting.announce',id:meeting.id,version:meeting.version});meeting=latest(result,'governanceMeetings',meeting.id);
  result=await mutate({action:'governance.meeting.record',id:meeting.id,version:meeting.version});meeting=latest(result,'governanceMeetings',meeting.id);assert.equal(meeting.status,'recorded');
  const instructionInput={entityId:'CS28-H2',title:'Учебное поручение · подготовить план двора Т-2',kind:'owners_decision',description:'Подготовить собственный график осмотра освещения и доступного маршрута по учебному решению.',expectedResult:'Сохранённый график с ответственным и последующим периодическим планом. Это внутреннее подтверждение, не акт ремонта.',assigneeId:members.ksk,dueDate:day(7),reviewDueDate:day(9),remindDays:3,basis:'TEST-H2-YARD-01, учебный протокол',documentIds:[doc('D-H2-YARD-PROTOCOL')],meetingId:meeting.id,workId:null,authorityName:'',authorityNumber:'',authorityDate:null,authorityDueDate:null};
  result=await mutate({action:'governance.instruction.save',version:0,input:instructionInput});let instruction=latest(result,'governanceInstructions');
  record('CS28-H2-C02','INSTR-H2-YARD',instruction.id);
  result=await mutate({action:'governance.instruction.issue',id:instruction.id,version:instruction.version});instruction=latest(result,'governanceInstructions',instruction.id);
  result=await mutate({action:'governance.instruction.respond',id:instruction.id,version:instruction.version,text:'Учебный график осмотра подготовлен: собственные светильники и доступный маршрут, выполнение ближайшего осмотра остаётся плановым.',documentIds:[doc('D-H2-YARD-SCHEDULE')]},'ksk');instruction=latest(result,'governanceInstructions',instruction.id);
  result=await mutate({action:'governance.instruction.review',id:instruction.id,version:instruction.version,responseId:instruction.responses.at(-1).id,decision:'accept',comment:'Администратор независимо проверил учебный график и собственную область; ремонт и оплату этим действием не подтверждает.'});instruction=latest(result,'governanceInstructions',instruction.id);assert.equal(instruction.status,'closed');
  checks.push({family:8,status:'PASS',meetingId:meeting.id,meetingStatus:meeting.status,instructionId:instruction.id,instructionStatus:instruction.status,actors:['admin','ksk'],originalIds:[meeting.protocolDocumentId,doc('D-H2-YARD-SCHEDULE')]});

  // Exactly one occurrence per plan; repeat generation proves production idempotence.
  for(const spec of [
    {key:'H2-YARD',caseKey:'CS28-H2-C02',person:'ksk',organizationId:'ORG-KSK',entityId:'CS28-H2',templateId:'SVC-H2-YARD',executorId:members.ksk,reviewerId:'owner',title:'Учебный осмотр освещения и доступного маршрута Т-2'},
    {key:'H3-LIFT',caseKey:'CS28-H3-C01',person:'admin',organizationId:'ORG-LIFT',entityId:'LIFT-H3-01',templateId:'SVC-H3-LIFT',executorId:members.lift,reviewerId:members.osi,title:'Учебное периодическое обслуживание лифтов Т-3'},
    {key:'OFFICE-HVAC',caseKey:'CS28-OFFICE-C02',person:'office',organizationId:'ORG-OFFICE',entityId:'CS28-OFFICE',templateId:'SVC-OFFICE-HVAC',executorId:members.office,reviewerId:'owner',title:'Учебное продолжение обслуживания вентиляции офиса'},
  ]){
    const startDate=day(14),input={organizationId:spec.organizationId,entityId:spec.entityId,templateId:spec.templateId,title:spec.title,description:'УЧЕБНОЕ повторяющееся задание по собственному регламенту. Календарные дни; срок не является государственной аттестацией.',frequency:'monthly',interval:1,startDate,endDate:day(180),weekdays:[],monthDay:Number(startDate.slice(-2)),executorId:spec.executorId,reviewerId:spec.reviewerId,reviewerDeputyId:null};
    const current=await client.get(spec.person);
    let response=(await client.call('/api/calendar',{person:spec.person,body:{action:'save',revision:current.state.revision,version:0,input}})).payload;
    commands.push({actor:spec.person,action:'calendar.save',revision:response.workspace.state.revision});
    const planId=response.savedPlanId;let plan=response.plans.find(p=>p.id===planId);assert.ok(plan);
    record(spec.caseKey,'PLAN-'+spec.key,planId);
    response=(await client.call('/api/calendar',{person:spec.person,body:{action:'status',revision:response.workspace.state.revision,id:planId,version:plan.version,status:'active',reason:'Активирован собственный учебный график без автоматического юридического срока'}})).payload;
    plan=response.plans.find(p=>p.id===planId);
    const generate={action:'generate',id:planId,version:plan.version,from:startDate,to:startDate};
    const first=(await client.call('/api/calendar',{person:spec.person,body:generate})).payload;
    assert.equal(first.result.created.length,1);const occurrence=first.result.created[0];
    record(spec.caseKey,'OCC-'+spec.key,occurrence.id);
    record(spec.caseKey,spec.key==='H2-YARD'?'W-H2-YARD':'W-NEXT-'+spec.key,occurrence.workId);
    const second=(await client.call('/api/calendar',{person:spec.person,body:generate})).payload;
    assert.equal(second.result.created.length,0);assert.equal(second.result.existing.length,1);assert.equal(second.result.existing[0].workId,occurrence.workId);
    commands.push({actor:spec.person,action:'calendar.generate',id:planId,created:first.result.created.map(o=>o.workId),repeatCreated:second.result.created.length});
    const after=await client.get();assert.equal(after.state.works.find(w=>w.id===occurrence.workId)?.status,'planned');
    checks.push({family:9,status:'PASS',planId,occurrenceId:occurrence.id,workId:occurrence.workId,actor:spec.person,secondGenerationCreated:0});
  }
  const exportResult=await client.call('/api/calendar/export?format=csv&from='+day(0)+'&to='+day(30),{person:'office'});assert.match(String(exportResult.payload),/QALA|entityId|ID/u);checks.push({family:9,status:'PASS',action:'office-calendar-export'});

  // Independent material review retains private grounds and does not confer technical access.
  for(const spec of [
    {person:'representative',entityId:'CS28-H4',org:'ORG-H4',key:'MANDATE-H4-01',caseKey:'CS28-H4-C01',document:'D-H4-AUTHORITY'},
    {person:'office',entityId:'CS28-OFFICE',org:'ORG-OFFICE',key:'MANDATE-OFFICE-01',caseKey:'CS28-OFFICE-C01',document:'D-OFFICE-AUTHORITY'},
  ]){
    const input={subjectId:members[spec.person],organizationId:spec.org,houseIds:[spec.entityId],functionKind:'representative',basisKind:'power_of_attorney',basisDetails:'УЧЕБНАЯ доверенность TEST-'+spec.key+', только собственный объект, не реальное юридическое подтверждение',basisDate:day(-7),validFrom:day(-7),validTo:day(180),scope:'Ведение паспорта, собственных документов и назначенных технических работ '+spec.entityId,restrictions:'Чужие объекты, распоряжение чужими средствами и внешние юридические действия исключены; документ не выдаёт технический доступ',documentIds:[doc(spec.document)],multiHouseBasis:'',delegationBasis:'',actingReason:'',actingCouncilBasis:'',parentPowerEndsOn:null};
    result=await mutate({action:'mandate.create',version:0,input,clientSubmissionId:randomUUID()},spec.person);let mandate=latest(result,'mandates');record(spec.caseKey,spec.key,mandate.id);
    result=await mutate({action:'mandate.submit',id:mandate.id,version:mandate.version},spec.person);mandate=latest(result,'mandates',mandate.id);
    result=await mutate({action:'mandate.review',id:mandate.id,version:mandate.version,decision:'checked',reason:'Независимо проверены учебные материалы, собственная область и даты; проверка не добавляет прав и не подтверждает реальную доверенность.'});mandate=latest(result,'mandates',mandate.id);assert.equal(mandate.status,'checked');assert.equal(mandate.termination,null);
    checks.push({family:7,status:'PASS',mandateId:mandate.id,actor:spec.person,reviewer:'admin',statusAfterRead:mandate.status,history:mandate.history.map(e=>e.kind),destructiveChecks:'Separate test target only'});
  }

  for(const spec of [
    {person:'representative',entityId:'CS28-H4',key:'REVIEW-H4-TECH',caseKey:'CS28-H4-C01',document:'D-H4-TECH-REVIEW',field:'construction',value:'Учебный монолитный каркас · уточнение после проверки'},
    {person:'office',entityId:'CS28-OFFICE',key:'REVIEW-OFFICE-TECH',caseKey:'CS28-OFFICE-C01',document:'D-OFFICE-LEASE-v2',field:'year',value:2021},
    {person:'ksk',entityId:'ROOF-H1-01',key:'REVIEW-H1-ROOF',caseKey:'CS28-H1-C02',document:'D-H1-ROOF-INSPECTION',field:'covering',value:'Учебная полимерная мембрана · уточнено примыкание'},
  ]){
    let current=await client.get(spec.person),entity=current.state.entities.find(e=>e.id===spec.entityId);assert.ok(entity);
    let evidence=current.state.documents.find(d=>d.id===doc(spec.document));assert.ok(evidence);
    if(evidence.entityId!==entity.id&&!evidence.linkedRecordIds?.includes(entity.id)){
      await mutate({action:'document.links',id:evidence.id,version:evidence.version,linkedRecordIds:[...new Set([...(evidence.linkedRecordIds??[]),entity.id])],reason:'Явная связь учебного оригинала с проверяемой карточкой'},spec.person);
      current=await client.get(spec.person);entity=current.state.entities.find(e=>e.id===spec.entityId);
    }
    result=await mutate({action:'data-review.create',entityVersion:entity.version,input:{entityId:entity.id,section:'technical',status:'confirmed',source:'Учебный original и исходный паспорт; проверка полей, не юридическое заключение',checkedOn:day(0),nextReviewOn:day(30),note:'Фиксируется снимок технических полей; последующая разрешённая правка должна устаревать.',documentIds:[doc(spec.document)]}},spec.person);
    const review=latest(result,'dataReviews');record(spec.caseKey,spec.key,review.id);
    entity=result.state.entities.find(e=>e.id===spec.entityId);result=await mutate({action:'entity.update',id:entity.id,version:entity.version,patch:{data:{...entity.data,[spec.field]:spec.value}}},spec.person);
    const updated=result.state.entities.find(e=>e.id===spec.entityId),snapshot=review.fields.find(f=>f.key==='data.'+spec.field);assert.ok(snapshot);assert.ok(updated.version>review.reviewedEntityVersion);assert.notEqual(snapshot.value,updated.data[spec.field]);
    checks.push({family:12,status:'PASS',reviewId:review.id,entityId:entity.id,reviewedVersion:review.reviewedEntityVersion,actualVersion:updated.version,field:spec.field,actor:spec.person});
  }

  const regulatoryInput={entityId:'CS28-H4',ruleId:'fire-safety',period:'',triggerDate:day(-7),dueDate:day(14),deadlineBasis:'Учебный внутренний график TEST-H4, не автоматический нормативный срок',internalDueDate:day(10),applicabilityBasis:'Собственные эвакуационные выходы, освещение входа и пандус; лифт и платформа отсутствуют',details:'УЧЕБНОЕ обязательство: проверить освещение выхода и приложить результат. Внешние органы не уведомляются автоматически.',responsibleOrganizationId:'ORG-H4',instructionId:null,workId:keyMap['W-H4-ACCESS']??null,meetingId:null,remindDays:3};
  result=await mutate({action:'regulatory.create',input:regulatoryInput},'representative');let regulatory=latest(result,'regulatoryCases');record('CS28-H4-C02','REG-H4-SAFETY',regulatory.id);
  result=await mutate({action:'regulatory.reschedule',id:regulatory.id,version:regulatory.version,internalDueDate:day(9),remindDays:4,reason:'Уточнён собственный внутренний срок подготовки; контрольный срок по основанию не изменён'},'representative');regulatory=latest(result,'regulatoryCases',regulatory.id);assert.equal(regulatory.status,'open');assert.equal(regulatory.dueDate,day(14));assert.equal(regulatory.internalDueDate,day(9));
  checks.push({family:13,status:'PASS',regulatoryId:regulatory.id,statusAfterRead:regulatory.status,actor:'representative',dueDate:regulatory.dueDate,events:regulatory.events.map(e=>e.action)});
  return {keyMap,checks};
}
