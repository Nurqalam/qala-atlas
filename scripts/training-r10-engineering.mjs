const technicalSites = {
  H1: { label: 'Т-1', organizationId: 'ORG-KSK', inspected: '2026-11-20', budget: 'Текущий счёт Т-1: действующий регламент управления домом.' },
  H2: { label: 'Т-2', organizationId: 'ORG-KSK', inspected: '2026-11-21', budget: 'Текущий счёт Т-2: действующий регламент управления домом.' },
  H3: { label: 'Т-3', organizationId: 'ORG-OSI', inspected: '2026-11-23', budget: 'Текущий счёт Т-3: отдельный регламент ОСИ.' },
  H4: { label: 'Т-4', organizationId: 'ORG-H4', inspected: '2026-11-24', budget: 'Текущий счёт Т-4: содержание общего оборудования дома.' },
  SHOP: { label: 'Магазин', organizationId: 'ORG-SHOP', inspected: '2026-11-25', budget: 'Собственные эксплуатационные расходы магазина.' },
  OFFICE: { label: 'Офис', organizationId: 'ORG-OFFICE', inspected: '2026-11-26', budget: 'Собственные эксплуатационные расходы офиса.' },
  UTILITY: { label: 'Технический узел', organizationId: 'ORG-KSK', inspected: '2026-11-27', budget: 'Регламент содержания общего распределительного узла.' },
};
const residential = ['H1','H2','H3','H4'];
const existingPdfFor = (state, rootId, filename) => {
  const matches = state.documents.filter(document => document.entityId === rootId && document.filename === filename && document.mime === 'application/pdf');
  if (matches.length !== 1) throw new Error('Engineering dossier original missing or ambiguous: ' + filename);
  return matches[0].id;
};
const projectOnly = 'Учебный контроль без подключения к реальному оборудованию.';

/**
 * Enrich only identified equipment and preserve every stored map shape. New
 * plans and originals have no position and use the same authorized entity tree.
 */
export function engineeringR10(ctx) {
  const baseline = ctx.baseline;
  const entities = new Map(baseline.entities.map(entity => [entity.id, entity]));
  const planned = new Set();
  const equipmentResource = new Map();
  const known = (id, typeId, rootId) => {
    const entity = entities.get(id);
    if (!entity || (typeId && entity.typeId !== typeId) || (rootId && entity.parentId !== rootId)
      || entity.data.geo_dataset_kind !== 'training' || entity.data.syntheticFixtureKey !== id || entity.visibility === 'public') {
      throw new Error('Engineering baseline identity conflict: ' + id);
    }
    return entity;
  };
  const link = (id, fromId, toId, type, label) => {
    if (!planned.has(fromId)) known(fromId);
    if (!planned.has(toId)) known(toId);
    const prior = baseline.relations.find(relation => relation.fromId === fromId && relation.toId === toId && relation.type === type);
    if (!prior) ctx.link({ id: 'CS29-R10-ENG-' + id, fromId, toId, type, label });
  };

  for (const site of residential) {
    const rootId = 'CS28-' + site;
    const waterEntry = 'CS29-NODE-' + site + '-WATER-ENTRY';
    const commsEntry = 'CS29-NODE-' + site + '-COMMS-ENTRY';
    const local = [
      { name: 'PUMP', resource: 'water', target: waterEntry, type: 'supplies', label: 'Собственный водяной ввод питает повысительный насос' },
      { name: 'SENSOR', resource: 'water', target: waterEntry, type: 'serves', label: 'Датчик контролирует зону собственного водяного ввода' },
      { name: 'DOOR', resource: 'telecom', target: commsEntry, type: 'supplies', label: 'Домофон подключён к собственному шкафу связи' },
    ];
    for (const asset of local) {
      const id = asset.name + '-' + site;
      known(id, 'equipment', rootId);
      equipmentResource.set(id, asset.resource);
      if (asset.type === 'supplies') link(id + '-SUPPLY', asset.target, id, asset.type, asset.label);
      else link(id + '-MONITOR', id, asset.target, asset.type, asset.label);
    }
  }
  const platform = 'CS29-OFFICE-PLATFORM';
  known(platform, 'equipment', 'CS28-OFFICE');
  equipmentResource.set(platform, 'electric');
  link('OFFICE-PLATFORM-SUPPLY', 'CS29-NODE-OFFICE-ELECTRIC-ENTRY', platform, 'supplies', 'Привод доступной платформы питается от собственного вводного щита офиса');

  for (const [site, meta] of Object.entries(technicalSites)) {
    const rootId = 'CS28-' + site;
    known(rootId);
    known(meta.organizationId, 'organization');
    const equipment = baseline.entities.filter(entity => entity.parentId === rootId && entity.typeId === 'equipment'
      && entity.data.syntheticFixtureKey === entity.id && entity.data.geo_dataset_kind === 'training');
    if (!equipment.length) throw new Error('No reviewed equipment for ' + rootId);
    const assetIds = equipment.map(asset => asset.id).sort();
    const planId = 'CS29-R10-ENG-' + site + '-EQUIPMENT-PLAN';
    const day = '2027-01-09';
    const dossierId = existingPdfFor(baseline, rootId, 'E31_Engineering_' + site + '.pdf');
    const cycleId = existingPdfFor(baseline, rootId, 'P31-' + site + '-service-regulations.pdf');
    ctx.create({
      id: planId, parentId: rootId, typeId: 'hop_maintenance_plan',
      name: 'Осмотр собственного оборудования · ' + meta.label,
      description: 'Контроль состояния, маркировки и связей оборудования. Прошедший учебный осмотр подтверждён отдельным листом. ' + projectOnly,
      data: {
        assetScope: assetIds.join('; '), planBasis: dossierId + '; ' + cycleId,
        operation: 'Визуально проверить состояние корпусов, крепления, доступ и точность инвентарных меток. Сверить соответствующую систему на схеме.',
        frequencyBasis: 'Осмотр после изменения состава оборудования и по учебному сезонному графику. Предстоящий осмотр закреплён за организацией.',
        season: 'Действует круглый год, зимний этап включает визуальную проверку доступа и маркировки.',
        lastDone: meta.inspected, nextDue: day, responsible: meta.organizationId,
        accessConditions: 'Осмотр под контролем ответственного объекта, без вмешательства в действующие системы.',
        acceptanceCriteria: 'Учетные ID совпадают со схемой; повреждения и расхождения отмечены отдельно; подпись учебного ответственного в листе.',
        budgetReference: meta.budget,
        workReferences: 'Выполнение последнего учебного осмотра описано в связанном контрольном листе. Следующий осмотр — ' + day + '.',
        // R10 review of the existing/planned basis; not the date of last work.
        documentRefs: 'R10-ENG-' + site + '-EQUIPMENT-INSPECTION.pdf', evidenceDate: '2026-12-10',
      },
    });
    planned.add(planId);
    link(site + '-PLAN-MAINTAINS', meta.organizationId, planId, 'maintains', 'Организация отвечает за технический регламент объекта');
    for (const assetId of assetIds) {
      const asset = known(assetId, 'equipment', rootId);
      const resource = equipmentResource.get(assetId);
      const fields = { ...(resource ? { resource } : {}), ...(!asset.data.nextInspection ? { nextInspection: day } : {}) };
      if (Object.keys(fields).length) ctx.patch(assetId, fields);
      link(site + '-' + assetId + '-MAINTAINS', meta.organizationId, assetId, 'maintains', 'Регламент осмотра собственного оборудования объекта');
      link(site + '-' + assetId + '-PLAN', planId, assetId, 'serves', 'Оборудование охвачено графиком осмотров');
    }
    ctx.document({
      key: 'R10-ENG-' + site + '-EQUIPMENT-INSPECTION', entityId: rootId,
      linkedRecordIds: [planId,...assetIds], title: 'Учебный лист осмотра оборудования · ' + meta.label, category: 'Учебное инженерное досье',
      body: [
        'TRAINING ONLY - QALA Atlas Caspian district, no real operations.',
        'Site: ' + rootId + '. Responsible organization: ' + meta.organizationId + '.',
        'Training inspection: ' + meta.inspected + '. Next scheduled check: ' + day + '.',
        'Scope: identification marks, mountings and accessibility of the listed equipment.',
        ...assetIds.map(assetId => assetId + ': label and visual access checked.'),
        'Outcome: equipment identified. No commissioning, repair or live test recorded.',
        'Existing engineering dossier: ' + dossierId,
        'Existing service regulations: ' + cycleId,
      ],
    });

    const meters = baseline.entities.filter(entity => entity.parentId === rootId && entity.typeId === 'meter'
      && entity.data.syntheticFixtureKey === entity.id && entity.data.geo_dataset_kind === 'training');
    if (!meters.length) continue;
    const meteringDossierId = existingPdfFor(baseline, rootId, 'E31_Metering_' + site + '.pdf');
    const meterLinks = [];
    const meterLines = [];
    for (const saved of meters.sort((left,right)=>left.id.localeCompare(right.id,'en'))) {
      const meter = known(saved.id,'meter',rootId);
      const match = baseline.entities.filter(entity=>entity.parentId===rootId && entity.typeId==='hop_meter_point' && entity.data.meterReference===meter.id);
      if (match.length !== 1) throw new Error('Meter scope ambiguous: ' + meter.id);
      const assurance = known(match[0].id,'hop_meter_point',rootId);
      if (!(assurance.data.verificationDate < assurance.data.nextVerification) || meter.data.verificationDate !== assurance.data.nextVerification
        || meter.data.serial !== assurance.data.serial || typeof assurance.data.coefficient !== 'number' || assurance.data.coefficient <= 0) {
        throw new Error('Meter ledger and verification scope disagree: ' + meter.id);
      }
      meterLinks.push(meter.id,assurance.id);
      meterLines.push(meter.id + ' ; inventory scope ' + assurance.id);
      meterLines.push('Last recorded check ' + assurance.data.verificationDate + '; due ' + assurance.data.nextVerification + (assurance.data.nextVerification < '2026-12-10' ? ' ; OVERDUE' : ' ; IN TERM') + '.');
      if (meter.id === 'METER-H3-HEAT') meterLines.push('Readings after the listed expiry remain history, pending proper review.');
    }
    ctx.document({
      key: 'R10-ENG-' + site + '-METER-SCOPE', entityId: rootId,
      linkedRecordIds: meterLinks, title: 'Реестр учебных сроков поверки · ' + meta.label, category: 'Учебное инженерное досье',
      body: [
        'TRAINING ONLY - register as of 2026-12-10. No new verification is certified.',
        'Site: ' + rootId + '. Existing measurement dossier: ' + meteringDossierId + '.',
        ...meterLines,
        'Use the existing instrument and its scope record for serial numbers, units and readings.',
      ],
    });
  }
}
