'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, Download, Eye, RefreshCw, Search, ShieldCheck, X } from 'lucide-react';
import type { SectionKey, ViewRole, WorkspaceState } from '@/lib/contracts';
import type { AccessInspectionDecision, AccessInspectionResult, AccessInspectionSubject, AccessInspectionWorkAction } from '@/lib/access-inspection-contracts';
import { invitationExpiryFromDay } from '@/lib/organization-onboarding';
import { Field, workLabel } from './ui-helpers';
import './access-inspection.css';

const sectionLabels: Record<SectionKey, string> = {
  overview: 'Обзор', technical: 'Техническая часть', utilities: 'Коммунальные услуги', condition: 'Состояние',
  facade: 'Фасад и территория', finance: 'Финансы', works: 'Работы', documents: 'Документы', relations: 'Связи', history: 'История',
};
const sections = Object.keys(sectionLabels) as SectionKey[];
const roleLabels: Record<ViewRole, string> = { operator: 'Оператор города', manager: 'Управляющая организация', lift: 'Лифтовая организация', resident: 'Житель', public: 'Наблюдатель' };
const roleSections: Record<ViewRole, SectionKey[]> = {
  operator: sections, manager: sections,
  lift: ['overview', 'technical', 'utilities', 'condition', 'works', 'documents', 'history'],
  resident: ['overview', 'technical', 'utilities', 'condition', 'facade', 'finance', 'works', 'documents'],
  public: ['overview', 'utilities', 'condition'],
};
const actionLabels: Record<AccessInspectionWorkAction, string> = {
  edit: 'Изменить ход работы', report: 'Подготовить отчёт', submit: 'Направить отчёт', review: 'Проверить отчёт',
  assign: 'Назначить участников', revise: 'Изменить условия', documentUpload: 'Добавить документ',
};
const instant = (value: string) => new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Oral', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
type ExistingSubject = Extract<AccessInspectionSubject, { kind: 'member' | 'invitation' }>;
type Props = { state: WorkspaceState; workspaceId?: string; initialSubject?: ExistingSubject; onClose: () => void; onOpenMandates?: (subjectId: string) => void };

function Decision({ decision, compact = false }: { decision: AccessInspectionDecision; compact?: boolean }) {
  return <div className={'ai-decision ' + (decision.allowed ? 'ai-allowed' : 'ai-denied')}>
    <span>{decision.allowed ? <Check size={15} /> : <X size={15} />}{decision.allowed ? 'Разрешено' : 'Недоступно'}</span>
    {!!decision.reasons.length && (compact
      ? <details><summary>Причина</summary><ul>{decision.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul></details>
      : <ul>{decision.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>)}
  </div>;
}

export function AccessInspectionPanel({ state, workspaceId, initialSubject, onClose, onOpenMandates }: Props) {
  const transport=useWorkspaceTransport();
  const defaultRoot = state.entities.find(entity => ['building', 'geo_building'].includes(entity.typeId) && entity.status !== 'archived')?.id
    || state.entities.find(entity => entity.typeId !== 'organization' && entity.status !== 'archived')?.id || '';
  const [subject, setSubject] = useState<ExistingSubject | null>(initialSubject || null);
  const [role, setRole] = useState<ViewRole>('manager');
  const [organizationId, setOrganizationId] = useState('');
  const [rootIds, setRootIds] = useState<string[]>(defaultRoot ? [defaultRoot] : []);
  const [modules, setModules] = useState<SectionKey[]>(sections);
  const [endDay, setEndDay] = useState('');
  const [invalidEndDay, setInvalidEndDay] = useState(false);
  const [entityId, setEntityId] = useState(defaultRoot);
  const [rootSearch, setRootSearch] = useState('');
  const [objectSearch, setObjectSearch] = useState('');
  const [generation, setGeneration] = useState(0);
  const [result, setResult] = useState<AccessInspectionResult | null>(null);
  const [resultRequest, setResultRequest] = useState('');
  const [requestLoading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const organizations = state.entities.filter(entity => entity.typeId === 'organization');
  const roots = state.entities.filter(entity => entity.typeId !== 'organization' && entity.status !== 'archived');
  const matchingRoots = roots.filter(entity => `${entity.name} ${entity.address || ''}`.toLocaleLowerCase('ru').includes(rootSearch.toLocaleLowerCase('ru')));
  const prepared = useMemo(() => {
    try {
      if (!subject && invalidEndDay) return { error: 'Завершите ввод корректной даты окончания полномочий или очистите поле целиком.', body: '' };
      if (!subject && !rootIds.length) return { error: 'Выберите хотя бы один объект полномочий.', body: '' };
      const candidate: AccessInspectionSubject = subject || { kind: 'draft', grant: { role, organizationId: organizationId || null, entityIds: rootIds, modules, validTo: invitationExpiryFromDay(endDay, undefined) } };
      return { body: JSON.stringify({ subject: candidate, entityId: entityId || null }), error: '' };
    } catch (cause) { return { error: cause instanceof Error ? cause.message : 'Проверьте настройки расчёта.', body: '' }; }
  }, [subject, role, organizationId, rootIds, modules, endDay, invalidEndDay, entityId]);
  const requestKey = JSON.stringify([prepared.body, workspaceId, state.revision, generation]);

  useEffect(() => {
    const update = () => setGeneration(value => value + 1);
    const timer = window.setInterval(update, 60_000);
    window.addEventListener('focus', update);
    window.addEventListener('qala-access-updated', update);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', update); window.removeEventListener('qala-access-updated', update); };
  }, []);
  useEffect(() => {
    const controller = new AbortController(); let live = true;
    if (prepared.error) return () => { live = false; controller.abort(); };
    const timer = window.setTimeout(() => {
      if (!live) return;
      setResult(null); setError(''); setLoading(true); setResultRequest(requestKey);
      void transport.fetch('/api/access/inspection', {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(workspaceId ? { 'X-Qala-Workspace': workspaceId } : {}) },
        body: prepared.body, signal: controller.signal, cache: 'no-store',
      }).then(async response => {
        const data = await response.json() as AccessInspectionResult & { error?: string };
        if (!response.ok) throw new Error(data.error || 'Не удалось проверить полномочия.');
        return data as AccessInspectionResult;
      }).then(data => { if (live) setResult(data); })
        .catch(cause => { if (live && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Не удалось проверить полномочия.'); })
        .finally(() => { if (live) setLoading(false); });
    }, 200);
    return () => { live = false; window.clearTimeout(timer); controller.abort(); };
  }, [prepared.body, prepared.error, workspaceId, requestKey,transport]);

  const current = !prepared.error && resultRequest === requestKey ? result : null;
  const loading = !prepared.error && (requestLoading || resultRequest !== requestKey);
  const currentError = prepared.error || (resultRequest === requestKey ? error : '');
  const objects = current?.effective.objects.filter(object => `${object.name} ${object.id}`.toLocaleLowerCase('ru').includes(objectSearch.toLocaleLowerCase('ru'))) || [];
  const name = (id: string) => state.entities.find(entity => entity.id === id)?.name || id;
  const download = () => {
    if (!current) return;
    const content = { format: 'qala-access-inspection-v1', workspaceId, note: 'Расчёт по указанным версиям и времени. Права и приглашения не изменены. Не подтверждает вход участника или доступность файла.', ...current };
    const url = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2) + '\n'], { type: 'application/json;charset=utf-8' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `qala-access-${current.checkedAt.replace(/[:.]/g, '-')}.json`; anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };

  return <section className="ai-panel" aria-labelledby="ai-title">
    <div className="ai-heading"><div><span className="ai-eyebrow"><ShieldCheck size={16} />Управление доступом</span><h2 id="ai-title">Проверка эффективных прав</h2><p>Что участник может видеть и делать при действующих настройках пространства.</p></div><button className="button secondary" onClick={onClose}><ArrowLeft size={16} />К реестру</button></div>
    <div className="ai-notice">{subject ? 'Сведения участника загружаются заново с сервера. Изменение настроек организации может сузить ранее выданный доступ.' : 'Предварительный расчёт. Выбранные настройки не сохраняются и не создают приглашение.'}</div>
    <div className="ai-layout">
      <aside className="panel ai-settings">
        <h3>{subject ? 'Кого проверяем' : 'Будущие полномочия'}</h3>
        {subject ? <div className="ai-person"><strong>{current?.subject.label || (subject.kind === 'member' ? 'Участник пространства' : 'Приглашение')}</strong>{current && <><p>{roleLabels[current.subject.role]}</p><p>{current.subject.organizationName || 'Без организации'}</p><p>С {instant(current.subject.validFrom)}{current.subject.validTo ? ` до ${instant(current.subject.validTo)}` : ' · без конечной даты'}</p>{current.subject.version !== null && <small>Версия полномочий: {current.subject.version}</small>}</>}{subject.kind==='member'&&onOpenMandates&&<button className="button secondary small" onClick={()=>onOpenMandates(subject.id)}><ShieldCheck size={14}/>Основания и сроки полномочий</button>}<button className="button secondary small" onClick={() => setSubject(null)}>Проверить будущие полномочия</button></div> : <>
          <Field label="Роль"><select value={role} onChange={event => { const next = event.target.value as ViewRole; setRole(next); setModules(previous => previous.filter(section => roleSections[next].includes(section))); }}>{Object.entries(roleLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></Field>
          <Field label="Организация"><select value={organizationId} onChange={event => setOrganizationId(event.target.value)}><option value="">Без организации</option>{organizations.map(organization => <option key={organization.id} value={organization.id}>{organization.name}{organization.status === 'archived' ? ' · архив' : ''}</option>)}</select></Field>
          <Field label="Окончание полномочий" hint="Включительно по календарю Актау. Пусто — без конечной даты."><input type="date" max="9999-12-31" defaultValue="" aria-invalid={invalidEndDay} onInput={event => { setEndDay(event.currentTarget.value); setInvalidEndDay(!event.currentTarget.validity.valid); }} onChange={event => { setEndDay(event.currentTarget.value); setInvalidEndDay(!event.currentTarget.validity.valid); }} /></Field>
          <fieldset className="ai-picker"><legend>Объекты полномочий · {rootIds.length}</legend><input aria-label="Найти объект полномочий" placeholder="Название или адрес" value={rootSearch} onChange={event => setRootSearch(event.target.value)} /><div className="ai-root-list">{matchingRoots.map(entity => <label key={entity.id}><input type="checkbox" checked={rootIds.includes(entity.id)} onChange={event => setRootIds(previous => event.target.checked ? [...previous, entity.id] : previous.filter(id => id !== entity.id))} /><span>{entity.name}<small>{state.types.find(type => type.id === entity.typeId)?.label || entity.typeId}</small></span></label>)}{!matchingRoots.length && <p>Объекты не найдены.</p>}</div><small>Учитываются потомки и границы отдельных домов.</small></fieldset>
          <fieldset className="ai-picker"><legend>Выданные разделы</legend><div className="ai-module-list">{roleSections[role].map(section => <label key={section}><input type="checkbox" checked={modules.includes(section)} disabled={section === 'overview'} onChange={event => setModules(previous => event.target.checked ? [...previous, section] : previous.filter(value => value !== section))} />{sectionLabels[section]}</label>)}</div></fieldset>
        </>}
        <div className="ai-check-controls"><button className="button secondary" onClick={() => setGeneration(value => value + 1)} disabled={loading}><RefreshCw size={16} className={loading ? 'spin' : ''} />Обновить расчёт</button><button className="button secondary" onClick={download} disabled={!current || loading}><Download size={16} />Скачать расчёт JSON</button></div>
      </aside>
      <div className="ai-results" aria-busy={loading}>
        <section className="panel ai-object-control"><Field label="Объект для проверки"><select value={entityId} onChange={event => setEntityId(event.target.value)}><option value="">Выберите объект</option>{state.entities.map(entity => <option key={entity.id} value={entity.id}>{entity.name}{entity.status === 'archived' ? ' · архив' : ''}</option>)}</select></Field><p>Можно выбрать любой объект и увидеть причину отсутствия доступа.</p></section>
        {currentError && <p className="ai-error" role="alert">{currentError}</p>}
        {loading && <div className="panel ai-loading" role="status"><RefreshCw size={20} className="spin" />Проверяем действующие ограничения…</div>}
        {current && <>
          <section className="panel ai-summary"><div className="ai-summary-top"><h3>{current.subject.kind === 'invitation' ? 'Ожидаемый доступ после принятия' : 'Результат расчёта'}</h3><span className={'ai-state ai-state-' + current.subject.status}>{{ active: current.subject.kind === 'member' ? 'Доступ действует' : 'Доступ по расчёту', restricted: 'Есть ограничения', inactive: 'Нет действующего доступа' }[current.subject.status]}</span></div><div className="ai-counts"><div><strong>{current.effective.readableEntityCount}</strong><span>объектов для чтения</span></div><div><strong>{current.effective.editableEntityCount}</strong><span>объектов для изменения</span></div></div>{current.subject.notes.map(note => <p className="ai-note" key={note}>{note}</p>)}<p className="ai-timestamp">{instant(current.checkedAt)} · UTC+5 · ревизия пространства {current.workspaceRevision}{current.subject.version !== null ? ` · версия полномочий ${current.subject.version}` : ''}{current.assignment ? ` · закрепление v${current.assignment.version}` : ''}</p>
            <details className="ai-scope-details"><summary>Выданные настройки и действующий охват</summary><dl><dt>Выданные объекты</dt><dd>{current.configured.entityIds.map(name).join(', ') || 'Нет'}</dd><dt>Выданные разделы</dt><dd>{current.configured.modules.map(section => sectionLabels[section]).join(', ') || 'Нет'}</dd>{current.assignment && <><dt>Закрепление организации</dt><dd>{current.assignment.entityIds.map(name).join(', ')}<br />{current.assignment.modules.map(section => sectionLabels[section]).join(', ')}</dd></>}<dt>Разделы хотя бы на одном доступном объекте</dt><dd>{current.effective.modules.map(section => sectionLabels[section]).join(', ') || 'Нет'}</dd></dl></details>
          </section>
          {current.selected && <section className="panel ai-matrix"><div className="ai-section-heading"><Eye size={20} /><div><h3>{current.selected.entityName}</h3><p>Права на разделы выбранного объекта</p></div></div><div className="ai-table-wrap"><table><thead><tr><th scope="col">Раздел</th><th scope="col">Просмотр</th><th scope="col">Изменение</th></tr></thead><tbody>{current.selected.sections.map(section => <tr key={section.section}><th scope="row">{sectionLabels[section.section]}</th><td><Decision decision={section.read} compact /></td><td><Decision decision={section.edit} compact /></td></tr>)}</tbody></table></div><p className="ai-footnote">Приёмка и другие действия зависят также от конкретного задания, назначенных участников и стадии отчёта.</p></section>}
          {!!current.selected?.works.length && <section className="panel ai-record-permissions"><h3>Действия по работам объекта</h3>{current.selected.works.map(work => <details key={work.id}><summary><span>{work.title}</span><small>{workLabel[work.status]}</small></summary><div className="ai-work-actions"><div><strong>Просмотр работы</strong><Decision decision={work.read} /></div>{Object.entries(work.actions).map(([action, decision]) => <div key={action}><strong>{actionLabels[action as AccessInspectionWorkAction]}</strong><Decision decision={decision} /></div>)}</div></details>)}</section>}
          {!!current.selected?.documents.length && <section className="panel ai-record-permissions"><h3>Документы объекта</h3><p>Проверяется разрешение на чтение. Наличие файла в хранилище этим расчётом не подтверждается.</p>{current.selected.documents.map(document => <div key={document.id} className="ai-document"><strong>{document.title}</strong><Decision decision={document.read} /></div>)}</section>}
          {!!current.selected?.bankStatements.length && <section className="panel ai-record-permissions"><h3>Банковские выписки объекта</h3>{current.selected.bankStatements.map(statement => <details key={statement.id}><summary>Выписка <small>{statement.id}</small></summary><div className="ai-work-actions"><div><strong>Просмотр</strong><Decision decision={statement.read} /></div><div><strong>Сверка и изменение</strong><Decision decision={statement.edit} /></div></div></details>)}</section>}
          <section className="panel ai-objects"><h3>Фактически доступные объекты</h3><div className="ai-search"><Search size={16} /><input aria-label="Поиск среди доступных объектов" placeholder="Название или ID" value={objectSearch} onChange={event => setObjectSearch(event.target.value)} /></div>{objects.length ? <div className="ai-object-list">{objects.map(object => <button key={object.id} className={object.id === entityId ? 'ai-object-selected' : ''} onClick={() => setEntityId(object.id)}><span>{object.name}</span><small>{object.readSections.length} разделов · {object.editSections.length} для изменения</small></button>)}</div> : <p>{objectSearch ? 'По этому запросу объектов нет.' : 'Объектов с доступными разделами нет.'}</p>}</section>
        </>}
      </div>
    </div>
  </section>;
}
