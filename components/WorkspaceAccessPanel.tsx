'use client';
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Building2, Check, Copy, KeyRound, LoaderCircle, Plus, ShieldCheck, Users, X, Mail, Link2, RefreshCw, Search, Pencil, FileText } from 'lucide-react';
import type { SectionKey, ViewRole, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import type { InviteInput, MemberGrantInput, WorkspaceChoice, WorkspaceInvitation, WorkspaceMembership } from '@/lib/membership-contracts';
import type { AccessRegistryKind, AccessRegistryPage } from '@/lib/access-registry-contracts';
import { date, Empty, Field, Modal, plural } from './ui-helpers';
import { AccessInspectionPanel } from './AccessInspectionPanel';
import { inScope, isAccessPeriodActive } from '@/lib/access';
import { accessCalendarDay, assignmentReadiness, assignmentScopeSignature, invitationExpiryFromDay, invitationIsPending, memberExpiryFromDay, membershipReadiness } from '@/lib/organization-onboarding';
import './workspace-access.css';
import { useWorkspaceTransport } from './WorkspaceContext';

const roleLabels:Record<ViewRole,string>={operator:'Оператор города',manager:'Управление организацией',lift:'Лифтовая организация',resident:'Житель',public:'Наблюдатель'};
const moduleLabels:Record<SectionKey,string>={overview:'Обзор',technical:'Техническая часть',utilities:'Коммунальные услуги',condition:'Состояние',facade:'Фасад и территория',finance:'Финансы',works:'Работы',documents:'Документы',relations:'Связи',history:'История'};
const moduleIds=Object.keys(moduleLabels) as SectionKey[];
const roleModules:Record<ViewRole,SectionKey[]>={operator:moduleIds,manager:moduleIds,lift:['overview','technical','utilities','condition','works','documents','history'],resident:['overview','technical','utilities','condition','facade','finance','works','documents'],public:['overview','utilities','condition']};
function workspaceHeaders(workspaceId?:string):Record<string,string>{return workspaceId?{'X-Qala-Workspace':workspaceId}:{}}
const accessDay=accessCalendarDay;
class AccessRequestError extends Error {
  constructor(message:string,readonly status:number){super(message);}
}
async function responseJson<T>(response:Response):Promise<T>{const data=await response.json() as T&{error?:string};if(!response.ok)throw new AccessRequestError(data.error||'Не удалось выполнить запрос.',response.status);return data;}

type RegistryItem<K extends AccessRegistryKind>=K extends 'members'?WorkspaceMembership:WorkspaceInvitation;
type RegistryState<K extends AccessRegistryKind>={queryKey:string;items:RegistryItem<K>[];nextCursor:string|null;hasMore:boolean;loaded:boolean;loading:boolean;loadingMore:boolean;error:string;failedCursor:string|null};
function emptyRegistry<K extends AccessRegistryKind>(queryKey:string):RegistryState<K>{return {queryKey,items:[],nextCursor:null,hasMore:false,loaded:false,loading:false,loadingMore:false,error:'',failedCursor:null};}

function useAccessRegistry<K extends AccessRegistryKind>(kind:K,workspaceId:string|undefined,organizationFilter:string,search:string,refreshVersion:number,enabled:boolean){
  const transport=useWorkspaceTransport();
  const queryKey=JSON.stringify([workspaceId||'',kind,organizationFilter,search]);
  const [records,setRecords]=useState<RegistryState<K>>(()=>({...emptyRegistry<K>(queryKey),loading:enabled}));
  const request=useRef<{epoch:number;controller:AbortController|null}>({epoch:0,controller:null});
  const load=useCallback(async(cursor:string|null=null)=>{
    if(!enabled)return;
    const epoch=++request.current.epoch;
    request.current.controller?.abort();
    const controller=new AbortController();
    request.current.controller=controller;
    setRecords(previous=>({...((previous.queryKey===queryKey)?previous:emptyRegistry<K>(queryKey)),loading:true,loadingMore:!!cursor,error:'',failedCursor:null}));
    const query=new URLSearchParams({kind,limit:'40'});
    if(organizationFilter!=='all')query.set('organizationId',organizationFilter);
    if(search)query.set('search',search);
    if(cursor)query.set('cursor',cursor);
    try{
      const page=await responseJson<AccessRegistryPage>(await transport.fetch('/api/access?'+query.toString(),{headers:workspaceHeaders(workspaceId),cache:'no-store',signal:controller.signal}));
      if(controller.signal.aborted||epoch!==request.current.epoch)return;
      if(page.kind!==kind)throw new Error('Получен ответ другого реестра. Повторите загрузку.');
      const incoming=page.items as RegistryItem<K>[];
      setRecords(previous=>{
        if(previous.queryKey!==queryKey)return previous;
        const items=cursor?Array.from(new Map([...previous.items,...incoming].map(item=>[item.id,item])).values()):incoming;
        return {...previous,items,nextCursor:page.nextCursor,hasMore:page.hasMore,loaded:true,loading:false,loadingMore:false,error:'',failedCursor:null};
      });
    }catch(cause){
      if(controller.signal.aborted||epoch!==request.current.epoch)return;
      setRecords(previous=>previous.queryKey===queryKey?{...previous,loading:false,loadingMore:false,error:cause instanceof Error?cause.message:'Не удалось загрузить реестр.',failedCursor:cursor}:previous);
    }
  },[enabled,kind,organizationFilter,queryKey,search,workspaceId,transport]);
  useEffect(()=>{
    void load();
    const activeRequest=request.current;
    return()=>{activeRequest.epoch++;activeRequest.controller?.abort();};
  },[load,refreshVersion]);
  // A changed filter must never render the preceding query's rows while its
  // replacement request is waiting for the effect or the network.
  const current=records.queryKey===queryKey?records:{...emptyRegistry<K>(queryKey),loading:enabled};
  return {...current,loadMore:()=>{if(!current.loading&&current.hasMore&&current.nextCursor)void load(current.nextCursor);},retry:()=>{if(!current.loading)void load(current.failedCursor);}};
}

function RegistryFooter({count,loading,loadingMore,loaded,hasMore,error,onMore,onRetry}:{count:number;loading:boolean;loadingMore:boolean;loaded:boolean;hasMore:boolean;error:string;onMore:()=>void;onRetry:()=>void}){
  return <div className="wa-registry-footer"><p role="status" aria-live="polite"><strong>Загружено: {count}</strong><span>{loading?(loadingMore?'Загружаем следующую страницу…':'Обновляем сведения…'):error?'Загрузка не завершена.':loaded?(hasMore?'Есть ещё записи по выбранным условиям.':'Все найденные записи загружены.'):'Ожидаем сведения.'}</span></p>{error?<button className="button secondary" disabled={loading} onClick={onRetry}><RefreshCw size={16}/>Повторить загрузку</button>:hasMore&&<button className="button secondary" disabled={loading} onClick={onMore}>{loadingMore?<LoaderCircle size={16} className="spin"/>:<Plus size={16}/>}Показать ещё</button>}</div>;
}

export function WorkspaceSwitcher({currentWorkspaceId,currentMembershipId,onChange}:{currentWorkspaceId?:string;currentMembershipId?:string|null;onChange:(id:string,membershipId?:string|null)=>void}) {
  const[choices,setChoices]=useState<WorkspaceChoice[]>([]);const[error,setError]=useState('');
  useEffect(()=>{let live=true;const load=()=>{void fetch('/api/workspaces').then(r=>responseJson<{workspaces:WorkspaceChoice[]}>(r)).then(r=>{if(live){setChoices(r.workspaces);setError('')}}).catch(e=>{if(live)setError(e.message)})};load();window.addEventListener('qala-workspaces-updated',load);return()=>{live=false;window.removeEventListener('qala-workspaces-updated',load)}},[currentWorkspaceId]);
  const workspace=choices.find(choice=>choice.id===currentWorkspaceId);
  const contexts=workspace?.contexts||[];
  return <div className="workspace-switcher"><label><span>Рабочее пространство</span><select aria-label="Выбор рабочего пространства" value={currentWorkspaceId||''} onChange={e=>{const choice=choices.find(item=>item.id===e.target.value);onChange(e.target.value,choice?.contexts?.length===1?choice.contexts[0].membershipId:undefined)}}><option value="" disabled>Выберите пространство</option>{choices.map(c=><option key={c.id} value={c.id}>{c.name} · {c.role==='owner'?'моё':'участник'}</option>)}</select></label>{contexts.length>0&&<label><span>От имени организации</span><select aria-label="Выбор представительства" value={currentMembershipId||''} onChange={e=>onChange(currentWorkspaceId||'',e.target.value||null)}>{!contexts.some(context=>(context.membershipId||'')===(currentMembershipId||''))&&<option value="" disabled>Выберите представительство</option>}{contexts.map(context=><option key={context.membershipId||'owner'} value={context.membershipId||''}>{context.organizationName||(context.role==='owner'?'Владелец пространства':'Личное представительство')}</option>)}</select></label>}<small>Переключение закрывает открытые формы. Несохранённые изменения не переносятся.</small>{error&&<small role="alert">{error}</small>}</div>;
}

type AccessPanelProps={state:WorkspaceState;meta:WorkspaceMeta;workspaceId?:string;onRefresh:()=>void;initialOrganizationId?:string;onWorkspaceChange?:(id:string,membershipId?:string|null)=>void;onOpenMandates?:(subjectId:string)=>void;isContextCurrent?:()=>boolean};
const subscribeClientReady=()=>()=>{};
const clientReady=()=>true;
const serverReady=()=>false;
function invitationFromHash(){return window.location.hash.match(/^#invite=([a-f0-9]{64})$/)?.[1]||''}
export function WorkspaceAccessPanel(props:AccessPanelProps) {
  // The child mounts only on the client, so its URL initializer cannot disagree
  // with server markup during hydration.
  const ready=useSyncExternalStore(subscribeClientReady,clientReady,serverReady);
  return ready?<WorkspaceAccessContent key={(props.workspaceId||'')+':'+(props.meta.membershipId||'')+':'+(props.initialOrganizationId||'')} {...props}/>:<section className="panel wa-self" aria-busy="true"><p>Загружаем сведения о доступе…</p></section>;
}
function WorkspaceAccessContent({state,meta,workspaceId,onRefresh,initialOrganizationId,onWorkspaceChange,onOpenMandates,isContextCurrent}:AccessPanelProps) {
  const transport=useWorkspaceTransport();
  const accessMounted=useRef(true),acceptRequest=useRef<AbortController|null>(null);
  useEffect(()=>{accessMounted.current=true;return()=>{accessMounted.current=false;acceptRequest.current?.abort();};},[]);
  const [organizationFilter,setOrganizationFilter]=useState(initialOrganizationId||'all');
  const [personSearch,setPersonSearch]=useState('');
  const [searchQuery,setSearchQuery]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [creating,setCreating]=useState(()=>(meta.isOwner??meta.role==='owner')&&!!initialOrganizationId);
  const [editingMember,setEditingMember]=useState<WorkspaceMembership|null>(null);
  const [now,setNow]=useState(()=>new Date().toISOString());
  const [initialInviteToken]=useState(invitationFromHash);
  const [accepting,setAccepting]=useState(!!initialInviteToken);
  const [token,setToken]=useState(initialInviteToken);
  const [newInvite,setNewInvite]=useState<{token:string;invitation:WorkspaceInvitation}|null>(null);
  const [copied,setCopied]=useState(false);
  const [copyError,setCopyError]=useState('');
  const [refreshVersion,setRefreshVersion]=useState(0);
  const [inspection,setInspection]=useState<{subject?:{kind:'member'|'invitation';id:string}}|null>(null);
  const inspectorRef=useRef<HTMLDivElement>(null);
  const inspectButtonRef=useRef<HTMLButtonElement>(null);
  const inspectionId=useId();
  const isOwner=meta.isOwner??meta.role==='owner';
  const memberRegistry=useAccessRegistry('members',workspaceId,organizationFilter,searchQuery,refreshVersion,isOwner);
  const invitationRegistry=useAccessRegistry('invitations',workspaceId,organizationFilter,searchQuery,refreshVersion,isOwner);
  const members=memberRegistry.items;
  const invites=invitationRegistry.items;
  const loadingAccess=memberRegistry.loading||invitationRegistry.loading;
  const searchPending=personSearch.trim().toLowerCase()!==searchQuery;
  const filtered=organizationFilter!=='all'||!!searchQuery;
  const refresh=()=>{setNow(new Date().toISOString());setRefreshVersion(version=>version+1);};
  const accessUpdated=()=>window.dispatchEvent(new Event('qala-access-updated'));

  useEffect(()=>{
    const timer=window.setTimeout(()=>setSearchQuery(personSearch.trim().toLowerCase()),300);
    return()=>window.clearTimeout(timer);
  },[personSearch]);
  useEffect(()=>{const timer=window.setInterval(()=>setNow(new Date().toISOString()),60_000);return()=>window.clearInterval(timer);},[]);
  useEffect(()=>{
    const update=()=>{setNow(new Date().toISOString());setRefreshVersion(version=>version+1);};
    window.addEventListener('focus',update);
    window.addEventListener('qala-access-updated',update);
    return()=>{window.removeEventListener('focus',update);window.removeEventListener('qala-access-updated',update);};
  },[]);
  useEffect(()=>{
    if(initialInviteToken&&invitationFromHash()===initialInviteToken)window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search);
  },[initialInviteToken]);
  useEffect(()=>{
    if(inspection){inspectorRef.current?.focus({preventScroll:true});inspectorRef.current?.scrollIntoView({block:'start'});}
  },[inspection]);
  const closeInspection=()=>{
    setInspection(null);
    window.requestAnimationFrame(()=>inspectButtonRef.current?.focus());
  };
  const copyCode=async()=>{
    if(!newInvite)return;
    setCopyError('');setCopied(false);
    try{if(!navigator.clipboard?.writeText)throw new Error('Clipboard unavailable');await navigator.clipboard.writeText(newInvite.token);setCopied(true);}
    catch{setCopyError('Не удалось скопировать код автоматически. Выделите его в поле выше и скопируйте вручную.');}
  };
  const create=async(input:InviteInput)=>{
    setBusy(true);setError('');
    try{
      const result=await responseJson<{token:string;invitation:WorkspaceInvitation}>(await transport.fetch('/api/access',{method:'POST',headers:{...workspaceHeaders(workspaceId),'Content-Type':'application/json'},body:JSON.stringify({action:'invitation.create',invitation:input})}));
      setCreating(false);setNewInvite(result);setCopied(false);setCopyError('');accessUpdated();
    }catch(cause){setError((cause as Error).message);}
    finally{setBusy(false);}
  };
  const revoke=async(kind:'member'|'invitation',id:string,expectedVersion?:number)=>{
    setBusy(true);setError('');
    try{
      await responseJson(await transport.fetch('/api/access',{method:'POST',headers:{...workspaceHeaders(workspaceId),'Content-Type':'application/json'},body:JSON.stringify({action:kind+'.revoke',id,...(kind==='member'?{expectedVersion}:{})})}));
      accessUpdated();onRefresh();
    }catch(cause){
      if(kind==='member'&&cause instanceof AccessRequestError&&cause.status===409){
        setError('Полномочия участника изменились после загрузки. Отзыв не выполнен. Запрашиваем актуальные сведения; проверьте участника перед повторным отзывом.');
        accessUpdated();onRefresh();
      }else setError(cause instanceof Error?cause.message:'Не удалось отозвать полномочия.');
    }finally{setBusy(false);}
  };
  const accept=async(event:FormEvent)=>{
    if(!accessMounted.current||isContextCurrent?.()===false||acceptRequest.current)return;
    event.preventDefault();const controller=new AbortController();acceptRequest.current=controller;setBusy(true);setError('');
    const current=()=>accessMounted.current&&!controller.signal.aborted&&isContextCurrent?.()!==false;
    try{
      const accepted=await responseJson<{workspaceId:string;membershipId:string}>(await fetch('/api/invitations/accept',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:token.trim()}),signal:controller.signal}));
      if(!current())return;
      setAccepting(false);setToken('');window.dispatchEvent(new Event('qala-workspaces-updated'));accessUpdated();
      if(onWorkspaceChange)onWorkspaceChange(accepted.workspaceId,accepted.membershipId);else onRefresh();
    }catch(cause){if(current())setError((cause as Error).message);}
    finally{if(acceptRequest.current===controller){acceptRequest.current=null;if(current())setBusy(false);}}
  };
  const readiness=useMemo(()=>new Map(members.map(member=>[member.id,membershipReadiness(state,member,now)])),[members,state,now]);
  const active=(member:WorkspaceMembership)=>readiness.get(member.id)==='active';
  const memberStatus=(member:WorkspaceMembership)=>({active:'Действует',revoked:'Доступ отозван',scheduled:'Ожидает начала',expired:'Срок истёк',organization_inactive:'Организация не действует',assignment_inactive:'Закрепление не действует',scope_missing:'Нет доступных объектов'}[readiness.get(member.id)||'scope_missing']);
  const organizations=state.entities.filter(entity=>entity.typeId==='organization');

  return <div className="wa-panel">
    <section className="panel wa-intro">
      <ShieldCheck size={32} aria-hidden="true"/>
      <div><h2>Сотрудники и доступ</h2><p>Подключайте сотрудников к организациям, выбирайте их объекты, разделы и срок полномочий. Проверяйте доступ к нужному объекту перед началом работы.</p><span className="wa-badge">{isOwner?'Вы — владелец пространства':'Вы — участник пространства'}</span></div>
      <div className="wa-actions">
        {isOwner&&<><button ref={inspectButtonRef} className="button secondary" aria-expanded={!!inspection} aria-controls={inspection?inspectionId:undefined} onClick={()=>setInspection({})}><ShieldCheck size={16}/>Проверить права</button><button className="button primary" onClick={()=>{setError('');setCreating(true);}}><Plus size={16}/>Пригласить участника</button></>}
        <button className="button secondary" onClick={()=>{setError('');setAccepting(true);}}><KeyRound size={16}/>Ввести код приглашения</button>
      </div>
    </section>
    <details className="wa-hosting-note"><summary>Правовая функция и доступ в приложении</summary><p>Роль «Управление организацией» определяет действия в QALA. Избрание председателя ОСИ, договор управляющего, собственность и представительство подтверждаются своими основаниями. Закрепление домов и срок доступа должны соответствовать этим основаниям. Одно представительство связано с одной организацией и её домами. У аккаунта могут быть отдельные представительства нескольких организаций; для работы выбирается одно из них.</p><p><a href="https://old.adilet.zan.kz/rus/docs/Z970000094_" target="_blank" rel="noopener noreferrer">Закон РК «О жилищных отношениях»: статьи 49, 51-1, 51-3 и 51-4</a></p></details>
    <details className="wa-hosting-note"><summary>Подключение сотрудника</summary><p>Приглашение в рабочее пространство не предоставляет доступ к приватному сайту. Сначала предоставьте сотруднику доступ к сайту, затем передайте код приглашения. Он войдёт через свой аккаунт ChatGPT с указанным email и получит назначенные объекты. Код передаётся самостоятельно.</p></details>
    {error&&!creating&&!accepting&&<div className="wa-error wa-action-error" role="alert"><span>{error}</span><button type="button" aria-label="Закрыть сообщение об ошибке" onClick={()=>setError('')}><X size={18}/></button></div>}
    {isOwner?inspection?<div ref={inspectorRef} id={inspectionId} tabIndex={-1} className="wa-inspector-view" role="region" aria-label="Проверка полномочий">
      <AccessInspectionPanel key={inspection.subject?inspection.subject.kind+':'+inspection.subject.id:'draft'} state={state} workspaceId={workspaceId} initialSubject={inspection.subject} onClose={closeInspection} onOpenMandates={onOpenMandates}/>
    </div>:<>
      <section className="panel wa-access-filters">
        <Field label="Организация"><select aria-label="Фильтр сотрудников по организации" value={organizationFilter} onChange={event=>setOrganizationFilter(event.target.value)}><option value="all">Все организации</option><option value="none">Без организации</option>{organizations.map(organization=><option key={organization.id} value={organization.id}>{organization.name}{organization.status==='archived'?' · в архиве':''}</option>)}</select></Field>
        <Field label="Найти по email"><div className="wa-search"><Search size={16} aria-hidden="true"/><input type="search" value={personSearch} onChange={event=>setPersonSearch(event.target.value)} placeholder="Email или его часть…" maxLength={254} aria-label="Поиск по email во всём реестре"/></div></Field>
        <button className="button secondary" disabled={loadingAccess||busy||searchPending} onClick={refresh}><RefreshCw size={16} className={loadingAccess?'spin':''}/>Обновить</button>
      </section>
      <p className="wa-registry-note" role="status">{searchPending?'Применяем поиск по email…':'Поиск и фильтр организации применяются ко всему реестру. Участники и приглашения загружаются отдельными страницами.'}</p>
      <p className="wa-grant-note">В карточках указаны <strong>выданные настройки</strong>. Действующие права зависят также от роли, срока и закрепления организации. Кнопка «Проверить права» покажет доступ к выбранному объекту.</p>

      <section className="panel wa-registry" aria-labelledby={inspectionId+'-members'} aria-busy={memberRegistry.loading}>
        <div className="panel-heading"><div><h2 id={inspectionId+'-members'}><Users size={20} aria-hidden="true"/>Участники пространства</h2><p>Роль, выданная область ответственности и срок действия</p></div></div>
        {memberRegistry.error&&<p className="wa-error" role="alert">{memberRegistry.error}{members.length>0&&' Уже загруженные записи сохранены.'}</p>}
        {members.length?<div className="wa-records">{members.map(member=><article key={member.id} className={!active(member)?'wa-inactive':''}>
          <div className="wa-person"><span className="wa-avatar" aria-hidden="true">{member.email[0]?.toUpperCase()}</span><div><strong>{member.email}</strong><p>{roleLabels[member.role]}{member.organizationId?' · '+(organizations.find(organization=>organization.id===member.organizationId)?.name||'Организация'):''}</p></div><span className="wa-badge">{memberStatus(member)}</span></div>
          <Scope state={state} ids={member.entityIds} modules={member.modules}/>
          <div className="wa-record-footer"><span>С {date(accessDay(member.validFrom))} · {member.validTo?'по '+date(accessDay(member.validTo,true)):'без конечной даты'}{member.revokedAt?' · отозван '+date(accessDay(member.revokedAt)):''}</span><div className="wa-record-actions">
            {!member.revokedAt&&isAccessPeriodActive(member.validFrom,member.validTo,now)&&<button className="button secondary small" disabled={busy||memberRegistry.loading} aria-label={'Изменить полномочия участника '+member.email} onClick={()=>setEditingMember(member)}><Pencil size={14}/>Изменить полномочия</button>}
            {onOpenMandates&&<button className="button secondary small" onClick={()=>onOpenMandates(member.id)}><FileText size={14}/>Основания полномочий</button>}
            <button className="button secondary small" aria-label={'Проверить права участника '+member.email} onClick={()=>setInspection({subject:{kind:'member',id:member.id}})}><ShieldCheck size={14}/>Проверить права</button>
            {!member.revokedAt&&<button className="button secondary small" disabled={busy||memberRegistry.loading} aria-label={'Отозвать доступ участника '+member.email} onClick={()=>void revoke('member',member.id,member.version)}><X size={14}/>Отозвать доступ</button>}
          </div></div>
        </article>)}</div>:memberRegistry.loading?<p className="wa-empty">Загружаем участников…</p>:memberRegistry.error?<p className="wa-empty">Сведения об участниках недоступны. Повторите загрузку.</p>:<Empty title={filtered?'Участники не найдены':'Участники ещё не подключены'} text={filtered?'По выбранной организации и email участников нет. Измените условия поиска.':'Создайте приглашение, укажите email, роль и объекты. Код сможет использовать только аккаунт с указанным email.'}/>}
        <RegistryFooter count={members.length} loading={memberRegistry.loading} loadingMore={memberRegistry.loadingMore} loaded={memberRegistry.loaded} hasMore={memberRegistry.hasMore} error={memberRegistry.error} onMore={memberRegistry.loadMore} onRetry={memberRegistry.retry}/>
      </section>

      <section className="panel wa-registry" aria-labelledby={inspectionId+'-invitations'} aria-busy={invitationRegistry.loading}>
        <div className="panel-heading"><div><h2 id={inspectionId+'-invitations'}><Mail size={20} aria-hidden="true"/>Приглашения</h2><p>Однократный код действует до семи дней</p></div></div>
        {invitationRegistry.error&&<p className="wa-error" role="alert">{invitationRegistry.error}{invites.length>0&&' Уже загруженные записи сохранены.'}</p>}
        {invites.length?<div className="wa-records">{invites.map(invitation=><article key={invitation.id} className={invitationIsPending(invitation,now)?'':'wa-inactive'}>
          <div className="wa-person"><Mail size={20} aria-hidden="true"/><div><strong>{invitation.email}</strong><p>{roleLabels[invitation.role]}{invitation.organizationId?' · '+(organizations.find(organization=>organization.id===invitation.organizationId)?.name||'Организация'):''}</p></div><span className="wa-badge">{invitation.revokedAt?'Отозвано':invitation.acceptedAt?'Принято':invitationIsPending(invitation,now)?'Ожидает входа':'Истекло'}</span></div>
          <Scope state={state} ids={invitation.entityIds} modules={invitation.modules}/>
          <div className="wa-record-footer"><span>Код действителен до {date(accessDay(invitation.expiresAt))}</span><div className="wa-record-actions">
            <button className="button secondary small" aria-label={'Проверить права приглашения для '+invitation.email} onClick={()=>setInspection({subject:{kind:'invitation',id:invitation.id}})}><ShieldCheck size={14}/>Проверить права</button>
            {invitationIsPending(invitation,now)&&<button className="button secondary small" disabled={busy||invitationRegistry.loading} aria-label={'Отозвать приглашение для '+invitation.email} onClick={()=>void revoke('invitation',invitation.id)}><X size={14}/>Отозвать приглашение</button>}
          </div></div>
        </article>)}</div>:invitationRegistry.loading?<p className="wa-empty">Загружаем приглашения…</p>:invitationRegistry.error?<p className="wa-empty">Сведения о приглашениях недоступны. Повторите загрузку.</p>:<p className="wa-empty">{filtered?'Приглашения по выбранной организации и email не найдены.':'Нет созданных приглашений.'}</p>}
        <RegistryFooter count={invites.length} loading={invitationRegistry.loading} loadingMore={invitationRegistry.loadingMore} loaded={invitationRegistry.loaded} hasMore={invitationRegistry.hasMore} error={invitationRegistry.error} onMore={invitationRegistry.loadMore} onRetry={invitationRegistry.retry}/>
      </section>
    </>:<section className="panel wa-self"><h2>Доступные сведения</h2><p>В реестре отображаются только доступные вам объекты и поля. Доступ к новым объектам и разделам назначает владелец. Разрешённые карточки можно добавлять в кабинете организации.</p><div className="wa-scopes">{state.entities.map(entity=><span key={entity.id}>{entity.name}</span>)}</div></section>}
    {isOwner&&creating&&<Modal title="Пригласить участника" onClose={()=>{if(!busy){setCreating(false);setError('');}}} wide><GrantForm state={state} busy={busy} onSubmit={(grant,email)=>void create({...grant,email})} initialOrganizationId={organizationFilter==='none'?undefined:organizationFilter==='all'?initialOrganizationId:organizationFilter} now={now}/>{error&&<p className="wa-error" role="alert">{error}</p>}</Modal>}
    {isOwner&&editingMember&&<MemberGrantEditor state={state} member={editingMember} workspaceId={workspaceId} now={now} onClose={()=>setEditingMember(null)} onRefresh={onRefresh} onSaved={()=>{setEditingMember(null);accessUpdated();onRefresh();}}/>}
    {accepting&&<Modal title="Подключиться к пространству" onClose={()=>{if(!busy){setAccepting(false);setError('');}}}><form className="editor-form" onSubmit={accept}><p className="wa-form-note">Войдите в аккаунт с email, на который создано приглашение. Вставьте полученный код; после принятия пространство появится в переключателе.</p><Field label="Код приглашения"><textarea value={token} onChange={event=>setToken(event.target.value)} required rows={3} maxLength={64} autoComplete="off" spellCheck={false}/></Field>{error&&<p className="wa-error" role="alert">{error}</p>}<button className="button primary" disabled={busy||token.trim().length!==64}>{busy?<LoaderCircle className="spin" size={16}/>:<KeyRound size={16}/>}Принять приглашение</button></form></Modal>}
    {newInvite&&<Modal title="Приглашение создано" onClose={()=>setNewInvite(null)}><div className="editor-form"><p className="wa-form-note">Для {newInvite.invitation.email}. Код показывается только сейчас. Передайте его участнику самостоятельно; он действует до {date(accessDay(newInvite.invitation.expiresAt))}.</p><Field label="Однократный код"><textarea readOnly rows={3} value={newInvite.token} onFocus={event=>event.currentTarget.select()}/></Field><button className="button primary" onClick={()=>void copyCode()}>{copied?<Check size={16}/>:<Copy size={16}/>} {copied?'Код скопирован':'Скопировать код'}</button>{copyError&&<p className="wa-error" role="alert">{copyError}</p>}<p className="wa-form-note">Участник открывает «Доступ», нажимает «Ввести код приглашения» и подтверждает подключение. Сначала предоставьте ему доступ к приватному сайту.</p></div></Modal>}
  </div>;
}
function Scope({state,ids,modules}:{state:WorkspaceState;ids:string[];modules:SectionKey[]}){
  return <div className="wa-scope"><strong className="wa-scope-label">Выданные настройки</strong><div className="wa-scopes">{ids.map(id=><span key={id}>{state.entities.find(entity=>entity.id===id)?.name||id}</span>)}</div><p>{modules.map(module=>moduleLabels[module]).join(' · ')}</p></div>;
}
function MemberGrantEditor({state,member,workspaceId,now,onClose,onRefresh,onSaved}:{state:WorkspaceState;member:WorkspaceMembership;workspaceId?:string;now:string;onClose:()=>void;onRefresh:()=>void;onSaved:()=>void}) {
  const transport=useWorkspaceTransport();
  const [formMember,setFormMember]=useState(member);
  const [currentMember,setCurrentMember]=useState(member);
  const [formVersion,setFormVersion]=useState(0);
  const [latest,setLatest]=useState<WorkspaceMembership|null>(null);
  const [conflict,setConflict]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const active=(item:WorkspaceMembership)=>!item.revokedAt&&isAccessPeriodActive(item.validFrom,item.validTo,now);
  async function save(grant:MemberGrantInput){
    if(conflict||busy||!active(currentMember))return;
    setBusy(true);setError('');setNotice('');
    try{
      await responseJson<{member:WorkspaceMembership}>(await transport.fetch('/api/access',{method:'POST',headers:{...workspaceHeaders(workspaceId),'Content-Type':'application/json'},body:JSON.stringify({action:'member.update',id:currentMember.id,expectedVersion:currentMember.version,grant})}));
      onSaved();
    }catch(cause){
      if(cause instanceof AccessRequestError&&cause.status===409){
        setConflict(true);setLatest(null);
        setError('Полномочия участника или закрепление организации изменились. Ваш ввод сохранён. Загрузите действующие права и сравните их перед сохранением.');
        onRefresh();
      }else setError(cause instanceof Error?cause.message:'Не удалось изменить полномочия.');
    }finally{setBusy(false);}
  }
  async function loadCurrent(){
    setBusy(true);setError('');setLatest(null);
    try{
      const result=await responseJson<{member:WorkspaceMembership}>(await transport.fetch('/api/access/members/'+encodeURIComponent(member.id),{headers:workspaceHeaders(workspaceId),cache:'no-store'}));
      setLatest(result.member);onRefresh();
    }catch(cause){setError(cause instanceof Error?cause.message:'Не удалось получить действующие права.');}
    finally{setBusy(false);}
  }
  function reconcile(useCurrent:boolean){
    if(!latest||!active(latest))return;
    setCurrentMember(latest);
    if(useCurrent){setFormMember(latest);setFormVersion(value=>value+1);}
    setLatest(null);setConflict(false);setError('');
    setNotice(useCurrent?'Форма заполнена действующими настройками. Проверьте изменения перед сохранением.':'Ваш выбранный набор сохранён в форме. Проверьте его и нажмите «Сохранить полномочия», чтобы применить к участнику.');
  }
  return <Modal title="Изменить полномочия участника" wide onClose={()=>{if(!busy)onClose();}}>
    <div className="wa-member-editor">
      <p className="wa-form-note">Измените дома, объекты, разделы или срок для существующего аккаунта. Новое приглашение не требуется. Созданные карточки и документы сохраняются.</p>
      {conflict&&<section className="wa-conflict" aria-label="Сверка изменившихся полномочий">
        <h3>Сначала проверьте действующие права</h3><p>Ниже остаётся ваш ввод. Загрузка действующих прав не меняет его и не повторяет сохранение.</p>
        <button type="button" className="button secondary" disabled={busy} onClick={()=>void loadCurrent()}><RefreshCw size={16} className={busy?'spin':''}/>{latest?'Обновить действующие права':'Загрузить действующие права'}</button>
        {latest&&<div className="wa-current-grant"><strong>{latest.email}</strong><p>{roleLabels[latest.role]} · {state.entities.find(entity=>entity.id===latest.organizationId)?.name||'Без организации'}</p><Scope state={state} ids={latest.entityIds} modules={latest.modules}/><p>С {date(accessDay(latest.validFrom))} · {latest.validTo?'по '+date(accessDay(latest.validTo,true)):'без конечной даты'}</p>{active(latest)?<div className="wa-conflict-actions"><button type="button" className="button secondary" disabled={busy} onClick={()=>reconcile(false)}>Продолжить с моими настройками</button><button type="button" className="button secondary" disabled={busy} onClick={()=>reconcile(true)}>Взять действующие настройки</button></div>:<p role="alert">{latest.revokedAt?'Доступ уже отозван.':'Личные полномочия сейчас не действуют.'} Изменить этот доступ нельзя. Для нового подключения требуется приглашение.</p>}</div>}
      </section>}
      {!active(currentMember)&&!conflict&&<p className="wa-form-warning" role="alert">Срок личных полномочий закончился или доступ отозван. Для нового подключения создайте приглашение.</p>}
      {notice&&<p className="wa-grant-notice" role="status">{notice}</p>}
      {error&&<p className="wa-error" role="alert">{error}</p>}
      <GrantForm key={formVersion} state={state} busy={busy} now={now} member={formMember} submitDisabled={conflict||!active(currentMember)} onSubmit={grant=>void save(grant)}/>
    </div>
  </Modal>;
}

function GrantForm({state,busy,onSubmit,initialOrganizationId,now,member,submitDisabled=false}:{state:WorkspaceState;busy:boolean;onSubmit:(grant:MemberGrantInput,email:string)=>void;initialOrganizationId?:string;now:string;member?:WorkspaceMembership;submitDisabled?:boolean}) {
  const initialOrganization=member?.organizationId||initialOrganizationId||'';
  const initialAssignment=state.organizationAssignments?.find(item=>item.organizationId===initialOrganization);
  const initialOrganizationRecord=state.entities.find(item=>item.id===initialOrganization&&item.typeId==='organization');
  const [organizationId,setOrganizationId]=useState(initialOrganization);
  const [role,setRole]=useState<ViewRole>(member?.role||'manager');
  const [roots,setRoots]=useState<string[]>(()=>[...(member?.entityIds||initialAssignment?.entityIds||[])]);
  const [modules,setModules]=useState<SectionKey[]>(()=>[...(member?.modules||(initialAssignment?roleModules.manager.filter(module=>initialAssignment.modules.includes(module)):roleModules.manager))]);
  const initialEnd=member?member.validTo:initialAssignment?.validTo;
  const [validTo,setValidTo]=useState(initialEnd?accessDay(initialEnd,true):'');
  const [invalidDate,setInvalidDate]=useState(false);
  const [dateInputVersion,setDateInputVersion]=useState(0);
  const dateInput=useRef<HTMLInputElement>(null);
  const [baseline,setBaseline]=useState(()=>assignmentScopeSignature(initialAssignment,initialOrganizationRecord?.status));
  const [search,setSearch]=useState('');
  const [localError,setLocalError]=useState('');
  const organization=state.entities.find(item=>item.id===organizationId&&item.typeId==='organization');
  const assignment=state.organizationAssignments?.find(item=>item.organizationId===organizationId);
  const assignmentActive=!!organization&&organization.status!=='archived'&&assignmentReadiness(assignment,now)==='active';
  const legacyAssignment=!!member&&organizationId===member.organizationId&&!!organization&&organization.status!=='archived'&&!assignment;
  const organizationAllowed=!organizationId||assignmentActive||legacyAssignment;
  const allowedModules=roleModules[role].filter(module=>!organizationId||legacyAssignment||!!assignment?.modules.includes(module));
  const allowedObjects=state.entities.filter(entity=>entity.typeId!=='organization'&&entity.status!=='archived'&&(!organizationId||legacyAssignment||assignmentActive&&inScope(state,entity.id,assignment!.entityIds)));
  const validRoots=roots.filter(id=>allowedObjects.some(entity=>entity.id===id));
  const unavailableRoots=roots.filter(id=>!validRoots.includes(id));
  const validModules=modules.filter(module=>allowedModules.includes(module));
  const unavailableModules=modules.filter(module=>!validModules.includes(module));
  const scopeSignature=assignmentScopeSignature(assignment,organization?.status);
  const stale=!!organizationId&&baseline!==scopeSignature||unavailableRoots.length>0||unavailableModules.length>0;
  const lastAllowedDay=assignment?.validTo?accessDay(assignment.validTo,true):'';
  const deadlineNarrowed=!!member&&organizationId===member.organizationId&&!!member.validTo&&!!assignment?.validTo&&Date.parse(member.validTo)>Date.parse(assignment.validTo)&&validTo===accessDay(member.validTo,true);
  const currentDay=accessDay(now);
  const query=search.trim().toLocaleLowerCase('ru');
  const matchingObjects=allowedObjects.filter(entity=>`${entity.name} ${entity.address||''} ${entity.id}`.toLocaleLowerCase('ru').includes(query));
  const name=(id:string)=>state.entities.find(entity=>entity.id===id)?.name||id;
  const coveredCount=state.entities.filter(entity=>entity.typeId!=='organization'&&entity.status!=='archived'&&!validRoots.includes(entity.id)&&inScope(state,entity.id,validRoots)).length;
  function setDay(day:string){setValidTo(day);setInvalidDate(false);setDateInputVersion(value=>value+1);}
  function chooseOrganization(id:string){
    setOrganizationId(id);setSearch('');setLocalError('');
    const next=state.organizationAssignments?.find(item=>item.organizationId===id);
    const nextOrganization=state.entities.find(item=>item.id===id&&item.typeId==='organization');
    if(!member){
      setRoots([...(next?.entityIds||[])]);setModules(roleModules[role].filter(module=>!id||!!next?.modules.includes(module)));
      setDay(next?.validTo?accessDay(next.validTo,true):'');
    }
    setBaseline(assignmentScopeSignature(next,nextOrganization?.status));
  }
  function reconcileScope(){
    setRoots(validRoots);setModules(validModules);setBaseline(scopeSignature);setLocalError('');
    if(lastAllowedDay&&(!validTo||validTo>lastAllowedDay))setDay(lastAllowedDay);
  }
  function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();setLocalError('');
    if(submitDisabled||busy)return;
    if(invalidDate||dateInput.current&&!dateInput.current.validity.valid){setLocalError('Завершите ввод корректной даты или очистите поле целиком.');return;}
    if(stale){setLocalError('Сверьте выбранные объекты и разделы с действующим закреплением.');return;}
    if(!organizationAllowed){setLocalError('Для подключения сотрудника требуется действующее закрепление организации.');return;}
    if(!validRoots.length||!validModules.includes('overview')){setLocalError('Выберите объекты и раздел «Обзор».');return;}
    try{
      const until=member?memberExpiryFromDay(validTo,organizationId?assignment:undefined,organizationId===member.organizationId?member.validTo:undefined):invitationExpiryFromDay(validTo,organizationId?assignment:undefined);
      if(until!==null&&Date.parse(until)<=Date.parse(now)){setLocalError('Срок полномочий должен быть в будущем.');return;}
      if(assignment?.validTo&&until!==null&&Date.parse(until)>Date.parse(assignment.validTo)){setLocalError('Личный срок выходит за период закрепления. Укажите дату в пределах полномочий организации.');return;}
      const fields=new FormData(event.currentTarget);
      onSubmit({organizationId:organizationId||null,role,entityIds:[...roots],modules:[...modules],validTo:until},member?.email||String(fields.get('email')));
    }catch(cause){setLocalError(cause instanceof Error?cause.message:'Проверьте срок полномочий.');}
  }
  return <form className="editor-form" onSubmit={submit}><fieldset disabled={busy} className="wa-form-fields">
    <div className="wa-invitation-context"><Users size={21}/><div><strong>{organization?.name||'Индивидуальные полномочия'}</strong><p>{member?'Дома и разделы назначаются этому аккаунту. Можно выбрать один дом или несколько.':'Каждый сотрудник входит под своей учётной записью. Его действия сохраняются в истории.'}</p></div></div>
    {stale&&<div className="wa-form-warning" role="status"><p>Выбранный набор сохранён в форме. Часть настроек отличается от действующего закрепления или доступного состава объектов.</p>{!!unavailableRoots.length&&<p>Объекты вне доступной области: {unavailableRoots.map(name).join(', ')}.</p>}{!!unavailableModules.length&&<p>Недоступные разделы: {unavailableModules.map(module=>moduleLabels[module]).join(', ')}.</p>}<button type="button" className="button secondary" onClick={reconcileScope}>Сверить закрепление</button><p className="wa-warning-detail">Сверка уберёт недоступные объекты и разделы из формы. Проверьте оставшийся набор перед сохранением.</p></div>}
    <div className="form-grid">
      <Field label={member?'Аккаунт сотрудника':'Email сотрудника *'}><input name="email" type="email" required maxLength={254} autoComplete="email" readOnly={!!member} defaultValue={member?.email||''}/>{member&&<small>Учётная запись и email сохраняются.</small>}</Field>
      <Field label="Организация"><select disabled={!!member} value={organizationId} onChange={event=>chooseOrganization(event.target.value)}><option value="">Без организации</option>{state.entities.filter(entity=>entity.typeId==='organization').map(entity=><option value={entity.id} key={entity.id} disabled={entity.status==='archived'}>{entity.name}{entity.status==='archived'?' · в архиве':''}</option>)}</select>{member&&<small>Организация закреплена за этим представительством. Для другой организации создайте отдельное приглашение тому же email; нынешний доступ сохранится.</small>}</Field>
      <Field label="Рабочая роль"><select value={role} onChange={event=>{const next=event.target.value as ViewRole;setRole(next);setModules(values=>values.filter(module=>roleModules[next].includes(module)));}}>{Object.entries(roleLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></Field>
      <Field label="Полномочия действуют по" hint={lastAllowedDay?`В пределах закрепления: по ${date(lastAllowedDay)}.`:'Необязательно. Указанный день включается в срок.'}><input key={dateInputVersion} ref={dateInput} name="validTo" type="date" min={currentDay} max={lastAllowedDay||'9999-12-31'} defaultValue={validTo} aria-invalid={invalidDate} onInput={event=>{setValidTo(event.currentTarget.value);setInvalidDate(!event.currentTarget.validity.valid);}} onChange={event=>{setValidTo(event.currentTarget.value);setInvalidDate(!event.currentTarget.validity.valid);}}/></Field>
    </div>
    {invalidDate&&<p className="wa-form-warning" role="alert">Завершите ввод корректной даты окончания или очистите поле целиком. Неполная дата не означает бессрочный доступ.</p>}
    {deadlineNarrowed&&<p className="wa-form-warning" role="status">Закрепление организации заканчивается раньше прежнего личного срока: {new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Oral',dateStyle:'long',timeStyle:'short'}).format(new Date(assignment!.validTo!))} (UTC+5). При сохранении будет применён этот предел.</p>}
    {organizationId&&!organizationAllowed&&<p className="wa-form-warning">Сначала закрепите объекты за действующей организацией в её кабинете и укажите период полномочий.</p>}
    {!organizationId&&['operator','manager','lift'].includes(role)&&<div className="wa-individual-note"><strong>Для кабинета председателя выберите организацию</strong><p>Индивидуальные полномочия позволяют изменять разрешённые сведения и добавлять документы. Кабинет организации и создание новых вложенных карточек доступны сотруднику, связанному с организацией.</p></div>}
    {organizationId&&assignmentActive&&<div className="wa-invitation-scope"><strong>Полномочия в пределах закрепления</strong><p>Выберите нужные сотруднику дома, объекты и разделы. Срок доступа ограничен сроком закрепления организации.</p>{assignment?.source&&<details><summary>Основание</summary><p>{assignment.source}</p></details>}</div>}
    {legacyAssignment&&<p className="wa-form-note">Для этой организации сохранено прежнее личное назначение. При добавлении закрепления организации действующие права будут ограничены его объектами, разделами и сроком.</p>}
    <fieldset className="form-section"><legend>Дома, объекты и их вложенные элементы *</legend><Field label="Найти объект"><input value={search} onChange={event=>setSearch(event.target.value)} placeholder="Название, адрес или ID…"/></Field><div className="wa-object-picker">{matchingObjects.map(entity=><label key={entity.id}><input type="checkbox" checked={roots.includes(entity.id)} disabled={!roots.includes(entity.id)&&roots.length>=100} onChange={()=>setRoots(ids=>ids.includes(entity.id)?ids.filter(id=>id!==entity.id):[...ids,entity.id])}/><span>{entity.name}<small>{state.types.find(type=>type.id===entity.typeId)?.label}{entity.address?' · '+entity.address:''}</small></span></label>)}{!matchingObjects.length&&<p className="wa-picker-empty">{query?'Объекты не найдены. Измените название, адрес или ID.':'Объекты для выбора появятся после действующего закрепления.'}</p>}</div>
      <div className="wa-selected-scope"><strong>Выбрано: {roots.length} из 100</strong><div className="wa-scopes">{roots.map(id=><button type="button" key={id} aria-label={'Убрать из выбранных объектов: '+name(id)} onClick={()=>setRoots(ids=>ids.filter(value=>value!==id))}>{name(id)}<X size={13} aria-hidden="true"/></button>)}</div><p>Вложенные записи входят автоматически: сейчас {coveredCount}. Выбор одного дома не открывает другие дома. Новые записи внутри выбранных объектов также входят в область доступа.</p></div>
    </fieldset>
    <fieldset className="form-section"><legend>Разделы паспорта</legend><div className="wa-module-picker">{allowedModules.map(module=><label key={module}><input type="checkbox" disabled={module==='overview'} checked={modules.includes(module)} onChange={()=>setModules(items=>items.includes(module)?items.filter(value=>value!==module):[...items,module])}/>{moduleLabels[module]}</label>)}</div></fieldset>
    <div className="wa-role-description"><strong>{roleLabels[role]}</strong><p>{role==='operator'||role==='manager'?'Может редактировать выбранные разделы, назначать ответственных и сроки по доступным работам. Приёмка результата требует полномочий проверяющего и допуска к отчёту.':role==='lift'?'Может работать в выбранных разделах и выполнять назначенные задания. Ответственных, сроки и проверку результата назначает управляющий или владелец пространства.':'Может просматривать доступные сведения в выбранных разделах.'}</p><p>Участников и закрепления организации настраивает владелец пространства.</p></div>
    {localError&&<p className="wa-error" role="alert">{localError}</p>}
    <button className="button primary" type="submit" disabled={busy||submitDisabled||stale||invalidDate||!roots.length||!modules.includes('overview')||!organizationAllowed}>{busy?<LoaderCircle className="spin" size={16}/>:member?<Check size={16}/>:<Plus size={16}/>} {member?'Сохранить полномочия':'Создать приглашение'}</button>
  </fieldset></form>;
}

export function OrganizationsPanel({state,onSelect,onCreate}:{state:WorkspaceState;onSelect:(id:string)=>void;onCreate?:()=>void}) {
  const[search,setSearch]=useState('');const organizations=state.entities.filter(e=>e.typeId==='organization'&&`${e.name} ${e.address}`.toLowerCase().includes(search.toLowerCase()));
  return <div className="organizations-view"><section className="panel org-toolbar"><Field label="Поиск организации"><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Название или адрес"/></Field><span>{plural(organizations.length,['организация','организации','организаций'])}</span>{onCreate&&<button className="button primary" onClick={onCreate}><Plus size={16}/>Добавить организацию</button>}</section><div className="org-grid">{organizations.map(org=>{const links=state.relations.filter(r=>(r.fromId===org.id||r.toId===org.id)&&['maintains','supplies','serves'].includes(r.type));const targets=Array.from(new Set(links.map(r=>r.fromId===org.id?r.toId:r.fromId)));const works=state.works.filter(w=>w.contractorId===org.id&&w.status!=='completed');return <article className="panel org-card" key={org.id}><div className="org-title"><span className="org-icon"><Building2 size={25}/></span><span className="wa-badge">{org.verified?'Подтверждено':'Источник требует проверки'}</span></div><h2>{org.name}</h2><p>{org.description||'Описание организации пока не заполнено.'}</p><div className="org-counts"><span><strong>{targets.length}</strong>объектов обслуживания</span><span><strong>{works.length}</strong>активных работ</span></div><div className="wa-scopes">{targets.slice(0,3).map(id=><button key={id} onClick={()=>onSelect(id)}>{state.entities.find(e=>e.id===id)?.name||'Объект'}</button>)}{targets.length>3&&<span>Ещё {targets.length-3}</span>}</div><div className="org-footer"><span>{org.address||'Адрес не указан'}</span><button className="button secondary small" onClick={()=>onSelect(org.id)}><Link2 size={14}/>Открыть паспорт</button></div></article>})}</div>{!organizations.length&&<section className="panel"><Empty title="Организации не найдены" text="Измените поиск или добавьте организацию в реестр."/></section>}</div>;
}
