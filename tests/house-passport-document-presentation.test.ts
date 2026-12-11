import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import * as icons from 'lucide-react';
import ts from 'typescript';
import type { DocumentRecord, Entity, WorkspaceMeta, WorkspaceState } from '../lib/contracts.ts';
import { createDocumentAssociationIndex } from '../lib/document-links.ts';
import { formatAktauRoute, parseAktauRoute, type HousePassportLocation } from '../lib/house-passport-route.ts';
import { linkedHouseServiceReports, passportReferenceText, housePassportReferenceLabels } from '../lib/house-passport-document-presentation.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import { createSeedState } from '../lib/seed.ts';

const source = readFileSync(new URL('../components/HousePassportNavigator.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
} }).outputText;
const libraries = new Map<string, unknown>();
for (const [, id] of source.matchAll(/from ['"](@\/lib\/[^'"]+)['"]/g)) {
  libraries.set(id, await import(new URL('../' + id.slice(2) + '.ts', import.meta.url).href));
}

const noop = () => null;
function renderPassport(props: Record<string, unknown>, browser: {window?: object; document?: object; URL?: object} = {}, hookState?: unknown[]) {
  const clicks = new Map<string, () => void>();
  const inputs = new Map<string,(event: {target:{value:string}})=>void>();
  let currentHook = 0;
  function capture(render: typeof jsxRuntime.jsx) {
    return (type: React.ElementType, input: Record<string, unknown>, key?: string) => {
      const children = Array.isArray(input.children) ? input.children : [input.children];
      const label = children.filter(child => typeof child === 'string').join('').trim();
      if (type === 'button' && label && typeof input.onClick === 'function') clicks.set(label, input.onClick as () => void);
      if (type === 'input' && typeof input['aria-label'] === 'string' && typeof input.onChange === 'function')
        inputs.set(input['aria-label'],input.onChange as (event:{target:{value:string}})=>void);
      return render(type,input,key);
    };
  }
  const evaluated = { exports: {} as { default: React.ComponentType<Record<string, unknown>> } };
  const requireModule = (id: string): unknown => {
    if (id === 'react') return hookState ? {...React,useState(initial:unknown) {
      const slot = currentHook++;
      if (!(slot in hookState)) hookState[slot]=typeof initial==='function'?initial():initial;
      return [hookState[slot], (value:unknown)=>{hookState[slot]=typeof value==='function'?value(hookState[slot]):value;}];
    }} : React;
    if (id === 'react/jsx-runtime') return { ...jsxRuntime, jsx: capture(jsxRuntime.jsx), jsxs: capture(jsxRuntime.jsxs) };
    if (id === 'lucide-react') return icons;
    if (libraries.has(id)) return libraries.get(id);
    if (id === './ui-helpers') return { date: String, number: Number, money: Number, Status: noop };
    if (id === './DocumentLibrary') return { DocumentImage: noop, ObjectMediaGallery: noop };
    if (id === './WorkQueue') return { default: noop, ExecutionReports: noop };
    if (id === './AccountingRecordSummary') return {default: ({view}: {view:string}) => React.createElement('output',{'data-accounting-view':view})};
    if (id === './HouseFinancialReportPanel') return {default: ({periodView,onPeriodViewChange}: {
      periodView?: {month:string}; onPeriodViewChange: (value: {periodKind:string;month:string;year:string})=>void;
    }) => {
      const label='Месяц отчёта';
      const change=(event: {target:{value:string}})=>
        onPeriodViewChange({periodKind:'month',month:event.target.value,year:event.target.value.slice(0,4)});
      inputs.set(label,change);
      return React.createElement('div',null,React.createElement('output',null,periodView?.month),
        React.createElement('input',{'aria-label':label,onChange:change}));
    }};
    if (id.startsWith('./')) return { default: noop };
    throw new Error('Unexpected navigator dependency: ' + id);
  };
  Function('require','module','exports','window','document','URL',compiled)(
    requireModule,evaluated,evaluated.exports,browser.window,browser.document,browser.URL,
  );
  const html = renderToStaticMarkup(React.createElement(evaluated.exports.default,props));
  return { html, clicks, inputs };
}

const entity = (id: string, typeId: string, name: string, parentId: string | null, data: Entity['data'] = {}): Entity => ({
  id,typeId,parentId,name,data,address:'',description:'',source:'Учебная запись',status:'active',visibility:'staff',version:1,verified:false,updatedAt:'2026-12-10',
});
const document = (id: string, entityId: string, ids: string[], title: string, size = 321): DocumentRecord => ({
  id,entityId,title,linkedRecordIds:ids,filename:`${id}.pdf`,fileKey:null,mime:'application/pdf',size,uploadedAt:'2099-01-01',validUntil:null,visibility:'staff',version:1,
  category:'Акт',source:'Документ',
});

const root = 'CS28-H1';
const neighbor = 'CS28-H2';
const serviceId = 'CS29-SERVICE-TEST';
const reportId = 'CS29-REPORT-TEST';
const fixture = () => {
  const seed = createSeedState();
  const service = entity(serviceId,'hop_service_plan','Осмотр кабельного шкафа',root,{ appliesTo:'["CS29-BOX-TEST","Шкаф второго подъезда"]' });
  const report = entity(reportId,'hop_service_report','Сводный акт осмотра',root);
  const otherReport = entity('CS29-REPORT-NEIGHBOR','hop_service_report','Чужой отчёт',neighbor);
  const ownDocument = document('own-act',root,[serviceId,reportId,otherReport.id],'Первичный акт');
  const state: WorkspaceState = {
    ...seed, entities:[
      entity(root,'building','Дом Т-1',null,{ geo_dataset_kind:'training',syntheticFixtureKey:root }),
      entity(neighbor,'building','Дом Т-2',null), service, report, otherReport,
      entity('CS29-BOX-TEST','equipment','Кабельный шкаф',root),
    ],
    types:[...seed.types, ...houseOperationTypes.filter(type=>!seed.types.some(item=>item.id===type.id))],
    relations:[], ledger:[], works:[], workReports:[], documents:[ownDocument], tariffs:[], audit:[],
  };
  return {state,service,report,ownDocument};
};

test('a linked report needs a projected original and its own passport scope', () => {
  const {state,service,report,ownDocument} = fixture();
  assert.deepEqual(linkedHouseServiceReports(state,root,service,createDocumentAssociationIndex(state)),[report]);
  for (const documents of [[], [{...ownDocument,size:0}], [{...ownDocument,entityId:neighbor}]]) {
    const projection = {...state,documents};
    assert.deepEqual(linkedHouseServiceReports(projection,root,service,createDocumentAssociationIndex(projection)),[]);
  }
});

test('machine references become visible record names and free text stays intact', () => {
  const {state} = fixture();
  state.entities.push(entity('SVC-H1-LIFT','hop_service_plan','Обслуживание лифтов',root));
  const labels = housePassportReferenceLabels(state);
  assert.equal(passportReferenceText('appliesTo','["CS29-BOX-TEST","Шкаф второго подъезда"]',labels),'Кабельный шкаф; Шкаф второго подъезда');
  assert.equal(passportReferenceText('result','Осмотрен CS29-BOX-TEST. Позднее — повторный осмотр ИБП.',labels),'Осмотрен Кабельный шкаф. Позднее — повторный осмотр ИБП.');
  assert.equal(passportReferenceText('result','Период [до замены блока]; показатели без изменений.',labels),'Период [до замены блока]; показатели без изменений.');
  assert.equal(passportReferenceText('inventoryNumber','CS29-BOX-TEST',labels),'CS29-BOX-TEST');
  assert.equal(passportReferenceText('documentRefs','[[1,2],[3,4]]',labels),'Структурированная ссылка');
  assert.equal(passportReferenceText('frequency','Ежемесячно по заявке SVC-H1-LIFT.',labels),'Ежемесячно по заявке Обслуживание лифтов.');
  assert.equal(passportReferenceText('priceBasis','Основание: work-ffa265b9-e99f-43e8-a52f-5befb9c59c04; без отдельной оплаты.',labels),'Основание: ссылка на запись; без отдельной оплаты.');
  assert.equal(passportReferenceText('frequency','SVC-H1-LIFT',housePassportReferenceLabels({...state,entities:[]})),'ссылка на запись');
});

test('rendered documents omit only blank evidence rows that duplicate a direct original', () => {
  const {state,ownDocument} = fixture();
  const finance = entity('charge-account','hop_house_account','Текущий счёт дома',root,{fundKind:'current'});
  const entry = document('finance-file',root,[finance.id],'Банковская выписка');
  state.entities.push(finance);
  state.documents = [ownDocument,entry];
  const props = { workspace:state, houseId:root, location:{nodeId:'current-account.details',recordId:finance.id,recordTab:'documents'},
    getDocumentUrl:(value: DocumentRecord)=>'/test-files/'+value.filename };
  const withFile = renderPassport(props).html;
  assert.match(withFile,/Банковская выписка/);
  assert.match(withFile,/href="\/test-files\/finance-file\.pdf"/);
  assert.doesNotMatch(withFile,/Документы и ссылки на основания|Дата проверки основания/);

  finance.data.evidenceDate = '2026-12-10';
  finance.data.documentRefs = 'Подписанная выписка хранится у бухгалтера.';
  const withBasis = renderPassport(props).html;
  assert.match(withBasis,/Дата проверки основания/);
  assert.match(withBasis,/2026-12-10/);
  assert.match(withBasis,/Подписанная выписка хранится у бухгалтера/);

  finance.data = {fundKind:'current'};
  const child = entity('charge-account-evidence','equipment','Счётчик',finance.id);
  state.entities.push(child);
  state.documents = [ownDocument,{...entry,entityId:child.id,linkedRecordIds:[]}];
  const descendantFile = renderPassport(props).html;
  assert.match(descendantFile,/Банковская выписка/);
  assert.match(descendantFile,/Дата проверки основания/);
});

test('service button opens the actual scoped report route', () => {
  const {state} = fixture();
  const opened: HousePassportLocation[] = [];
  const {html,clicks} = renderPassport({workspace:state,houseId:root,
    location:{nodeId:'services.register',recordId:serviceId,recordTab:'properties'},onLocationChange:(location: HousePassportLocation)=>opened.push(location)});
  assert.match(html,/Связанные отчёты по обслуживанию/);
  assert.match(html,/Сводный акт осмотра/);
  assert.doesNotMatch(html,/Чужой отчёт|\[&quot;CS29-BOX-TEST/);
  assert.match(html,/Кабельный шкаф; Шкаф второго подъезда/);
  const openReport = clicks.get('Сводный акт осмотра');
  assert.ok(openReport);
  openReport();
  assert.deepEqual(opened,[{nodeId:'services.reports',recordId:reportId,recordTab:'properties'}]);
});

test('a room allocation opens at an exact passport URL and can return to the parent period', () => {
  const {state,meta} = trainingPassport();
  const leaf={nodeId:'odn.electric',recordId:'r12-period'};
  const period = entity(leaf.recordId,'hop_common_resource_period','8–30 ноября 2026',root,{resource:'Электроэнергия'});
  state.entities.push(period);
  const workspaceId=meta.workspaceId!;
  const featureId='synthetic:caspian-v028:'+root;
  const route = (location:HousePassportLocation) => formatAktauRoute({view:'house',featureId,workspaceId,location});
  const next: HousePassportLocation[] = [];
  const props={workspace:state,meta,houseId:root,onLocationChange:(location:HousePassportLocation)=>next.push(location)};
  const detail = renderPassport({...props,location:leaf});
  assert.match(detail.html,/data-accounting-view="summary"/u);
  detail.clicks.get('Доли по помещениям')?.();
  assert.equal(next.length,1);
  assert.match(route(next[0]), /section=odn\.electric&record=r12-period&tab=allocation/u);
  assert.equal(parseAktauRoute(route(next[0]))?.location.recordTab,'allocation');
  const allocation = renderPassport({...props,location:next[0]});
  assert.match(allocation.html,/data-accounting-view="allocation"/u);
  assert.match(allocation.html,/<span aria-current="page">Доли по помещениям<\/span>/u);
  allocation.clicks.get('Характеристики')?.();
  assert.equal(next[1]?.recordId,period.id);
  assert.equal(next[1]?.recordTab,'properties');
  const limited=renderPassport({...props,meta:{...meta,role:'member',permissions:{[period.id]:{read:['overview'],edit:[]}}},location:next[0]});
  assert.doesNotMatch(limited.html,/data-accounting-view|Доли по помещениям/u);
});

test('return restores passport search and the changed report month within the same participant scope', () => {
  const {state,meta} = trainingPassport();
  const hooks: unknown[] = [];
  const shared={workspace:state,meta,houseId:root,onOpenRecord:()=>{}};
  const on = (nodeId:string, nextMeta=meta) => renderPassport({...shared,meta:nextMeta,location:{nodeId}}, {}, hooks);
  on('services.register').inputs.get('Поиск в паспорте')?.({target:{value:'Проверка щита'}});
  assert.match(on('services.register').html,/value="Проверка щита"/u);
  assert.doesNotMatch(on('management.reports').html,/value="Проверка щита"/u);
  on('management.reports').inputs.get('Месяц отчёта')?.({target:{value:'2026-11'}});
  assert.match(on('management.reports').html,/<output>2026-11<\/output>/u);
  assert.match(on('services.register').html,/value="Проверка щита"/u);
  assert.match(on('management.reports').html,/<output>2026-11<\/output>/u);
  const other={...meta,organizationId:'other-training-organization'};
  assert.doesNotMatch(on('management.reports',other).html,/<output>2026-11<\/output>/u);
  assert.doesNotMatch(on('services.register',other).html,/value="Проверка щита"/u);
});

test('acceptance renders a scoped accepted report and its real act with no empty technical grid', () => {
  const {state} = fixture();
  const utility = 'CS28-UTILITY';
  state.entities = [entity(utility,'facility','Технический узел',null,{geo_dataset_kind:'training',syntheticFixtureKey:utility})];
  const act = {...document('accepted-act',utility,[],'Акт приёмки шкафа'),workId:'known-work'};
  state.works = [{id:'known-work',entityId:utility,title:'Проверка узла шкафа',description:'',status:'completed',priority:'normal',contractorId:null,
    dueDate:'2026-12-10',plannedAmount:null,actualAmount:0,source:'Учебная работа',version:3,acceptedAt:'2026-12-10',serviceId,
    acceptedReportId:'accepted-report',acceptanceDocumentId:act.id}];
  state.workReports = [{id:'accepted-report',workId:'known-work',entityId:utility,serviceId,status:'accepted',version:3,
    periodFrom:'2026-12-10',periodTo:'2026-12-10',performedAt:'2026-12-10',quantity:1,unit:'шт.',summary:'Проверка',result:'Щит проверен',
    documentIds:[act.id],submittedAt:'2026-12-10',acceptedAt:'2026-12-10',createdAt:'2026-12-10',updatedAt:'2026-12-10',createdBy:'Учебная область',createdByPrincipalId:'owner',createdByOrganizationId:null,rounds:[]}];
  state.documents = [act];
  const opened: string[] = [];
  const {html,clicks} = renderPassport({workspace:state,houseId:utility,initialNodeId:'works.acceptance',
    getDocumentUrl:(value:DocumentRecord)=>'/test-files/'+value.filename,onOpenWork:(id:string)=>opened.push(id)});
  assert.match(html,/Принятые отчёты и акты/);
  assert.match(html,/Щит проверен/);
  assert.match(html,/href="\/test-files\/accepted-act\.pdf"/);
  assert.doesNotMatch(html,/Не заполнено|hp-field-grid/);
  const openWork = clicks.get('Открыть принятый отчёт');
  assert.ok(openWork);
  openWork();
  assert.deepEqual(opened,['known-work']);
});

function trainingPassport() {
  const {state} = fixture();
  const districtId = 'CS28-DISTRICT';
  const verified = (id: string, type: string, name: string, parentId: string | null) => ({
    ...entity(id,type,name,parentId,{
      geo_dataset_kind:'training', syntheticFixtureKey:id, syntheticCreatedAt:'2026-12-08',
      geo_source_id:'synthetic:caspian-v028:'+id,
    }),
    source:'Учебный набор QALA Atlas 0.28. Паспорт.',
  });
  const house = verified(root,'building','Дом Т-1',districtId);
  const account = entity('ACCOUNT-H1-SAVINGS','hop_house_account','Накопительный счёт дома',root,{fundKind:'savings'});
  state.mode = 'demo';
  state.entities = [verified(districtId,'district','Учебный район',null),house,account];
  const meta: WorkspaceMeta = {canWrite:true,storage:'standalone',signedIn:true,userLabel:'Учебный администратор',
    role:'owner',demonstration:true,workspaceId:'ws_acc53cd25d231c295cbdcd7cf4c6a940'};
  return {state,meta};
}

test('verified training passport renders the appendix and produces standalone HTML for download and print', async () => {
  const {state,meta} = trainingPassport();
  const writes: string[] = [];
  const lifecycle: string[] = [];
  const opened: unknown[][] = [];
  let downloadedBlob: Blob | undefined;
  const link = {
    href:'', download:'',
    click:() => { lifecycle.push('download'); },
    remove:() => { lifecycle.push('remove'); },
  };
  const printWindow = {
    opener:{},
    document:{open:() => lifecycle.push('open document'),write:(html:string) => writes.push(html),close:() => lifecycle.push('close document')},
    focus:() => { lifecycle.push('focus'); },
    print:() => { lifecycle.push('print'); },
  };
  const props = {workspace:state,meta,houseId:root,initialNodeId:'savings-account.commitments',
    onOpenModule:(...target:unknown[]) => opened.push(target)};
  const {html,clicks} = renderPassport(props,{
    window:{location:{origin:'https://example.invalid'},open:() => printWindow,setTimeout:(revoke:() => void) => revoke()},
    document:{createElement:() => link,body:{appendChild:() => lifecycle.push('append')}},
    URL:{createObjectURL:(blob:Blob) => { downloadedBlob = blob; return 'blob:appendix'; },
      revokeObjectURL:(url:string) => { assert.equal(url,'blob:appendix'); lifecycle.push('revoke'); }},
  });
  assert.match(html,/aria-label="Учебное приложение к паспорту"/u);
  assert.match(html,/Учебное приложение/u);
  assert.match(html,/Ответственный по сценарию/u);
  assert.doesNotMatch(html,/Требует заполнения/u);
  const download = clicks.get('Скачать HTML');
  const print = clicks.get('Печать приложения');
  const add = clicks.get('Внести операцию');
  assert.ok(download && print && add);
  add();
  assert.deepEqual(opened,[['ledger',root,'savings']]);
  download();
  print();
  assert.deepEqual(lifecycle,['append','download','remove','revoke','open document','close document','focus','print']);
  assert.equal(link.href,'blob:appendix');
  assert.equal(link.download,'uchebnoe-prilozhenie-cs28-h1.html');
  assert.equal(printWindow.opener,null);
  assert.ok(downloadedBlob);
  assert.equal(downloadedBlob.type,'text/html;charset=utf-8');
  const exported = await downloadedBlob.text();
  assert.equal(writes[0],exported);
  assert.match(exported,/<html lang="ru">.*<meta charset="utf-8">/u);
  assert.match(exported,/Учебное приложение к паспорту.*Дом Т-1/u);
  assert.match(exported,/href="https:\/\/example\.invalid\//u);

  const anonymous = renderPassport({...props,meta:{...meta,signedIn:false}}).html;
  assert.doesNotMatch(anonymous,/Учебное приложение|Скачать HTML/u);
  const restricted = renderPassport({...props,meta:{...meta,role:'member',
    permissions:{[root]:{read:['overview'],edit:[],accept:false}},
  }}).html;
  assert.match(restricted,/Просмотр финансов ограничен правами доступа/u);
  assert.doesNotMatch(restricted,/aria-label="Учебное приложение к паспорту"|Внести операцию/u);
  const unavailable = renderPassport({...props,location:{nodeId:'savings-account.commitments',recordId:'missing-native-record',recordTab:'properties'}}).html;
  assert.doesNotMatch(unavailable,/Учебное приложение|Скачать HTML/u);
  assert.match(unavailable,/Требует заполнения/u);

  const committed = renderPassport({...props,workspace:{...state,ledger:[{
    id:'accepted-obligation',entityId:root,fund:'savings',kind:'commitment',amount:12500,date:'2026-12-10',
    title:'Принятый договор на диагностику',source:'Договор',createdAt:'2026-12-10',
    workId:null,commitmentId:null,version:1,voidedAt:null,voidReason:null,
  }]}}).html;
  assert.match(committed,/Принятый договор на диагностику/u);
  assert.doesNotMatch(committed,/aria-label="Учебное приложение к паспорту"/u);
});
