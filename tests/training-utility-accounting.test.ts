import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyMutation } from '../lib/domain.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import { accountingReportRows, CHARGE_PERIOD_TYPE, ODN_TYPE } from '../lib/training-utility-accounting.ts';
import type { Entity, Mutation, WorkspaceState } from '../lib/contracts.ts';

const house = 'building-19';
const now = '2027-01-15T08:00:00Z';
const actor = 'Владелец учебного примера';
const provenance = { organizationId:null, principalId:'training-test-owner', isOwner:true };
const apply = (state: WorkspaceState, mutation: Mutation) => applyMutation(state,mutation,actor,now,provenance);

function fixture() {
  const state=createSeedState();
  state.types.push(...structuredClone(houseOperationTypes));
  state.types.find(type=>type.id==='premise')!.fields.push({key:'settlementNumber',label:'Условный номер счёта',section:'finance',type:'number'});
  const root = state.entities.find(entity=>entity.id===house)!;
  root.data.geo_dataset_kind='training';
  root.data.apartments=2;
  root.visibility='staff';
  state.tariffs=[];
  state.ledger=[];
  state.readings=[];
  return state;
}
function addEntity(state: WorkspaceState, id: string, typeId: string, data: Entity['data']) {
  return apply(state,{
    action:'entity.create',provisionedId:id,
    entity:{typeId,parentId:house,name:id,description:'',address:'',status:'active',visibility:'staff',source:'Учебный тест',data:{...data,geo_dataset_kind:'training'}},
  });
}
function addTariff(state: WorkspaceState,id: string, service: string,rate: number,unit: string,from='2026-10-01',to: string|null=null) {
  return apply(state,{action:'tariff.create',provisionedId:id,tariff:{entityId:house,providerId:'org-water',service,rate,unit,validFrom:from,validTo:to,category:'Учебный тест',basis:'Учебный документ'}});
}
function addLedger(state: WorkspaceState,id: string,date: string, amount: number,fund: 'current'|'savings'='current') {
  return apply(state,{action:'ledger.create',provisionedId:id,entry:{entityId:house,fund,kind:'income',amount,date,title:id,workId:null,source:'Учебный тест'}});
}
const monthlyEnd: Record<string,string> = {'10':'31','11':'30','12':'31'};
function bill(state: WorkspaceState, month: string, tariffId: string, payments: number[], fund: 'current'|'savings'='current') {
  const id='CS29-CHARGE-'+month+'-'+fund.toUpperCase();
  const paymentId='CS29-R10-LEDGER-'+month+'-'+fund.toUpperCase();
  const total=payments.reduce((sum,value)=>sum+value,0);
  const first='2026-'+month+'-01', last='2026-'+month+'-'+monthlyEnd[month];
  if (total>0) state=addLedger(state,paymentId,'2026-'+month+'-05',total,fund);
  return addEntity(state,id,CHARGE_PERIOD_TYPE,{
    periodFrom:first,periodTo:last,periodThrough:month==='12' ? '2026-12-10' : last,periodStage:month==='12' ? 'Открыт' : 'Закрыт',
    tariffId,chargeMethod:'Взнос',fund:fund==='current'?'Текущий':'Накопительный',allocationQuantity:58*payments.length,customerLabel:'Учебные лицевые счета',
    paymentRefs:total>0?paymentId:'',accountAllocations:JSON.stringify(payments.map((value,index)=>[index+1,value*100])),
    adjustmentBasis:'Учебный расчёт взносов и распределения платежей',
  });
}
const report = (state: WorkspaceState) => accountingReportRows(state,house,'2026-10-01','2026-12-31');

test('contribution balances carry within each premise and fund, consume prior debt before current charges, and aggregate separately',()=>{
  let state=fixture();
  state=addEntity(state,'CS29-PREMISE-1','premise',{settlementNumber:1,area:58});
  state=addEntity(state,'CS29-PREMISE-2','premise',{settlementNumber:2,area:58});
  const beforeDecember='CS29-R10-TARIFF-CURRENT-OLD', december='CS29-R10-TARIFF-CURRENT-NEW', savings='CS29-R10-TARIFF-SAVINGS';
  state=addTariff(state,beforeDecember,'Учебный взнос на содержание',60,'м² в месяц','2026-10-01','2026-11-30');
  state=addTariff(state,december,'Учебный взнос на содержание',60,'м² в месяц','2026-12-01');
  state=addTariff(state,savings,'Учебный взнос на накопления',25,'м² в месяц');
  state=bill(state,'10',beforeDecember,[3132,3132]);
  state=bill(state,'10',savings,[1500,1450],'savings');
  state=bill(state,'11',beforeDecember,[3654,3654]);
  state=bill(state,'11',savings,[1400,1450],'savings');
  state=bill(state,'12',december,[3480,4154]);
  const [oct,nov,dec]=report(state).filter(row=>row.fund==='Текущий');
  assert.deepEqual([oct,nov,dec].map(row=>[row.calculationStatus,row.charged,row.paid,row.openingDue,row.paidPriorDue,row.due,row.advance]),[
    ['calculated',6960,6264,0,0,696,0],
    ['calculated',6960,7308,696,696,348,0],
    ['calculated',6960,7634,348,348,174,500],
  ]);
  assert.deepEqual([oct,nov,dec].map(row=>[row.units[0].openingDue,row.units[0].due,row.units[0].advance]),[[0,348,0],[348,174,0],[174,174,0]]);
  assert.deepEqual(dec.units.map(row=>[row.id,row.due,row.advance]),[['CS29-PREMISE-1',174,0],['CS29-PREMISE-2',0,500]]);
  const [octSavings,novSavings]=report(state).filter(row=>row.fund==='Накопительный');
  assert.deepEqual([octSavings.advance,novSavings.openingAdvance,novSavings.appliedAdvance,novSavings.advance,novSavings.due],[50,50,50,0,0]);
  assert.equal(state.ledger.length,5);
  const snapshot=structuredClone(state.entities.find(entity=>entity.id===oct.id)!);
  assert.throws(()=>apply(state,{action:'entity.update',id:oct.id,version:snapshot.version,patch:{data:{allocationQuantity:1}}}),/Закрытый расчёт/u);

  state=apply(state,{action:'tariff.update',id:beforeDecember,version:1,patch:{rate:65}});
  const stale=report(state).find(row=>row.id===oct.id)!;
  assert.equal(stale.calculationStatus,'stale');
  assert.match(stale.calculationReason,/сохранённый расчёт/u);
  assert.deepEqual([stale.rate,stale.rateVersion,stale.charged,stale.due,stale.units[0].charged],[60,1,6960,696,3480]);
  state=apply(state,{action:'entity.update',id:oct.id,version:snapshot.version,patch:{description:'Пояснение к сохранённому расчёту'}});
  assert.deepEqual(state.entities.find(entity=>entity.id===oct.id)!.data,snapshot.data);
  assert.equal(report(state).find(row=>row.id===dec.id)!.due,174);

  state=apply(state,{action:'tariff.update',id:december,version:1,patch:{rate:65}});
  const openStale=report(state).find(row=>row.id===dec.id)!;
  assert.deepEqual([openStale.calculationStatus,openStale.charged,openStale.due],['stale',null,null]);
});

function resourceFixture(verification='2027-06-01') {
  let state=fixture();
  state=addEntity(state,'CS29-PREMISE-1','premise',{settlementNumber:1,area:46});
  state=addEntity(state,'CS29-PREMISE-2','premise',{settlementNumber:2,area:70});
  state=addEntity(state,'CS29-METER-WATER','meter',{resource:'Вода',unit:'м³'});
  state=addEntity(state,'CS29-POINT-WATER','hop_meter_point',{
    meterReference:'CS29-METER-WATER',resource:'Вода',coefficient:1,verificationDate:'2026-01-01',nextVerification:verification,
  });
  for (const [suffix,date,value] of [['START','2026-12-01',500],['END','2026-12-10',600]] as const) {
    state=apply(state,{action:'reading.create',provisionedId:'CS29-READING-'+suffix,reading:{meterId:'CS29-METER-WATER',date,value,source:'Два граничных показания'}});
  }
  state=addTariff(state,'CS29-R10-TARIFF-WATER','Водоснабжение · учебный дом',120,'м³');
  state=addTariff(state,'CS29-R10-TARIFF-GAS','Газоснабжение · учебный дом',120,'м³');
  state=addTariff(state,'CS29-R10-TARIFF-SEWER','Водоотведение · учебный дом',100,'м³');
  return state;
}
const odn: Entity['data'] = {
  resource:'Водоснабжение',periodFrom:'2026-12-01',periodTo:'2026-12-31',periodThrough:'2026-12-09',periodStage:'Открыт',
  allocationBasis:'Учебный расчёт по площади',meterId:'CS29-METER-WATER',readingStartId:'CS29-READING-START',readingEndId:'CS29-READING-END',tariffId:'CS29-R10-TARIFF-WATER',
  meteredCalculation:true,residentialVolume:90,commercialVolume:0,directCommonVolume:5,residentialArea:116,commercialArea:0,
};
function attachProof(state: WorkspaceState, id: string) {
  state.documents.push({id:'test-document-'+id,entityId:house,title:'Учебное основание расхода',category:'Расчёт',filename:'report.pdf',mime:'application/pdf',
    uploadedAt:now,validUntil:null,visibility:'staff',source:'Учебный тест',fileKey:'test-original/'+id,size:1024,version:1,demo:false,linkedRecordIds:[id]});
}

test('unexplained difference stays blocked, independently confirmed volume can be priced only with matching resource and evidence',()=>{
  let state=resourceFixture();
  assert.throws(()=>addEntity(state,'CS29-INVALID-ODN',ODN_TYPE,odn),/неподтверждённая разница 5 м³/u);
  state=addEntity(state,'CS29-DRAFT-ODN',ODN_TYPE,{...odn,meteredCalculation:false});
  const [blocked]=report(state);
  assert.deepEqual([blocked.calculationStatus,blocked.charged,blocked.directCommonVolume,blocked.unexplainedVolume],['blocked',null,5,5]);

  assert.throws(()=>addEntity(state,'CS29-MISMATCH-ODN',ODN_TYPE,{...odn,resource:'Газ',tariffId:'CS29-R10-TARIFF-GAS'}),/одному ресурсу/u);
  assert.throws(()=>addEntity(state,'CS29-MISMATCH-ODN',ODN_TYPE,{...odn,resource:'Электроэнергия'}),/предмет ставки/u);
  assert.throws(()=>addEntity(state,'CS29-UNSUPPORTED-ODN',ODN_TYPE,{...odn,technicalCommonVolume:5}),/обоснование технического/u);
  state=addEntity(state,'CS29-CALCULATED-ODN',ODN_TYPE,{...odn,technicalCommonVolume:5,technicalUse:'Раздельный журнал технического объёма',calculationReference:'Подтверждение технического журнала'});
  assert.equal(report(state).find(row=>row.id==='CS29-CALCULATED-ODN')!.calculationStatus,'diagnostic');
  attachProof(state,'CS29-CALCULATED-ODN');
  const confirmed=report(state).find(row=>row.id==='CS29-CALCULATED-ODN')!;
  assert.deepEqual([confirmed.calculationStatus,confirmed.volume,confirmed.charged,confirmed.directCommonVolume,confirmed.technicalCommonVolume],['calculated',10,1200,5,5]);

  const sewer={...odn,resource:'Водоотведение',tariffId:'CS29-R10-TARIFF-SEWER',derivedSewer:true,nonDischargedWaterVolume:5};
  assert.throws(()=>addEntity(state,'CS29-CALCULATED-SEWER',ODN_TYPE,sewer),/документ об исключённом/u);
  state=addEntity(state,'CS29-CALCULATED-SEWER',ODN_TYPE,{...sewer,calculationReference:'Учебный баланс воды и стоков'});
  attachProof(state,'CS29-CALCULATED-SEWER');
  const derived=report(state).find(row=>row.id==='CS29-CALCULATED-SEWER')!;
  assert.deepEqual([derived.calculationStatus,derived.wholeHouseVolume,derived.volume,derived.nonDischargedWaterVolume,derived.charged],['calculated',95,5,5,500]);
});

test('historical partial ODN is visible and a new overdue meter draft has a concrete blocking reason',()=>{
  let state=resourceFixture('2026-12-07');
  state=addEntity(state,'CS29-HISTORICAL-ODN',ODN_TYPE,{
    resource:'Вода',periodFrom:'2026-11-08',periodTo:'2026-12-08',mainMeterRef:'CS29-METER-WATER',reviewStatus:'Архивная запись без начисления.',
  });
  state=addEntity(state,'CS29-EXPIRED-ODN',ODN_TYPE,{...odn,meteredCalculation:false});
  const [legacy,draft]=accountingReportRows(state,house,'2026-12-01','2026-12-31');
  assert.deepEqual([legacy.id,legacy.calculationStatus,legacy.charged],['CS29-HISTORICAL-ODN','diagnostic',null]);
  assert.match(legacy.calculationReason,/Архивная/u);
  assert.deepEqual([draft.id,draft.calculationStatus,draft.charged],['CS29-EXPIRED-ODN','blocked',null]);
  assert.match(draft.calculationReason,/2026-12-07.*2026-12-10/u);
  assert.throws(()=>addEntity(state,'CS29-EXPIRED-CALCULATED',ODN_TYPE,odn),/Поверка/u);
});

test('residential accounting rejects an incomplete or duplicate register and the wrong aggregate area',()=>{
  const valid = {...odn,residentialVolume:95};
  let state=resourceFixture();
  const premise=state.entities.find(entity=>entity.id==='CS29-PREMISE-2')!;
  assert.throws(()=>addEntity(state,'CS29-AREA-ODN',ODN_TYPE,{...valid,residentialArea:115}),/отличается от суммы площадей/u);
  state=apply(state,{action:'entity.update',id:premise.id,version:premise.version,patch:{data:{settlementNumber:1}}});
  assert.throws(()=>addEntity(state,'CS29-DUPLICATE-ODN',ODN_TYPE,valid),/уникальный положительный/u);
  state=apply(state,{action:'entity.update',id:premise.id,version:premise.version+1,patch:{status:'archived'}});
  assert.throws(()=>addEntity(state,'CS29-INCOMPLETE-ODN',ODN_TYPE,valid),/доступно 1 жилых помещений из 2/u);
});

test('ODN validates residential and commercial areas against the eligible register and the typed explication, including zeros',()=>{
  let state=resourceFixture();
  const root=state.entities.find(entity=>entity.id===house)!;
  for (const key of ['areaResidentialPremises','areaPrivateCommercialPremises','areaOdnDenominator']) {
    state.types.find(type=>type.id===root.typeId)!.fields.push({key,label:key,type:'number',section:'overview',unit:'м²'});
  }
  const updateArea = (areaPrivateCommercialPremises: number, areaOdnDenominator: number, current: WorkspaceState) => apply(current,{
    action:'entity.update',id:house,version:current.entities.find(entity=>entity.id===house)!.version,
    patch:{data:{areaResidentialPremises:116,areaPrivateCommercialPremises,areaOdnDenominator}},
  });
  state=updateArea(0,116,state);
  const valid={...odn,residentialVolume:95};
  assert.throws(()=>addEntity(state,'CS29-FAKE-AREA-ODN',ODN_TYPE,{...valid,residentialArea:0,commercialArea:1}),/суммы площадей жилых/u);
  assert.throws(()=>addEntity(state,'CS29-FAKE-AREA-ODN',ODN_TYPE,{...valid,commercialArea:99999}),/суммы площадей нежилых/u);
  state=addEntity(state,'CS29-COMMON-AREA','premise',{purpose:'Место общего пользования',area:150});
  state=addEntity(state,'CS29-PRIVATE-SHOP','premise',{purpose:'Нежилое помещение',area:20});
  assert.throws(()=>addEntity(state,'CS29-FAKE-AREA-ODN',ODN_TYPE,valid),/суммы площадей нежилых/u);
  assert.throws(()=>addEntity(state,'CS29-FAKE-AREA-ODN',ODN_TYPE,{...valid,commercialArea:20}),/Нежилая площадь не совпадает с экспликацией/u);
  state=updateArea(20,116,state);
  assert.throws(()=>addEntity(state,'CS29-FAKE-AREA-ODN',ODN_TYPE,{...valid,commercialArea:20}),/Общая расчётная площадь ОДН не совпадает/u);
  state=updateArea(20,136,state);
  state=addEntity(state,'CS29-MIXED-AREA-ODN',ODN_TYPE,{...valid,commercialArea:20});
  const [calculated]=report(state);
  assert.deepEqual([calculated.calculationStatus,calculated.charged,calculated.residentialCharge,calculated.commercialCharge],['calculated',600,511.76,88.24]);
});

test('monthly ODN rolls adjacent tariff segments and rounds the weighted unit shares once for the whole month',()=>{
  let state=resourceFixture();
  state=apply(state,{action:'reading.create',provisionedId:'CS29-READING-MIDDLE',reading:{meterId:'CS29-METER-WATER',date:'2026-12-05',value:550,source:'Граница новой ставки'}});
  state=apply(state,{action:'tariff.update',id:'CS29-R10-TARIFF-WATER',version:1,patch:{validTo:'2026-12-04'}});
  state=addTariff(state,'CS29-R10-TARIFF-DEC-WATER','Водоснабжение · учебный дом',121,'м³','2026-12-05');
  const split={...odn,residentialVolume:45};
  state=addEntity(state,'CS29-EARLY-ODN',ODN_TYPE,{
    ...split,readingEndId:'CS29-READING-MIDDLE',periodTo:'2026-12-04',periodThrough:'2026-12-04',periodStage:'Закрыт',
  });
  state=addEntity(state,'CS29-LATE-ODN',ODN_TYPE,{
    ...split,tariffId:'CS29-R10-TARIFF-DEC-WATER',readingStartId:'CS29-READING-MIDDLE',periodFrom:'2026-12-05',
  });
  const [early,late]=report(state);
  assert.deepEqual([early.charged,late.charged,late.commonAllocationMonth,late.commonAllocationStatus,late.commonAllocationCharge],[600,605,'2026-12','calculated',1205]);
  assert.deepEqual(early.commonUnits,[]);
  assert.deepEqual(late.commonUnits.map(unit=>[unit.id,unit.area,unit.allocated]),[
    ['CS29-PREMISE-1',46,477.84],['CS29-PREMISE-2',70,727.16],
  ]);
});

