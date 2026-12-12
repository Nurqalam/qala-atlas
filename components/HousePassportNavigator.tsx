'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowUpDown, Banknote, Building2, CalendarDays, ChevronDown, ChevronRight, ClipboardList, Download, ExternalLink, FileText, Gauge, Landmark, Layers, Link2, MapPin, Network, Pencil, Plus, Printer, Search, ShieldCheck, Trees, Wallet, Wrench, X } from 'lucide-react';
import type { AktauBuilding } from '@/lib/aktau-types';
import { aktauBuildingTitle } from '@/lib/aktau-search';
import { aktauKindLabels, aktauHeightLabels } from '@/lib/aktau-labels';
import { displayDistance, distanceMetres, evidenceScopeLabels, placeCategoryLabels, type AktauCityGuide, type AktauDossier, type EvidenceDocument, type EvidenceFact, type EvidencePlace, type EvidenceSource } from '@/lib/aktau-evidence';
import type { DocumentRecord, Entity, FieldDefinition, FieldValue, SectionKey, WorkspaceMeta, WorkspaceResponse, WorkspaceState } from '@/lib/contracts';
import { HOUSE_PASSPORT_SECTIONS, HOUSE_PASSPORT_ASSET_KIND_LABELS, getHousePassportDescendants, getHousePassportDocuments, getHousePassportFacts, getHousePassportFields, getHousePassportLedger, getHousePassportNode, getHousePassportPath, getHousePassportFieldLabel, getHousePassportAssetKind, getHousePassportResource, getHousePassportRecords, getHousePassportWorkspaceDocuments, getHousePassportHouseFields, type HousePassportNode } from '@/lib/house-passport-navigation';
import { getHousePassportLeafPresentation } from '@/lib/house-passport-leaf-presentation';
import { getHousePassportTrainingAppendix, renderHousePassportTrainingAppendixHtml } from '@/lib/house-passport-training-appendix';
import { houseOperationTypes } from '@/lib/house-operations-catalog';
import { houseManagementRules, houseManagementSources } from '@/lib/house-management-rules';
import { houseServiceLibrary } from '@/lib/house-service-library';
import { financialSummary } from '@/lib/domain';
import { normalizeHousePassportLocation, sameHousePassportLocation, type HousePassportLocation, type HousePassportRecordTab } from '@/lib/house-passport-route';
import { HOUSE_PASSPORT_SEARCH_LABELS, getHousePassportRecordLocation, searchHousePassport, type HousePassportSearchKind, type HousePassportSearchResult } from '@/lib/house-passport-search';
import type { HouseAttentionItem } from '@/lib/house-attention';
import HouseAttentionPanel from './HouseAttentionPanel';
import HouseNetworkPanel from './HouseNetworkPanel';
import type { SyntheticMapFeature } from '@/lib/caspian-map';
import CityRelationsPanel from './CityRelationsPanel';
import RecordIdentity from './RecordIdentity';
import CaspianCasePanel from './CaspianCasePanel';
import { DocumentImage, ObjectMediaGallery } from './DocumentLibrary';
import { documentPreviewKind } from '@/lib/document-preview';
import { createDocumentAssociationIndex } from '@/lib/document-links';
import { hasPassportDocumentOriginal, housePassportAcceptanceEvidence, housePassportReferenceLabels, linkedHouseServiceReports, passportReferenceText, showPassportEvidenceField } from '@/lib/house-passport-document-presentation';
import WorkQueue, { ExecutionReports } from './WorkQueue';
import RecordChildren from './RecordChildren';
import { canCreateRecord, canEditRecord, recordAncestors } from '@/lib/record-tree';
import EstimateSummaryPanel from './EstimateSummaryPanel';
import HouseFinancialReportPanel, { type HouseFinancialPeriodView } from './HouseFinancialReportPanel';
import AccountingRecordSummary from './AccountingRecordSummary';
import { isAccountingDetailField, isAccountingRecord } from '@/lib/training-utility-accounting';
import { trainingPremiseLabel } from '@/lib/training-premise-label';
import { getCommitmentSettlements } from '@/lib/operations';
import { date, money, number, Status } from './ui-helpers';
import { groupHouseSections } from '@/lib/interface-navigation';
import { closeDetailsOnEscape } from '@/lib/disclosure-keyboard';
import './house-passport-navigation.css';

export interface HousePassportEditRequest {
  typeId: string; record?: Entity; initialData?: Record<string, FieldValue>; initialName?: string; preferredParentId?: string;
}
export type HousePassportModule = 'documents' | 'works' | 'readings' | 'tariffs' | 'ledger' | 'relations' | 'mandates' | 'calendar';
export interface HousePassportNavigatorProps {
  building?: AktauBuilding; dossier?: AktauDossier | null; guide?: AktauCityGuide;
  workspace?: WorkspaceState; meta?: WorkspaceMeta; houseId?: string; workspaceId?: string;
  onCommitted?: (response: WorkspaceResponse) => void; onMap?: (recordId?: string) => void; mappedFeatures?: ReadonlyMap<string, SyntheticMapFeature>; onMapFeature?: (featureId: string) => void; onPlace?: (place: EvidencePlace) => void;
  onOpenRecord?: (id: string) => void; onOpenWork?: (id: string) => void; onEditRecord?: (request: HousePassportEditRequest) => void;
  onOpenModule?: (module: HousePassportModule, entityId: string, fund?: 'current' | 'savings') => void;
  onOpenDocument?: (id: string) => void;
  renderHouseActivity?: (section: 'publications' | 'governance' | 'regulatory', entityId: string) => ReactNode;
  getDocumentUrl?: (document: DocumentRecord) => string; action?: ReactNode; initialNodeId?: string;
  headerAction?: ReactNode;
  location?: HousePassportLocation; onLocationChange?: (location: HousePassportLocation) => void;
}

const iconMap = { Building2, Layers, Network, Gauge, ArrowUpDown, Wrench, Landmark, FileText, Banknote, ClipboardList, Wallet, CalendarDays, ShieldCheck, Trees };
const resourceNames: Record<string, string> = { water: 'Водоснабжение', sewer: 'Канализация', heating: 'Отопление', electric: 'Электроэнергия', gas: 'Газоснабжение', ventilation: 'Вентиляция', telecom: 'Связь' };
const ledgerNames = { opening: 'Входящий остаток', income: 'Поступление', expense: 'Расход', commitment: 'Обязательство' };
const present = (value: FieldValue | undefined) => value !== undefined && value !== null && value !== '';
const groupedPassportSections = groupHouseSections(HOUSE_PASSPORT_SECTIONS);
const quickPassportSections = ['passport', 'networks', 'works', 'documents']
  .map(id => HOUSE_PASSPORT_SECTIONS.find(section => section.id === id))
  .filter((section): section is HousePassportNode => !!section);
const passportRecordTabs = [
  { id: 'properties', label: 'Характеристики' }, { id: 'allocation', label: 'Доли по помещениям' },
  { id: 'children', label: 'Вложенные' }, { id: 'service', label: 'Обслуживание' }, { id: 'documents', label: 'Документы' },
  { id: 'works', label: 'Работы' }, { id: 'relations', label: 'Связи' }, { id: 'history', label: 'История' },
] as const satisfies readonly {id: HousePassportRecordTab;label: string}[];
const emptySearch = { query: '', kind: 'all' } as const;
type PassportSearch = { query: string; kind: HousePassportSearchKind | 'all' };
const locationKey = ({nodeId,recordId,recordTab}:HousePassportLocation) => JSON.stringify([nodeId, recordId ?? null, recordTab ?? 'properties']);

function display(value: FieldValue | undefined, field?: FieldDefinition): string {
  if (!present(value)) return '—';
  if (field?.key === 'geo_kind') return aktauKindLabels[String(value)] || String(value);
  if (field?.key === 'geo_height_source') return aktauHeightLabels[String(value)] || String(value);
  if (typeof value === 'boolean') return value ? 'Да' : 'Нет';
  if (field?.type === 'date') return date(String(value));
  const formatted = typeof value === 'number' ? field?.key === 'year' ? String(value) : number(value) : String(value);
  return formatted + (field?.unit ? ' ' + field.unit : '');
}
function NodeIcon({ node, size = 19 }: { node: HousePassportNode; size?: number }) {
  const Icon = iconMap[node.icon as keyof typeof iconMap] || FileText;
  return <Icon size={size} strokeWidth={1.7}/>;
}
function SourceDetails({ ids, sources, note }: { ids: string[]; sources: EvidenceSource[]; note?: string }) {
  return <details className="hp-source"><summary>Сведения<ChevronDown size={12}/></summary>{note && <p>{note}</p>}{ids.map(id => { const source = sources.find(item => item.id === id); return source ? <a href={source.url} key={id} target="_blank" rel="noreferrer">{source.publisher}<ExternalLink size={12}/></a> : null; })}</details>;
}
function PublicFacts({ facts, sources }: { facts: EvidenceFact[]; sources: EvidenceSource[] }) {
  return facts.length ? <dl className="hp-facts">{facts.map(fact => <div key={fact.id}><dt>{fact.label}{fact.scope !== 'building' && <span className="hp-scope">{evidenceScopeLabels[fact.scope]}</span>}</dt><dd><span>{fact.value}</span>{fact.status === 'conflict' && <small className="hp-conflict">Есть расхождения</small>}<SourceDetails ids={fact.sourceIds} sources={sources} note={fact.note}/></dd></div>)}</dl> : null;
}
function PublicDocuments({ documents, sources }: { documents: EvidenceDocument[]; sources: EvidenceSource[] }) {
  return <div className="hp-document-list">{documents.map(document => <article key={document.id} id={"hp-publication-" + document.id}><span className="hp-file-icon"><FileText size={23}/><small>{document.kind === 'page' ? 'WEB' : document.kind.toUpperCase()}</small></span><div><div className="hp-document-meta"><span>{evidenceScopeLabels[document.scope]}</span>{document.documentDate && <span>{date(document.documentDate)}</span>}</div><h4>{document.title}</h4><details className="hp-source"><summary>Описание<ChevronDown size={12}/></summary><p>{document.description}</p><span>{sources.find(source => source.id === document.sourceId)?.publisher}</span></details><div className="hp-inline-actions"><a href={document.url} target="_blank" rel="noreferrer"><ExternalLink size={14}/>Открыть</a>{document.localPath && <a href={document.localPath} download><Download size={14}/>Скачать</a>}</div></div></article>)}</div>;
}

export default function HousePassportNavigator({ building, dossier, guide, workspace, meta, houseId: providedHouseId, onMap, mappedFeatures, onMapFeature, onPlace, onOpenRecord, onOpenWork, onEditRecord, onOpenModule, onOpenDocument, renderHouseActivity, getDocumentUrl, headerAction, workspaceId, initialNodeId = 'passport', location, onLocationChange }: HousePassportNavigatorProps) {
  const [localLocation, setLocalLocation] = useState<HousePassportLocation>(() => normalizeHousePassportLocation({ nodeId: initialNodeId }));
  const currentLocation = normalizeHousePassportLocation(location || localLocation);
  const { nodeId, recordId, recordTab: requestedTab = 'properties' } = currentLocation;
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(getHousePassportPath(location?.nodeId || initialNodeId).map(item => item.id)));
  const searchScope = JSON.stringify([workspaceId || meta?.workspaceId, meta?.membershipId, meta?.membershipVersion,
    meta?.organizationId, meta?.currentParticipantId, meta?.signedIn, meta?.userLabel, meta?.role, providedHouseId || building?.id]);
  const [searchState, setSearchState] = useState(() => ({ scope: searchScope, locations: new Map<string,PassportSearch>() }));
  if (searchState.scope !== searchScope) setSearchState({scope:searchScope,locations:new Map()});
  const [reportPeriod,setReportPeriod] = useState<{scope:string;view:HouseFinancialPeriodView} | null>(null);
  if (reportPeriod && reportPeriod.scope !== searchScope) setReportPeriod(null);
  const activeKey = locationKey(currentLocation);
  const search = (searchState.scope === searchScope && searchState.locations.get(activeKey)) || emptySearch;
  const {query, kind:searchKind} = search;
  function updateSearch(value: PassportSearch, target = activeKey) {
    setSearchState(previous => {
      const locations = new Map(previous.scope === searchScope ? previous.locations : []);
      locations.delete(target);
      if (value.query) locations.set(target,value);
      if (locations.size > 24) locations.delete(locations.keys().next().value!);
      return {scope:searchScope,locations};
    });
  }
  const setQuery = (query: string) => updateSearch({query,kind:'all'});
  const setSearchKind = (kind: PassportSearch['kind']) => updateSearch({query,kind});
  const allSections = useRef<HTMLDetailsElement>(null);
  const [focusIntent, setFocusIntent] = useState<{scope:string; key:string; id:string} | null>(null);
  const focusedItem = focusIntent?.scope === searchScope && focusIntent.key === activeKey ? focusIntent.id : null;
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [appendixExportStatus, setAppendixExportStatus] = useState('');
  const house = workspace?.entities.find(entity => providedHouseId ? entity.id === providedHouseId
    : !!building?.id && entity.data.geo_source_id === building.id);
  const houseId = house ? String(house.id) : undefined;
  const node = getHousePassportNode(nodeId) || HOUSE_PASSPORT_SECTIONS[0];
  const path = getHousePassportPath(node.id);
  const top = path[0] || HOUSE_PASSPORT_SECTIONS[0];
  const title = dossier?.title || house?.name || (building ? aktauBuildingTitle(building) : 'Паспорт дома');
  const address = house?.address || dossier?.address || building?.address;
  const types = useMemo(() => {
    const known = workspace?.types || [];
    return [...known, ...houseOperationTypes.filter(type => !known.some(item => item.id === type.id))];
  }, [workspace?.types]);
  const passportType = workspace?.types.find(type => type.id === house?.typeId);
  const passportPurposeField = ['geo_kind', 'purpose'].map(key => passportType?.fields.find(field => field.key === key && present(house?.data[key]))).find(Boolean);
  const passportPurpose = building ? aktauKindLabels[building.kind] || building.kind
    : passportPurposeField ? display(house?.data[passportPurposeField.key], passportPurposeField)
    : passportType?.label || '—';
  const scoped = useMemo(() => workspace && houseId ? getHousePassportDescendants(workspace, houseId) : [], [workspace, houseId]);
  const scopedIds = useMemo(() => new Set(scoped.map(entity => entity.id)), [scoped]);
  const acceptedEvidence = node.id === 'works.acceptance' && workspace ? housePassportAcceptanceEvidence(workspace, scopedIds) : [];
  const records = getHousePassportRecords(node, workspace, houseId);
  const selectedRecord = recordId ? records.find(record => record.id === recordId) || null : !node.children?.length && records.length === 1 ? records[0] : null;
  const accountingRecord = !!selectedRecord && isAccountingRecord(selectedRecord.typeId);
  const canReadAllocation = accountingRecord && !!selectedRecord && !!workspace &&
    (!meta || meta.isOwner === true || meta.role === 'owner' || !!meta.permissions?.[selectedRecord.id]?.read.includes('finance'));
  const recordTab = requestedTab === 'allocation' && !canReadAllocation ? 'properties' : requestedTab;
  const availableRecordTabs = canReadAllocation ? passportRecordTabs : passportRecordTabs.filter(tab => tab.id !== 'allocation');
  const currentTabLabel = availableRecordTabs.find(tab => tab.id === recordTab)?.label;
  const publicFacts = getHousePassportFacts(node, dossier);
  const publicDocuments = getHousePassportDocuments(node, dossier);
  const fields = getHousePassportFields(node, types);
  const houseFields = getHousePassportHouseFields(node, types).filter(pair => pair.typeId === house?.typeId && present(house?.data[pair.field.key]));
  const isOwner = meta?.isOwner === true || meta?.role === 'owner';
  const canCreate = !!onEditRecord && (isOwner && (!!house || !!building) || !!houseId && !!meta?.createPermissions?.[houseId]?.length);
  const canEdit = (record: Entity) => !!onEditRecord && canEditRecord(meta, record);
  const canModule = (module: SectionKey, entityId = houseId) => !!entityId && (isOwner || !!meta?.permissions?.[entityId]?.edit.includes(module));
  const editableTypes = [...new Set(node.typeIds || [])].filter(id => (id.startsWith('hop_') || id === 'meter') && types.some(type => type.id === id) && (isOwner || canCreateRecord(meta, houseId, id)));
  const fund = node.fund;
  const finances = workspace && houseId && fund ? financialSummary({ ...workspace, ledger: workspace.ledger.filter(entry => scopedIds.has(entry.entityId)) }, houseId).funds[fund] : null;
  const ledger = node.view === 'ledger' ? getHousePassportLedger(node, workspace, houseId) : [];
  const commitmentSettlements = useMemo(() => workspace ? getCommitmentSettlements(workspace) : new Map(), [workspace]);
  const documentIndex = useMemo(() => workspace ? createDocumentAssociationIndex(workspace) : null, [workspace]);
  const referenceLabels = useMemo(() => workspace ? housePassportReferenceLabels(workspace) : new Map<string, string>(), [workspace]);
  const allDocuments = useMemo(() => documentIndex && houseId ? documentIndex.documents(houseId, true) : [], [documentIndex, houseId]);
  const showsDocuments = node.view === 'documents' || !!node.documentCategories?.length;
  const filteredDocuments = showsDocuments ? getHousePassportWorkspaceDocuments(
    node, workspace, houseId, document => documentIndex?.backlinks(document.id).map(link => link.entityId) || [],
  ) : [];
  const documentTargetId = fund ? selectedRecord?.typeId === 'hop_house_account' ? selectedRecord.id : undefined : houseId;
  const financeReadable = !houseId || !meta || isOwner || scoped.some(entity => meta.permissions?.[entity.id]?.read.includes('finance'));
  const houseTariffs = (workspace?.tariffs || []).filter(tariff => scopedIds.has(tariff.entityId));
  const houseWorks = (workspace?.works || []).filter(work => scopedIds.has(work.entityId));
  const hasLeafContent = records.length > 0 || houseFields.length > 0 || publicFacts.length > 0 || acceptedEvidence.length > 0 ||
    (showsDocuments && (filteredDocuments.length > 0 || publicDocuments.length > 0)) ||
    (node.view === 'ledger' && (ledger.length > 0 || !financeReadable)) || (node.view === 'tariffs' && houseTariffs.length > 0) ||
    (node.view === 'works' && houseWorks.length > 0) || (node.view === 'places' && !!dossier?.places?.length);
  const leaf = getHousePassportLeafPresentation(node,house,workspace,{hasContent:hasLeafContent,scopeComplete:isOwner,financeReadable});
  const recordUnavailable = !!recordId && !selectedRecord;
  const appendix = useMemo(() => recordUnavailable ? null
    : getHousePassportTrainingAppendix(workspace?.entities.find(entity => entity.id === houseId), workspace, meta),
    [houseId, workspace, meta, recordUnavailable]);
  const appendixEntry = leaf?.kind === 'missing' ? appendix?.entries.find(entry => entry.nodeId === node.id) : undefined;
  const showGenericLeafGap = !leaf && !hasLeafContent && !node.children?.length && fields.length > 0 &&
    !showsDocuments && (!node.view || node.view === 'records');
  const searchTerm = query.trim().toLocaleLowerCase('ru').replaceAll('ё', 'е');
  const searchResults = searchTerm ? searchHousePassport({ query, workspace, houseId, dossier }) : [];
  const filteredSearchResults = searchResults.filter(result => searchKind === 'all' || result.kind === searchKind);
  useEffect(() => {
    if (!focusedItem) return;
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(focusedItem);
      if (!target) return;
      target.focus({preventScroll:true});
      target.scrollIntoView({block:focusedItem.startsWith('hp-record-') ? 'start' : 'center', behavior:'instant'});
      setFocusIntent(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusedItem]);

  function changeLocation(next: HousePassportLocation) {
    const normalized = normalizeHousePassportLocation(next);
    if (sameHousePassportLocation(normalized,currentLocation)) return;
    setLocalLocation(normalized); onLocationChange?.(normalized); setFocusIntent(null); setCopyState('idle');
    setExpanded(current => new Set([...current, ...getHousePassportPath(normalized.nodeId).map(item => item.id)]));
  }

  function reveal(next: HousePassportLocation, itemId: string | null) {
    const normalized = normalizeHousePassportLocation(next);
    const key = locationKey(normalized);
    updateSearch(emptySearch,key);
    changeLocation(normalized);
    if (itemId) setFocusIntent({scope:searchScope,key,id:itemId});
  }

  function navigate(id: string) {
    changeLocation({ nodeId: id, recordId: null, recordTab: 'properties' });
  }
  function exportAppendix(mode: 'download' | 'print') {
    if (!appendix || !house) return;
    setAppendixExportStatus('');
    try {
      const html = renderHousePassportTrainingAppendixHtml(appendix, window.location.origin);
      if (mode === 'print') {
        const printWindow = window.open('', '_blank');
        if (!printWindow) {
          setAppendixExportStatus('Разрешите открытие окна печати или скачайте HTML.');
          return;
        }
        printWindow.opener = null;
        printWindow.document.open();
        printWindow.document.write(html);
        printWindow.document.close();
        printWindow.focus();
        printWindow.print();
        return;
      }
      const fileUrl = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
      try {
        const link = document.createElement('a');
        link.href = fileUrl;
        link.download = `uchebnoe-prilozhenie-${house.id.toLowerCase()}.html`;
        document.body.appendChild(link);
        try {
          link.click();
        } finally {
          link.remove();
        }
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(fileUrl), 1000);
      }
    } catch {
      setAppendixExportStatus(mode === 'download' ? 'Не удалось скачать приложение.' : 'Не удалось открыть приложение для печати.');
    }
  }
  function openRecord(record: Entity, tab: HousePassportRecordTab = 'properties', preferredNodeId = node.id) {
    const destination = getHousePassportRecordLocation(workspace, houseId, record.id, tab, preferredNodeId);
    if (destination) reveal(destination,'hp-record-' + record.id);
    else onOpenRecord?.(record.id);
  }
  function openLinkedRecord(id: string, tab: HousePassportRecordTab = 'properties') {
    const record = workspace?.entities.find(entity => entity.id === id);
    if (record) openRecord(record, tab);
  }
  function setRecordTab(tab: HousePassportRecordTab) { reveal({ nodeId, recordId: selectedRecord?.id || null, recordTab: tab },null); }
  function openSearchResult(result: HousePassportSearchResult) {
    if (result.documentId && onOpenDocument) { onOpenDocument(result.documentId); return; }
    if (result.workId && onOpenWork) { onOpenWork(result.workId); return; }
    reveal(result.location, result.documentId ? 'hp-document-' + result.documentId : result.workId ? 'hp-work-' + result.workId :
      result.publicDocumentId ? 'hp-publication-' + result.publicDocumentId : result.location.recordId ? 'hp-record-' + result.location.recordId : null);
  }
  function openAttention(item: HouseAttentionItem) {
    if (item.documentId && onOpenDocument) { onOpenDocument(item.documentId); return; }
    if (item.workId && onOpenWork) { onOpenWork(item.workId); return; }
    const attentionRecord = workspace?.entities.find(entity => entity.id === item.entityId);
    const field = types.find(type => type.id === attentionRecord?.typeId)?.fields.find(field => field.key === item.fieldKey);
    const tab: HousePassportRecordTab = item.kind === 'document' ? 'documents' : item.kind === 'work' ? 'works' : field && ['utilities', 'condition', 'works'].includes(field.section) ? 'service' : 'properties';
    const destination = getHousePassportRecordLocation(workspace, houseId, item.entityId, tab);
    if (destination) reveal(destination, destination.recordId ? 'hp-record-' + destination.recordId : null);
    else onOpenRecord?.(item.entityId);
  }
  async function copyLocation() {
    try { await navigator.clipboard.writeText(window.location.href); setCopyState('copied'); }
    catch { setCopyState('failed'); }
  }
  function create(typeId: string, serviceName?: string) {
    const initialData: Record<string, FieldValue> = {};
    if (node.resource && resourceNames[node.resource]) initialData.resource = resourceNames[node.resource];
    if (fund) initialData.fundKind = fund === 'current' ? 'Текущий' : 'Сберегательный';
    if (serviceName) initialData.serviceName = serviceName;
    if (node.assetKinds?.length && typeId === 'hop_structure_asset') initialData.element = node.label;
    if (node.assetKinds?.length && typeId === 'hop_network_asset') initialData.assetKind = HOUSE_PASSPORT_ASSET_KIND_LABELS[node.assetKinds[0]];
    const type = types.find(item => item.id === typeId);
    const initialName = serviceName || (node.assetKinds?.length ? node.label + (node.resource && resourceNames[node.resource] ? ' · ' + resourceNames[node.resource] : '') : type?.label);
    if (!isOwner && !canCreateRecord(meta, typeId === 'hop_estimate_line' ? selectedRecord?.id : houseId, typeId)) return;
    onEditRecord?.({ typeId, initialData, initialName, preferredParentId: typeId === 'hop_estimate_line' ? selectedRecord?.typeId === 'hop_estimate' ? selectedRecord.id : undefined : houseId });
  }
  function editHouse() { onEditRecord?.({ typeId: house?.typeId || 'geo_building', record: house, initialName: title }); }
  function contextualFieldValue(record: Entity | null | undefined, field: FieldDefinition) {
    const value=record?.data[field.key];
    if (field.type === 'text' && typeof value === 'string' && value.trim()) return display(passportReferenceText(field.key, value, referenceLabels),field);
    if (!record || present(value) || record.data.geo_dataset_kind!=='training') return display(value,field);
    const kind=getHousePassportAssetKind(record);
    const resource=getHousePassportResource(record,workspace);
    if (['schematicLength','schematicBasis','length'].includes(field.key) && (record.typeId==='equipment' ||
      ['meter','valve','pump','well','shield','generator','fan','reservoir','heat-unit'].includes(kind??''))) return 'Не применяется к точечному элементу';
    if (field.key==='diameter' && (resource==='electric'||resource==='telecom'||kind==='fan'||resource==='ventilation'&&/прямоугольн|×/u.test(String(record.data.material??'')))) {
      return 'Круглый диаметр не применяется';
    }
    if (field.key==='lastAcceptedService') return 'Принятая работа пока не зарегистрирована';
    if (field.key==='lastDone') return 'Выполнение по этому плану пока не подтверждено';
    if (field.key==='closedAt' && record.typeId==='hop_defect') return 'Дефект остаётся открытым';
    if (field.key==='publishedAt' && record.typeId==='hop_house_report') return 'Публикация не зарегистрирована';
    return display(value,field);
  }
  function fieldGrid(items: { typeId: string; field: FieldDefinition }[], record?: Entity | null, hasDirectOriginal = false) {
    const visible = items.filter(({typeId,field}) => showPassportEvidenceField(field.key,record?.data[field.key],hasDirectOriginal) && isAccountingDetailField(typeId,field.key,record?.data));
    const unique = visible.filter((item,index) => visible.findIndex(other => other.field.key === item.field.key) === index);
    return unique.length ? <dl className="hp-field-grid">{unique.map(({ field }) => <div key={field.key} className={!present(record?.data[field.key]) ? 'hp-unfilled' : ''}><dt>{field.key === 'geo_height' ? 'Высота модели' : record ? getHousePassportFieldLabel(field,record) : field.label}{field.unit && <small>{field.unit}</small>}</dt><dd>{contextualFieldValue(record,field)}</dd></div>)}</dl> : null;
  }
  function documentList(documents: DocumentRecord[]) {
    return <div className="hp-document-list">{documents.map(document => <article key={document.id} id={"hp-document-" + document.id} className={focusedItem === "hp-document-" + document.id ? "hp-focused-item" : undefined}><span className="hp-file-icon">{documentPreviewKind(document)==='image'?<DocumentImage document={document} workspaceId={workspaceId||meta?.workspaceId||''}/>:<FileText size={22}/>}</span><div><div className="hp-document-meta"><span>{house?.typeId==='facility'&&document.category==='Общедомовой учёт'?'Учёт ресурсов отдельного здания':document.category}</span><span>{date(document.uploadedAt)}</span></div><h4>{document.title}</h4><RecordIdentity id={document.id} workspaceId={workspaceId || meta?.workspaceId} hideMetadata/>{document.workId && onOpenWork && <button className="hp-text-button" onClick={() => onOpenWork(document.workId!)}>Дело работы</button>}{onOpenDocument&&<button className="hp-text-button" onClick={()=>onOpenDocument(document.id)}><FileText size={14}/>Просмотр и связи</button>}{getDocumentUrl && (document.fileKey || document.size > 0 || document.demo) ? <a className="hp-document-open" href={getDocumentUrl(document)} target="_blank" rel="noreferrer"><ExternalLink size={14}/>Открыть файл</a> : <span className="hp-muted">{document.filename || 'Файл не прикреплён'}</span>}<details className="hp-source"><summary>Сведения<ChevronDown size={12}/></summary><p>{document.source}</p>{document.validUntil && <p>Действует до {date(document.validUntil)}</p>}</details></div></article>)}</div>;
  }
  function workList(entityIds: Set<string>) {
    const works = (workspace?.works || []).filter(work => entityIds.has(work.entityId) || [work.defectId, work.estimateId, work.contractId, work.serviceId].some(id => !!id && entityIds.has(id)));
    return works.length ? <div className="hp-work-list">{works.map(work => <article key={work.id} id={"hp-work-" + work.id} className={focusedItem === "hp-work-" + work.id ? "hp-focused-item" : undefined}><div><Status status={work.status} work/><span>{date(work.dueDate)}</span></div><h4>{work.title}</h4><p>{work.description}</p><footer><span>{workspace?.entities.find(entity => entity.id === work.contractorId)?.name || 'Исполнитель не указан'}</span>{!work.costsRestricted && <b>{work.plannedAmount===null?'Стоимость не указана':money(work.plannedAmount)}</b>}</footer>{onOpenWork && <button className="button secondary" onClick={() => onOpenWork(work.id)}><ClipboardList size={15}/>Открыть дело работы</button>}</article>)}</div> : <p className="hp-empty-inline">Работы не добавлены.</p>;
  }
  function treeBranch(item: HousePassportNode, depth = 0): ReactNode {
    const active = node.id === item.id;
    const open = expanded.has(item.id);
    return <div key={item.id} className="hp-tree-branch"><div className={'hp-tree-row ' + (active ? 'selected' : '')} style={{ paddingLeft: 10 + depth * 13 }}><button className="hp-tree-label" onClick={() => navigate(item.id)} aria-current={active ? 'page' : undefined}>{item.label}</button>{item.children?.length ? <button className="hp-tree-toggle" aria-label={(open ? 'Свернуть ' : 'Раскрыть ') + item.label} aria-expanded={open} onClick={() => { setExpanded(current => { const next = new Set(current); if (next.has(item.id)) next.delete(item.id); else next.add(item.id); return next; }); }}>{open ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}</button> : null}</div>{open && item.children?.map(child => treeBranch(child, depth + 1))}</div>;
  }

  const recordType = selectedRecord ? types.find(type => type.id === selectedRecord.typeId) : null;
  const recordParents = workspace && selectedRecord ? recordAncestors(workspace, selectedRecord.id)
    .filter(item => item.id !== selectedRecord.id && item.id !== houseId && scopedIds.has(item.id)) : [];
  const selectedRecordIds = new Set(selectedRecord && workspace ? getHousePassportDescendants(workspace, selectedRecord.id).map(entity => entity.id) : []);
  const selectedRecordId = selectedRecord ? String(selectedRecord.id) : undefined;
  const recordDocuments = useMemo(() => documentIndex && selectedRecordId ? documentIndex.documents(selectedRecordId, true) : [], [documentIndex, selectedRecordId]);
  const hasDirectOriginal = !!(documentIndex && selectedRecordId && documentIndex.documents(selectedRecordId).some(hasPassportDocumentOriginal));
  const linkedReports = workspace && houseId && selectedRecord && documentIndex ? linkedHouseServiceReports(workspace,houseId,selectedRecord,documentIndex) : [];
  const recordFields = selectedRecord ? (recordType?.fields || []).map(field => ({ typeId: selectedRecord.typeId, field })) : [];
  const recordProperties = recordFields.filter(({ field }) => !['documents', 'history', 'relations'].includes(field.section) && (field.section !== 'works' || selectedRecord?.typeId === 'hop_service_report'));
  const recordService = recordFields.filter(({ field }) => ['utilities', 'condition', 'works'].includes(field.section));
  const readingMeter = selectedRecord?.typeId === 'meter' ? selectedRecord : selectedRecord?.typeId === 'hop_meter_point' && typeof selectedRecord.data.meterReference === 'string' ? workspace?.entities.find(entity => entity.typeId === 'meter' && entity.id === selectedRecord.data.meterReference && (scopedIds.has(entity.id) || workspace.relations.some(relation => ['measures', 'supplies', 'serves'].includes(relation.type) && ((relation.fromId === entity.id && scopedIds.has(relation.toId)) || (relation.toId === entity.id && scopedIds.has(relation.fromId)))))) : undefined;
  const nestedPath = path.filter(part => part.id !== 'passport');
  const explicitRecord = recordId ? selectedRecord : null;
  const showSharePath = !!explicitRecord && recordTab !== 'properties';
  const canCopyLocation = !!onLocationChange && (!!building || !!houseId);
  const recordList = records.length > 0 && node.view !== 'overview' &&
    <section className="hp-records"><div className="hp-section-caption"><h3>{['building', 'geo_building'].includes(records[0].typeId) ? 'Сведения паспорта' : 'Записи раздела'}</h3><span>{records.length}</span></div>
      {(!selectedRecord || records.length > 1) && <div className="hp-record-list">{records.map(record => <button key={record.id} type="button"
        className={selectedRecord?.id === record.id ? 'active' : ''} aria-current={selectedRecord?.id === record.id ? 'true' : undefined}
        onClick={() => openRecord(record)}><FileText size={19}/><span><b>{trainingPremiseLabel(record,workspace)}</b>
          <small>{types.find(type => type.id === record.typeId)?.label}{!scopedIds.has(record.id) ? ' · общая сеть' : ''}</small></span><ChevronRight size={17}/></button>)}</div>}
    </section>;

  return <section className="house-passport" aria-label={'Паспорт: ' + title}>
    <header className="hp-header">
      <div className="hp-house-mark"><Building2 size={24} /></div>
      <div className="hp-house-title">
        <span className="hp-eyebrow">{house?.typeId === 'facility' ? 'Паспорт объекта' : 'Паспорт дома'}</span>
        <h1>{title}</h1>
        {address && <p><MapPin size={14} />{address}</p>}
      </div>
      <div className="hp-header-actions">
        {headerAction}
        {onMap && <button type="button" className="button secondary" onClick={() => onMap(selectedRecord?.id)}><MapPin size={16} />На карте</button>}
        {(canCreate || (house && canEdit(house))) &&
          <button type="button" className="button primary" onClick={editHouse}><Pencil size={16} />{house ? 'Изменить паспорт' : 'Заполнить паспорт'}</button>}
        {!!appendix?.entries.length && <details className="hp-header-more hp-appendix-menu" onKeyDown={closeDetailsOnEscape}>
          <summary><FileText size={16}/>Учебное приложение<ChevronDown size={15}/></summary>
          <div>
            <button type="button" onClick={() => exportAppendix('download')}><Download size={16}/>Скачать HTML</button>
            <button type="button" onClick={() => exportAppendix('print')}><Printer size={16}/>Печать приложения</button>
            {appendixExportStatus && <p className="hp-appendix-status" role="status">{appendixExportStatus}</p>}
          </div>
        </details>}
        {((houseId && onOpenModule) || canCopyLocation) && <details className="hp-header-more" onKeyDown={closeDetailsOnEscape}>
          <summary>Действия<ChevronDown size={15} /></summary>
          <div>
            {houseId && onOpenModule && <>
              <button type="button" onClick={() => onOpenModule('calendar', houseId)}><CalendarDays size={16} />Календарь дома</button>
              <button type="button" onClick={() => onOpenModule('mandates', houseId)}><ShieldCheck size={16} />Основания полномочий</button>
            </>}
            {canCopyLocation && <button type="button" onClick={() => void copyLocation()}><Link2 size={16} />{copyState === 'copied' ? 'Ссылка скопирована' : 'Скопировать ссылку на раздел'}</button>}
            {copyState === 'failed' && <span className="hp-copy-status" role="status">Скопируйте адрес страницы.</span>}
          </div>
        </details>}
      </div>
    </header>
    <nav className="hp-section-nav" aria-label="Разделы паспорта">
      <div className="hp-quick-sections">
        {quickPassportSections.map(section => <button key={section.id} type="button"
          className={top.id === section.id ? 'active' : ''} aria-current={top.id === section.id ? 'page' : undefined}
          onClick={() => navigate(section.id)}>
          <NodeIcon node={section} size={16} /><span>{section.id === 'passport' ? 'Паспорт' : section.id === 'works' ? 'Работы' : section.id === 'documents' ? 'Документы' : 'Сети'}</span>
        </button>)}
      </div>
      <details ref={allSections} className="hp-all-sections" onKeyDown={closeDetailsOnEscape}>
        <summary>Все разделы<ChevronDown size={16} /></summary>
        <div className="hp-section-directory">
          {groupedPassportSections.map(group => <section key={group.id} aria-label={group.title}>
            <h3>{group.title}</h3>
            {group.items.map(section => <button key={section.id} type="button" aria-current={top.id === section.id ? 'page' : undefined}
              onClick={() => {
                navigate(section.id);
                if (allSections.current) {
                  allSections.current.open = false;
                  allSections.current.querySelector('summary')?.focus();
                }
              }}>
              <NodeIcon node={section} size={16} /><span>{section.label}</span>
            </button>)}
          </section>)}
        </div>
      </details>
    </nav>
    <div className="hp-tools">
      <nav aria-label="Путь в паспорте"><ol className="hp-breadcrumbs">
        <li>{node.id === 'passport' && !explicitRecord ? <span aria-current="page">Паспорт</span> :
          <button type="button" onClick={() => navigate('passport')}>Паспорт</button>}</li>
        {nestedPath.map(part => <li key={part.id}><ChevronRight size={13} aria-hidden="true"/>
          {part.id === node.id && !explicitRecord && !recordId ? <span aria-current="page">{part.label}</span> :
            <button type="button" onClick={() => navigate(part.id)}>{part.label}</button>}
        </li>)}
        {explicitRecord && <li><ChevronRight size={13} aria-hidden="true"/>{showSharePath ?
          <button type="button" onClick={() => setRecordTab('properties')}>{trainingPremiseLabel(explicitRecord,workspace)}</button> :
          <span aria-current="page">{trainingPremiseLabel(explicitRecord,workspace)}</span>}</li>}
        {showSharePath && <li><ChevronRight size={13} aria-hidden="true"/><span aria-current="page">{currentTabLabel}</span></li>}
        {recordId && !explicitRecord && <li><ChevronRight size={13} aria-hidden="true"/><span aria-current="page">Запись недоступна</span></li>}
      </ol></nav>
      <label className="hp-search"><Search size={17} aria-hidden="true"/>
        <input value={query} onKeyDown={event => { if (event.key === 'Escape' && query) { event.preventDefault(); event.stopPropagation(); setQuery(''); } }}
          onChange={event => setQuery(event.target.value)} placeholder="Прибор, оборудование, документ…" aria-label="Поиск в паспорте"/>
        {query && <button type="button" onClick={() => setQuery('')} aria-label="Очистить поиск"><X size={15}/></button>}
      </label>
    </div>
    {searchTerm ? <div className="hp-search-results">
      <div className="hp-search-heading"><h2>Результаты поиска</h2><span>{searchResults.length}</span></div>
      <nav className="hp-search-filters" aria-label="Виды результатов поиска"><button className={searchKind === 'all' ? 'active' : ''} onClick={() => setSearchKind('all')}>Все · {searchResults.length}</button>{(Object.keys(HOUSE_PASSPORT_SEARCH_LABELS) as HousePassportSearchKind[]).map(kind => { const count = searchResults.filter(result => result.kind === kind).length; return count ? <button key={kind} className={searchKind === kind ? 'active' : ''} onClick={() => setSearchKind(kind)}>{HOUSE_PASSPORT_SEARCH_LABELS[kind]} · {count}</button> : null; })}</nav>
      {filteredSearchResults.map(result => <button key={result.id} onClick={() => openSearchResult(result)}>{result.kind === 'work' ? <Wrench size={19}/> : result.kind === 'record' ? <Network size={19}/> : <FileText size={19}/>}<span><span className="hp-search-kind">{HOUSE_PASSPORT_SEARCH_LABELS[result.kind]}</span><b>{result.title}</b><small>{result.detail}</small></span><ChevronRight size={17}/></button>)}
      {!filteredSearchResults.length && <p className="hp-empty-inline">Совпадений нет. Укажите название, номер прибора или параметр.</p>}
    </div> : <div className={'hp-layout' + (top.children?.length ? '' : ' hp-layout-single')}>
      {!!top.children?.length && <details className="hp-section-tree" onKeyDown={closeDetailsOnEscape}>
        <summary className="hp-tree-heading"><NodeIcon node={top} /><b>Подразделы</b><ChevronDown size={15} /></summary>
        <div>
          <button type="button" className={'hp-tree-overview ' + (node.id === top.id ? 'selected' : '')}
            aria-current={node.id === top.id ? 'page' : undefined} onClick={() => navigate(top.id)}>Обзор раздела</button>
          {top.children.map(item => treeBranch(item))}
        </div>
      </details>}
      <main className="hp-content" id="house-passport-content">
        <div className="hp-content-heading"><div><h2>{node.label}</h2><p>{node.description}</p></div>{canCreate && leaf?.kind !== 'not-applicable' && editableTypes.length === 1 && <button className="button secondary" onClick={() => create(editableTypes[0])}><Plus size={16}/>{records.length ? 'Добавить' : 'Заполнить'}</button>}{(node.view === 'documents' || node.documentCategories?.length) && onOpenModule && (documentTargetId ? canModule('documents', documentTargetId) : !fund && canCreate) && <button className="button secondary" onClick={() => onOpenModule('documents', documentTargetId || '')}><Plus size={16}/>Добавить документ</button>}</div>
        {house && <details className="record-meta-disclosure hp-record-meta" onKeyDown={closeDetailsOnEscape}><summary>Данные записи и выгрузка</summary><RecordIdentity id={house.id} version={house.version} workspaceId={workspaceId || meta?.workspaceId} subtree link /></details>}
        {(node.view === 'overview' || node.id === 'passport.address' || node.id === 'passport.dimensions' || node.id === 'passport.dates') && <>
          <div className="hp-overview-grid"><dl className="hp-basics"><div><dt>Адрес</dt><dd>{address || '—'}</dd></div><div><dt>Назначение</dt><dd>{passportPurpose}</dd></div><div><dt>Этажность</dt><dd>{display(house?.data.floors ?? house?.data.geo_levels ?? building?.levels)}</dd></div><div><dt>Год постройки</dt><dd>{display(house?.data.year, { key: 'year' } as FieldDefinition)}</dd></div><div><dt>Общая площадь помещений</dt><dd>{present(house?.data.areaTotalUsablePremises ?? house?.data.area) ? number(Number(house?.data.areaTotalUsablePremises ?? house?.data.area)) + ' м²' : '—'}</dd></div><div><dt>Ввод в эксплуатацию</dt><dd>{present(house?.data.commissioned) ? date(String(house?.data.commissioned)) : '—'}</dd></div></dl>{node.view === 'overview' && dossier?.photo && <figure className="hp-house-photo"><img src={dossier.photo.url} alt={dossier.photo.caption}/><figcaption><a href={dossier.sources.find(source => source.id === dossier.photo?.sourceId)?.url} target="_blank" rel="noreferrer">Двор комплекса · фото акимата<ExternalLink size={12}/></a></figcaption></figure>}</div>
        </>}
        {node.view==='overview'&&workspace&&houseId&&onOpenRecord&&<CaspianCasePanel state={workspace} recordId={houseId} onOpenRecord={onOpenRecord}/>}
        {node.view==='overview'&&workspace&&houseId&&onOpenDocument&&<ObjectMediaGallery state={workspace} workspaceId={workspaceId||meta?.workspaceId||''} recordId={houseId} onOpenDocument={onOpenDocument} associationIndex={documentIndex||undefined}/>}
        {(node.view==='publications'||node.view==='governance'||node.view==='regulatory')&&(houseId&&renderHouseActivity?renderHouseActivity(node.view,houseId):<p className="hp-empty-inline">Добавьте дом в рабочий кабинет, чтобы вести публикации, поручения и обязательства.</p>)}
        {node.id === 'management.reports' && workspace && meta && houseId && onOpenRecord && <HouseFinancialReportPanel key={houseId} state={workspace} meta={meta} initialEntityId={houseId} onOpenRecord={onOpenRecord} compact
          periodView={reportPeriod?.scope === searchScope ? reportPeriod.view : undefined}
          onPeriodViewChange={view => setReportPeriod({scope:searchScope,view})}/>}
        {(node.id === 'current-account' || node.id === 'savings-account') && houseId && financeReadable && <div className="hp-inline-actions"><button className="button secondary" onClick={() => navigate('management.reports')}><ClipboardList size={16}/>Отчёт за месяц или год</button></div>}
        {node.children?.length ? <div className="hp-subsections">{node.children.map(child => { const count = getHousePassportRecords(child, workspace, houseId).length; return <button key={child.id} onClick={() => navigate(child.id)}><span><b>{child.label}</b><small>{child.description}</small></span><div>{count > 0 && <span className="hp-count">{count}</span>}<ChevronRight size={18}/></div></button>; })}</div> : null}
        {(node.view === 'overview' || node.id === 'works') && <HouseAttentionPanel workspace={workspace} houseId={houseId} onOpenItem={openAttention}/>}
        {(node.id === 'networks' || node.id.startsWith('networks.') && !!node.children?.length || node.id === 'meters' || node.id === 'lifts') && <HouseNetworkPanel workspace={workspace} houseId={houseId} resource={node.resource} kind={node.id === 'meters' ? 'meters' : node.id === 'lifts' ? 'lifts' : undefined} selectedRecordId={selectedRecord?.id} mappedFeatures={mappedFeatures} onMap={onMapFeature} onOpenRecord={id => openLinkedRecord(id)} onAddEquipment={canCreate ? () => create(node.id === 'meters' ? 'hop_meter_point' : node.id === 'lifts' ? 'hop_lift_asset' : 'hop_network_asset') : undefined} onAddConnection={isOwner && onOpenModule && houseId ? fromId => onOpenModule('relations', fromId || houseId) : undefined}/>}
        {recordId && !selectedRecord && <p className="hp-empty-inline" role="status">Запись недоступна в этом разделе.</p>}
        <PublicFacts facts={publicFacts} sources={dossier?.sources || []}/>
        {house && houseFields.length > 0 && <section className="hp-unfilled-section"><div className="hp-section-caption"><h3>Сведения паспорта</h3>{canEdit(house) && <button className="hp-text-button" onClick={editHouse}><Pencil size={14}/>Изменить</button>}</div>{fieldGrid(houseFields, house)}</section>}
        {(node.id === 'passport.dimensions' || node.id === 'passport.address') && building && <details className="hp-geography"><summary>Параметры на карте<ChevronDown size={14}/></summary><dl className="hp-field-grid"><div><dt>Площадь контура</dt><dd>{number(building.area)} м²</dd></div><div><dt>Высота модели</dt><dd>{number(building.height)} м · {building.heightSource === 'height' ? 'задана' : building.heightSource === 'levels' ? 'расчётная' : 'условная'}</dd></div><div><dt>Координаты</dt><dd>{building.coordinates[1].toFixed(6)}, {building.coordinates[0].toFixed(6)}</dd></div></dl><a href={building.sourceUrl} target="_blank" rel="noreferrer">Карта и геометрия<ExternalLink size={12}/></a></details>}
        {fund && !financeReadable && <p className="hp-empty-inline">Просмотр финансов ограничен правами доступа.</p>}{fund && financeReadable && node.view === 'ledger' && leaf?.kind !== 'not-applicable' && <section className="hp-fund"><div className="hp-fund-summary"><Wallet size={24}/><div><span>{finances?.hasOpening ? 'Остаток по операциям' : 'Движение по операциям'}</span><strong>{finances?.hasCashEntries ? money(finances.balance) : '—'}</strong><small>{finances?.cashAsOf ? 'На ' + date(finances.cashAsOf) : 'Операции не добавлены'}</small></div><div className="hp-obligations"><span>Обязательства</span><b>{finances?.commitmentEntryCount ? money(finances.commitments) : '—'}</b></div></div><details className="hp-source"><summary>Расчёт и сверка<ChevronDown size={12}/></summary><p>Сумма внесённых операций по этому дому. Банковская выписка и результат сверки находятся в разделе «Выписки и сверка».</p>{finances?.hasCashEntries && !finances.hasOpening && <p>Входящий остаток не указан.</p>}</details>{ledger.length ? <div className="hp-table-scroll"><table><thead><tr><th>Дата</th><th>Операция</th><th>Назначение</th><th>Сумма</th></tr></thead><tbody>{ledger.slice().sort((a, b) => b.date.localeCompare(a.date)).map(entry => <tr key={entry.id}><td>{date(entry.date)}</td><td>{ledgerNames[entry.kind]}</td><td>{entry.title}<details className="hp-source"><summary>Основание</summary><p>{entry.source}</p></details>{entry.workId && onOpenWork && <button className="hp-text-button" onClick={() => onOpenWork(entry.workId!)}>Дело работы</button>}{entry.kind === 'commitment' && workspace && <small>Осталось {money(commitmentSettlements.get(entry.id)?.remainingAmount ?? entry.amount)}</small>}</td><td>{entry.kind === 'expense' ? '−' : ''}{money(entry.amount)}</td></tr>)}</tbody></table></div> : null}{onOpenModule && (houseId ? canModule('finance') : canCreate) && <button className="button secondary" onClick={() => onOpenModule('ledger', houseId || '', fund)}><Plus size={16}/>Внести операцию</button>}</section>}
        {node.id === 'records' && house && workspace && <RecordChildren state={workspace} meta={meta} parent={house} onOpen={id => openLinkedRecord(id)} onCreate={onEditRecord ? (typeId, parentId) => onEditRecord({ typeId, preferredParentId: parentId }) : undefined}/>}
        {showsDocuments && <>{documentList(filteredDocuments)}<PublicDocuments documents={publicDocuments} sources={dossier?.sources || []}/>{!leaf && !filteredDocuments.length && !publicDocuments.length && <div className="hp-empty-card"><FileText size={28}/><h3>Документы не добавлены</h3><p>{node.description}</p></div>}</>}
        {node.view === 'tariffs' && <>{houseTariffs.length > 0 && <div className="hp-tariffs">{houseTariffs.map(tariff => <article key={tariff.id}><span>{tariff.service}</span><strong>{money(tariff.rate)} / {tariff.unit.replace('₸/', '')}</strong><p>{tariff.category} · с {date(tariff.validFrom)}{tariff.validTo ? ' по ' + date(tariff.validTo) : ''}</p><small>{workspace?.entities.find(entity => entity.id === tariff.providerId)?.name || meta?.organizationRefs?.find(entity => entity.id === tariff.providerId)?.name || (tariff.providerRestricted ? 'Просмотр поставщика ограничен' : 'Поставщик не указан')}</small><details className="hp-source"><summary>Основание</summary><p>{tariff.basis}</p></details></article>)}</div>}{onOpenModule && (houseId ? canModule('utilities') : canCreate) && <button className="button secondary" onClick={() => onOpenModule('tariffs', houseId || '')}><Plus size={16}/>Добавить тариф</button>}</>}
        {node.id === 'services.reports' && workspace && onOpenWork && <ExecutionReports state={workspace} reports={(workspace.workReports || []).filter(report=>scopedIds.has(report.entityId))} workspaceId={workspaceId || meta?.workspaceId} onOpenWork={onOpenWork}/>}
        {acceptedEvidence.length > 0 && <section className="hp-evidence-panel" aria-label="Принятые отчёты и акты">
          <h3>Принятые отчёты и акты</h3>
          <ul className="hp-evidence-list">{acceptedEvidence.map(({work,report,act}) => <li key={work.id}>
            <strong>{work.title}</strong>
            {report && <p>{passportReferenceText('result',report.result || report.summary,referenceLabels)}</p>}
            <div className="hp-inline-actions">
              {onOpenWork && <button type="button" className="hp-text-button" onClick={() => onOpenWork(work.id)}><ClipboardList size={15}/>{report ? 'Открыть принятый отчёт' : 'Открыть принятое дело'}</button>}
              {act && getDocumentUrl && <a href={getDocumentUrl(act)} target="_blank" rel="noreferrer"><ExternalLink size={15}/>{act.title}</a>}
              {act && !getDocumentUrl && onOpenDocument && <button type="button" className="hp-text-button" onClick={() => onOpenDocument(act.id)}><FileText size={15}/>{act.title}</button>}
              {act && !getDocumentUrl && !onOpenDocument && <span>{act.title}</span>}
            </div>
          </li>)}</ul>
        </section>}
        {node.view === 'works' && <><div className="hp-section-caption"><h3>Задания по дому</h3>{onOpenModule && (houseId ? canModule('works') : canCreate) && <button className="hp-text-button" onClick={() => onOpenModule('works', houseId || '')}><Plus size={15}/>Добавить работу</button>}</div>{workList(scopedIds)}</>}
        {!explicitRecord && recordList}
        {selectedRecord && node.view !== 'overview' && <article id={"hp-record-" + selectedRecord.id} tabIndex={-1} className={"hp-record-detail" + (focusedItem === "hp-record-" + selectedRecord.id ? " hp-focused-item" : "")}>
          <header><div><span className="hp-eyebrow">{recordType?.label}</span><h3>{trainingPremiseLabel(selectedRecord,workspace)}</h3>{selectedRecord.description && <p>{passportReferenceText('result',selectedRecord.description,referenceLabels)}</p>}</div>{canEdit(selectedRecord) && <button className="button secondary" onClick={() => onEditRecord?.({ typeId: selectedRecord.typeId, record: selectedRecord })}><Pencil size={15}/>Изменить</button>}</header>
          <nav className="hp-record-tabs" aria-label="Разделы записи">{availableRecordTabs.map(tab => <button key={tab.id} type="button"
            className={recordTab === tab.id ? 'active' : ''} aria-current={recordTab === tab.id ? 'page' : undefined}
            onClick={() => setRecordTab(tab.id)}>{tab.label}</button>)}</nav>
          {recordTab === 'allocation' && canReadAllocation && workspace && <AccountingRecordSummary state={workspace} record={selectedRecord} view="allocation" onOpenRecord={openLinkedRecord}/>}
          <RecordIdentity id={selectedRecord.id} workspaceId={workspaceId || meta?.workspaceId} subtree link hideMetadata/>
          {recordParents.length > 0 && <nav className="record-path" aria-label="Расположение записи">{recordParents.map(item =>
            <button key={item.id} type="button" onClick={() => openLinkedRecord(item.id)}>{trainingPremiseLabel(item,workspace)}</button>)}</nav>}
          {linkedReports.length > 0 && <section className="hp-evidence-panel" aria-label="Связанные отчёты по обслуживанию">
            <h4>Связанные отчёты по обслуживанию</h4>
            <ul className="hp-evidence-list">{linkedReports.map(report => <li key={report.id}><button type="button" className="hp-text-button" onClick={() => openRecord(report,'properties','services.reports')}><FileText size={15}/>{report.name}</button></li>)}</ul>
          </section>}
          {recordTab === 'children' && workspace && <RecordChildren key={selectedRecord.id} state={workspace} meta={meta} parent={selectedRecord} onOpen={id => openLinkedRecord(id)} onCreate={onEditRecord ? (typeId, parentId) => onEditRecord({ typeId, preferredParentId: parentId }) : undefined}/>}
          {recordTab === 'properties' && <>{canReadAllocation && workspace && <AccountingRecordSummary state={workspace} record={selectedRecord} view="summary" onOpenRecord={openLinkedRecord}/>}{fieldGrid((node.fieldKeys || node.fieldSections ? fields.filter(pair => pair.typeId === selectedRecord.typeId && !['documents', 'works', 'history', 'relations'].includes(pair.field.section)) : recordProperties), selectedRecord)}{selectedRecord.typeId === 'hop_estimate' && <>{workspace && <EstimateSummaryPanel state={workspace} estimateId={selectedRecord.id} onOpenRecord={id => openLinkedRecord(id)}/>}<div className="hp-section-caption"><h4>Позиции сметы</h4>{onEditRecord && canCreateRecord(meta, selectedRecord.id, 'hop_estimate_line') && <button className="hp-text-button" onClick={() => onEditRecord?.({ typeId: 'hop_estimate_line', preferredParentId: selectedRecord.id })}><Plus size={15}/>Добавить позицию</button>}</div>{scoped.filter(record => record.parentId === selectedRecord.id && record.typeId === 'hop_estimate_line').map(line => <button key={line.id} className="hp-line-row" onClick={() => changeLocation({ nodeId: 'estimates.lines', recordId: line.id, recordTab: 'properties' })}><span>{line.name}</span><b>{present(line.data.lineTotal) && Number.isFinite(Number(line.data.lineTotal)) ? Number(line.data.lineTotal).toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + (typeof selectedRecord.data.currency === 'string' && selectedRecord.data.currency.trim() ? ' ' + selectedRecord.data.currency : '') : '—'}</b><ChevronRight size={15}/></button>)}</>}{['meter', 'hop_meter_point'].includes(selectedRecord.typeId) && <section className="hp-readings"><h4>Показания</h4>{!readingMeter && <p className="hp-empty-inline">Прибор учёта не выбран.</p>}{readingMeter && !(workspace?.readings || []).some(reading => reading.meterId === readingMeter.id && !reading.voidedAt) && <p className="hp-empty-inline">Показания не добавлены.</p>}{(workspace?.readings || []).filter(reading => reading.meterId === readingMeter?.id && !reading.voidedAt).map(reading => <div key={reading.id}><span>{date(reading.date)}</span><b>{number(reading.value)}</b></div>)}{readingMeter && onOpenModule && canModule('utilities', readingMeter.id) && <button className="hp-text-button" onClick={() => onOpenModule('readings', readingMeter.id)}><Plus size={15}/>Внести показания</button>}</section>}</>}
          {(recordTab === 'properties' || recordTab === 'service') && ['hop_service_plan','hop_business_service'].includes(selectedRecord.typeId) && workspace && onOpenWork && <WorkQueue state={workspace} works={workspace.works.filter(work=>work.serviceId===selectedRecord.id)} workspaceId={workspaceId||meta?.workspaceId} onOpenWork={onOpenWork} onCreateWork={onOpenModule&&canModule('works',selectedRecord.parentId||selectedRecord.id)&&(isOwner||!selectedRecord.createdByOrganizationId||selectedRecord.createdByOrganizationId===meta?.organizationId)?()=>onOpenModule('works',selectedRecord.id):undefined} compact/>}
          {recordTab === 'service' && (recordService.length ? fieldGrid(recordService, selectedRecord) : <p className="hp-empty-inline">Сведения об обслуживании не добавлены.</p>)}
          {recordTab === 'documents' && <>{documentList(recordDocuments)}{fieldGrid(recordFields.filter(pair => pair.field.section === 'documents'), selectedRecord, hasDirectOriginal)}{onOpenModule && canModule('documents', selectedRecord.id) && <button className="button secondary" onClick={() => onOpenModule('documents', selectedRecord.id)}><Plus size={15}/>Добавить документ</button>}</>}
          {recordTab === 'works' && <>{workList(selectedRecordIds)}{onOpenModule && canModule('works', selectedRecord.id) && <button className="button secondary" onClick={() => onOpenModule('works', selectedRecord.id)}><Plus size={15}/>Добавить работу</button>}</>}
          {recordTab === 'relations' && <>{fieldGrid(recordFields.filter(pair => pair.field.section === 'relations'), selectedRecord)}{workspace && meta && <CityRelationsPanel key={selectedRecord.id + JSON.stringify(meta.permissions)} objectId={selectedRecord.id} workspace={workspace} meta={meta} current={() => true} onOpenRecord={openLinkedRecord} revision={workspace.revision}/>}</>}
          {recordTab === 'history' && <div className="hp-history">{workspace?.audit.filter(entry => entry.entityId === selectedRecord.id).slice().reverse().map(entry => <article key={entry.id}><b>{entry.description}</b><small>{date(entry.at)} · {entry.actor}</small></article>)}{!workspace?.audit.some(entry => entry.entityId === selectedRecord.id) && <p className="hp-empty-inline">Изменений пока нет.</p>}</div>}
          <details className="hp-record-source"><summary>Сведения о записи<ChevronDown size={13}/></summary><p>{selectedRecord.source}</p><small>Обновлено {date(selectedRecord.updatedAt)}{!accountingRecord && ' · версия ' + selectedRecord.version}</small></details>
        </article>}
        {explicitRecord && recordList}
        {appendixEntry && <section className="hp-empty-card hp-training-appendix" aria-label="Учебное приложение к паспорту">
          <p className="hp-appendix-label"><FileText size={16}/>Учебное приложение</p>
          <h3>{appendixEntry.title}</h3>
          <p className="hp-appendix-kind">{{exercise:'Учебный сценарий','not-applicable':'Не применяется',reference:'Справка','finance-scope':'Финансовая область'}[appendixEntry.kind]}</p>
          <p>{appendixEntry.text}</p>
          {!!appendixEntry.metrics?.length && <dl className="hp-appendix-metrics">
            {appendixEntry.metrics.map(metric => <div key={metric.label}><dt>{metric.label}</dt><dd>{metric.value}{metric.unit && ' ' + metric.unit}</dd></div>)}
          </dl>}
          <p><strong>Основание от {date(appendixEntry.basisDate)}</strong> {appendixEntry.basis}</p>
          <p><strong>Ответственный по сценарию</strong> {appendixEntry.responsible}</p>
          {appendixEntry.liveNote && <p className="hp-appendix-live-note">{appendixEntry.liveNote}</p>}
          {appendixEntry.targetLabel && <button type="button" className="hp-text-button"
            onClick={() => changeLocation({nodeId:appendixEntry.target,recordId:appendixEntry.recordId || null,recordTab:'properties'})}>
            {appendixEntry.targetLabel} <ChevronRight size={15}/>
          </button>}
        </section>}
        {leaf && !appendixEntry && <section className="hp-empty-card hp-leaf-evidence" data-kind={leaf.kind}><h3>{leaf.label}</h3><p>{leaf.basis}</p>
          <button type="button" className="hp-text-button" onClick={() => leaf.recordId ? changeLocation({nodeId:leaf.target,recordId:leaf.recordId,recordTab:'properties'}) : navigate(leaf.target)}>{leaf.targetLabel} <ChevronRight size={15}/></button>
        </section>}
        {showGenericLeafGap && <p className="hp-empty-inline">{isOwner ? 'Записи для этого раздела пока не добавлены.' : 'В доступной части паспорта нет записей для этого раздела.'}</p>}
        {canCreate && leaf?.kind !== 'not-applicable' && editableTypes.length > 1 && <div className="hp-add-types">{editableTypes.map(typeId => <button key={typeId} className="button secondary" onClick={() => create(typeId)}><Plus size={15}/>{types.find(type => type.id === typeId)?.label}</button>)}</div>}
        {(node.id === 'services' || node.id === 'services.register' || node.id === 'management.services') && <details className="hp-service-catalog"><summary>Добавить услугу из каталога<ChevronDown size={15}/></summary><div>{houseServiceLibrary.map(group => <section key={group.id}><h4>{group.title}</h4>{group.services.map(service => <button key={service} disabled={!canCreate} onClick={() => create('hop_service_plan', service)}><span>{service}</span>{canCreate && <Plus size={14}/>}</button>)}</section>)}</div></details>}
        {node.view === 'places' && <div className="hp-nearby">{(dossier?.places || []).map(place => <article key={place.id}><div><span>{placeCategoryLabels[place.category]}</span>{building && <small>{displayDistance(distanceMetres(building.coordinates, place.coordinates))} по прямой</small>}</div><h4>{place.name}</h4><p>{place.address}</p>{onPlace && <button className="hp-text-button" onClick={() => onPlace(place)}><MapPin size={14}/>На карте</button>}<SourceDetails ids={place.sourceIds} sources={dossier?.sources || []} note={place.description}/></article>)}{!leaf && !dossier?.places.length && !records.length && <p className="hp-empty-inline">Объекты окружения не добавлены.</p>}</div>}
        {node.view === 'rules' && <div className="hp-rules">{houseManagementRules.map(rule => <details key={rule.id}><summary><span>{rule.title}</span><ChevronDown size={16}/></summary><p>{rule.summary}</p><ul>{rule.details.map(detail => <li key={detail}>{detail}</li>)}</ul>{rule.caution && <p>{rule.caution}</p>}<div>{rule.sourceIds.map(id => { const source = houseManagementSources.find(item => item.id === id); return source ? <a key={id} href={source.url} target="_blank" rel="noreferrer">{source.title}<ExternalLink size={12}/></a> : null; })}</div></details>)}</div>}
        {node.id === 'services' && guide && <details className="hp-provider-directory"><summary>Городские поставщики<ChevronDown size={15}/></summary>{guide.providers.map(provider => <article key={provider.id}><span>{provider.service}</span><h4>{provider.name}</h4><p>{provider.description}</p><a href={provider.url} target="_blank" rel="noreferrer">Сайт организации<ExternalLink size={12}/></a></article>)}</details>}
        {node.view === 'overview' && <section className="hp-shortcuts"><h3>Быстрый доступ</h3><div className="hp-overview-links"><button onClick={() => navigate('networks')}><Network size={20}/><span><b>Инженерные сети</b><small>Подключения, трубы, линии и оборудование</small></span><ChevronRight size={18}/></button><button onClick={() => navigate('meters')}><Gauge size={20}/><span><b>Счётчики</b><small>Приборы, показания и поверки</small></span><ChevronRight size={18}/></button><button onClick={() => navigate('technical')}><Layers size={20}/><span><b>Конструкции</b><small>Кровля, фасад и состояние дома</small></span><ChevronRight size={18}/></button><button onClick={() => navigate('documents')}><FileText size={20}/><span><b>Документы дома</b><small>{allDocuments.length + (dossier?.documents.length || 0)} в разделе</small></span><ChevronRight size={18}/></button><button onClick={() => navigate('works')}><CalendarDays size={20}/><span><b>Работы и обращения</b><small>{houseWorks.length ? houseWorks.length + ' заданий' : 'Планы, осмотры и ремонт'}</small></span><ChevronRight size={18}/></button><button onClick={() => navigate('savings-account')}><Wallet size={20}/><span><b>Накопительный счёт</b><small>Реквизиты, операции и сверка</small></span><ChevronRight size={18}/></button></div></section>}
        {path.length > 1 && <button className="hp-back" onClick={() => navigate(path[path.length - 2].id)}><ArrowLeft size={15}/>К разделу «{path[path.length - 2].label}»</button>}
      </main>
    </div>}
  </section>;
}
