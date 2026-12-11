import type { SectionKey, WorkspaceMeta } from './contracts.ts';

/** Only operational records may be created by delegated organization users. */
export const DELEGATED_RECORD_SECTIONS: Record<string, SectionKey> = {
  meter: 'utilities', lift: 'technical', equipment: 'technical', structure: 'technical',
  courtyard: 'technical', network: 'technical', business: 'overview',
  hop_roof_asset: 'technical', hop_facade_asset: 'facade', hop_structure_asset: 'technical',
  hop_network_asset: 'technical', hop_lift_asset: 'technical', hop_meter_point: 'utilities',
  hop_charge_period: 'finance',
  hop_common_resource_period: 'utilities', hop_supplier_terms: 'utilities', hop_service_plan: 'utilities',
  hop_contract: 'overview', hop_estimate: 'finance', hop_estimate_line: 'finance',
  hop_house_account: 'finance', hop_house_report: 'finance', hop_maintenance_plan: 'works',
  hop_defect: 'condition', hop_safety_system: 'condition', hop_courtyard_asset: 'technical',
  hop_environment_control: 'condition', hop_record_group: 'overview', hop_service_report: 'works',
  hop_business_profile: 'overview', hop_business_service: 'utilities', hop_facility_asset: 'technical',
};

/** UI capability only; the server repeats every scope and field check at write time. */
export function canCreateRecord(meta: WorkspaceMeta | undefined, parentId: string | undefined, typeId: string): boolean {
  if (!meta || !meta.canWrite || !parentId) return false;
  if (meta.isOwner || meta.role === 'owner') return true;
  return meta.createPermissions?.[parentId]?.includes(typeId) === true;
}
