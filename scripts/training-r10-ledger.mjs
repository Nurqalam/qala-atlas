import assert from 'node:assert/strict';

const funds=['current','savings'];
const selectedMonths=['2026-10','2026-11','2026-12'];
const end={'2026-10':'2026-10-31','2026-11':'2026-11-30','2026-12':'2026-12-31'};
const stageMonth=month=>month.replace('-','');
const fields=[
  {key:'settlementNumber',label:'Номер помещения в расчётном реестре',type:'number',section:'finance'},
  {key:'billingAccountRef',label:'Обозначение лицевого счёта',type:'text',section:'finance'},
  {key:'livingRoomsArea',label:'Площадь жилых комнат',type:'number',section:'overview',unit:'м²'},
  {key:'privateAuxiliaryArea',label:'Вспомогательная площадь помещения',type:'number',section:'overview',unit:'м²'},
];
const entryKey=(code,fund,month,kind)=>['CS29','R10','LEDGER',code,fund.toUpperCase(),stageMonth(month),kind.toUpperCase()].join('-');

export function ledgerR10(ctx) {
  const {baseline,finance,area}=ctx;
  for (const field of fields) ctx.field('premise',field);
  for (const proposal of finance.openingMigrationProposal) ctx.opening(proposal);
  for (const house of finance.houses) {
    const root=baseline.entities.find(e=>e.id===house.houseId);
    const code=house.houseId.slice(-2);
    const premises=area.premises.filter(item=>item.houseId===root.id);
    const profile=premises.map((item,index)=>({...item,number:index+1,area:item.premisesArea}));
    const explication=area.houses.find(item=>item.houseId===root.id);
    const override=new Map(explication.paymentOverridesDecember.map(item=>[item.premiseId,item.paidMinor]));
    const addedFloors=new Set();
    for (const item of profile) {
      const entrance='ENTRANCE-'+code+'-'+item.entrance;
      assert.equal(baseline.entities.find(record=>record.id===entrance)?.parentId,root.id);
      const floorId=item.floor===1 ? item.parentFloorId : 'CS29-R10-'+item.parentFloorId;
      if(item.floor>1&&!addedFloors.has(floorId)){
        ctx.create({id:floorId,typeId:'floor',parentId:entrance,name:'Этаж '+item.floor+' · подъезд '+item.entrance,data:{number:item.floor,premises:4},
          description:'Четыре квартиры на этаже по учебной экспликации.'});
        addedFloors.add(floorId);
      }
      const data={settlementNumber:item.number,billingAccountRef:'TEST-'+code+'-'+String(item.number).padStart(3,'0'),
        livingRoomsArea:item.livingRoomsArea,privateAuxiliaryArea:item.auxiliaryArea};
      assert.equal(item.premisesArea,item.livingRoomsArea+item.auxiliaryArea);
      if(item.existing) {
        assert.equal(baseline.entities.find(record=>record.id===item.id)?.data.area,item.premisesArea);
        ctx.patch(item.id,data);
      } else {
        ctx.create({id:item.id,typeId:'premise',parentId:floorId,name:'Квартира '+item.number+' · '+item.premisesArea+' м²',
          data:{...data,area:item.premisesArea,purpose:'Жилое помещение',ownership:'Учебная единица реестра; персональных данных нет.'},
          description:'Учебный лицевой счёт '+data.billingAccountRef+', подъезд '+item.entrance+', этаж '+item.floor+'.'});
      }
    }
    assert.equal(profile.length,house.apartments);
    assert.equal(profile.reduce((sum,row)=>sum+row.area,0),house.assessedResidentialArea);
    assert.deepEqual([...new Set(profile.map(item=>item.area))].sort(),[46,58,70]);
    const cashSourceIds=funds.map(fund=>'CS29-R10-LEDGER-'+code+'-'+fund.toUpperCase()+'-OPENING');
    for (const fund of funds) for (const month of selectedMonths) {
      const cash=house.cashReports[fund].find(report=>report.period===month);
      const rate=fund==='current' ? house.currentRate : house.savingsRate;
      const past=month!=='2026-12';
      const tariffId=past ? 'CS29-R10-TARIFF-'+code+'-'+fund.toUpperCase()+'-HISTORY'
        : baseline.tariffs.find(rate=>rate.entityId===root.id && rate.service===(fund==='current'?'Учебный взнос на содержание':'Учебный взнос на накопления'))?.id;
      assert.ok(tariffId);
      const paymentIds=[];
      const monthIds=[];
      if (past) for (const [kind,amount,day] of [['income',cash.income,'18'],['expense',cash.expenses,'26']]) {
        if(!amount)continue;
        const id=entryKey(code,fund,month,kind);
        ctx.ledger(id,{entityId:root.id,fund,kind,amount,date:month+'-'+day,
          title:kind==='income'?'Учебные взносы · '+month:fund==='current'?'Учебные эксплуатационные платежи · '+month:'Учебный расход на ремонт · '+month,
          workId:null,commitmentId:null,source:'R10 | '+id+' | Вымышленный свод проведённых учебных операций.'});
        if(kind==='income')paymentIds.push(id);
        monthIds.push(id);
        cashSourceIds.push(id);
      }
      if(past) ctx.bank({
        key:'BANK-'+code+'-'+fund.toUpperCase()+'-'+stageMonth(month),
        entityId:root.id,fund,from:month+'-01',to:end[month],opening:cash.openingBalance,closing:cash.closingBalance,entries:monthIds,
      });
      if (!past) paymentIds.push(...baseline.ledger.filter(row=>row.entityId===root.id && row.kind==='income' && !row.voidedAt && row.fund===fund
        && row.date.startsWith(month) && row.source.startsWith('CS31-FIN-')).map(row=>row.id));
      const allocations=profile.map(({id,number,area})=>{
        const gross=area*rate*100;
        let paid=gross;
        if (fund==='current'&&month==='2026-10') paid=gross*90/100;
        if (fund==='current'&&month==='2026-11') paid=gross*105/100;
        if (fund==='current'&&month==='2026-12'&&override.has(id)) paid=override.get(id);
        return [number,paid];
      });
      const paid=allocations.reduce((sum,line)=>sum+line[1],0);
      const expected=fund==='current'&&code==='H3'&&!past ? cash.income-1000 : cash.income;
      assert.equal(paid,expected*100);
      const id='CS29-R10-CHARGE-'+code+'-'+fund.toUpperCase()+'-'+stageMonth(month);
      ctx.create({id,typeId:'hop_charge_period',parentId:root.id,
        name:'Взносы · '+(fund==='current'?'текущий':'накопительный')+' счёт · '+month,
        data:{periodFrom:month+'-01',periodTo:end[month],periodThrough:past?end[month]:'2026-12-10',periodStage:past?'Закрыт':'Открыт',
          chargeMethod:'Взнос',fund:fund==='current'?'Текущий':'Накопительный',allocationQuantity:house.assessedResidentialArea,
          customerLabel:'Все '+house.apartments+' учебных лицевых счетов',paymentRefs:paymentIds.join('\n'),
          tariffId,accountAllocations:JSON.stringify(allocations),
          adjustmentBasis:'Вымышленный учебный взнос за месяц по площади квартиры. Поступления распределены без дублирования денежной записи. Расчёт ОДН отражён отдельно и не начисляется повторно.',
          calculationReference:'R10-FUNDS-'+code+'.pdf'},
        description:'Исходные помещения связаны с подъездом и этажом. Ставка, площадь и поступления образуют отдельный расчёт начислений.'});
      cashSourceIds.push(id);
    }
    ctx.document({key:'FUNDS-'+code,entityId:root.id,title:'Реестр учебных взносов и денежных итогов · '+code,category:'Финансы',linkedRecordIds:cashSourceIds,
      body:['Fictional training statement. No actual payment or account details.',
        code+' | '+house.apartments+' premises | '+house.assessedResidentialArea+' square meters',
        'Current contribution: '+house.currentRate+' KZT / m2 per month; savings: '+house.savingsRate+' KZT / m2.',
        ...funds.flatMap(fund=>house.cashReports[fund].map(row=>row.period+' '+fund+' opening '+row.openingBalance+', receipts '+row.income+', expenses '+row.expenses+', closing '+row.closingBalance+' KZT.')),
        'December is open; aggregate payments have a separate apartment allocation register.',
        'Prior cash statements are practice records, and do not amend the December documents.']});
  }
  for (const code of ['SHOP','OFFICE']) {
    const entityId='CS28-'+code;
    const rows=baseline.ledger.filter(row=>row.entityId===entityId&&row.fund==='current'&&!row.voidedAt&&row.date>='2026-12-01'&&row.date<='2026-12-10');
    const opening=rows.find(row=>row.kind==='opening');
    assert.ok(opening);
    const movements=rows.filter(row=>row.kind==='income'||row.kind==='expense');
    ctx.bank({key:'BANK-'+code+'-CURRENT-20261210',entityId,fund:'current',from:'2026-12-01',to:'2026-12-10',
      opening:opening.amount,closing:opening.amount+movements.reduce((sum,row)=>sum+(row.kind==='income'?row.amount:-row.amount),0),entries:movements.map(row=>row.id)});
  }
}
