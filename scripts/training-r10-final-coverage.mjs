const trainingDate = '2026-12-10';
const source = 'QALA Atlas R10. Внутренний материал учебного района Каспия. Факты и документы вымышлены.';
const assets = {
  H1: {
    title: 'Т-1 · кровля и фасадный шов',
    summary: 'Как найти исходный осмотр и сверить назначение кровельного дефекта.',
    body: 'Откройте прикреплённый осмотр кровли и фасадного шва Т-1. Сопоставьте карточки кровли и дефекта со служебной схемой здания. Отдельно проверьте дату наблюдения и текущий статус работы. Материал подходит для учебного обхода; самостоятельного вывода о выполнении ремонта в нём нет.',
    publication: [['doc-f7067bea-b626-4be7-927b-6241bbdc29a8','D-H1-ROOF-INSPECTION.pdf']],
    regulatory: [['doc-a142515b-93dc-40c2-897c-dc1fcc82b059','E31_Engineering_H1.pdf'],['doc-99f21eb7-7af0-4df8-a43f-a489915989cc','P31-H1-passport.pdf']],
    organizationId: 'ORG-KSK',
  },
  H3: {
    title: 'Т-3 · паспорт лифтов и регламент обслуживания',
    summary: 'Как найти учебное основание обслуживания и срок проверки лифта.',
    body: 'В приложении — учебные паспорта и регламент лифтов Т-3. Сверьте шахту, число остановок и задание обслуживающей организации в соответствующей карточке. Следующую проверку уточняйте в текущем календаре; публикация сама не подтверждает её выполнение.',
    publication: [['doc-14a46410-6618-4e7d-bc00-d616715be154','E31_Lifts_H3.pdf']],
    regulatory: [['doc-4d92a35f-3f58-4f19-bf53-cb18f554cf5e','E31_Engineering_H3.pdf'],['doc-e3c402f4-3b36-42df-a048-723e7d8d300e','P31-H3-passport.pdf']],
    organizationId: 'ORG-OSI',
  },
  H4: {
    title: 'Т-4 · осмотр доступного входа',
    summary: 'Материалы для сверки входа, пандуса и маршрута эвакуации.',
    body: 'Сопоставьте существующий осмотр входа и эвакуации Т-4 с карточкой доступного входа. Проверьте, что учебная задача относится к пандусу и собственной входной площадке. У Т-4 нет лифта или подъёмной платформы.',
    publication: [['doc-e806051d-70f2-43dd-970c-f3511c0be3b6','D-H4-SAFETY-CHECK.pdf']],
  },
  OFFICE: {
    title: 'Офис Т-Ю1 · промежуточный отчёт по вентиляции',
    summary: 'Где сверить собственную установку и ход учебного обслуживания.',
    body: 'Откройте промежуточный отчёт по вентиляции и инженерный паспорт. Сопоставьте свой контур офиса с карточкой установки и связанным заданием. Статус текущей работы берите из журнала. Сети жилых домов и магазина отделены.',
    publication: [
      ['doc-0b85b53f-4e3b-4d1d-96eb-d5e47efeb666','D-OFFICE-HVAC-REPORT.pdf'],
      ['doc-5f74eba4-e39f-4063-8141-9127a3a5ed5c','E31_Engineering_OFFICE.pdf'],
    ],
  },
  UTILITY: {
    title: 'Узел Т-У1 · паспорт и регламент общего оборудования',
    summary: 'Внутренняя памятка о распределительном узле и резервном питании.',
    body: 'Откройте инженерный паспорт и регламенты услуг узла Т-У1. Найдите общее оборудование и затем проверьте связанное задание в журнале работ. Разрешение на доступ, сроки осмотра и состояние узла определяются карточкой и действующим учебным заданием.',
    publication: [
      ['doc-55e8454f-52f8-4812-9047-17a70c338419','E31_Engineering_UTILITY.pdf'],
      ['doc-71fac0b4-b8bf-4d79-b927-a9c30146afe9','P31-UTILITY-service-regulations.pdf'],
    ],
  },
};

function approvedOriginalIds(baseline, entityId, expected) {
  return expected.map(([id,filename]) => {
    const matches = baseline.documents.filter(document => document.id === id);
    const [document] = matches;
    if (matches.length !== 1 || document.entityId !== entityId || document.filename !== filename
      || document.demo || !document.fileKey || document.mime !== 'application/pdf' || document.visibility !== 'staff') {
      throw new Error('R10 existing original unavailable at reviewed scope: ' + entityId + ' / ' + filename);
    }
    return id;
  });
}

/** Additional existing-API workflows, each using a pinned original of its own object. */
export function finalCoverageR10(ctx) {
  for (const [site, entry] of Object.entries(assets)) {
    const scope = 'CS28-' + site;
    const property = ctx.baseline.entities.find(entity => entity.id === scope);
    if (property?.data.geo_dataset_kind !== 'training' || property.data.syntheticFixtureKey !== scope || property.visibility === 'public') {
      throw new Error('R10 publication scope changed: ' + scope);
    }
    const documentIds = approvedOriginalIds(ctx.baseline,scope,entry.publication);
    const title = 'Учебные материалы: ' + entry.title;
    const publication = { entityId:scope,title,summary:entry.summary,body:entry.body,coverDocumentId:null,documentIds,visibility:'staff',source };
    ctx.workflow({
      key:'R10-FINAL-'+site+'-PUBLICATION',scope,collection:'publications',
      identify:{entityId:scope,title},
      steps:[
        {body:{action:'publication.save',version:0,publication},expect:{status:'draft',documentIds,visibility:'staff'}},
        {body:{action:'publication.status',id:'$id',version:'$version',status:'published',
          reason:'Учебный материал размещён в закрытой области объекта без внешней рассылки.'},expect:{status:'published',documentIds,visibility:'staff'}},
      ],
      final:{status:'published',documentIds,visibility:'staff'},
    });
    if (!entry.regulatory) continue;
    const evidence = approvedOriginalIds(ctx.baseline,scope,entry.regulatory);
    const label = site==='H1' ? 'Т-1' : 'Т-3';
    const deadlineBasis = 'Внутренний график R10: сверка маршрутов выхода ' + label + '.';
    ctx.workflow({
      key:'R10-FINAL-'+site+'-REGULATORY',scope,collection:'regulatoryCases',
      identify:{entityId:scope,triggerDate:trainingDate,deadlineBasis},
      steps:[
        {body:{action:'regulatory.create',input:{
          entityId:scope,ruleId:'fire-safety',period:'',triggerDate:trainingDate,dueDate:'2027-01-22',deadlineBasis,
          internalDueDate:'2027-01-20',applicabilityBasis:'Учебная сверка относится к общим маршрутам выхода и входной зоне '+label+'.',
          details:'Сверить исходный паспорт и инженерные материалы, определить места следующего учебного осмотра. Обследование и подтверждение выполнения требований не проводились.',
          responsibleOrganizationId:entry.organizationId,instructionId:null,workId:null,meetingId:null,remindDays:3,
        }},expect:{status:'open',documentIds:[]}},
        {body:{action:'regulatory.advance',id:'$id',version:'$version',step:'prepare',occurredOn:trainingDate,documentIds:evidence,
          comment:'Для внутренней сверки подготовлены паспорт и инженерные материалы. Отправки, осмотра и решения о соответствии не было.'},
          expect:{status:'prepared',documentIds:evidence,deliveryDocumentIds:[]}},
      ],
      final:{status:'prepared',documentIds:evidence,deliveryDocumentIds:[]},
    });
  }
}
