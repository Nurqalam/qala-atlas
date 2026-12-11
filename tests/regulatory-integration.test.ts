import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyRegulatoryMutation, regulatoryMeta } from '../lib/regulatory.ts';
import { applyGovernanceMutation } from '../lib/governance.ts';
import { applyMediaMutation } from '../lib/publications.ts';
import { filterWorkspace, organizationReferences } from '../lib/workspace-policy.ts';
import { buildRecordExport, createExportRecordIndex, recordExportCsv } from '../lib/record-export.ts';
import { createDocumentAssociationIndex, documentBacklinks, documentsForRecord } from '../lib/document-links.ts';
import { regulatoryEvidenceDocuments } from '../lib/regulatory-evidence.ts';
import type { DocumentRecord, SectionKey, ViewRole, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { RegulatoryCaseInput, RegulatoryMutation } from '../lib/regulatory-contracts.ts';

const NOW = '2026-11-30T10:00:00.000Z';
const WORKSPACE = 'ws_' + 'd'.repeat(32);
const HOUSE = 'building-18';
const OPTIONS = { workspaceId: WORKSPACE, exportedAt: NOW };
const MODULES: SectionKey[] = ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents', 'relations', 'history'];
const OWNER: WorkspaceSession = {
  principalId: 'secret-reg-integration-owner', ownerId: 'secret-reg-integration-owner', email: 'owner@example.test',
  actor: 'Владелец', workspaceId: WORKSPACE, isOwner: true, membership: null,
};

function member(name: string, role: ViewRole = 'manager', organizationId = 'org-manager'): WorkspaceSession {
  const membership = {
    id: 'reg-integration-member-' + name, workspaceId: WORKSPACE, principalId: 'secret-reg-integration-' + name,
    email: name + '@example.test', organizationId, role, entityIds: [HOUSE], modules: [...MODULES],
    validFrom: '2020-01-01T00:00:00Z', validTo: '2099-01-01T00:00:00Z', revokedAt: null,
    version: 1, createdBy: OWNER.principalId,
  };
  return { ...OWNER, principalId: membership.principalId, email: membership.email, actor: name, isOwner: false, membership };
}
const MANAGER = member('manager');
const REVIEWER = member('reviewer');
const OTHER = member('other', 'manager', 'org-lift');
const RESIDENT = member('resident', 'resident');
const PUBLIC = member('public', 'public');

function document(id: string, visibility: DocumentRecord['visibility'] = 'staff', entityId = HOUSE): DocumentRecord {
  return {
    id, entityId, title: id, category: 'Документ', filename: id + '.pdf', uploadedAt: NOW, validUntil: null,
    visibility, source: 'Загруженный файл', fileKey: 'private-storage-key/' + id, mime: 'application/pdf', size: 400, version: 1,
  };
}

function fixture(): WorkspaceState {
  const state = createSeedState();
  state.organizationAssignments = ['org-manager', 'org-lift'].map(organizationId => ({
    id: 'reg-integration-assignment-' + organizationId, organizationId, entityIds: [HOUSE], modules: [...MODULES],
    validFrom: '2020-01-01T00:00:00Z', validTo: '2099-01-01T00:00:00Z', source: 'Договор управления',
    revokedAt: null, version: 1, updatedAt: NOW, createdBy: 'Владелец', updatedBy: 'Владелец',
  }));
  state.documents = [
    document('reg-public-material', 'public'), document('reg-initial-material'), document('reg-corrected-material'),
    document('reg-delivery-receipt'), document('reg-review-act'), document('reg-foreign-shared', 'staff', 'building-19'),
  ];
  return state;
}

const INPUT: RegulatoryCaseInput = {
  entityId: HOUSE, ruleId: 'housing-monthly-report', period: '2026-10', triggerDate: null,
  dueDate: '2026-11-20', deadlineBasis: 'Статья 46, пункт 1; контрольная дата по отчётному периоду.',
  internalDueDate: '2026-11-18', applicabilityBasis: 'Управление домом по договору.', details: 'REPORT_PRIVATE_DETAILS',
  responsibleOrganizationId: 'org-manager', instructionId: null, workId: 'work-roof-18', meetingId: null, remindDays: 3,
};

const last = (state: WorkspaceState) => state.regulatoryCases!.at(-1)!;
function mutate(state: WorkspaceState, mutation: RegulatoryMutation, session = MANAGER): WorkspaceState {
  return applyRegulatoryMutation(state, session, JSON.parse(JSON.stringify(mutation)), NOW);
}

function scenario() {
  let state = fixture();
  state = applyGovernanceMutation(state, MANAGER, {
    action: 'governance.instruction.save', version: 0,
    input: {
      entityId: HOUSE, title: 'Подготовить ежемесячный отчёт', kind: 'internal', description: 'Собрать приложения',
      expectedResult: 'Отчёт с подтверждениями', assigneeId: null, dueDate: '2026-11-20', reviewDueDate: null,
      remindDays: 3, basis: 'План организации', documentIds: [], meetingId: null, workId: 'work-roof-18',
      authorityName: '', authorityNumber: '', authorityDate: null, authorityDueDate: null,
    },
  }, [], NOW).state;
  const instructionId = state.governanceInstructions![0].id;
  state = applyGovernanceMutation(state, MANAGER, {
    action: 'governance.meeting.save', version: 0,
    input: {
      entityId: HOUSE, title: 'Рассмотрение отчёта', initiator: 'management', initiatorName: 'Управляющая организация',
      basis: 'Договор управления', format: 'in_person', scheduledAt: '2026-11-19T18:00:00+05:00', votingEndsAt: null,
      location: 'Помещение управления', agenda: 'Рассмотрение отчёта', noticeDate: null, noticeMethod: '', noticeDocumentIds: [],
      protocolDocumentId: null, protocolNumber: '', protocolDate: null, chair: '', secretary: '', decisions: '', publicationNote: '',
    },
  }, [], NOW).state;
  const meetingId = state.governanceMeetings![0].id;
  state = mutate(state, { action: 'regulatory.create', input: { ...INPUT, instructionId, meetingId } });
  const caseId = last(state).id;
  const advance = (step: 'prepare' | 'provide' | 'close' | 'reopen', occurredOn: string, documentIds: string[], session = MANAGER) => {
    state = mutate(state, {
      action: 'regulatory.advance', id: caseId, version: last(state).version, step, occurredOn, documentIds,
      comment: step === 'reopen' ? 'HISTORY_PRIVATE_CORRECTION' : 'Внесено подтверждение действия.',
      ...(step === 'provide' ? { channel: 'Личное вручение', recipientGroup: 'Совет дома' } : {}),
    }, session);
  };
  advance('prepare', '2026-11-05', ['reg-public-material', 'reg-initial-material']);
  advance('provide', '2026-11-06', ['reg-delivery-receipt']);
  advance('close', '2026-11-07', ['reg-review-act'], REVIEWER);
  advance('reopen', '2026-11-08', []);
  advance('prepare', '2026-11-09', ['reg-corrected-material']);
  state = mutate(state, { action: 'regulatory.create', input: {
    ...INPUT, ruleId: 'privacy-processing-basis', period: '', triggerDate: '2026-11-01', dueDate: '2026-12-01',
    internalDueDate: null, responsibleOrganizationId: null, workId: null, details: 'OWNER_ONLY_CASE_DETAILS',
  } }, OWNER);
  const privateCaseId = last(state).id;
  state = applyMediaMutation(state, OWNER, {
    action: 'document.links', id: 'reg-public-material', version: 1,
    linkedRecordIds: [caseId, privateCaseId], reason: 'Материал связанных процедур.',
  }, NOW);
  state = applyMediaMutation(state, OWNER, {
    action: 'document.links', id: 'reg-foreign-shared', version: 1, linkedRecordIds: [caseId], reason: 'Общее приложение.',
  }, NOW);
  return { state, caseId, privateCaseId, instructionId, meetingId };
}

test('filtered house and addressed exports hide regulatory cases, backlinks and audits from residents, public and another organization', () => {
  const { state, caseId, privateCaseId } = scenario();
  const original = structuredClone(state);
  for (const session of [RESIDENT, PUBLIC, OTHER]) {
    const projected = filterWorkspace(state, session);
    assert.deepEqual(projected.regulatoryCases, []);
    assert.ok(projected.audit.every(event => !event.action.startsWith('regulatory.')));
    const publicMaterial = projected.documents.find(item => item.id === 'reg-public-material');
    if (session === PUBLIC) assert.equal(publicMaterial, undefined, 'the public role has no documents module');
    else {
      assert.ok(publicMaterial);
      assert.deepEqual(publicMaterial.linkedRecordIds, []);
    }
    const associations = createDocumentAssociationIndex(projected);
    assert.ok(associations.references.every(reference => reference.kind !== 'regulatory'));
    assert.ok(documentBacklinks(projected, 'reg-public-material').every(link => link.kind !== 'regulatory'));
    assert.deepEqual(documentsForRecord(projected, caseId), []);
    for (const id of [caseId, privateCaseId, 'missing-regulatory-case']) {
      assert.throws(() => buildRecordExport(projected, id, OPTIONS), { code: 'NOT_FOUND', message: 'Запись не найдена.' });
    }
    const payload = buildRecordExport(projected, HOUSE, { ...OPTIONS, scope: 'subtree' });
    for (const text of [JSON.stringify(payload), recordExportCsv(payload), JSON.stringify(projected)]) {
      for (const secret of [caseId, privateCaseId, 'REPORT_PRIVATE_DETAILS', 'OWNER_ONLY_CASE_DETAILS', 'HISTORY_PRIVATE_CORRECTION']) {
        assert.equal(text.includes(secret), false, session.actor + ': ' + secret);
      }
    }
    assert.deepEqual(regulatoryMeta(state, session, NOW).cases, {});
    assert.deepEqual(regulatoryMeta(state, session, NOW).notices, []);
  }
  assert.deepEqual(state, original);
});

test('manager projection preserves the same document, work, instruction and meeting graph in both directions', () => {
  const { state, caseId, privateCaseId, instructionId, meetingId } = scenario();
  const projected = filterWorkspace(state, MANAGER);
  const options = { ...OPTIONS, organizationRefs: organizationReferences(state, MANAGER, NOW) };
  const index = createExportRecordIndex(projected, options);
  assert.deepEqual(projected.regulatoryCases!.map(record => record.id), [caseId]);
  assert.deepEqual(projected.documents.find(item => item.id === 'reg-public-material')!.linkedRecordIds, [caseId]);
  for (const target of ['reg-corrected-material', 'reg-initial-material', 'reg-delivery-receipt', 'reg-review-act', 'reg-public-material', 'work-roof-18', instructionId, meetingId]) {
    assert.ok(index.get(caseId)!.links.some(link => link.id === target), 'forward: ' + target);
    assert.ok(index.get(target)!.links.some(link => link.id === caseId), 'reverse: ' + target);
    const url = new URL(index.get(caseId)!.links.find(link => link.id === target)!.url, 'https://example.test');
    assert.equal(url.searchParams.get('workspaceId'), WORKSPACE);
  }
  const documents = documentsForRecord(projected, caseId).map(item => item.id).sort();
  assert.deepEqual(documents, ['reg-corrected-material', 'reg-delivery-receipt', 'reg-initial-material', 'reg-public-material', 'reg-review-act']);
  assert.ok(documentBacklinks(projected, 'reg-initial-material').some(link => link.id === caseId && link.relationship === 'История обязательства'));
  assert.ok(documentBacklinks(projected, 'reg-corrected-material').some(link => link.id === caseId && link.relationship === 'Материал обязательства'));
  assert.throws(() => buildRecordExport(projected, privateCaseId, options), { code: 'NOT_FOUND' });
});

test('case JSON and CSV retain the rule snapshot, chronology and versions while omitting principals, storage keys and hidden records', () => {
  const { state, caseId } = scenario();
  const raw = state.regulatoryCases!.find(record => record.id === caseId)!;
  assert.ok(raw.createdByPrincipalId);
  assert.ok(raw.preparedByPrincipalId);
  for (const session of [OWNER, MANAGER]) {
    const projected = filterWorkspace(state, session);
    const options = { ...OPTIONS, scope: 'subtree' as const, organizationRefs: organizationReferences(state, session, NOW) };
    const payload = buildRecordExport(projected, caseId, options);
    assert.equal(payload.root.kind, 'regulatoryCase');
    assert.equal(payload.root.version, raw.version);
    assert.equal(payload.root.typeId, raw.rule.id);
    assert.equal(payload.workspaceRevision, state.revision);
    assert.equal(payload.binaryFilesIncluded, false);
    assert.deepEqual(payload.root.data.rule, raw.rule);
    assert.equal(payload.root.data.dueDate, raw.dueDate);
    assert.equal(payload.root.data.preparedOn, '2026-11-09');
    assert.equal(payload.root.data.providedOn, null);
    const events = payload.root.data.events as Array<{ action: string; occurredOn: string | null; documentIds: string[] }>;
    assert.deepEqual(events.map(event => [event.action, event.occurredOn]), raw.events.map(event => [event.action, event.occurredOn]));
    assert.ok(events.some(event => event.documentIds.includes('reg-initial-material')));
    assert.ok(events.some(event => event.documentIds.includes('reg-delivery-receipt')));
    assert.ok(payload.records.every(record => record.id === caseId || record.kind === 'document'));
    for (const output of [JSON.stringify(payload), recordExportCsv(payload)]) {
      for (const secret of ['secret-reg-integration-', 'createdByPrincipalId', 'preparedByPrincipalId', 'private-storage-key/', 'fileKey']) {
        assert.equal(output.includes(secret), false, secret);
      }
    }
    const csv = recordExportCsv(payload);
    assert.ok(csv.includes('/rule/version'));
    assert.ok(csv.includes('/rule/sourceArticle'));
    assert.ok(csv.includes('/events'));
  }
});

test('an explicit shared-document link includes only an authorized file and never imports the canonical other house', () => {
  const { state, caseId } = scenario();
  const ownerProjection = filterWorkspace(state, OWNER);
  const ownerExport = buildRecordExport(ownerProjection, caseId, { ...OPTIONS, scope: 'subtree' });
  const ids = new Set(ownerExport.records.map(record => record.id));
  assert.ok(ids.has('reg-foreign-shared'));
  assert.equal(ids.has('building-19'), false);
  assert.equal(ownerExport.records.find(record => record.id === 'reg-foreign-shared')!.entityId, 'building-19');
  assert.ok(documentsForRecord(ownerProjection, caseId).some(document => document.id === 'reg-foreign-shared'));
  for (const session of [MANAGER, RESIDENT]) {
    const projected = filterWorkspace(state, session);
    assert.equal(projected.documents.some(document => document.id === 'reg-foreign-shared'), false);
    assert.equal(documentsForRecord(projected, caseId).some(document => document.id === 'reg-foreign-shared'), false);
    assert.deepEqual(documentBacklinks(projected, 'reg-foreign-shared'), []);
    assert.throws(() => buildRecordExport(projected, 'reg-foreign-shared', OPTIONS), { code: 'NOT_FOUND' });
    const payload = buildRecordExport(projected, session === MANAGER ? caseId : HOUSE, { ...OPTIONS, scope: 'subtree' });
    assert.equal(JSON.stringify(payload).includes('reg-foreign-shared'), false);
  }
});

test('work and house exports include the case and historical evidence without expanding into unrelated private cases', () => {
  const { state, caseId, privateCaseId } = scenario();
  const projected = filterWorkspace(state, MANAGER);
  for (const rootId of ['work-roof-18', HOUSE]) {
    const payload = buildRecordExport(projected, rootId, { ...OPTIONS, scope: 'subtree' });
    const ids = new Set(payload.records.map(record => record.id));
    for (const id of [caseId, 'reg-initial-material', 'reg-delivery-receipt', 'reg-review-act', 'reg-corrected-material']) assert.ok(ids.has(id), id);
    for (const id of [privateCaseId, 'reg-foreign-shared', 'building-19']) assert.equal(ids.has(id), false, id);
    assert.equal(JSON.stringify(payload).includes('OWNER_ONLY_CASE_DETAILS'), false);
  }
});

test('losing documents or linked-work access redacts export links and disables review without changing stored evidence', () => {
  const { state, caseId } = scenario();
  const rawBefore = structuredClone(state);
  const narrowed = { ...MANAGER, membership: { ...MANAGER.membership!, modules: ['overview', 'finance', 'history'] as SectionKey[] } };
  const projected = filterWorkspace(state, narrowed);
  const record = projected.regulatoryCases!.find(item => item.id === caseId)!;
  assert.equal(record.documentsRestricted, true);
  assert.equal(record.linksRestricted, true);
  assert.equal(record.workId, null);
  assert.deepEqual(record.documentIds, []);
  assert.ok(record.events.every(event => event.documentIds.length === 0));
  const payload = buildRecordExport(projected, caseId, { ...OPTIONS, scope: 'subtree' });
  assert.deepEqual(payload.records.map(item => item.id), [caseId]);
  assert.ok(payload.root.links.every(link => link.kind !== 'document' && link.kind !== 'work'));
  const serialized = JSON.stringify(payload);
  for (const hidden of ['reg-initial-material', 'reg-corrected-material', 'reg-delivery-receipt', 'reg-review-act', 'work-roof-18']) assert.equal(serialized.includes(hidden), false, hidden);
  const permissions = regulatoryMeta(state, narrowed, NOW).cases[caseId];
  assert.equal(permissions.prepare, false);
  assert.equal(permissions.provide, false);
  assert.equal(permissions.close, false);
  assert.deepEqual(state, rawBefore);
});

test('evidence selection works on a staff projection with redacted storage keys and cannot expose foreign files', () => {
  const { state, caseId } = scenario();
  const projected = filterWorkspace(state, MANAGER);
  const record = projected.regulatoryCases!.find(item => item.id === caseId)!;
  assert.ok(projected.documents.every(document => document.fileKey === null));
  const choices = regulatoryEvidenceDocuments(projected, record);
  assert.ok(choices.some(document => document.id === 'reg-corrected-material'));
  assert.ok(choices.some(document => document.id === 'reg-initial-material'));
  assert.equal(choices.some(document => document.id === 'reg-foreign-shared'), false);
  const noDocuments = { ...MANAGER, membership: { ...MANAGER.membership!, modules: MODULES.filter(section => section !== 'documents') } };
  assert.deepEqual(regulatoryEvidenceDocuments(filterWorkspace(state, noDocuments), record), []);
});

test('document-link edits retain hidden regulatory associations and keep stale document versions rejected', () => {
  const { state, caseId, privateCaseId } = scenario();
  // Members can edit staff documents while the owner controls publication visibility.
  const target = state.documents.find(document => document.id === 'reg-initial-material')!;
  let linked = applyMediaMutation(state, OWNER, {
    action: 'document.links', id: target.id, version: target.version,
    linkedRecordIds: [caseId, privateCaseId], reason: 'Два связанных процесса.',
  }, NOW);
  const visibleDocument = filterWorkspace(linked, MANAGER).documents.find(document => document.id === target.id)!;
  assert.deepEqual(visibleDocument.linkedRecordIds, [caseId]);
  linked = applyMediaMutation(linked, MANAGER, {
    action: 'document.links', id: target.id, version: visibleDocument.version,
    linkedRecordIds: [], reason: 'Снять доступную прямую связь.',
  }, NOW);
  assert.deepEqual(linked.documents.find(document => document.id === target.id)!.linkedRecordIds, [privateCaseId]);
  assert.deepEqual(filterWorkspace(linked, MANAGER).documents.find(document => document.id === target.id)!.linkedRecordIds, []);
  assert.ok(documentsForRecord(filterWorkspace(linked, MANAGER), caseId).some(document => document.id === target.id), 'historical evidence survives removal of an explicit backlink');
  assert.throws(() => applyMediaMutation(linked, MANAGER, {
    action: 'document.links', id: target.id, version: visibleDocument.version,
    linkedRecordIds: [caseId], reason: 'Повтор старого запроса.',
  }, NOW), { code: 'CONFLICT', status: 409 });
});

test('a JSON mutation round trip advances record and workspace versions while a stale record version preserves the committed state', () => {
  const { state, caseId } = scenario();
  const before = buildRecordExport(filterWorkspace(state, MANAGER), caseId, OPTIONS);
  const request: RegulatoryMutation = {
    action: 'regulatory.reschedule', id: caseId, version: before.root.version!,
    internalDueDate: '2026-12-05', remindDays: 4, reason: 'Уточнение внутреннего контроля.',
  };
  const committed = mutate(state, request);
  const after = JSON.parse(JSON.stringify(buildRecordExport(filterWorkspace(committed, MANAGER), caseId, OPTIONS)));
  assert.equal(after.rootId, before.rootId);
  assert.equal(after.root.version, before.root.version! + 1);
  assert.equal(after.workspaceRevision, before.workspaceRevision + 1);
  assert.equal(after.root.data.dueDate, before.root.data.dueDate);
  assert.deepEqual(after.root.data.rule, before.root.data.rule);
  assert.equal(after.root.data.internalDueDate, '2026-12-05');
  const checkpoint = structuredClone(committed);
  assert.throws(() => mutate(committed, request), { code: 'CONFLICT', status: 409 });
  assert.deepEqual(committed, checkpoint);
});

test('legacy workspaces without the optional collection filter and export unchanged, then accept their first regulatory case', () => {
  const legacy = fixture();
  delete legacy.regulatoryCases;
  const original = structuredClone(legacy);
  for (const session of [OWNER, MANAGER, RESIDENT, PUBLIC, OTHER]) {
    const projected = filterWorkspace(legacy, session);
    assert.equal(Object.hasOwn(projected, 'regulatoryCases'), false);
    assert.equal(buildRecordExport(projected, HOUSE, OPTIONS).root.id, HOUSE);
    assert.ok(createDocumentAssociationIndex(projected).references.every(record => record.kind !== 'regulatory'));
    assert.deepEqual(regulatoryMeta(legacy, session, NOW).cases, {});
    assert.deepEqual(regulatoryMeta(legacy, session, NOW).notices, []);
  }
  const migrated = mutate(legacy, { action: 'regulatory.create', input: INPUT });
  assert.equal(migrated.regulatoryCases!.length, 1);
  assert.equal(migrated.regulatoryCases![0].version, 1);
  assert.equal(migrated.revision, legacy.revision + 1);
  assert.equal(buildRecordExport(filterWorkspace(migrated, MANAGER), migrated.regulatoryCases![0].id, OPTIONS).root.kind, 'regulatoryCase');
  assert.deepEqual(legacy, original);
});
