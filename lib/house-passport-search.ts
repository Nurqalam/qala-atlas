import type { Entity, ObjectTypeDefinition, WorkspaceState } from './contracts.ts';
import { evidenceScopeLabels, type AktauDossier } from './aktau-evidence.ts';
import { HOUSE_PASSPORT_SECTIONS, getHousePassportDescendants, getHousePassportDocuments, getHousePassportFacts, getHousePassportFields, getHousePassportNode, getHousePassportPath, getHousePassportRecords, getHousePassportWorkspaceDocuments, type HousePassportNode } from './house-passport-navigation.ts';
import { houseOperationTypes } from './house-operations-catalog.ts';
import type { HousePassportLocation, HousePassportRecordTab } from './house-passport-route.ts';
import { getAktauCalendarDate } from './house-attention.ts';
import { getHouseNetworkValidity } from './house-network.ts';
import { createDocumentAssociationIndex } from './document-links.ts';
import { trainingPremiseLabel } from './training-premise-label.ts';

export type HousePassportSearchKind = 'record' | 'document' | 'work' | 'report' | 'fact' | 'section';
export interface HousePassportSearchResult {
  id: string;
  kind: HousePassportSearchKind;
  title: string;
  detail: string;
  location: HousePassportLocation;
  entityId?: string;
  documentId?: string;
  workId?: string;
  publicDocumentId?: string;
}
export const HOUSE_PASSPORT_SEARCH_LABELS: Record<HousePassportSearchKind, string> = {
  record: 'Объекты', document: 'Документы', work: 'Работы', report: 'Отчёты', fact: 'Сведения', section: 'Разделы',
};
const flatten = (nodes: HousePassportNode[]): HousePassportNode[] => nodes.flatMap(node => [node, ...flatten(node.children || [])]);
const nodes = flatten(HOUSE_PASSPORT_SECTIONS);
const leaves = nodes.filter(node => !node.children?.length);
const normal = (value: unknown) => String(value ?? '').toLocaleLowerCase('ru').replaceAll('ё', 'е').replace(/\s+/g, ' ').trim();
const pathLabel = (id: string) => getHousePassportPath(id).map(node => node.label).join(' / ');

/** Build the section index once for a search, rather than traversing the house per result. */
function recordLocator(state: WorkspaceState | undefined, houseId: string | undefined) {
  const byId = new Map(state?.entities.map(entity => [entity.id, entity]) || []);
  const members = new Map<string, Set<string>>();
  const contains = (node: HousePassportNode, id: string) => {
    if (!members.has(node.id)) members.set(node.id, new Set(getHousePassportRecords(node, state, houseId).map(entity => entity.id)));
    return members.get(node.id)!.has(id);
  };
  return (recordId: string, recordTab: HousePassportRecordTab = 'properties', preferredNodeId?: string): HousePassportLocation | null => {
    if (!state || !houseId || !byId.has(recordId)) return null;
    const preferred = preferredNodeId ? getHousePassportNode(preferredNodeId) : undefined;
    if (preferred && preferred.view !== 'overview' && contains(preferred, recordId)) return { nodeId: preferred.id, recordId, recordTab };
    if (recordId === houseId) {
      if (recordTab === 'documents') return { nodeId: 'documents', recordId: null, recordTab: 'properties' };
      if (recordTab === 'works') return { nodeId: 'works.plan', recordId: null, recordTab: 'properties' };
    }
    const entity = byId.get(recordId)!;
    const priority = entity.typeId === 'meter' || entity.typeId === 'hop_meter_point' ? 'meters.' : entity.typeId === 'lift' || entity.typeId === 'hop_lift_asset' ? 'lifts.passports' : '';
    const ordered = priority ? [...leaves.filter(node => node.id.startsWith(priority)), ...leaves.filter(node => !node.id.startsWith(priority))] : leaves;
    // An unclassified inventory-number asset still belongs to its resource/system.
    const parents = nodes.filter(node => node.children?.length && node.view !== 'overview').sort((a, b) => getHousePassportPath(b.id).length - getHousePassportPath(a.id).length);
    const match = [...ordered.filter(node => node.id !== 'records.all'), ...parents, ...leaves.filter(node => node.id === 'records.all')].find(node => contains(node, recordId));
    return match ? { nodeId: match.id, recordId, recordTab } : null;
  };
}

/** A destination only exists when the record belongs to an allowed house section. */
export function getHousePassportRecordLocation(state: WorkspaceState | undefined, houseId: string | undefined, recordId: string, recordTab: HousePassportRecordTab = 'properties', preferredNodeId?: string): HousePassportLocation | null {
  return recordLocator(state, houseId)(recordId, recordTab, preferredNodeId);
}
const searchableDate = (value: unknown) => {
  const text = String(value ?? '');
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})(?:T|$)/);
  return match ? text + ' ' + match[3] + '.' + match[2] + '.' + match[1] : text;
};

export function searchHousePassport({ query, workspace: inputWorkspace, houseId, dossier, limit = 60, today = getAktauCalendarDate() }: { query: string; workspace?: WorkspaceState; houseId?: string; dossier?: AktauDossier | null; limit?: number; today?: string }): HousePassportSearchResult[] {
  const terms = normal(query).split(' ').filter(Boolean);
  if (!terms.length) return [];
  const workspace = inputWorkspace ? { ...inputWorkspace, relations: inputWorkspace.relations.filter(relation => ['current', 'undated'].includes(getHouseNetworkValidity(relation, today))) } : undefined;
  const locate = recordLocator(workspace, houseId);
  const knownTypes = workspace?.types || [];
  const types: ObjectTypeDefinition[] = [...knownTypes, ...houseOperationTypes.filter(type => !knownTypes.some(known => known.id === type.id))];
  const matches = (value: string) => terms.every(term => normal(value).includes(term));
  const ranked: Array<HousePassportSearchResult & { score: number }> = [];
  function add(result: HousePassportSearchResult, text: string, base: number) {
    if (!matches(text)) return;
    const title = normal(result.title);
    const score = base + (title === normal(query) ? 100 : terms.every(term => title.includes(term)) ? 30 : 0);
    ranked.push({ ...result, score });
  }
  const own = workspace && houseId ? getHousePassportDescendants(workspace, houseId) : [];
  const ownIds = new Set(own.map(entity => entity.id));
  const visible = new Map<string, Entity>(own.map(entity => [entity.id, entity]));
  for (const root of ['networks', 'meters', 'lifts']) {
    const section = getHousePassportNode(root)!;
    for (const entity of getHousePassportRecords(section, workspace, houseId)) visible.set(entity.id, entity);
  }
  const documentIndex = workspace ? createDocumentAssociationIndex(workspace) : null;
  const linkedHouseDocuments = new Set(documentIndex && houseId ? documentIndex.documents(houseId, true).map(document => document.id) : []);
  const documentCategories = new Map<string, HousePassportNode>();
  for (const node of leaves.filter(node => node.id.startsWith('documents.'))) {
    for (const document of getHousePassportWorkspaceDocuments(node, workspace, houseId, document => documentIndex?.backlinks(document.id).map(link => link.entityId) || [])) {
      if (!documentCategories.has(document.id)) documentCategories.set(document.id, node);
    }
  }
  const locationCache = new Map<string, HousePassportLocation | null>();
  const locationFor = (id: string, tab: HousePassportRecordTab = 'properties') => {
    const key = id + ':' + tab;
    if (!locationCache.has(key)) locationCache.set(key, locate(id, tab));
    return locationCache.get(key) || null;
  };
  for (const entity of visible.values()) {
    const type = types.find(type => type.id === entity.typeId);
    const values = (type?.fields || []).flatMap(field => {
      const value = entity.data[field.key];
      if (value === undefined || value === null || value === '') return [];
      return [{ label: field.label, value: typeof value === 'boolean' ? value ? 'Да' : 'Нет' : String(value), unit: field.unit || '' }];
    });
    const displayName=trainingPremiseLabel(entity,workspace);
    const text = [entity.id, displayName, entity.name, entity.description, type?.label, ...values.map(value => value.label + ' ' + searchableDate(value.value) + ' ' + value.unit)].join(' ');
    if (!matches(text)) continue;
    const location = locationFor(entity.id);
    if (!location) continue;
    const matchedField = values.find(value => terms.some(term => normal(value.value).includes(term)));
    const detail = matchedField ? `${matchedField.label}: ${matchedField.value}${matchedField.unit ? ' ' + matchedField.unit : ''}` : pathLabel(location.nodeId);
    add({ id: 'record:' + entity.id, kind: 'record', title: displayName, detail, entityId: entity.id, location }, text, 60);
  }
  for (const document of workspace?.documents || []) {
    const canonicalOwner = visible.get(document.entityId);
    const linkedOwner = !canonicalOwner && linkedHouseDocuments.has(document.id)
      ? documentIndex?.backlinks(document.id).map(link => visible.get(link.entityId)).find(entity => !!entity && ownIds.has(entity.id))
      : undefined;
    const context = canonicalOwner || linkedOwner;
    if (!context) continue;
    let location = locationFor(context.id, 'documents');
    if (ownIds.has(context.id)) {
      const category = documentCategories.get(document.id);
      if (context.id === houseId || !location) location = { nodeId: category?.id || 'documents', recordId: null, recordTab: 'properties' };
    }
    if (!location) continue;
    const contextLabel = canonicalOwner ? context.name : 'Связано с ' + context.name;
    add({ id: 'document:' + document.id, kind: 'document', title: document.title, detail: document.category + ' · ' + contextLabel, location, entityId: document.entityId, documentId: document.id }, [document.id, document.title, document.category, document.filename, context.name, searchableDate(document.validUntil), searchableDate(document.uploadedAt)].join(' '), 70);
  }
  for (const work of workspace?.works || []) {
    if (!visible.has(work.entityId)) continue;
    const location = locationFor(work.entityId, 'works');
    if (!location) continue;
    const owner = visible.get(work.entityId)!;
    add({ id: 'work:' + work.id, kind: 'work', title: work.title, detail: owner.name + (work.dueDate ? ' · ' + work.dueDate : ''), location, entityId: work.entityId, workId: work.id }, [work.id, work.title, work.description, owner.name, searchableDate(work.dueDate)].join(' '), 65);
  }
  for (const report of workspace?.workReports || []) {
    const work = workspace?.works.find(item => item.id === report.workId && item.entityId === report.entityId);
    if (!work || !ownIds.has(report.entityId)) continue;
    const labels = { draft: 'Черновик', submitted: 'На проверке', returned: 'На доработке', accepted: 'Принят' };
    const location: HousePassportLocation = { nodeId: 'services.reports', recordId: null, recordTab: 'properties' };
    add({ id: 'report:' + report.id, kind: 'report', title: 'Отчёт · ' + work.title, detail: labels[report.status] + ' · ' + report.periodFrom + ' — ' + report.periodTo, location, entityId: report.entityId, workId: work.id }, [report.id, work.id, work.title, report.summary, report.result, labels[report.status], searchableDate(report.periodFrom), searchableDate(report.periodTo)].join(' '), 72);
  }
  for (const document of dossier?.documents || []) {
    const destination = leaves.find(node => getHousePassportDocuments(node, dossier).some(item => item.id === document.id));
    add({ id: 'publication:' + document.id, kind: 'document', title: document.title, detail: [evidenceScopeLabels[document.scope], document.documentDate].filter(Boolean).join(' · '), publicDocumentId: document.id, location: { nodeId: destination?.id || 'documents', recordId: null, recordTab: 'properties' } }, [document.title, document.description].join(' '), 55);
  }
  for (const fact of dossier?.facts || []) {
    const destination = leaves.find(node => getHousePassportFacts(node, dossier).some(item => item.id === fact.id));
    if (!destination) continue;
    add({ id: 'fact:' + fact.id, kind: 'fact', title: fact.label, detail: fact.value, location: { nodeId: destination.id, recordId: null, recordTab: 'properties' } }, fact.label + ' ' + fact.value, 45);
  }
  for (const node of nodes) {
    const detail = pathLabel(node.id);
    add({ id: 'section:' + node.id, kind: 'section', title: node.label, detail, location: { nodeId: node.id, recordId: null, recordTab: 'properties' } }, [detail, node.description, ...getHousePassportFields(node, types).map(pair => pair.field.label)].join(' '), 10);
  }
  return ranked.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'ru')).slice(0, Math.max(1, Math.min(100, limit))).map(({ score: _score, ...result }) => result);
}
