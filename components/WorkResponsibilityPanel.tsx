'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CalendarDays, Check, CircleAlert, Pencil, RefreshCw, ShieldCheck, UserRound, Users } from 'lucide-react';
import type { Mutation, WorkOrder, WorkResponsibility, WorkTeamParticipant, WorkTeamResponse, WorkspaceMeta } from '@/lib/contracts';
import { buildWorkResponsibilityDraft, reconcileWorkResponsibilityDraft, workResponsibilityInput, workResponsibilityInputKeys, type WorkResponsibilityDraft, type WorkResponsibilityInputKey } from '@/lib/work-responsibility-form';
import { date, Field } from './ui-helpers';
import './work-responsibility.css';

const fieldLabels: Record<WorkResponsibilityInputKey, string> = {
  executorId: 'Исполнитель', reviewerId: 'Проверяющий', reviewerDeputyId: 'Заместитель проверяющего', reviewDueDate: 'Срок проверки',
};
type AssignmentField = Exclude<WorkResponsibilityInputKey, 'reviewDueDate'>;
const participantFields: AssignmentField[] = ['executorId', 'reviewerId', 'reviewerDeputyId'];

function savedLabel(responsibility: WorkResponsibility | undefined, key: AssignmentField): string | null {
  return key === 'executorId' ? responsibility?.executorLabel || null : key === 'reviewerId' ? responsibility?.reviewerLabel || null : responsibility?.reviewerDeputyLabel || null;
}

function ResponsibilityForm({ work, meta, onSubmit, onClose, busy, externalError }: {
  work: WorkOrder; meta: WorkspaceMeta; onSubmit: (mutation: Mutation) => Promise<boolean>; onClose: () => void; busy: boolean; externalError: string;
}) {
  const transport=useWorkspaceTransport();
  const [baseline, setBaseline] = useState(() => ({ version: work.version, values: buildWorkResponsibilityDraft(work.responsibility) }));
  const [originalResponsibility] = useState(work.responsibility);
  const [draft, setDraft] = useState<WorkResponsibilityDraft>(() => buildWorkResponsibilityDraft(work.responsibility));
  const [dirty, setDirty] = useState<Set<WorkResponsibilityInputKey>>(new Set());
  const [conflicts, setConflicts] = useState<WorkResponsibilityInputKey[]>([]);
  const [comparison, setComparison] = useState<WorkResponsibilityDraft | null>(null);
  const [reason, setReason] = useState('');
  const [team, setTeam] = useState<WorkTeamResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [teamError, setTeamError] = useState('');
  const [localError, setLocalError] = useState('');
  const [teamRefresh, setTeamRefresh] = useState(0);
  const requestNumber = useRef(0);
  const stale = baseline.version !== work.version;
  const assignable = meta.workPermissions?.[work.id]?.assign === true && work.status !== 'completed';
  const locked = !assignable || team?.canAssign === false;

  useEffect(() => {
    const controller = new AbortController();
    const request = ++requestNumber.current;
    setLoading(true); setTeamError('');
    const params = new URLSearchParams({ workId: work.id });
    void transport.fetch('/api/work-team?' + params.toString(), {
      headers: meta.workspaceId ? { 'X-Qala-Workspace': meta.workspaceId } : {}, signal: controller.signal, cache: 'no-store',
    }).then(async response => {
      const payload = await response.json() as WorkTeamResponse & { error?: string };
      if (!response.ok) throw new Error(payload.error || 'Не удалось загрузить сотрудников.');
      if (payload.workId !== work.id || !Array.isArray(payload.participants)) throw new Error('Список сотрудников не соответствует заданию. Обновите данные.');
      if (requestNumber.current === request) setTeam(payload);
    }).catch(error => {
      if (!controller.signal.aborted && requestNumber.current === request) { setTeam(null); setTeamError(error instanceof Error ? error.message : 'Не удалось загрузить сотрудников.'); }
    }).finally(() => { if (!controller.signal.aborted && requestNumber.current === request) setLoading(false); });
    return () => controller.abort();
  }, [work.id, meta.workspaceId, teamRefresh,transport]);

  const participants = team?.participants || [];
  const candidateFor = (person: WorkTeamParticipant, key: AssignmentField) => key === 'executorId' ? person.canExecute : person.canReview;
  function personLabel(id: string, key: AssignmentField): string {
    if (!id) return 'Не назначен';
    const person = participants.find(item => item.id === id);
    if (person) return person.label;
    if (work.responsibility?.[key] === id) return savedLabel(work.responsibility, key) || 'Участник недоступен';
    if (originalResponsibility?.[key] === id) return savedLabel(originalResponsibility, key) || 'Участник недоступен';
    return id === 'owner' ? 'Владелец пространства' : 'Участник недоступен';
  }
  function valueLabel(key: WorkResponsibilityInputKey, value: string): string {
    return key === 'reviewDueDate' ? date(value) : personLabel(value, key);
  }
  function change(key: WorkResponsibilityInputKey, value: string) {
    setDraft(previous => ({ ...previous, [key]: value }));
    setDirty(previous => new Set([...previous, key])); setLocalError('');
  }
  function reconcile() {
    const latest = buildWorkResponsibilityDraft(work.responsibility);
    const merged = reconcileWorkResponsibilityDraft(baseline.values, draft, dirty, latest);
    setDraft(merged.draft); setConflicts(merged.conflicts); setComparison(latest);
    setBaseline({ version: work.version, values: latest }); setLocalError(''); setTeamRefresh(value => value + 1);
  }
  function resolve(key: WorkResponsibilityInputKey, useCurrent: boolean) {
    if (useCurrent && comparison) {
      setDraft(previous => ({ ...previous, [key]: comparison[key] }));
      setDirty(previous => { const next = new Set(previous); next.delete(key); return next; });
    }
    setConflicts(previous => previous.filter(item => item !== key)); setLocalError('');
  }
  const invalidPeople = !loading && !!team ? participantFields.filter(key => draft[key] && !participants.some(person => person.id === draft[key] && candidateFor(person, key))) : [];
  const changed = workResponsibilityInputKeys.some(key => draft[key] !== baseline.values[key]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setLocalError('');
    if (locked || !team || loading) { setLocalError('Обновите список сотрудников и проверьте доступ к назначению.'); return; }
    if (stale || conflicts.length) { setLocalError('Сверьте изменившееся задание перед сохранением.'); return; }
    if (!changed) { setLocalError('Измените сотрудника или срок проверки.'); return; }
    if (invalidPeople.length) { setLocalError('Замените или снимите недоступные назначения.'); return; }
    if (!reason.trim()) { setLocalError('Укажите основание назначения или причину изменения.'); return; }
    if (draft.executorId && draft.executorId !== 'owner' && [draft.reviewerId, draft.reviewerDeputyId].includes(draft.executorId)) { setLocalError('Исполнитель и проверяющий должны быть разными сотрудниками.'); return; }
    if (draft.reviewerId && draft.reviewerId === draft.reviewerDeputyId) { setLocalError('Выберите другого заместителя или оставьте это поле пустым.'); return; }
    const ok = await onSubmit({ action: 'work.assign', id: work.id, version: baseline.version, responsibility: workResponsibilityInput(draft), reason: reason.trim() });
    if (ok) onClose();
    else setLocalError('Назначение не сохранено. Введённые значения остались в форме.');
  }

  return <form className="wrp-form" onSubmit={event => void submit(event)}>
    <div className="wrp-form-heading"><h4>Назначить ответственных</h4><span>Версия задания {baseline.version}</span></div>
    {stale && <div className="wrp-notice" role="status"><CircleAlert size={20}/><div><p>Задание изменилось. Ваш выбор сохранён в форме. Сверьте его с текущими назначениями.</p><button type="button" className="button secondary" disabled={busy || locked} onClick={reconcile}><RefreshCw size={16}/>Сверить с текущей версией</button></div></div>}
    {locked && <p className="wrp-warning" role="status">{work.status === 'completed' ? 'Работа принята. Назначения завершённой работы сохраняются в её истории.' : 'Право изменять назначения сейчас недоступно. Введённые значения сохранены в открытой форме.'}</p>}
    {conflicts.length > 0 && <section className="wrp-conflicts" aria-label="Сверка назначений"><h4>Выберите значения для сохранения</h4>{conflicts.map(key => <article key={key}><h5>{fieldLabels[key]}</h5><div><p><span>В форме</span><b>{valueLabel(key, draft[key])}</b></p><p><span>Текущее значение</span><b>{valueLabel(key, comparison?.[key] || '')}</b></p></div><div className="wrp-conflict-actions"><button type="button" className="button secondary" disabled={busy || stale || locked} onClick={() => resolve(key, true)}>Взять текущее значение</button><button type="button" className="button secondary" disabled={busy || stale || locked} onClick={() => resolve(key, false)}>Оставить моё</button></div></article>)}</section>}
    <fieldset disabled={busy || locked} className="wrp-fields">
      <div className="wrp-team-status"><span role="status">{loading ? 'Загружаем доступных сотрудников…' : team ? `Доступных участников: ${participants.length}` : 'Список сотрудников не загружен'}</span><button type="button" className="text-button" disabled={loading || busy} onClick={() => setTeamRefresh(value => value + 1)}><RefreshCw size={15}/>Обновить список</button></div>
      {teamError && <p className="wrp-error" role="alert">{teamError}</p>}
      <div className="wrp-form-grid">{participantFields.map(key => {
        const choices = participants.filter(person => candidateFor(person, key));
        const unavailable = !!draft[key] && !choices.some(person => person.id === draft[key]);
        return <Field label={fieldLabels[key]} key={key}><select value={draft[key]} disabled={loading || !team} aria-invalid={invalidPeople.includes(key) || conflicts.includes(key)} onChange={event => change(key, event.target.value)}><option value="">Не назначен</option>{unavailable && <option value={draft[key]} disabled>{personLabel(draft[key], key)} · недоступен</option>}{choices.map(person => <option value={person.id} key={person.id}>{person.label}{person.organizationName ? ` · ${person.organizationName}` : ''}</option>)}</select>{!loading && unavailable && <small className="wrp-field-error">Участник сейчас недоступен для этого назначения. Выберите другого или снимите назначение.</small>}</Field>;
      })}<Field label="Срок проверки"><input type="date" value={draft.reviewDueDate} aria-invalid={conflicts.includes('reviewDueDate')} onChange={event => change('reviewDueDate', event.target.value)}/><small>Дата, к которой ожидается решение по отчёту.</small></Field></div>
      <p className="wrp-form-note">Исполнитель ведёт выполнение и отчёт. Проверяющий и его заместитель принимают результат или возвращают его с замечаниями.</p>
      {(!draft.executorId || (!draft.reviewerId && !draft.reviewerDeputyId)) && <p className="wrp-warning">{!draft.executorId ? 'Без исполнителя сотрудники не смогут вести выполнение этого задания. ' : ''}{!draft.reviewerId && !draft.reviewerDeputyId ? 'Для проверки сотрудником назначьте проверяющего или его заместителя.' : ''}</p>}
      <Field label="Основание назначения или причина изменения *"><textarea rows={3} required maxLength={1000} value={reason} onChange={event => { setReason(event.target.value); setLocalError(''); }} placeholder="Распределение работ, замещение сотрудника, перенос срока проверки"/></Field>
      {localError && !externalError && <p className="wrp-error" role="alert">{localError}</p>}
      <div className="wrp-form-actions"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Закрыть без сохранения</button><button type="submit" className="button primary" disabled={busy || loading || !team || stale || conflicts.length > 0 || invalidPeople.length > 0 || !changed}><Check size={16}/>{busy ? 'Сохраняем…' : 'Сохранить назначения'}</button></div>
    </fieldset>
    {locked && <button type="button" className="button secondary" onClick={onClose}>Закрыть форму</button>}
  </form>;
}

export default function WorkResponsibilityPanel({ work, meta, onSubmit, busy = false, error = '' }: {
  work: WorkOrder; meta: WorkspaceMeta; onSubmit: (mutation: Mutation) => Promise<boolean>; busy?: boolean; error?: string;
}) {
  const [editing, setEditing] = useState(false);
  const responsibility = work.responsibility;
  const restricted = responsibility?.participantsRestricted === true;
  const canAssign = meta.canWrite && meta.workPermissions?.[work.id]?.assign === true && work.status !== 'completed';
  const participants = [
    { id: responsibility?.executorId, label: responsibility?.executorLabel, title: 'Исполнитель', icon: UserRound },
    { id: responsibility?.reviewerId, label: responsibility?.reviewerLabel, title: 'Проверяющий', icon: ShieldCheck },
    { id: responsibility?.reviewerDeputyId, label: responsibility?.reviewerDeputyLabel, title: 'Заместитель проверяющего', icon: Users },
  ];
  return <section className="work-responsibility" aria-label="Ответственные и срок проверки">
    <div className="wrp-heading"><div><h3>Ответственные и сроки</h3>{!responsibility && <p>Назначьте сотрудников, чтобы задание появилось в их личной очереди.</p>}</div>{canAssign && !editing && <button type="button" className="button secondary" disabled={busy} onClick={() => setEditing(true)}><Pencil size={16}/>{responsibility ? 'Изменить назначения' : 'Назначить сотрудников'}</button>}</div>
    {restricted && <p className="wrp-form-note">Сведения об ответственных доступны сотрудникам.</p>}
    <div className={'wrp-people' + (restricted ? ' wrp-people-restricted' : '')}>{!restricted && participants.map(person => <div key={person.title}><person.icon size={18}/><span>{person.title}</span><strong>{person.id ? person.label || 'Участник недоступен' : 'Не назначен'}</strong>{person.id && person.id === meta.currentParticipantId && <small>Вы</small>}</div>)}<div><CalendarDays size={18}/><span>Срок проверки</span><strong>{responsibility?.reviewDueDate ? date(responsibility.reviewDueDate) : 'Не указан'}</strong></div></div>
    {!restricted && responsibility && work.status !== 'completed' && (!responsibility.executorId || (!responsibility.reviewerId && !responsibility.reviewerDeputyId)) && !editing && <p className="wrp-warning">{!responsibility.executorId ? 'Для выполнения сотрудником назначьте исполнителя. ' : ''}{!responsibility.reviewerId && !responsibility.reviewerDeputyId ? 'Для проверки назначьте проверяющего или его заместителя.' : ''}</p>}
    {responsibility?.reason && !editing && <details className="wrp-basis"><summary>Основание назначения</summary><p>{responsibility.reason}</p><span>{date(responsibility.updatedAt)} · {responsibility.updatedBy}</span></details>}
    {editing && <ResponsibilityForm key={work.id} work={work} meta={meta} onSubmit={onSubmit} onClose={() => setEditing(false)} busy={busy} externalError={error}/>}
  </section>;
}
