'use client';
import { useWorkspaceTransport } from './WorkspaceContext';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { LoaderCircle, RefreshCw, Save } from 'lucide-react';
import type { AktauBuilding } from '@/lib/aktau-types';
import type { Entity, EntityStatus, FieldDefinition, FieldValue, ObjectTypeDefinition, SectionKey, Visibility, WorkspaceMeta, WorkspaceResponse, WorkspaceState } from '@/lib/contracts';
import { canCreateRecord, canEditRecord } from '@/lib/record-tree';
import { isAccountingComputedField, isAccountingDetailField, ODN_TYPE, CHARGE_PERIOD_TYPE } from '@/lib/training-utility-accounting';
import { houseOperationTypes } from '@/lib/house-operations-catalog';
import { filterHouseRecordData, getHouseRecordParents, houseRecordBaseType, HouseRecordWorkspaceError, prepareHouseRecordWorkspace, resolveHouseRecordHouseId, submitHouseRecordMutation } from '@/lib/house-passport-workspace';
import { canEditModule, canReadModule } from './OperationsPanel';
import { Field, Modal, statusLabel } from './ui-helpers';
import { IncomingPaymentsInput, PremisePaymentsInput } from './AccountingFieldInput';

export interface HouseRecordEditorProps {
  state: WorkspaceState;
  meta: WorkspaceMeta;
  workspaceId?: string;
  building?: AktauBuilding;
  houseId?: string;
  record?: Entity;
  typeId: string;
  initialName?: string;
  initialData?: Record<string, FieldValue>;
  preferredParentId?: string;
  onCommitted: (response: WorkspaceResponse) => void;
  onClose: () => void;
}

const sectionNames: Record<SectionKey, string> = {
  overview: 'Общие сведения', technical: 'Технические характеристики', utilities: 'Обслуживание и ресурсы',
  condition: 'Состояние и осмотры', facade: 'Фасад', finance: 'Стоимость и средства', works: 'Работы и сроки',
  documents: 'Документы и основания', relations: 'Связанные объекты', history: 'История',
};
const inputStyle: CSSProperties = { fontSize: 16, minHeight: 44, width: '100%' };
const gridStyle: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,260px),1fr))', gap: 18 };
const sectionStyle: CSSProperties = { border: '1px solid #dce6e1', borderRadius: 10, overflow: 'hidden', marginTop: 14 };
const metadataKeys = ['name', 'description', 'address', 'source', 'status', 'visibility'] as const;
type MetadataKey = typeof metadataKeys[number];
type Metadata = Pick<Entity, MetadataKey>;
type EditConflict = { kind: 'data'; key: string; label: string; serverValue: FieldValue } | { kind: 'metadata'; key: MetadataKey; label: string; serverValue: Metadata[MetadataKey] };
const metadataLabels: Record<MetadataKey, string> = { name: 'Название', description: 'Описание', address: 'Расположение или адрес', source: 'Документ или основание', status: 'Статус', visibility: 'Кто видит запись' };
const isFilled = (value: FieldValue | undefined) => value !== null && value !== undefined && value !== '';
const reviewValue = (value: FieldValue | undefined) => value === null || value === undefined || value === '' ? 'Не заполнено' : typeof value === 'boolean' ? value ? 'Да' : 'Нет' : String(value);
function isWorkspaceResponse(value: unknown): value is WorkspaceResponse {
  if (!value || typeof value !== 'object' || !('state' in value) || !('meta' in value)) return false;
  const { state, meta } = value;
  return !!state && typeof state === 'object' && 'revision' in state && Number.isSafeInteger(state.revision)
    && 'entities' in state && Array.isArray(state.entities) && 'types' in state && Array.isArray(state.types)
    && !!meta && typeof meta === 'object' && 'canWrite' in meta && typeof meta.canWrite === 'boolean';
}

function referenceOptions(field: string, state: WorkspaceState, parentId: string | undefined, data: Record<string,FieldValue>) {
  const byId = new Map(state.entities.map(entity => [entity.id,entity]));
  function within(id: string) {
    for (let current = byId.get(id); current; current = current.parentId ? byId.get(current.parentId) : undefined) {
      if (current.id === parentId) return true;
    }
    return false;
  }
  if (field === 'meterId') return state.entities.filter(entity => entity.typeId === 'meter' && within(entity.id)).map(entity => ({id:entity.id,label:entity.name}));
  if (field === 'tariffId') return state.tariffs.filter(rate => rate.entityId === parentId).map(rate => ({id:rate.id,label:rate.service + ' · ' + rate.rate + ' ₸ / ' + rate.unit + ' · ' + rate.validFrom + ' – ' + (rate.validTo ?? 'действует')}));
  if (field === 'readingStartId' || field === 'readingEndId') return (state.readings || []).filter(reading => !reading.voidedAt && reading.meterId === data.meterId && within(reading.meterId))
    .sort((a,b)=>a.date.localeCompare(b.date)).map(reading => ({id:reading.id,label:reading.date + ' · ' + reading.value}));
  return undefined;
}
function FieldInput({ field, value, disabled, onChange, options }: { field: FieldDefinition; value: FieldValue | undefined; disabled: boolean; onChange: (value: FieldValue) => void; options?: Array<{id:string;label:string}> }) {
  const common = { disabled, required: !!field.required, style: inputStyle, name: field.key };
  if (options) return <select {...common} value={typeof value === 'string' ? value : ''} onChange={event=>onChange(event.target.value || null)}><option value="">Выберите запись</option>{typeof value === 'string' && value && !options.some(item => item.id === value) && <option value={value}>Ранее связанная запись</option>}{options.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select>;
  if (field.type === 'boolean') return <select {...common} value={value === true ? 'true' : value === false ? 'false' : ''} onChange={event => onChange(event.target.value === '' ? null : event.target.value === 'true')}><option value="">Не указано</option><option value="true">Да</option><option value="false">Нет</option></select>;
  if (field.type === 'select') return <select {...common} value={value === null || value === undefined ? '' : String(value)} onChange={event => onChange(event.target.value || null)}><option value="">Не указано</option>{(field.options || []).map(option => <option key={option} value={option}>{option}</option>)}</select>;
  if (field.type === 'number') return <input {...common} type="number" step="any" min={-1e12} max={1e12} inputMode="decimal" value={value === null || value === undefined ? '' : String(value)} onChange={event => onChange(event.target.value === '' ? null : Number(event.target.value))}/>;
  if (field.type === 'date') return <input {...common} type="date" value={typeof value === 'string' ? value : ''} onChange={event => onChange(event.target.value || null)}/>;
  const multiline = /description|note|composition|defect|condition|procedure|boundary|maintenance|basis|refs|scope|decision|evidence|elements|restriction|issue/i.test(field.key);
  return multiline ? <textarea {...common} rows={3} maxLength={4000} value={value === null || value === undefined ? '' : String(value)} onChange={event => onChange(event.target.value || null)}/> : <input {...common} type="text" maxLength={4000} value={value === null || value === undefined ? '' : String(value)} onChange={event => onChange(event.target.value || null)}/>;
}

export default function HouseRecordEditor({ state, meta, workspaceId, building, houseId, record, typeId, initialName, initialData, preferredParentId, onCommitted, onClose }: HouseRecordEditorProps) {
  const transport=useWorkspaceTransport();
  const actualTypeId = record?.typeId || typeId;
  const houseMode = ['building', 'geo_building'].includes(actualTypeId);
  const firstType = !record && houseMode ? state.types.find(type => type.id === 'geo_building') || houseRecordBaseType : state.types.find(type => type.id === actualTypeId) || houseOperationTypes.find(type => type.id === actualTypeId);
  const [working, setWorking] = useState<WorkspaceResponse>({ state, meta });
  const [incoming, setIncoming] = useState({ state, meta });
  if (incoming.state !== state || incoming.meta !== meta) {
    setIncoming({ state, meta });
    setWorking({ state, meta });
  }
  const workingRef = useRef(working);
  const [data, setData] = useState<Record<string, FieldValue>>(() => filterHouseRecordData(record?.data || (actualTypeId === ODN_TYPE ? {meteredCalculation:true,...initialData} : initialData), record ? firstType : houseMode ? houseRecordBaseType : houseOperationTypes.find(type => type.id === actualTypeId) || firstType));
  const [fields, setFields] = useState<Metadata>(() => ({ name: record?.name || initialName || (houseMode ? building?.name || building?.address || '' : ''), description: record?.description || '', address: record?.address || (houseMode ? building?.address || '' : ''), source: record?.source || '', status: record?.status || (houseMode ? 'attention' : 'active'), visibility: record?.visibility || 'staff' }));
  // A background workspace response never advances the version of this draft.
  const [baseline, setBaseline] = useState(record);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [refreshNotice, setRefreshNotice] = useState('');
  const [conflicts, setConflicts] = useState<EditConflict[]>([]);
  const dirtyData = useRef(new Set<string>());
  const dirtyMetadata = useRef(new Set<MetadataKey>());
  const initialHouse = resolveHouseRecordHouseId(state, houseId, building);
  const [parentId, setParentId] = useState(() => preferredParentId !== initialHouse && getHouseRecordParents(state, initialHouse, actualTypeId).some(item => item.id === preferredParentId) ? preferredParentId! : '');
  const [expanded, setExpanded] = useState<Partial<Record<SectionKey, boolean>>>(() => ({ [firstType?.fields[0]?.section || 'technical']: true }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [unconfirmedSave, setUnconfirmedSave] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const closeRef = useRef(onClose);
  const committedRef = useRef(onCommitted);
  const close = useCallback(() => { if (!busyRef.current) closeRef.current(); }, []);

  useEffect(() => { workingRef.current = working; }, [working]);
  useEffect(() => { closeRef.current = onClose; committedRef.current = onCommitted; }, [onClose, onCommitted]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; abortRef.current?.abort(); }; }, []);
  const commit = useCallback((next: WorkspaceResponse) => {
    workingRef.current = next;
    if (mounted.current) setWorking(next);
    committedRef.current(next);
  }, []);

  const definition: ObjectTypeDefinition | undefined = !record && houseMode ? working.state.types.find(type => type.id === 'geo_building') || houseRecordBaseType : working.state.types.find(type => type.id === actualTypeId) || (!record ? houseOperationTypes.find(type => type.id === actualTypeId) : undefined);
  const owner = working.meta.isOwner === true || working.meta.role === 'owner';
  const resolvedHouse = resolveHouseRecordHouseId(working.state, houseId, building);
  const effectiveParent = parentId || resolvedHouse;
  const writable = working.meta.canWrite && (record ? canEditRecord(working.meta, record) : owner || canCreateRecord(working.meta, effectiveParent, actualTypeId));
  const metadataEditable = owner || !record || canEditModule(working.meta, record.id, 'overview');
  const parents = getHouseRecordParents(working.state, resolvedHouse, actualTypeId).filter(parent => owner || canCreateRecord(working.meta, parent.id, actualTypeId));
  const requiresEstimate = actualTypeId === 'hop_estimate_line';
  const visibleFields = (definition?.fields || []).filter(field => !/^unitSnapshot\d+$/u.test(field.key) && (!['derivedSewer','nonDischargedWaterVolume'].includes(field.key) || isAccountingDetailField(actualTypeId,field.key,data)) && (field.key!=='accountAllocations' || data.chargeMethod==='Взнос') && !isAccountingComputedField(actualTypeId, field.key, data.meteredCalculation===true) && !['geo_synthetic_geometry','geo_dataset_kind','caseRecordIds','syntheticFixtureKey','syntheticCreatedAt'].includes(field.key) && !(houseMode && /^(geo_|public_)/.test(field.key)) && (owner || (record ? canReadModule(working.meta, record.id, field.section) || canEditModule(working.meta, record.id, field.section) : !!effectiveParent && canEditModule(working.meta, effectiveParent, field.section))));
  const sections = [...new Set(visibleFields.map(field => field.section))];
  const fieldEditable = (field: FieldDefinition) => writable && (owner || !!(record?.id || effectiveParent) && canEditModule(working.meta, record?.id || effectiveParent!, field.section));
  const houseName = working.state.entities.find(item => item.id === resolvedHouse)?.name || building?.address || building?.name || 'Объект';
  const versionChanged = !!baseline && working.state.entities.find(item => item.id === baseline.id)?.version !== baseline.version;

  function changeMetadata<K extends MetadataKey>(key: K, value: Metadata[K]) { dirtyMetadata.current.add(key); setFields(previous => ({ ...previous, [key]: value })); setError(''); }
  function changeData(key: string, value: FieldValue) { dirtyData.current.add(key); setData(previous => ({ ...previous, [key]: value })); setError(''); }

  async function refreshForm() {
    if (busyRef.current || !record) return;
    busyRef.current = true; setBusy(true); setError('');
    const controller = new AbortController(); abortRef.current = controller;
    try {
      const targetWorkspace = workspaceId || workingRef.current.meta.workspaceId;
      const response = await transport.fetch('/api/workspace', { headers: targetWorkspace ? { 'X-Qala-Workspace': targetWorkspace } : {}, cache: 'no-store', signal: controller.signal });
      const next: unknown = await response.json().catch(() => null);
      if (!response.ok) throw new Error(next && typeof next === 'object' && 'error' in next && typeof next.error === 'string' ? next.error : 'Не удалось загрузить актуальные сведения.');
      if (!isWorkspaceResponse(next)) throw new Error('Сервер вернул неполные сведения. Повторите обновление формы.');
      commit(next);
      const latest = next.state.entities.find(item => item.id === record.id);
      const registered = next.state.types.find(type => type.id === latest?.typeId);
      if (!latest || !registered) throw new Error('Запись больше недоступна. Введённые значения остаются в открытой форме.');
      const changedTogether: EditConflict[] = [];
      for (const field of registered.fields) if (dirtyData.current.has(field.key) && canReadModule(next.meta, latest.id, field.section)
        && (baseline?.data[field.key] ?? null) !== (latest.data[field.key] ?? null) && (data[field.key] ?? null) !== (latest.data[field.key] ?? null)) {
        changedTogether.push({ kind: 'data', key: field.key, label: field.label, serverValue: latest.data[field.key] ?? null });
      }
      for (const key of metadataKeys) if (dirtyMetadata.current.has(key) && baseline?.[key] !== latest[key] && fields[key] !== latest[key]) changedTogether.push({ kind: 'metadata', key, label: metadataLabels[key], serverValue: latest[key] });
      for (const key of dirtyData.current) if ((data[key] ?? null) === (latest.data[key] ?? null)) dirtyData.current.delete(key);
      for (const key of dirtyMetadata.current) if (fields[key] === latest[key]) dirtyMetadata.current.delete(key);
      setData(previous => {
        const refreshed = filterHouseRecordData(latest.data, registered);
        for (const key of dirtyData.current) if (Object.prototype.hasOwnProperty.call(previous, key)) refreshed[key] = previous[key];
        return refreshed;
      });
      setFields(previous => Object.fromEntries(metadataKeys.map(key => [key, dirtyMetadata.current.has(key) ? previous[key] : latest[key]])) as Metadata);
      setBaseline(latest); setConflicts(changedTogether); setRefreshRequired(false); setUnconfirmedSave(false);
      setRefreshNotice(`Форма обновлена до версии ${latest.version}. Введённые вами поля сохранены. Проверьте сведения перед сохранением.`);
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted) setError(`${cause instanceof Error ? cause.message : 'Не удалось обновить форму.'} Ввод не удалён.`);
    } finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  }

  function takeServerValue(conflict: EditConflict) {
    if (conflict.kind === 'data') { dirtyData.current.delete(conflict.key); setData(previous => ({ ...previous, [conflict.key]: conflict.serverValue })); }
    else { dirtyMetadata.current.delete(conflict.key); setFields(previous => ({ ...previous, [conflict.key]: conflict.serverValue })); }
    setConflicts(previous => previous.filter(item => item !== conflict));
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current || unconfirmedSave || refreshRequired || versionChanged) return;
    setError('');
    if (!writable || !definition) { setError('Нет доступа к изменению этой записи.'); return; }
    if (!record && (!fields.name.trim() || !fields.source.trim())) { setError('Укажите название и документ или основание.'); return; }
    if (!record && requiresEstimate && !parents.some(item => item.id === parentId)) { setError('Выберите смету для этой позиции.'); return; }
    if (!record && parentId && !parents.some(item => item.id === parentId)) { setError('Выберите запись внутри выбранного объекта.'); return; }
    const invalidNumber = visibleFields.find(field => field.type === 'number' && isFilled(data[field.key]) && (typeof data[field.key] !== 'number' || !Number.isFinite(data[field.key])));
    if (invalidNumber) { setError(`Проверьте поле «${invalidNumber.label}».`); setExpanded(previous => ({ ...previous, [invalidNumber.section]: true })); return; }
    busyRef.current = true; setBusy(true);
    const controller = new AbortController(); abortRef.current = controller;
    try {
      let workspace = workingRef.current;
      const requestOptions = () => ({ workspace, workspaceId, onCommitted: commit, signal: controller.signal });
      if (record) {
        const latest = workspace.state.entities.find(item => item.id === record.id);
        if (!latest) throw new Error('Запись больше недоступна. Закройте окно и выберите другой объект.');
        const currentDefinition = workspace.state.types.find(type => type.id === latest.typeId);
        if (!currentDefinition) throw new Error('Форма объекта больше недоступна.');
        const patch: Partial<Omit<Entity, 'id' | 'version' | 'updatedAt' | 'verified'>> = {};
        const changed: Record<string, FieldValue> = {};
        for (const field of currentDefinition.fields) if (dirtyData.current.has(field.key) && canEditModule(workspace.meta, latest.id, field.section)) changed[field.key] = data[field.key] ?? null;
        if (Object.keys(changed).length) patch.data = changed;
        if (workspace.meta.isOwner || workspace.meta.role === 'owner' || canEditModule(workspace.meta, latest.id, 'overview')) {
          for (const key of metadataKeys.filter(key => key !== 'visibility' || owner)) if (dirtyMetadata.current.has(key)) Object.assign(patch, { [key]: typeof fields[key] === 'string' ? fields[key].trim() : fields[key] });
        }
        if (!Object.keys(patch).length) { closeRef.current(); return; }
        await submitHouseRecordMutation({ action: 'entity.update', id: latest.id, version: baseline?.version ?? record.version, patch }, requestOptions());
      } else {
        const prepared = await prepareHouseRecordWorkspace({ ...requestOptions(), houseId, building, typeId: actualTypeId, parentId: parentId || undefined });
        workspace = prepared.workspace;
        const preparedHouse = workspace.state.entities.find(item => item.id === prepared.houseId)!;
        const registered = workspace.state.types.find(type => type.id === (houseMode ? preparedHouse.typeId : actualTypeId));
        if (!registered) throw new Error('Форма объекта недоступна. Попробуйте сохранить ещё раз.');
        const entered = { name: fields.name.trim(), description: fields.description.trim(), address: fields.address.trim(), source: fields.source.trim(), status: fields.status, visibility: owner ? fields.visibility : 'staff', data: filterHouseRecordData(data, owner ? registered : { ...registered, fields: registered.fields.filter(field => canEditModule(workspace.meta, parentId || prepared.houseId, field.section)) }) };
        if (houseMode) {
          await submitHouseRecordMutation({ action: 'entity.update', id: preparedHouse.id, version: preparedHouse.version, patch: entered }, requestOptions());
        } else {
          const targetParent = parentId || (!requiresEstimate ? prepared.houseId : '');
          if (!getHouseRecordParents(workspace.state, prepared.houseId, actualTypeId).some(item => item.id === targetParent)) throw new Error(requiresEstimate ? 'Смета больше недоступна. Выберите другую смету.' : 'Родительская запись больше недоступна. Выберите запись внутри выбранного объекта.');
          await submitHouseRecordMutation({ action: 'entity.create', entity: { ...entered, typeId: actualTypeId, parentId: targetParent } }, requestOptions());
        }
      }
      if (mounted.current) closeRef.current();
    } catch (cause) {
      if (!mounted.current || controller.signal.aborted) return;
      if (cause instanceof HouseRecordWorkspaceError && cause.status === 409) {
        if (record) {
          setRefreshRequired(true);
          setError(`${cause.message} Введённые значения сохранены. Нажмите «Обновить форму» и сверьте изменения.`);
        } else {
          setError(cause.refreshed ? `${cause.message} Сведения обновлены. Введённые значения сохранены — проверьте их перед повторным сохранением.` : `${cause.message} Обновить сведения не удалось. Закройте и снова откройте карточку перед сохранением.`);
          if (!cause.refreshed) setUnconfirmedSave(true);
        }
      } else if (cause instanceof TypeError || cause instanceof HouseRecordWorkspaceError && cause.status >= 500) {
        setUnconfirmedSave(true);
        setError('Не удалось подтвердить сохранение. Закройте окно и проверьте список записей перед повторным добавлением.');
      } else setError(cause instanceof Error ? cause.message : 'Не удалось сохранить запись.');
    } finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  }

  return <Modal title={record ? `Изменить: ${record.name}` : houseMode ? 'Заполнить паспорт дома' : `Добавить: ${definition?.label || 'запись'}`} onClose={close} wide>
    <form className="editor-form" style={{ fontSize: 16 }} onSubmit={save} onInvalidCapture={event => {
      const section = (event.target as HTMLElement).closest<HTMLDetailsElement>('details[data-section]')?.dataset.section as SectionKey | undefined;
      if (section) setExpanded(previous => ({ ...previous, [section]: true }));
    }}>
      <p style={{ margin: '0 0 20px', color: '#526b5f', fontSize: 14, lineHeight: 1.6 }}>{houseName}{record?.parentId && record.parentId !== resolvedHouse ? ` / ${working.state.entities.find(item => item.id === record.parentId)?.name || 'Родительская запись'}` : ''}</p>
      {record && (versionChanged || refreshRequired || unconfirmedSave || refreshNotice) && <section style={{ padding: 16, background: '#f0f6f2', border: '1px solid #dce8df', borderRadius: 8, marginBottom: 20, fontSize: 14, lineHeight: 1.6 }} aria-label="Обновление формы">
        <p role="status" style={{ margin: '0 0 12px' }}>{versionChanged || refreshRequired ? 'Запись изменилась после открытия формы. Обновление загрузит свежие сведения и сохранит введённые вами поля.' : unconfirmedSave ? 'Проверьте актуальную запись перед повторным сохранением. Ваш ввод останется в форме.' : refreshNotice}</p>
        <button className="button secondary" type="button" disabled={busy} onClick={() => void refreshForm()}><RefreshCw size={16}/>Обновить форму</button>
      </section>}
      {conflicts.length > 0 && <section style={{ padding: 16, background: '#fffaf0', border: '1px solid #eadbb7', borderRadius: 8, marginBottom: 20, fontSize: 14, lineHeight: 1.6 }} aria-label="Сравнение изменений">
        <strong>Эти поля изменили одновременно с вами</strong><p style={{ margin: '6px 0 14px' }}>При сохранении будут записаны значения из вашей формы. При необходимости возьмите серверное значение.</p>
        {conflicts.map(conflict => <div key={conflict.kind + ':' + conflict.key} style={{ borderTop: '1px solid #eadfca', padding: '12px 0', overflowWrap: 'anywhere' }}>
          <strong>{conflict.label}</strong><p style={{ margin: '5px 0', whiteSpace: 'pre-wrap' }}>На сервере: {reviewValue(conflict.serverValue)}</p><p style={{ margin: '5px 0 10px', whiteSpace: 'pre-wrap' }}>В вашей форме: {reviewValue(conflict.kind === 'data' ? data[conflict.key] : fields[conflict.key])}</p>
          <button className="button secondary small" type="button" disabled={busy} onClick={() => takeServerValue(conflict)}>Взять серверное значение</button>
        </div>)}
      </section>}
      {metadataEditable ? <div style={gridStyle}>
        <Field label="Название *"><input style={inputStyle} autoFocus required maxLength={180} disabled={busy || !writable} value={fields.name} onChange={event => changeMetadata('name', event.target.value)} placeholder={definition?.label}/></Field>
        <Field label="Документ или основание *"><input style={inputStyle} required maxLength={1000} disabled={busy || !writable} value={fields.source} onChange={event => changeMetadata('source', event.target.value)} placeholder="Номер и дата акта, паспорта или договора"/></Field>
        {!record && !houseMode && <Field label={requiresEstimate ? 'Смета *' : 'Принадлежность'}><select style={inputStyle} required={requiresEstimate} disabled={busy || !writable} value={parentId} onChange={event => { setParentId(event.target.value); setError(''); }}><option value="">{requiresEstimate ? 'Выберите смету' : houseName}</option>{parents.filter(item => requiresEstimate || item.id !== resolvedHouse).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>}
        <Field label="Статус"><select style={inputStyle} disabled={busy || !writable} value={fields.status} onChange={event => changeMetadata('status', event.target.value as EntityStatus)}>{Object.entries(statusLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
        {owner ? <Field label="Кто видит запись"><select style={inputStyle} disabled={busy || !writable} value={fields.visibility} onChange={event => changeMetadata('visibility', event.target.value as Visibility)}><option value="staff">Сотрудники</option><option value="members">Участники дома</option><option value="public">Все пользователи</option></select></Field> : <div style={{ fontSize: 14, color: '#526b5f' }}>Доступ: сотрудники с полномочиями на объект</div>}
        <Field label="Расположение или адрес"><input style={inputStyle} disabled={busy || !writable} maxLength={350} value={fields.address} onChange={event => changeMetadata('address', event.target.value)}/></Field>
        <div style={{ gridColumn: '1 / -1' }}><Field label="Описание"><textarea style={inputStyle} rows={3} maxLength={5000} disabled={busy || !writable} value={fields.description} onChange={event => changeMetadata('description', event.target.value)}/></Field></div>
      </div> : <div style={{ padding: 16, background: '#f4f8f5', borderRadius: 8, marginBottom: 18, fontSize: 14, lineHeight: 1.6 }}><strong>{record.name}</strong>{record.source && <p style={{ margin: '6px 0 0' }}>Документ или основание: {record.source}</p>}</div>}
      {!record && requiresEstimate && parents.length === 0 && <p role="status" style={{ fontSize: 14, lineHeight: 1.6 }}>Добавьте смету в разделе «Сметы», затем внесите её позиции.</p>}
      {sections.length > 1 && <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}><button className="text-button" type="button" style={{ fontSize: 14 }} onClick={() => setExpanded(Object.fromEntries(sections.map(section => [section, !sections.every(item => expanded[item])])))}>{sections.every(section => expanded[section]) ? 'Свернуть разделы' : 'Раскрыть все разделы'}</button></div>}
      {sections.map(section => {
        const grouped = visibleFields.filter(field => field.section === section);
        return <details key={section} data-section={section} style={sectionStyle} open={!!expanded[section]} onToggle={event => { const open = event.currentTarget.open; setExpanded(previous => previous[section] === open ? previous : { ...previous, [section]: open }); }}>
          <summary style={{ cursor: 'pointer', padding: '17px 18px', fontSize: 16, fontWeight: 600, color: '#254737', background: '#f6f9f7' }}>{sectionNames[section]} <span style={{ fontWeight: 400, color: '#647c6e', fontSize: 14, marginLeft: 8 }}>{grouped.filter(field => isFilled(data[field.key])).length} / {grouped.length}</span></summary>
          <div style={{ ...gridStyle, padding: 18 }}>{grouped.map(field => field.key==='accountAllocations' ? <PremisePaymentsInput key={field.key} state={working.state} parentId={effectiveParent} data={data} disabled={busy || !fieldEditable(field)} onChange={value=>changeData(field.key,value)}/> : field.key==='paymentRefs' ? <IncomingPaymentsInput key={field.key} state={working.state} parentId={effectiveParent} data={data} disabled={busy || !fieldEditable(field)} onChange={value=>changeData(field.key,value)}/> : <Field key={field.key} label={`${field.label}${field.unit ? `, ${field.unit}` : ''}${field.required ? ' *' : ''}`}><FieldInput field={field} value={data[field.key]} options={[ODN_TYPE,CHARGE_PERIOD_TYPE].includes(actualTypeId) ? referenceOptions(field.key,working.state,effectiveParent,data) : undefined} disabled={busy || !fieldEditable(field)} onChange={value => changeData(field.key, value)}/></Field>)}</div>
        </details>;
      })}
      {!definition && <p role="alert" style={{ fontSize: 14 }}>Форма этого объекта недоступна.</p>}
      {!writable && <p role="status" style={{ fontSize: 14 }}>Изменение этой записи недоступно для вашей роли.</p>}
      {error && <div className="modal-error" role="alert" style={{ fontSize: 14, marginTop: 18, lineHeight: 1.6 }}>{error}</div>}
      <div className="form-actions" style={{ marginTop: 24 }}>
        <button className="button secondary" type="button" disabled={busy} onClick={close}>Отмена</button>
        <button className="button primary" type="submit" disabled={busy || unconfirmedSave || refreshRequired || versionChanged || !writable || !definition || (!record && requiresEstimate && !parents.length)}>{busy ? <LoaderCircle size={17}/> : <Save size={17}/>} {busy ? 'Обработка…' : 'Сохранить'}</button>
      </div>
    </form>
  </Modal>;
}
