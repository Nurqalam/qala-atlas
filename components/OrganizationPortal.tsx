'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Building2, CalendarDays, Check, ClipboardList, Copy, Download, FileBarChart, FileText, FolderTree, LoaderCircle, Pencil, Plus, Search, ShieldCheck, Wrench, X } from 'lucide-react';
import type { Entity, FieldValue, Mutation, OrganizationAssignment, SectionKey, WorkspaceMeta, WorkspaceResponse, WorkspaceState } from '@/lib/contracts';
import { isAccessPeriodActive } from '@/lib/access';
import { isWithinHouseScope } from '@/lib/house-scope';
import { canCreateRecord, canEditRecord } from '@/lib/record-tree';
import { HOUSE_OPERATIONS_CATALOG_VERSION, isHouseOperationsSchemaComplete } from '@/lib/house-operations-catalog';
import { serviceRecordTemplates } from '@/lib/house-service-library';
import RecordIdentity from './RecordIdentity';
import HousingLegalHelp from './HousingLegalHelp';
import MandatesPanel from './MandatesPanel';
import OrganizationSetupPanel from './OrganizationSetupPanel';
import WorkQueue, { ExecutionReports } from './WorkQueue';
import { canEditModule } from './OperationsPanel';
import { buildRootReport } from '@/lib/organization-report';
import { Empty, EntityIcon, Field, Modal, Status, date, money, plural } from './ui-helpers';
import './organization-portal.css';
import OperationsWorkspacePanel from './OperationsWorkspacePanel';
import type { OperationsRoute } from '@/lib/operations-route';

export interface OrganizationCreateRecordRequest { typeId: string; parentId?: string; initialName?: string; initialData?: Record<string, FieldValue> }
export interface OrganizationPortalProps {
  state: WorkspaceState; meta: WorkspaceMeta; workspaceId?: string; initialOrganizationId?: string;
  onSubmit: (mutation: Mutation) => Promise<boolean>;
  onCommitted: (response: WorkspaceResponse) => boolean | void;
  isContextCurrent?: () => boolean;
  onOpenEntity: (id: string) => void;
  onCreateRecord: (request: OrganizationCreateRecordRequest) => void;
  onEditRecord: (entity: Entity) => void;
  onOpenWork: (id: string) => void;
  onCreateWork?: (entityId?: string) => void;
  onCreateOrganization?: () => void;
  onOpenAccess?: (organizationId: string) => void;
  onOpenMyWork?: () => void; onOpenEvents?: () => void;
  onOpenCalendar?: (organizationId: string) => void;
  onOpenMandate?: (id: string) => void; onOpenDocument?: (id: string) => void; onRefresh?: () => Promise<unknown> | void;
  onSelectOrganization?: (organizationId: string) => void;
  onOpenEngineeringReport?: (rootIds: string[]) => void;
  operationsRoute?: OperationsRoute; onOperationsRouteChange?: (route: OperationsRoute) => void;
  busy?: boolean; error?: string;
}

type PortalTab = 'workspace' | 'objects' | 'services' | 'records' | 'works' | 'reports' | 'mandates';
const tabs: Array<{ id: PortalTab; title: string; icon: typeof Building2 }> = [
  { id: 'workspace', title: 'Рабочий кабинет', icon: ClipboardList },
  { id: 'objects', title: 'Мои объекты', icon: Building2 }, { id: 'services', title: 'Услуги', icon: Wrench },
  { id: 'records', title: 'Все записи', icon: FolderTree }, { id: 'works', title: 'Работы', icon: ClipboardList },
  { id: 'reports', title: 'Отчёты', icon: FileBarChart }, { id: 'mandates', title: 'Основания полномочий', icon: ShieldCheck },
];
const sectionLabels: Record<SectionKey, string> = { overview: 'Общие сведения', technical: 'Техническая часть', utilities: 'Услуги и ресурсы', condition: 'Состояние', facade: 'Фасад и территория', finance: 'Финансы', works: 'Работы', documents: 'Документы', relations: 'Связи', history: 'История' };
const sectionIds = Object.keys(sectionLabels) as SectionKey[];
const serviceTypes = new Set(['hop_service_plan', 'hop_business_service']);
const reportTypes = new Set(['hop_house_report', 'hop_service_report']);
const ownerExcludedTypes = new Set(['city', 'district', 'block', 'building', 'geo_building', 'organization']);
function today() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Aqtau', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
function localDay(instant: string, inclusiveEnd = false) {
  const stamp = Date.parse(instant) - (inclusiveEnd ? 1 : 0);
  return Number.isFinite(stamp) ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Aqtau', year: 'numeric', month: '2-digit', day: '2-digit' }).format(stamp) : '';
}
function recordTrail(entity: Entity, state: WorkspaceState) {
  const byId = new Map(state.entities.map(item => [item.id, item]));
  const names: string[] = [], seen = new Set<string>(); let current = entity.parentId ? byId.get(entity.parentId) : undefined;
  while (current && !seen.has(current.id)) { names.unshift(current.name); seen.add(current.id); current = current.parentId ? byId.get(current.parentId) : undefined; }
  return names.join(' / ');
}
function isWorkspaceResponse(value: unknown): value is WorkspaceResponse {
  if (!value || typeof value !== 'object' || !('state' in value) || !('meta' in value)) return false;
  const { state, meta } = value;
  return !!state && typeof state === 'object' && 'revision' in state && Number.isSafeInteger(state.revision)
    && 'entities' in state && Array.isArray(state.entities) && 'types' in state && Array.isArray(state.types)
    && 'works' in state && Array.isArray(state.works) && 'documents' in state && Array.isArray(state.documents)
    && 'relations' in state && Array.isArray(state.relations) && 'tariffs' in state && Array.isArray(state.tariffs)
    && 'ledger' in state && Array.isArray(state.ledger) && 'audit' in state && Array.isArray(state.audit)
    && !!meta && typeof meta === 'object' && 'canWrite' in meta && typeof meta.canWrite === 'boolean';
}
function Identifier({ id }: { id: string }) {
  const [copied, setCopied] = useState(false), [error, setError] = useState('');
  async function copy() { setCopied(false); setError(''); try { await navigator.clipboard.writeText(id); setCopied(true); } catch { setError('Выделите идентификатор и скопируйте его.'); } }
  return <div className="op-identity"><span>ID</span><code>{id}</code><button type="button" aria-label={'Скопировать идентификатор ' + id} onClick={() => void copy()}>{copied ? <Check size={14}/> : <Copy size={14}/>}</button>{copied && <span role="status">Скопировано</span>}{error && <span role="status">{error}</span>}</div>;
}

export default function OrganizationPortal({ state, meta, workspaceId, initialOrganizationId, onSubmit, onCommitted, isContextCurrent, onOpenEntity, onCreateRecord, onEditRecord, onOpenWork, onCreateWork, onCreateOrganization, onOpenAccess, onOpenMyWork, onOpenEvents, onOpenCalendar, onOpenMandate, onOpenDocument, onRefresh, onSelectOrganization, onOpenEngineeringReport, operationsRoute, onOperationsRouteChange, busy = false, error = '' }: OrganizationPortalProps) {
  const transport=useWorkspaceTransport();
  const portalMounted = useRef(true), portalRequests = useRef(new Set<AbortController>());
  useEffect(() => { const requests = portalRequests.current; portalMounted.current = true; return () => { portalMounted.current = false; for (const controller of requests) controller.abort(); requests.clear(); }; }, []);
  const owner = meta.isOwner === true || meta.role === 'owner';
  const organizations = useMemo(() => {
    const entries = new Map((meta.organizationRefs || []).map(item => [item.id, item]));
    state.entities.filter(entity => entity.typeId === 'organization').forEach(entity => entries.set(entity.id, { id: entity.id, name: entity.name }));
    return [...entries.values()];
  }, [state.entities, meta.organizationRefs]);
  const [chosenOrganization, setChosenOrganization] = useState(initialOrganizationId || '');
  const organizationId = owner ? (organizations.some(item => item.id === chosenOrganization) ? chosenOrganization : organizations[0]?.id || '') : meta.organizationId || '';
  const organization = state.entities.find(entity => entity.id === organizationId);
  const organizationName = organizations.find(item => item.id === organizationId)?.name || meta.organizationName || 'Кабинет организации';
  const assignment = state.organizationAssignments?.find(item => item.organizationId === organizationId);
  const { roots, scoped } = useMemo(() => {
    const assignedIds = owner ? assignment?.entityIds || [] : meta.assignedEntityIds || assignment?.entityIds || state.entities.filter(entity => entity.typeId !== 'organization' && (!entity.parentId || !state.entities.some(parent => parent.id === entity.parentId))).map(entity => entity.id);
    const roots = state.entities.filter(entity => assignedIds.includes(entity.id));
    return { roots, scoped: state.entities.filter(entity => roots.some(root => isWithinHouseScope(state, entity.id, root.id))) };
  }, [owner, assignment, meta.assignedEntityIds, state]);
  const scopeIds = new Set(scoped.map(entity => entity.id));
  const services = scoped.filter(entity => serviceTypes.has(entity.typeId));
  const reports = scoped.filter(entity => reportTypes.has(entity.typeId));
  const records = scoped.filter(entity => !roots.some(root => root.id === entity.id));
  const works = state.works.filter(work => scopeIds.has(work.entityId));
  const executionReports = (state.workReports || []).filter(report => scopeIds.has(report.entityId));
  const canPlanService = (entity: Entity) => !!onCreateWork && canEditModule(meta, entity.parentId || entity.id, 'works') && (owner || !entity.createdByOrganizationId || entity.createdByOrganizationId === meta.organizationId);
  const canPlan = !!onCreateWork && scoped.some(entity => canEditModule(meta, entity.id, 'works'));
  const activeAssignment = !!assignment && !assignment.revokedAt && isAccessPeriodActive(assignment.validFrom, assignment.validTo);
  const [tab, setTab] = useState<PortalTab>('workspace'), [search, setSearch] = useState(''), [rootFilter, setRootFilter] = useState('');
  const [localOperationsRoute, setLocalOperationsRoute] = useState<OperationsRoute>({});
  const [previousOperationsRoute, setPreviousOperationsRoute] = useState(operationsRoute);
  if (previousOperationsRoute !== operationsRoute) { setPreviousOperationsRoute(operationsRoute); if (operationsRoute) setTab('workspace'); }
  const [recordType, setRecordType] = useState('');
  const [editingAssignment, setEditingAssignment] = useState(false), [revoking, setRevoking] = useState(false);
  const [createKind, setCreateKind] = useState<'service' | 'report' | 'record' | null>(null);
  const [submitting, setSubmitting] = useState(false), [localError, setLocalError] = useState('');
  const currentRoot = roots.some(root => root.id === rootFilter) ? rootFilter : '';
  const query = search.trim().toLocaleLowerCase('ru');
  const matches = (entity: Entity) => (!currentRoot || isWithinHouseScope(state, entity.id, currentRoot)) && (!query || `${entity.name} ${entity.id} ${entity.description} ${Object.values(entity.data).filter(value => typeof value === 'string').join(' ')}`.toLocaleLowerCase('ru').includes(query));
  const visibleRecords = (tab === 'services' ? services : records).filter(entity => matches(entity) && (!recordType || entity.typeId === recordType));
  const canCreateKind = (kind: 'service' | 'report' | 'record') => state.types.some(type => !ownerExcludedTypes.has(type.id) && (kind === 'service' ? serviceTypes.has(type.id) : kind === 'report' ? reportTypes.has(type.id) : true) && scoped.some(entity => canCreateRecord(meta, entity.id, type.id)));
  const availableCreation = canCreateKind(tab === 'services' ? 'service' : tab === 'reports' ? 'report' : 'record');
  const locked = busy || submitting;
  const effectiveWorkspaceId = workspaceId || meta.workspaceId;

  function chooseOrganization(id: string) { setChosenOrganization(id); setSearch(''); setRootFilter(''); setRecordType(''); setTab('workspace'); setLocalError(''); onSelectOrganization?.(id); }
  async function saveAssignment(input: Extract<Mutation, { action: 'organization.assign' }>) {
    if (!portalMounted.current || isContextCurrent?.() === false) return;
    const controller = new AbortController(); portalRequests.current.add(controller);
    const current = () => portalMounted.current && !controller.signal.aborted && isContextCurrent?.() !== false;
    setSubmitting(true); setLocalError('');
    try {
      if (!isHouseOperationsSchemaComplete(state.types)) {
        const response = await transport.fetch('/api/house/schema', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(effectiveWorkspaceId ? { 'X-Qala-Workspace': effectiveWorkspaceId } : {}) }, signal: controller.signal, body: JSON.stringify({ catalogVersion: HOUSE_OPERATIONS_CATALOG_VERSION, expectedRevision: state.revision }) });
        if (!current()) return;
        const result: unknown = await response.json().catch(() => null);
        if (!current()) return;
        if (!response.ok) {
          let message = result && typeof result === 'object' && 'error' in result && typeof result.error === 'string' ? result.error : 'Не удалось подключить формы записей.';
          if (response.status === 409) {
            try {
              const refresh = await transport.fetch('/api/workspace', { headers: effectiveWorkspaceId ? { 'X-Qala-Workspace': effectiveWorkspaceId } : {}, cache: 'no-store', signal: controller.signal });
              if (!current()) return;
              const latest: unknown = await refresh.json();
              if (!current()) return;
              if (refresh.ok && isWorkspaceResponse(latest)) { if (onCommitted(latest) === false || !current()) return; message += ' Сведения обновлены. Закройте форму назначения и откройте её снова.'; }
            } catch { /* Keep the original conflict; never repeat the write automatically. */ }
          }
          throw new Error(message);
        }
        if (!isWorkspaceResponse(result)) throw new Error('Сервер вернул неполные сведения. Обновите пространство перед повторным сохранением.');
        if (!current() || onCommitted(result) === false || !current()) return;
      }
      if (!current()) return;
      const saved = await onSubmit(input);
      if (!current()) return;
      if (saved) setEditingAssignment(false); else setLocalError('Назначение не сохранено. Проверьте сообщение об ошибке и повторно откройте форму.');
    } catch (cause) { if (current()) setLocalError(cause instanceof Error ? cause.message : 'Не удалось сохранить назначение.'); }
    finally { portalRequests.current.delete(controller); if (current()) setSubmitting(false); }
  }
  async function revokeAssignment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!portalMounted.current || isContextCurrent?.() === false || !assignment) return;
    const controller = new AbortController(); portalRequests.current.add(controller);
    const current = () => portalMounted.current && !controller.signal.aborted && isContextCurrent?.() !== false;
    const reason = String(new FormData(event.currentTarget).get('reason') || '').trim();
    if (!reason) { portalRequests.current.delete(controller); return; }
    setSubmitting(true); setLocalError('');
    try { const saved = await onSubmit({ action: 'organization.revoke', id: assignment.id, version: assignment.version, reason }); if (!current()) return; if (saved) setRevoking(false); else setLocalError('Не удалось отозвать назначение. Обновите сведения и повторите.'); }
    catch (cause) { if (current()) setLocalError(cause instanceof Error ? cause.message : 'Не удалось отозвать назначение.'); }
    finally { portalRequests.current.delete(controller); if (current()) setSubmitting(false); }
  }

  function recordCard(entity: Entity) {
    const trail = recordTrail(entity, state), definition = state.types.find(type => type.id === entity.typeId);
    return <article key={entity.id} className="op-record-card"><div className="op-card-heading"><span className="op-card-icon"><EntityIcon type={entity.typeId} size={22}/></span><span>{definition?.label || entity.typeId}</span><Status status={entity.status}/></div><button className="op-record-title" onClick={() => onOpenEntity(entity.id)}>{entity.name}</button>{trail && <p className="op-record-trail" title={trail}>{trail}</p>}{entity.description && <p className="op-description">{entity.description}</p>}{serviceTypes.has(entity.typeId) && <dl className="op-service-facts">{[['frequency', 'Периодичность'], ['serviceWindow', 'Условия'], ['nextService', 'Следующее обслуживание']].map(([key, label]) => entity.data[key] !== null && entity.data[key] !== undefined && entity.data[key] !== '' ? <div key={key}><dt>{label}</dt><dd>{key === 'nextService' ? date(String(entity.data[key])) : String(entity.data[key])}</dd></div> : null)}</dl>}{serviceTypes.has(entity.typeId) && <div className="op-service-progress"><span>{works.filter(work=>work.serviceId===entity.id&&work.status!=='completed').length} открытых заданий</span><span>{works.filter(work=>work.serviceId===entity.id&&work.status==='completed').length} принято</span></div>}<RecordIdentity id={entity.id} workspaceId={effectiveWorkspaceId} version={entity.version} subtree link/><div className="op-card-actions">{serviceTypes.has(entity.typeId) && canPlanService(entity) && <button className="button primary small" disabled={locked} onClick={()=>onCreateWork?.(entity.id)}><Plus size={14}/>Запланировать выполнение</button>}<button className="button secondary small" onClick={() => onOpenEntity(entity.id)}>Открыть запись</button>{canEditRecord(meta, entity) && <button className="button secondary small" disabled={locked} onClick={() => onEditRecord(entity)}><Pencil size={14}/>Изменить</button>}</div></article>;
  }

  if (!owner && !organizationId) return <section className="panel"><Empty title="Организация не назначена" text="Владелец пространства связывает сотрудника с организацией и её объектами в разделе «Доступ». Ваши текущие объекты доступны в общем реестре."/></section>;
  if (!organizations.length && owner) return <section className="panel"><Empty title="Создайте организацию" text="Укажите управляющую организацию, сервисную компанию или юридическое лицо. Затем закрепите объекты и пригласите сотрудников." action={onCreateOrganization && <button className="button primary" onClick={onCreateOrganization}><Plus size={16}/>Создать организацию</button>}/></section>;

  return <div className="organization-portal">
    <HousingLegalHelp/>
    <section className="panel op-header"><div className="op-header-title"><span className="op-brand-icon"><Building2 size={28}/></span><div><p className="op-eyebrow">Кабинет организации</p><h2>{organizationName}</h2>{organization?.description && <p>{organization.description}</p>}</div></div><div className="op-header-actions">{onOpenCalendar && <button type="button" className="button secondary" onClick={() => onOpenCalendar(organizationId)}><CalendarDays size={16}/>Календарь и планы</button>}{owner && <Field label="Организация"><select aria-label="Выбор организации" value={organizationId} onChange={event => chooseOrganization(event.target.value)}>{organizations.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></Field>}{owner && onCreateOrganization && <button className="button secondary" disabled={locked} onClick={onCreateOrganization}><Plus size={16}/>Создать организацию</button>}{organization && <button className="button secondary" onClick={() => onOpenEntity(organization.id)}><FileText size={16}/>Паспорт организации</button>}</div><Identifier id={organizationId}/></section>
    {owner && <OrganizationSetupPanel state={state} meta={meta} organizationId={organizationId} workspaceId={effectiveWorkspaceId} onCreateOrganization={onCreateOrganization} onEditAssignment={()=>{setLocalError('');setEditingAssignment(true)}} onOpenAccess={onOpenAccess} onOpenOrganization={onOpenEntity} busy={locked}/>}
    {onOpenMyWork && <div className="op-workday-entry"><div><strong>Личные задания и проверки</strong><p>Назначения, замечания и сроки по вашим объектам.</p></div><button className="button primary" type="button" onClick={onOpenMyWork}><ClipboardList size={18}/>Моя работа</button></div>}
    {!owner && <section className="op-assignment-bar"><div><ShieldCheck size={20}/><div><strong>{activeAssignment ? 'Область ответственности закреплена' : assignment?.revokedAt ? 'Назначение отозвано' : assignment ? 'Назначение вне периода действия' : 'Доступ по личному назначению'}</strong><p>{assignment ? `${date(localDay(assignment.validFrom))} — ${assignment.validTo ? date(localDay(assignment.validTo, true)) : 'без конечной даты'} · ${assignment.modules.map(module => sectionLabels[module]).join(', ')}` : 'Доступные объекты определяются вашими полномочиями.'}</p></div></div></section>}
    {assignment?.source && <details className="op-source"><summary>Основание назначения</summary><p>{assignment.source}</p>{owner && !assignment.revokedAt && <button className="button secondary small" disabled={locked} onClick={() => { setLocalError(''); setRevoking(true); }}><X size={14}/>Отозвать назначение</button>}</details>}
    {(localError || error) && !editingAssignment && !revoking && <p className="op-error" role="alert">{localError || error}</p>}
    {tab !== 'workspace' && <div className="op-metrics"><article><Building2 size={19}/><strong>{roots.length}</strong><span>Закреплённых объектов</span></article><article><Wrench size={19}/><strong>{services.length}</strong><span>Карточек услуг</span></article><article><ClipboardList size={19}/><strong>{works.filter(work => work.status !== 'completed').length}</strong><span>Открытых заданий</span></article><article><FileBarChart size={19}/><strong>{executionReports.filter(report=>report.status==='submitted').length}</strong><span>Отчётов на проверке</span></article></div>}
    <nav className="op-tabs" aria-label="Разделы кабинета организации">{tabs.map(({ id, title, icon: Icon }) => <button key={id} aria-current={tab === id ? 'page' : undefined} className={tab === id ? 'active' : ''} onClick={() => { setTab(id); setSearch(''); setRecordType(''); }}><Icon size={18}/>{title}</button>)}</nav>
    {tab === 'workspace' && <OperationsWorkspacePanel key={JSON.stringify([effectiveWorkspaceId, meta.membershipId, meta.membershipVersion, organizationId])} state={state} meta={meta} organizationId={organizationId} route={operationsRoute || localOperationsRoute} onRouteChange={onOperationsRouteChange || setLocalOperationsRoute} isContextCurrent={isContextCurrent || (() => portalMounted.current)} onOpenEntity={onOpenEntity} onOpenEvents={onOpenEvents || onOpenMyWork} onRefresh={onRefresh}/>}
    {tab !== 'workspace' && tab !== 'reports' && tab !== 'mandates' && <section className="op-toolbar"><label className="op-search"><Search size={18}/><input aria-label="Поиск в кабинете организации" value={search} onChange={event => setSearch(event.target.value)} placeholder={tab === 'works' ? 'Название, объект или ID работы' : 'Название, описание или ID записи'}/></label>{roots.length > 1 && <select aria-label="Фильтр по закреплённому объекту" value={currentRoot} onChange={event => setRootFilter(event.target.value)}><option value="">Все закреплённые объекты</option>{roots.map(root => <option value={root.id} key={root.id}>{root.name}</option>)}</select>}{(tab === 'records' || tab === 'services') && <><select aria-label="Вид записи" value={recordType} onChange={event => setRecordType(event.target.value)}><option value="">Все виды записей</option>{[...new Set((tab === 'services' ? services : records).map(entity => entity.typeId))].map(id => <option key={id} value={id}>{state.types.find(type => type.id === id)?.label || id}</option>)}</select>{availableCreation && <button className="button primary" disabled={locked} onClick={() => setCreateKind(tab === 'services' ? 'service' : 'record')}><Plus size={16}/>{tab === 'services' ? 'Добавить услугу' : 'Добавить запись'}</button>}</>}</section>}
    {tab === 'mandates' && <MandatesPanel key={organizationId} state={state} meta={meta} organizationId={organizationId} onSubmit={onSubmit} onOpenEntity={onOpenEntity} onOpenDocument={onOpenDocument} onRefresh={onRefresh} onRecordOpened={onOpenMandate} busy={locked} error={error} compact/>}
    {tab === 'objects' && (roots.filter(matches).length ? <div className="op-root-grid">{roots.filter(matches).map(root => { const count = scoped.filter(entity => entity.id !== root.id && isWithinHouseScope(state, entity.id, root.id)).length; return <article className="panel op-root-card" key={root.id}><div className="op-card-heading"><span className="op-card-icon"><EntityIcon type={root.typeId} size={24}/></span><Status status={root.status}/></div><h3>{root.name}</h3>{root.address && <p>{root.address}</p>}<p className="op-record-count">{plural(count, ['вложенная запись', 'вложенные записи', 'вложенных записей'])}</p><RecordIdentity id={root.id} workspaceId={effectiveWorkspaceId} version={root.version} subtree link/><div className="op-card-actions"><button className="button primary" onClick={() => onOpenEntity(root.id)}>Открыть паспорт</button><button className="button secondary" onClick={() => { setRootFilter(root.id); setTab('records'); setSearch(''); setRecordType(''); }}>Записи объекта</button></div></article>; })}</div> : <section className="panel"><Empty title={query ? 'Объекты не найдены' : 'Объекты ещё не закреплены'} text={query ? 'Попробуйте другое название или идентификатор.' : owner ? 'Создайте назначение: выберите объекты, разделы и основание ответственности.' : 'После назначения владельцем здесь появятся ваши дома, помещения и оборудование.'} action={owner && !query && <button className="button primary" onClick={() => setEditingAssignment(true)}><Plus size={16}/>Закрепить объекты</button>}/></section>)}
    {(tab === 'records' || tab === 'services') && (visibleRecords.length ? <div className="op-record-grid">{visibleRecords.map(recordCard)}</div> : <section className="panel"><Empty title={query || recordType ? 'Записи не найдены' : tab === 'services' ? 'Услуги ещё не добавлены' : 'Вложенных записей пока нет'} text={query || recordType ? 'Измените поиск или выбранный вид записи.' : tab === 'services' ? 'Укажите название услуги, состав, периодичность и условия выполнения для нужного объекта.' : 'Добавьте раздел, оборудование, договор или другую карточку внутри закреплённого объекта.'} action={availableCreation && <button className="button primary" disabled={locked} onClick={() => setCreateKind(tab === 'services' ? 'service' : 'record')}><Plus size={16}/>{tab === 'services' ? 'Добавить услугу' : 'Добавить запись'}</button>}/></section>)}
    {tab === 'works' && <WorkQueue state={state} works={works.filter(work=>(!currentRoot||isWithinHouseScope(state,work.entityId,currentRoot))&&(!query||[work.title,work.id,state.entities.find(entity=>entity.id===work.entityId)?.name,work.serviceId&&state.entities.find(entity=>entity.id===work.serviceId)?.name].join(' ').toLocaleLowerCase('ru').includes(query)))} workspaceId={effectiveWorkspaceId} onOpenWork={onOpenWork} onCreateWork={canPlan?()=>onCreateWork?.(currentRoot||roots[0]?.id):undefined} busy={locked} showSearch={false}/>}
    {tab === 'reports' && <>
      {roots.length > 0 && onOpenEngineeringReport && <button className="button secondary" onClick={() => onOpenEngineeringReport(roots.map(root => root.id))}><FileBarChart size={16}/>Инженерный отчёт по объектам организации</button>}
      <OrganizationReports state={state} meta={meta} roots={roots} reports={reports} workspaceId={effectiveWorkspaceId} onOpenEntity={onOpenEntity} onOpenWork={onOpenWork} onCreate={rootId => { setRootFilter(rootId); setCreateKind('report'); }} canCreate={availableCreation} renderCard={recordCard} initialRootId={currentRoot} busy={locked}/>
    </>}
    {editingAssignment && owner && <Modal title={assignment ? 'Область ответственности организации' : 'Закрепить объекты'} wide onClose={() => { if (!locked) { setEditingAssignment(false); setLocalError(''); } }}><AssignmentForm state={state} organizationId={organizationId} assignment={assignment} busy={locked} onSubmit={saveAssignment}/>{(localError || error) && <p className="op-error" role="alert">{localError || error}</p>}</Modal>}
    {revoking && owner && assignment && <Modal title="Отозвать назначение организации" onClose={() => { if (!locked) { setRevoking(false); setLocalError(''); } }}><form className="editor-form" onSubmit={event => void revokeAssignment(event)}><fieldset disabled={locked} className="op-form-fields"><p className="op-form-note">Сотрудники организации потеряют доступ по этому назначению. Сохранённые карточки, документы и история останутся в пространстве.</p><Field label="Причина отзыва *"><textarea name="reason" required maxLength={1000} rows={3}/></Field><button type="submit" className="button primary" disabled={locked}>{locked ? <LoaderCircle size={16} className="spin"/> : <X size={16}/>}Отозвать назначение</button></fieldset>{(localError || error) && <p className="op-error" role="alert">{localError || error}</p>}</form></Modal>}
    {createKind && <Modal title={createKind === 'service' ? 'Добавить услугу' : createKind === 'report' ? 'Добавить отчёт' : 'Добавить запись'} onClose={() => setCreateKind(null)}><CreateRecordPicker state={state} meta={meta} scoped={scoped} roots={roots} kind={createKind} initialRootId={currentRoot} onCreate={request => { setCreateKind(null); onCreateRecord(request); }}/></Modal>}
  </div>;
}

function AssignmentForm({ state, organizationId, assignment, busy, onSubmit }: { state: WorkspaceState; organizationId: string; assignment?: OrganizationAssignment; busy: boolean; onSubmit: (input: Extract<Mutation, { action: 'organization.assign' }>) => Promise<void> }) {
  const [baseline] = useState(assignment);
  const [selected, setSelected] = useState(baseline?.entityIds || []), [modules, setModules] = useState<SectionKey[]>(baseline?.modules || [...sectionIds]);
  const [search, setSearch] = useState(''), [from, setFrom] = useState(baseline ? localDay(baseline.validFrom) : today()), [until, setUntil] = useState(baseline?.validTo ? localDay(baseline.validTo, true) : '');
  const [source, setSource] = useState(baseline?.source || '');
  const options = state.entities.filter(entity => !['city', 'district', 'block', 'organization'].includes(entity.typeId));
  const query = search.trim().toLocaleLowerCase('ru');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validFrom = baseline && from === localDay(baseline.validFrom) ? baseline.validFrom : new Date(from + 'T00:00:00+05:00').toISOString();
    const validTo = baseline?.validTo && until === localDay(baseline.validTo, true) ? baseline.validTo : until ? new Date(Date.parse(until + 'T00:00:00+05:00') + 86_400_000).toISOString() : null;
    await onSubmit({ action: 'organization.assign', version: baseline?.version || 0, assignment: { organizationId, entityIds: selected, modules, validFrom, validTo, source: source.trim() } });
  }
  return <form className="editor-form" onSubmit={event => void submit(event)}><fieldset disabled={busy} className="op-form-fields"><p className="op-form-note">Область организации ограничивает полномочия её сотрудников. Для входа каждому сотруднику создаётся приглашение с собственной ролью.</p><Field label="Найти дом, помещение или оборудование"><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Название, адрес или ID"/></Field><div className="op-assignment-picker">{options.filter(entity => !query || `${entity.name} ${entity.address} ${entity.id}`.toLocaleLowerCase('ru').includes(query)).map(entity => <label key={entity.id}><input type="checkbox" checked={selected.includes(entity.id)} onChange={() => setSelected(ids => ids.includes(entity.id) ? ids.filter(id => id !== entity.id) : [...ids, entity.id])}/><span><strong>{entity.name}</strong><small>{state.types.find(type => type.id === entity.typeId)?.label || entity.typeId}{entity.address ? ' · ' + entity.address : ''}</small></span></label>)}</div><p className="op-form-note">Выбрано: {selected.length}. Дочерние записи входят в область выбранного объекта.</p><fieldset className="form-section"><legend>Разделы организации</legend><div className="op-module-picker">{sectionIds.map(section => <label key={section}><input type="checkbox" disabled={section === 'overview'} checked={modules.includes(section)} onChange={() => setModules(values => values.includes(section) ? values.filter(value => value !== section) : [...values, section])}/>{sectionLabels[section]}</label>)}</div></fieldset><div className="form-grid"><Field label="Действует с *"><input type="date" required value={from} onChange={event => setFrom(event.target.value)}/></Field><Field label="Действует по" hint="Включительно, по времени Актау. Необязательно."><input type="date" min={from} value={until} onChange={event => setUntil(event.target.value)}/></Field></div><Field label="Основание назначения *"><textarea required maxLength={1000} rows={3} value={source} onChange={event => setSource(event.target.value)} placeholder="Договор, решение или иной документ о закреплении объектов"/></Field><button type="submit" className="button primary" disabled={busy || !selected.length || !modules.length}>{busy ? <LoaderCircle size={16} className="spin"/> : <Check size={16}/>}Сохранить назначение</button></fieldset></form>;
}

function CreateRecordPicker({ state, meta, scoped, roots, kind, initialRootId, onCreate }: { state: WorkspaceState; meta: WorkspaceMeta; scoped: Entity[]; roots: Entity[]; kind: 'service' | 'report' | 'record'; initialRootId: string; onCreate: (request: OrganizationCreateRecordRequest) => void }) {
  const typeOptions = state.types.filter(type => !ownerExcludedTypes.has(type.id) && (kind === 'service' ? serviceTypes.has(type.id) : kind === 'report' ? reportTypes.has(type.id) : true) && scoped.some(parent => canCreateRecord(meta, parent.id, type.id)));
  const [chosenType, setChosenType] = useState(kind === 'service' ? 'hop_service_plan' : kind === 'report' ? 'hop_service_report' : 'hop_record_group');
  const typeId = typeOptions.some(type => type.id === chosenType) ? chosenType : typeOptions[0]?.id || '';
  const parents = scoped.filter(parent => typeId === 'hop_estimate_line' && parent.typeId !== 'hop_estimate' ? false : canCreateRecord(meta, parent.id, typeId));
  const [chosenParent, setChosenParent] = useState(initialRootId || roots[0]?.id || '');
  const [templateId, setTemplateId] = useState('');
  const parentId = parents.some(parent => parent.id === chosenParent) ? chosenParent : parents[0]?.id || '';
  return <form className="editor-form" onSubmit={event => { event.preventDefault(); if (typeId && parentId) { const template = typeId === 'hop_service_plan' ? serviceRecordTemplates.find(item => item.id === templateId) : undefined; onCreate({ typeId, parentId, ...(template ? { initialName: template.title, initialData: template.initialData } : {}) }); } }}>{typeOptions.length ? <><Field label="Вид записи *"><select required value={typeId} onChange={event => setChosenType(event.target.value)}>{typeOptions.map(type => <option value={type.id} key={type.id}>{type.label}</option>)}</select></Field><Field label="Внутри какого объекта *"><select required value={parentId} onChange={event => setChosenParent(event.target.value)}>{parents.map(parent => <option value={parent.id} key={parent.id}>{parent.name}{parent.parentId && scoped.some(entity => entity.id === parent.parentId) ? ' · ' + scoped.find(entity => entity.id === parent.parentId)?.name : ''}</option>)}</select></Field>{typeId === 'hop_service_plan' && <Field label="Название услуги"><select value={templateId} onChange={event => setTemplateId(event.target.value)}><option value="">Своя услуга — заполнить с нуля</option>{[...new Set(serviceRecordTemplates.map(item => item.category))].map(category => <optgroup key={category} label={category}>{serviceRecordTemplates.filter(item => item.category === category).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</optgroup>)}</select><small>Название можно изменить. Состав, стоимость и условия вы укажете в карточке.</small></Field>}<p className="op-form-note">Следующий шаг — заполнить карточку. После сохранения она получит ID и появится в паспорте выбранного объекта.</p><button type="submit" className="button primary" disabled={!parentId}><Plus size={16}/>Заполнить карточку</button></> : <p className="op-form-note">Для этого вида записей пока нет доступной формы или полномочий. Владелец может уточнить назначение организации и разделы сотрудника.</p>}</form>;
}

function OrganizationReports({ state, meta, roots, reports, workspaceId, onOpenEntity, onCreate, canCreate, renderCard, initialRootId, busy, onOpenWork }: { state: WorkspaceState; meta: WorkspaceMeta; roots: Entity[]; reports: Entity[]; workspaceId?: string; onOpenEntity: (id: string) => void; onOpenWork: (id: string) => void; onCreate: (rootId: string) => void; canCreate: boolean; renderCard: (entity: Entity) => ReactNode; initialRootId: string; busy: boolean }) {
  const [selectedRoot, setSelectedRoot] = useState(initialRootId || roots[0]?.id || '');
  const rootId = roots.some(root => root.id === selectedRoot) ? selectedRoot : roots[0]?.id || '';
  const [to, setTo] = useState(today()), [from, setFrom] = useState(() => today().slice(0, 7) + '-01');
  const rangeValid = !!from && !!to && from <= to;
  const report = useMemo(() => { if (!rootId || !rangeValid) return null; try { return buildRootReport(state, { rootId, workspaceId: workspaceId || '', from, to, permissions: meta.permissions, isOwner: meta.isOwner === true || meta.role === 'owner', organizationRefs: meta.organizationRefs, trainingReportRecordIds: meta.trainingReportRecordIds }); } catch { return null; } }, [state, meta, rootId, workspaceId, from, to, rangeValid]);
  const transport=useWorkspaceTransport();
  const exportUrl = (format: 'json' | 'csv') => transport.url('/api/reports?' + new URLSearchParams({ rootId, from, to, format, ...(workspaceId ? { workspaceId } : {}) }));
  const selectedReports = reports.filter(entity => report?.reportRecords.some(record => record.id === entity.id));
  const executionReports = (state.workReports || []).filter(item => report?.executionReports.some(record => record.id === item.id));
  return <div className="op-report-space"><section className="panel op-report-summary"><div className="op-report-heading"><div><h3>Сводка по объекту</h3><p>Услуги, работы и финансовые записи за выбранный период.</p></div>{canCreate && <button className="button primary" disabled={busy} onClick={() => onCreate(rootId)}><Plus size={16}/>Добавить сводный отчёт</button>}</div>{roots.length ? <><div className="op-report-filters"><Field label="Объект"><select value={rootId} onChange={event => setSelectedRoot(event.target.value)}>{roots.map(root => <option value={root.id} key={root.id}>{root.name}</option>)}</select></Field><Field label="Период с"><input type="date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)}/></Field><Field label="Период по"><input type="date" value={to} min={from || undefined} onChange={event => setTo(event.target.value)}/></Field></div>{!rangeValid && <p className="op-error" role="alert">Укажите обе даты. Начало периода должно быть не позже окончания.</p>}{report && <><div className="op-report-numbers"><div><strong>{report.summary.services}</strong><span>Услуг в реестре</span></div><div><strong>{report.summary.dueInPeriod}</strong><span>Работ со сроком в периоде</span></div><div><strong>{report.summary.completedInPeriod}</strong><span>Принято за период</span></div><div><strong>{report.summary.documents}</strong><span>Документов добавлено</span></div></div><p className="op-form-note">Статусы работ — текущие. Открытых работ со сроком до окончания периода: {report.summary.overdueAtEnd}.</p>{report.finance ? <><h4>Движение средств</h4>{report.financialAccess === 'partial' && <p className="op-form-note">Сводка содержит доступную вам часть финансовых записей.</p>}<div className="op-report-table"><table><thead><tr><th>Фонд</th><th>Поступления</th><th>Расходы</th><th>Остаток</th><th>Обязательства</th></tr></thead><tbody>{(['current', 'savings'] as const).map(fund => { const values = report.finance![fund]; return <tr key={fund}><th>{fund === 'current' ? 'Текущий' : 'Накопительный'}</th><td>{values.entryCount ? money(values.income) : '—'}</td><td>{values.entryCount ? money(values.expenses) : '—'}</td><td>{values.closingBalance === null ? '—' : money(values.closingBalance)}</td><td>{values.commitmentsRemaining === null ? '—' : money(values.commitmentsRemaining)}</td></tr>; })}</tbody></table></div><p className="op-form-note">Остаток рассчитывается при наличии входящего остатка и внесённых операций.</p></> : <p className="op-form-note">Финансовый раздел недоступен в ваших полномочиях.</p>}<div className="op-report-downloads"><a className="button secondary" href={exportUrl('csv')} download><Download size={16}/>Скачать CSV</a><a className="button secondary" href={exportUrl('json')} download><Download size={16}/>Скачать JSON</a><button className="button secondary" onClick={() => onOpenEntity(rootId)}>Открыть паспорт объекта</button></div></>}{rangeValid && !report && <p className="op-form-note">Не удалось сформировать сводку. Проверьте выбранный объект и период.</p>}</> : <p className="op-form-note">Для сводки требуется закреплённый объект.</p>}</section><ExecutionReports state={state} reports={executionReports} workspaceId={workspaceId} onOpenWork={onOpenWork}/><section><div className="op-report-heading"><div><h3>Сводные отчёты и карточки</h3><p>Карточки отчётов за выбранный период и записи, в которых период ещё не заполнен.</p></div></div>{selectedReports.length ? <div className="op-record-grid">{selectedReports.map(renderCard)}</div> : <section className="panel"><Empty title="Отчёты ещё не добавлены" text="Создайте отчёт об обслуживании или отчёт дома, укажите период и приложите документы в его паспорте."/></section>}</section></div>;
}
