// Add new service history through the normal service workflow, without editing earlier work or report rounds.
const performedAt = '2026-12-10';
const sites = [
  {
    key: 'H3-LIFT', entityId: 'LIFT-H3-01', serviceId: 'SVC-H3-LIFT', contractorId: 'ORG-LIFT',
    subject: 'Двери лифта Т-3', quantity: 3, unit: 'учебных контрольных цикла',
    summary: 'В учебном журнале смоделированы три цикла: открытие, закрытие и повторное открытие двери кабины по команде.',
    result: 'Для каждого из трёх циклов зафиксирован ожидаемый результат. Учебная приёмка касается полноты журнала, фактическую безопасность лифта не подтверждает.',
    evidence: 'Three simulated car-door checkpoints: opening, closing and reopening. Acceptance covers the completeness of the training log.',
  },
  {
    key: 'H4-ACCESS', entityId: 'CS28-H4', serviceId: 'SVC-H4-ACCESS', contractorId: 'ORG-H4',
    subject: 'Вход и пандус Т-4', quantity: 3, unit: 'контрольные точки маршрута',
    summary: 'По учебному паспорту сверены подход к входу, начало пандуса и освещение входной площадки. У дома нет лифта или подъёмной платформы.',
    result: 'Три точки маршрута внесены в учебный контрольный лист. Фактические уклоны, освещённость и нормативное соответствие не измерялись.',
    evidence: 'Three route checkpoints: approach, ramp entrance and lighting. No actual measurements or accessibility certification.',
  },
  {
    key: 'SHOP-WATER', entityId: 'CS28-SHOP', serviceId: 'SVC-SHOP-WATER', contractorId: 'ORG-SHOP',
    subject: 'Водяной ввод магазина Т-М1', quantity: 2, unit: 'позиции контрольного листа',
    summary: 'Сверены карточки собственной запорной арматуры на вводе и прибора коммерческого учёта магазина. Общедомовое потребление не входит в работу.',
    result: 'В журнале обозначены две позиции и граница ответственности магазина. Работа не создаёт нового показания, платежа или акта физической поверки.',
    evidence: 'Two shop-only checklist positions: inlet shutoff and water meter. No metering entry, supplier payment or inspection certificate.',
  },
  {
    key: 'OFFICE-HVAC', entityId: 'CS28-OFFICE', serviceId: 'SVC-OFFICE-HVAC', contractorId: 'ORG-OFFICE',
    subject: 'Приточная вентиляция офиса Т-Ю1', quantity: 2, unit: 'позиции контрольного листа',
    summary: 'В отдельном офисе сверены паспортные позиции приточного фильтра и точки контроля воздушного потока. Вентиляция магазина не входит в эту услугу.',
    result: 'В учебный журнал внесены две позиции. Замена фильтра и измерение фактического воздухообмена не заявлены.',
    evidence: 'Two office-only checkpoints: supply air filter and airflow monitoring point. No filter replacement or real airflow measurement.',
  },
  {
    key: 'UTILITY-RESERVE', entityId: 'CS28-UTILITY', serviceId: 'CS29-SERVICE-ENGINEERING-7', contractorId: 'ORG-KSK',
    subject: 'Резервное питание узла Т-У1', quantity: 2, unit: 'проверенные позиции журнала',
    summary: 'В паспорте узла Т-У1 найдены карточка генератора и контрольная запись автоматики резервного ввода. Задание относится только к техническому узлу.',
    result: 'Две позиции внесены в маршрут учебного обслуживания. Пуск под нагрузкой, переключение действующей сети и допуск оборудования не выполнялись.',
    evidence: 'Two utility-node entries: generator and automatic transfer controls. No energized switching, load test or operating clearance.',
  },
];

const step = (body,status) => ({body,expect:{status}});

export function acceptedServicesR10(ctx) {
  for (const site of sites) {
    const {key,entityId,serviceId,contractorId,subject,quantity,unit,summary,result,evidence} = site;
    const service = ctx.baseline.entities.find(record=>record.id===serviceId);
    if (!service || service.typeId !== 'hop_service_plan' || service.data.geo_dataset_kind !== 'training') {
      throw new Error('В закреплённом учебном профиле не найдена услуга ' + serviceId);
    }
    const workKey = 'R10-ACCEPTED-' + key + '-WORK';
    const documentKey = 'R10-ACCEPTED-' + key + '-ACT';
    const title = 'Учебное обслуживание · ' + subject;
    const source = 'QALA ' + workKey + ' · учебный результат, без реального выполнения и начисления.';
    const workId = '$ref:' + workKey;
    const workVersion = '$refVersion:' + workKey;
    const documentId = '$doc:' + documentKey;

    ctx.document({
      key:documentKey,entityId,workRef:workKey,linkedRecordIds:[serviceId],
      title:'Акт учебной приёмки · ' + subject,category:'Акт приёмки',
      narrative:summary + ' ' + result + ' Документ относится к этому учебному заданию и приложен к раунду приёмки. Подписи реальных лиц и денежные обязательства отсутствуют.',
      body:[
        'QALA Atlas training service acceptance record: ' + key + '.',
        'Exercise date: ' + performedAt + '; recorded quantity: ' + quantity + '.',
        evidence,
        'Result: accepted in the simulated workspace. No real signatures, safety certification, payment or legal effect.',
      ],
    });
    ctx.workflow({
      key:workKey,scope:entityId,collection:'works',
      identify:{entityId,title,source},
      steps:[
        step({action:'work.create',work:{
          entityId,title,description:summary,status:'planned',priority:'normal',contractorId,
          dueDate:performedAt,plannedAmount:null,actualAmount:0,source,serviceId,
        }},'planned'),
        step({action:'work.update',id:'$id',version:'$version',status:'in_progress'},'in_progress'),
      ],
      final:{status:'completed'},
    });
    ctx.workflow({
      key:'R10-ACCEPTED-' + key + '-REPORT',scope:entityId,collection:'workReports',
      identify:{entityId,workId,serviceId},
      steps:[
        step({action:'work-report.save',workId,workVersion,version:0,report:{
          periodFrom:performedAt,periodTo:performedAt,performedAt,summary,result,quantity,unit,documentIds:[documentId],
        }},'draft'),
        step({action:'work-report.submit',id:'$id',version:'$version',workVersion},'submitted'),
        step({action:'work-report.review',id:'$id',version:'$version',workVersion,decision:'accept',
          comment:'Принят результат именно учебного задания. ' + result,acceptanceDocumentId:documentId,
        },'accepted'),
      ],
      final:{status:'accepted'},
      ...(service.data.lastAcceptedService == null || service.data.lastAcceptedService === ''
        ? {after:[{entityId:serviceId,fields:{lastAcceptedService:performedAt}}]} : {}),
    });
  }
}
