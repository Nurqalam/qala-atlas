import type { OrganizationAssignment, OrganizationAssignmentInput, SectionKey, WorkspaceState } from './contracts.ts';
import { inScope, isAccessPeriodActive } from './access.ts';
import { ApiError } from './api-error.ts';

const sections: SectionKey[] = ['overview','technical','utilities','condition','facade','finance','works','documents','relations','history'];

export function assignmentForOrganization(state: Pick<WorkspaceState, 'organizationAssignments'>, organizationId: string): OrganizationAssignment | undefined {
  return state.organizationAssignments?.find(assignment => assignment.organizationId === organizationId);
}

export function isOrganizationAssignmentActive(assignment: OrganizationAssignment, now = new Date().toISOString()): boolean {
  return !assignment.revokedAt && isAccessPeriodActive(assignment.validFrom, assignment.validTo, now);
}

/** Existing memberships remain valid until the owner explicitly configures the organization. */
export function organizationAssignmentAllows(state: WorkspaceState, organizationId: string | null, entityId: string, section: SectionKey, now: string): boolean {
  if (!organizationId) return true;
  if (!state.entities.some(entity => entity.id === organizationId && entity.typeId === 'organization' && entity.status !== 'archived')) return false;
  const assignment = assignmentForOrganization(state, organizationId);
  if (!assignment) return true;
  return isOrganizationAssignmentActive(assignment, now) && assignment.modules.includes(section) && inScope(state, entityId, assignment.entityIds);
}

function validInstant(value: unknown): value is string {
  return typeof value === 'string' && isAccessPeriodActive(value, null, value);
}

export function validateOrganizationAssignment(state: WorkspaceState, value: unknown): OrganizationAssignmentInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ApiError(422, 'VALIDATION', 'Укажите параметры закрепления организации.');
  const input = value as OrganizationAssignmentInput;
  if (Object.keys(input).some(key => !['organizationId','entityIds','modules','validFrom','validTo','source'].includes(key))) throw new ApiError(422, 'VALIDATION', 'Неизвестный параметр закрепления организации.');
  if (typeof input.organizationId !== 'string' || !state.entities.some(entity => entity.id === input.organizationId && entity.typeId === 'organization' && entity.status !== 'archived')) throw new ApiError(422, 'ORGANIZATION', 'Выберите действующую организацию.');
  if (!Array.isArray(input.entityIds) || !input.entityIds.length || input.entityIds.length > 100 || new Set(input.entityIds).size !== input.entityIds.length || input.entityIds.some(id => typeof id !== 'string' || !state.entities.some(entity => entity.id === id && entity.typeId !== 'organization' && entity.status !== 'archived'))) throw new ApiError(422, 'SCOPE', 'Выберите от 1 до 100 существующих обслуживаемых объектов.');
  if (!Array.isArray(input.modules) || !input.modules.length || input.modules.length > sections.length || new Set(input.modules).size !== input.modules.length || input.modules.some(section => !sections.includes(section)) || !input.modules.includes('overview')) throw new ApiError(422, 'MODULES', 'Выберите разделы полномочий, включая обзор.');
  if (!validInstant(input.validFrom) || (input.validTo !== null && !validInstant(input.validTo))) throw new ApiError(422, 'PERIOD', 'Проверьте даты начала и окончания полномочий.');
  if (input.validTo !== null && Date.parse(input.validTo) <= Date.parse(input.validFrom)) throw new ApiError(422, 'PERIOD', 'Окончание полномочий должно быть позднее начала.');
  if (typeof input.source !== 'string' || !input.source.trim() || input.source.length > 1000 || input.source.includes('\0')) throw new ApiError(422, 'SOURCE', 'Укажите основание закрепления до 1000 символов.');
  return { organizationId: input.organizationId, entityIds: [...input.entityIds], modules: [...input.modules], validFrom: input.validFrom, validTo: input.validTo, source: input.source.trim() };
}

/** Structure changes cannot silently transfer authored records outside an active mandate. */
export function organizationStructureError(previous: WorkspaceState, candidate: WorkspaceState, now: string): string | null {
  for (const assignment of candidate.organizationAssignments || []) {
    const organization = candidate.entities.find(entity => entity.id === assignment.organizationId);
    if (!organization || organization.typeId !== 'organization') return 'Организация используется в закреплении объектов. Сначала измените основание управления.';
    if (assignment.entityIds.some(id => !candidate.entities.some(entity => entity.id === id && entity.typeId !== 'organization'))) return 'Закреплённый объект должен сохранять свой идентификатор и назначение.';
  }
  for (const entity of candidate.entities) {
    if (!entity.createdByOrganizationId) continue;
    if (!candidate.entities.some(organization => organization.id === entity.createdByOrganizationId && organization.typeId === 'organization')) return 'Организация указана автором существующих записей и должна сохраняться в реестре.';
    const assignment = assignmentForOrganization(previous, entity.createdByOrganizationId);
    if (!assignment || !isOrganizationAssignmentActive(assignment, now)) continue;
    if (inScope(previous, entity.id, assignment.entityIds) && !inScope(candidate, entity.id, assignment.entityIds)) return 'Запись организации нельзя переместить за пределы её закреплённых объектов. Сначала измените закрепление.';
  }
  return null;
}
