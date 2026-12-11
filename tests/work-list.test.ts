import assert from 'node:assert/strict';
import test from 'node:test';
import type { WorkOrder, WorkReport, WorkResponsibility } from '../lib/contracts.ts';
import { getWorkExecutorLabel, getWorkListDeadline, getWorkListStage, workStatusLabels } from '../lib/work-list.ts';

const work: WorkOrder = {
  id: 'work-1', entityId: 'house-1', title: 'Проверка ввода', description: '',
  status: 'in_progress', priority: 'normal', contractorId: null, dueDate: '2026-12-10',
  plannedAmount: null, actualAmount: 0, acceptedAt: null, source: 'Учебные данные', version: 1,
};
const assignment: WorkResponsibility = {
  executorId: 'executor-1', executorLabel: 'Назначенный исполнитель', reviewerId: null,
  reviewerLabel: null, reviewerDeputyId: null, reviewerDeputyLabel: null,
  reviewDueDate: '2026-12-15', updatedAt: '2026-12-01T00:00:00Z', updatedBy: '', reason: '',
};
const returnedReport: WorkReport = {
  id: 'report-1', workId: work.id, entityId: work.entityId, serviceId: 'service-1',
  status: 'returned', version: 1, createdAt: '', updatedAt: '', createdBy: '',
  createdByPrincipalId: '', createdByOrganizationId: null, submittedAt: null, acceptedAt: null,
  periodFrom: '', periodTo: '', performedAt: '', summary: '', result: '', quantity: null,
  unit: '', documentIds: [], rounds: [],
};

test('the work stage distinguishes corrections from acceptance and completed work', () => {
  assert.equal(getWorkListStage(work), 'in_progress');
  assert.equal(getWorkListStage(work, returnedReport), 'returned');
  assert.equal(getWorkListStage({ ...work, status: 'acceptance' }, returnedReport), 'acceptance');
  assert.equal(getWorkListStage({ ...work, status: 'completed' }, returnedReport), 'completed');
  assert.equal(workStatusLabels.acceptance, 'На приёмке');
});

test('acceptance uses only the review deadline, and undated or completed work cannot be overdue', () => {
  assert.equal(getWorkListDeadline({ ...work, responsibility: assignment }), '2026-12-10');
  assert.equal(getWorkListDeadline({ ...work, dueDate: '' }), null);
  assert.equal(getWorkListDeadline({ ...work, status: 'acceptance', responsibility: assignment }), '2026-12-15');
  assert.equal(getWorkListDeadline({ ...work, status: 'acceptance' }), null);
  assert.equal(getWorkListDeadline({ ...work, status: 'acceptance', responsibility: { ...assignment, reviewDueDate: '2026-12-32' } }), null);
  assert.equal(getWorkListDeadline({ ...work, status: 'completed', responsibility: assignment }), null);
});

test('the executor column distinguishes visible, restricted and absent assignments', () => {
  assert.equal(getWorkExecutorLabel({ ...work, responsibility: assignment, contractorRestricted: true }), 'Назначенный исполнитель');
  const restricted = { ...assignment, executorId: null, executorLabel: null, participantsRestricted: true };
  assert.equal(getWorkExecutorLabel({ ...work, responsibility: restricted, contractorId: 'org-1' }, 'Учебная организация'), 'Доступ ограничен');
  assert.equal(getWorkExecutorLabel({ ...work, contractorRestricted: true }), 'Доступ ограничен');
  assert.equal(getWorkExecutorLabel({ ...work, contractorId: 'org-1' }, 'Учебная организация'), 'Учебная организация');
  assert.equal(getWorkExecutorLabel(work), 'Не назначен');
});
