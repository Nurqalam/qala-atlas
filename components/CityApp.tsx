'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Activity, ArrowLeft, Bell, ExternalLink, LogOut, Building2, Boxes, CalendarDays, Check, ChevronDown, ChevronRight, CircleAlert, ClipboardList, Download, Eye, FileText, Focus, Gauge, Layers, LayoutDashboard, Link2, LoaderCircle, MapPin, Menu, Network, Pencil, Plus, RefreshCw, Search, Settings2, Shield, SlidersHorizontal, Upload, Wallet, Wrench, X } from 'lucide-react';
import { WorkspaceContextProvider } from './WorkspaceContext';
import { TrainingIndicator, WorkspaceNavigation } from './WorkspaceNavigation';
import { closeDetailsOnEscape } from '@/lib/disclosure-keyboard';
import { accountHref, canOpenUserManagement, isWorkspaceNavigationVisible, userManagementHref } from '@/lib/interface-navigation';
import './workspace-shell.css';
import QalaBrand from './QalaBrand';
import { canLeaveWorkspaceDraft, fallbackWorkspaceHash, passportParentRoute, workspaceDrafts, WorkspaceNavigationTrail, type NavigationPosition } from '@/lib/workspace-navigation-trail';
import { isWorkspaceContextDenial, navigationContextError, navigationMembershipId, rememberWorkspaceContext, restoreWorkspaceContext, workspaceApiUrl, workspaceContextHeaders, workspaceContextKey } from '@/lib/workspace-context';
import { canApplyWorkspaceResponse } from '@/lib/workspace-client-projection';
import { CityScene } from './CityScene';
import AktauExplorer, { type AktauExplorerMemory } from './AktauExplorer';
import { approvedAktauFacilityFeature } from '@/lib/aktau-synthetic-sync';
import CityRelationsPanel from './CityRelationsPanel';
import EngineeringReportPanel from './EngineeringReportPanel';
import HouseNetworkPanel from './HouseNetworkPanel';
import type { CityRoute } from '@/lib/city-route';
import { recordMapContext, type AktauMapRequest } from '@/lib/aktau-map-navigation';
import type { OperationsRoute } from '@/lib/operations-route';
import { createWorkspaceTransport } from '@/lib/workspace-context';
import { cityRequest } from '@/lib/city-client';
import { FEATURED_HOUSE_ID, type AktauView } from '@/lib/aktau-evidence';
import { aktauKindLabels, aktauHeightLabels } from '@/lib/aktau-labels';
import { projectSyntheticMap } from '@/lib/caspian-map';
import { reportDatasetKind } from '@/lib/report-dataset';
import { engineeringReportRootChoices } from '@/lib/engineering-report';
import { formatAktauRoute, normalizeHousePassportLocation, parseAktauRoute, type AktauRoute, type HousePassportLocation } from '@/lib/house-passport-route';
import OperationsPanel, { canEditModule, canReadModule, MeterReadingsSummary, type OperationsTab } from './OperationsPanel';
import { ImportPanel } from './ImportPanel';
import DataQualityHub from './DataQualityHub';
import { WorkspaceAccessPanel, WorkspaceSwitcher } from './WorkspaceAccessPanel';
import { financialSummary } from '@/lib/domain';
import HousePassportNavigator, { type HousePassportEditRequest, type HousePassportModule } from './HousePassportNavigator';
import HouseRecordEditor from './HouseRecordEditor';
import { HouseFundSummary } from './HouseFundSummary';
import HouseFinancialReportPanel, { type HouseFinancialPeriodView } from './HouseFinancialReportPanel';
import FinanceWorkspace from './FinanceWorkspace';
import OrganizationPortal, { type OrganizationCreateRecordRequest } from './OrganizationPortal';
import RecordIdentity from './RecordIdentity';
import AccountingRecordSummary from './AccountingRecordSummary';
import { trainingPremiseLabel } from '@/lib/training-premise-label';
import { isAccountingDetailField, isAccountingRecord, ODN_TYPE } from '@/lib/training-utility-accounting';
import RecordChildren from './RecordChildren';
import WorkQueue from './WorkQueue';
import MyWorkPanel from './MyWorkPanel';
import HomePreview, { HomePreviewSwitch } from './HomePreview';
import RequestsPanel, { type RequestsViewState } from './RequestsPanel';
import MandatesPanel from './MandatesPanel';
import CalendarPanel from './CalendarPanel';
import { maySendMandateMutation } from '@/lib/mandate-ui';
import { readWorkspaceView } from '@/lib/workspace-view';
import { primeAktauCity } from './useAktauAssets';
import { useWorkspaceLiveSync } from './useWorkspaceLiveSync';
import { maySendRequestMutation, personalUnreadCount } from '@/lib/personal-inbox';
import CaspianCasePanel from './CaspianCasePanel';
import DocumentLibrary, { DocumentDetails, ObjectMediaGallery } from './DocumentLibrary';
import PublicationPanel from './PublicationPanel';
import GovernancePanel from './GovernancePanel';
import RegulatoryPanel from './RegulatoryPanel';
import { DOCUMENT_DATA_CLASSES, validateDocumentDataClass } from '@/lib/data-governance';
import { formatWorkspaceRoute, navigationWorkspaceId, parseWorkspaceRoute, resolveOperationRecordTarget, workspaceLandingRoute, type HomeLayout, type WorkspacePage } from '@/lib/workspace-route';
import { canEditRecord, formatRecordRoute, parseRecordRoute, recordAncestors, visibleRecordRows } from '@/lib/record-tree';
import WorkCasePanel, { WorkOrderForm, type WorkLedgerRequest } from './WorkCasePanel';
import { getHouseScopeId } from '@/lib/house-scope';
import { getHousePassportRecordLocation } from '@/lib/house-passport-search';
import { getHousePassportNode } from '@/lib/house-passport-navigation';
import { getHouseOperationParentTypeIds } from '@/lib/house-operations-catalog';
import { date, Empty, EntityIcon, Field, Modal, money, number, plural, Status, statusLabel } from './ui-helpers';
import type { Entity, FieldDefinition, FieldValue, Mutation, SectionKey, WorkspaceMeta, WorkspaceResponse, WorkspaceState, WorkOrder } from '@/lib/contracts';

type Page = 'aktau' | WorkspacePage;
type Editor = {kind:'entity';entity?:Entity;typeId?:string;parentId?:string}|{kind:'relation'}|{kind:'work';entityId?:string;serviceId?:string}|{kind:'document';workId?:string;entityId?:string}|{kind:'type'}|{kind:'field';typeId:string}|null;
type FinanceNavigationView = {scope:string; entity?:string; period?:HouseFinancialPeriodView};
type RequestNavigationView = {scope:string; preferences:RequestsViewState};
type RouteScreen = {
 page: Page; homeLayout: HomeLayout; aktau: AktauRoute; house: HousePassportLocation; selected: string; section: SectionKey;
 document: string|null; work: string|null; publication: string|null; request: string|null; mandate: string|null;
 governance: string|null; regulatory: string|null; review: string|null; statement: string|null;
 portal: string; access: string; organizationOperations: OperationsRoute; calendar: string; mandateHouse: string; mandateSubject: string;
 operation: { tab: OperationsTab; entity: string; record: string; fund?: 'current'|'savings' };
 search: string; type: string; status: string; myWork: { view: 'work'|'inbox'; nonce: number };
 financeView?: FinanceNavigationView; requestView?: RequestNavigationView;
 engineering: {rootIds:string[]; organizationRootIds?:string[]; epoch:number}|null;
};
const nav:{id:Page;title:string;icon:typeof Building2}[]=[{id:'home-preview',title:'Главная',icon:LayoutDashboard},{id:'aktau',title:'Актау · 3D-карта',icon:MapPin},{id:'my-work',title:'Моя работа',icon:ClipboardList},{id:'calendar',title:'Календарь и планы',icon:CalendarDays},{id:'overview',title:'Паспорта и квартал',icon:LayoutDashboard},{id:'registry',title:'Реестр объектов',icon:Building2},{id:'house-operations',title:'Разделы дома',icon:FileText},{id:'networks',title:'Инженерные сети',icon:Network},{id:'works',title:'Работы и ремонты',icon:Wrench},{id:'documents',title:'Документы и фото',icon:FileText},{id:'publications',title:'Публикации',icon:FileText},{id:'requests',title:'Обращения',icon:ClipboardList},{id:'mandates',title:'Основания полномочий',icon:Shield},{id:'governance',title:'Поручения и собрания',icon:ClipboardList},{id:'regulatory',title:'Обязательства и отчётность',icon:ClipboardList},{id:'finance',title:'Финансы',icon:Wallet},{id:'operations',title:'Учёт и тарифы',icon:Gauge},{id:'organizations',title:'Кабинет организации',icon:Building2},{id:'quality',title:'Контроль данных',icon:Shield},{id:'import',title:'Импорт данных',icon:Upload},{id:'builder',title:'Конструктор',icon:Settings2},{id:'access',title:'Доступ',icon:Shield}];
const sections:{id:SectionKey;label:string;icon:typeof Building2}[]=[{id:'overview',label:'Обзор',icon:LayoutDashboard},{id:'technical',label:'Техническая часть',icon:Building2},{id:'utilities',label:'Коммунальные услуги',icon:Gauge},{id:'condition',label:'Состояние',icon:Activity},{id:'facade',label:'Фасад и территория',icon:Boxes},{id:'finance',label:'Финансы',icon:Wallet},{id:'works',label:'Работы',icon:Wrench},{id:'documents',label:'Документы',icon:FileText},{id:'relations',label:'Связи',icon:Network},{id:'history',label:'История',icon:CalendarDays}];
const relationLabels={supplies:'Снабжение',maintains:'Обслуживание',owns:'Принадлежность',measures:'Учёт ресурса',located:'Расположение',adjacent:'Соседство',serves:'Оказание услуг'};
const internalPassportFields=new Set(['geo_synthetic_geometry','geo_dataset_kind','caseRecordIds','syntheticFixtureKey','syntheticCreatedAt']);

function descendants(state:WorkspaceState,id:string){const found=new Set([id]);let change=true;while(change){change=false;for(const n of state.entities)if(n.parentId&&found.has(n.parentId)&&!found.has(n.id)){found.add(n.id);change=true}}return found}
function balance(state:WorkspaceState,id?:string){const b=financialSummary(state,id);return {...b,expense:b.expenses,latest:b.asOf}}
function recordedWorkCost(state:WorkspaceState,work:WorkOrder){const linked=state.ledger.filter(e=>e.workId===work.id&&e.kind==='expense');return linked.length?linked.filter(e=>!e.voidedAt).reduce((sum,e)=>sum+Math.round(e.amount*100),0)/100:work.actualAmount}
function displayValue(value:FieldValue|undefined,unit?:string,fieldType?:FieldDefinition['type'],fieldKey?:string){return value===null||value===undefined||value===''?'Нет данных':fieldKey==='geo_height_source'?aktauHeightLabels[String(value)]||String(value):fieldKey==='geo_kind'?aktauKindLabels[String(value)]||String(value):fieldType==='date'&&typeof value==='string'?date(value):typeof value==='boolean'?(value?'Да':'Нет'):typeof value==='number'?unit==='°'?value.toLocaleString('ru-RU',{minimumFractionDigits:6,maximumFractionDigits:6})+' °':(Number.isInteger(value)&&value>=1800&&value<=2200&&!unit?String(value):number(value))+(unit?' '+unit:''):String(value)+(unit?' '+unit:'')}

let focusSequence=0;
function readWorkspacePosition(): NavigationPosition {
 const main=document.getElementById('workspace-main');
 const active=document.activeElement;
 let focusKey:string|undefined;
 if(active instanceof HTMLElement&&active!==document.body){
   focusKey=active.dataset.qalaReturnFocus||(active.dataset.qalaReturnFocus='f'+(++focusSequence));
 }
 return {x:window.scrollX,y:window.scrollY,mainScroll:main?.scrollTop||0,
   focusKey};
}

function RelatedObjectList({nodes,types,onPick}:{nodes:Entity[];types:WorkspaceState['types'];onPick:(id:string)=>void}) {
 return nodes.length?<div className="object-links">{nodes.map(node=><button key={node.id} type="button" onClick={()=>onPick(node.id)}>
   <span className="object-icon"><EntityIcon type={node.typeId}/></span><span><strong>{node.name}</strong>
     <small>{types.find(type=>type.id===node.typeId)?.label} · {statusLabel[node.status]}</small></span><ChevronRight size={15}/>
 </button>)}</div>:<p className="muted inline-empty">Связанные объекты ещё не добавлены.</p>;
}

export default function CityApp({signOutPath}:{signOutPath:string}){
 const standaloneClient=(import.meta.env as ImportMetaEnv & {QALA_STANDALONE?:boolean}).QALA_STANDALONE===true;
 const [state,setState]=useState<WorkspaceState|null>(null);const[meta,setMeta]=useState<WorkspaceMeta|null>(null);const[error,setError]=useState(()=>typeof window==='undefined'?'':navigationContextError(window.location.hash)||'');const[toast,setToast]=useState('');const[busy,setBusy]=useState(false);const[page,setPage]=useState<Page>(()=>typeof window==='undefined'?'home-preview':parseWorkspaceRoute(window.location.hash)?.page||(/^#invite=/.test(window.location.hash)?'access':'home-preview'));const[aktauRoute,setAktauRoute]=useState<AktauRoute>({view:'city',featureId:null,location:normalizeHousePassportLocation()});const aktauRouteRef=useRef(aktauRoute);const aktauView=aktauRoute.view;const aktauFeatureId=aktauRoute.featureId;const[aktauMapRequest,setAktauMapRequest]=useState<((AktauMapRequest | { cityOverview:true; nonce:number }) & {routeHash?:string})|null>(null);const[selectedId,setSelectedId]=useState<string>(()=>typeof window==='undefined'?'building-18':parseWorkspaceRoute(window.location.hash)?.objectId||'building-18');const[section,setSection]=useState<SectionKey>('overview');const[search,setSearch]=useState('');const[typeFilter,setTypeFilter]=useState('all');const[statusFilter,setStatusFilter]=useState('all');const[mode,setMode]=useState<'3d'|'2d'>('3d');const[layer,setLayer]=useState<'all'|'water'|'heat'|'electric'>('all');const[layerMenu,setLayerMenu]=useState(false);const[focusNonce,setFocusNonce]=useState(0);const[editor,setEditor]=useState<Editor>(null);const[workCaseId,setWorkCaseId]=useState<string|null>(null);const[documentId,setDocumentId]=useState<string|null>(null);const[publicationId,setPublicationId]=useState<string|null>(null);const[governanceId,setGovernanceId]=useState<string|null>(null);const[regulatoryId,setRegulatoryId]=useState<string|null>(null);const[dataReviewId,setDataReviewId]=useState<string|null>(null);const[bankStatementId,setBankStatementId]=useState<string|null>(null);const[mobileNav,setMobileNav]=useState(false);const[expanded,setExpanded]=useState<Set<string>>(new Set());const[builderType,setBuilderType]=useState('building');const[workspaceId,setWorkspaceId]=useState(()=>typeof window==='undefined'?'':navigationWorkspaceId(window.location.hash));const[portalOrganizationId,setPortalOrganizationId]=useState(()=>typeof window==='undefined'?'':parseWorkspaceRoute(window.location.hash)?.organizationId||'');const[accessOrganizationId,setAccessOrganizationId]=useState(()=>typeof window==='undefined'?'':parseWorkspaceRoute(window.location.hash)?.organizationId||'');const[pendingRecordId,setPendingRecordId]=useState<string|null>(()=>typeof window==='undefined'||navigationContextError(window.location.hash)?null:parseRecordRoute(window.location.hash)?.id||null);const[operationsTab,setOperationsTab]=useState<OperationsTab>('tariffs');const[operationsEntity,setOperationsEntity]=useState('');const[operationsRecordId,setOperationsRecordId]=useState('');const[houseEditor,setHouseEditor]=useState<(HousePassportEditRequest & {houseId?:string})|null>(null);const[houseLocation,setHouseLocation]=useState<HousePassportLocation>({nodeId:'passport'});const houseNodeId=houseLocation.nodeId;const setHouseNodeId=useCallback((nodeId:string)=>setHouseLocation(normalizeHousePassportLocation({nodeId})),[]);const[operationsFund,setOperationsFund]=useState<'current'|'savings'|undefined>();const[operationsInitialEditor,setOperationsInitialEditor]=useState<'tariff'|'ledger'|'reading'|undefined>();const[operationsNonce,setOperationsNonce]=useState(0);const[houseOperation,setHouseOperation]=useState<{tab:OperationsTab;entityId:string;fund?:'current'|'savings';workId?:string;entryKind?:'expense'|'commitment';commitmentId?:string}|null>(null);const loadGeneration=useRef(0);const selectedWorkspaceRef=useRef(workspaceId);const loadedWorkspaceRef=useRef('');const pendingWorkspaceEntry=useRef<string|null>(null);const[workspaceRequest,setWorkspaceRequest]=useState(0);
 const [homeLayout,setHomeLayout]=useState<HomeLayout>(()=>typeof window==='undefined'?'map':parseWorkspaceRoute(window.location.hash)?.homeLayout||'map');
 const homeMapMemory=useRef<AktauExplorerMemory|null>(null);
 const revealCityPanel=useRef(false);
 const mobileMenuButton = useRef<HTMLButtonElement>(null);
 const mobileCloseButton = useRef<HTMLButtonElement>(null);
 const closeMobileNavigation = useCallback(() => {
   setMobileNav(false);
   mobileMenuButton.current?.focus();
 }, []);
 useEffect(() => {
   if (!mobileNav) return;
   mobileCloseButton.current?.focus();
   const escape = (event: KeyboardEvent) => {
     if (event.key === 'Escape' && !event.defaultPrevented) closeMobileNavigation();
   };
   window.addEventListener('keydown', escape);
   return () => window.removeEventListener('keydown', escape);
 }, [mobileNav, closeMobileNavigation]);
 const mapRequestNonce=useRef(0);
 const [networkMapSelection,setNetworkMapSelection]=useState<{ featureId:string|null; epoch:number }|null>(null);
 const [networkCityRoute,setNetworkCityRoute]=useState<{ route:CityRoute; epoch:number }|null>(null);
 const [requestId,setRequestId]=useState<string|null>(null);
 const [engineeringReport,setEngineeringReport]=useState<{ rootIds:string[]; organizationRootIds?:string[]; epoch:number }|null>(null);
 const [portalOperationsRoute,setPortalOperationsRoute]=useState<OperationsRoute>(()=>typeof window==='undefined'?{}:parseWorkspaceRoute(window.location.hash)?.operations||{});
 const [mandateId,setMandateId]=useState<string|null>(null);
 const [mandateSubjectId,setMandateSubjectId]=useState('');
 const [mandateHouseId,setMandateHouseId]=useState(()=>typeof window==='undefined'?'':parseWorkspaceRoute(window.location.hash)?.page==='mandates'?parseWorkspaceRoute(window.location.hash)?.objectId||'':'');
 const [calendarTarget,setCalendarTarget]=useState(()=>typeof window==='undefined'?'':parseWorkspaceRoute(window.location.hash)?.page==='calendar'?parseWorkspaceRoute(window.location.hash)?.objectId||'':'');
 const [myWorkEntry,setMyWorkEntry]=useState({view:'work' as 'work'|'inbox',nonce:0});
 const [membershipId,setMembershipId]=useState(()=>{if(typeof window==='undefined')return '';if(navigationContextError(window.location.hash))return '!invalid-membership-selector';const linked=navigationMembershipId(window.location.hash);if(linked)return linked;const workspace=navigationWorkspaceId(window.location.hash);try{return workspace?restoreWorkspaceContext(window.sessionStorage,workspace):''}catch{return ''}});
 const selectedMembershipRef=useRef(membershipId);
 const contextEpoch=useRef(0);
 const projection=useRef<WorkspaceResponse|null>(null);
 const mutationEpoch=useRef(0);
 const isContextCurrent=useCallback(()=>selectedWorkspaceRef.current===workspaceId&&selectedMembershipRef.current===membershipId&&contextEpoch.current===workspaceRequest,[workspaceId,membershipId,workspaceRequest]);
 const [navigation]=useState(()=>new WorkspaceNavigationTrail<RouteScreen>());
 const [financeView,setFinanceView]=useState<FinanceNavigationView>();
 const [requestView,setRequestView]=useState<RequestNavigationView>();
 const aktauExplorerMemory=useRef<AktauExplorerMemory|null>(null);
 const routeSync=useRef<()=>void>(()=>{});
 const currentVisit=useRef<{hash:string;state:unknown;scope:string;label:string}|null>(null);
 const synchronizedVisit=useRef<{hash:string;id:number|null}|null>(null);
 const restoredVisit=useRef<{hash:string;position:NavigationPosition|undefined}|null>(null);
 const routeScope=JSON.stringify([workspaceId||meta?.workspaceId,membershipId||meta?.membershipId,
   meta?.organizationId,meta?.currentParticipantId,meta?.membershipVersion,workspaceRequest,portalOrganizationId,accessOrganizationId]);
 const passportLabel=aktauView==='house'&&(aktauRoute.location.recordId
   ?state?.entities.find(item=>item.id===aktauRoute.location.recordId)?.name
   :aktauRoute.location.nodeId!=='passport'?getHousePassportNode(aktauRoute.location.nodeId)?.label
     :state?.entities.find(item=>item.data.geo_source_id===aktauFeatureId)?.name);
 const label=documentId?'Документ':workCaseId?'Дело работы':requestId?'Дело обращения':engineeringReport?.epoch===workspaceRequest?'Инженерный отчёт':
   page==='aktau'?(aktauView==='house'?(passportLabel||'Паспорт объекта'):aktauView==='sources'?'Документы города':'Карта Актау'):
   nav.find(item=>item.id===page)?.title||'Рабочее пространство';
 const canNavigate=useCallback(()=>typeof window==='undefined'||canLeaveWorkspaceDraft(document,message=>window.confirm(message)),[]);
 const writeInternalHash=useCallback((hash:string,replace=false)=>{
   const current=window.location.hash;
   if(current===hash)return;
   synchronizedVisit.current=null;
   if(replace)navigation.replace(window.history,current,hash,routeScope);
   else navigation.push(window.history,current,hash,routeScope,currentVisit.current?.label||'Рабочее пространство',readWorkspacePosition());
 },[navigation,routeScope]);
 const rememberFinanceView=(patch:Omit<FinanceNavigationView,'scope'>)=>setFinanceView(previous=>
   ({...(previous?.scope===routeScope?previous:{}),...patch,scope:routeScope}));
 const rememberRequestsView=useCallback((preferences:RequestsViewState)=>setRequestView({scope:routeScope,preferences}),[routeScope]);
 const restoreScreen=useCallback((screen:RouteScreen)=>{
   aktauRouteRef.current=screen.aktau;setAktauRoute(screen.aktau);setPage(screen.page);setHomeLayout(screen.homeLayout);
   setSelectedId(screen.selected);setSection(screen.section);setHouseLocation(screen.house);
   setDocumentId(screen.document);setWorkCaseId(screen.work);setPublicationId(screen.publication);
   setRequestId(screen.request);setMandateId(screen.mandate);setGovernanceId(screen.governance);
   setRegulatoryId(screen.regulatory);setDataReviewId(screen.review);setBankStatementId(screen.statement);
   setPortalOrganizationId(screen.portal);setAccessOrganizationId(screen.access);setPortalOperationsRoute(screen.organizationOperations);
   setCalendarTarget(screen.calendar);setMandateHouseId(screen.mandateHouse);setMandateSubjectId(screen.mandateSubject);
   setOperationsTab(screen.operation.tab);setOperationsEntity(screen.operation.entity);
   setOperationsRecordId(screen.operation.record);setOperationsFund(screen.operation.fund);setOperationsInitialEditor(undefined);
   setSearch(screen.search);setTypeFilter(screen.type);setStatusFilter(screen.status);setMyWorkEntry(screen.myWork);
   setFinanceView(screen.financeView);setRequestView(screen.requestView);
   setEngineeringReport(screen.engineering);setPendingRecordId(null);setAktauMapRequest(null);setMobileNav(false);
   setEditor(null);setHouseEditor(null);setHouseOperation(null);setError('');
 },[]);
 const liveNavigation=useRef({routeScope,restoreScreen,canNavigate});
 useLayoutEffect(()=>{
   liveNavigation.current={routeScope,restoreScreen,canNavigate};
   navigation.keepScope(routeScope);
   if(!state||!meta||pendingRecordId||!isContextCurrent())return;
   const hash=window.location.hash;
   navigation.adopt(window.history,hash,routeScope,label,{
     page,homeLayout,aktau:aktauRoute,house:houseLocation,selected:selectedId,section,
     document:documentId,work:workCaseId,publication:publicationId,request:requestId,mandate:mandateId,
     governance:governanceId,regulatory:regulatoryId,review:dataReviewId,statement:bankStatementId,
     portal:portalOrganizationId,access:accessOrganizationId,organizationOperations:portalOperationsRoute,
     calendar:calendarTarget,mandateHouse:mandateHouseId,mandateSubject:mandateSubjectId,
     operation:{tab:operationsTab,entity:operationsEntity,record:operationsRecordId,fund:operationsFund},
     search,type:typeFilter,status:statusFilter,myWork:myWorkEntry,engineering:engineeringReport,
     financeView:financeView?.scope===routeScope?financeView:undefined,requestView:requestView?.scope===routeScope?requestView:undefined,
   });
   currentVisit.current={hash,state:window.history.state,scope:routeScope,label};
   const pending=restoredVisit.current;
   if(pending?.hash!==hash)return;
   restoredVisit.current=null;
   const position=pending.position;
   if(!position)return;
   requestAnimationFrame(()=>requestAnimationFrame(()=>{
     if(window.location.hash!==hash||liveNavigation.current.routeScope!==routeScope)return;
     window.scrollTo({left:position.x,top:position.y,behavior:'instant'});
     const main=document.getElementById('workspace-main');if(main)main.scrollTop=position.mainScroll;
     if(position.focusKey)document.querySelector<HTMLElement>('[data-qala-return-focus="'+position.focusKey+'"]')?.focus({preventScroll:true});
   }));
 });
 useEffect(()=>{
   const savePosition=()=>{const visit=currentVisit.current;if(visit&&visit.hash===window.location.hash)
     navigation.savePosition(visit.state,visit.hash,visit.scope,readWorkspacePosition());};
   const protect=(event:BeforeUnloadEvent)=>{
     if(workspaceDrafts(document).length){event.preventDefault();event.returnValue='';}
   };
   window.addEventListener('scroll',savePosition,{passive:true,capture:true});document.addEventListener('focusin',savePosition);
   window.addEventListener('beforeunload',protect);
   return()=>{window.removeEventListener('scroll',savePosition,true);document.removeEventListener('focusin',savePosition);
     window.removeEventListener('beforeunload',protect);};
 },[navigation]);
 // All successful response paths synchronously advance this reference before scheduling React state.
 const commitResponse=useCallback((response:WorkspaceResponse,resolveMembership=false)=>{
   if(!isContextCurrent()||!canApplyWorkspaceResponse(projection.current,response,{workspaceId:workspaceId||loadedWorkspaceRef.current||undefined,membershipId},resolveMembership))return false;
   const previous=projection.current;
   const sameContext=!!previous&&previous.meta.workspaceId===response.meta.workspaceId&&(previous.meta.membershipId||'')===(response.meta.membershipId||'');
   const versionChanged=sameContext&&previous.meta.membershipVersion!==undefined&&response.meta.membershipVersion!==previous.meta.membershipVersion;
   // Existing-object permission changes represent a new access boundary. New
   // records within the same allowed roots do not discard an ordinary draft.
   const scopeChanged=sameContext&&!previous.meta.isOwner&&previous.meta.role!=='owner'&&(
     previous.meta.organizationId!==response.meta.organizationId||
     previous.meta.canWrite!==response.meta.canWrite||previous.meta.isOwner!==response.meta.isOwner||previous.meta.role!==response.meta.role||
     JSON.stringify(previous.meta.assignedEntityIds)!==JSON.stringify(response.meta.assignedEntityIds)||
     JSON.stringify(previous.meta.createPermissions)!==JSON.stringify(response.meta.createPermissions)||
     Object.keys(previous.meta.permissions||{}).some(id=>JSON.stringify(previous.meta.permissions?.[id])!==JSON.stringify(response.meta.permissions?.[id]))
   );
   if(versionChanged||scopeChanged){
     contextEpoch.current++;mutationEpoch.current++;loadGeneration.current++;
     projection.current=response;setState(response.state);setMeta(response.meta);setWorkspaceRequest(contextEpoch.current);
     setBusy(false);setToast('');setError('');setPendingRecordId(null);setDocumentId(null);setWorkCaseId(null);setPublicationId(null);setGovernanceId(null);setRequestId(null);setMandateId(null);setRegulatoryId(null);setDataReviewId(null);setBankStatementId(null);setEditor(null);setHouseEditor(null);setHouseOperation(null);setAktauMapRequest(null);
     setSelectedId('');setSearch('');setOperationsEntity('');setOperationsRecordId('');setCalendarTarget('');setMandateSubjectId('');setMandateHouseId('');setHouseLocation({nodeId:'passport'});
     const route={...aktauRouteRef.current,city:undefined,location:{nodeId:'passport'}};aktauRouteRef.current=route;setAktauRoute(route);
     // The response is accepted into a fresh generation. Its old caller must
     // not continue a form, navigation, preview or download in that generation.
     return false;
   }
   projection.current=response;setState(response.state);setMeta(response.meta);return true;
 },[isContextCurrent,workspaceId,membershipId]);
 const denyContext=useCallback((message:string)=>{
   if(!isContextCurrent())return;
   contextEpoch.current++;mutationEpoch.current++;loadGeneration.current++;projection.current=null;loadedWorkspaceRef.current='';
   setState(null);setMeta(null);setBusy(false);setToast('');setError(message);setPendingRecordId(null);setDocumentId(null);setWorkCaseId(null);setPublicationId(null);setGovernanceId(null);setRequestId(null);setMandateId(null);setRegulatoryId(null);setDataReviewId(null);setBankStatementId(null);setEditor(null);setHouseEditor(null);setHouseOperation(null);
 },[isContextCurrent]);
 useEffect(()=>{
   if((import.meta.env as ImportMetaEnv & {QALA_STANDALONE?:boolean}).QALA_STANDALONE!==true)return;
   let original:string|null=null;
   try{original=window.localStorage.getItem('qala-auth-generation')}catch{}
   const changed=()=>{
     let current:string|null=null;try{current=window.localStorage.getItem('qala-auth-generation')}catch{return}
     if(current===original)return;
     denyContext('Аккаунт изменён в другом окне. Войдите заново.');
     window.location.replace('/login');
   };
   const storage=(event:StorageEvent)=>{if(event.key==='qala-auth-generation')changed()};
   window.addEventListener('storage',storage);window.addEventListener('focus',changed);
   return()=>{window.removeEventListener('storage',storage);window.removeEventListener('focus',changed)};
 },[denyContext]);
 const retryLoad=useCallback(()=>{
   const message=navigationContextError(window.location.hash);if(message){setError(message);return;}
   contextEpoch.current++;mutationEpoch.current++;loadGeneration.current++;projection.current=null;setBusy(false);setError('');setWorkspaceRequest(contextEpoch.current);
 },[]);
 const refreshResponse=useCallback((response:WorkspaceResponse)=>commitResponse(response),[commitResponse]);
 const changePortalOperationsRoute=useCallback((operations:OperationsRoute)=>{if(!isContextCurrent()||!canNavigate())return;const hash=formatWorkspaceRoute({page:'organizations',workspaceId:workspaceId||meta?.workspaceId,membershipId:membershipId||undefined,organizationId:portalOrganizationId||meta?.organizationId||undefined,operations});setPortalOperationsRoute(operations);writeInternalHash(hash)},[isContextCurrent,canNavigate,writeInternalHash,workspaceId,membershipId,meta?.workspaceId,meta?.organizationId,portalOrganizationId]);
 const liveSync=useWorkspaceLiveSync({projection,workspaceId:meta?.workspaceId||'',membershipId:meta?.membershipId||'',revision:state?.revision??-1,busy,generation:loadGeneration,mutationEpoch,onResponse:refreshResponse,onDenied:denyContext});
 const writeAktauRoute=useCallback((next:AktauRoute,replace=false)=>{if(!isContextCurrent())return;
   const normalized={...next,workspaceId:selectedWorkspaceRef.current||loadedWorkspaceRef.current||undefined,membershipId:selectedMembershipRef.current||undefined,location:normalizeHousePassportLocation(next.location)};
   aktauRouteRef.current=normalized;setAktauRoute(normalized);
   if(typeof window!=='undefined')writeInternalHash(formatAktauRoute(normalized),replace);
 },[isContextCurrent,writeInternalHash]);
 const navigatePage=useCallback((next:Page,context?:{organizationId?:string;objectId?:string;homeLayout?:HomeLayout})=>{if(!isContextCurrent()||!canNavigate())return;
   if(next==='aktau')writeAktauRoute(aktauRouteRef.current);
   else {
     const organizationId=context?.organizationId??(next==='organizations'?portalOrganizationId:next==='access'?accessOrganizationId:undefined);
     const operations=next==='organizations'?(context?.organizationId&&context.organizationId!==portalOrganizationId?{}:portalOperationsRoute):{};
     const hash=formatWorkspaceRoute({page:next,workspaceId:workspaceId||meta?.workspaceId,membershipId:membershipId||undefined,objectId:next==='calendar'?context?.objectId:context?.objectId??selectedId,organizationId,...(next==='organizations'?{operations}:{}),...(next==='home-preview'?{homeLayout:context?.homeLayout||homeLayout}:{})});
     if(next==='organizations')setPortalOperationsRoute(operations);
     writeInternalHash(hash);
     if(context?.organizationId){if(next==='organizations')setPortalOrganizationId(context.organizationId);if(next==='access')setAccessOrganizationId(context.organizationId)}
   }
   if(next==='networks'){
     const entityId=context?.objectId??selectedId;
     setNetworkMapSelection(null);setAktauMapRequest(entityId?{entityId,nonce:++mapRequestNonce.current}:null);
   }else setAktauMapRequest(null);
   if(next==='calendar')setCalendarTarget(context?.objectId||'');
   if(next==='operations'){setOperationsRecordId('');setOperationsNonce(value=>value+1)}
   if(next==='home-preview'&&context?.homeLayout)setHomeLayout(context.homeLayout);
   setPage(next);setPendingRecordId(null);setDocumentId(null);setPublicationId(null);setGovernanceId(null);setRequestId(null);setMandateId(null);setRegulatoryId(null);setDataReviewId(null);setBankStatementId(null);setWorkCaseId(null);setEditor(null);setHouseEditor(null);setHouseOperation(null);setEngineeringReport(null);setMobileNav(false);setError('');
 },[workspaceId,membershipId,meta?.workspaceId,selectedId,portalOrganizationId,accessOrganizationId,writeAktauRoute,writeInternalHash,canNavigate,isContextCurrent,portalOperationsRoute,homeLayout]);
 // Feature selection is synchronous with its following navigation; it does not overwrite the previous history entry.
 const setAktauFeatureId=useCallback((featureId:string|null)=>{if(!isContextCurrent())return;const current=aktauRouteRef.current;const next={...current,featureId,location:featureId===current.featureId?current.location:normalizeHousePassportLocation()};aktauRouteRef.current=next;setAktauRoute(next)},[isContextCurrent]);
 const navigateAktau=useCallback((view:AktauView)=>{if(!isContextCurrent()||!canNavigate())return;const current=aktauRouteRef.current;writeAktauRoute({...current,view,featureId:current.featureId||(view==='house'?FEATURED_HOUSE_ID:null),location:view==='house'?current.location:normalizeHousePassportLocation()});setAktauMapRequest(null);setPage('aktau');setMobileNav(false)},[writeAktauRoute,isContextCurrent,canNavigate]);
 const openAktauMap=useCallback((featureId:string)=>{if(!isContextCurrent()||!canNavigate())return;writeAktauRoute({view:'city',featureId,location:normalizeHousePassportLocation()});setAktauMapRequest({featureId,nonce:++mapRequestNonce.current});setPage('aktau');setMobileNav(false)},[writeAktauRoute,isContextCurrent,canNavigate]);
 const changeHouseLocation=useCallback((location:HousePassportLocation,featureId?:string)=>{if(!isContextCurrent()||!canNavigate())return;const current=aktauRouteRef.current;writeAktauRoute({view:'house',featureId:featureId||current.featureId||FEATURED_HOUSE_ID,location})},[writeAktauRoute,isContextCurrent,canNavigate]);
 useEffect(()=>{
   const syncMapRequest=(target:{featureId:string}|{entityId:string}|null)=>{
     const routeHash=window.location.hash;
     const request=target?{...target,routeHash,nonce:++mapRequestNonce.current}:null;
     setAktauMapRequest(current=>request&&current?.routeHash===routeHash?current:request);
   };
   const sync=()=>{
     if(!window.location.hash||window.location.hash==='#'){
       window.history.replaceState(window.history.state,'',formatWorkspaceRoute({page:'home-preview',homeLayout:'map'}));
     }
     pendingWorkspaceEntry.current=null;const linkedWorkspace=navigationWorkspaceId(window.location.hash);let linkedMembership=navigationMembershipId(window.location.hash);const contextError=navigationContextError(window.location.hash);if(contextError){mutationEpoch.current++;loadGeneration.current++;contextEpoch.current++;projection.current=null;loadedWorkspaceRef.current='';selectedMembershipRef.current='!invalid-membership-selector';setMembershipId('!invalid-membership-selector');setWorkspaceRequest(contextEpoch.current);setState(null);setMeta(null);setBusy(false);setError(contextError);setPendingRecordId(null);setEditor(null);setHouseEditor(null);setHouseOperation(null);setDocumentId(null);setWorkCaseId(null);setPublicationId(null);setGovernanceId(null);setRequestId(null);setMandateId(null);setRegulatoryId(null);setDataReviewId(null);setBankStatementId(null);return}if(linkedWorkspace&&!linkedMembership){try{linkedMembership=restoreWorkspaceContext(window.sessionStorage,linkedWorkspace)}catch{}}
     if(linkedWorkspace&&(linkedWorkspace!==selectedWorkspaceRef.current||linkedMembership!==selectedMembershipRef.current)){projection.current=null;loadedWorkspaceRef.current='';mutationEpoch.current++;loadGeneration.current++;selectedWorkspaceRef.current=linkedWorkspace;selectedMembershipRef.current=linkedMembership;setWorkspaceId(linkedWorkspace);setMembershipId(linkedMembership);contextEpoch.current++;setWorkspaceRequest(contextEpoch.current);setState(null);setMeta(null);setBusy(false);setToast('');setSearch('');setOperationsEntity('');setOperationsRecordId('');}
     const workspaceRoute=parseWorkspaceRoute(window.location.hash);if(workspaceRoute){if(workspaceRoute.workspaceId&&selectedWorkspaceRef.current!==workspaceRoute.workspaceId){mutationEpoch.current++;selectedWorkspaceRef.current=workspaceRoute.workspaceId;loadGeneration.current++;setWorkspaceId(workspaceRoute.workspaceId);setState(null);setMeta(null)}setPage(workspaceRoute.page);if(workspaceRoute.page==='home-preview')setHomeLayout(workspaceRoute.homeLayout||'map');setEngineeringReport(workspaceRoute.report?{rootIds:workspaceRoute.objectId?[workspaceRoute.objectId]:[],epoch:contextEpoch.current}:null);if(workspaceRoute.page==='house-operations')setHouseLocation(workspaceRoute.passport||{nodeId:'passport'});if(workspaceRoute.page==='networks'){setNetworkMapSelection(null);setSelectedId(workspaceRoute.objectId||'');syncMapRequest(workspaceRoute.objectId?{entityId:workspaceRoute.objectId}:null)}else{syncMapRequest(null);if(workspaceRoute.objectId)setSelectedId(workspaceRoute.objectId);}if(workspaceRoute.page==='calendar')setCalendarTarget(workspaceRoute.objectId||'');if(workspaceRoute.page==='mandates'){setMandateHouseId(workspaceRoute.objectId||'');setMandateSubjectId('')}if(workspaceRoute.page==='operations'){setOperationsEntity(workspaceRoute.objectId||'');setOperationsRecordId('');setOperationsNonce(value=>value+1)}if(workspaceRoute.page==='organizations'){setPortalOrganizationId(workspaceRoute.organizationId||'');setPortalOperationsRoute(workspaceRoute.operations||{})}if(workspaceRoute.page==='access')setAccessOrganizationId(workspaceRoute.organizationId||'');setPendingRecordId(null);setDocumentId(null);setPublicationId(null);setGovernanceId(null);setRequestId(null);setMandateId(null);setRegulatoryId(null);setDataReviewId(null);setBankStatementId(null);setEditor(null);setHouseEditor(null);setWorkCaseId(null);setHouseOperation(null);setMobileNav(false);setError('');return}setEngineeringReport(null);const recordRoute=parseRecordRoute(window.location.hash);if(recordRoute){if(recordRoute.workspaceId && selectedWorkspaceRef.current!==recordRoute.workspaceId){mutationEpoch.current++;selectedWorkspaceRef.current=recordRoute.workspaceId;loadGeneration.current++;setWorkspaceId(recordRoute.workspaceId);setState(null);setMeta(null)}syncMapRequest(null);setPendingRecordId(recordRoute.id);setDocumentId(null);setPublicationId(null);setGovernanceId(null);setRequestId(null);setMandateId(null);setRegulatoryId(null);setDataReviewId(null);setBankStatementId(null);setEditor(null);setHouseEditor(null);setWorkCaseId(null);return}const route=parseAktauRoute(window.location.hash);if(!route)return;if(route.workspaceId&&selectedWorkspaceRef.current!==route.workspaceId){mutationEpoch.current++;selectedWorkspaceRef.current=route.workspaceId;loadGeneration.current++;setWorkspaceId(route.workspaceId);setState(null);setMeta(null)}aktauRouteRef.current=route;setAktauRoute(route);syncMapRequest(route.featureId&&['city','district'].includes(route.view)?{featureId:route.featureId}:null);setPage('aktau');setEditor(null);setDocumentId(null);setPublicationId(null);setGovernanceId(null);setRequestId(null);setMandateId(null);setRegulatoryId(null);setDataReviewId(null);setBankStatementId(null);setWorkCaseId(null);setHouseEditor(null);setHouseOperation(null);setMobileNav(false)};
   routeSync.current=sync;
   let rejectedReturn:{hash:string;id:number|null;scope:string}|null=null;
   const syncHistory=()=>{
     const hash=window.location.hash,state=window.history.state;
     const entryId=navigation.identity(state);
     const visit=currentVisit.current,live=liveNavigation.current;
     if(rejectedReturn?.hash===hash&&rejectedReturn.id===entryId&&visit?.scope===rejectedReturn.scope){
       rejectedReturn=null;synchronizedVisit.current={hash,id:entryId};return;
     }
     if(synchronizedVisit.current?.hash===hash&&synchronizedVisit.current.id===entryId)return;
     if(visit&&(visit.hash!==hash||navigation.identity(visit.state)!==entryId)&&!live.canNavigate()){
       const offset=navigation.travelOffset({hash,state},visit,visit.scope);
       if(offset){rejectedReturn={hash:visit.hash,id:navigation.identity(visit.state),scope:visit.scope};window.history.go(offset);return;}
       // A pasted fragment or an untracked entry must stay on this page. Forget
       // the replaced slot's predecessor instead of assuming an external one.
       const original=navigation.restore(visit.state,visit.hash,visit.scope);
       window.history.replaceState(null,'',visit.hash||'#');
       if(original){navigation.adopt(window.history,visit.hash,visit.scope,visit.label,original.screen);visit.state=window.history.state;}
       synchronizedVisit.current={hash:visit.hash,id:navigation.identity(window.history.state)};return;
     }
     synchronizedVisit.current={hash,id:entryId};
     const restored=navigation.restore(state,hash,live.routeScope);
     if(restored){restoredVisit.current={hash,position:restored.position};live.restoreScreen(restored.screen);return;}
     sync();
   };
   syncHistory();window.addEventListener('hashchange',syncHistory);window.addEventListener('popstate',syncHistory);
   return()=>{window.removeEventListener('hashchange',syncHistory);window.removeEventListener('popstate',syncHistory)};
 },[navigation]);
 const publicNav=[{id:'city' as const,title:'Карта всего города',icon:MapPin},{id:'sources' as const,title:'Городские документы',icon:FileText}];
 const openCityOverview=()=>{
   if(!isContextCurrent()||!canNavigate())return;
   writeAktauRoute({view:'city',featureId:null,location:normalizeHousePassportLocation()});
   setAktauMapRequest({cityOverview:true,nonce:++mapRequestNonce.current});
   setPage('aktau');setMobileNav(false);
 };
 const openCityOperations=useCallback((city:CityRoute,reveal=false)=>{if(!isContextCurrent()||!canNavigate())return;if(reveal)revealCityPanel.current=true;writeAktauRoute({...aktauRouteRef.current,view:'city',city});setPage('aktau');setMobileNav(false);setRequestId(null);setEditor(null);setWorkCaseId(null);setDocumentId(null);setEngineeringReport(null)},[isContextCurrent,writeAktauRoute,canNavigate]);
 useLayoutEffect(()=>{
   if(!revealCityPanel.current||page!=='aktau'||aktauView!=='city')return;
   const panel=document.querySelector<HTMLElement>('.city-operations');
   if(!panel)return;
   revealCityPanel.current=false;
   panel.scrollIntoView({block:'start'});
   panel.tabIndex=-1;
   panel.focus({preventScroll:true});
 });
 const changeAktauMapCityRoute=useCallback((city:CityRoute)=>{
   if(!isContextCurrent())return;
   const current=aktauRouteRef.current;
   setAktauMapRequest(null);writeAktauRoute({...current,city});
 },[isContextCurrent,writeAktauRoute]);
 const changeNetworkCityRoute=(route:CityRoute)=>{
   if(isContextCurrent())setNetworkCityRoute({route,epoch:workspaceRequest});
 };
 const changeWorkspace=useCallback((id:string,selectedMembershipId?:string|null)=>{if(!canNavigate())return;projection.current=null;const nextMembership=selectedMembershipId||'';selectedMembershipRef.current=nextMembership;setMembershipId(nextMembership);try{rememberWorkspaceContext(window.sessionStorage,{workspaceId:id,membershipId:nextMembership})}catch{}mutationEpoch.current++;selectedWorkspaceRef.current=id;loadedWorkspaceRef.current='';pendingWorkspaceEntry.current=id;loadGeneration.current++;contextEpoch.current++;setWorkspaceRequest(contextEpoch.current);const route={...aktauRouteRef.current,workspaceId:id||undefined,membershipId:nextMembership||undefined,location:normalizeHousePassportLocation()};aktauRouteRef.current=route;setAktauRoute(route);window.history.pushState(null,'',formatWorkspaceRoute({page:'registry',workspaceId:id,membershipId:nextMembership||undefined}));setAktauMapRequest(null);setHouseNodeId('passport');setBusy(false);setToast('');setWorkspaceId(id);setMandateSubjectId('');setMandateHouseId('');setPortalOrganizationId('');setPortalOperationsRoute({});setAccessOrganizationId('');setPendingRecordId(null);setDocumentId(null);setPublicationId(null);setGovernanceId(null);setRequestId(null);setMandateId(null);setRegulatoryId(null);setDataReviewId(null);setBankStatementId(null);setState(null);setMeta(null);setPage('registry');setSelectedId('');setEditor(null);setWorkCaseId(null);setHouseEditor(null);setHouseOperation(null);setSearch('');setError('');setOperationsEntity('');setOperationsRecordId('')},[canNavigate,setHouseNodeId]);
 const load=useCallback(async()=>{
   if(!isContextCurrent())return;
   const contextError=navigationContextError(window.location.hash);if(contextError){denyContext(contextError);return;}
   const generation=++loadGeneration.current,epoch=mutationEpoch.current;
   try{
     const response=await fetch(workspaceApiUrl('/api/workspace',{workspaceId,membershipId}),{cache:'no-store',headers:{...workspaceContextHeaders({workspaceId,membershipId}),'X-Qala-View':'view-1'}});
     const body=await response.json() as {format?:string};
     const data=(response.ok&&body?.format ? readWorkspaceView(body,null) : body) as WorkspaceResponse & {error?:string;code?:string};
     if(!isContextCurrent()||generation!==loadGeneration.current||epoch!==mutationEpoch.current)return;
     if(!response.ok){denyContext(data.error||'Не удалось загрузить город');return;}
     if(!commitResponse(data,true))return;
     if(data.meta.membershipId&&data.meta.membershipId!==membershipId){selectedMembershipRef.current=data.meta.membershipId;setMembershipId(data.meta.membershipId)}
     try{rememberWorkspaceContext(window.sessionStorage,{workspaceId:data.meta.workspaceId,membershipId:data.meta.membershipId})}catch{}
     loadedWorkspaceRef.current=data.meta.workspaceId||workspaceId;
     if(pendingWorkspaceEntry.current===workspaceId){pendingWorkspaceEntry.current=null;const landing=workspaceLandingRoute(data.meta);window.history.replaceState(window.history.state,'',formatWorkspaceRoute(landing));setPage(landing.page);setPortalOrganizationId(landing.organizationId||'')}
     else if(data.meta.organizationId&&!/^#(aktau|records|invite|workspace)/.test(window.location.hash)){const landing=workspaceLandingRoute(data.meta);window.history.replaceState(window.history.state,'',formatWorkspaceRoute(landing));setPage(landing.page);setPortalOrganizationId(landing.organizationId||'')}
     setError('');setExpanded(new Set(data.state.entities.filter((e:Entity)=>['city','district','block'].includes(e.typeId)).map((e:Entity)=>e.id)));
   }catch(e){if(isContextCurrent()&&generation===loadGeneration.current&&epoch===mutationEpoch.current){projection.current=null;setState(null);setMeta(null);setError(e instanceof Error?e.message:'Ошибка соединения')}}
 },[workspaceId,membershipId,isContextCurrent,commitResponse,denyContext]);
 // Overlap static geometry with the authenticated initial read. Do not
 // preload maps for direct passport, record, document or administration links.
 useEffect(()=>{
   const route=parseAktauRoute(window.location.hash);
   if(route?.view==='city'||route?.view==='district')return primeAktauCity();
 },[]);
 // This effect synchronizes server data; state updates occur after the response.
 // eslint-disable-next-line react-hooks/set-state-in-effect
 useEffect(()=>{void load()},[load,workspaceRequest]);useEffect(()=>{if(!toast)return;const t=setTimeout(()=>setToast(''),4200);return()=>clearTimeout(t)},[toast]);
 useEffect(()=>{
   if(!state||!meta||!pendingRecordId)return;
   const id=pendingRecordId;const record=state.entities.find(item=>item.id===id);
   // The hash can resolve only after the asynchronous authorized projection has loaded.
   // eslint-disable-next-line react-hooks/set-state-in-effect
   setPendingRecordId(null);
   const executionReport=state.workReports?.find(item=>item.id===id);const linkedWork=state.works.find(item=>item.id===id||item.id===executionReport?.workId);
   if(linkedWork){setSelectedId(linkedWork.entityId);setPage('works');setWorkCaseId(linkedWork.id);setError('');return}
   if(state.documents.some(item=>item.id===id)){setDocumentId(id);setPage('documents');setError('');return}
   if(state.publications?.some(item=>item.id===id)){setPublicationId(id);setPage('publications');setError('');return}
   if(state.governanceInstructions?.some(item=>item.id===id)||state.governanceMeetings?.some(item=>item.id===id)){setGovernanceId(id);setPage('governance');setError('');return}
   if(state.cityIncidents?.some(item=>item.id===id)||state.caseNavigationReferences?.some(item=>item.id===id&&item.kind==='city-incident')){writeAktauRoute({...aktauRouteRef.current,view:'city',city:{tab:'incidents',incidentId:id}});setPage('aktau');setError('');return}
   if(state.requests?.some(item=>item.id===id)){setRequestId(id);setPage('requests');setError('');return}
   const recurringPlan=state.recurringPlans?.find(item=>item.id===id);
   if(recurringPlan){setCalendarTarget(recurringPlan.entityId);setSelectedId(recurringPlan.entityId);setPage('calendar');setError('');return}
   if(state.mandates?.some(item=>item.id===id)){setMandateId(id);setPage('mandates');setError('');return}
   if(state.regulatoryCases?.some(item=>item.id===id)){setRegulatoryId(id);setPage('regulatory');setError('');return}
   const dataReview=state.dataReviews?.find(item=>item.id===id);
   if(dataReview){setDataReviewId(id);setSelectedId(dataReview.entityId);setPage('quality');setError('');return}
   const bankStatement=state.bankStatements?.find(item=>item.id===id);
   if(bankStatement){setBankStatementId(id);setSelectedId(bankStatement.entityId);setPage('finance');setError('');return}
   const operationTarget=resolveOperationRecordTarget(state,id);
   if(operationTarget){setSelectedId(operationTarget.entityId);setOperationsEntity(operationTarget.entityId);setOperationsRecordId(operationTarget.recordId);setOperationsTab(operationTarget.tab);setOperationsInitialEditor(undefined);setOperationsNonce(value=>value+1);setPage('operations');setError('');return}
   if(!record){setError('Запись не найдена или недоступна в выбранном пространстве.');setPage('registry');return}
   const rootId=getHouseScopeId(state,id);const location=rootId&&rootId!==id?getHousePassportRecordLocation(state,rootId,id):null;
   setSelectedId(rootId||id);setSection(record.typeId==='meter'?'utilities':'overview');setHouseLocation(location||{nodeId:'passport'});
   setPage(rootId?'house-operations':record.typeId==='organization'?'organizations':'overview');
   if(record.typeId==='organization')setPortalOrganizationId(record.id);
 },[state,meta,pendingRecordId,writeAktauRoute]);
 const select=useCallback((id:string)=>{if(!isContextCurrent())return;setSelectedId(id);setSection('overview');setSearch('');setFocusNonce(v=>v+1);setExpanded(prev=>{const next=new Set(prev);let n=state?.entities.find(e=>e.id===id);const seen=new Set<string>();while(n?.parentId&&!seen.has(n.id)){seen.add(n.id);next.add(n.parentId);n=state?.entities.find(e=>e.id===n!.parentId)}return next})},[state,isContextCurrent]);
 const mutate=async(mutation:Mutation)=>{
   if(!isContextCurrent())return false;
   if(mutation.action==='incident.read'){
     if(!meta?.cityIncidents?.inbox.items.some(item=>item.id===mutation.id))return false;
     const operationEpoch=++mutationEpoch.current;loadGeneration.current++;setBusy(true);setError('');
     const current=()=>isContextCurrent()&&mutationEpoch.current===operationEpoch;
     try{const transport=createWorkspaceTransport({workspaceId:workspaceId||meta.workspaceId,membershipId},fetch,denyContext);const result=await cityRequest({transport,current,onScopeDenied:()=>{if(current())denyContext('Уведомление инцидента больше недоступно. Обновите действующий доступ.')}},'/api/city/incidents',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'read',id:mutation.id,read:mutation.read})});if(!current()||!result)return false;await load();if(!current())return false;setToast('Отметка сохранена');return true;}catch(cause){if(current())setError(cause instanceof Error?cause.message:'Отметка не сохранена');return false}finally{if(current()){mutationEpoch.current++;loadGeneration.current++;setBusy(false)}}
   }
   if(!meta||(!meta.canWrite&&!['inbox.read','governance.inbox.read'].includes(mutation.action)&&!maySendRequestMutation(meta,mutation)&&!maySendMandateMutation(meta,mutation))){setError('Для изменения нужны соответствующие полномочия');return false}
   const operationEpoch=++mutationEpoch.current;loadGeneration.current++;setBusy(true);setError('');
   try{
     const res=await fetch(workspaceApiUrl('/api/workspace',{workspaceId:workspaceId||meta.workspaceId,membershipId}),{method:'POST',headers:{'Content-Type':'application/json',...workspaceContextHeaders({workspaceId:workspaceId||meta.workspaceId,membershipId})},body:JSON.stringify(mutation)});
     const data=await res.json() as WorkspaceResponse & {error?:string;code?:string};
     if(!isContextCurrent()||mutationEpoch.current!==operationEpoch)return false;
     if(!res.ok){
       if(isWorkspaceContextDenial(data.code)){denyContext(data.error||'Выберите действующее представительство.');return false;}
       if(res.status===409){await load();if(!isContextCurrent()||mutationEpoch.current!==operationEpoch)return false;throw new Error((data.error||'Запись уже изменилась.')+' Данные на сервере обновлены. Сверьте форму с текущей версией; введённые значения пока не сохранены.')}
       throw new Error(data.error||'Изменение не сохранено');
     }
     if(!commitResponse(data))return false;
     const oldIds=new Set(state?.entities.map(e=>e.id));
     if(mutation.action==='work.create'){const prior=new Set(state?.works.map(item=>item.id));const created=data.state.works.find(item=>!prior.has(item.id));if(created)setWorkCaseId(created.id)}
     if(mutation.action==='type.create')setBuilderType(mutation.definition.id);
     if(mutation.action==='entity.create'){const created=data.state.entities.find((e:Entity)=>!oldIds.has(e.id));if(created){select(created.id);if(created.typeId==='organization')setPortalOrganizationId(created.id)}}
     setEditor(null);setToast(['inbox.read','governance.inbox.read','request.inbox.read','mandate.inbox.read'].includes(mutation.action)?'Отметка сохранена':'Изменения сохранены');return true;
   }catch(e){if(isContextCurrent()&&mutationEpoch.current===operationEpoch)setError(e instanceof Error?e.message:'Не удалось сохранить');return false}
   finally{if(isContextCurrent()&&mutationEpoch.current===operationEpoch){mutationEpoch.current++;loadGeneration.current++;setBusy(false)}}
 };
 const upload=async(form:FormData)=>{
   if(!isContextCurrent())return false;
   const operationEpoch=++mutationEpoch.current;loadGeneration.current++;setBusy(true);setError('');
   try{
     const file=form.get('file');if(!(file instanceof File)||!file.size)throw new Error('Выберите непустой файл.');if(file.size>15*1024*1024)throw new Error('Максимальный размер файла — 15 МБ.');
     const res=await fetch(workspaceApiUrl('/api/documents',{workspaceId:workspaceId||meta?.workspaceId,membershipId}),{method:'POST',headers:workspaceContextHeaders({workspaceId:workspaceId||meta?.workspaceId,membershipId}),body:form});
     const data=await res.json().catch(()=>null) as (WorkspaceResponse & {error?:string;code?:string})|null;
     if(!isContextCurrent()||mutationEpoch.current!==operationEpoch)return false;
     if(!data)throw new Error(res.status===413?'Сервис отклонил размер файла. Допустимый размер — до 15 МБ. Если файл меньше, повторите загрузку позже.':'Не удалось получить ответ хранилища. Форма сохранена; повторите загрузку.');
     if(!res.ok){if(isWorkspaceContextDenial(data.code)){denyContext(data.error||'Выберите действующее представительство.');return false;}throw new Error(data.error||'Файл не загружен')}
     if(!commitResponse(data))return false;
     setEditor(null);setToast('Документ добавлен к объекту');return true;
   }catch(e){if(isContextCurrent()&&mutationEpoch.current===operationEpoch)setError(e instanceof Error?e.message:'Ошибка загрузки');return false}
   finally{if(isContextCurrent()&&mutationEpoch.current===operationEpoch){mutationEpoch.current++;loadGeneration.current++;setBusy(false)}}
 };
 const closeHouseEditor=useCallback(()=>{if(!isContextCurrent())return;return setHouseEditor(null)},[isContextCurrent]);
 const closeHouseOperation=useCallback(()=>{if(!isContextCurrent())return;return setHouseOperation(null)},[isContextCurrent]);
 const closeEditor=useCallback(()=>{if(!isContextCurrent())return;if(!busy){setEditor(null);setError('')}},[busy,isContextCurrent]);
 const selected=state?.entities.find(e=>e.id===selectedId)||state?.entities.find(e=>e.typeId==='building')||state?.entities[0];
 const selectedType=state?.types.find(t=>t.id===selected?.typeId);
 const searchResults=useMemo(()=>state&&search.trim()?state.entities.filter(e=>(trainingPremiseLabel(e,state)+' '+e.name+' '+e.address+' '+e.id).toLowerCase().includes(search.toLowerCase())).slice(0,8):[],[state,search]);
 const selectedAccountingType=selected && isAccountingRecord(selected.typeId) ? selected.typeId : null;
 const genericPassportBody=useRef<HTMLDivElement>(null);
 useEffect(()=>{
   const body=genericPassportBody.current;
   if (!selectedAccountingType || !body || page!=='overview') return;
   body.scrollTop=0;
   if (body.closest('.standalone-passport-layout')) body.closest('.passport')?.scrollIntoView({block:'start',behavior:'instant'});
 },[selected?.id,selectedAccountingType,page,section]);
 if(!state||!meta)return <div className="loading-app"><h1><QalaBrand /></h1>{error?<><p>{error}</p><WorkspaceSwitcher currentWorkspaceId={workspaceId} currentMembershipId={membershipId} onChange={changeWorkspace}/><button className="button primary" onClick={retryLoad}><RefreshCw size={17}/>Повторить загрузку</button>{workspaceId&&<button className="button secondary" onClick={()=>changeWorkspace('')}>{standaloneClient?'Выбрать доступ':'Открыть личное пространство'}</button>}</>:<><LoaderCircle className="spin" size={24}/><p>Загрузка платформы…</p></>}{standaloneClient&&<a className="button secondary" href={accountHref}>Мой аккаунт / выход</a>}</div>;
 const isOwner=meta.isOwner===true||meta.role==='owner';
 const activeWorkspaceId=workspaceId||meta.workspaceId||'';
 const unreadNotices=personalUnreadCount(state,meta);
 const separateCabinetHref=page==='aktau'?'/'+formatAktauRoute({...aktauRoute,workspaceId:activeWorkspaceId,membershipId:membershipId||meta.membershipId||undefined}):'/'+formatWorkspaceRoute({page,workspaceId:activeWorkspaceId,membershipId:membershipId||meta.membershipId||undefined,objectId:page==='calendar'?calendarTarget:selectedId,organizationId:page==='organizations'?portalOrganizationId:undefined,...(page==='organizations'?{operations:portalOperationsRoute}:{})});
 const apiLink=(path:string)=>workspaceApiUrl(path,{workspaceId:activeWorkspaceId,membershipId:membershipId||meta.membershipId});
 const canEdit=(id:string,module:SectionKey)=>canEditModule(meta,id,module);
 const canRead=(id:string,module:SectionKey)=>canReadModule(meta,id,module);
 const hasModule=(module:SectionKey)=>state.entities.some(e=>canRead(e.id,module));
 const openOperations=(tab:OperationsTab,id='')=>{if(!isContextCurrent()||!canNavigate())return;writeInternalHash(formatWorkspaceRoute({page:'operations',workspaceId:activeWorkspaceId,membershipId:membershipId||meta.membershipId||undefined,objectId:id||undefined}));setOperationsTab(tab);setOperationsEntity(id);setOperationsRecordId('');setOperationsFund(undefined);setOperationsInitialEditor(undefined);setOperationsNonce(value=>value+1);setPage('operations')};
 const acceptResponse=(response:WorkspaceResponse,intent?:'map-sync')=>{
   if(intent==='map-sync')return !busy&&commitResponse(response);
   if(!commitResponse(response))return false;
   // Invalidate pending reads, while an already-running root write retains ownership of its busy flag.
   loadGeneration.current++;setToast('Данные сохранены');
   setExpanded(previous=>{const present=new Set(response.state.entities.map(entity=>entity.id));return new Set([...previous,...response.state.entities.filter(entity=>['city','district','block'].includes(entity.typeId)).map(entity=>entity.id)].filter(id=>present.has(id)))});
   return true;
 };
 const visibleSections=sections.filter(s=>selected&&canRead(selected.id,s.id));
 const activeSection=visibleSections.some(s=>s.id===section)?section:(visibleSections[0]?.id||'overview');
 const visibleNav = nav.filter(item => isWorkspaceNavigationVisible(item.id, isOwner, hasModule));
 const showUserManagement = standaloneClient && canOpenUserManagement(meta);
 const demoWorkspace = state.mode === 'demo' || meta.demonstration;
 const showTraining = demoWorkspace || !!meta.trainingReportRecordIds?.length ||
   state.entities.some(entity => typeof entity.data.geo_source_id === 'string' && entity.data.geo_source_id.startsWith('synthetic:caspian-v028:'));
 const count=(type:string)=>state.entities.filter(e=>e.typeId===type).length;
 const openWork=state.works.filter(w=>w.status!=='completed').length;
 const scope=selected?descendants(state,selected.id):new Set<string>();
 const works=state.works.filter(w=>scope.has(w.entityId)||!!w.serviceId&&scope.has(w.serviceId));const documents=state.documents.filter(d=>scope.has(d.entityId));
 const relations=state.relations.filter(r=>r.fromId===selected?.id||r.toId===selected?.id);
 const relatedIds=new Set(relations.map(r=>r.fromId===selected?.id?r.toId:r.fromId));
 const connected=state.entities.filter(e=>relatedIds.has(e.id));
 const selectedLedger=selected?balance(state,selected.id):balance(state);
 const filtered=state.entities.filter(e=>(typeFilter==='all'||e.typeId===typeFilter)&&(statusFilter==='all'||e.status===statusFilter)&&(!search.trim()||(trainingPremiseLabel(e,state)+' '+e.name+' '+e.address+' '+e.id).toLowerCase().includes(search.toLowerCase())));
 const crumbs=selected?recordAncestors(state,selected.id):[]
 const mapFeatures=['overview','registry','networks','house-operations'].includes(page)
   ?new Map(projectSyntheticMap(state,canRead).features.map(feature=>[feature.entityId,feature]))
   :new Map();
 const geographicContext=selected?recordMapContext(state,selected.id,mapFeatures,canRead):undefined;
 const returnToRecordMap=()=>{
   if(!isContextCurrent())return;
   if(geographicContext)openAktauMap(geographicContext.featureId);
   else if(selected?.position)setFocusNonce(value=>value+1);
 };
 const selectedDemo=selected?.source.startsWith('Учебный набор')===true;
 const scopeForLink={workspaceId:activeWorkspaceId,membershipId:membershipId||meta.membershipId||undefined};
 const backTrail=typeof window==='undefined'?[]:navigation.ancestors(window.history.state,window.location.hash,routeScope);
 const reportOpen=engineeringReport?.epoch===workspaceRequest;
 const passportParent=page==='house-operations'?passportParentRoute({view:'house',featureId:null,location:houseLocation}):null;
 const fallback=requestId&&!documentId&&!workCaseId?{
   hash:formatWorkspaceRoute({...scopeForLink,page:'requests'}),label:'Обращения',
 }:reportOpen&&!workCaseId&&!documentId?{
   hash:formatWorkspaceRoute({...scopeForLink,page:'networks'}),label:'Инженерные сети',
 }:passportParent?.route.view==='house'&&!workCaseId&&!documentId?{
   hash:formatWorkspaceRoute({...scopeForLink,page:'house-operations',objectId:selectedId,passport:passportParent.route.location}),label:passportParent.label,
 }:fallbackWorkspaceHash({page,scope:scopeForLink,aktau:aktauRoute,dialog:documentId?'document':workCaseId?'work':undefined,selectedId});
 const returnLabel=backTrail[0]?.label||fallback?.label;
 const goBack=(offset=-1)=>{
   if(!isContextCurrent()||busy||!canNavigate())return;
   if(backTrail.some(item=>item.offset===offset)){window.history.go(offset);return;}
   if(offset===-1&&fallback){writeInternalHash(fallback.hash,true);routeSync.current();}
 };
 const viewBack=returnLabel?{label:'Назад · '+returnLabel,onClick:()=>goBack()}:undefined;
 const selectAndOpen=(id:string)=>{
   if(!isContextCurrent())return;
   const target=state.entities.find(entity=>entity.id===id);if(!target||!canNavigate())return;
   const rootId=getHouseScopeId(state,id),root=state.entities.find(entity=>entity.id===rootId);
   const destination=(rootId&&id!==rootId?getHousePassportRecordLocation(state,rootId,id):null)||{nodeId:'passport'};
   select(rootId||id);setHouseLocation(destination);
   const featureId=approvedAktauFacilityFeature(target,state,meta)||root?.data.geo_source_id;
   if(typeof featureId==='string'){
     setAktauFeatureId(featureId);changeHouseLocation(destination,featureId);setPage('aktau');
   }else if(root){
     writeInternalHash(formatWorkspaceRoute({...scopeForLink,page:'house-operations',objectId:root.id,passport:destination}));setPage('house-operations');
   }else if(target.typeId==='organization')navigatePage('organizations',{organizationId:id,objectId:id});
   else navigatePage('overview',{objectId:id});
   setMobileNav(false);
 };
 const houses=state.entities.filter(entity=>['building','geo_building'].includes(entity.typeId));
 const operationalHouse=crumbs.slice().reverse().find(entity=>['building','geo_building'].includes(entity.typeId))||(page==='house-operations'?houses[0]:undefined);

 const createOrganizationRecord=(request:OrganizationCreateRecordRequest)=>{if(!isContextCurrent())return;const parent=state.entities.find(entity=>entity.id===request.parentId);if(!parent){setError('Выберите объект для новой записи.');return}setHouseEditor({typeId:request.typeId,houseId:getHouseScopeId(state,parent.id)||parent.id,preferredParentId:parent.id,initialData:request.initialData,initialName:request.initialName||(typeof request.initialData?.serviceName==='string'?request.initialData.serviceName:undefined)});setError('')};
 const editOrganizationRecord=(record:Entity)=>{if(!isContextCurrent())return;setHouseEditor({typeId:record.typeId,record,houseId:getHouseScopeId(state,record.id)||record.parentId||record.id});setError('')};
 const openWorkCase=(id:string)=>{
   if(!isContextCurrent())return;
   const current=projection.current?.state||state;
   const workId=current.workReports?.find(report=>report.id===id)?.workId||id;
   const work=current.works.find(item=>item.id===workId);
   if(!work||!canNavigate())return;
   writeInternalHash(formatRecordRoute(id,activeWorkspaceId,membershipId||meta.membershipId));
   setDocumentId(null);setWorkCaseId(work.id);setError('');
 };
 const openDocument=(id:string)=>{
   if(!isContextCurrent())return;
   if(!(projection.current?.state||state).documents.some(document=>document.id===id)||!canNavigate())return;
   writeInternalHash(formatRecordRoute(id,activeWorkspaceId,membershipId||meta.membershipId));
   setDocumentId(id);setError('');
 };
 const openWorkspaceRecord=(id:string)=>{
   if(!isContextCurrent())return;
   const current=projection.current?.state||state;
   if(current.documents.some(item=>item.id===id)){openDocument(id);return;}
   if(current.works.some(item=>item.id===id)||current.workReports?.some(item=>item.id===id)){openWorkCase(id);return;}
   if(!canNavigate())return;
   setDocumentId(null);setWorkCaseId(null);setPublicationId(null);setGovernanceId(null);setRequestId(null);setMandateId(null);setRegulatoryId(null);
   setDataReviewId(null);setBankStatementId(null);setEditor(null);setHouseEditor(null);setHouseOperation(null);setEngineeringReport(null);setError('');
   const featureId=approvedAktauFacilityFeature(state.entities.find(entity=>entity.id===id),state,meta);
   if(featureId){
     setPendingRecordId(null);setSelectedId(id);setAktauMapRequest(null);setMobileNav(false);
     writeAktauRoute({view:'house',featureId,location:{nodeId:'passport'}});setPage('aktau');return;
   }
   setPendingRecordId(id);
   const hash=formatRecordRoute(id,activeWorkspaceId,membershipId||meta.membershipId);
   writeInternalHash(hash);
 };
 const reportRoots=engineeringReportRootChoices(state,{isOwner,permissions:meta.permissions});
 const reportRootIds=new Set(reportRoots.map(root=>root.id));
 const openEngineeringReport=(rootId?:string)=>{
   if(!isContextCurrent()||!canNavigate())return;
   const rootIds=rootId&&reportRootIds.has(rootId)?[rootId]:
     reportRoots.filter(root=>['district','geo_district'].includes(root.typeId)&&reportDatasetKind(root)==='training').map(root=>root.id);
   writeInternalHash(formatWorkspaceRoute({...scopeForLink,page:'networks',report:'engineering',objectId:rootId&&reportRootIds.has(rootId)?rootId:undefined}));
   setEngineeringReport({rootIds,epoch:workspaceRequest});
 };
 const openOrganizationEngineeringReport=(ids:string[])=>{
   if(!isContextCurrent()||!canNavigate())return;
   const organizationRootIds=ids.filter(id=>reportRootIds.has(id));
   writeInternalHash(formatWorkspaceRoute({...scopeForLink,page:'networks',report:'engineering'}));
   setEngineeringReport({rootIds:organizationRootIds,organizationRootIds,epoch:workspaceRequest});
 };
 const selectNetworkMapRecord=(featureId:string|null,record?:Entity)=>{
   setNetworkMapSelection({featureId,epoch:workspaceRequest});
   setSelectedId(record?.id||'');
   const hash=formatWorkspaceRoute({page:'networks',workspaceId:activeWorkspaceId,membershipId:meta.membershipId||undefined,objectId:record?.id});
   writeInternalHash(hash);
 };
 const selectNetworkMapFeature=(featureId:string|null)=>{
   if(!isContextCurrent())return;
   const record=featureId?state.entities.find(item=>item.data.geo_source_id===featureId):undefined;
   setAktauMapRequest(null);selectNetworkMapRecord(featureId,record);
 };
 const focusNetworkMapRecord=(record:Entity)=>{
   if(!isContextCurrent())return;
   const map=recordMapContext(state,record.id,mapFeatures,canRead);
   const featureId=map?.record.id===record.id?map.featureId:null;
   changeNetworkCityRoute({...(networkCityRoute?.epoch===workspaceRequest?networkCityRoute.route:undefined),tab:'objects',objectId:record.id});
   selectNetworkMapRecord(featureId,record);
   setAktauMapRequest(featureId?{featureId,nonce:++mapRequestNonce.current}:null);
   setSearch('');
 };
 const selectedNetworkRecord=state.entities.find(record=>record.id===selectedId);
 const networkFeatureId=networkMapSelection?.epoch===workspaceRequest?networkMapSelection.featureId:
   typeof selectedNetworkRecord?.data.geo_source_id==='string'?selectedNetworkRecord.data.geo_source_id:null;
 const facilityFeatures=selected?.typeId==='facility'&&activeSection==='utilities'?mapFeatures:undefined;
 const uploadForObject=(entityId:string)=>{if(!isContextCurrent())return;setEditor({kind:'document',entityId});setError('')};
 const renderHouseActivity=(section:'publications'|'governance'|'regulatory',entityId:string)=>section==='regulatory'?<RegulatoryPanel overlayActive={!editor&&!documentId} key={'regulatory-'+entityId} state={state} meta={meta} initialEntityId={entityId} onSubmit={mutate} onOpenRecord={openWorkspaceRecord} onOpenDocument={openDocument} onUpload={uploadForObject} busy={busy} error={error} compact/>:section==='publications'?<PublicationPanel overlayActive={!editor&&!documentId} key={'publication-'+entityId} state={state} meta={meta} entityId={entityId} onSubmit={mutate} onOpenRecord={openWorkspaceRecord} onOpenDocument={openDocument} onUpload={uploadForObject} busy={busy} error={error} compact/>:<GovernancePanel overlayActive={!editor&&!documentId} key={'governance-'+entityId} state={state} meta={meta} initialEntityId={entityId} onSubmit={mutate} onOpenEntity={openWorkspaceRecord} onOpenWork={openWorkspaceRecord} onOpenDocument={openDocument} onRecordOpened={id=>{if(isContextCurrent())setGovernanceId(id)}} onRefresh={load} busy={busy} error={error} compact/>;
 const createWork=(id?:string)=>{if(!isContextCurrent())return;const target=state.entities.find(entity=>entity.id===(id||selected?.id));setEditor({kind:'work',entityId:target?.id,serviceId:target&&['hop_service_plan','hop_business_service'].includes(target.typeId)?target.id:undefined});setError('')};
 const openWorkEntity=(id:string)=>{if(!isContextCurrent()||!canNavigate())return;setWorkCaseId(null);selectAndOpen(id)};
 const addWorkLedger=(request:WorkLedgerRequest)=>{if(!isContextCurrent())return;setHouseOperation({tab:'ledger',entityId:request.entityId,workId:request.workId,entryKind:request.kind,fund:request.fund,commitmentId:request.commitmentId})};
 const openHouseModule=(module:HousePassportModule,id:string,fund?:'current'|'savings')=>{if(!isContextCurrent())return;select(id);if(module==='calendar'){navigatePage('calendar',{objectId:id});return}if(module==='mandates'){setMandateId(null);setMandateSubjectId('');setMandateHouseId(id);navigatePage('mandates',{objectId:id});return}if(module==='documents'||module==='works'||module==='relations'){setEditor({kind:module==='documents'?'document':module==='works'?'work':'relation'})}else setHouseOperation({tab:module,entityId:id,fund})};
 const treeRows=visibleRecordRows(state,expanded);
 const tree=(entity:Entity,depth:number,childCount:number):ReactNode=>{const isOpen=expanded.has(entity.id);return <div className={'tree-row '+(selected?.id===entity.id?'selected':'')} key={entity.id} style={{paddingLeft:12+Math.min(depth,8)*13}}>{childCount?<button className="tree-toggle" aria-label={(isOpen?'Свернуть ':'Раскрыть ')+entity.name} onClick={()=>setExpanded(prev=>{const n=new Set(prev);if(n.has(entity.id))n.delete(entity.id);else n.add(entity.id);return n})}>{isOpen?<ChevronDown size={13}/>:<ChevronRight size={13}/>}</button>:<span className="tree-spacer"/>}<button className="tree-select" onClick={()=>selectAndOpen(entity.id)}><EntityIcon type={entity.typeId} size={15}/><span>{entity.name.split(' · ')[0]}</span>{childCount>0&&<small>{childCount}</small>}</button></div>};
 const relatedList=(nodes:Entity[])=><RelatedObjectList nodes={nodes} types={state.types} onPick={selectAndOpen}/>;
 const workList=(items:WorkOrder[],compact=false)=>items.length?<div className={'work-list '+(compact?'compact':'')}>{items.map(w=><article className="work-card" key={w.id}><div className="work-top"><Status status={w.status} work/>{w.priority==='high'&&<span className="priority">Высокий приоритет</span>}</div><h3>{w.title}</h3>{!compact&&<p>{w.description}</p>}<button className="text-button" onClick={()=>selectAndOpen(w.entityId)}><EntityIcon type={state.entities.find(e=>e.id===w.entityId)?.typeId||'building'} size={14}/>{state.entities.find(e=>e.id===w.entityId)?.name}</button><div className="work-footer"><span><CalendarDays size={14}/>{date(w.dueDate)}</span><strong>{w.costsRestricted?'Суммы ограничены':w.plannedAmount===null?'Стоимость не указана':money(w.plannedAmount)}</strong></div>{!compact&&<><div className="work-extra">{w.contractorId?state.entities.find(e=>e.id===w.contractorId)?.name:'Подрядчик не назначен'}<span>{w.costsRestricted?'Финансовые сведения ограничены':'Факт: '+money(recordedWorkCost(state,w))}</span></div><button className="button secondary small full" onClick={()=>openWorkCase(w.id)}><ClipboardList size={15}/>Открыть дело работы</button>{w.acceptedAt&&<p className="accepted"><Check size={14}/>Принято {date(w.acceptedAt)}</p>}</>}</article>)}</div>:<Empty title="Работы не назначены" text="План обслуживания и ремонтов появится здесь." action={state.entities.some(e=>canEdit(e.id,'works'))&&<button className="button secondary" onClick={()=>setEditor({kind:'work'})}><Plus size={15}/>Добавить работу</button>}/>;
 const documentList=(items:typeof state.documents)=><DocumentLibrary state={{...state,documents:items}} meta={meta} onSubmit={mutate} onOpenRecord={openWorkspaceRecord} onOpenDocument={openDocument} busy={busy} error={error} compact/>;
 const dataGrid=(key:SectionKey)=>{const fields=selectedType?.fields.filter(f=>f.section===key&&!internalPassportFields.has(f.key)&&isAccountingDetailField(selectedType.id,f.key,selected?.data))||[];return fields.length?<dl className="detail-grid">{fields.map(f=><div key={f.key}><dt>{f.label}</dt><dd>{displayValue(selected?.data[f.key],f.unit,f.type,f.key)}</dd></div>)}</dl>:<div className="section-empty"><Boxes size={24}/><p>Для этого типа пока нет полей раздела.</p>{isOwner&&selectedType&&<button className="text-button" onClick={()=>{setBuilderType(selectedType.id);setPage('builder')}}>Настроить структуру паспорта</button>}</div>};
 const passport=selected&&<aside className="passport panel"><div className="passport-topline"><span>ПАСПОРТ ОБЪЕКТА</span><div>{(geographicContext||selected.position)&&<button className="icon-button" title="Найти на карте" aria-label="Найти выбранный объект на карте" onClick={returnToRecordMap}><Focus size={17}/></button>}{canEditRecord(meta,selected)&&<button className="icon-button" title="Редактировать" aria-label="Редактировать объект" onClick={()=>selectedAccountingType ? editOrganizationRecord(selected) : setEditor({kind:'entity',entity:selected})}><Pencil size={16}/></button>}</div></div>{crumbs.length>1&&<nav className="passport-breadcrumbs" aria-label="Путь к объекту">{crumbs.slice(0,-1).slice(-3).map(c=><button key={c.id} onClick={()=>select(c.id)} title={c.name}>{c.name.split(' · ')[0]}<ChevronRight size={11}/></button>)}</nav>}<div className="passport-identity"><span className="passport-icon"><EntityIcon type={selected.typeId} size={28}/></span><div><small>{selectedType?.label||selected.typeId}</small><h2>{trainingPremiseLabel(selected,state)}</h2></div></div><div className="passport-address"><MapPin size={14}/>{selected.address||'Адрес не указан'}</div><details className="passport-record-identity record-meta-disclosure" onKeyDown={closeDetailsOnEscape}><summary>Данные записи и выгрузка</summary><RecordIdentity id={selected.id} version={selected.version} workspaceId={activeWorkspaceId} subtree link hideMetadata={!!selectedAccountingType}/></details><div className="passport-status"><Status status={selected.status}/><span className="source-tag">{reportDatasetKind(selected)==='training'||selected.source.startsWith('Учебный набор')?'Учебные данные':selected.verified?'Проверено':'Требует проверки'}</span></div><div className="section-selector" aria-label="Разделы паспорта">{visibleSections.map(s=><button key={s.id} className={activeSection===s.id?'active':''} aria-current={activeSection===s.id?'page':undefined} onClick={()=>setSection(s.id)} title={s.label}><s.icon size={15}/><span>{s.label}</span></button>)}</div><div className="passport-body" ref={genericPassportBody}><div className="passport-section-heading"><h3>{sections.find(s=>s.id===activeSection)?.label}</h3>{activeSection==='relations'&&isOwner&&<button className="icon-button" aria-label="Добавить связь" onClick={()=>setEditor({kind:'relation'})}><Plus size={16}/></button>}</div>{selectedAccountingType && (activeSection==='overview'||activeSection==='finance'||activeSection==='utilities'&&selectedAccountingType===ODN_TYPE) && (isOwner||meta.permissions?.[selected.id]?.read.includes('finance')) && <AccountingRecordSummary state={state} record={selected} onOpenRecord={openWorkspaceRecord}/>} {activeSection==='overview'&&<><p className="object-description">{selected.description}</p><CaspianCasePanel state={state} recordId={selected.id} onOpenRecord={openWorkspaceRecord}/><ObjectMediaGallery state={state} workspaceId={activeWorkspaceId} recordId={selected.id} onOpenDocument={openDocument}/>{['hop_service_plan','hop_business_service'].includes(selected.typeId)&&<WorkQueue state={state} works={state.works.filter(work=>work.serviceId===selected.id)} workspaceId={activeWorkspaceId} onOpenWork={openWorkCase} onCreateWork={canEdit(selected.parentId||selected.id,'works')&&(isOwner||!selected.createdByOrganizationId||selected.createdByOrganizationId===meta.organizationId)?()=>createWork(selected.id):undefined} compact/>}<RecordChildren key={selected.id} state={state} meta={meta} parent={selected} onOpen={selectAndOpen} onCreate={(typeId,parentId)=>createOrganizationRecord({typeId,parentId})}/>{operationalHouse&&<button className="button secondary full hop-passport-link" onClick={()=>navigatePage('house-operations',{objectId:operationalHouse?.id})}><Wrench size={16}/>Эксплуатация, ОДН и сметы дома</button>}{selected.typeId.startsWith('hop_')?(selectedType?.fields.some(field=>field.section==='overview')?dataGrid('overview'):null):(<dl className="overview-facts">{(selectedType?.fields.filter(f=>selected.data[f.key]!==null&&selected.data[f.key]!==undefined&&(!selected.data.geo_source_id||['geo_kind','geo_levels','geo_footprint_area','geo_data_timestamp'].includes(f.key))).slice(0,4)||[]).map(f=><div key={f.key}><dt>{f.label}</dt><dd>{displayValue(selected.data[f.key],f.unit,f.type,f.key)}</dd></div>)}</dl>)}<div className="subsection-heading"><h4>Связанные объекты</h4><span>{connected.length}</span></div>{relatedList(connected.slice(0,4))}<div className="source-note"><Shield size={15}/><div><strong>Источник сведений</strong><span>{selected.source}</span><small>Обновлено {date(selected.updatedAt)}{!selectedAccountingType && ' · версия ' + selected.version}</small></div></div></>}{['technical','condition','facade'].includes(activeSection)&&<>{dataGrid(activeSection)}{activeSection==='technical'&&relatedList(state.entities.filter(e=>e.parentId===selected.id&&['lift','meter','facility'].includes(e.typeId)))}{canEdit(selected.id,activeSection)&&<button className="button secondary full" onClick={()=>selectedAccountingType ? editOrganizationRecord(selected) : setEditor({kind:'entity',entity:selected})}><Pencil size={15}/>Дополнить сведения</button>}</>}{activeSection==='utilities'&&<>{dataGrid(activeSection)}{selected.typeId==='facility'&&<HouseNetworkPanel key={selected.id} workspace={state} houseId={selected.id} mappedFeatures={facilityFeatures} onOpenRecord={openWorkspaceRecord} onMap={openAktauMap}/>} {selected.typeId==='meter'&&<MeterReadingsSummary state={state} meter={selected} onOpen={()=>openOperations('readings',selected.id)}/>}<h4 className="subheading">Услуги и тарифы</h4><button className="text-button passport-operation-link" onClick={()=>openOperations('tariffs',selected.id)}>Открыть учёт и тарифы</button>{state.tariffs.filter(t=>scope.has(t.entityId)).map(t=><div className="tariff-card" key={t.id}><div><strong>{t.service}</strong><span>{state.entities.find(e=>e.id===t.providerId)?.name||meta.organizationRefs?.find(e=>e.id===t.providerId)?.name||'Поставщик вне доступного реестра'}</span></div><b>{number(t.rate)} <small>₸/{t.unit.replace('₸/','')}</small></b><p>{t.category} · с {date(t.validFrom)}</p><small>{t.basis}</small></div>)}<h4 className="subheading">Подключения и оборудование</h4>{relatedList(connected.filter(e=>['network','meter','organization','facility'].includes(e.typeId)))}</>}{activeSection==='finance'&&<>{selected.typeId.startsWith('hop_')&&selectedType?.fields.some(field=>field.section==='finance')&&dataGrid('finance')}<HouseFundSummary summary={selectedLedger}/><button className="button secondary full" onClick={()=>openOperations('ledger',selected.id)}><Wallet size={15}/>Открыть финансовый реестр</button><LedgerTable state={state} entityId={selected.id}/></>}{activeSection==='works'&&<>{selected.typeId.startsWith('hop_')&&selectedType?.fields.some(field=>field.section==='works')&&dataGrid('works')}{canEdit(selected.id,'works')&&<button className="button secondary full" onClick={()=>setEditor({kind:'work'})}><Plus size={16}/>Запланировать работу</button>}{workList(works)}</>}{activeSection==='documents'&&<>{selected.typeId.startsWith('hop_')&&selectedType?.fields.some(field=>field.section==='documents')&&dataGrid('documents')}{canEdit(selected.id,'documents')&&<button className="button secondary full" onClick={()=>setEditor({kind:'document'})}><Upload size={15}/>Добавить документ</button>}{documentList(documents)}</>}{activeSection==='relations'&&<CityRelationsPanel key={selected.id + JSON.stringify(meta.permissions)} objectId={selected.id} workspace={state} meta={meta} current={isContextCurrent} onOpenRecord={openWorkspaceRecord} onChanged={()=>{void load()}} revision={state.revision}/>}{activeSection==='history'&&<div className="timeline">{state.audit.filter(a=>a.entityId===selected.id).length?state.audit.filter(a=>a.entityId===selected.id).slice().reverse().map(a=><div key={a.id}><span className="timeline-point"/><strong>{a.description}</strong><small>{a.actor} · {date(a.at)}</small></div>):<p className="muted">{meta.demonstration?'Объект создан в учебном наборе. Последующие изменения будут отражены здесь.':'История изменений пока пуста.'}</p>}</div>}</div></aside>;

 return <WorkspaceContextProvider key={workspaceContextKey({workspaceId:activeWorkspaceId,membershipId:meta.membershipId})+":"+workspaceRequest} selection={{workspaceId:activeWorkspaceId,membershipId:meta.membershipId}} onDenied={denyContext}><div className={"city-app workspace-shell "+(page==='aktau'?'public-atlas':'')}><aside id="workspace-sidebar" className={'sidebar workspace-sidebar ' + (mobileNav ? 'mobile-open' : '')}>
    <div className="workspace-brand">
      <button type="button" className="brand" onClick={openCityOverview} aria-label="Карта Актау QALA Atlas">
        <QalaBrand />
      </button>
      <button ref={mobileCloseButton} type="button" className="mobile-close icon-button" aria-label="Закрыть меню" onClick={closeMobileNavigation}><X size={20} /></button>
    </div>
    <WorkspaceSwitcher currentWorkspaceId={activeWorkspaceId} currentMembershipId={meta.membershipId} onChange={changeWorkspace} />
    <div className="workspace-sidebar-scroll">
      {page === 'aktau' && <nav className="workspace-navigation workspace-city-navigation" aria-label="Навигация по Актау">
        <section className="workspace-nav-group" aria-label="Актау">
          <h2>Актау</h2>
          {publicNav.map(item => {const active=aktauView===item.id;return <button key={item.id} type="button" className={'workspace-nav-item' + (active ? ' active' : '')}
            aria-current={active ? 'page' : undefined}
            onClick={() => item.id === 'city' ? openCityOverview() : navigateAktau(item.id)}>
            <item.icon size={17} /><span>{item.title}</span>
          </button>;})}
        </section>
      </nav>}
      <WorkspaceNavigation items={visibleNav.filter(item => page !== 'aktau' || item.id !== 'aktau')} current={page} openWork={openWork}
        onNavigate={next => {
          if(!canNavigate())return;
          navigatePage(next);
          if (next === 'my-work') setMyWorkEntry(value => ({ view: 'work', nonce: value.nonce + 1 }));
          setSearch('');
          setTypeFilter('all');
        }} />
      {page !== 'aktau' && <details className="workspace-record-tree" onKeyDown={closeDetailsOnEscape}>
        <summary><Building2 size={16} /><span>Объекты пространства</span><small>{state.entities.length}</small><ChevronDown size={15} /></summary>
        <div className="city-tree">{treeRows.map(row => tree(row.entity, row.depth, row.childCount))}</div>
      </details>}
    </div>
    <div className="workspace-sidebar-footer">
      <span className="profile-avatar">{meta.userLabel?.slice(0, 1).toUpperCase() || 'А'}</span>
      <span><b>{meta.organizationName || (showUserManagement ? 'Администратор' : 'Рабочий кабинет')}</b><small>{meta.canWrite ? 'Доступ по полномочиям' : 'Только просмотр'}</small></span>
    </div>
  </aside>
  {mobileNav && <button type="button" className="mobile-scrim" aria-label="Закрыть навигацию" onClick={closeMobileNavigation} />}
  <main className="main-area" id="workspace-main">
    <header className="topbar workspace-topbar">
      <div className="topbar-left">
        <button ref={mobileMenuButton} type="button" className="mobile-menu icon-button" aria-label="Меню рабочей системы" aria-expanded={mobileNav}
          aria-controls="workspace-sidebar" onClick={() => setMobileNav(!mobileNav)}><Menu size={21} /></button>
        <QalaBrand markOnly className="workspace-mobile-brand" /><span className="top-breadcrumb"><span>{page === 'aktau' ? 'Актау' : 'Рабочая система'}</span><ChevronRight size={13} />
          <strong>{page === 'aktau' ? aktauView === 'house' ? (passportLabel || 'Паспорт объекта') : aktauView === 'district' ? '17-й микрорайон' : publicNav.find(item => item.id === aktauView)?.title : nav.find(item => item.id === page)?.title}</strong>
        </span>
      </div>
      {page !== 'aktau' && <div className="global-search" onKeyDown={event => {
        if (event.key === 'Escape' && search) { event.stopPropagation(); setSearch(''); }
      }}>
        <Search size={17} />
        <input aria-label="Поиск объектов" placeholder="Найти дом, сеть или организацию" value={search} onChange={event => setSearch(event.target.value)} />
        {search && <div className="search-results">{searchResults.length ? searchResults.map(entity =>
          <button key={entity.id} type="button" onClick={() => page === 'networks' ? focusNetworkMapRecord(entity) : selectAndOpen(entity.id)}>
            <EntityIcon type={entity.typeId} /><span><strong>{trainingPremiseLabel(entity,state)}</strong><small>{state.types.find(type => type.id === entity.typeId)?.label}</small></span>
          </button>) : <p role="status">Объекты не найдены</p>}</div>}
      </div>}
      <div className="workspace-topbar-actions">
        {showTraining && <TrainingIndicator mixed={!demoWorkspace} />}
        {standaloneClient && <a href={accountHref} className="workspace-account-link">Мой аккаунт</a>}
        {showUserManagement && <a href={userManagementHref} className="workspace-admin-link"><Shield size={16} />Управление пользователями</a>}
        <button type="button" className="icon-button notification-button" aria-label={'Открыть уведомления: ' + unreadNotices + ' непрочитанных'}
          title="Уведомления" onClick={() => { navigatePage('my-work'); setMyWorkEntry(value => ({ view: 'inbox', nonce: value.nonce + 1 })); }}>
          <Bell size={18} />{unreadNotices > 0 && <b>{unreadNotices > 99 ? '99+' : unreadNotices}</b>}
        </button>
        <details className="workspace-tools" onKeyDown={closeDetailsOnEscape}>
          <summary aria-label="Действия пространства"><Settings2 size={18} /></summary>
          <div className="workspace-tools-menu">
            <p><strong>{meta.organizationName || (isOwner ? 'Владелец пространства' : 'Личное представительство')}</strong></p>
            <p className={'workspace-sync sync-' + liveSync.status} title={liveSync.checkedAt ? 'Последняя проверка: ' + new Date(liveSync.checkedAt).toLocaleTimeString('ru-RU', { timeZone: 'Asia/Oral' }) : 'Проверка каждые 30 секунд в открытой вкладке'}>
              {liveSync.status === 'retrying' ? 'Повторим обновление' : liveSync.status === 'checking' ? 'Обновление…' : 'Автообновление'}
            </p>
            <a href={separateCabinetHref} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} />Открыть кабинет отдельно</a>
            <a href={apiLink('/api/export')}><Download size={16} />Скачать паспорта пространства</a>
            {!standaloneClient && meta.signedIn && <a href={signOutPath} target="_top"><LogOut size={16} />Выйти из аккаунта</a>}
          </div>
        </details>
      </div>
    </header>
    <HomePreviewSwitch active={page==='home-preview'?homeLayout:undefined} onSelect={layout=>navigatePage('home-preview',{homeLayout:layout})}/>
     {page!=='home-preview'&&returnLabel&&<nav className="workspace-context-trail" aria-label="Путь в рабочей системе">
      <button type="button" className="button secondary small workspace-context-back" onClick={()=>goBack()}>
        <ArrowLeft size={16} aria-hidden="true" />Назад · {returnLabel}
      </button>
      <ol className="workspace-context-crumbs">
        {backTrail.filter((item,index,all)=>item.label!==label&&item.label!==returnLabel&&all.findIndex(option=>option.label===item.label)===index).reverse().map(item=><li key={item.offset}><button type="button" onClick={()=>goBack(item.offset)}>{item.label}</button></li>)}
        <li aria-current="page">{label}</li>
      </ol>
    </nav>}
 <div className={"page-content "+(page==='aktau'?'aktau-page-content':'')}>{page!=='home-preview'&&page!=='aktau'&&page!=='networks'&&page!=='house-operations'&&page!=='my-work'&&page!=='documents'&&page!=='publications'&&page!=='governance'&&page!=='regulatory'&&page!=='requests'&&page!=='mandates'&&page!=='calendar'&&<div className="page-heading"><div><div className="eyebrow">АКТАУ</div><h1>{page==='overview'?(geographicContext||!selectedDemo?'Паспорт объекта':'Учебный квартал'):nav.find(n=>n.id===page)?.title}</h1><p>{page==='overview'?'Технические сведения, обслуживание и история выбранного объекта.':page==='registry'?'Паспорта, оборудование и организации в единой структуре.':page==='works'?'Работы по всем доступным объектам пространства.':page==='finance'?'Средства, накопления и обязательства по каждому дому.':page==='builder'?'Развивайте структуру паспортов вместе с городом.':page==='operations'?'Показания, ставки и финансовые основания с историей изменений.':page==='organizations'?'Организации, их объекты и зоны ответственности.':page==='quality'?'Сроки, полнота сведений и задачи, которым нужно внимание.':page==='import'?'Переносите реестры с предварительной проверкой каждой строки.':'Участники, области ответственности и видимость информации.'}</p></div>{isOwner&&['overview','registry','builder'].includes(page)&&<button className="button primary" onClick={()=>setEditor({kind:page==='builder'?'type':'entity'})}><Plus size={17}/>{page==='builder'?'Новый тип объекта':'Добавить объект'}</button>}{page==='works'&&state.entities.some(entity=>canEdit(entity.id,'works'))&&<button type="button" className="button primary" disabled={busy} onClick={()=>createWork()}><Plus size={17}/>Добавить работу</button>}</div>}

 {error&&!editor&&<div className="error-banner" role="alert"><CircleAlert size={18}/><span>{error}</span><button className="icon-button" aria-label="Закрыть сообщение" onClick={()=>setError('')}><X size={16}/></button></div>}
 {page==='home-preview'&&<div key={homeLayout} className="home-preview-content">
   <HomePreview layout={homeLayout} state={state} busy={busy}
     onSelectLayout={layout=>navigatePage('home-preview',{homeLayout:layout})}
     onOpenIncident={id=>openCityOperations({tab:'incidents',incidentId:id},true)}
     onOpenWork={openWorkCase} onOpenMyWork={()=>navigatePage('my-work')}
     onOpenIncidents={()=>openCityOperations({tab:'incidents'},true)}
     onLocateHouse={entityId=>setAktauMapRequest({entityId,nonce:++mapRequestNonce.current})}
     onCreateWork={state.entities.some(entity=>canEdit(entity.id,'works'))?()=>createWork():undefined}
     map={homeLayout==='map'&&<AktauExplorer mapMemory={homeMapMemory} initialMode="2d"
       isContextCurrent={isContextCurrent} view="city" onViewChange={navigateAktau}
       location={aktauRoute.location} onLocationChange={changeHouseLocation}
       workspace={state} meta={meta} workspaceId={activeWorkspaceId} selectedId={aktauFeatureId}
       mapRequest={aktauMapRequest} onSelect={setAktauFeatureId} onCommitted={acceptResponse}
       onOpenPassport={openWorkspaceRecord} onOpenDocument={openDocument} renderHouseActivity={renderHouseActivity}
       onOpenModule={openHouseModule} onOpenWork={openWorkCase} onOpenEngineeringReport={openEngineeringReport}/>}
   />
 </div>}
 {page==='aktau'&&<AktauExplorer mapMemory={aktauExplorerMemory} cityRoute={aktauRoute.city} onCityRouteChange={changeAktauMapCityRoute} onRefreshWorkspace={load} isContextCurrent={isContextCurrent} view={aktauView} onViewChange={navigateAktau} location={aktauRoute.location} onLocationChange={changeHouseLocation} workspace={state} meta={meta} workspaceId={activeWorkspaceId} selectedId={aktauFeatureId} mapRequest={aktauMapRequest} onSelect={setAktauFeatureId} onCommitted={acceptResponse} onOpenPassport={openWorkspaceRecord} onOpenDocument={openDocument} renderHouseActivity={renderHouseActivity} onOpenModule={openHouseModule} onOpenWork={openWorkCase} onOpenEngineeringReport={openEngineeringReport}/>}
 {page==='overview'&&geographicContext&&<div className="real-passport-layout"><section className="real-passport-context panel"><span className="aktau-object-icon"><MapPin size={27}/></span><div className="eyebrow">АКТАУ · ПАСПОРТ ОБЪЕКТА</div><h2>{selected?.name}</h2>{geographicContext.featureId===FEATURED_HOUSE_ID&&<button className="button secondary" onClick={()=>navigateAktau('house')}><FileText size={16}/>Разделы дома</button>}{operationalHouse&&<button className="button secondary hop-passport-link" onClick={()=>navigatePage('house-operations',{objectId:operationalHouse?.id})}><Wrench size={16}/>Все разделы дома</button>}{selected?.typeId==='facility'&&visibleSections.some(section=>section.id==='utilities')&&<button className="button secondary hop-passport-link" onClick={()=>setSection('utilities')}><Network size={16}/>Инженерная схема</button>}{selected&&reportRootIds.has(selected.id)&&<button className="button secondary hop-passport-link" onClick={()=>openEngineeringReport(selected.id)}><FileText size={16}/>Инженерный отчёт</button>}<button className="button primary" onClick={returnToRecordMap}><MapPin size={17}/>Вернуться к карте Актау</button></section>{passport}</div>}
 {page==='overview'&&!geographicContext&&!selectedDemo&&<div className="standalone-passport-layout">{passport}</div>}
 {page==='overview'&&!geographicContext&&selectedDemo&&<><div className="metric-grid"><Metric icon={Building2} value={count('building')} label="Домов в квартале" note="Единый реестр"/><Metric icon={Boxes} value={state.entities.length} label="Объектов в системе" note={plural(state.types.length,['тип объекта','типа объектов','типов объектов'])}/><Metric icon={Network} value={state.relations.length} label="Связей между объектами" note="Общая инфраструктура"/><Metric icon={Wrench} value={openWork} label="Активных работ" note={state.works.filter(w=>w.status==='acceptance').length+' на приёмке'} accent/></div><div className="workspace-grid"><div className="map-column"><section className="map-panel panel"><div className="map-toolbar"><div><span className="map-heading-icon"><MapPin size={17}/></span><h2>{meta.demonstration?state.name:'Назначенные объекты'}</h2><span className="muted small-text">{meta.demonstration?'Учебная модель':'Рабочие данные'}</span></div><div className="map-actions"><div className="segmented"><button className={mode==='2d'?'active':''} onClick={()=>setMode('2d')}>2D</button><button className={mode==='3d'?'active':''} onClick={()=>setMode('3d')}>3D</button></div><div className="layer-control"><button className={'icon-button '+(layerMenu?'active':'')} title="Слои карты" aria-label="Открыть слои карты" onClick={()=>setLayerMenu(v=>!v)}><Layers size={18}/></button>{layerMenu&&<div className="layer-menu"><h4>Инженерные слои</h4>{([['all','Все объекты'],['water','Водоснабжение'],['heat','Теплоснабжение'],['electric','Электроснабжение']] as const).map(([id,label])=><button key={id} onClick={()=>{setLayer(id);setLayerMenu(false)}}><span className={'layer-dot '+id}/>{label}{layer===id&&<Check size={14}/>}</button>)}</div>}</div><button className="icon-button" aria-label="Центрировать карту" title="Центрировать" onClick={()=>setFocusNonce(v=>v+1)}><Focus size={18}/></button></div></div><div className="scene-wrap"><CityScene entities={state.entities} relations={state.relations} selectedId={selected?.id||null} onSelect={select} mode={mode} layer={layer} focusNonce={focusNonce}/><div className="scene-legend"><span><i className="legend-building"/>Здания</span><span><i className="legend-selected"/>Выбранный объект</span><span><i className="legend-park"/>Территория</span></div></div><div className="map-footer"><span><Eye size={15}/>Нажмите на объект, чтобы открыть паспорт</span><span>Объекты · сети · паспорта</span></div></section><section className="connections-panel panel"><div className="panel-heading"><div><h2>Связи выбранного объекта</h2><p>Инфраструктура, обслуживание и окружение</p></div><button className="text-button" onClick={()=>setSection('relations')}>Все связи <span className="count-pill">{relations.length}</span></button></div><div className="connection-cards">{connected.slice(0,3).map(e=><button key={e.id} onClick={()=>select(e.id)}><span className={'connection-icon type-'+e.typeId}><EntityIcon type={e.typeId} size={22}/></span><strong>{e.name}</strong><small>{state.types.find(t=>t.id===e.typeId)?.label}</small><span className="connection-link"><Link2 size={12}/>Связано с объектом</span></button>)}{!connected.length&&<p className="muted inline-empty">Выберите дом или оборудование со связями.</p>}</div></section></div>{passport}</div></>}
 {page==='registry'&&<section className="panel full-panel"><div className="filter-bar"><span className="filter-label"><SlidersHorizontal size={17}/>Фильтры</span><select aria-label="Тип объекта" value={typeFilter} onChange={e=>setTypeFilter(e.target.value)}><option value="all">Все типы объектов</option>{state.types.map(t=><option value={t.id} key={t.id}>{t.plural}</option>)}</select><select aria-label="Статус объекта" value={statusFilter} onChange={e=>setStatusFilter(e.target.value)}><option value="all">Все состояния</option>{Object.entries(statusLabel).map(([id,label])=><option value={id} key={id}>{label}</option>)}</select><span className="result-count">Найдено {filtered.length}</span></div><div className="table-scroll"><table className="data-table"><thead><tr><th>Объект</th><th>Тип</th><th>Родительский объект</th><th>Состояние</th><th>Обновление</th></tr></thead><tbody>{filtered.map(e=><tr key={e.id} onClick={()=>selectAndOpen(e.id)}><td><button className="table-object" onClick={ev=>{ev.stopPropagation();selectAndOpen(e.id)}}><span className="object-icon"><EntityIcon type={e.typeId}/></span><span><strong>{e.name}</strong><small>{e.address||e.id}</small></span></button></td><td>{state.types.find(t=>t.id===e.typeId)?.label}</td><td>{state.entities.find(n=>n.id===e.parentId)?.name||'—'}</td><td><Status status={e.status}/></td><td>{date(e.updatedAt)}</td></tr>)}</tbody></table></div>{!filtered.length&&<Empty title="Ничего не найдено" text="Измените фильтры или поисковый запрос."/>}</section>}
 {page==='networks'&&<AktauExplorer mapMemory={aktauExplorerMemory} engineeringMode view="city" onViewChange={navigateAktau} workspace={state} meta={meta}
    toolbarAction={isOwner ? <button type="button" className="button secondary" onClick={() => setEditor({ kind: 'entity' })}><Plus size={17} />Добавить объект</button> : undefined}
   workspaceId={activeWorkspaceId} isContextCurrent={isContextCurrent} onRefreshWorkspace={load} onCommitted={acceptResponse}
   selectedId={networkFeatureId} mapRequest={aktauMapRequest} onSelect={selectNetworkMapFeature}
   onOpenPassport={openWorkspaceRecord} onOpenDocument={openDocument} onOpenWork={openWorkCase}
   cityRoute={networkCityRoute?.epoch===workspaceRequest?networkCityRoute.route:undefined} onCityRouteChange={changeNetworkCityRoute} onOpenEngineeringReport={openEngineeringReport}/>}
 {page==='calendar'&&<CalendarPanel key={activeWorkspaceId+':'+calendarTarget} state={state} meta={meta} initialTarget={calendarTarget} isContextCurrent={isContextCurrent} onCommitted={commitResponse} acceptedRevision={()=>projection.current?.state.revision??-1} onOpenRecord={openWorkspaceRecord} onSelectPlan={id=>navigatePage('calendar',{objectId:id})}/>}
 {page==='my-work'&&<MyWorkPanel key={activeWorkspaceId+':'+myWorkEntry.nonce} initialView={myWorkEntry.view} state={state} meta={meta} onOpenWork={openWorkCase} onSubmit={mutate} onRefresh={load} onOpenCity={()=>openCityOperations({tab:'summary'})} onOpenIncidentInbox={()=>openCityOperations({tab:'incidents',incidentInbox:true})} onOpenAllWorks={()=>navigatePage('works')} onOpenCalendar={()=>navigatePage('calendar')} onOpenRecord={openWorkspaceRecord} busy={busy} error={error}/>}
 {page==='requests'&&<RequestsPanel onCreateIncident={(sourceRequestId,objectId)=>openCityOperations({tab:'incidents',sourceRequestId,objectId})} key={activeWorkspaceId} state={state} meta={meta} initialRecordId={requestId||undefined} onRecordClosed={()=>goBack()} contextBack={viewBack} viewState={requestView?.scope===routeScope?requestView.preferences:undefined} onViewStateChange={rememberRequestsView} onRecordOpened={id=>{if(!isContextCurrent())return;setRequestId(id);const hash=formatRecordRoute(id,activeWorkspaceId,membershipId||meta.membershipId);writeInternalHash(hash)}} onSubmit={mutate} onRefresh={load} onOpenEntity={openWorkspaceRecord} busy={busy} error={error} overlayActive={!editor&&!documentId}/>}
 {page==='mandates'&&<MandatesPanel key={activeWorkspaceId+':'+mandateSubjectId+':'+mandateHouseId} state={state} meta={meta} initialRecordId={mandateId||undefined} initialEntityId={mandateHouseId||undefined} initialSubjectId={mandateSubjectId||undefined} onRecordOpened={id=>{if(!isContextCurrent())return;setMandateId(id);const hash=formatRecordRoute(id,activeWorkspaceId,membershipId||meta.membershipId);writeInternalHash(hash)}} onSubmit={mutate} onRefresh={load} onOpenEntity={openWorkspaceRecord} onOpenDocument={openDocument} busy={busy} error={error}/>}
 {page==='works'&&<WorkQueue state={state} works={state.works} onOpenWork={openWorkCase} busy={busy} showHeading={false}/>}
 {page==='documents'&&<DocumentLibrary state={state} meta={meta} onSubmit={mutate} onOpenRecord={openWorkspaceRecord} onOpenDocument={openDocument} onUpload={state.entities.some(entity=>canEdit(entity.id,'documents'))?()=>setEditor({kind:'document'}):undefined} busy={busy} error={error}/>}
 {page==='publications'&&<PublicationPanel overlayActive={!editor&&!documentId} key={activeWorkspaceId} state={state} meta={meta} initialPublicationId={publicationId} onSubmit={mutate} onOpenRecord={openWorkspaceRecord} onOpenDocument={openDocument} onUpload={uploadForObject} busy={busy} error={error}/>}
 {page==='governance'&&<GovernancePanel overlayActive={!editor&&!documentId} key={activeWorkspaceId} state={state} meta={meta} initialRecordId={governanceId||undefined} onSubmit={mutate} onOpenEntity={openWorkspaceRecord} onOpenWork={openWorkspaceRecord} onOpenDocument={openDocument} onRefresh={load} busy={busy} error={error}/>}
  {page==='regulatory'&&<RegulatoryPanel overlayActive={!editor&&!documentId} key={activeWorkspaceId} state={state} meta={meta} defaultCreateEntityId={selectedId} initialRecordId={regulatoryId||undefined} onSubmit={mutate} onOpenRecord={openWorkspaceRecord} onOpenDocument={openDocument} onUpload={uploadForObject} busy={busy} error={error}/>}
 {page==='finance'&&<FinanceWorkspace key={activeWorkspaceId+':'+(bankStatementId||'')} state={state} meta={meta} initialRecordId={bankStatementId||undefined} onSubmit={mutate} onCommitted={acceptResponse} onOpenRecord={openWorkspaceRecord} onOpenDocument={openDocument} busy={busy} error={error} overlayActive={!editor&&!documentId}><HouseFinancialReportPanel state={state} meta={meta} initialEntityId={(financeView?.scope===routeScope?financeView.entity:undefined)||getHouseScopeId(state,selectedId)||selectedId} periodView={financeView?.scope===routeScope?financeView.period:undefined} onPeriodViewChange={period=>rememberFinanceView({period})} onEntityViewChange={entity=>rememberFinanceView({entity})} onOpenRecord={openWorkspaceRecord}/><HouseFundSummary summary={balance(state)}/><section className="panel full-panel"><div className="panel-heading"><h2>Финансовые записи по домам</h2><span className="muted small-text">Итоги реестра</span></div><div className="table-scroll"><table className="data-table"><thead><tr><th>Дом</th><th>Текущий фонд</th><th>Накопительный фонд</th><th>Обязательства</th><th>Последняя запись</th></tr></thead><tbody>{houses.map(e=>{const b=balance(state,e.id);return <tr key={e.id}><td><button className="text-button" onClick={()=>{if(!canNavigate())return;select(e.id);setHouseNodeId('current-account');writeInternalHash(formatWorkspaceRoute({...scopeForLink,page:'house-operations',objectId:e.id,passport:{nodeId:'current-account'}}));setPage('house-operations')}}>{e.name}</button></td><td>{b.funds.current.hasCashEntries?money(b.current):'Нет данных'}</td><td>{b.funds.savings.hasCashEntries?money(b.savings):'Нет данных'}</td><td>{b.hasCommitments?money(b.commitments):'Не внесены'}</td><td>{date(b.latest)}</td></tr>})}</tbody></table></div></section><section className="panel full-panel ledger-panel"><div className="panel-heading"><h2>Операции и основания</h2><button className="button secondary" onClick={()=>openOperations('ledger')}><Wallet size={16}/>Открыть реестр</button></div><LedgerTable state={state}/></section></FinanceWorkspace>}
 {page==='builder'&&<div className="builder-layout"><section className="panel types-panel"><div className="panel-heading"><h2>Типы объектов</h2><span className="count-pill">{state.types.length}</span></div>{state.types.map(t=><button key={t.id} className={'type-row '+(builderType===t.id?'active':'')} onClick={()=>setBuilderType(t.id)}><EntityIcon type={t.id}/><span><strong>{t.label}</strong><small>{plural(t.fields.length,['поле','поля','полей'])} · версия {t.version}</small></span><ChevronRight size={15}/></button>)}</section><section className="panel schema-panel"><div className="panel-heading"><div><h2>{state.types.find(t=>t.id===builderType)?.label||'Выберите тип'}</h2><p>Структура паспорта применяется ко всем объектам этого типа</p></div>{isOwner&&<button className="button secondary" onClick={()=>setEditor({kind:'field',typeId:builderType})}><Plus size={16}/>Добавить поле</button>}</div><div className="schema-tip"><Boxes size={20}/><div><strong>Структура, которая растёт вместе с городом</strong><p>Добавляйте собственные типы и поля. Существующие паспорта и история сохраняются.</p></div></div>{sections.filter(s=>(state.types.find(t=>t.id===builderType)?.fields||[]).some(f=>f.section===s.id)).map(s=><div className="schema-group" key={s.id}><h3><s.icon size={17}/>{s.label}</h3>{state.types.find(t=>t.id===builderType)?.fields.filter(f=>f.section===s.id).map(f=><div className="schema-field" key={f.key}><div><strong>{f.label}{f.required&&<em>Обязательное</em>}</strong><small>{f.key}</small></div><span>{{text:'Текст',number:'Число',date:'Дата',boolean:'Да / нет',select:'Список'}[f.type]}{f.unit?' · '+f.unit:''}</span></div>)}</div>)}{!state.types.find(t=>t.id===builderType)?.fields.length&&<Empty title="Начните с первого поля" text="Например: год установки, материал или следующий осмотр."/>}</section></div>}
 {page==='house-operations'&&<><div className="hop-house-select"><label htmlFor="hop-house">Дом</label><select id="hop-house" value={operationalHouse?.id||''} onChange={event=>{select(event.target.value);setHouseNodeId('passport')}}>{!houses.length&&<option value="">Выберите здание на карте</option>}{houses.map(house=><option key={house.id} value={house.id}>{house.name}{house.source.startsWith('Учебный набор')?' · демонстрация':''}</option>)}</select></div>{operationalHouse?typeof operationalHouse.data.geo_source_id==='string'?<AktauExplorer isContextCurrent={isContextCurrent} key={operationalHouse.id} initialNodeId={houseNodeId} view="house" onMapFocus={openAktauMap} location={houseLocation} onLocationChange={location=>{setHouseLocation(location);changeHouseLocation(location,String(operationalHouse.data.geo_source_id))}} onViewChange={navigateAktau} workspace={state} meta={meta} workspaceId={activeWorkspaceId} selectedId={operationalHouse.data.geo_source_id} onSelect={setAktauFeatureId} onCommitted={acceptResponse} onOpenPassport={openWorkspaceRecord} onOpenDocument={openDocument} renderHouseActivity={renderHouseActivity} onOpenModule={openHouseModule} onOpenWork={openWorkCase}/>:<HousePassportNavigator key={operationalHouse.id} houseId={operationalHouse.id} initialNodeId={houseNodeId} location={houseLocation} onLocationChange={location=>{setHouseLocation(location);writeInternalHash(formatWorkspaceRoute({...scopeForLink,page:'house-operations',objectId:operationalHouse.id,passport:location}))}} workspace={state} meta={meta} onEditRecord={request=>setHouseEditor({...request,houseId:operationalHouse.id})} onOpenRecord={openWorkspaceRecord} onOpenDocument={openDocument} renderHouseActivity={renderHouseActivity} onOpenModule={openHouseModule} onOpenWork={openWorkCase} getDocumentUrl={document=>apiLink('/api/documents/'+encodeURIComponent(document.id))} onMap={id=>{const target=recordMapContext(state,id||operationalHouse.id,mapFeatures,canRead);if(target)openAktauMap(target.featureId)}}/>:<Empty title="Выберите дом" text="Откройте здание на карте или в реестре." action={<button className="button primary" onClick={()=>navigateAktau('city')}><MapPin size={16}/>Карта Актау</button>}/>}</>}
 {page==='operations'&&<OperationsPanel key={operationsNonce} state={state} meta={meta} tab={operationsTab} initialEntityId={operationsEntity} initialRecordId={operationsRecordId} initialFund={operationsFund} initialEditor={operationsInitialEditor} onTabChange={setOperationsTab} onSubmit={mutate} onSelect={selectAndOpen} busy={busy} error={error}/>}
 {page==='organizations'&&<OrganizationPortal onOpenEngineeringReport={openOrganizationEngineeringReport} onOpenEvents={()=>{if(!isContextCurrent())return;setMyWorkEntry(value=>({view:'inbox',nonce:value.nonce+1}));navigatePage('my-work')}} operationsRoute={portalOperationsRoute} onOperationsRouteChange={changePortalOperationsRoute} isContextCurrent={isContextCurrent} key={activeWorkspaceId+':'+portalOrganizationId} initialOrganizationId={portalOrganizationId} state={state} meta={meta} workspaceId={activeWorkspaceId} onSubmit={mutate} onCommitted={acceptResponse} onOpenEntity={id=>{if(!isContextCurrent())return;if(state.entities.find(entity=>entity.id===id)?.typeId==='organization'){select(id);setPage('overview')}else selectAndOpen(id)}} onCreateRecord={createOrganizationRecord} onEditRecord={editOrganizationRecord} onOpenWork={openWorkCase} onCreateWork={createWork} onCreateOrganization={isOwner?()=>{if(isContextCurrent())setEditor({kind:'entity',typeId:'organization'})}:undefined} onRefresh={load} onOpenMandate={openWorkspaceRecord} onOpenDocument={openDocument} onOpenMyWork={()=>navigatePage('my-work')} onOpenCalendar={()=>navigatePage('calendar')} onSelectOrganization={id=>navigatePage('organizations',{organizationId:id})} onOpenAccess={isOwner?id=>navigatePage('access',{organizationId:id}):undefined} busy={busy} error={error}/>}
 {page==='quality'&&<DataQualityHub key={activeWorkspaceId+':'+(dataReviewId||'')} state={state} meta={meta} initialRecordId={dataReviewId||undefined} onSelect={selectAndOpen} onOpenRecord={openWorkspaceRecord} onOpenDocument={openDocument} onSubmit={mutate} busy={busy} error={error} overlayActive={!editor&&!documentId} onPlanWork={id=>{select(id);if(canEdit(id,'works'))setEditor({kind:'work'})}} canInspect={(id,module)=>canRead(id,module)} canPlanWork={id=>canEdit(id,'works')}/>}
 {page==='import'&&isOwner&&<ImportPanel state={state} workspaceId={activeWorkspaceId} onCommitted={acceptResponse} canWrite={isOwner}/>}
 {page==='access'&&<WorkspaceAccessPanel isContextCurrent={isContextCurrent} key={activeWorkspaceId+':'+accessOrganizationId} initialOrganizationId={accessOrganizationId} onWorkspaceChange={(id,member)=>{if(isContextCurrent())changeWorkspace(id,member)}} state={state} meta={meta} workspaceId={activeWorkspaceId} onRefresh={()=>void load()} onOpenMandates={subjectId=>{if(!isContextCurrent())return;setMandateSubjectId(subjectId);setMandateHouseId('');setMandateId(null);navigatePage('mandates')}}/>}
 <footer className="page-footer"><span>QALA Atlas <i/> Актау</span><span>Паспорта · связи · история</span></footer></div></main>{toast&&<div className="toast" role="status"><Check size={18}/>{toast}</div>}
 {houseOperation&&<OperationsPanel modalOnly key={[houseOperation.tab,houseOperation.entityId,houseOperation.fund].join(':')} state={state} meta={meta} tab={houseOperation.tab} initialEntityId={houseOperation.entityId} initialFund={houseOperation.fund} initialWorkId={houseOperation.workId} initialEntryKind={houseOperation.entryKind} initialCommitmentId={houseOperation.commitmentId} initialEditor={houseOperation.tab==='readings'?'reading':houseOperation.tab==='tariffs'?'tariff':'ledger'} onSubmit={mutate} busy={busy} error={error} onEditorClose={closeHouseOperation}/>}
 {houseEditor&&<HouseRecordEditor key={[houseEditor.houseId,houseEditor.typeId,houseEditor.record?.id||'new'].join(':')} {...houseEditor} state={state} meta={meta} workspaceId={activeWorkspaceId} onCommitted={acceptResponse} onClose={closeHouseEditor}/>}
 {engineeringReport?.epoch===workspaceRequest&&<EngineeringReportPanel state={state} meta={meta}
   initialRootIds={engineeringReport.rootIds} organizationRootIds={engineeringReport.organizationRootIds}
   isContextCurrent={isContextCurrent} active={!workCaseId&&!documentId&&!editor} onClose={()=>goBack()} contextBack={viewBack}
   onOpenRecord={openWorkspaceRecord}/>}
 {workCaseId&&<Modal title="Дело работы" onClose={()=>goBack()} contextBack={viewBack} wide active={!editor&&!houseOperation&&!houseEditor&&!documentId}><WorkCasePanel state={state} meta={meta} workId={workCaseId} onSubmit={mutate} onOpenEntity={openWorkEntity} onOpenDocument={openDocument} onOpenRecord={openWorkspaceRecord} onOpenCalendar={id=>navigatePage('calendar',{objectId:id})} onAddDocument={work=>{select(work.entityId);setEditor({kind:'document',workId:work.id})}} onAddLedger={addWorkLedger} getDocumentUrl={document=>apiLink('/api/documents/'+encodeURIComponent(document.id))} busy={busy} error={error}/></Modal>}
 {documentId&&<Modal title="Документ и связи" onClose={()=>goBack()} contextBack={viewBack} wide active={!editor}><DocumentDetails key={documentId} state={state} meta={meta} documentId={documentId} onSubmit={mutate} onOpenRecord={openWorkspaceRecord} onOpenDocument={openWorkspaceRecord} onCommitted={acceptResponse} onRefresh={load} isContextCurrent={isContextCurrent} busy={busy} error={error}/></Modal>}
 {editor&&<Modal title={editor.kind==='entity'?(editor.entity?'Редактирование объекта':'Новый объект'):editor.kind==='relation'?'Связать объекты':editor.kind==='work'?'Запланировать работу':editor.kind==='document'?'Добавить документ':editor.kind==='field'?'Новое поле паспорта':'Новый тип объекта'} onClose={closeEditor} wide={editor.kind==='entity'||editor.kind==='work'}>{editor.kind==='entity'&&(isOwner?<EntityForm state={state} entity={editor.entity} selected={editor.parentId?state.entities.find(entity=>entity.id===editor.parentId):selected} initialType={editor.typeId} onSubmit={mutate} busy={busy}/>:editor.entity?<MemberFieldsForm state={state} meta={meta} entity={editor.entity} section={activeSection} onSubmit={mutate} busy={busy}/>:null)} {editor.kind==='relation'&&<RelationForm state={state} selectedId={selected?.id||''} onSubmit={mutate} busy={busy}/>} {editor.kind==='work'&&<WorkOrderForm state={state} meta={meta} selectedId={editor.entityId||selected?.id||''} initialServiceId={editor.serviceId} onSubmit={mutate} busy={busy}/>} {editor.kind==='document'&&<DocumentForm state={state} allowedEntityIds={state.entities.filter(e=>canEdit(e.id,'documents')).map(e=>e.id)} selectedId={editor.entityId||selected?.id||''} workId={editor.workId} isOwner={isOwner} onSubmit={upload} busy={busy}/>} {editor.kind==='type'&&<TypeForm onSubmit={mutate} busy={busy}/>} {editor.kind==='field'&&<SchemaFieldForm typeId={editor.typeId} onSubmit={mutate} busy={busy}/>} {error&&<div className="modal-error" role="alert"><CircleAlert size={17}/>{error}</div>}</Modal>}
 </div></WorkspaceContextProvider>;
}

function Metric({icon:Icon,value,label,note,accent=false}:{icon:typeof Building2;value:string|number;label:string;note:string;accent?:boolean}){return <article className={'metric '+(accent?'accent':'')}><div className="metric-top"><span>{label}</span><Icon size={19}/></div><strong>{value}</strong><small>{note}</small></article>}
function LedgerTable({state,entityId}:{state:WorkspaceState;entityId?:string}){const ids=entityId?descendants(state,entityId):null;const items=state.ledger.filter(e=>!ids||ids.has(e.entityId));return items.length?<div className="table-scroll"><table className="data-table ledger-table"><thead><tr><th>Операция</th><th>Фонд</th><th>Сумма</th></tr></thead><tbody>{items.slice().sort((a,b)=>b.date.localeCompare(a.date)).map(e=><tr key={e.id} className={e.voidedAt?'voided-row':''}><td><strong>{e.title}</strong>{e.voidedAt&&<small>Аннулировано: {e.voidReason}</small>}<small>{date(e.date)} · {e.source}</small></td><td>{e.fund==='current'?'Текущий':'Накопительный'}<small>{{opening:'Входящий остаток',income:'Поступление',expense:'Расход',commitment:'Обязательство'}[e.kind]}</small></td><td className={e.kind==='income'?'amount-positive':e.kind==='expense'?'amount-negative':''}>{e.kind==='expense'?'−':e.kind==='income'?'+':''}{money(e.amount)}</td></tr>)}</tbody></table></div>:<p className="muted inline-empty">Финансовые записи для объекта не добавлены.</p>}

function Submit({busy,label='Сохранить'}:{busy:boolean;label?:string}){return <div className="form-actions"><span>Изменение останется в истории объекта</span><button className="button primary" disabled={busy} type="submit">{busy?<LoaderCircle className="spin" size={16}/>:<Check size={16}/>} {busy?'Сохраняем…':label}</button></div>}
function DynamicInput({field,value,onChange}:{field:FieldDefinition;value:FieldValue|undefined;onChange:(v:FieldValue)=>void}){return <Field label={field.label+(field.required?' *':'')} hint={field.unit?`Единица: ${field.unit}`:undefined}>{field.type==='boolean'?<select value={value===null||value===undefined?'':String(value)} onChange={e=>onChange(e.target.value===''?null:e.target.value==='true')} required={field.required}><option value="">Не указано</option><option value="true">Да</option><option value="false">Нет</option></select>:field.type==='select'?<select value={String(value??'')} onChange={e=>onChange(e.target.value)} required={field.required}><option value="">Выберите значение</option>{field.options?.map(o=><option key={o} value={o}>{o}</option>)}</select>:<input type={field.type==='number'?'number':field.type==='date'?'date':'text'} step={field.type==='number'?'any':undefined} value={String(value??'')} required={field.required} onChange={e=>onChange(e.target.value===''?null:field.type==='number'?Number(e.target.value):e.target.value)}/>}</Field>}
function EntityForm({state,entity,selected,initialType,onSubmit,busy}:{state:WorkspaceState;entity?:Entity;selected?:Entity;initialType?:string;onSubmit:(m:Mutation)=>Promise<boolean>;busy:boolean}){const[typeId,setTypeId]=useState(entity?.typeId||initialType||'building');const[name,setName]=useState(entity?.name||'');const[parentId,setParent]=useState(entity?(entity.parentId||''):(initialType==='organization'?'':(typeId==='building'&&selected&&['building','geo_building'].includes(selected.typeId)?selected.parentId||'':selected?.id||'')));const[address,setAddress]=useState(entity?.address||'');const[description,setDescription]=useState(entity?.description||'');const[status,setStatus]=useState(entity?.status||'planned');const[visibility,setVisibility]=useState(entity?.visibility||(initialType?.startsWith('hop_')?'staff':'public'));const[data,setData]=useState<Record<string,FieldValue>>(entity?.data||{});const[source,setSource]=useState(entity?.source||'');const[place,setPlace]=useState(!!entity?.position);const[pos,setPos]=useState(entity?.position||{x:0,z:0,width:12,depth:12,height:18});const type=state.types.find(t=>t.id===typeId);const allowedParentTypes=getHouseOperationParentTypeIds(typeId);const parentOptions=state.entities.filter(item=>item.id!==entity?.id&&(!allowedParentTypes||allowedParentTypes.includes(item.typeId)));const selectedParent=parentOptions.some(item=>item.id===parentId)?parentId:'';const submit=(e:FormEvent)=>{e.preventDefault();const payload={typeId,name:name.trim(),parentId:selectedParent||null,address:address.trim(),description:description.trim(),status,visibility,data,source:source.trim(),...(place?{position:pos}:{})};void onSubmit(entity?{action:'entity.update',id:entity.id,version:entity.version,patch:payload}:{action:'entity.create',entity:payload})};return <form onSubmit={submit} className="editor-form"><div className="form-grid"><Field label="Тип объекта"><select value={typeId} disabled={!!entity} onChange={e=>{setTypeId(e.target.value);setData({});if(e.target.value.startsWith('hop_')){setVisibility('staff');if(source==='Введено владельцем учебного пространства')setSource('')}}}>{state.types.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></Field><Field label="Родительский объект"><select value={selectedParent} required={!!allowedParentTypes} onChange={e=>setParent(e.target.value)}><option value="">{allowedParentTypes?'Выберите смету':'На верхнем уровне'}</option>{parentOptions.map(e=><option key={e.id} value={e.id}>{e.name}</option>)}</select></Field><Field label="Название *"><input required maxLength={180} value={name} onChange={e=>setName(e.target.value)} placeholder="Например, дом 24"/></Field><Field label="Адрес"><input value={address} maxLength={300} onChange={e=>setAddress(e.target.value)} placeholder="Квартал, улица, номер"/></Field><Field label="Состояние"><select value={status} onChange={e=>setStatus(e.target.value as typeof status)}>{Object.entries(statusLabel).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></Field><Field label="Видимость сведений"><select value={visibility} onChange={e=>setVisibility(e.target.value as typeof visibility)}><option value="public">Открытые сведения</option><option value="members">Участники объекта</option><option value="staff">Ответственные специалисты</option></select></Field></div><Field label="Описание"><textarea rows={3} maxLength={2000} value={description} onChange={e=>setDescription(e.target.value)}/></Field><Field label="Источник сведений *"><input required value={source} maxLength={500} onChange={e=>setSource(e.target.value)}/></Field>{type?.fields.length?sections.filter(s=>type.fields.some(f=>f.section===s.id)).map(s=><fieldset className="form-section" key={s.id}><legend>{s.label}</legend><div className="form-grid">{type.fields.filter(f=>f.section===s.id&&!internalPassportFields.has(f.key)).map(f=><DynamicInput key={f.key} field={f} value={data[f.key]} onChange={v=>setData(prev=>({...prev,[f.key]:v}))}/>)}</div></fieldset>):null}<label className="checkbox-label"><input type="checkbox" disabled={!!entity?.position} checked={place} onChange={e=>setPlace(e.target.checked)}/>Показывать объект на учебной 3D-карте</label>{place&&<div className="form-grid position-grid">{([['x','Координата X'],['z','Координата Z'],['width','Ширина, м'],['depth','Глубина, м'],['height','Высота, м']] as const).map(([key,label])=><Field key={key} label={label}><input type="number" step="any" required min={['width','depth','height'].includes(key)?0.1:undefined} value={pos[key]} onChange={e=>setPos(prev=>({...prev,[key]:Number(e.target.value)}))}/></Field>)}</div>}<Submit busy={busy} label={entity?'Сохранить изменения':'Создать объект'}/></form>}
function MemberFieldsForm({state,meta,entity,section,onSubmit,busy}:{state:WorkspaceState;meta:WorkspaceMeta;entity:Entity;section:SectionKey;onSubmit:(m:Mutation)=>Promise<boolean>;busy:boolean}){
 const canEditOverview=canEditModule(meta,entity.id,'overview');
 const type=state.types.find(t=>t.id===entity.typeId);
 const allowedSections=sections.filter(item=>canEditModule(meta,entity.id,item.id)&&(item.id==='overview'||type?.fields.some(field=>field.section===item.id&&!internalPassportFields.has(field.key))));
 const[active,setActive]=useState(allowedSections.some(item=>item.id===section)?section:allowedSections[0]?.id||'technical');
 const[data,setData]=useState<Record<string,FieldValue>>(entity.data);
 const[source,setSource]=useState(entity.source);
 const[description,setDescription]=useState(entity.description);
 const fields=type?.fields.filter(field=>field.section===active&&!internalPassportFields.has(field.key)&&canEditModule(meta,entity.id,field.section))||[];
 const editOverview=active==='overview'&&canEditOverview;
 return <form className="editor-form" onSubmit={event=>{
   event.preventDefault();
   const patchData=Object.fromEntries(fields.filter(field=>data[field.key]!==entity.data[field.key]).map(field=>[field.key,data[field.key]??null]));
   void onSubmit({action:'entity.update',id:entity.id,version:entity.version,patch:{data:patchData,...(editOverview?{source:source.trim(),description:description.trim()}:{})}});
 }}><div className="member-edit-note"><Shield size={19}/><p>Доступны только назначенные вам разделы. Остальные сведения паспорта сохраняются.</p></div>
   <Field label="Раздел паспорта"><select value={active} onChange={event=>setActive(event.target.value as SectionKey)}>{allowedSections.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select></Field>
   <div className="form-grid">{fields.map(field=><DynamicInput key={field.key} field={field} value={data[field.key]} onChange={value=>setData(previous=>({...previous,[field.key]:value}))}/>)}</div>
   {editOverview&&<><Field label="Описание"><textarea rows={3} maxLength={2400} value={description} onChange={event=>setDescription(event.target.value)}/></Field><Field label="Источник сведений *"><textarea rows={3} required maxLength={1000} value={source} onChange={event=>setSource(event.target.value)}/></Field></>}
   {fields.length||editOverview?<Submit busy={busy} label="Сохранить раздел"/>:<p className="form-note">Для редактирования этого паспорта пока нет доступных полей.</p>}
 </form>
}

function RelationForm({state,selectedId,onSubmit,busy}:{state:WorkspaceState;selectedId:string;onSubmit:(m:Mutation)=>Promise<boolean>;busy:boolean}){
 const[from,setFrom]=useState(selectedId);const[to,setTo]=useState('');
 const[type,setType]=useState<keyof typeof relationLabels>(()=>{const entity=state.entities.find(item=>item.id===selectedId);return entity?.typeId==='organization'?'maintains':['meter','hop_meter_point'].includes(entity?.typeId||'')?'measures':['network','hop_network_asset'].includes(entity?.typeId||'')?'supplies':'located'});
 const[label,setLabel]=useState('');const[source,setSource]=useState('');const[validFrom,setValidFrom]=useState('');const[validTo,setValidTo]=useState('');
 const endpointLabels:Record<keyof typeof relationLabels,[string,string]>={supplies:['Снабжающий объект','Получатель ресурса'],maintains:['Обслуживающая организация','Обслуживаемый объект'],owns:['Собственник','Объект собственности'],measures:['Прибор учёта','Объект учёта'],located:['Объект','Место расположения'],adjacent:['Первый объект','Соседний объект'],serves:['Исполнитель','Обслуживаемый объект']};
 return <form className="editor-form" onSubmit={e=>{e.preventDefault();if(!source.trim()||!to||from===to)return;void onSubmit({action:'relation.create',relation:{fromId:from,toId:to,type,label:label.trim()||relationLabels[type],source:source.trim(),...(validFrom?{validFrom}:{}),...(validTo?{validTo}:{})}})}}>
   <Field label="Тип связи"><select value={type} onChange={e=>setType(e.target.value as typeof type)}>{Object.entries(relationLabels).map(([id,l])=><option value={id} key={id}>{l}</option>)}</select></Field>
   <Field label={endpointLabels[type][0]}><select required value={from} onChange={e=>{setFrom(e.target.value);if(to===e.target.value)setTo('')}}>{state.entities.map(e=><option value={e.id} key={e.id}>{e.name}</option>)}</select></Field>
   <Field label={endpointLabels[type][1]}><select required value={to} onChange={e=>setTo(e.target.value)}><option value="">Выберите связанный объект</option>{state.entities.filter(e=>e.id!==from).map(e=><option value={e.id} key={e.id}>{e.name}</option>)}</select></Field>
   <button type="button" className="button secondary" disabled={!to||busy} onClick={()=>{setFrom(to);setTo(from)}}>Поменять объекты местами</button>
   <Field label="Уточнение связи"><input value={label} maxLength={150} onChange={e=>setLabel(e.target.value)} placeholder="Например, снабжает холодной водой"/></Field>
   <Field label="Документ или основание"><textarea required value={source} maxLength={1000} onChange={e=>setSource(e.target.value)} placeholder="Договор, схема подключения или акт"/></Field>
   <div className="form-grid"><Field label="Действует с"><input type="date" value={validFrom} max={validTo||undefined} onChange={e=>setValidFrom(e.target.value)}/></Field><Field label="Действует до"><input type="date" value={validTo} min={validFrom||undefined} onChange={e=>setValidTo(e.target.value)}/></Field></div>
   <Submit busy={busy} label="Добавить связь"/>
 </form>;
}
function DocumentForm({state,allowedEntityIds,selectedId,workId,isOwner,onSubmit,busy}:{state:WorkspaceState;allowedEntityIds:string[];selectedId:string;workId?:string;isOwner:boolean;onSubmit:(form:FormData)=>Promise<boolean>;busy:boolean}){
 const available=state.entities.filter(entity=>allowedEntityIds.includes(entity.id));
 const fixedWork=state.works.find(work=>work.id===workId);
 const [entityId,setEntityId]=useState(fixedWork?.entityId||(available.some(entity=>entity.id===selectedId)?selectedId:available[0]?.id||''));
 const [linkedWork,setLinkedWork]=useState(fixedWork?.id||'');
 const [fileName,setFileName]=useState('');
 const [dataClass,setDataClass]=useState('');
 const [classificationError,setClassificationError]=useState('');
 const works=state.works.filter(work=>work.entityId===entityId);
 return <form className="editor-form" onSubmit={event=>{event.preventDefault();const form=new FormData(event.currentTarget);form.set('entityId',entityId);if(linkedWork)form.set('workId',linkedWork);setClassificationError('');try{validateDocumentDataClass({dataClass:form.get('dataClass'),source:form.get('source')},String(form.get('visibility')) as 'public'|'members'|'staff')}catch(failure){setClassificationError(failure instanceof Error?failure.message:'Проверьте категорию сведений.');return}void onSubmit(form)}}><fieldset disabled={busy} className="operation-fields">
   <Field label="Объект"><select value={entityId} disabled={!!fixedWork} required onChange={event=>{setEntityId(event.target.value);setLinkedWork('')}}>{available.map(entity=><option key={entity.id} value={entity.id}>{entity.name}</option>)}</select></Field>
   <Field label="Связанная работа"><select value={linkedWork} disabled={!!fixedWork} onChange={event=>setLinkedWork(event.target.value)}><option value="">Документ объекта без связи с работой</option>{works.map(work=><option key={work.id} value={work.id}>{work.title}</option>)}</select></Field>
   <Field label="Название документа *"><input name="title" required maxLength={180}/></Field>
   <div className="form-grid"><Field label="Категория"><select name="category" defaultValue={fixedWork?'Акт':'Технический паспорт'}>{['Технический паспорт','Фотография','Предписание','Уведомление','Решение','Договор','Акт','Заключение','План','Схема','Проект','Акт ввода','Исполнительная документация','Выписка','Акт сверки','Отчёт','Смета','Протокол','Устав','Право','Кадастр','Прочее'].map(category=><option key={category}>{category}</option>)}</select></Field><Field label="Действует до"><input type="date" name="validUntil"/></Field></div>
   <Field label="Сведения в документе *" hint="Категорию указывает загрузивший документ. Содержимое файла автоматически не проверяется."><select name="dataClass" required value={dataClass} onChange={event=>{setDataClass(event.target.value);setClassificationError('')}}><option value="" disabled>Выберите категорию сведений</option>{DOCUMENT_DATA_CLASSES.map(item=><option key={item.value} value={item.value}>{item.label}</option>)}</select></Field>
   {dataClass&&<p className="form-note">{DOCUMENT_DATA_CLASSES.find(item=>item.value===dataClass)?.description}</p>}
   <Field label={dataClass==='public_source'?'Источник и основание *':'Источник и основание'}><textarea name="source" rows={2} maxLength={1000} required={dataClass==='public_source'} placeholder="Организация, автор, номер документа или ссылка на источник"/></Field>
   {classificationError&&<p className="form-error" role="alert">{classificationError}</p>}
   <Field label="Доступ"><select name="visibility"><option value="staff">Ответственные специалисты</option>{isOwner&&<><option value="members">Участники объекта</option><option value="public">Открытые сведения</option></>}</select></Field>
   <label className="file-drop"><Upload size={28}/><strong>{fileName||'Выберите файл документа'}</strong><span>PDF, текст, изображение или офисный документ · до 15 МБ</span><input name="file" type="file" required accept=".pdf,.txt,.csv,.png,.jpg,.jpeg,.webp,.docx,.xlsx" onChange={event=>setFileName(event.target.files?.[0]?.name||'')}/></label><Submit busy={busy} label="Загрузить документ"/></fieldset>
 </form>
}
function TypeForm({onSubmit,busy}:{onSubmit:(m:Mutation)=>Promise<boolean>;busy:boolean}){return <form className="editor-form" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void onSubmit({action:'type.create',definition:{id:String(f.get('id')),label:String(f.get('label')),plural:String(f.get('plural')),icon:'Boxes',color:'#148b77',fields:[]}})}}><Field label="Название типа *"><input name="label" placeholder="Например, насосная станция" required maxLength={80}/></Field><Field label="Название во множественном числе *"><input name="plural" placeholder="Насосные станции" required maxLength={80}/></Field><Field label="Идентификатор *" hint="Латинские буквы, цифры и подчёркивание. Например pump_station."><input name="id" required pattern="[a-z][a-z0-9_]{1,39}" maxLength={40}/></Field><p className="form-note">После создания добавьте поля паспорта. Новый тип станет доступен при добавлении объектов.</p><Submit busy={busy} label="Создать тип"/></form>}
function SchemaFieldForm({typeId,onSubmit,busy}:{typeId:string;onSubmit:(m:Mutation)=>Promise<boolean>;busy:boolean}){const[type,setType]=useState<FieldDefinition['type']>('text');return <form className="editor-form" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);const field:FieldDefinition={key:String(f.get('key')),label:String(f.get('label')),type,section:String(f.get('section')) as SectionKey,required:f.get('required')==='on',...(f.get('unit')?{unit:String(f.get('unit'))}:{}),...(type==='select'?{options:String(f.get('options')).split(',').map(v=>v.trim()).filter(Boolean)}:{})};void onSubmit({action:'type.field.add',typeId,field})}}><Field label="Название поля *"><input name="label" placeholder="Например, дата обследования" required maxLength={80}/></Field><Field label="Идентификатор *" hint="Например inspection_date. Значение сохраняется при переименовании объекта."><input name="key" required pattern="[a-z][a-z0-9_]{1,39}" maxLength={40}/></Field><div className="form-grid"><Field label="Формат"><select value={type} onChange={e=>setType(e.target.value as typeof type)}><option value="text">Текст</option><option value="number">Число</option><option value="date">Дата</option><option value="boolean">Да / нет</option><option value="select">Список значений</option></select></Field><Field label="Раздел"><select name="section" defaultValue="technical">{sections.filter(s=>['overview','technical','utilities','condition','facade'].includes(s.id)).map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></Field></div>{type==='number'&&<Field label="Единица измерения"><input name="unit" placeholder="м, м², кВт" maxLength={30}/></Field>}{type==='select'&&<Field label="Варианты через запятую"><input name="options" required placeholder="Исправно, Требует ремонта, Не обследовано"/></Field>}<label className="checkbox-label"><input name="required" type="checkbox"/>Обязательное для заполнения</label><Submit busy={busy} label="Добавить поле"/></form>}
