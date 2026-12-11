import type { Entity, WorkspaceMeta, WorkspaceState } from './contracts.ts';
import { getHousePassportNode, getHousePassportRecords } from './house-passport-navigation.ts';
import { isApprovedTrainingPassportRoot } from './house-passport-training-appendix.ts';
import { sameHousePassportLocation, type HousePassportLocation } from './house-passport-route.ts';
import { getHouseRecordParents } from './house-passport-workspace.ts';
import { isWithinHouseScope } from './house-scope.ts';
import { canCreateRecord, canEditRecord } from './record-tree.ts';

export interface AktauEditorContext {
  participant: string;
  featureId: string;
  houseId?: string;
  location: HousePassportLocation;
}

export interface AktauEditorTarget {
  typeId: string;
  recordId?: string;
  preferredParentId?: string;
}

export function approvedAktauFacilityFeature(entity: Entity | undefined, state: WorkspaceState, meta: WorkspaceMeta): string | undefined {
  if (entity?.typeId !== 'facility' || !isApprovedTrainingPassportRoot(entity, state, meta)) return undefined;
  return typeof entity.data.geo_source_id === 'string' ? entity.data.geo_source_id : undefined;
}

export function resolveAktauEditor(state: WorkspaceState, meta: WorkspaceMeta,
  opened: AktauEditorContext, current: AktauEditorContext, target: AktauEditorTarget): { record?: Entity; access: string } | null {
  if (!meta.canWrite || opened.participant !== current.participant || opened.featureId !== current.featureId ||
      (opened.houseId && opened.houseId !== current.houseId) || !sameHousePassportLocation(opened.location, current.location)) return null;
  const owner = meta.isOwner || meta.role === 'owner';
  const access = (id: string | undefined) => {
    const permission = id ? meta.permissions?.[id] : undefined;
    return owner ? 'owner' : JSON.stringify([[...permission?.read || []].sort(), [...permission?.edit || []].sort()]);
  };
  if (target.recordId) {
    const record = state.entities.find(entity => entity.id === target.recordId && entity.typeId === target.typeId);
    if (!record || !current.houseId || !state.types.some(type => type.id === record.typeId) || !canEditRecord(meta, record)) return null;
    const node = getHousePassportNode(current.location.nodeId);
    if (!isWithinHouseScope(state, record.id, current.houseId) &&
        (!node || !getHousePassportRecords(node, state, current.houseId).some(item => item.id === record.id))) return null;
    return { record, access: access(record.id) };
  }

  const parentId = target.preferredParentId || current.houseId;
  if (target.preferredParentId && !getHouseRecordParents(state, current.houseId, target.typeId).some(item => item.id === parentId)) return null;
  return owner || canCreateRecord(meta, parentId, target.typeId) ? { access: access(parentId) } : null;
}
