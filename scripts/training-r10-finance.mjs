const day = '2026-12-10';
const resources = {
  water: { title: 'Водоснабжение', unit: 'м³', provider: 'Учебный оператор водоснабжения' },
  sewer: { title: 'Водоотведение', unit: 'м³', provider: 'Учебный оператор водоотведения' },
  electric: { title: 'Электроснабжение', unit: 'кВт·ч', provider: 'Учебный поставщик электроэнергии' },
  heating: { title: 'Теплоснабжение', unit: 'Гкал', provider: 'Учебный поставщик тепла' },
  gas: { title: 'Газоснабжение', unit: 'м³', provider: 'Учебный поставщик газа' },
};
const previousDay = date => new Date(Date.parse(date + 'T00:00:00Z') - 86_400_000).toISOString().slice(0,10);
const dateKey = date => date.replaceAll('-','');
const siteKey = id => id.replace('CS28-','');
const title = (resource, isCommercial) => resources[resource].title + (isCommercial ? ' · собственный объект' : ' · учебный дом');
const category = isCommercial => isCommercial ? 'Учебное нежилое потребление' : 'Учебное общедомовое потребление';
const basis = 'Вымышленная учебная ставка R10. Действует только в сценарии Каспия; не основание для реальной оплаты.';
const financeKey = (id, resource) => id + '|' + resource;
const journalKey = (id, date) => id + '|' + date;
const scaled = (value) => Math.round(value * 1_000_000);
const decimal = (value) => value / 1_000_000;

function requirePlan(condition, message) {
  if (!condition) throw new Error('R10 finance: ' + message);
}

/** Split once across tariff segments without losing any volume to rounding. */
function splitVolume(volume, segments) {
  const units = scaled(volume);
  const total = segments.reduce((sum, segment) => sum + scaled(segment.volume), 0);
  requirePlan(Number.isSafeInteger(units) && units >= 0 && Number.isSafeInteger(total) && total >= 0,'invalid volume precision');
  if (total === 0) {
    requirePlan(units === 0,'all rate segments are empty but an allocated component is nonzero');
    return segments.map(()=>0);
  }
  const denominator = BigInt(total);
  const portions = segments.map((segment,index)=>{
    const numerator = BigInt(units) * BigInt(scaled(segment.volume));
    return { index, floor: Number(numerator / denominator), remainder: numerator % denominator };
  });
  let left = units - portions.reduce((sum, fraction)=>sum + fraction.floor,0);
  portions.sort((left,right)=>left.remainder === right.remainder ? left.index-right.index : left.remainder>right.remainder ? -1 : 1);
  for (const fraction of portions) {
    if (left === 0) break;
    fraction.floor++;
    left--;
  }
  requirePlan(left === 0,'allocation remainder');
  return portions.sort((left,right)=>left.index-right.index).map(fraction=>decimal(fraction.floor));
}

export function financeR10(ctx) {
  const { baseline,finance } = ctx;
  requirePlan(finance?.baselineRevision === 1738 && finance.asOf === day,'approved scenario does not match the fixed revision/date');
  requirePlan(finance.boundaryReadingProposal.length === 17 && finance.expectedResourcePeriods.length === 69,'approved scenario is incomplete');
  const houseIds = new Set(finance.houses.map(house=>house.houseId));
  const entities = new Map(baseline.entities.map(entity=>[entity.id,entity]));
  const providerNames = new Map(baseline.entities.filter(entity=>entity.typeId==='organization').map(entity=>[entity.id,entity.name]));
  const readings = new Map();
  const tariffs = new Map();
  const rateDocuments = new Map();
  const periodDocuments = new Map();
  const meterProposal = new Map(finance.boundaryReadingProposal.map(row=>[row.meterId,row]));
  const rateBands = finance.rates.effectiveBands;

  for (const proposal of finance.boundaryReadingProposal) {
    const meter = entities.get(proposal.meterId);
    requirePlan(meter?.typeId === 'meter' && meter.parentId === proposal.entityId && meter.data.geo_dataset_kind === 'training'
      && meter.data.unit === proposal.unit,'meter identity, scope or unit disagrees: ' + proposal.meterId);
    const point = baseline.entities.filter(entity=>entity.typeId==='hop_meter_point' && entity.parentId===proposal.entityId
      && entity.data.meterReference===meter.id);
    requirePlan(point.length === 1 && point[0].data.coefficient === proposal.coefficient,'meter boundary disagrees: ' + meter.id);
    for (const [date,value] of Object.entries(proposal.existingReadingsPreserved)) {
      const prior = baseline.readings.filter(row=>row.meterId===meter.id && !row.voidedAt && row.date===date);
      requirePlan(prior.length === 1 && prior[0].value === value && prior[0].entityId === meter.id,'original journal value disagrees: ' + meter.id + ' ' + date);
      readings.set(journalKey(meter.id,date),{id:prior[0].id,value});
    }
    for (const [date,value] of Object.entries(proposal.proposedAdditionalReadings)) {
      const id = 'CS29-R10-READING-' + meter.id + '-' + dateKey(date);
      const overdue = point[0].data.nextVerification < date;
      const source = overdue
        ? 'Учебное граничное показание R10. Дата позже окончания поверки; черновые исторические данные, не основание для начисления.'
        : 'Вымышленное граничное показание R10 на 00:00. Учебный журнал; не результат реального измерения.';
      ctx.reading(id,{meterId:meter.id,date,value,source});
      readings.set(journalKey(meter.id,date),{id,value});
    }
  }

  for (const [kind,meta] of Object.entries(resources)) {
    const id = 'CS29-R10-SUPPLIER-' + kind.toUpperCase();
    providerNames.set(id,meta.provider);
    ctx.create({
      id,parentId:'CS28-DISTRICT',typeId:'organization',name:meta.provider,description:'Вымышленный поставщик только для связанного учебного реестра.',
      data:{role:meta.title,contact:kind+'@training-utilities.invalid',hours:'Учебное окно 09:00–17:00 по времени Актау.',authority:'Учебные условия R10, без действительных полномочий или договора.'},
    });
  }

  function addTerms(entityId, key, tariff, kind, existingId, extra = {}) {
    const id = existingId || 'CS29-R10-TERMS-' + siteKey(entityId) + '-' + key;
    const plannedDocument = 'R10-RATES-' + siteKey(entityId);
    const data = {
      chargeKind:kind,provider:providerNames.get(tariff.providerId),service:tariff.service,consumerCategory:tariff.category,
      appliesTo:entityId+' · '+(houseIds.has(entityId)?'общая граница собственного дома':'отдельное нежилое здание'),
      rate:tariff.rate,rateUnit:'₸/'+tariff.unit,vatTreatment:'Условная ставка целиком включена в расчёт примера; НДС отдельно не моделируется.',
      validFrom:tariff.validFrom,validTo:tariff.validTo,approvalBody:'Вымышленный учебный расчёт и условия R10, без юридического утверждения.',
      approvalNumber:plannedDocument+' · '+key,tariffEstimateReference:plannedDocument,
      existingTariffReference:tariff.id,conflictingSources:'Сверено с учебным реестром. Даты предыдущей редакции не пересекаются.',
      ...extra,
    };
    requirePlan(!!data.provider,'unknown provider reference: '+tariff.providerId);
    if (existingId) ctx.patch(existingId,data);
    else ctx.create({id,parentId:entityId,typeId:'hop_supplier_terms',name:tariff.service+' · '+tariff.validFrom,description:'Учебное основание ставки со ссылкой на действующую строку реестра.',data});
    const list = rateDocuments.get(entityId) ?? [];
    list.push({id,tariff});
    rateDocuments.set(entityId,list);
  }

  const scopedKinds = new Map(finance.expectedResourcePeriods.map(row=>[financeKey(row.entityId,row.resource),row]));
  for (const row of scopedKinds.values()) {
    const key = financeKey(row.entityId,row.resource);
    const commercial = !houseIds.has(row.entityId);
    const rates = (commercial ? finance.rates.commercial : finance.rates.houses)[row.resource];
    requirePlan(rates?.length === rateBands.length,'rate bands missing: '+key);
    const {unit} = resources[row.resource];
    const staged = rateBands.map((band,index)=>{
      if (row.entityId==='CS28-H3' && row.resource==='heating' && index===1) {
        const prior=baseline.tariffs.filter(tariff=>tariff.entityId===row.entityId && tariff.service==='Учебное тепло' && tariff.validFrom===band.from && tariff.rate===rates[index] && tariff.unit===unit);
        requirePlan(prior.length===1,'existing H3 heat tariff must be retained');
        addTerms(row.entityId,'HEAT-NEW',prior[0],'Коммунальный тариф','TARIFF-H3-HEAT',{
          approvalBody:'Исходный учебный документ D-H3-HEAT-TERMS.pdf и сверка R10. Основание нормативно не утверждено.',
          conflictingSources:'В реестре сохранены прежний ID и получатель ОСИ Т-3. По декабрьскому периоду действует блок поверки прибора.',
        });
        return prior[0];
      }
      const suffix = row.resource.toUpperCase()+'-'+(index===0?'OLD':'NEW');
      const id = 'CS29-R10-TARIFF-' + siteKey(row.entityId) + '-' + suffix;
      const tariff = {
        entityId:row.entityId,providerId:'CS29-R10-SUPPLIER-'+row.resource.toUpperCase(),
        service:title(row.resource,commercial),unit,rate:rates[index],category:category(commercial),
        validFrom:band.from,validTo:band.through,basis,
      };
      ctx.tariff(id,tariff);
      addTerms(row.entityId,suffix,{id,...tariff},'Коммунальный тариф');
      return {id,...tariff};
    });
    tariffs.set(key,staged);
  }

  for (const house of finance.houses) {
    for (const [fund,rate,service,kind] of [
      ['CURRENT',house.currentRate,'Учебный взнос на содержание','Взнос на текущее содержание'],
      ['SAVINGS',house.savingsRate,'Учебный взнос на накопления','Взнос на капитальный ремонт'],
    ]) {
      const eligible = baseline.tariffs.filter(tariff=>tariff.entityId===house.houseId && tariff.service===service
        && tariff.rate===rate && tariff.validFrom==='2026-12-01' && tariff.unit==='м² в месяц');
      requirePlan(eligible.length===1,'contribution registry mismatch: '+house.houseId+' '+fund);
      const latest = eligible[0], historyId = 'CS29-R10-TARIFF-'+siteKey(house.houseId)+'-'+fund+'-HISTORY';
      const history = {
        entityId:latest.entityId,providerId:latest.providerId,service:latest.service,unit:latest.unit,rate:latest.rate,category:latest.category,
        validFrom:'2026-10-01',validTo:'2026-11-30',basis:'Учебное решение по предыдущему периоду. Ставка повторно утверждена в сценарии с 1 декабря без изменения ставки.',
      };
      ctx.tariff(historyId,history);
      addTerms(house.houseId,fund+'-HISTORY',{id:historyId,...history},kind);
      addTerms(house.houseId,fund+'-CURRENT',latest,kind);
    }
  }

  for (const [entityId,records] of rateDocuments) {
    ctx.document({
      key:'R10-RATES-'+siteKey(entityId),entityId,linkedRecordIds:records.map(row=>row.id),title:'Учебные основания ставок · '+siteKey(entityId),category:'Тарифы и основания',
      body:['TRAINING ONLY. No legal, tariff or tax approval. Site: '+entityId+'.',
        'End dates in tariff registry are inclusive.',
        ...records.flatMap(({tariff})=>[tariff.id+' ; '+tariff.rate+' KZT per registry unit.',tariff.validFrom+' through '+(tariff.validTo||'supersession')+' ; provider record '+tariff.providerId]),
      ],
    });
  }

  for (const row of finance.expectedResourcePeriods) {
    const isCommercial = !houseIds.has(row.entityId);
    const key = financeKey(row.entityId,row.resource);
    const date = row.rateSegments[0]?.from;
    requirePlan(date?.startsWith(row.period),'invalid calculation date: '+key);
    const dossierKey = 'R10-BALANCE-'+siteKey(row.entityId)+'-'+row.period;
    const bundle = periodDocuments.get(dossierKey) ?? {entityId:row.entityId,period:row.period,ids:[],lines:[]};
    periodDocuments.set(dossierKey,bundle);
    if (row.calculationStatus === 'draft_meter_verification_expired') {
      requirePlan(row.entityId==='CS28-H3' && row.resource==='heating' && row.period==='2026-12' && row.postedCommonChargeMinor===null,'unreviewed blocker');
      const segment = row.rateSegments[0];
      const tariff = tariffs.get(key).find(rate=>rate.rate===segment.rate && rate.validFrom<=segment.from && (!rate.validTo || rate.validTo>=previousDay(segment.to)));
      const first = readings.get(journalKey(row.meterId,segment.from));
      const last = readings.get(journalKey(row.meterId,segment.to));
      requirePlan(tariff && first && last,'historical held example is missing attempted source links');
      const draftId = 'CS29-R10-ODN-H3-HEATING-20261201';
      ctx.create({
        id:draftId,parentId:row.entityId,typeId:'hop_common_resource_period',
        name:'Теплоснабжение · декабрьский черновик',status:'attention',
        description:'Расчёт заблокирован до действительной поверки. Подтверждённый объём и сумма не записаны.',
        data:{
          meteredCalculation:false,resource:'Теплоснабжение',
          periodFrom:'2026-12-01',periodTo:'2026-12-31',periodThrough:previousDay(segment.to),periodStage:'Открыт',
          meterId:row.meterId,readingStartId:first.id,readingEndId:last.id,tariffId:tariff.id,
          boundary:'Собственный ввод Т-3. Черновая проверка; другие потребители сюда не входят.',
          allocationBasis:'Декабрьский черновик учебного Т-3. Распределение заблокировано, сбор не производится.',
          reviewStatus:'Поверка истекла 07.12.2026. Подтверждённая сумма не проводилась.',
          readingConsistency:'Границы 01.12 и 10.12 сохранены. Конечное показание вне срока поверки и не используется для начисления.',
          calculationReference:dossierKey,
        },
      });
      ctx.patch('ODN-H3-HEAT',{
        reviewStatus:'Исторический пример. Поверка истекла 07.12.2026. Новое декабрьское начисление запрещено; журнал сохранён.',
        readingConsistency:'Показания после окончания поверки — только история, без утверждённого расчёта.',
        calculationReference:dossierKey,
      });
      bundle.ids.push('ODN-H3-HEAT',draftId);
      bundle.lines.push('HEATING omitted: instrument verification expired on 2026-12-07; December is not charged.');
      continue;
    }
    requirePlan(row.calculationStatus==='reviewed_training_calculation','unapproved resource row: '+key);
    const meterId = row.meterId || row.derivedFromMeterId;
    const proposal = meterProposal.get(meterId);
    requirePlan(proposal?.entityId===row.entityId,'meter not in expected scope: '+key);
    const parts = row.balanceParts;
    const direct = splitVolume(parts?.directCommon ?? row.directCommonVolume ?? 0,row.rateSegments);
    const residential = splitVolume(parts?.residentialObserved ?? row.residentialVolume ?? 0,row.rateSegments);
    const commercial = splitVolume(parts?.commercialObserved ?? row.commercialVolume ?? 0,row.rateSegments);
    const estimated = splitVolume(parts?.estimated ?? 0,row.rateSegments);
    const nonAllocatedLoss = splitVolume(parts?.documentedNonAllocatedLoss ?? 0,row.rateSegments);
    const technical = splitVolume(parts?.technicalCommon ?? 0,row.rateSegments);
    requirePlan((parts?.unexplained ?? 0)===0 && row.balanceResidual===0,'unexplained resource volume: '+key);
    for (const [index,segment] of row.rateSegments.entries()) {
      const validThrough = previousDay(segment.to);
      const first = readings.get(journalKey(meterId,segment.from)), last = readings.get(journalKey(meterId,segment.to));
      requirePlan(first && last,'published rate segment lacks a boundary reading: '+key+' '+segment.from);
      const tariff = tariffs.get(key).find(rate=>rate.rate===segment.rate && rate.validFrom<=segment.from && (!rate.validTo || rate.validTo>=validThrough));
      requirePlan(tariff,'no scoped covering rate: '+key+' '+segment.from);
      const difference = decimal(scaled((last.value-first.value)*proposal.coefficient));
      const nonDischargedWaterVolume = row.resource==='sewer' ? decimal(scaled(difference)-scaled(segment.volume)) : 0;
      requirePlan(nonDischargedWaterVolume>=0 && (row.resource==='sewer'||difference===segment.volume),'quantity differs from source: '+key+' '+segment.from);
      // Decimal apportionment may round individual parts differently. Accept a
      // rounding-only correction when it matches the independently approved
      // technical-common input. An unknown remainder is not technical use.
      const technicalMicro = scaled(segment.volume)-scaled(residential[index])-scaled(commercial[index])
        -scaled(estimated[index])-scaled(nonAllocatedLoss[index])-scaled(direct[index]);
      requirePlan(technicalMicro>=0 && Math.abs(technicalMicro-scaled(technical[index]))<=2,'documented components leave a non-rounding gap: '+key+' '+segment.from);
      const open = row.period==='2026-12';
      const id = 'CS29-R10-'+(isCommercial?'UTILITY':'ODN')+'-'+siteKey(row.entityId)+'-'+row.resource.toUpperCase()+'-'+dateKey(segment.from);
      const common = {
        periodFrom:segment.from,periodTo:open?'2026-12-31':validThrough,periodThrough:validThrough,periodStage:open?'Открыт':'Закрыт',
        meterId,readingStartId:first.id,readingEndId:last.id,tariffId:tariff.id,
        ...(row.resource==='sewer'?{derivedSewer:true,nonDischargedWaterVolume}:{}),
        calculationReference:dossierKey,
      };
      const data = isCommercial ? {
        ...common,chargeMethod:'По прибору',fund:'Текущий',customerLabel:'Собственный объект',
        adjustmentBasis:'Собственное ресурсное потребление отдельного объекта. Стоимость поставщика, без распределения ОДН и без операций по счёту дома.',
      } : {
        ...common,meteredCalculation:true,resource:resources[row.resource].title,
        boundary:'Собственный ввод дома. Другие дома, магазин и офис имеют отдельные границы.',
        residentialVolume:residential[index],commercialVolume:commercial[index],estimatedDeduction:estimated[index],technicalDeduction:nonAllocatedLoss[index],
        estimatedVolume:estimated[index]+' '+proposal.unit+' по учебному балансу периода',
        directCommonVolume:direct[index],technicalCommonVolume:decimal(technicalMicro),
        technicalUse:'Подтверждённое техническое использование общих зон входит в содержание дома. Документированные невключаемые потери выделены отдельно.',
        lossEvidence:row.resource==='sewer'?'Неотведённая часть воды выделена отдельно от расчётного объёма стоков.':'Отдельно учтённые потери вычитаются из общедомового объёма по учебному расчёту.',
        readingConsistency:'Два граничных показания в журнале. Ставка действует на всём сегменте.',
        residentialArea:row.allocationResidentialArea ?? finance.houses.find(house=>house.houseId===row.entityId).assessedResidentialArea,
        commercialArea:row.allocationCommercialArea ?? 0,
        allocationBasis:'Учебное распределение по площади помещений для проверки отчёта. Компонент содержания, без повторного взыскания ОДН.',
        allocationMethod:'Из объёма по прибору вычитаются потребительские и документированные исключённые объёмы. Сумма распределяется по площади; тиыны округляются на расчётной строке.',
        reviewStatus:open?'Открыт по последней подтверждённой дате 09.12.2026.':'Границы периода и ставки проверены по учебному журналу.',
      };
      ctx.create({
        id,parentId:row.entityId,typeId:isCommercial?'hop_charge_period':'hop_common_resource_period',
        name:resources[row.resource].title+' · '+segment.from+' — '+validThrough,
        description:isCommercial?'Отдельный учебный расход здания по своему журналу.':'Учебный баланс общих нужд дома в пределах одного периода тарифа.',
        data,
      });
      bundle.ids.push(id);
      bundle.lines.push(row.resource.toUpperCase()+' '+segment.from+' - '+validThrough+': '+segment.volume+' at '+segment.rate+' KZT per unit.');
      if (!isCommercial) bundle.lines.push('Direct common '+direct[index]+'; documented technical common '+decimal(technicalMicro)+'; unidentified difference 0.');
    }
  }
  for (const [key,bundle] of periodDocuments) {
    ctx.document({
      key,entityId:bundle.entityId,linkedRecordIds:bundle.ids,title:'Учебная сверка ресурсных периодов · '+bundle.period,category:'Общедомовой учёт',
      body:['TRAINING ONLY. Ledger and supplier resource costs are separate.',
        'Site '+bundle.entityId+' ; accounting month '+bundle.period+'.',
        'A dated reading is the midnight boundary. December is open through 09 December.',
        ...bundle.lines,'School common-area amounts are included in maintenance and are not collected again.',
      ],
    });
  }
}
