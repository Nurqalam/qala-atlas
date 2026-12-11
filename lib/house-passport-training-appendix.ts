import type { Entity, SectionKey, WorkspaceMeta, WorkspaceState } from './contracts.ts';
import { createDocumentAssociationIndex } from './document-links.ts';
import { getHousePassportLeafPresentation } from './house-passport-leaf-presentation.ts';
import { getHousePassportLedger, getHousePassportNode, getHousePassportRecords, getHousePassportWorkspaceDocuments } from './house-passport-navigation.ts';
import { formatAktauRoute } from './house-passport-route.ts';
import { HOUSE_PASSPORT_TRAINING_CONTENT, type HousePassportTrainingEntry } from './house-passport-training-content.ts';

const trainingWorkspace = 'ws_acc53cd25d231c295cbdcd7cf4c6a940';
const fixtureRoot = 'CS28-DISTRICT';
const basisDate = '10.12.2026';
const kindLabels = {exercise:'Учебный сценарий','not-applicable':'Не применяется',reference:'Справка','finance-scope':'Финансовый учёт'};
const fixtureSource = 'Учебный набор QALA Atlas 0.28.';
const fixtureTypes: Record<string, string> = {
  'CS28-H1':'building','CS28-H2':'building','CS28-H3':'building','CS28-H4':'building',
  'CS28-SHOP':'facility','CS28-OFFICE':'facility','CS28-UTILITY':'facility',
};

export interface HousePassportTrainingAppendixEntry extends HousePassportTrainingEntry {
  targetLabel: string;
  recordId?: string;
  liveNote?: string;
}

export interface HousePassportTrainingAppendix {
  title: string;
  objectName: string;
  scopeLabel: string;
  featureId: string;
  membershipId?: string;
  entries: HousePassportTrainingAppendixEntry[];
}

function isFixture(entity: Entity | undefined, typeId: string, parentId: string | null) {
  return !!entity && entity.typeId === typeId && entity.parentId === parentId && entity.visibility !== 'public' && entity.status !== 'archived' &&
    entity.source.startsWith(fixtureSource) && entity.data.geo_dataset_kind === 'training' &&
    entity.data.syntheticFixtureKey === entity.id && entity.data.syntheticCreatedAt === '2026-12-08' &&
    entity.data.geo_source_id === 'synthetic:caspian-v028:' + entity.id;
}

function reviewedScope(house: Entity | null | undefined, state: WorkspaceState | null | undefined, meta: WorkspaceMeta | null | undefined) {
  if (!house || !state || !meta?.signedIn || meta.workspaceId !== trainingWorkspace || state.mode !== 'demo') return null;
  const records = new Map(state.entities.map(entity => [entity.id, entity]));
  const current = records.get(house.id);
  if (!current || current.version !== house.version || !Object.hasOwn(fixtureTypes,house.id) ||
    !isFixture(current, fixtureTypes[house.id], fixtureRoot)) return null;
  const district = records.get(fixtureRoot);
  const owner = meta.isOwner === true || meta.role === 'owner';
  if (!district || district.typeId !== 'district' || (owner && !isFixture(district,'district',null))) return null;
  // An assigned member may see only the ancestor's identity, with its fields redacted.
  if (district.data.geo_dataset_kind !== undefined && !isFixture(district,'district',null)) return null;
  const canRead = (id: string, section: SectionKey) => owner || !!meta.permissions?.[id]?.read.includes(section);
  if (!canRead(current.id,'overview')) return null;
  return {current,state,meta,records,owner,canRead};
}

export function isApprovedTrainingPassportRoot(house: Entity | null | undefined, state: WorkspaceState | null | undefined,
  meta: WorkspaceMeta | null | undefined): boolean {
  return !!reviewedScope(house,state,meta);
}

/** Numeric estimates describe an exercise. This helper never constructs workspace records. */
export function getHousePassportTrainingAppendix(house: Entity | null | undefined, state: WorkspaceState | null | undefined,
  meta: WorkspaceMeta | null | undefined): HousePassportTrainingAppendix | null {
  const scope = reviewedScope(house,state,meta);
  if (!scope) return null;
  const {current,state:projection,meta:viewer,records,owner,canRead} = scope;

  const inputs = HOUSE_PASSPORT_TRAINING_CONTENT.filter(entry => entry.rootId === current.id && canRead(current.id,entry.section) &&
    (!entry.sourceIds || entry.sourceIds.every(id => records.has(id) && canRead(id,entry.section))));
  if (!inputs.length) return null;
  const documents = createDocumentAssociationIndex(projection);
  const entries = inputs.flatMap((entry): HousePassportTrainingAppendixEntry[] => {
    const node = getHousePassportNode(entry.nodeId);
    if (!node) return [];
    const hasOriginals = node.view === 'documents' && getHousePassportWorkspaceDocuments(node,projection,current.id,
      item => documents.backlinks(item.id).map(link=>link.entityId)).length > 0;
    if (hasOriginals || getHousePassportRecords(node,projection,current.id).length ||
      (node.view === 'ledger' && getHousePassportLedger(node,projection,current.id).length)) return [];

    const available = getHousePassportLeafPresentation(node,current,projection,{scopeComplete:owner,financeReadable:canRead(current.id,'finance')});
    if (!available || available.kind !== 'missing') return [];
    const preferred = getHousePassportNode(entry.target);
    const preferredRecords = preferred ? getHousePassportRecords(preferred,projection,current.id).filter(record=>canRead(record.id,entry.section)) : [];
    const choice = preferred && preferredRecords.length ? preferred : getHousePassportNode(available.target);
    if (!choice || !canRead(current.id,entry.section)) return [];
    const linkedId = choice.id === available.target ? available.recordId : undefined;
    const recordId = linkedId && canRead(linkedId,entry.section) ? linkedId : undefined;
    const liveNote = entry.nodeId.endsWith('.commitments')
      ? 'В доступном реестре этого фонда принятых обязательств нет. Открытые задания и сметы сами по себе не подтверждают долг.'
      : undefined;
    return [{...entry,target:choice.id,targetLabel:choice.label,recordId,liveNote}];
  });
  if (!entries.length) return null;
  return {
    title:'Учебное приложение к паспорту',objectName:current.name,scopeLabel:'Учебный район в Каспии',
    featureId:'synthetic:caspian-v028:'+current.id,membershipId:viewer.membershipId || undefined,entries,
  };
}

const escapeHtml = (input: string) => input.replace(/[&<>"']/gu, symbol => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[symbol] ?? symbol));

function originLink(origin?: string) {
  try {
    const url = new URL(origin || '');
    if (['http:','https:'].includes(url.protocol) && url.origin === origin) return url.origin;
  } catch { /* The offline copy also works without navigable application links. */ }
  return '';
}

/** The downloaded report is standalone, escapes projection text, and has no external resources. */
export function renderHousePassportTrainingAppendixHtml(appendix: HousePassportTrainingAppendix, origin?: string) {
  const destination = originLink(origin);
  const title = escapeHtml(appendix.title);
  const object = escapeHtml(appendix.objectName);
  const blocks = appendix.entries.map(entry => {
    const caption = escapeHtml(entry.targetLabel);
    const route = formatAktauRoute({view:'house',featureId:appendix.featureId,workspaceId:trainingWorkspace,membershipId:appendix.membershipId,
      location:{nodeId:entry.target,recordId:entry.recordId,recordTab:'properties'}});
    const link = destination ? `<a href="${escapeHtml(destination+'/'+route)}">${caption}</a>` : caption;
    const metrics = entry.metrics?.length ? '<dl>'+entry.metrics.map(item=>`<div><dt>${escapeHtml(item.label)}</dt><dd>${escapeHtml(item.value)}${item.unit ? ' '+escapeHtml(item.unit) : ''}</dd></div>`).join('')+'</dl>' : '';
    return `<section><h2>${escapeHtml(entry.title)}</h2><p class="basis">${kindLabels[entry.kind]}</p><p>${escapeHtml(entry.text)}</p>${metrics}`+
      `<p class="basis">Учебный ответственный · ${escapeHtml(entry.responsible)}</p>`+
      `${entry.liveNote ? '<p>'+escapeHtml(entry.liveNote)+'</p>' : ''}<p class="basis">Основание на ${basisDate} · ${escapeHtml(entry.basis)}</p>`+
      `<p class="basis">Раздел паспорта · ${link}</p></section>`;
  }).join('');
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · ${object}</title>`+
    '<style>body{font:16px/1.5 system-ui,sans-serif;color:#163249;max-width:48rem;margin:2rem auto;padding:0 1rem}h1,h2,p{margin:.4em 0}h2{font-size:1.08rem}section{padding:1em 0;border-top:1px solid #bfcdd7;break-inside:avoid}header{margin-bottom:1.5rem}.basis{color:#41556a}dl{margin:.7rem 0}dl div{display:flex;gap:1rem;justify-content:space-between;padding:.2rem 0;border-bottom:1px solid #dce5ed}dt{min-width:0}dd{margin:0;text-align:right}@media print{body{max-width:none;margin:0}.print-hint{display:none}a{color:inherit}}</style></head><body>'+
    `<header><h1>${title}</h1><p><strong>${object}</strong> · ${escapeHtml(appendix.scopeLabel)}</p><p>Учебный справочник, ${basisDate}. Сценарные характеристики и контрольные действия относятся к вымышленному району. Фактические записи открываются в разделе паспорта.</p><p class="print-hint">Для печати используйте команду «Печать» в браузере.</p></header>${blocks}</body></html>`;
}
