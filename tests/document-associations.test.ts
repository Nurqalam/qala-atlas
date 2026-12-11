import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { createDocumentAssociationIndex } from '../lib/document-links.ts';
import { searchHousePassport } from '../lib/house-passport-search.ts';
import type { DocumentRecord, WorkReportInput, WorkspaceState } from '../lib/contracts.ts';
import type { RegulatoryCase } from '../lib/regulatory-contracts.ts';
import { regulatoryEvidenceDocuments } from '../lib/regulatory-evidence.ts';

const now = '2026-11-30T08:00:00Z';
function document(id: string, entityId = 'roof-18', linkedRecordIds: string[] = []): DocumentRecord {
  return { id, entityId, title: id, category: 'Акт', filename: id + '.pdf', source: 'Акт обследования', mime: 'application/pdf', size: 100, fileKey: null, uploadedAt: now, validUntil: null, visibility: 'staff', version: 1, linkedRecordIds };
}
function fixture(): WorkspaceState {
  const state = createSeedState();
  state.documents = []; state.workReports = []; state.publications = []; state.governanceInstructions = []; state.governanceMeetings = [];
  return state;
}

test('one document index retains current and historical evidence relationships with stable order and no duplicates', () => {
  const state = fixture();
  state.documents = [{ ...document('evidence', 'roof-18', ['extra-review', 'extra-review']), workId: 'work-roof-18' }, document('earlier-round')];
  state.works.find(work => work.id === 'work-roof-18')!.acceptanceDocumentId = 'evidence';
  const snapshot: WorkReportInput = { periodFrom: '2026-11-01', periodTo: '2026-11-30', performedAt: '2026-11-30', summary: 'Осмотр', result: 'Результат', quantity: null, unit: '', documentIds: ['evidence', 'earlier-round'] };
  state.workReports = [{ ...snapshot, documentIds: ['evidence'], id: 'report', workId: 'work-roof-18', entityId: 'roof-18', serviceId: 'service', status: 'accepted', version: 4, createdAt: now, updatedAt: now, createdBy: 'Исполнитель', createdByPrincipalId: 'actor', createdByOrganizationId: null, submittedAt: now, acceptedAt: now, rounds: [{ number: 1, version: 2, submittedAt: now, submittedBy: 'Исполнитель', submittedByPrincipalId: 'actor', snapshot, decision: 'accept', comment: 'Принято', reviewedAt: now, reviewedBy: 'Управляющий', reviewedByPrincipalId: 'manager', acceptanceDocumentId: 'evidence' }] }];
  state.publications = [{ id: 'publication', entityId: 'building-18', title: 'Результат осмотра', summary: '', body: 'Описание', coverDocumentId: 'evidence', documentIds: ['evidence'], source: 'Акт', visibility: 'staff', status: 'published', version: 2, createdAt: now, updatedAt: now, publishedAt: now, createdBy: 'Управляющий', updatedBy: 'Управляющий', createdByOrganizationId: null }];
  state.governanceInstructions = [{ id: 'instruction', entityId: 'building-18', title: 'Проверить кровлю', kind: 'internal', description: 'Осмотр', expectedResult: 'Акт', assigneeId: null, assigneeLabel: null, dueDate: '2026-12-01', reviewDueDate: null, remindDays: 3, basis: 'План', documentIds: ['evidence'], meetingId: null, workId: 'work-roof-18', authorityName: '', authorityNumber: '', authorityDate: null, authorityDueDate: null, status: 'answered', version: 3, createdAt: now, updatedAt: now, createdBy: 'Управляющий', createdByParticipantId: 'manager', createdByOrganizationId: null, issuedAt: now, closedAt: null, changeReason: '', responses: [{ id: 'answer', number: 1, text: 'Выполнено', documentIds: ['evidence'], submittedAt: now, submittedBy: 'Исполнитель', submittedByParticipantId: 'actor', decision: null, comment: '', reviewedAt: null, reviewedBy: null }] }];
  state.governanceMeetings = [{ id: 'meeting', entityId: 'building-18', title: 'Собрание', initiator: 'council', initiatorName: 'Совет дома', basis: 'Повестка', format: 'in_person', scheduledAt: now, votingEndsAt: null, location: 'Дом', agenda: 'Ремонт', noticeDate: '2026-11-20', noticeMethod: 'Стенд', noticeDocumentIds: ['evidence'], protocolDocumentId: 'evidence', protocolNumber: '1', protocolDate: '2026-11-30', chair: 'Председатель', secretary: 'Секретарь', decisions: 'Принято', publicationNote: 'Стенд', status: 'recorded', version: 3, createdAt: now, updatedAt: now, createdBy: 'Управляющий', createdByParticipantId: 'manager', createdByOrganizationId: null, announcedAt: now, recordedAt: now, cancelReason: '' }];
  const before = structuredClone(state);
  const index = createDocumentAssociationIndex(state, [{ id: 'extra-review', entityId: 'roof-18', kind: 'entity', title: 'Проверка' }]);
  assert.deepEqual(index.backlinks('evidence').map(link => [link.id, link.relationship]), [
    ['roof-18', 'Объект документа'], ['work-roof-18', 'Приложение к работе'], ['extra-review', 'Связанный материал'], ['work-roof-18', 'Основание приёмки'],
    ['report', 'Подтверждение в отчёте'], ['work-roof-18', 'Материал отчёта работы'], ['report', 'Подача № 1'], ['report', 'Приёмка подачи № 1'], ['work-roof-18', 'Основание проверки отчёта'],
    ['publication', 'Обложка публикации'], ['publication', 'Материал публикации'], ['instruction', 'Основание поручения'], ['instruction', 'Ответ на поручение'], ['meeting', 'Материал собрания'], ['meeting', 'Протокол собрания'],
  ]);
  assert.deepEqual(index.documents('work-roof-18').map(item => item.id), ['evidence', 'earlier-round']);
  assert.deepEqual(index.documents('building-18', true).map(item => item.id), ['evidence', 'earlier-round']);
  assert.deepEqual(index.backlinks('missing'), []);
  assert.deepEqual(state, before);
});

test('indexed descendant lookup keeps house boundaries, rejects malformed implicit work links and terminates cycles', () => {
  const state = fixture(), template = state.entities.find(entity => entity.id === 'roof-18')!;
  state.entities.find(entity => entity.id === 'building-19')!.parentId = 'building-18';
  state.entities.push({ ...template, id: 'cycle-a', parentId: 'cycle-b' }, { ...template, id: 'cycle-b', parentId: 'cycle-a' });
  state.documents = [document('owned'), { ...document('nested-other', 'building-19'), workId: 'work-roof-18' }, document('explicit-common', 'building-19', ['work-roof-18']), document('cycle-document', 'cycle-a')];
  const index = createDocumentAssociationIndex(state);
  assert.deepEqual(index.documents('building-18', true).map(item => item.id), ['owned', 'explicit-common']);
  assert.deepEqual(index.documents('work-roof-18').map(item => item.id), ['explicit-common']);
  assert.deepEqual(index.documents('building-19', true).map(item => item.id), ['nested-other', 'explicit-common']);
  assert.deepEqual(index.documents('cycle-b', true).map(item => item.id), ['cycle-document']);
  assert.equal(index.backlinks('nested-other').some(link => link.id === 'work-roof-18'), false);
});

test('indexes stay isolated between accessible projections and rebuild when relationships change', () => {
  const state = fixture();
  state.documents = [document('owned'), document('foreign-common', 'building-19', ['work-roof-18'])];
  const ownerIndex = createDocumentAssociationIndex(state);
  const restricted = { ...state, entities: state.entities.filter(entity => entity.id !== 'building-19'), documents: state.documents.filter(item => item.id !== 'foreign-common') };
  const restrictedIndex = createDocumentAssociationIndex(restricted);
  assert.deepEqual(ownerIndex.documents('work-roof-18').map(item => item.id), ['foreign-common']);
  assert.deepEqual(restrictedIndex.documents('work-roof-18'), []);
  assert.deepEqual(restrictedIndex.backlinks('foreign-common'), []);
  const updated = { ...state, documents: state.documents.map(item => item.id === 'foreign-common' ? { ...item, linkedRecordIds: [] } : item) };
  assert.deepEqual(createDocumentAssociationIndex(updated).documents('work-roof-18'), []);
  assert.deepEqual(ownerIndex.documents('work-roof-18').map(item => item.id), ['foreign-common']);
  const exportedLinks = ownerIndex.backlinks('foreign-common');
  exportedLinks[0].title = 'Изменение результата'; exportedLinks.pop();
  assert.equal(ownerIndex.backlinks('foreign-common').length, 2);
  assert.notEqual(ownerIndex.backlinks('foreign-common')[0].title, 'Изменение результата');
});

test('house search finds permitted files linked through objects or work while preserving canonical ownership', () => {
  const workspace = fixture();
  workspace.documents = [document('shared-protocol-object', 'building-19', ['building-18']), document('shared-protocol-work', 'building-19', ['work-roof-18']), document('private-unrelated-protocol', 'building-19')];
  const results = searchHousePassport({ query: 'shared-protocol', workspace, houseId: 'building-18' });
  assert.deepEqual(results.filter(item => item.documentId).map(item => item.documentId).sort(), ['shared-protocol-object', 'shared-protocol-work']);
  assert.ok(results.every(item => item.entityId === 'building-19'), 'search does not rewrite the file object');
  assert.ok(results.every(item => item.detail.includes('Связано с')));
  assert.equal(results.find(item => item.documentId === 'shared-protocol-object')!.location.nodeId, 'documents.inspections');
  assert.equal(searchHousePassport({ query: 'private-unrelated-protocol', workspace, houseId: 'building-18' }).length, 0);
  const restricted = { ...workspace, documents: [] };
  assert.equal(searchHousePassport({ query: 'shared-protocol', workspace: restricted, houseId: 'building-18' }).length, 0);
});

test('regulatory current and historical evidence is reachable from the case, house, file backlinks and house search', () => {
  const state = fixture();
  const record: RegulatoryCase = {
    id: 'regulatory-report', entityId: 'building-18', title: 'Ежемесячный отчёт', period: '2026-10', triggerDate: null,
    rule: { id: 'housing-monthly-report', version: '2026-11-30', title: 'Ежемесячный отчёт', requiredSection: 'finance', deadlineLabel: 'До 20-го числа', calculation: 'monthly-report', requiresDelivery: true, sourceArticle: 'Статья 46', sources: [] },
    dueDate: '2026-11-20', deadlineBasis: 'Отчётный период', internalDueDate: null, applicabilityBasis: 'Дом в управлении', details: '', responsibleOrganizationId: null, instructionId: null, workId: 'work-roof-18', meetingId: null, remindDays: 3,
    status: 'prepared', version: 4, createdAt: now, updatedAt: now, createdBy: 'Ответственный', createdByPrincipalId: '', preparedByPrincipalId: null, preparedOn: '2026-11-01', providedOn: null, closedOn: null,
    documentIds: ['report-material'], deliveryDocumentIds: ['report-receipt'], deliveryChannel: '', recipientGroup: '',
    events: [{ id: 'first-submission', action: 'prepared', at: now, occurredOn: '2026-11-01', actor: 'Ответственный', comment: 'Первая подготовка', from: 'open', to: 'prepared', documentIds: ['report-material', 'old-material'] }],
  };
  state.regulatoryCases = [record];
  state.documents = [document('report-material', 'building-19'), document('report-receipt', 'building-19'), document('old-material', 'building-19')];
  const index = createDocumentAssociationIndex(state);
  assert.deepEqual(index.documents(record.id).map(item => item.id), ['report-material', 'report-receipt', 'old-material']);
  assert.deepEqual(index.documents('building-18', true).map(item => item.id), ['report-material', 'report-receipt', 'old-material']);
  assert.deepEqual(index.backlinks('report-material').filter(link => link.kind === 'regulatory').map(link => link.relationship), ['Материал обязательства', 'История обязательства']);
  assert.equal(index.backlinks('report-receipt').find(link => link.id === record.id)?.relationship, 'Подтверждение предоставления');
  const found = searchHousePassport({ query: 'old-material', workspace: state, houseId: 'building-18' });
  assert.equal(found[0]?.documentId, 'old-material');
  assert.equal(found[0]?.entityId, 'building-19');
  const restricted = { ...state, regulatoryCases: [], documents: state.documents.filter(item => item.id !== 'old-material') };
  const scoped = createDocumentAssociationIndex(restricted);
  assert.equal(scoped.references.some(item => item.id === record.id), false);
  assert.deepEqual(scoped.documents('building-18', true), []);
  assert.deepEqual(scoped.backlinks('old-material'), []);
});

test('regulatory evidence choices retain only uploaded same-house or explicitly associated visible files', () => {
  const state = fixture();
  const record = { id: 'regulatory-report', entityId: 'roof-18', instructionId: 'instruction', workId: 'work-roof-18', meetingId: 'meeting' };
  state.entities.find(item => item.id === 'building-19')!.parentId = 'building-18';
  state.documents = [
    document('same-object'), document('same-house', 'building-18'), document('nested-other-house', 'building-19'),
    document('shared-case', 'building-19', [record.id]), document('shared-object', 'building-19', [record.entityId]),
    document('shared-work', 'building-19', [record.workId]), document('shared-meeting', 'building-19', [record.meetingId]),
    document('shared-instruction', 'building-19', [record.instructionId]), document('wrong-context', 'building-19', ['unrelated']),
    { ...document('demo'), demo: true }, { ...document('no-file'), size: 0 },
  ];
  assert.deepEqual(regulatoryEvidenceDocuments(state, record).map(item => item.id), ['same-object', 'same-house', 'shared-case', 'shared-object', 'shared-work', 'shared-meeting', 'shared-instruction']);
  assert.equal(regulatoryEvidenceDocuments(state, record).find(item => item.id === 'shared-case')?.entityId, 'building-19');
  const visible = { ...state, documents: state.documents.filter(item => !item.id.startsWith('shared-')) };
  assert.deepEqual(regulatoryEvidenceDocuments(visible, record).map(item => item.id), ['same-object', 'same-house']);
  const outside = { ...record, entityId: 'city-aktau', id: 'city-case', instructionId: null, workId: null, meetingId: null };
  assert.deepEqual(regulatoryEvidenceDocuments(state, outside), [], 'a city record does not inherit private evidence from every house');
});
