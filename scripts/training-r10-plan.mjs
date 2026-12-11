import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { applyR10Batch, assertR10Target, R10_WORKSPACE, R10_BATCH_LIMIT } from '../lib/training-r10-batch.ts';
import { installHouseOperationsSchema } from '../lib/house-operations-schema.ts';
import { HOUSE_OPERATIONS_CATALOG_VERSION } from '../lib/house-operations-catalog.ts';
import { engineeringR10 } from './training-r10-engineering.mjs';
import { networkLeavesR10 } from './training-r10-network-leaves.mjs';
import { passportsR10 } from './training-r10-passports.mjs';
import { financeR10 } from './training-r10-finance.mjs';
import { ledgerR10 } from './training-r10-ledger.mjs';
import { workflowsR10 } from './training-r10-workflows.mjs';
import { acceptedServicesR10 } from './training-r10-accepted-services.mjs';
import { finalCoverageR10 } from './training-r10-final-coverage.mjs';

export const baselineHash='834723a0fbf40de4c6915382a2fda7bea184d7004d7a85e8c536284a107eff46';
export const financeHash='dccb0f34be62d00d6e0881d931586fa278043c940ee540b3e71fa0526dbc44fd';
export const seedDate='2026-12-10';
const fixedTime=seedDate+'T07:00:00.000Z';
const approvalLabel='R10 · Перенос учебного входящего остатка к 01.10.2026. Остаток на 01.12.2026 и декабрьские проводки сохранены.';
const source='QALA R10 · Синтетическое наполнение 2026-12-10. Данные вымышлены.';
export const workspaceId=R10_WORKSPACE;
const intendedRoots=['CS28-H1','CS28-H2','CS28-H3','CS28-H4','CS28-SHOP','CS28-OFFICE','CS28-UTILITY'];
export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

export function canonical(value) {
  return Array.isArray(value) ? value.map(canonical) : value && typeof value==='object'
    ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])) : value;
}
const semanticMatch=(value,wanted)=>value && Object.entries(wanted).every(([key,item])=>isDeepStrictEqual(value[key],item));
const evidenceBackfillIds=new Set([
  'CS29-R10-REPORT-H2-YARD',
  ...['H1','H3','H4','SHOP','OFFICE','UTILITY'].map(key=>'CS29-R10-REPORT-'+key+'-SERVICE'),
  ...['H1','H2','H3','H4','SHOP','OFFICE','UTILITY'].map(key=>'CS29-R10-ENG-'+key+'-EQUIPMENT-PLAN'),
]);
/** The preceding R10 source omitted two registered evidence fields on these
 * exact records. Retained copies may add them only to blank fields after all
 * original declared data and metadata have matched the unchanged blueprint. */
function additiveEvidencePatch(actual,item) {
  const data=item.input.data;
  if (!evidenceBackfillIds.has(item.id) || !['hop_service_report','hop_maintenance_plan'].includes(actual.typeId)
    || !data || !data.documentRefs || data.evidenceDate!==seedDate) throw Error('Закреплённая запись была изменена.');
  const original=Object.fromEntries(Object.entries(data).filter(([key])=>!['documentRefs','evidenceDate'].includes(key)));
  if (!semanticMatch(actual.data,original)) throw Error('Исходные поля R10 изменены; дополнение основания остановлено.');
  const fields={},before={};
  for(const key of ['documentRefs','evidenceDate']) {
    if(isDeepStrictEqual(actual.data[key],data[key])) continue;
    if(actual.data[key]!==undefined && actual.data[key]!==null && actual.data[key]!=='') throw Error('Пользователь изменил поле '+key+'; запись сохранена.');
    fields[key]=data[key];before[key]=actual.data[key]??null;
  }
  assert.ok(Object.keys(fields).length,'Evidence addition must contain a missing value');
  return {body:{action:'entity.update',id:actual.id,version:actual.version,patch:{data:fields}},before,after:fields};
}
const norm=value=>String(value??'').trim().replace(/\s+/g,' ').toLocaleLowerCase('ru');
function indexBy(values,key){
  const map=new Map();
  for(const item of values){const id=item[key];if(map.has(id))throw Error('Duplicate '+key+': '+id);map.set(id,item);}
  return map;
}

export async function collectR10(baseline,finance,area) {
  const staged={fields:[], commands:[],links:[],documents:[],banks:[],workflows:[]};
  const registered=new Set();
  const ctx={baseline,finance,area,
    field:(typeId,field)=>staged.fields.push({typeId,field}),
    patch:(id,fields)=>staged.commands.push({kind:'patch',id,fields}),
    create:({id,parentId,typeId,name,data,description='',status='active',visibility='staff'})=>{
      assert.match(id,/^CS29-R10-[A-Z0-9]+(?:-[A-Z0-9]+)*$/);
      assert.ok(!registered.has(id),'Duplicate planned id: '+id);
      registered.add(id);
      staged.commands.push({kind:'entity',id,input:{parentId,typeId,name,description,status,visibility,data:{
        ...data,geo_dataset_kind:'training',syntheticFixtureKey:id,syntheticCreatedAt:seedDate,
      },address:'',source}});
    },
    link:({id,fromId,toId,type,label})=>staged.links.push({kind:'relation',id,input:{fromId,toId,type,label,source,validFrom:seedDate}}),
    tariff:(id,input)=>staged.commands.push({kind:'tariff',id,input}),
    reading:(id,input)=>staged.commands.push({kind:'reading',id,input}),
    opening:proposal=>staged.commands.push({kind:'opening',id:proposal.oldOpeningBeforeImage.id,proposal}),
    ledger:(id,input)=>staged.commands.push({kind:'ledger',id,input}),
    bank:spec=>staged.banks.push(spec),
    document:spec=>staged.documents.push(spec),
    workflow:spec=>staged.workflows.push(spec),
  };
  // A newly opened metered or accrual record must find its own rates and journal rows at creation.
  await passportsR10(ctx);
  await engineeringR10(ctx);
  await networkLeavesR10(ctx);
  await financeR10(ctx);
  await ledgerR10(ctx);
  await workflowsR10(ctx);
  await acceptedServicesR10(ctx);
  finalCoverageR10(ctx);
  return staged;
}

const collectionFor={entity:'entities',relation:'relations',tariff:'tariffs',reading:'readings',ledger:'ledger'};
const keyFor={entity:'entity',relation:'relation',tariff:'tariff',reading:'reading',ledger:'entry'};
function occupying(state, kind, input) {
  if(kind==='entity') return state.entities.find(item=>item.parentId===input.parentId && item.typeId===input.typeId &&
    (norm(item.name)===norm(input.name) || input.typeId==='floor'&&item.data.number===input.data.number ||
      input.typeId==='premise'&&item.data.settlementNumber===input.data.settlementNumber));
  if(kind==='relation') return state.relations.find(item=>item.fromId===input.fromId&&item.toId===input.toId&&item.type===input.type);
  if(kind==='reading') return state.readings?.find(item=>item.meterId===input.meterId&&item.date===input.date&&!item.voidedAt);
  if(kind==='tariff') return state.tariffs.find(item=>item.entityId===input.entityId&&item.providerId===input.providerId&&norm(item.service)===norm(input.service)&&
    norm(item.category)===norm(input.category)&&item.validFrom<=(input.validTo??'9999-12-31')&&input.validFrom<=(item.validTo??'9999-12-31'));
  return state.ledger.find(item=>item.source===input.source&&!item.voidedAt);
}

function entityPatch(state, pinned, item) {
  const actual=state.entities.find(record=>record.id===item.id), old=pinned.get(item.id);
  if (!old || !actual || actual.typeId!==old.typeId || actual.parentId!==old.parentId ||
    actual.data.geo_dataset_kind!=='training' || actual.visibility==='public' || actual.status==='archived') throw Error('Объект отсутствует или изменил область.');
  const patch={},before={};
  for(const [key,value] of Object.entries(item.fields)) {
    if(isDeepStrictEqual(actual.data[key],value)) continue;
    if(!isDeepStrictEqual(actual.data[key],old.data[key])) throw Error('Пользователь изменил поле '+key+'; запись сохранена.');
    patch[key]=value;before[key]=actual.data[key]??null;
  }
  return Object.keys(patch).length ? {body:{action:'entity.update',id:item.id,version:actual.version,patch:{data:patch}},before,after:patch} : null;
}

function validateOpening(state, item) {
  const {proposal}=item;
  const before=proposal.oldOpeningBeforeImage;
  const id='CS29-R10-LEDGER-'+proposal.houseId.slice(-2)+'-'+proposal.fund.toUpperCase()+'-OPENING';
  const after={entityId:before.entityId,fund:before.fund,kind:'opening',amount:proposal.newOpeningAmountMinor/100,date:proposal.newOpeningDate,
    title:'Учебный входящий остаток на 01.10.2026',workId:null,commitmentId:null,source:approvalLabel+' '+id};
  const old=state.ledger.find(row=>row.id===before.id);
  if (!old) throw Error('Нет закреплённой декабрьской записи.');
  const existing=state.ledger.find(row=>row.id===id);
  if (existing && !semanticMatch(existing,after)) throw Error('Новый учебный остаток уже изменён.');
  if(old.voidedAt) {
    if(old.voidReason!==approvalLabel || old.version!==(before.version??1)+1 || !existing || existing.voidedAt) throw Error('Ранее закрытый остаток не соответствует согласованной миграции.');
    if(!semanticMatch({...old,voidedAt:null,voidReason:null,version:before.version},before))throw Error('Исходная запись изменена.');
    return [];
  }
  if(existing || !semanticMatch(old,before)) throw Error('Декабрьский входящий остаток отличается от проверенного before-image.');
  return [
    {body:{action:'ledger.void',id:before.id,version:before.version??1,reason:approvalLabel},before,after:{voidReason:approvalLabel},opening:true},
    {body:{action:'ledger.create',provisionedId:id,entry:after},before:null,after,opening:true},
  ];
}

export async function planR10(live,baseline,finance,area,{verifySnapshot=false}={}) {
  const expected={actor:'R10 · Проверка учебного плана',isOwner:true,workspaceId:R10_WORKSPACE,principalId:'local-synthetic-calculation-check'};
  assertR10Target(live,expected);
  for(const id of intendedRoots){
    const original=baseline.entities.find(item=>item.id===id), actual=live.entities.find(item=>item.id===id);
    assert.ok(original&&actual&&original.typeId===actual.typeId&&original.parentId===actual.parentId&&actual.data.syntheticFixtureKey===id
      &&actual.data.geo_dataset_kind==='training'&&actual.visibility!=='public'&&actual.status!=='archived',id+' is not the pinned training root');
  }
  const specs=await collectR10(baseline,finance,area);
  const pinned=indexBy(baseline.entities,'id');
  const conflicts=[],steps=[];
  const schemaInput={catalogVersion:HOUSE_OPERATIONS_CATALOG_VERSION,expectedRevision:live.revision};
  const schema=installHouseOperationsSchema(live,schemaInput,expected,fixedTime);
  let state=schema.state;
  const simulate=(records,cause)=>{
    try{
      const next=applyR10Batch(state,expected,{action:'training.r10.batch',expectedRevision:state.revision,commands:records.map(r=>r.body),...(records.some(r=>r.opening)?{openingReview:true}:{})},fixedTime);
      for(const row of records) steps.push({...row,cause});
      state=next;
    }catch(error){conflicts.push({kind:cause.kind,id:cause.id??cause.typeId,message:error.message});}
  };
  const fieldKeys=new Set();
  for(const spec of specs.fields){
    const tag=spec.typeId+':'+spec.field.key;
    if(fieldKeys.has(tag)) continue;
    fieldKeys.add(tag);
    const type=state.types.find(row=>row.id===spec.typeId);
    if (!type) {conflicts.push({kind:'field',id:tag,message:'Тип отсутствует.'});continue;}
    const old=type.fields.find(row=>row.key===spec.field.key);
    if(old){if(!isDeepStrictEqual(canonical(old),canonical(spec.field)))conflicts.push({kind:'field',id:tag,message:'Поле зарегистрировано с другой схемой.'});continue;}
    simulate([{body:{action:'type.field.add',typeId:spec.typeId,version:type.version,field:spec.field},before:null,after:spec.field}],{kind:'field',id:tag});
  }
  const isCalculation=item=>item.kind==='entity'&&['hop_charge_period','hop_common_resource_period'].includes(item.input.typeId);
  for(const item of [...specs.commands.filter(item=>!isCalculation(item)),...specs.commands.filter(isCalculation),...specs.links]){
    try{
      if(item.kind==='patch'){
        const step=entityPatch(state,pinned,item);if(step)simulate([step],{kind:'patch',id:item.id});continue;
      }
      if(item.kind==='opening'){
        const step=validateOpening(state,item);if(step.length)simulate(step,{kind:'opening',id:item.id});continue;
      }
      const records=state[collectionFor[item.kind]]??[];
      const existing=records.find(row=>row.id===item.id);
      if(existing){
        const {data,...metadata}=item.input;
        if (!semanticMatch(existing,metadata) || existing.voidedAt) throw Error('Закреплённая запись была изменена.');
        if(data&&!semanticMatch(existing.data,data))simulate([additiveEvidencePatch(existing,item)],{kind:'evidence',id:item.id});
        continue;
      }
      const duplicate=occupying(state,item.kind,item.input);
      if(duplicate) throw Error('Содержательно пересекается с существующей записью '+duplicate.id+'.');
      const action=item.kind+'.create';
      simulate([{body:{action,provisionedId:item.id,[keyFor[item.kind]]:item.input},before:null,after:item.input}],{kind:item.kind,id:item.id});
    }catch(error){conflicts.push({kind:item.kind,id:item.id,message:error.message});}
  }
  const knownDocuments=indexBy(specs.documents,'key');
  const preparedRecords=new Set([
    ...state.entities,...state.tariffs,...state.ledger,...state.documents,...state.works,...(state.readings??[]),
    ...(state.workReports??[]),...(state.governanceMeetings??[]),...(state.publications??[]),...(state.bankStatements??[]),
  ].map(item=>item.id));
  for(const spec of knownDocuments.values()){
    if (!Array.isArray(spec.body)||!spec.body.length || !/^[A-Z0-9-]+$/.test(spec.key) || !preparedRecords.has(spec.entityId)||
      spec.linkedRecordIds?.length>50 || spec.linkedRecordIds?.some(id=>!preparedRecords.has(id))) {
      conflicts.push({kind:'document',id:spec.key,message:'Некорректная принадлежность, оригинал или связь.'});
    }
  }
  const summary=Object.fromEntries([...new Set(steps.map(step=>step.cause.kind))].map(kind=>[
    kind,steps.filter(step=>step.cause.kind===kind).length,
  ]));
  let offset=schema.installed?1:0;
  const batches=[];
  for(let i=0;i<steps.length;){
    let n=Math.min(R10_BATCH_LIMIT,steps.length-i);
    if(steps[i+n-1]?.opening&&steps[i+n-1].body.action==='ledger.void')n--;
    const batch=steps.slice(i,i+n);
    batches.push({action:'training.r10.batch',expectedRevision:live.revision+offset,commands:batch.map(r=>r.body),...(batch.some(r=>r.opening)?{openingReview:true}:{} )});
    offset+=1;i+=batch.length;
  }
  return {status:conflicts.length?'CONFLICT':schema.installed||steps.length?'READY':'DATA_NO_OP',workspaceId:R10_WORKSPACE,seedDate,
    baseRevision:live.revision,plannedDataRevision:live.revision+offset,summary,conflicts,
    schema:schema.installed?schemaInput:null,changes:steps,batches:conflicts.length?[]:batches,specs,
    ...(verifySnapshot?{simulatedState:state}:{})};
}

export function guardedWorkflowPatch(state,baseline,id,fields) {
  return entityPatch(state,indexBy(baseline.entities,'id'),{id,fields})?.body??null;
}
