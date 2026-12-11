'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import { useEffect, useState } from 'react';
import { Building2, Check, CircleHelp, FileCheck2, LoaderCircle, RefreshCw, Settings2, Users } from 'lucide-react';
import type { WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import { accessCalendarDay, organizationSetupStatus, type OrganizationAccessOverview, type OrganizationReadiness } from '@/lib/organization-onboarding';
import { date } from './ui-helpers';
import './organization-setup.css';

export interface OrganizationSetupPanelProps {
  state: WorkspaceState;
  meta: WorkspaceMeta;
  organizationId?: string;
  workspaceId?: string;
  onCreateOrganization?: () => void;
  onEditAssignment?: (organizationId: string) => void;
  onOpenAccess?: (organizationId: string) => void;
  onOpenOrganization?: (organizationId: string) => void;
  busy?: boolean;
}

const statusLabels: Record<OrganizationReadiness, string> = {
  missing_organization: 'Нужна карточка организации',
  organization_archived: 'Организация в архиве',
  missing_assignment: 'Нужно закрепить объекты',
  assignment_invalid: 'Проверьте закрепление',
  assignment_scheduled: 'Ожидает начала полномочий',
  assignment_expired: 'Срок закрепления истёк',
  assignment_revoked: 'Закрепление отозвано',
  members_loading: 'Проверяем подключение сотрудников',
  members_unknown: 'Нужно проверить сотрудников',
  members_needed: 'Нужно подключить сотрудников',
  ready: 'Подключение настроено',
};

export default function OrganizationSetupPanel(props: OrganizationSetupPanelProps) {
  return props.meta.isOwner === true || props.meta.role === 'owner' ? <OwnerOrganizationSetup {...props}/> : <PersonalWorkspaceConditions {...props}/>;
}

function PersonalWorkspaceConditions({ state, meta }: OrganizationSetupPanelProps) {
  const houseNames = (meta.assignedEntityIds || []).map(id => state.entities.find(entity => entity.id === id)).filter(entity => !!entity);
  const sections = [...new Set(Object.values(meta.permissions || {}).flatMap(permission => permission.read))];
  return <section className="panel organization-setup" aria-label="Условия работы выбранного представительства"><h3>Ваше подключение к рабочему кабинету</h3><dl><div><dt>Выбранная организация</dt><dd>{meta.organizationName || 'Организация не назначена'}</dd></div><div><dt>Личное представительство</dt><dd>{meta.membershipId ? `Подключено · версия ${meta.membershipVersion ?? 'не загружена'}` : 'Не выбрано'}</dd></div><div><dt>Разрешённый охват</dt><dd>{houseNames.length ? houseNames.map(entity => entity!.name).join(', ') : 'Названия закреплённых объектов недоступны в этой проекции'}</dd></div><div><dt>Доступные разделы</dt><dd>{sections.length ? sections.join(', ') : 'Не загружены'}</dd></div><div><dt>Срок технического доступа</dt><dd>Проверяется сервером при каждом запросе. Конечная дата в этой проекции не загружена; уточните её у владельца пространства.</dd></div><div><dt>Основания полномочий</dt><dd>{meta.mandates ? 'Доступны в отдельном реестре; их рассмотрение не выдаёт технические права.' : 'Сведения реестра недоступны в выбранном охвате.'}</dd></div><div><dt>Внутренние события</dt><dd>{meta.workInbox || meta.requests || meta.cityIncidents ? 'Доступные события открываются через «Мою работу» и очередь инцидентов.' : 'Очередь событий не загружена в эту проекцию.'}</dd></div></dl><p className="os-access-note">Независимый аккаунт → выбранное представительство → один или несколько доступных домов → очередь → исходное дело → подтверждённый результат → оперативная сводка. Юридическая функция председателя и техническая роль различаются; несколько домов в кабинете не подтверждают допустимость их объединения в ОСИ.</p></section>;
}

function OwnerOrganizationSetup({ state, meta, organizationId = '', workspaceId, onCreateOrganization, onEditAssignment, onOpenAccess, onOpenOrganization, busy = false }: OrganizationSetupPanelProps) {
  const transport=useWorkspaceTransport();
  const currentWorkspace = workspaceId || meta.workspaceId || '';
  const [access, setAccess] = useState<{ workspaceId: string; data: OrganizationAccessOverview } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const update = () => { setNow(new Date().toISOString()); setRefresh(value => value + 1); };
    const timer = window.setInterval(() => setNow(new Date().toISOString()), 60_000);
    window.addEventListener('focus', update);
    window.addEventListener('qala-access-updated', update);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', update); window.removeEventListener('qala-access-updated', update); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true); setError('');
    void transport.fetch('/api/access', { headers: currentWorkspace ? { 'X-Qala-Workspace': currentWorkspace } : {}, cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const body = await response.json() as OrganizationAccessOverview & { error?: string };
        if (!response.ok) throw new Error(body.error || 'Не удалось получить сведения о сотрудниках.');
        if (!Array.isArray(body.members) || !Array.isArray(body.invitations)) throw new Error('Сведения о сотрудниках неполные. Повторите загрузку.');
        return body;
      })
      .then(data => { if (active) setAccess({ workspaceId: currentWorkspace, data }); })
      .catch(cause => { if (active && !controller.signal.aborted) { setAccess(null); setError(cause instanceof Error ? cause.message : 'Не удалось получить сведения о сотрудниках.'); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [currentWorkspace, state.revision, refresh,transport]);
  const information = access?.workspaceId === currentWorkspace ? access.data : null;
  const setup = organizationSetupStatus(state, organizationId, information, now);
  const organizationReady = !!setup.organization && setup.organization.status !== 'archived';
  const assignmentReady = setup.assignmentStatus === 'active' && setup.status !== 'assignment_invalid';
  const membersReady = !!setup.workingMembers.length;
  const complete = setup.status === 'ready';
  const completed = Number(organizationReady) + Number(assignmentReady && organizationReady) + Number(membersReady && assignmentReady && organizationReady);
  const countPrefix = setup.membersIncomplete ? 'Не менее ' : '';
  const status = error && setup.status === 'members_loading' ? 'Не удалось проверить сотрудников' : statusLabels[setup.status];

  return <section className="panel organization-setup" aria-label="Подключение организации">
    <div className="os-heading"><div><p className="os-eyebrow">Подключение организации</p><h3>{status}</h3></div><div className="os-heading-actions"><span className={'os-progress ' + (complete ? 'ready' : '')}>{completed} из 3 шагов</span><button className="button secondary small" type="button" disabled={loading || busy} onClick={() => { setNow(new Date().toISOString()); setRefresh(value => value + 1); }}><RefreshCw size={16} className={loading ? 'spin' : ''}/>Обновить</button></div></div>
    <ol className="os-steps">
      <li className={organizationReady ? 'complete' : 'pending'}><span className="os-step-icon">{organizationReady ? <Check size={19}/> : <Building2 size={19}/>}</span><div><h4>Карточка организации</h4><p>{setup.organization?.name || 'Укажите организацию и сведения о ней.'}</p>{setup.organization?.status === 'archived' && <p className="os-attention">Для подключения нужна действующая организация.</p>}{setup.organization && onOpenOrganization ? <button className="text-button" type="button" onClick={() => onOpenOrganization(setup.organization!.id)}>Открыть карточку</button> : onCreateOrganization && <button className="text-button" type="button" disabled={busy} onClick={onCreateOrganization}>Создать организацию</button>}</div></li>
      <li className={assignmentReady && organizationReady ? 'complete' : 'pending'}><span className="os-step-icon">{assignmentReady && organizationReady ? <Check size={19}/> : <FileCheck2 size={19}/>}</span><div><h4>Объекты и основание</h4><p>{setup.assignment ? `${setup.roots.length} закреплённых объектов · ${setup.assignment.modules.length} разделов` : 'Закрепите дома, помещения или оборудование и укажите основание.'}</p>{setup.assignment && <p className="os-secondary">С {date(accessCalendarDay(setup.assignment.validFrom))}{setup.assignment.validTo ? ` по ${date(accessCalendarDay(setup.assignment.validTo, true))}` : ' · без конечной даты'}</p>}{setup.assignment?.source && <details className="os-basis"><summary>Основание закрепления</summary><p>{setup.assignment.source}</p></details>}{onEditAssignment && <button className="text-button" type="button" disabled={busy || !organizationReady} onClick={() => onEditAssignment(organizationId)}><Settings2 size={14}/>{setup.assignment ? 'Проверить закрепление' : 'Закрепить объекты'}</button>}</div></li>
      <li className={membersReady && assignmentReady && organizationReady ? 'complete' : 'pending'}><span className="os-step-icon">{membersReady && assignmentReady && organizationReady ? <Check size={19}/> : <Users size={19}/>}</span><div><h4>Сотрудники и права</h4>{!information ? <p>{loading ? <><LoaderCircle size={15} className="spin"/>Загружаем сведения…</> : 'Сведения о сотрудниках пока недоступны.'}</p> : <><p>{membersReady ? `${countPrefix}${setup.workingMembers.length} сотрудников с рабочими полномочиями` : setup.membersIncomplete ? 'В загруженной части списка сотрудники с рабочими полномочиями не найдены.' : 'Сотрудники с рабочими полномочиями ещё не подключены.'}</p>{setup.pendingInvitations.length > 0 && <p className="os-secondary">{setup.invitationsIncomplete ? 'Не менее ' : ''}{setup.pendingInvitations.length} приглашений ожидают принятия</p>}{!membersReady && setup.activeMembers.length > 0 && <p className="os-secondary">Подключённые участники имеют доступ только к просмотру.</p>}</>}{onOpenAccess && <button className="text-button" type="button" disabled={busy || !organizationReady || !assignmentReady} onClick={() => onOpenAccess(organizationId)}>{membersReady ? 'Подключить сотрудника' : 'Пригласить сотрудника'}</button>}</div></li>
    </ol>
    {error && <p className="os-error" role="alert">{error}</p>}
    <div className={'os-result ' + (complete ? 'ready' : '')}>{complete ? <Check size={19}/> : <CircleHelp size={19}/>}<p>{complete ? 'Объекты и рабочие полномочия настроены. Следующий шаг — назначить сотрудникам задания и проверяющих.' : setup.status === 'assignment_scheduled' ? 'Полномочия начнут действовать в указанный срок. После этого можно подключить сотрудников.' : setup.status === 'assignment_revoked' ? 'Для продолжения работы оформите новое действующее закрепление с основанием.' : setup.status === 'assignment_expired' ? 'Проверьте основание обслуживания и обновите срок закрепления.' : 'Завершите доступные шаги. Приглашение считается подключением после его принятия сотрудником.'}</p></div>
    <p className="os-access-note">Доступ к размещённому сайту предоставляется отдельно. Для рабочего кабинета сотрудник выбирает личное представительство с нужными домами, разделами и сроком. Основания полномочий хранятся и рассматриваются в отдельном реестре; реестр сам не выдаёт права. Доступные внутренние события открываются через «Мою работу» и очередь инцидентов.</p>
  </section>;
}
