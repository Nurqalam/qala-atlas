'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, History, Plus, RefreshCw } from 'lucide-react';
import type { Relation, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import type { CityQueryResponse } from '@/lib/city-query-contracts';
import { CityClientError, cityRequest, type CityClientOptions } from '@/lib/city-client';
import { HOUSE_NETWORK_RELATION_LABELS } from '@/lib/house-network';
import { useWorkspaceTransport } from './WorkspaceContext';
import { date, Field, Modal } from './ui-helpers';
import './city-operations.css';

const validityLabels = { current: 'Действует', future: 'Будущая', ended: 'Историческая', undated: 'Период не указан', invalid: 'Период требует проверки' };
type RelationInput = Omit<Relation, 'id' | 'version' | 'history'>;
export default function CityRelationsPanel({ objectId, workspace, meta, current: contextCurrent, onOpenRecord, onChanged, client, revision }: {
  objectId: string; workspace: WorkspaceState; meta: WorkspaceMeta; current: () => boolean;
  onOpenRecord: (id: string) => void; onChanged?: () => void; client?: CityClientOptions; revision?: number;
}) {
  const transport = useWorkspaceTransport(), mounted = useRef(true), epoch = useRef(0);
  const boundary = useRef({ generation: 0, denied: false }), [generation, setGeneration] = useState(0);
  const [snapshot, setSnapshot] = useState<CityQueryResponse | null>(null), [error, setError] = useState(''), [loading, setLoading] = useState(false), [nonce, setNonce] = useState(0);
  const [editor, setEditor] = useState<Relation | 'new' | null>(null), [denied, setDenied] = useState(false);
  const editorEpoch = useRef(0), [editorGeneration, setEditorGeneration] = useState(0);
  const key = JSON.stringify([objectId, meta.membershipId, meta.permissions]);
  const keyRef = useRef(key); useLayoutEffect(() => { keyRef.current = key; }, [key]);
  const valid = () => mounted.current && keyRef.current === key && contextCurrent() && boundary.current.generation === generation && !boundary.current.denied;
  const denyLocal = () => {
    if (!valid()) return;
    boundary.current.denied = true; epoch.current++; editorEpoch.current++; setSnapshot(null); setEditor(null); setDenied(true); setLoading(false); setError('Связи больше недоступны. Обновите доступ.');
    return () => mounted.current && keyRef.current === key && contextCurrent() && boundary.current.generation === generation;
  };
  function retry() { if (!mounted.current || !contextCurrent()) return; const next = generation + 1; boundary.current = { generation: next, denied: false }; setGeneration(next); setDenied(false); setNonce(value => value + 1); }
  function openEditor(selection: Relation | 'new') {
    if (!valid()) return;
    const next = ++editorEpoch.current; setEditorGeneration(next); setEditor(selection);
  }
  function closeEditor(expected: number) {
    if (!valid() || editorEpoch.current !== expected) return false;
    // Invalidate synchronously, before React unmount cleanup. A response from
    // this exact editor must not close another instance, even for the same ID.
    editorEpoch.current++; setEditor(null); return true;
  }
  const editorCurrent = () => valid() && editorEpoch.current === editorGeneration;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    const controller = new AbortController(), request = ++epoch.current;
    const current = () => valid() && request === epoch.current && !controller.signal.aborted;
    queueMicrotask(() => { if (current()) setLoading(true); });
    const options = client ? { ...client, current } : { transport, current, onScopeDenied: denyLocal };
    void cityRequest<CityQueryResponse>(options, '/api/city?kind=relations&objectId=' + encodeURIComponent(objectId), { signal: controller.signal, cache: 'no-store' }).then(result => { if (current() && result) { setSnapshot(result); setError(''); setDenied(false); } }).catch(cause => { if (current()) setError(cause instanceof Error ? cause.message : 'Не удалось загрузить связи.'); }).finally(() => { if (current()) setLoading(false); });
    return () => controller.abort();
    // The permission key invalidates old callbacks even before effect cleanup.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, nonce, revision]);
  const canEdit = (id: string) => meta.isOwner || meta.role === 'owner' || meta.permissions?.[id]?.edit.includes('relations');
  const relationRows = snapshot?.relations || [];
  const name = (id: string) => snapshot?.nodes?.find(item => item.id === id)?.name || workspace.entities.find(item => item.id === id)?.name || 'Доступный объект';
  return <section className="city-relations">
    <div className="city-inline-heading"><h4>Входящие и исходящие связи</h4><div><button type="button" className="text-button" onClick={retry}><RefreshCw size={14}/>Обновить</button>{canEdit(objectId) && <button type="button" className="button secondary small" onClick={() => openEditor('new')}><Plus size={14}/>Добавить связь</button>}</div></div>
    <p className="city-note">Зарегистрированная связь без точной геометрии — условная связь, а не исполнительная трасса. Назначение обслуживания не выдаёт технический доступ и не подтверждает договор.</p>
    {loading && <p role="status">Загружаем связи…</p>}{error && <p role="alert" className="city-error">{error}</p>}
    {!loading && !denied && relationRows.length === 0 && <p>Доступных зарегистрированных связей нет. Отсутствие записи не означает отсутствие подключения.</p>}
    {!denied && relationRows.map(relation => <article className="city-relation" key={relation.id}>
      <div><button className="text-button" onClick={() => { if (valid()) onOpenRecord(relation.fromId); }}>{name(relation.fromId)}</button><ArrowRight size={15}/><button className="text-button" onClick={() => { if (valid()) onOpenRecord(relation.toId); }}>{name(relation.toId)}</button></div>
      <strong>{HOUSE_NETWORK_RELATION_LABELS[relation.type]} · {relation.label}</strong><span className={'city-validity ' + relation.validity}>{validityLabels[relation.validity]}</span>
      <p>{relation.source || 'Основание не указано'}</p><small>{relation.validFrom ? date(relation.validFrom) : 'Начало неизвестно'} — {relation.validTo ? date(relation.validTo) : 'Конец не указан'}</small>
      {canEdit(relation.fromId) && canEdit(relation.toId) && <button className="text-button" onClick={() => openEditor(relation)}>Изменить / завершить период</button>}
      {!!relation.history?.length && <details><summary><History size={14}/>История редакций ({relation.history.length})</summary>{relation.history.map(history => <div className="city-history-entry" key={history.version}><b>Редакция {history.version}</b><p>{history.label} · {history.source}</p><small>{history.validFrom || 'Начало неизвестно'} — {history.validTo || 'Конец не указан'} · {date(history.at)} · {history.actor}</small><p>{history.reason}</p></div>)}</details>}
    </article>)}
    {snapshot?.truncated && <p className="city-warning">Достигнут предел обхода связей. Откройте следующий объект отдельно; показанная сеть неполна.</p>}
    {editor && <Modal title={editor === 'new' ? 'Зарегистрировать связь' : 'Изменить связь или завершить период'} onClose={() => { closeEditor(editorGeneration); }} wide><RelationEditor key={(typeof editor === 'string' ? editor : editor.id) + ':' + editorGeneration} objectId={objectId} relation={editor === 'new' ? null : editor} workspace={workspace} meta={meta} current={editorCurrent} client={client || { transport, current: valid, onScopeDenied: denyLocal }} onSaved={() => { if (closeEditor(editorGeneration)) { setNonce(value => value + 1); onChanged?.(); } }}/></Modal>}
  </section>;
}

function RelationEditor({ objectId, relation, workspace, meta, current: contextCurrent, client, onSaved }: { objectId: string; relation: Relation | null; workspace: WorkspaceState; meta: WorkspaceMeta; current: () => boolean; client: CityClientOptions; onSaved: () => void }) {
  const [input, setInput] = useState<RelationInput>(() => ({ fromId: relation?.fromId || objectId, toId: relation?.toId || '', type: relation?.type || 'located', label: relation?.label || '', source: relation?.source || '', validFrom: relation?.validFrom || '', validTo: relation?.validTo || '' }));
  const [version, setVersion] = useState(relation?.version || 1), [reason, setReason] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [conflict, setConflict] = useState(false);
  const mounted = useRef(true), operationEpoch = useRef(0);
  useLayoutEffect(() => { const operation = operationEpoch; mounted.current = true; return () => { mounted.current = false; operation.current++; }; }, []);
  const current = () => mounted.current && contextCurrent();
  const entities = workspace.entities.filter(entity => meta.isOwner || meta.role === 'owner' || meta.permissions?.[entity.id]?.edit.includes('relations'));
  const change = <K extends keyof RelationInput,>(key: K, value: RelationInput[K]) => setInput(previous => ({ ...previous, [key]: value }));
  async function save(event: React.FormEvent) {
    event.preventDefault(); if (!current() || busy || conflict) return;
    const operation = ++operationEpoch.current, active = () => current() && operationEpoch.current === operation;
    setBusy(true); setError('');
    const value = { ...input, ...(input.validFrom ? {} : { validFrom: undefined }), ...(input.validTo ? {} : { validTo: undefined }) };
    try { const result = await cityRequest<{ revision: number; relation: Relation }>({ ...client, current: active }, '/api/city/relations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(relation ? { action: 'relation.update', id: relation.id, version, relation: value, reason } : { action: 'relation.create', relation: value }) }); if (active() && result) onSaved(); }
    catch (cause) { if (active()) { setError(cause instanceof Error ? cause.message : 'Не удалось подтвердить сохранение связи. Ввод сохранён.'); if (cause instanceof CityClientError && cause.status === 409) setConflict(true); } }
    finally { if (active()) setBusy(false); }
  }
  async function compare() {
    if (!current() || busy) return;
    const operation = ++operationEpoch.current, active = () => current() && operationEpoch.current === operation; setBusy(true);
    try { const result = await cityRequest<CityQueryResponse>({ ...client, current: active }, '/api/city?kind=relations&objectId=' + encodeURIComponent(objectId)); if (!active() || !result) return; const latest = result.relations?.find(item => item.id === relation?.id) || (result.items as unknown as Relation[]).find(item => item.id === relation?.id); if (!latest) throw new Error('Связь больше недоступна. Закройте форму и обновите карточку.'); setVersion(latest.version || 1); setError('Текущая редакция: ' + latest.label + '; ' + latest.source + '; период ' + (latest.validFrom || 'неизвестно') + ' — ' + (latest.validTo || 'не указан') + '. Ваш ввод сохранён. Сверьте его перед отдельной командой сохранения.'); setConflict(false); } catch (cause) { if (active()) setError(cause instanceof Error ? cause.message : 'Не удалось сверить связь.'); }
    finally { if (active()) setBusy(false); }
  }
  return <form className="editor-form" onSubmit={event => void save(event)}><p className="city-note">Период и основание сохраняются с историей. Для смены организации завершите прежнюю связь и зарегистрируйте новую.</p><fieldset disabled={busy} className="operation-fields"><div className="form-grid"><Field label="Откуда *"><select value={input.fromId} required onChange={event => change('fromId', event.target.value)}>{entities.map(entity => <option key={entity.id} value={entity.id}>{entity.name}</option>)}</select></Field><Field label="Куда *"><select value={input.toId} required onChange={event => change('toId', event.target.value)}><option value="">Выберите объект</option>{entities.filter(entity => entity.id !== input.fromId).map(entity => <option key={entity.id} value={entity.id}>{entity.name}</option>)}</select></Field><Field label="Тип"><select value={input.type} onChange={event => change('type', event.target.value as Relation['type'])}>{Object.entries(HOUSE_NETWORK_RELATION_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field><Field label="Назначение / подпись *"><input value={input.label} required maxLength={150} onChange={event => change('label', event.target.value)}/></Field><Field label="Начало периода"><input type="date" value={input.validFrom} onChange={event => change('validFrom', event.target.value)}/></Field><Field label="Конец периода"><input type="date" value={input.validTo} onChange={event => change('validTo', event.target.value)}/></Field></div><Field label="Источник / документальное основание *"><textarea value={input.source} required maxLength={1000} onChange={event => change('source', event.target.value)}/></Field>{relation && <Field label="Причина редакции *"><textarea required value={reason} maxLength={1000} onChange={event => setReason(event.target.value)}/></Field>}</fieldset>{error && <p className="city-error" role="alert">{error}</p>}{conflict && <button type="button" className="button secondary" onClick={() => void compare()}>Загрузить текущую редакцию для сверки</button>}<button className="button primary" type="submit" disabled={busy || conflict}>{busy ? 'Сохраняем…' : 'Сохранить связь'}</button></form>;
}
