import { recordAncestors } from './record-tree.ts';
import type { SyntheticMapFeature } from './caspian-map.ts';
import type { Entity, SectionKey, WorkspaceState } from './contracts.ts';

export type AktauMapRequest = { nonce: number } & ({ featureId: string } | { entityId: string });

/** Use the authorized record tree and the geometry actually available on the map. */
export function recordMapContext(
  state: Pick<WorkspaceState, 'entities' | 'types'>,
  id: string,
  features: ReadonlyMap<string, SyntheticMapFeature>,
  read: (id: string, section: SectionKey) => boolean,
): { record: Entity; featureId: string } | undefined {
  for (const record of recordAncestors(state, id).reverse()) {
    const synthetic = features.get(record.id);
    if (synthetic) return { record, featureId: synthetic.id };
    const source = record.data.geo_source_id;
    if (typeof source !== 'string' || !source || source.startsWith('synthetic:')) continue;
    const field = state.types.find(type => type.id === record.typeId)?.fields.find(field => field.key === 'geo_source_id');
    if (field && read(record.id, 'technical') && read(record.id, field.section)) return { record, featureId: source };
  }
  return undefined;
}
