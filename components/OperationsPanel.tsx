'use client';
import { useWorkspaceTransport } from './WorkspaceContext';

import RecordIdentity from './RecordIdentity';
import { formatRecordRoute } from '@/lib/record-tree';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Banknote, CalendarDays, Check, CircleAlert, Gauge, History, LockKeyhole, Pencil, Plus, Search, ShieldCheck, Wallet, XCircle } from 'lucide-react';
import type { Entity, LedgerEntry, Mutation, SectionKey, Tariff, WorkspaceMeta, WorkspaceState } from '@/lib/contracts';
import { getDescendants } from '@/lib/domain';
import { readingHistory, getCommitmentSettlements } from '@/lib/operations';
import { isWithinHouseScope } from '@/lib/house-scope';
import { getHousePassportDescendants } from '@/lib/house-passport-navigation';
import { date, Empty, EntityIcon, Field, Modal, money } from './ui-helpers';
import './operations.css';

export type OperationsTab = 'tariffs' | 'readings' | 'ledger';
type OperationEditor = { kind:'tariff'; tariff?:Tariff } | { kind:'reading' } | { kind:'ledger' } | { kind:'void'; collection:'ledger'|'reading'; id:string; version:number; title:string } | null;
interface Props {
  state: WorkspaceState;
  meta: WorkspaceMeta;
  tab?: OperationsTab;
  initialEntityId?: string;
  initialRecordId?: string;
  initialFund?: 'current' | 'savings';
  initialEditor?: 'tariff' | 'ledger' | 'reading';
  initialWorkId?: string;
  initialEntryKind?: 'expense' | 'commitment';
  initialCommitmentId?: string;
  modalOnly?: boolean;
  onEditorClose?: () => void;
  onTabChange?: (tab:OperationsTab)=>void;
  onSubmit: (mutation:Mutation)=>Promise<boolean>;
  onSelect?: (entityId:string)=>void;
  busy?: boolean;
  error?: string;
}
const today = () => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Almaty',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const decimal = (value:number) => new Intl.NumberFormat('ru-KZ',{maximumSignificantDigits:21}).format(value);
export function canEditModule(meta:WorkspaceMeta,entityId:string,section:SectionKey) {
  return meta.isOwner === true || meta.role === 'owner' || !!meta.permissions?.[entityId]?.edit.includes(section);
}
export function canReadModule(meta:WorkspaceMeta,entityId:string,section:SectionKey) {
  return meta.isOwner === true || meta.role === 'owner' || !!meta.permissions?.[entityId]?.read.includes(section);
}
const kindLabels:Record<LedgerEntry['kind'],string> = {opening:'Входящий остаток',income:'Поступление',expense:'Расход',commitment:'Обязательство'};
const fundLabels = {current:'Текущий фонд',savings:'Накопительный фонд'};
function tariffProviders(state:WorkspaceState,meta:WorkspaceMeta){
  const providers=new Map<string,{id:string;name:string}>();
  for(const organization of meta.organizationRefs??[])providers.set(organization.id,{id:organization.id,name:organization.name});
  for(const entity of state.entities)if(entity.typeId==='organization')providers.set(entity.id,{id:entity.id,name:entity.name});
  return Array.from(providers.values());
}


export default function OperationsPanel({state,meta,tab='tariffs',initialEntityId='',initialRecordId='',initialFund='current',initialEditor,initialWorkId,initialEntryKind,initialCommitmentId,modalOnly=false,onEditorClose,onTabChange,onSubmit,onSelect,busy=false,error=''}:Props) {
  const transport=useWorkspaceTransport();
  const [localTab,setLocalTab] = useState<OperationsTab>(tab);
  const [entityId,setEntityId] = useState(initialEntityId);
  const [focusedRecordId,setFocusedRecordId] = useState(initialRecordId);
  const focusNotice = useRef<HTMLDivElement | null>(null);
  useEffect(()=>{if(focusedRecordId){focusNotice.current?.scrollIntoView({block:'start'});focusNotice.current?.focus({preventScroll:true})}},[focusedRecordId]);
  const [query,setQuery] = useState('');
  const [editor,setEditor] = useState<OperationEditor>(()=>initialEditor?{kind:initialEditor}:null);
  const [localError,setLocalError] = useState('');
  const canReadUtilities=state.entities.some(e=>canReadModule(meta,e.id,'utilities'));
  const canReadFinance=state.entities.some(e=>canReadModule(meta,e.id,'finance'));
  const requestedTab=onTabChange?tab:localTab;
  const currentTab:OperationsTab=requestedTab==='ledger'?(canReadFinance?'ledger':'tariffs'):(canReadUtilities?requestedTab:'ledger');
  const setTab=(value:OperationsTab)=>{setLocalTab(value);onTabChange?.(value);setQuery('');setFocusedRecordId('');setLocalError('')};
  const selected=state.entities.find(e=>e.id===entityId);
  const scopedIds=useMemo(()=>selected?new Set(['building','geo_building'].includes(selected.typeId)?getHousePassportDescendants(state,selected.id).map(e=>e.id):[selected.id,...getDescendants(state,selected.id).map(e=>e.id)]):null,[state,selected]);
  const entities=currentTab==='readings'?state.entities.filter(e=>e.typeId==='meter'):state.entities;
  const defaultMeter=state.entities.find(e=>e.typeId==='meter'&&(!scopedIds||scopedIds.has(e.id)))||state.entities.find(e=>e.typeId==='meter');
  const meter=selected?.typeId==='meter'?selected:defaultMeter;
  const history=meter?readingHistory(state,meter.id):[];
  const activeHistory=history.filter(r=>!r.voidedAt).slice().sort((a,b)=>a.date.localeCompare(b.date));
  const latestReading=activeHistory.at(-1);
  const providers=tariffProviders(state,meta);
  const tariffs=state.tariffs.filter(t=>(!focusedRecordId||t.id===focusedRecordId)&&(!scopedIds||scopedIds.has(t.entityId))&&(!query.trim()||[t.service,t.category,t.basis,state.entities.find(e=>e.id===t.entityId)?.name,providers.find(e=>e.id===t.providerId)?.name].join(' ').toLowerCase().includes(query.toLowerCase()))).slice().sort((a,b)=>b.validFrom.localeCompare(a.validFrom));
  const ledger=state.ledger.filter(e=>(!focusedRecordId||e.id===focusedRecordId)&&(!scopedIds||scopedIds.has(e.entityId))&&(!query.trim()||[e.title,e.source,state.entities.find(n=>n.id===e.entityId)?.name].join(' ').toLowerCase().includes(query.toLowerCase()))).slice().sort((a,b)=>b.date.localeCompare(a.date));
  const activeLedger=ledger.filter(e=>!e.voidedAt);
  const settlements=getCommitmentSettlements(state);
  const total=(kind:LedgerEntry['kind'])=>activeLedger.filter(e=>e.kind===kind).reduce((sum,e)=>sum+Math.round((kind==='commitment'?(settlements.get(e.id)?.remainingAmount??e.amount):e.amount)*100),0)/100;
  const accountSection=currentTab==='ledger'?'finance':'utilities';
  const writable=state.entities.filter(e=>canEditModule(meta,e.id,accountSection));
  const canAdd=currentTab==='readings'?!!meter&&canEditModule(meta,meter.id,'utilities'):writable.length>0;
  const formEntities=currentTab==='readings'?writable.filter(e=>e.typeId==='meter'):writable;
  const formDefault=currentTab==='readings'?meter?.id||'':selected&&canEditModule(meta,selected.id,accountSection)?selected.id:formEntities.find(e=>e.typeId==='building')?.id||formEntities[0]?.id||'';
  const submit=async(m:Mutation)=>{setLocalError('');const ok=await onSubmit(m);if(ok){setEditor(null);onEditorClose?.()}else setLocalError('Изменение не сохранено. Проверьте сообщение ниже и введённые данные.');return ok};
  const open=(value:OperationEditor)=>{setLocalError('');setEditor(value)};
  const entityName=(id:string)=>state.entities.find(e=>e.id===id)?.name||'Объект';
  const objectLink=(id:string)=>onSelect?<button className="text-button operation-object" onClick={()=>onSelect(id)}><EntityIcon type={state.entities.find(e=>e.id===id)?.typeId||'building'} size={15}/>{entityName(id)}</button>:<span>{entityName(id)}</span>;

  const editorModal=editor?<Modal title={editor.kind==='tariff'?(editor.tariff?'Изменение тарифа':'Новая тарифная запись'):editor.kind==='reading'?'Новое показание прибора':editor.kind==='ledger'?'Новая финансовая запись':'Аннулирование записи'} onClose={()=>{if(!busy){setEditor(null);onEditorClose?.()}}} wide={editor.kind==='tariff'||editor.kind==='ledger'}>
      {editor.kind==='tariff'&&<TariffForm state={state} meta={meta} value={editor.tariff} defaultEntityId={formDefault} onSubmit={submit} busy={busy}/>}
      {editor.kind==='reading'&&meter&&<form className="editor-form" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void submit({action:'reading.create',reading:{meterId:meter.id,date:String(f.get('date')),value:Number(f.get('value')),source:String(f.get('source'))}})}}><div className="form-object-name"><Gauge size={20}/>{meter.name}</div><div className="form-grid"><Field label="Дата показания *"><input type="date" name="date" required defaultValue={today()}/></Field><Field label={`Показание${meter.data.unit?', '+meter.data.unit:''} *`}><input type="number" name="value" required min="0" step="any" placeholder={latestReading?String(latestReading.value):'0'}/></Field></div><Field label="Источник сведений *"><textarea name="source" required maxLength={1000} rows={3} placeholder="Акт, фотография, обход или показания поставщика"/></Field><p className="form-note">Дата и значение проверяются относительно соседних записей именно этого прибора.</p><SaveButton busy={busy} label="Сохранить показание"/></form>}
      {editor.kind==='ledger'&&<LedgerForm state={state} meta={meta} defaultEntityId={formDefault} defaultFund={initialFund} defaultWorkId={initialWorkId} defaultKind={initialEntryKind} defaultCommitmentId={initialCommitmentId} onSubmit={submit} busy={busy}/>}
      {editor.kind==='void'&&<form className="editor-form" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void submit({action:editor.collection==='ledger'?'ledger.void':'reading.void',id:editor.id,version:editor.version,reason:String(f.get('reason'))})}}><div className="void-confirm"><XCircle size={23}/><div><strong>{editor.title}</strong><p>Запись останется в истории и будет исключена из расчётов.</p></div></div><Field label="Причина аннулирования *"><textarea name="reason" required minLength={3} maxLength={1000} rows={4} placeholder="Опишите ошибку и основание исправления"/></Field><SaveButton busy={busy} label="Аннулировать с сохранением истории"/></form>}
      {(localError||error)&&<div className="modal-error" role="alert"><CircleAlert size={17}/><span>{error||localError}</span></div>}
    </Modal>:null;

  return modalOnly?editorModal:<div className="operations-panel">
    {focusedRecordId && <div className="operation-focus" role="status" ref={focusNotice} tabIndex={-1}><div><strong>Открыта выбранная запись</strong><code>{focusedRecordId}</code></div><button type="button" className="button secondary" onClick={()=>{setFocusedRecordId('');setQuery('')}}>Показать остальные записи объекта</button></div>}
    <div className="operations-tabs" role="tablist" aria-label="Разделы учёта">
      {([{id:'tariffs',label:'Услуги и тарифы',icon:Banknote,count:state.tariffs.length},{id:'readings',label:'Показания приборов',icon:Gauge,count:state.readings?.filter(r=>!r.voidedAt).length||0},{id:'ledger',label:'Финансовые записи',icon:Wallet,count:state.ledger.filter(e=>!e.voidedAt).length}] as const).filter(t=>t.id==='ledger'?canReadFinance:canReadUtilities).map(t=><button key={t.id} role="tab" aria-selected={currentTab===t.id} onClick={()=>setTab(t.id)} className={currentTab===t.id?'active':''}><t.icon size={19}/><span>{t.label}</span><b>{t.count}</b></button>)}
    </div>
    <div className="operations-toolbar panel">
      <Field label={currentTab==='readings'?'Прибор учёта':'Область учёта'}><select value={currentTab==='readings'?meter?.id||'':entityId} onChange={e=>{setEntityId(e.target.value);setFocusedRecordId('')}} aria-label={currentTab==='readings'?'Выберите прибор':'Выберите объект учёта'}>{currentTab!=='readings'&&<option value="">Все доступные объекты</option>}{entities.map(e=><option key={e.id} value={e.id}>{e.name}{e.typeId==='meter'&&e.parentId?' · '+entityName(e.parentId):''}</option>)}</select></Field>
      {currentTab!=='readings'&&<label className="operation-search"><Search size={17}/><input aria-label="Поиск записей" placeholder={currentTab==='tariffs'?'Услуга, поставщик, основание':'Операция или источник'} value={query} onChange={e=>setQuery(e.target.value)}/></label>}
      {canAdd?<button className="button primary" onClick={()=>open({kind:currentTab==='tariffs'?'tariff':currentTab==='readings'?'reading':'ledger'})}><Plus size={17}/>{currentTab==='tariffs'?'Добавить тариф':currentTab==='readings'?'Внести показание':'Внести запись'}</button>:<span className="operation-readonly"><LockKeyhole size={15}/>Доступен просмотр</span>}
    </div>

    {currentTab==='tariffs'&&<>
      <div className="operation-note"><CalendarDays size={19}/><p>Каждая ставка связана с объектом, поставщиком, категорией и периодом действия. Основание изменения сохраняется вместе с записью.</p></div>
      {tariffs.length?<div className="tariff-grid">{tariffs.map(t=>{const active=t.validFrom<=today()&&(!t.validTo||t.validTo>=today());return <article className="panel operation-tariff" key={t.id}><div className="operation-card-top"><span className={'operation-status '+(active?'current':'muted')}>{active?'Действует':t.validFrom>today()?'Запланирован':'Период завершён'}</span><span className="muted small-text">Версия {t.version||1}</span></div><h3>{t.service}</h3><RecordIdentity id={t.id} workspaceId={meta.workspaceId} version={t.version}/><p className="operation-provider">{providers.find(e=>e.id===t.providerId)?.name||'Поставщик вне доступного реестра'}</p><div className="operation-price">{decimal(t.rate)} <span>₸/{t.unit.replace(/^₸\//,'')}</span></div>{objectLink(t.entityId)}<dl className="operation-details"><div><dt>Категория</dt><dd>{t.category}</dd></div><div><dt>Период</dt><dd>{date(t.validFrom)} — {t.validTo?date(t.validTo):'без даты окончания'}</dd></div></dl><div className="operation-source"><ShieldCheck size={15}/><span>{t.basis}</span></div><div className="operation-card-bottom">{t.demo?<span className="demo-pill">УЧЕБНАЯ СТАВКА</span>:<span className="muted small-text">Внесено в пространство</span>}{canEditModule(meta,t.entityId,'utilities')&&<button className="text-button" onClick={()=>open({kind:'tariff',tariff:t})}><Pencil size={15}/>Изменить</button>}</div></article>})}</div>:<Empty title="Тарифы не найдены" text="Добавьте ставку для выбранного объекта или измените фильтр."/>}
    </>}

    {currentTab==='readings'&&(meter?<>
      <div className="reading-heading panel"><span className="reading-icon"><Gauge size={28}/></span><div><span className="muted small-text">Отдельный журнал прибора</span><h2>{meter.name}</h2>{meter.parentId&&objectLink(meter.parentId)}</div><span className="pill">{String(meter.data.resource||'Ресурс не указан')}</span></div>
      <div className="reading-metrics"><div className="panel"><span>Последнее показание</span><strong>{latestReading?decimal(latestReading.value):'Нет записей'} <small>{latestReading?String(meter.data.unit||''):''}</small></strong><p>{latestReading?date(latestReading.date):'Начните с начальной точки учёта'}</p></div><div className="panel"><span>Расход за последний интервал</span><strong>{latestReading?.consumption===null||latestReading?.consumption===undefined?'—':decimal(latestReading.consumption)} <small>{latestReading?.consumption!==null&&latestReading?.consumption!==undefined?String(meter.data.unit||''):''}</small></strong><p>{latestReading?.previousDate?`${date(latestReading.previousDate)} — ${date(latestReading.date)}`:'Нужны две действующие точки учёта'}</p></div><div className="panel"><span>Действующих записей</span><strong>{activeHistory.length}</strong><p>Аннулированные значения исключены из расчёта</p></div></div>
      <div className="operation-note"><History size={19}/><p>Показания сохраняются независимо по каждому прибору. Ошибочную запись можно аннулировать с объяснением; история останется доступной. Замена прибора оформляется отдельным объектом.</p></div>
      <section className="panel full-panel"><div className="panel-heading"><h2>История показаний</h2><span className="muted small-text">{String(meter.data.serial||meter.data.serialNumber||'')}</span></div>{history.length?<div className="table-scroll"><table className="data-table operations-table"><thead><tr><th>Дата</th><th>Показание</th><th>Расход</th><th>Источник / основание</th><th>Действие</th></tr></thead><tbody>{history.slice().sort((a,b)=>b.date.localeCompare(a.date)).map(r=><tr key={r.id} className={r.voidedAt?'voided-row':''}><td>{date(r.date)}<RecordIdentity id={r.id} workspaceId={meta.workspaceId} version={r.version}/>{r.voidedAt&&<small>Аннулировано</small>}</td><td><strong>{decimal(r.value)}</strong> {String(meter.data.unit||'')}</td><td>{r.voidedAt?'—':r.consumption===null?<span className="muted">Начальная точка</span>:decimal(r.consumption)}</td><td>{r.source}{r.voidReason&&<small className="void-reason">Причина: {r.voidReason}</small>}</td><td>{!r.voidedAt&&canEditModule(meta,meter.id,'utilities')&&<button className="text-button danger-text" onClick={()=>open({kind:'void',collection:'reading',id:r.id,version:r.version,title:`Показание ${decimal(r.value)} за ${date(r.date)}`})}><XCircle size={15}/>Аннулировать</button>}</td></tr>)}</tbody></table></div>:<Empty title="Журнал ещё не заполнен" text="Паспортные сведения прибора не создают показания автоматически. Внесите первую подтверждённую запись."/>}</section>
    </>:<Empty title="Нет приборов учёта" text="Добавьте прибор в реестре или запросите доступ к его паспорту."/>)}

    {currentTab==='ledger'&&<>
      <div className="reading-metrics"><div className="panel"><span>Поступления в выборке</span><strong>{money(total('income'))}</strong><p>Без входящих остатков</p></div><div className="panel"><span>Расходы в выборке</span><strong>{money(total('expense'))}</strong><p>По внесённым основаниям</p></div><div className="panel"><span>Непогашенные обязательства</span><strong>{money(total('commitment'))}</strong><p>С учётом связанных расходов</p></div></div>
      <div className="operation-note"><ShieldCheck size={19}/><p>Это реестр сведений: внесение расхода не выполняет банковский платёж. Текущий и накопительный фонды учитываются отдельно. Исправление сохраняет исходную запись и причину аннулирования.</p></div>
      <section className="panel full-panel"><div className="panel-heading"><h2>Операции и основания</h2><span className="muted small-text">{ledger.length} записей с учётом истории</span></div>{ledger.length?<div className="table-scroll"><table className="data-table operations-table operations-ledger-table"><thead><tr><th>Дата и объект</th><th>Операция</th><th>Фонд</th><th>Сумма</th><th>Действие</th></tr></thead><tbody>{ledger.map(e=><tr key={e.id} className={e.voidedAt?'voided-row':''}><td>{date(e.date)}<div>{objectLink(e.entityId)}</div></td><td><strong>{e.title}</strong><RecordIdentity id={e.id} workspaceId={meta.workspaceId} version={e.version}/><small>{kindLabels[e.kind]} · {e.source}</small>{e.workId&&<small>Работа: {state.works.find(w=>w.id===e.workId)?.title||'Связанная работа'}</small>}{e.kind==='commitment'&&!e.voidedAt&&<small>Погашено {money(settlements.get(e.id)?.settledAmount??0)} · осталось {money(settlements.get(e.id)?.remainingAmount??e.amount)}</small>}{e.acceptedReportId&&<small>Приёмка: <a href={formatRecordRoute(e.acceptedReportId,meta.workspaceId, transport.membershipId)}>отчёт · версия {e.acceptedReportVersion}</a></small>}{e.commitmentId&&<small>В счёт: {state.ledger.find(item=>item.id===e.commitmentId)?.title||'связанного обязательства'}</small>}{e.voidReason&&<small className="void-reason">Аннулировано: {e.voidReason}</small>}</td><td>{fundLabels[e.fund]}</td><td className={e.kind==='income'?'amount-positive':e.kind==='expense'?'amount-negative':''}>{e.kind==='expense'?'−':e.kind==='income'?'+':''}{money(e.amount)}</td><td>{!e.voidedAt&&canEditModule(meta,e.entityId,'finance')&&<button className="text-button danger-text" onClick={()=>open({kind:'void',collection:'ledger',id:e.id,version:e.version||1,title:e.title})}><XCircle size={15}/>Аннулировать</button>}{e.voidedAt&&<span className="muted small-text">Сохранено в истории</span>}</td></tr>)}</tbody></table></div>:<Empty title="Финансовых записей пока нет" text="Внесите подтверждённый остаток, поступление, расход или обязательство."/>}</section>
    </>}

    {editorModal}
  </div>;
}

function SaveButton({busy,label,disabled=false}:{busy:boolean;label:string;disabled?:boolean}){return <div className="form-actions"><span>Источник и изменение сохраняются в истории</span><button className="button primary" disabled={busy||disabled} type="submit"><Check size={16}/>{busy?'Сохраняем…':label}</button></div>}
function TariffForm({state,meta,value,defaultEntityId,onSubmit,busy}:{state:WorkspaceState;meta:WorkspaceMeta;value?:Tariff;defaultEntityId:string;onSubmit:(m:Mutation)=>Promise<boolean>;busy:boolean}){
  const entities=state.entities.filter(e=>canEditModule(meta,e.id,'utilities'));
  const providers=tariffProviders(state,meta);
  return <form className="editor-form" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);const tariff={entityId:String(f.get('entityId')),providerId:String(f.get('providerId')),service:String(f.get('service')),rate:Number(f.get('rate')),unit:String(f.get('unit')),validFrom:String(f.get('validFrom')),validTo:String(f.get('validTo'))||null,category:String(f.get('category')),basis:String(f.get('basis'))};const patch=value?.providerRestricted&&!tariff.providerId?Object.fromEntries(Object.entries(tariff).filter(([key])=>key!=='providerId')):tariff;void onSubmit(value?{action:'tariff.update',id:value.id,version:value.version||1,patch}:{action:'tariff.create',tariff})}}><div className="form-grid"><Field label="Объект *"><select name="entityId" required defaultValue={value?.entityId||defaultEntityId}>{entities.map(e=><option key={e.id} value={e.id}>{e.name}</option>)}</select></Field><Field label="Поставщик *"><select name="providerId" required={!value?.providerRestricted} defaultValue={value?.providerId||''}><option value="">{value?.providerRestricted?'Сохранить текущего поставщика · доступ ограничен':'Выберите организацию'}</option>{value?.providerId&&!providers.some(e=>e.id===value.providerId)&&<option value={value.providerId}>Поставщик текущей записи</option>}{providers.map(e=><option key={e.id} value={e.id}>{e.name}</option>)}</select></Field><Field label="Услуга *"><input name="service" required maxLength={120} defaultValue={value?.service} placeholder="Например, холодное водоснабжение"/></Field><Field label="Категория потребителя *"><input name="category" required maxLength={120} defaultValue={value?.category} placeholder="Например, население"/></Field><Field label="Ставка, ₸ *"><input name="rate" type="number" required min="0" step="any" defaultValue={value?.rate}/></Field><Field label="Единица ресурса *"><input name="unit" required maxLength={40} defaultValue={value?.unit} placeholder="м³, кВт·ч, Гкал, м²"/></Field><Field label="Действует с *"><input name="validFrom" type="date" required defaultValue={value?.validFrom||today()}/></Field><Field label="Действует по"><input name="validTo" type="date" defaultValue={value?.validTo||''}/></Field></div><Field label="Основание тарифа *"><textarea name="basis" required maxLength={1000} rows={3} defaultValue={value?.basis} placeholder="Документ, номер, дата, источник ставки"/></Field><p className="form-note">Периоды одинаковой услуги, поставщика и категории для одного объекта не должны пересекаться.</p><SaveButton busy={busy} label={value?'Сохранить новую версию':'Добавить тариф'}/></form>
}
function LedgerForm({state,meta,defaultEntityId,defaultFund='current',defaultWorkId='',defaultKind='income',defaultCommitmentId='',onSubmit,busy}:{state:WorkspaceState;meta:WorkspaceMeta;defaultEntityId:string;defaultFund?:'current'|'savings';defaultWorkId?:string;defaultKind?:LedgerEntry['kind'];defaultCommitmentId?:string;onSubmit:(m:Mutation)=>Promise<boolean>;busy:boolean}){
  const transport=useWorkspaceTransport();
  const [entityId,setEntityId]=useState(defaultEntityId);
  const [kind,setKind]=useState<LedgerEntry['kind']>(defaultKind);
  const [fund,setFund]=useState<LedgerEntry['fund']>(defaultFund);
  const [workId,setWorkId]=useState(defaultWorkId);
  const [commitmentId,setCommitmentId]=useState(defaultCommitmentId);
  const entities=state.entities.filter(entity=>canEditModule(meta,entity.id,'finance'));
  const works=state.works.filter(work=>isWithinHouseScope(state,work.entityId,entityId));
  const settlements=getCommitmentSettlements(state);
  const commitments=state.ledger.filter(entry=>entry.kind==='commitment'&&!entry.voidedAt&&entry.entityId===entityId&&entry.fund===fund&&entry.workId===(workId||null)&&(settlements.get(entry.id)?.remainingAmount??0)>0);
  const selectedCommitment=commitments.find(entry=>entry.id===commitmentId);
  const selectedWork=state.works.find(work=>work.id===workId);
  const expenseBlocked=kind==='expense'&&!!selectedWork&&(!!selectedWork.serviceId||selectedWork.serviceProcess===true)&&selectedWork.status!=='completed';
  const remaining=selectedCommitment?settlements.get(selectedCommitment.id)?.remainingAmount:undefined;
  return <form className="editor-form" onSubmit={event=>{event.preventDefault();if(expenseBlocked)return;const form=new FormData(event.currentTarget);void onSubmit({action:'ledger.create',entry:{entityId,fund,kind,amount:Number(form.get('amount')),date:String(form.get('date')),title:String(form.get('title')),workId:workId||null,source:String(form.get('source')),...(kind==='expense'&&selectedCommitment?{commitmentId:selectedCommitment.id}:{})}})}}><fieldset disabled={busy} className="operation-fields">
    <div className="form-grid">
      <Field label="Объект *"><select required value={entityId} onChange={event=>{setEntityId(event.target.value);setWorkId('');setCommitmentId('')}}>{entities.map(entity=><option key={entity.id} value={entity.id}>{entity.name}</option>)}</select></Field>
      <Field label="Фонд *"><select required value={fund} onChange={event=>{setFund(event.target.value as LedgerEntry['fund']);setCommitmentId('')}}><option value="current">Текущий фонд</option><option value="savings">Накопительный фонд</option></select></Field>
      <Field label="Вид записи *"><select value={kind} onChange={event=>{setKind(event.target.value as LedgerEntry['kind']);setCommitmentId('')}}>{Object.entries(kindLabels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></Field>
      <Field label="Дата операции *"><input name="date" type="date" required defaultValue={today()} min={selectedCommitment?.date}/></Field>
      <Field label="Сумма, ₸ *"><input name="amount" type="number" min={kind==='opening'?0:0.01} max={remaining} step="0.01" required/></Field>
      <Field label="Связанная работа"><select value={workId} onChange={event=>{setWorkId(event.target.value);setCommitmentId('')}}><option value="">Без связи с работой</option>{works.map(work=><option key={work.id} value={work.id}>{work.title}</option>)}</select></Field>
    </div>
    {kind==='expense'&&<Field label="Погашаемое обязательство"><select value={commitmentId} onChange={event=>setCommitmentId(event.target.value)}><option value="">Самостоятельный расход</option>{commitments.map(entry=><option key={entry.id} value={entry.id}>{entry.title} · осталось {money(settlements.get(entry.id)!.remainingAmount)}</option>)}</select></Field>}
    {selectedCommitment&&kind==='expense'&&<p className="form-note">Осталось погасить {money(remaining!)}. Укажите сумму этого расхода; частичное погашение сохраняет остаток обязательства.</p>}
    <Field label="Назначение записи *"><input name="title" required maxLength={180} placeholder={kind==='expense'?'Например, оплата по акту выполненных работ':kind==='commitment'?'Например, обязательство по договору':'Например, поступление взносов за ноябрь'}/></Field>
    <Field label="Основание и источник *"><textarea name="source" required maxLength={1000} rows={3} placeholder="Выписка, договор, акт или другой подтверждающий источник"/></Field>
    <p className="form-note">{kind==='opening'?'В одном фонде объекта допускается один действующий входящий остаток.':kind==='commitment'?'Обязательство показывает запланированное использование средств.':'Операция сохраняется в реестре по указанному основанию.'}</p>
    {expenseBlocked&&<p className="modal-error" role="status">Сначала примите отчёт о выполнении этой услуги. После приёмки расход можно связать с принятой версией.</p>}
    {kind==='expense'&&selectedWork?.acceptedReportId&&<p className="form-note">Основание выполнения: <a href={formatRecordRoute(selectedWork.acceptedReportId,meta.workspaceId, transport.membershipId)}>принятый отчёт</a>. Сумму и финансовый документ укажите в этой записи.</p>}
    <SaveButton busy={busy} disabled={expenseBlocked} label="Сохранить финансовую запись"/>
  </fieldset></form>;
}

export function MeterReadingsSummary({state,meter,onOpen}:{state:WorkspaceState;meter:Entity;onOpen:()=>void}){
  const rows=readingHistory(state,meter.id).filter(r=>!r.voidedAt).slice().sort((a,b)=>a.date.localeCompare(b.date));const last=rows.at(-1);
  return <div className="passport-reading-summary"><div><Gauge size={19}/><strong>Журнал показаний</strong></div>{last?<><b>{decimal(last.value)} <small>{String(meter.data.unit||'')}</small></b><span>{date(last.date)} · {rows.length} записей</span>{last.consumption!==null&&<p>Расход за интервал: {decimal(last.consumption)} {String(meter.data.unit||'')}</p>}</>:<p>Показания пока не внесены в журнал.</p>}<button className="button secondary full" onClick={onOpen}><History size={15}/>Открыть журнал прибора</button></div>
}
