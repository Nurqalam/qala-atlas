// Deterministic additions to the training fixture. Business states are created by the ordinary APIs.
const H2 = 'CS28-H2';
const H4 = 'CS28-H4';
const yardService = 'SVC-H2-YARD';
const trainingDate = '2026-12-10';
const dueDate = '2027-01-22';
const trainingBasis = 'Учебный сценарий QALA R10. Запись иллюстрирует работу интерфейса; реальные работы, подписи и начисления отсутствуют.';
const reportCard = 'CS29-R10-REPORT-H2-YARD';
const reportDocument = 'R10-WORKFLOW-H2-YARD-LOG';
const meetingDocument = 'R10-WORKFLOW-H2-MEETING-NOTICE';
const safetyDocument = 'R10-WORKFLOW-H2-SAFETY-BASIS';
const workKey = 'R10-WORKFLOW-H2-YARD-WORK';
const workTitle = 'Учебная проверка освещения и маршрута Т-2';
const calendarRoute = '/api/calendar?from=2027-01-12&to=2027-01-12&entityId=CS28-H2';

const step = (body, status, route) => ({ ...(route ? { route } : {}), body, expect: { status } });
const sourceDocument = (key) => '$doc:' + key;
const workflowRecord = (key) => '$ref:' + key;
const workflowVersion = (key) => '$refVersion:' + key;

export function workflowsR10(ctx) {
  completeHistoricalRecords(ctx);
  addServiceRecord(ctx);
  addScopedRecords(ctx);
  addWork(ctx);
  addRequests(ctx);
  addGovernance(ctx);
  addPublication(ctx);
  addCalendar(ctx);
  addRegulatory(ctx);
}

function completeHistoricalRecords(ctx) {
  const liftService = 'SVC-H1-LIFT';
  const liftWork = ctx.baseline.works.find(record => record.serviceId === liftService && record.status === 'completed');
  const liftReport = ctx.baseline.workReports.find(record => record.id === liftWork?.acceptedReportId && record.status === 'accepted' && record.workId === liftWork.id);
  if (liftReport?.performedAt === '2026-12-08' && liftReport.acceptedAt?.startsWith('2026-12-08')) {
    const plan = ctx.baseline.entities.find(record => record.id === 'PLANRECORD-H1-LIFT');
    if (plan?.data.lastDone == null) ctx.patch(plan.id, { lastDone: liftReport.performedAt });
  }
  const roofReport = ctx.baseline.entities.find(record => record.id === 'REPORTRECORD-H1-ROOF' && record.typeId === 'hop_service_report'
    && record.parentId === 'CS28-H1' && record.data.geo_dataset_kind === 'training' && record.data.syntheticFixtureKey === record.id
    && record.data.periodFrom === '2026-11-30' && record.data.periodTo === '2026-11-30' && record.data.performedAt === '2026-11-30');
  const roofOriginal = ctx.baseline.documents.find(document => document.id === 'doc-542ff3dd-8aa7-4679-a5b5-a692fe30d1cc' && document.demo === false && document.entityId === 'CS28-H1'
    && document.filename === 'D-H1-ROOF-PROGRESS.pdf' && document.mime === 'application/pdf' && document.workId === 'work-5f08045d-1e40-4b93-aeed-564f2a947520');
  if (roofReport && roofOriginal && roofReport.data.acceptanceEvidence == null) {
    ctx.patch(roofReport.id, {
      acceptanceEvidence: 'Промежуточный оригинал «Промежуточный отчёт кровли Т-1», doc-542ff3dd-8aa7-4679-a5b5-a692fe30d1cc. Фиксирует незавершённый осмотр. Акт приёмки и сумма по документу отсутствуют.',
    });
  }
  if (roofReport && roofOriginal) {
    const evidence = {};
    if (roofReport.data.documentRefs == null || roofReport.data.documentRefs === '') evidence.documentRefs = roofOriginal.filename;
    // Date of the R10 source reconciliation, not the November inspection,
    // December upload, repair completion or acceptance of an open work.
    if (roofReport.data.evidenceDate == null || roofReport.data.evidenceDate === '') evidence.evidenceDate = trainingDate;
    if (Object.keys(evidence).length) ctx.patch(roofReport.id, evidence);
  }
}

function addServiceRecord(ctx) {
  ctx.create({
    id: reportCard, parentId: H2, typeId: 'hop_service_report',
    name: 'Учебный отчёт по осмотру освещения и маршрута Т-2',
    description: 'Учебный разбор двух зон двора: светильники и проход. Результат помогает открыть связанный регламент и рабочее дело.',
    status: 'active', visibility: 'staff',
    data: {
      reportKind: 'Учебный протокол осмотра общих зон',
      periodFrom: trainingDate, periodTo: trainingDate, performedAt: trainingDate,
      reportSummary: 'В учебной модели разобраны подход к подъезду и проход рядом с дворовым освещением.',
      result: 'Проверены две контрольные точки. Факт сдачи, проверка и акт приёмки фиксируются в связанном деле. Исправность освещения и завершение ремонта не заявляются.',
      quantity: 2, unit: 'контрольные зоны',
      responsible: 'Техническая служба учебного КСК, Т-2',
      amount: 0, currency: 'KZT',
      acceptanceEvidence: 'Учебный протокол Двор Т-2. Протокол фиксирует разбор, но не удостоверяет приёмку работ.',
      nextAction: 'Передать контрольные точки на проверку в деле обслуживания Т-2.',
      nextDate: dueDate,
      documentRefs: reportDocument + '.pdf', evidenceDate: trainingDate,
    },
  });
  ctx.document({
    key: reportDocument, entityId: H2, linkedRecordIds: [reportCard, yardService],
    title: 'Протокол учебного осмотра двора Т-2', category: 'Акт осмотра',
    body: [
      'QALA Atlas training record / Building T-2 / 10 December 2026',
      'Scope: the common entrance approach and the courtyard lighting route.',
      'Checkpoint 1: identify the walkway from the entrance and its clear path.',
      'Checkpoint 2: identify common courtyard lights and their control area.',
      'Result: two training checkpoints registered for further review.',
      'The exercise did not verify electrical safety or completion of repairs.',
      'Amount recorded for this classroom exercise: 0 KZT. No payment or debt was made.',
      'Follow-up: refer to the T-2 yard maintenance service and the planned calendar exercise.',
    ],
  });
}

const scopedReports = [
  ['H1', 'CS28-H1', 'SVC-H1-LIFT', 'Результат учебного обслуживания двери лифта Т-1', '2026-12-08', 'Регулировка двери в учебном деле принята 8 декабря 2026 года. Связанный отчёт report-3065ff45-373c-4032-8256-605af4a6cb19.', 'Accepted sample: door adjustment, apartment building T-1. The underlying workspace report preserves the submission and the accepted round.', 'Учебная лифтовая организация', 1, 'операция', '2026-12-22'],
  ['H3', 'CS28-H3', 'SVC-H3-LIFT', 'Учебный контроль отчёта обслуживания лифта Т-3', trainingDate, 'Сверена схема заполнения периодического отчёта для учебного лифта. Очередная приёмка работ не заявлена.', 'Review example: scheduled maintenance checklist and report fields for the T-3 lift. No equipment inspection or acceptance is asserted.', 'Учебная лифтовая организация', 1, 'контрольный регламент', dueDate],
  ['H4', 'CS28-H4', 'SVC-H4-ACCESS', 'Учебная проверка маршрута входа Т-4', trainingDate, 'Разобран пешеходный маршрут от пандуса до входа и наличие света на схеме. Лифта и подъёмной платформы у дома нет.', 'Checklist example: identify the ramp approach and the entrance lighting on the T-4 plan. T-4 has no lift or platform.', 'Учебный представитель дома Т-4', 2, 'контрольных элемента', dueDate],
  ['SHOP', 'CS28-SHOP', 'SVC-SHOP-WATER', 'Учебный отчёт по собственному вводу магазина', trainingDate, 'В карточке магазина сверены входной узел и граница ответственности. Коммерческая приёмка и показание счётчика не заявлены.', 'Shop-only example: check the incoming water point and its responsibility boundary. This produces no financial invoice or meter reading.', 'Техническая служба учебного магазина', 2, 'контрольные точки', dueDate],
  ['OFFICE', 'CS28-OFFICE', 'SVC-OFFICE-HVAC', 'Учебный отчёт по вентиляции отдельного офиса', trainingDate, 'Сверены контрольные точки обслуживания приточной вентиляции отдельного офиса. Выводов о фактическом воздухообмене нет.', 'Office-only example: identify local supply ventilation service and checklist points. No performance measurement or transfer to the shop.', 'Техническая служба учебного офиса', 1, 'контрольный регламент', dueDate],
  ['UTILITY', 'CS28-UTILITY', 'CS29-SERVICE-ENGINEERING-7', 'Учебный отчёт по резервному питанию общего узла', trainingDate, 'Сверены карточка резервного генератора и журнал плановых действий. Испытание под нагрузкой и допуск к эксплуатации не заявлены.', 'Utility node only: identify the generator and its planned maintenance notes. No load test or operating clearance.', 'Техническая служба учебного узла', 2, 'контрольных записи', dueDate],
];

const decisionTopics = [
  ['H1', 'Проверить статус кровельного осмотра и ремонта двери лифта', 'Review the roof inspection and the accepted lift-door report.', 'Техническая служба учебного КСК'],
  ['H3', 'Вынести на учебное обсуждение график обслуживания лифта', 'Review the planned lift maintenance schedule for a training association.', 'Учебное ОСИ Т-3'],
  ['H4', 'Обсудить контроль доступного входа и дворового света', 'Review the ramp approach and entrance lighting checklist.', 'Учебный представитель Т-4'],
  ['SHOP', 'Уточнить документ о границе ответственности водяного ввода', 'Review the shop water service boundary within its own facility.', 'Учебный владелец магазина'],
  ['OFFICE', 'Сверить карточку работы вентиляции и график обслуживания офиса', 'Review the independent office ventilation service schedule.', 'Учебный владелец офиса'],
  ['UTILITY', 'Рассмотреть порядок контрольного осмотра резервного генератора', 'Review a maintenance scheduling proposal for the shared utility node.', 'Служба учебного узла'],
];

function addScopedRecords(ctx) {
  for (const [key, entityId, serviceId, name, performedAt, result, summary, responsible, quantity, unit, nextDate] of scopedReports) {
    const id = 'CS29-R10-REPORT-' + key + '-SERVICE';
    const title = 'Сводка · ' + name;
    const accepted = key === 'H1';
    ctx.create({
      id, parentId: entityId, typeId: 'hop_service_report', name,
      description: 'Учебная карточка истории обслуживания собственного объекта, с отдельной ссылкой на действующую карточку услуги.',
      status: 'active', visibility: 'staff',
      data: {
        reportKind: accepted ? 'Сводка принятого учебного отчёта' : 'Учебная сверка регламента, без принятия работы',
        periodFrom: performedAt, periodTo: performedAt, performedAt, reportSummary: result, result,
        quantity, unit, responsible,
        acceptanceEvidence: accepted
          ? 'Принятый отчёт report-3065ff45-373c-4032-8256-605af4a6cb19 и его оригинал doc_260b4a23-3a29-4fba-8b3b-4a35caef293e. Сводка не является отдельным актом.'
          : 'Подшита учебная сводка. Приёмка, оплата и юридические подтверждения отсутствуют.',
        nextAction: 'Открыть связанную услугу и проверить очередное выполнение по действующему учебному регламенту.',
        nextDate,
        documentRefs: 'R10-WORKFLOW-' + key + '-SERVICE-REPORT.pdf', evidenceDate: trainingDate,
      },
    });
    ctx.document({
      key: 'R10-WORKFLOW-' + key + '-SERVICE-REPORT', entityId, linkedRecordIds: [id, serviceId],
      title, category: 'Отчёт по обслуживанию',
      body: [
        'QALA Atlas / Caspian training district / service record ' + key,
        'Recorded exercise date: ' + performedAt + '.',
        summary,
        'Follow-up: use the linked record of the same object and its maintained service.',
        'This file has no external delivery, real-world signature or payment.',
      ],
    });
  }
  for (const [key, question, summary, responsible] of decisionTopics) {
    const scopedReport = scopedReports.find(([reportKey]) => reportKey === key);
    const [, entityId, serviceId] = scopedReport;
    const id = 'CS29-R10-DECISION-' + key;
    const title = 'Учебный проект решения · ' + question.toLocaleLowerCase('ru');
    const housing = ['H1', 'H3', 'H4'].includes(key);
    ctx.create({
      id, parentId: entityId, typeId: 'hop_decision', name: title,
      description: 'Проект вопроса в учебном паспорте. Статус принятого решения не заявлен.',
      status: 'active', visibility: 'staff',
      data: {
        meetingForm: housing ? 'Проект для внутреннего учебного обсуждения' : 'Внутренний проект решения владельца объекта',
        noticeBasis: 'Подшит проект повестки. Извещения за пределы учебного пространства не отправлялись.',
        question,
        responsible: responsible + '; проверить учебную карточку после моделируемого обсуждения.',
        linkedEstimates: 'Связанный регламент ' + serviceId + '. Расходы, сметы и начисления этим проектом не утверждаются.',
        disputeNote: 'Проект открыт для уточнения в учебном сценарии; протокол принятия не оформлялся.',
      },
    });
    ctx.document({
      key: 'R10-WORKFLOW-' + key + '-DECISION-DRAFT', entityId, linkedRecordIds: [id, serviceId],
      title, category: 'Проект решения',
      body: [
        'QALA Atlas / draft for classroom discussion / object ' + key,
        summary,
        'Proposed next action: review the linked service record in the same object.',
        'No vote, decision adoption, signed protocol or commitment of funds occurred.',
      ],
    });
  }
}

function addWork(ctx) {
  const acceptanceKey='R10-WORKFLOW-H2-YARD-ACCEPTANCE';
  ctx.document({
    key:acceptanceKey,entityId:H2,workRef:workKey,linkedRecordIds:[reportCard,yardService],
    title:'Акт учебной приёмки контрольных точек двора Т-2',category:'Акт приёмки',
    body:['Synthetic exercise acceptance; two checkpoints, no real signatures or payments.'],
    narrative:'Акт фиксирует приёмку результата учебного задания по двум контрольным зонам двора Т-2. Акт прикладывается к той же работе и используется при её приёмке. Реальная исправность оборудования, оплата и подписание не заявляются.',
  });
  ctx.workflow({
    key: workKey, scope: H2, collection: 'works',
    identify: { entityId: H2, title: workTitle, source: trainingBasis },
    steps: [
      step({ action: 'work.create', work: {
        entityId: H2, title: workTitle, description: 'Тренировочная проверка двух контрольных зон двора Т-2 по местному регламенту.',
        status: 'planned', priority: 'normal', contractorId: 'ORG-KSK',
        dueDate, plannedAmount: null, actualAmount: 0,
        source: trainingBasis, serviceId: yardService,
      } }, 'planned'),
      step({ action: 'work.update', id: '$id', version: '$version', status: 'in_progress' }, 'in_progress'),
    ],
    final: { status: 'completed' },
  });
  ctx.workflow({
    key: 'R10-WORKFLOW-H2-YARD-WORK-REPORT', scope: H2, collection: 'workReports',
    identify: { entityId: H2, workId: workflowRecord(workKey), serviceId: yardService },
    steps: [
      step({
        action: 'work-report.save', workId: workflowRecord(workKey),
        workVersion: workflowVersion(workKey), version: 0,
        report: {
          periodFrom: trainingDate, periodTo: trainingDate, performedAt: trainingDate,
          summary: 'Разбор двух контрольных зон выполнен в учебной модели. Объём относится к зонам осмотра, а не к числу исправных устройств.',
          result: 'Перечень зон передан на проверку. Физический осмотр и приёмка работ в реальном доме не утверждаются.',
          quantity: 2, unit: 'контрольные зоны', documentIds: [sourceDocument(acceptanceKey)],
        },
      }, 'draft'),
      step({ action: 'work-report.submit', id: '$id', version: '$version', workVersion: workflowVersion(workKey) }, 'submitted'),
      step({
        action: 'work-report.review', id: '$id', version: '$version', workVersion: workflowVersion(workKey),
        decision: 'accept', acceptanceDocumentId: sourceDocument(acceptanceKey),
        comment: 'Принят учебный перечень двух контрольных точек двора Т-2. Приёмка относится к результату упражнения и не подтверждает исправность инженерных систем, завершение ремонта или оплату.',
      }, 'accepted'),
    ],
    final: { status: 'accepted' },
    after: [{ entityId: yardService, fields: { lastAcceptedService: trainingDate } }],
  });
}

function addRequests(ctx) {
  const accessTopic = 'Учебное обращение Т-2: контроль освещения прохода';
  const reserveTopic = 'Учебное обращение Т-4: сверка информации о входе';
  const submit = (entityId, title, text, clientSubmissionId) => ({
    action: 'request.submit', version: 0, clientSubmissionId,
    input: {
      entityId, kind: 'general', title, text,
      applicantRelation: 'other',
      relationBasis: 'QALA-R10 '+clientSubmissionId+' · Учебная проверка самим авторизованным оператором. Право собственности или представительства не заявляется.',
    },
  });
  ctx.workflow({
    key: 'R10-WORKFLOW-H2-REQUEST', scope: H2, collection: 'requests',
    identify: { entityId: H2, title: accessTopic, relationBasis: 'QALA-R10 83f96769-913e-4adc-8aad-d74d80ef37c2 · Учебная проверка самим авторизованным оператором. Право собственности или представительства не заявляется.' },
    steps: [
      step(submit(H2, accessTopic, 'Проверить полноту открытой учебной карточки дворового прохода: освещение, ориентиры и ответственный.', '83f96769-913e-4adc-8aad-d74d80ef37c2'), 'submitted'),
      step({
        action: 'request.assign', id: '$id', version: '$version', assigneeId: 'owner',
        dueDate, deadlineBasis: 'Внутренний контрольный срок учебного сценария.',
        reason: 'Владелец учебного пространства проверяет карточку и документы через свой аккаунт.',
      }, 'in_progress'),
      step({
        action: 'request.respond', id: '$id', version: '$version',
        text: 'В карточке Т-2 подтверждена связь с услугой двора и учебным перечнем двух контрольных зон. Обращение не является заявлением о неисправности и не закрывает работу.',
        documentIds: [sourceDocument(reportDocument)],
      }, 'answered'),
    ],
    final: { status: 'answered' },
  });
  ctx.workflow({
    key: 'R10-WORKFLOW-H4-REQUEST', scope: H4, collection: 'requests',
    identify: { entityId: H4, title: reserveTopic, relationBasis: 'QALA-R10 cf8c76a0-b3bf-4657-b23e-9173d61aed92 · Учебная проверка самим авторизованным оператором. Право собственности или представительства не заявляется.' },
    steps: [step(submit(H4, reserveTopic, 'Просьба подтвердить, где в учебном паспорте можно узнать о доступном входе. Ответственный ещё не назначен.', 'cf8c76a0-b3bf-4657-b23e-9173d61aed92'), 'submitted')],
    final: { status: 'submitted' },
  });
}

function addGovernance(ctx) {
  const meetingTitle = 'Учебное собрание Т-2: контроль общего прохода';
  const instructionTitle = 'Учебное поручение Т-2: подготовить маршрут проверки';
  ctx.document({
    key: meetingDocument, entityId: H2, linkedRecordIds: [yardService],
    title: 'Учебное уведомление и проект повестки Т-2', category: 'Материалы управления',
    body: [
      'QALA Atlas training notice / Building T-2',
      'Scheduled simulated meeting: 22 January 2027 at 10:00 Aktau time.',
      'Agenda 1: review the courtyard route and common lighting checkpoints.',
      'Agenda 2: review the timing and handover of an internal training task.',
      'The notice is stored in a restricted training workspace.',
      'There was no delivery to real owners, no vote and no signed protocol.',
    ],
  });
  ctx.workflow({
    key: 'R10-WORKFLOW-H2-MEETING', scope: H2, collection: 'governanceMeetings',
    identify: { entityId: H2, title: meetingTitle, basis: 'QALA-R10-WORKFLOW-H2-MEETING · Внутренний учебный сценарий по содержанию дворового прохода.' },
    steps: [
      step({ action: 'governance.meeting.save', version: 0, input: {
        entityId: H2, title: meetingTitle, initiator: 'management',
        initiatorName: 'Учебная служба управления Т-2',
        basis: 'QALA-R10-WORKFLOW-H2-MEETING · Внутренний учебный сценарий по содержанию дворового прохода.',
        format: 'in_person', scheduledAt: '2027-01-22T10:00:00+05:00', votingEndsAt: null,
        location: 'Учебный двор Т-2; документы в карточке дома.',
        agenda: '1. Уточнить две контрольные зоны. 2. Ознакомиться с планом осмотра.',
        noticeDate: trainingDate, noticeMethod: 'Внутренняя учебная карточка. Внешняя рассылка не выполнялась.',
        noticeDocumentIds: [sourceDocument(meetingDocument)],
        protocolDocumentId: null, protocolNumber: '', protocolDate: null,
        chair: '', secretary: '', decisions: '', publicationNote: '',
      } }, 'draft'),
      step({ action: 'governance.meeting.announce', id: '$id', version: '$version' }, 'announced'),
    ],
    final: { status: 'announced' },
  });
  ctx.workflow({
    key: 'R10-WORKFLOW-H2-INSTRUCTION', scope: H2, collection: 'governanceInstructions',
    identify: { entityId: H2, title: instructionTitle },
    steps: [
      step({ action: 'governance.instruction.save', version: 0, input: {
        entityId: H2, title: instructionTitle, kind: 'internal',
        description: 'Указать зоны прохода и контрольные точки освещения для моделируемого осмотра.',
        expectedResult: 'Дополненный перечень с привязкой к учебному плану. Ремонт, платежи и внешние согласования сюда не входят.',
        assigneeId: 'owner', dueDate, reviewDueDate: '2027-01-26', remindDays: 3,
        basis: 'Внутренняя учебная задача администратора по карточке Т-2.',
        documentIds: [sourceDocument(reportDocument)], meetingId: null,
        workId: workflowRecord(workKey),
        authorityName: '', authorityNumber: '', authorityDate: null, authorityDueDate: null,
      } }, 'draft'),
      step({ action: 'governance.instruction.issue', id: '$id', version: '$version' }, 'issued'),
    ],
    final: { status: 'issued' },
  });
}

function addPublication(ctx) {
  const title = 'Учебная публикация Т-2: что проверяется во дворе';
  ctx.workflow({
    key: 'R10-WORKFLOW-H2-PUBLICATION', scope: H2, collection: 'publications',
    identify: { entityId: H2, title },
    steps: [
      step({ action: 'publication.save', version: 0, publication: {
        entityId: H2, title, summary: 'Две контрольные зоны и учебный календарь Т-2.',
        body: 'Этот материал предназначен для внутреннего обучения. Перечень относится к подходу к подъезду и дворовым светильникам. Он не подтверждает исправность, ремонт, голосование или оплату.',
        coverDocumentId: null, documentIds: [sourceDocument(reportDocument)], visibility: 'staff',
        source: trainingBasis,
      } }, 'draft'),
      step({
        action: 'publication.status', id: '$id', version: '$version', status: 'published',
        reason: 'Опубликовано в ограниченной учебной области без внешней рассылки.',
      }, 'published'),
    ],
    final: { status: 'published' },
  });
}

function addCalendar(ctx) {
  const title = 'Учебный ежемесячный осмотр прохода Т-2';
  ctx.workflow({
    key: 'R10-WORKFLOW-H2-CALENDAR', scope: H2, collection: 'recurringPlans',
    readRoute: calendarRoute, recordsPath: 'plans',
    identify: { entityId: H2, title, templateId: yardService },
    steps: [
      step({ action: 'save', revision: '$revision', version: 0, input: {
        organizationId: 'ORG-KSK', entityId: H2, templateId: yardService, title,
        description: 'Учебный график осмотра общего прохода и дворового освещения.',
        frequency: 'monthly', interval: 1, startDate: '2027-01-12', endDate: '2027-03-12',
        weekdays: [], monthDay: 12, executorId: null, reviewerId: null, reviewerDeputyId: null,
      } }, 'draft', '/api/calendar'),
      step({
        action: 'status', revision: '$revision', id: '$id', version: '$version', status: 'active',
        reason: 'Активирован моделируемый график. Это пользовательский плановый срок, а не юридический контроль.',
      }, 'active', '/api/calendar'),
    ],
    final: { status: 'active' },
  });
}

function addRegulatory(ctx) {
  ctx.document({
    key: safetyDocument, entityId: H2, linkedRecordIds: [yardService],
    title: 'Учебные материалы проверки путей выхода Т-2', category: 'Акт осмотра',
    body: [
      'QALA Atlas training evidence / Building T-2 / 10 December 2026',
      'Internal preparation: identify the exit route and the source maintenance records.',
      'The exercise covers the common entrance and the access walkway.',
      'The source is a synthetic workspace record and does not certify fire safety.',
      'No notice was delivered externally. There is no real signature or approval.',
    ],
  });
  ctx.workflow({
    key: 'R10-WORKFLOW-H2-REGULATORY', scope: H2, collection: 'regulatoryCases',
    identify: { entityId: H2, triggerDate: trainingDate, deadlineBasis: 'Внутренний график учебной проверки пути выхода Т-2.' },
    steps: [
      step({ action: 'regulatory.create', input: {
        entityId: H2, ruleId: 'fire-safety', period: '', triggerDate: trainingDate,
        dueDate, deadlineBasis: 'Внутренний график учебной проверки пути выхода Т-2.',
        internalDueDate: '2027-01-20',
        applicabilityBasis: 'Общая входная зона учебного Т-2 и связанный проход включены в проект проверки.',
        details: 'Подготовить учебные материалы по локальной схеме. Документ не является заключением о безопасности.',
        responsibleOrganizationId: 'ORG-KSK', instructionId: null,
        workId: null, meetingId: null, remindDays: 3,
      } }, 'open'),
      step({
        action: 'regulatory.advance', id: '$id', version: '$version', step: 'prepare',
        comment: 'В учебном пространстве собраны материалы. Внешняя передача и закрытие не выполнялись.',
        occurredOn: trainingDate, documentIds: [sourceDocument(safetyDocument)],
      }, 'prepared'),
    ],
    final: { status: 'prepared' },
  });
}
