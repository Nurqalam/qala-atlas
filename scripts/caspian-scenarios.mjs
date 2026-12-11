import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { accountDefinitions, caseDefinitions, originalDefinitions, caspianStructuralCoverage, CASPIAN_SOURCE } from '../lib/caspian-seed.ts';
import { populateSecondaryScenarios } from './caspian-secondary-scenarios.mjs';
import { root, sha } from './caspian-http-client.mjs';

export async function populateCaspianScenarios({ client, members, principals, createdAt }) {
  const { get, mutate, call, upload } = client;
  const day = offset => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Oral', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.parse(createdAt) + offset * 86400000));
  const coverage = { version: '0.28.0', createdAt, keyMap: {}, cases: Object.fromEntries(caseDefinitions.map(item => [item.id, { entityId: item.entityId, title: item.title, actor: item.actor, reviewer: item.reviewer, recordIds: [...item.recordIds], documentIds: [], commands: [], state: 'initial' }])), families: [], originals: [] };
  await client.login('admin');
  for (const definition of accountDefinitions.filter(item => item.organizationId)) {
    await mutate({ action: 'organization.assign', version: 0, assignment: { organizationId: definition.organizationId, entityIds: definition.roots, modules: definition.modules, validFrom: createdAt, validTo: null, source: CASPIAN_SOURCE + ' Явное назначение собственной технической службы.' } });
  }
  for (const definition of accountDefinitions.filter(item => !['admin', 'disabled'].includes(item.key))) await client.login(definition.key);
  await client.login('disabled', 401);
  coverage.families.push({ id: 1, status: 'PASS', actors: accountDefinitions.map(item => item.key), evidence: 'http.json' });

  const manifest = JSON.parse(await fs.readFile(path.join(root, 'fixture-assets/caspian-v028/documents/manifest.json'), 'utf8'));
  const documents = {};
  async function storeOriginal(file, workId) {
    const definition = originalDefinitions.find(item => item.key === file.key) ?? file;
    const bytes = await fs.readFile(path.join(root, 'fixture-assets/caspian-v028/documents', file.filename)); assert.equal(sha(bytes), file.sha256);
    const prior = file.key.endsWith('-v2') ? documents[file.key.replace(/-v2$/u, '-v1')] : null;
    const person = file.key.startsWith('D-OFFICE') ? 'office' : file.key.startsWith('D-H4') ? 'representative' : file.key.startsWith('D-SHOP') ? 'shop' : file.key.startsWith('D-H1-LIFT') || file.key.startsWith('D-H3-LIFT') ? 'lift' : 'admin';
    const document = await upload({ entityId: definition.entityId, filename: file.filename, bytes, title: file.title, category: definition.category ?? 'Учебный документ', person, ...(workId ? {workId} : {}), ...(prior ? { revisionOf: prior } : {}) });
    documents[file.key] = document; coverage.keyMap[file.key] = document.id;
    for (const caseId of file.caseIds) { coverage.cases[caseId].documentIds.push(document.id); coverage.cases[caseId].recordIds.push(document.id); }
    coverage.originals.push({ key: file.key, id: document.id, entityId: document.entityId, fileKey: document.fileKey, mime: document.mime, bytes: document.size, sha256: document.sha256, revision: document.revision });
  }
  const reportKeys = ['D-H1-LIFT-ACT-v1','D-H1-LIFT-ACT-v2','D-H1-ROOF-PROGRESS','D-H2-WATER-ACT','D-H3-LIFT-REPORT','D-SHOP-WATER-ACT','D-OFFICE-HVAC-REPORT'];
  for (const file of manifest.originals.filter(file=>!file.key.endsWith('-BANK')&&!reportKeys.includes(file.key))) await storeOriginal(file);

  async function createWork({ key, caseId, entityId, suffix, actor, reviewer, state, documentKey, returnFirst = false, draftOnly = false, existingWorkId }) {
    let p = existingWorkId ? await get() : await mutate({ action: 'work.create', work: { entityId, title: caseDefinitions.find(item => item.id === caseId).title, description: 'Учебное задание: ' + caseDefinitions.find(item => item.id === caseId).description, status: 'planned', priority: suffix.includes('WATER') ? 'high' : 'normal', contractorId: null, dueDate: day(10), plannedAmount: suffix === 'H1-LIFT' ? 120000 : null, actualAmount: 0, source: CASPIAN_SOURCE, serviceId: 'SVC-' + suffix, defectId: 'DEF-' + suffix, contractId: 'CTR-' + suffix, ...(suffix === 'H1-LIFT' || suffix === 'H1-ROOF' ? { estimateId: 'EST-' + suffix } : {}) } });
    let work = existingWorkId ? p.state.works.find(item=>item.id===existingWorkId) : p.state.works.at(-1); const workId = work.id;
    if(existingWorkId){p=await mutate({action:'work.revise',id:workId,version:work.version,patch:{defectId:'DEF-'+suffix,contractId:'CTR-'+suffix}});work=p.state.works.find(item=>item.id===workId);}
    p = await mutate({ action: 'work.assign', id: work.id, version: work.version, responsibility: { executorId: members[actor], reviewerId: reviewer === 'admin' ? 'owner' : members[reviewer], reviewerDeputyId: null, reviewDueDate: day(13) }, reason: 'Явное учебное назначение исполнителя и независимого принимающего' }); work = p.state.works.find(item => item.id === workId);
    coverage.keyMap[key] = work.id; coverage.cases[caseId].recordIds.push(work.id); coverage.cases[caseId].commands.push('work.create', 'work.assign');
    if (state !== 'planned') {
      p = await mutate({ action: 'work.update', id: work.id, version: work.version, status: 'in_progress' }, actor); work = p.state.works.find(item => item.id === workId);
      if (!documents[documentKey]) await storeOriginal(manifest.originals.find(file=>file.key===documentKey), workId);
      if (suffix==='H1-LIFT') await storeOriginal(manifest.originals.find(file=>file.key==='D-H1-LIFT-ACT-v2'), workId);
      const report = { periodFrom: day(0), periodTo: day(0), performedAt: day(0), summary: draftOnly ? 'Промежуточное выполнение; завершение не заявлено.' : 'Учебное обслуживание выполнено по условиям собственной услуги.', result: draftOnly ? 'Работа продолжается. Итоговая проверка ещё не выполнена.' : 'Результат направляется независимому принимающему, без автоматической оплаты.', quantity: null, unit: '', documentIds: [documents[documentKey].id] };
      p = await mutate({ action: 'work-report.save', workId: work.id, workVersion: work.version, version: 0, report }, actor); work = p.state.works.find(item => item.id === workId); let saved = p.state.workReports.find(item => item.workId === workId);
      if (!draftOnly) {
        p = await mutate({ action: 'work-report.submit', id: saved.id, version: saved.version, workVersion: work.version }, actor); work = p.state.works.find(item => item.id === workId); saved = p.state.workReports.find(item => item.id === saved.id);
        if (returnFirst) {
          p = await mutate({ action: 'work-report.review', id: saved.id, version: saved.version, workVersion: work.version, decision: 'return', comment: suffix === 'H1-LIFT' ? 'Уточните результаты десяти циклов двери и проверку блокировки.' : 'Укажите отдельные результаты по двум лифтам и проверке диспетчерской связи.' }, reviewer); work = p.state.works.find(item => item.id === workId); saved = p.state.workReports.find(item => item.id === saved.id);
          if (state === 'completed') {
            p = await mutate({ action: 'work-report.save', workId, workVersion: work.version, id: saved.id, version: saved.version, report: { ...report, summary: 'Замечание устранено. Указаны результаты десяти циклов и проверка блокировки.', documentIds: [documents['D-H1-LIFT-ACT-v2'].id] } }, actor); work = p.state.works.find(item => item.id === workId); saved = p.state.workReports.find(item => item.id === saved.id);
            p = await mutate({ action: 'work-report.submit', id: saved.id, version: saved.version, workVersion: work.version }, actor); work = p.state.works.find(item => item.id === workId); saved = p.state.workReports.find(item => item.id === saved.id);
          }
        }
        if (state === 'completed') {
          p = await mutate({ action: 'work-report.review', id: saved.id, version: saved.version, workVersion: work.version, decision: 'accept', comment: 'Независимая учебная приёмка после устранения замечаний. Оплата оформляется отдельно.', acceptanceDocumentId: documents['D-H1-LIFT-ACT-v2'].id }, reviewer); work = p.state.works.find(item => item.id === workId); saved = p.state.workReports.find(item => item.id === saved.id);
          assert.equal(saved.rounds.length, 2); assert.equal(saved.status, 'accepted'); assert.notEqual(saved.rounds.at(-1).submittedByPrincipalId, saved.rounds.at(-1).reviewedByPrincipalId);
        }
      }
      coverage.keyMap[key.replace(/^W-/u, 'RPT-')] = saved.id; coverage.cases[caseId].recordIds.push(saved.id);
    }
    const reloaded = (await get()).state.works.find(item => item.id === workId); assert.equal(reloaded.status, state);
    coverage.cases[caseId].state = state;
    return workId;
  }
  await createWork({ key: 'W-H1-LIFT', caseId: 'CS28-H1-C01', entityId: 'LIFT-H1-01', suffix: 'H1-LIFT', actor: 'lift', reviewer: 'ksk', state: 'completed', documentKey: 'D-H1-LIFT-ACT-v1', returnFirst: true });
  await createWork({ key: 'W-H1-ROOF', caseId: 'CS28-H1-C02', entityId: 'CS28-H1', suffix: 'H1-ROOF', actor: 'ksk', reviewer: 'admin', state: 'in_progress', documentKey: 'D-H1-ROOF-PROGRESS', draftOnly: true });
  await createWork({ key: 'W-H3-LIFT', caseId: 'CS28-H3-C01', entityId: 'LIFT-H3-01', suffix: 'H3-LIFT', actor: 'lift', reviewer: 'osi', state: 'in_progress', documentKey: 'D-H3-LIFT-REPORT', returnFirst: true });
  await createWork({ key: 'W-H4-ACCESS', caseId: 'CS28-H4-C02', entityId: 'CS28-H4', suffix: 'H4-ACCESS', actor: 'representative', reviewer: 'admin', state: 'planned', documentKey: 'D-H4-SERVICE' });
  await createWork({ key: 'W-SHOP-WATER', caseId: 'CS28-SHOP-C01', entityId: 'CS28-SHOP', suffix: 'SHOP-WATER', actor: 'shop', reviewer: 'admin', state: 'acceptance', documentKey: 'D-SHOP-WATER-ACT' });
  await createWork({ key: 'W-OFFICE-HVAC', caseId: 'CS28-OFFICE-C02', entityId: 'CS28-OFFICE', suffix: 'OFFICE-HVAC', actor: 'office', reviewer: 'admin', state: 'in_progress', documentKey: 'D-OFFICE-HVAC-REPORT', draftOnly: true });
  coverage.families.push({ id: 6, status: 'PASS', keys: ['W-H1-LIFT', 'RPT-H1-LIFT', 'W-H3-LIFT'], evidence: 'http.json' });

  // Actual applicant cookies create requests; administrator assigns a separate handler.
  for (const spec of [{ entityId: 'CS28-H2', caseId: 'CS28-H2-C01', applicant: 'resident', handler: 'ksk', key: 'REQ-H2-WATER' }, { entityId: 'CS28-SHOP', caseId: 'CS28-SHOP-C01', applicant: 'shop', handler: 'admin', key: 'REQ-SHOP-WATER' }]) {
    let p = await mutate({ action: 'request.submit', version: 0, clientSubmissionId: randomUUID(), input: { entityId: spec.entityId, kind: 'maintenance', title: 'Учебная утечка собственного водяного ввода', text: 'Следы влаги у соединения. Просим проверить собственный ввод, зарегистрировать дефект и выполнить связанную работу.', applicantRelation: spec.applicant === 'resident' ? 'tenant' : 'representative', relationBasis: 'Учебная роль заявителя; реальное право не устанавливается.' } }, spec.applicant);
    let request = p.state.requests.at(-1); const id = request.id;
    p = await mutate({ action: 'request.assign', id, version: request.version, assigneeId: spec.handler === 'admin' ? 'owner' : members[spec.handler], dueDate: day(10), deadlineBasis: 'Учебный ручной срок по сценарию, не автоматический юридический расчёт.', reason: 'Назначен исполнитель по собственной области' }); request = p.state.requests.find(item => item.id === id);
    coverage.keyMap[spec.key] = id; coverage.cases[spec.caseId].recordIds.push(id);
    if (spec.applicant === 'resident') {
      const payload = (await call('/api/city/incidents', { body: { action: 'register', key: randomUUID(), revision: p.state.revision, sourceRequestId: id, input: { organizationId: 'ORG-KSK', entityId: spec.entityId, affectedEntityIds: ['CS28-UTILITY'], category: 'Учебная сеть воды', priority: 'high', title: 'Т-2 · утечка собственного ввода', description: 'Учебный случай из обращения жителя. Общий технический узел доступен КСК отдельным разрешением. Работу проверяют отдельно.', discoveredAt: createdAt, dueDate: day(10), source: CASPIAN_SOURCE, documentIds: [documents['D-H2-WATER-INSPECTION'].id] } } })).payload;
      const incidentId = payload.result.incidentId; coverage.keyMap['INCIDENT-H2-WATER'] = incidentId; coverage.cases[spec.caseId].recordIds.push(incidentId);
      let ir=payload;
      for(const command of [{action:'assign',responsibleId:members.ksk,reviewerId:'owner',reason:'Назначена техническая служба собственного КСК и независимый принимающий'},{action:'start',reason:'Начато обследование собственного ввода'},{action:'create-work',templateId:'SVC-H2-WATER',title:'Т-2 · устранение утечки ввода',description:'Работа из реального учебного обращения и случая, по собственному вводу воды',dueDate:day(10),executorId:members.ksk,reviewerId:'owner',required:true,reason:'Учебное задание по зарегистрированному случаю'}]){const latest=ir.selected??ir.items.find(item=>item.id===incidentId);ir=(await call('/api/city/incidents',{body:{...command,id:incidentId,version:latest.version,revision:ir.revision,key:randomUUID()}})).payload;}
      await createWork({ key:'W-H2-WATER',caseId:'CS28-H2-C01',entityId:'CS28-H2',suffix:'H2-WATER',actor:'ksk',reviewer:'admin',state:'acceptance',documentKey:'D-H2-WATER-ACT',existingWorkId:ir.result.workId });
      coverage.families.push({id:10,status:'PASS',incidentId,workId:ir.result.workId,state:'in_progress',evidence:'http.json'});
    }
  }
  coverage.families.push({ id: 5, status: 'PASS', keys: ['REQ-H2-WATER', 'REQ-SHOP-WATER'], evidence: 'http.json' });

  for (const [meterId, first, second, actor, caseId] of [['METER-H3-HEAT', 120, 136, 'osi', 'CS28-H3-C02'], ['METER-SHOP-WATER', 20, 24, 'shop', 'CS28-SHOP-C01'], ['METER-OFFICE-ELECTRIC', 1200, 1460, 'office', 'CS28-OFFICE-C02']]) {
    for (const [date, value] of [[day(-30), first], [day(0), second]]) {
      const p = await mutate({ action: 'reading.create', reading: { meterId, date, value, source: CASPIAN_SOURCE } }, actor); const reading = p.state.readings.at(-1); coverage.cases[caseId].recordIds.push(reading.id);
    }
  }
  await mutate({ action: 'tariff.create', tariff: { entityId: 'CS28-H3', providerId: 'ORG-OSI', service: 'Учебное тепло', rate: 4800, unit: 'Гкал', validFrom: day(-30), validTo: null, category: 'Учебный общедомовой учёт', basis: 'D-H3-HEAT-TERMS.pdf; не официальный тариф' } }, 'osi');
  for (const [kind, amount, title, workId] of [['opening', 100000, 'Учебный начальный остаток', null], ['income', 1000, 'TEST-H3-TRANSFER-01 · учебное поступление', null], ['commitment', 120000, 'Учебное обязательство по приёмке, без оплаты', null]]) {
    const p = await mutate({ action: 'ledger.create', entry: { entityId: 'CS28-H3', fund: 'current', kind, amount, date: day(0), title, workId, commitmentId: null, source: CASPIAN_SOURCE } }, 'osi'); if (kind === 'income') coverage.keyMap['LEDGER-H3-INCOME'] = p.state.ledger.at(-1).id;
  }
  await mutate({ action: 'ledger.create', entry: { entityId: 'CS28-H1', fund: 'current', kind: 'commitment', amount: 120000, date: day(0), title: 'Обязательство после учебной приёмки двери лифта; не платёж', workId: coverage.keyMap['W-H1-LIFT'], commitmentId: null, source: CASPIAN_SOURCE } }, 'ksk');
  const bankBytes = Buffer.from('date;description;reference;amount;balance\r\n' + day(0) + ';УЧЕБНЫЙ ДОКУМЕНТ. НЕ ДЛЯ РЕАЛЬНЫХ ОПЕРАЦИЙ;TEST-H3-TRANSFER-01;+1000;101000\r\n' + day(0) + ';Несверенная учебная строка;TEST-H3-TRANSFER-02;+500;101500\r\n');
  const bankForm = new FormData(); bankForm.set('file', new File([bankBytes], 'D-H3-BANK.csv', { type: 'text/csv' })); bankForm.set('input', JSON.stringify({ entityId: 'CS28-H3', fund: 'current', accountLabel: 'TEST-ACCOUNT-H3-CURRENT', periodFrom: day(0), periodTo: day(0), openingBalanceMinor: 10000000, closingBalanceMinor: 10150000, overlapReason: 'Собственная учебная выписка' })); bankForm.set('mapping', JSON.stringify({ date: 0, description: 1, reference: 2, amount: 3, balance: 4 })); bankForm.set('delimiter', ';'); bankForm.set('source', CASPIAN_SOURCE); bankForm.set('dataClass', 'operational');
  let p = (await call('/api/bank-statements', { person: 'osi', form: bankForm })).payload;
  let statement = p.state.bankStatements.find(item => item.id === p.importedStatementId), ledger = p.state.ledger.find(item => item.id === coverage.keyMap['LEDGER-H3-INCOME']);
  p = await mutate({ action: 'bank-statement.match', id: statement.id, version: statement.version, lineId: statement.lines[0].id, ledgerEntryId: ledger.id, ledgerVersion: ledger.version, reason: 'Сопоставлена учебная строка по сумме и TEST reference' }, 'osi');
  statement = p.state.bankStatements.find(item => item.id === statement.id); const bankDocument = p.state.documents.find(item => item.id === statement.sourceDocumentId); assert.equal(statement.sourceSha256, sha(bankBytes)); assert.equal(sha((await call('/api/documents/'+bankDocument.id,{person:'osi',binary:true})).payload), statement.sourceSha256); documents['D-H3-BANK'] = bankDocument;
  coverage.keyMap['BANK-H3-01'] = statement.id; coverage.keyMap['D-H3-BANK'] = bankDocument.id; coverage.cases['CS28-H3-C02'].recordIds.push(statement.id, bankDocument.id, ledger.id);
  coverage.originals.push({ key: 'D-H3-BANK', id: bankDocument.id, fileKey: bankDocument.fileKey, bytes: bankDocument.size, sha256: statement.sourceSha256, mime: bankDocument.mime });
  coverage.families.push({ id: 11, status: 'PASS', keys: ['BANK-H3-01', 'LEDGER-H3-INCOME'], evidence: 'http.json' });

  await populateSecondaryScenarios({ client, coverage, documents, members, principals, day });

  const media = JSON.parse(await fs.readFile(path.join(root, 'fixture-assets/caspian-v028/images/manifest.json'), 'utf8'));
  for (const file of media.originals) {
    const bytes = await fs.readFile(path.join(root, 'fixture-assets/caspian-v028/images', file.filename)); assert.equal(sha(bytes), file.sha256);
    const actor = accountDefinitions.find(item => item.roots.includes(file.entityId) && !['lift', 'resident'].includes(item.key))?.key ?? 'admin';
    const document = await upload({ entityId: file.entityId, filename: file.filename, bytes, title: 'Общий вид здания · сгенерированное учебное изображение', category: 'Контекст здания, не фото дефекта', person: actor, source: 'Сгенерированное учебное изображение. Imagegen; '+file.createdAt+'. Контекст здания, не осмотр, дефект, приёмка или до/после.' });
    const key = caseDefinitions.find(item => item.entityId === file.entityId).imageKey; coverage.keyMap[key] = document.id;
    coverage.originals.push({ key, id: document.id, entityId: file.entityId, fileKey: document.fileKey, mime: document.mime, bytes: document.size, sha256: document.sha256, width: file.width, height: file.height, role: file.role });
    for (const c of caseDefinitions.filter(item => item.entityId === file.entityId)) { coverage.cases[c.id].recordIds.push(document.id); coverage.cases[c.id].documentIds.push(document.id); }
    // Links do not broaden the original's ACL. Only currently authorized readers can follow them.
    await mutate({ action: 'document.links', id: document.id, version: document.version, linkedRecordIds: caseDefinitions.filter(item => item.entityId === file.entityId).map(item => item.id), reason: 'Одна самостоятельная иллюстрация здания связана с двумя собственными кейсами' });
  }
  for (const [entityId, person, caseId, title] of [['CS28-H2', 'ksk', 'CS28-H2-C02', 'Осмотр освещения и доступного маршрута Т-2'], ['CS28-SHOP', 'shop', 'CS28-SHOP-C02', 'Собственные услуги и режим работы магазина']]) {
    for (const published of [true, false]) {
      const imageId = coverage.keyMap[entityId === 'CS28-H2' ? 'IMG-H2' : 'IMG-SHOP'];
      let q = await mutate({ action: 'publication.save', version: 0, publication: { entityId, title: (published ? '' : 'Черновик · ') + title, summary: 'Сведения учебного объекта; все данные вымышлены.', body: 'Материал относится только к своему объекту. Изображение создано для учебного контекста здания; оно не доказывает осмотр, дефект или выполнение работы.', coverDocumentId: imageId, documentIds: [imageId], visibility: 'staff', source: CASPIAN_SOURCE } }, person);
      let publication = q.state.publications.at(-1);
      if (published) { q = await mutate({ action: 'publication.status', id: publication.id, version: publication.version, status: 'published', reason: 'Учебное оповещение собственной области' }, person); publication = q.state.publications.find(item => item.id === publication.id); }
      coverage.cases[caseId].recordIds.push(publication.id); if (published) coverage.keyMap[entityId === 'CS28-H2' ? 'PUB-H2-YARD' : 'PUB-SHOP-01'] = publication.id;
    }
  }
  coverage.families.push({ id: 4, status: 'PASS', evidence: 'http.json', originals: media.originals.length, framesPerBuilding: 1 });

  // Only the administrator can commit the existing generic importer. The office
  // original is real and office export is still limited by ordinary projection.
  const importText = await fs.readFile(path.join(root, 'fixture-assets/caspian-v028/documents/D-OFFICE-EQUIPMENT.csv'), 'utf8');
  const preview = (await call('/api/import', { body: { phase: 'preview', format: 'csv', text: importText, revision: (await get()).state.revision } })).payload; assert.equal(preview.preview.valid, true);
  await call('/api/import', { body: { phase: 'commit', format: 'csv', text: importText, revision: preview.preview.revision } });
  const invalid = (await call('/api/import', { body: { phase: 'preview', format: 'csv', text: 'typeId;name\r\nmissing-type;Ошибка учебного импорта\r\n', revision: (await get()).state.revision } })).payload; assert.equal(invalid.preview.valid, false);
  await call('/api/import', { person: 'office', body: { phase: 'preview', format: 'csv', text: importText, revision: (await get()).state.revision }, status: 403 });
  const exported = (await call('/api/export', { person: 'office' })).payload; assert.ok(JSON.stringify(exported).includes('CS28-OFFICE')); assert.ok(!JSON.stringify(exported).includes('CS28-SHOP'));
  coverage.families.push({ id: 14, status: 'PASS', evidence: 'http.json', operator: 'admin', supportedScopedImport: false, limitation: 'Существующий общий importer доступен администратору; scoped office preview/commit намеренно запрещены.' });

  for (const [caseId, info] of Object.entries(coverage.cases)) {
    const current = (await get()).state.entities.find(item => item.id === caseId);
    await mutate({ action: 'entity.update', id: caseId, version: current.version, patch: { data: { ...current.data, caseRecordIds: JSON.stringify([...new Set(info.recordIds)]) } } });
    for (const id of info.documentIds) {
      const doc = (await get()).state.documents.find(item => item.id === id);
      if (doc && !doc.bankStatementId) await mutate({ action: 'document.links', id: doc.id, version: doc.version, linkedRecordIds: [...new Set([...(doc.linkedRecordIds ?? []), caseId])], reason: 'Материал связанного учебного кейса' });
    }
  }
  const final = await get(); coverage.structure = caspianStructuralCoverage(final.state);
  const readIds=new Set([...coverage.structure.modules.flatMap(module=>module.recordIds.slice(0,1)),...coverage.structure.types.flatMap(type=>type.recordIds.slice(0,1)),...coverage.structure.templates.filter(item=>item.status==='applicable').map(item=>item.recordId)]);
  coverage.catalogReadback=[];
  for(const id of readIds){const response=(await call('/api/records/'+encodeURIComponent(id))).payload;assert.ok(JSON.stringify(response).includes(id));coverage.catalogReadback.push({id,status:200,action:'record.export.read',actor:'admin'});} coverage.counts = { entities: final.state.entities.length, works: final.state.works.length, documents: final.state.documents.length, cases: Object.keys(coverage.cases).length, accounts: accountDefinitions.length };
  for (const original of coverage.originals) assert.equal(sha((await call('/api/documents/' + original.id, { binary: true })).payload), original.sha256);
  for(const family of [...new Set(coverage.secondary.checks.map(item=>item.family))]) coverage.families.push({id:family,status:'PASS',evidence:'http.json',checks:coverage.secondary.checks.filter(item=>item.family===family)});
  coverage.families.push({id:3,status:'PASS',evidence:'http.json',originals:coverage.originals.map(item=>item.id)});
  coverage.applicationHttp = client.requests.length; coverage.finishedAt = new Date().toISOString();
  return coverage;
}
