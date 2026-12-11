import type { Entity, FieldDefinition, ObjectTypeDefinition, Relation, WorkspaceState } from './contracts.ts';

const NOW='2026-11-26T09:00:00.000Z';
const SOURCE='Учебный набор QALA Atlas. Все объекты и значения вымышлены.';
const field=(key: string,label: string,type: FieldDefinition['type']='text',section: FieldDefinition['section']='technical',unit?: string): FieldDefinition=>({key,label,type,section,...(unit?{unit}:{})});
const type=(id:string,label:string,plural:string,icon:string,color:string,fields:FieldDefinition[]):ObjectTypeDefinition=>({id,label,plural,icon,color,fields,builtIn:true,version:1});
export function createSeedState(): WorkspaceState {
  const types:ObjectTypeDefinition[]=[
    type('city','Город','Города','Globe','#2563eb',[field('scope','Статус модели','text','overview')]),
    type('district','Район','Районы','Map','#6366f1',[field('area','Площадь территории','number','technical','га')]),
    type('block','Квартал','Кварталы','LayoutGrid','#64748b',[field('area','Площадь территории','number','technical','га')]),
    type('building','Жилой дом','Жилые дома','Building2','#3b82f6',[
      field('year','Год постройки','number'),field('commissioned','Ввод в эксплуатацию','date'),field('floors','Этажность','number'),field('apartments','Количество квартир','number'),field('entrances','Количество подъездов','number'),field('area','Общая площадь','number','technical','м²'),field('livingArea','Жилая площадь','number','technical','м²'),field('construction','Конструктивная схема'),field('walls','Материал стен'),field('roof','Тип кровли'),field('energyClass','Класс энергоэффективности'),field('accessibility','Доступная среда','text','condition'),field('inspectionDate','Последний осмотр','date','condition'),field('condition','Состояние','text','condition'),field('defects','Замечания','text','condition'),field('facadeMaterial','Материал фасада','text','facade'),field('facadeArea','Площадь фасада','number','facade','м²'),field('facadeInspection','Осмотр фасада','date','facade'),field('facadeCondition','Состояние фасада','text','facade'),field('waterConnection','Водоснабжение','text','utilities'),field('heatConnection','Отопление','text','utilities'),field('electricCapacity','Выделенная мощность','number','utilities','кВт'),field('gasConnection','Газоснабжение','text','utilities'),field('responsibilityBoundary','Граница обслуживания','text','utilities'),field('managementForm','Управление','text','overview'),field('ownerNote','Сведения о принадлежности','text','overview')]),
    type('entrance','Подъезд','Подъезды','DoorOpen','#7c8ff0',[field('number','Номер','number'),field('floors','Этажей','number'),field('accessibility','Доступ','text','condition')]),
    type('floor','Этаж','Этажи','Layers','#8b9fbd',[field('number','Номер этажа','number'),field('premises','Помещений','number')]),
    type('premise','Помещение','Помещения','DoorClosed','#94a3b8',[field('area','Площадь','number','technical','м²'),field('purpose','Назначение'),field('ownership','Принадлежность','text','overview')]),
    type('lift','Лифт','Лифты','ArrowUpDown','#8b5cf6',[field('model','Модель'),field('serial','Заводской номер'),field('year','Год установки','number'),field('capacity','Грузоподъёмность','number','technical','кг'),field('stops','Остановок','number'),field('lastInspection','Последний осмотр','date','condition'),field('nextInspection','Следующий осмотр','date','condition'),field('condition','Состояние','text','condition'),field('service','Регламент обслуживания','text','utilities'),field('ownership','Принадлежность','text','overview')]),
    type('meter','Прибор учёта','Приборы учёта','Gauge','#06b6d4',[field('resource','Ресурс','text','utilities'),field('serial','Заводской номер'),field('model','Модель'),field('unit','Единица измерения'),field('reading','Последнее показание','number','utilities'),field('readingDate','Дата показания','date','utilities'),field('verificationDate','Следующая поверка','date','condition'),field('coverage','Граница учёта','text','utilities'),field('sourceMode','Способ получения','text','utilities')]),
    type('network','Участок сети','Инженерные сети','Network','#0891b2',[field('resource','Ресурс','text','utilities'),field('length','Протяжённость','number','technical','м'),field('diameter','Диаметр','number','technical','мм'),field('material','Материал'),field('year','Год прокладки','number'),field('capacity','Мощность / пропускная способность'),field('boundary','Граница ответственности','text','utilities'),field('measurementSource','Источник геометрии'),field('condition','Состояние','text','condition')]),
    type('organization','Организация','Организации','BriefcaseBusiness','#0d9488',[field('role','Вид деятельности','text','overview'),field('contact','Контакт','text','overview'),field('hours','Часы работы','text','overview'),field('authority','Основание полномочий','text','overview')]),
    type('business','Коммерческий объект','Коммерческие объекты','Store','#f59e0b',[field('category','Категория','text','overview'),field('hours','Часы работы','text','overview'),field('contact','Контакт','text','overview'),field('accessibility','Доступность','text','condition'),field('occupancy','Размещение','text','overview')]),
    type('facility','Общественный объект','Общественные объекты','Landmark','#f97316',[field('purpose','Назначение'),field('year','Год ввода','number'),field('area','Площадь','number','technical','м²'),field('ownership','Принадлежность','text','overview')]),
    type('park','Зелёная территория','Зелёные территории','Trees','#22c55e',[field('area','Площадь','number','technical','м²'),field('vegetation','Озеленение'),field('care','Обслуживание','text','condition')]),
    type('structure','Конструкция','Конструкции','Layers3','#64748b',[field('material','Материал'),field('area','Площадь','number','technical','м²'),field('condition','Состояние','text','condition'),field('inspectionDate','Дата осмотра','date','condition')]),
    type('equipment','Оборудование','Оборудование','Settings2','#14b8a6',[field('model','Модель'),field('year','Год установки','number'),field('capacity','Параметры'),field('condition','Состояние','text','condition'),field('serviceDate','Следующее обслуживание','date','condition')]),
    type('courtyard','Объект благоустройства','Благоустройство','Fence','#65a30d',[field('purpose','Назначение'),field('area','Площадь','number','technical','м²'),field('condition','Состояние','text','condition')]),
  ];
  const entities:Entity[]=[];
  const add=(id:string,typeId:string,name:string,parentId:string|null,data:Entity['data']={},extra:Partial<Entity>={})=>{
    entities.push({id,typeId,name,parentId,description:'Демонстрационный объект. Сведения приведены для знакомства с возможностями платформы.',address:'Учебный город, квартал Самал',status:'active',visibility:'public',data,source:SOURCE,verified:false,updatedAt:NOW,version:1,...extra});
  };
  add('city-1','city','Учебный город',null,{scope:'Вымышленная модель для проектирования городской платформы'},{address:'Учебная территория'});
  add('district-1','district','Центральный район','city-1',{area:72},{address:'Учебный город'});
  add('block-samal','block','Квартал Самал','district-1',{area:8.4});
  const buildings=[
    [18,-38,-38,28,19,32,9,72],[19,-72,-38,20,28,38,12,96],[20,-38,-74,29,18,26,7,56],
    [21,38,-38,26,19,35,10,80],[22,74,-38,20,28,29,8,64],[23,38,-74,28,18,23,6,48],
    [24,-38,38,28,20,32,9,72],[25,-74,38,18,28,27,7,56],[26,38,38,28,20,35,10,80],[27,74,38,18,28,24,6,48]
  ];
  for(const [n,x,z,width,depth,height,floors,apartments] of buildings){
    add(`building-${n}`,'building',`Дом ${n} · квартал Самал`,'block-samal',{
      year:2011+(n%8),commissioned:`${2011+(n%8)}-09-01`,floors,apartments,entrances:2,area:Math.round(apartments*79.5),livingArea:Math.round(apartments*61.2),construction:'Монолитный каркас',walls:'Кирпич и газоблок',roof:'Плоская, мембранная',energyClass:'Учебный показатель B',accessibility:'Пандус у входа, лифт',inspectionDate:'2026-11-12',condition:n===18?'Требуется плановый ремонт отдельных элементов':'По учебному осмотру — работоспособное',defects:n===18?'Привод лифта № 2; локальные участки кровельного покрытия':'Критические дефекты в учебном наборе не отмечены',facadeMaterial:'Вентилируемый фасад, фиброцемент',facadeArea:Math.round(floors*246),facadeInspection:'2026-10-14',facadeCondition:n===18?'Запланирована герметизация межпанельных швов':'Учебное состояние — удовлетворительное',waterConnection:'Общая ветка В-01, ввод в подвале',heatConnection:'Тепловой узел ТП-01',electricCapacity:180,gasConnection:'Не предусмотрено учебной схемой',responsibilityBoundary:'Учебная граница: вводной узел дома; реальный акт не предоставлен',managementForm:'Учебная управляющая организация',ownerNote:'Общее имущество — учебная модель; реальные правообладатели не загружены'
    },{position:{x,z,width,depth,height},address:`Учебный город, квартал Самал, дом ${n}`,description:n===18?'Пилотный дом с подробным паспортом, двумя подъездами, общими сетями и историей обслуживания. Все записи учебные.':'Жилой дом учебного квартала. Связан с общими инженерными сетями и обслуживающими организациями.',status:n===18?'attention':'active'});
  }
  add('entrance-18-1','entrance','Подъезд 1','building-18',{number:1,floors:9,accessibility:'Вход с пандусом'});
  add('entrance-18-2','entrance','Подъезд 2','building-18',{number:2,floors:9,accessibility:'Вход с пандусом'});
  add('floor-18-1-1','floor','Этаж 1 · подъезд 1','entrance-18-1',{number:1,premises:4});
  add('floor-18-2-1','floor','Этаж 1 · подъезд 2','entrance-18-2',{number:1,premises:4});
  add('premise-18-a','premise','Помещение А · 64 м²','floor-18-1-1',{area:64,purpose:'Жилое помещение',ownership:'Данные собственника отсутствуют; учебный объект'},{visibility:'members'});
  add('premise-18-b','premise','Помещение Б · 78 м²','floor-18-2-1',{area:78,purpose:'Жилое помещение',ownership:'Данные собственника отсутствуют; учебный объект'},{visibility:'members'});
  add('premise-18-shop','premise','Нежилое помещение · 92 м²','floor-18-1-1',{area:92,purpose:'Торговля и услуги',ownership:'Реальный правообладатель не указан'});
  for(const [id,parent,label,attention] of [['lift-18-1','entrance-18-1','Лифт № 1',false],['lift-18-2','entrance-18-2','Лифт № 2',true],['lift-19-1','building-19','Лифт № 1 · дом 19',false]] as const){
    add(id,'lift',label,parent,{model:'Q-Lift Demo 630',serial:`DEMO-${id.toUpperCase()}`,year:2013,capacity:630,stops:9,lastInspection:'2026-11-18',nextInspection:'2026-12-18',condition:attention?'Запланирована замена привода':'Учебное состояние — работоспособное',service:'Ежемесячное техническое обслуживание',ownership:'Учебная запись общего имущества'},{status:attention?'attention':'active'});
  }
  const meters=[['meter-water-18','building-18','Вода · общедомовой прибор','Водоснабжение','м³',18425.7,'Весь дом 18, включая нежилые помещения'],['meter-heat-18','building-18','Тепло · общедомовой прибор','Теплоснабжение','Гкал',935.4,'Ввод дома 18'],['meter-electric-18','building-18','Электроэнергия · общий прибор','Электроснабжение','кВт·ч',187420,'Общие зоны дома 18'],['meter-water-a','premise-18-a','Вода · помещение А','Водоснабжение','м³',245.3,'Помещение А'],['meter-water-b','premise-18-b','Вода · помещение Б','Водоснабжение','м³',317.8,'Помещение Б'],['meter-water-19','building-19','Вода · общедомовой прибор','Водоснабжение','м³',22157.2,'Весь дом 19']] as const;
  for(const [id,parent,name,resource,unit,reading,coverage] of meters) add(id,'meter',name,parent,{resource,unit,reading,serial:`DEMO-${id}`,model:'Учебный прибор',readingDate:'2026-11-25',verificationDate:'2027-05-20',coverage,sourceMode:'Учебное показание, вручную'},{visibility:parent.startsWith('premise')?'members':'public'});
  add('network-water-1','network','Водопровод · ветка В-01','block-samal',{resource:'water',length:486,diameter:150,material:'Полиэтилен',year:2013,capacity:'Учебный участок: 32 м³/ч',boundary:'До вводных узлов домов',measurementSource:'Синтетическая схема, не геодезическая съёмка',condition:'Требуется обследование соединения у дома 22'},{position:{x:0,z:-14,width:180,depth:2,height:1},status:'attention'});
  add('network-heat-1','network','Теплосеть · контур Т-01','block-samal',{resource:'heat',length:620,diameter:200,material:'Сталь в теплоизоляции',year:2013,capacity:'Учебный участок: 1,8 Гкал/ч',boundary:'От теплового пункта до вводов домов',measurementSource:'Синтетическая схема',condition:'Учебное состояние — работоспособное'},{position:{x:0,z:14,width:180,depth:2,height:1}});
  add('network-electric-1','network','Электросеть · фидер Э-01','block-samal',{resource:'electric',length:740,material:'Кабель в земле',year:2015,capacity:'0,4 кВ · учебная схема',boundary:'От подстанции до вводных устройств',measurementSource:'Синтетическая схема',condition:'Учебное состояние — работоспособное'},{position:{x:14,z:0,width:2,depth:180,height:1}});
  add('facility-school','facility','Учебный общественный центр','block-samal',{purpose:'Общественное здание',year:2016,area:1450,ownership:'Вымышленный объект; сведения о праве не внесены'},{position:{x:38,z:76,width:44,depth:23,height:12}});
  add('facility-heat','facility','Тепловой пункт ТП-01','block-samal',{purpose:'Распределение тепла по кварталу',year:2013,area:148,ownership:'Учебная инфраструктурная организация'},{position:{x:83,z:76,width:15,depth:18,height:9},visibility:'staff'});
  add('park-samal','park','Сквер Самал','block-samal',{area:1860,vegetation:'Деревья, газоны, дорожки',care:'Сезонный уход и санитарная обрезка'},{position:{x:-36,z:76,width:43,depth:28,height:1}});
  add('park-north','park','Зелёная аллея','block-samal',{area:620,vegetation:'Линейные посадки',care:'Учебный график ухода'},{position:{x:0,z:-77,width:15,depth:29,height:1}});
  add('org-manager','organization','УК «Самал» · учебная','city-1',{role:'Управление домами и общим имуществом',contact:'Контакты реальной организации не внесены',hours:'Пн–пт, 09:00–18:00',authority:'Учебный договор DEMO-УП-01'});
  add('org-lift','organization','«Лифт-сервис» · учебная','city-1',{role:'Обслуживание лифтов',contact:'Реальные контакты не внесены',hours:'Учебная аварийная служба: круглосуточно',authority:'Учебный договор DEMO-Л-02'});
  add('org-water','organization','«Городские сети: вода» · учебная','city-1',{role:'Водоснабжение и водоотведение',contact:'Реальные контакты не внесены',hours:'Пн–пт, 09:00–18:00',authority:'Учебная запись поставщика'});
  add('org-heat','organization','«Городские сети: тепло» · учебная','city-1',{role:'Теплоснабжение',contact:'Реальные контакты не внесены',hours:'Пн–пт, 09:00–18:00',authority:'Учебная запись поставщика'});
  add('org-electric','organization','«Городские сети: энергия» · учебная','city-1',{role:'Электроснабжение',contact:'Реальные контакты не внесены',hours:'Пн–пт, 09:00–18:00',authority:'Учебная запись поставщика'});
  add('org-contractor','organization','«Квартал-ремонт» · учебная','city-1',{role:'Ремонт кровли и фасадов',contact:'Реальные контакты не внесены',hours:'Пн–сб, 09:00–18:00',authority:'Учебный договор DEMO-Р-04'});
  add('business-market','business','Магазин у дома · учебный','premise-18-shop',{category:'Продукты и товары повседневного спроса',hours:'08:00–22:00',contact:'Демонстрационная карточка без реальных контактов',accessibility:'Вход с уровня тротуара',occupancy:'Учебное размещение в нежилом помещении дома 18'},{position:{x:-38,z:-25,width:12,depth:6,height:4}});
  add('business-cafe','business','Кофейня в квартале · учебная','building-24',{category:'Кофейня',hours:'08:00–21:00',contact:'Демонстрационная карточка',accessibility:'Вход с пандусом',occupancy:'Учебное размещение на первом этаже'},{position:{x:-38,z:52,width:11,depth:6,height:4}});
  add('business-service','business','Мастерская · учебная','building-26',{category:'Бытовые услуги',hours:'10:00–19:00',contact:'Демонстрационная карточка',accessibility:'Отдельный вход',occupancy:'Учебное размещение'},{position:{x:38,z:52,width:12,depth:6,height:4}});
  add('roof-18','structure','Кровля дома 18','building-18',{material:'Полимерная мембрана',area:780,condition:'Локальные дефекты покрытия',inspectionDate:'2026-11-12'},{status:'attention'});
  add('facade-18','structure','Фасад дома 18','building-18',{material:'Фиброцементные панели',area:2214,condition:'Запланирована герметизация швов',inspectionDate:'2026-10-14'});
  add('basement-18','structure','Подвал и технический этаж','building-18',{material:'Железобетон',area:468,condition:'Учебное состояние — удовлетворительное',inspectionDate:'2026-11-12'},{visibility:'staff'});
  add('pump-18','equipment','Повысительный насос','basement-18',{model:'Pump DEMO-02',year:2016,capacity:'Учебная производительность 12 м³/ч',condition:'Работоспособное',serviceDate:'2026-12-09'},{visibility:'staff'});
  add('heat-unit-18','equipment','Узел отопления дома 18','basement-18',{model:'ИТП DEMO-18',year:2013,capacity:'Учебная мощность 0,3 Гкал/ч',condition:'Работоспособное',serviceDate:'2026-12-15'},{visibility:'staff'});
  add('power-18','equipment','Вводное устройство ВРУ-18','basement-18',{model:'ВРУ DEMO-18',year:2013,capacity:'180 кВт',condition:'Работоспособное',serviceDate:'2027-01-12'},{visibility:'staff'});
  add('playground-18','courtyard','Детская площадка','block-samal',{purpose:'Совместная территория домов 18 и 19',area:180,condition:'Запланирован сезонный осмотр'},{position:{x:-77,z:-74,width:22,depth:19,height:1}});
  add('lighting-18','courtyard','Освещение двора','block-samal',{purpose:'Освещение проходов и детской площадки',area:860,condition:'Одна опора требует обслуживания'});
  add('waste-18','courtyard','Контейнерная площадка','block-samal',{purpose:'Общая площадка домов 18–20',area:24,condition:'По учебному осмотру — исправное'});
  const relations:Relation[]=[];
  const link=(fromId:string,toId:string,t:Relation['type'],label:string)=>relations.push({id:`rel-${relations.length+1}`,fromId,toId,type:t,label,source:SOURCE,validFrom:'2026-01-01'});
  for(const [n] of buildings){
    link('org-manager',`building-${n}`,'maintains','Управляет домом');
    link('network-water-1',`building-${n}`,'supplies','Снабжает водой');
    link('network-heat-1',`building-${n}`,'supplies','Снабжает теплом');
    link('network-electric-1',`building-${n}`,'supplies','Снабжает электроэнергией');
  }
  link('org-water','network-water-1','maintains','Обслуживает водопровод'); link('org-heat','network-heat-1','maintains','Обслуживает тепловую сеть');link('org-electric','network-electric-1','maintains','Обслуживает электросеть');
  link('org-lift','lift-18-1','maintains','Обслуживает лифт');link('org-lift','lift-18-2','maintains','Обслуживает лифт');link('org-lift','lift-19-1','maintains','Обслуживает лифт');
  link('facility-heat','network-heat-1','supplies','Подаёт тепло в контур');
  for(const [id,parent] of meters) link(id,parent,'measures','Учитывает ресурс');
  link('business-market','premise-18-shop','located','Размещён в помещении');
  link('playground-18','building-18','serves','Общая детская площадка');link('playground-18','building-19','serves','Общая детская площадка');
  link('waste-18','building-18','serves','Контейнерная площадка');link('waste-18','building-19','serves','Контейнерная площадка');link('waste-18','building-20','serves','Контейнерная площадка');
  link('park-samal','building-24','adjacent','Прилегающая территория');link('building-18','building-19','adjacent','Соседний дом');link('org-manager','lighting-18','maintains','Обслуживает освещение');
  const works:WorkspaceState['works']=[
    {id:'work-lift-18',entityId:'lift-18-2',title:'Замена привода лифта № 2',description:'Учебная работа: диагностирован износ узла. Замена и проверка работы до приёмки.',status:'in_progress',priority:'high',contractorId:'org-lift',dueDate:'2026-12-05',plannedAmount:430000,actualAmount:0,acceptedAt:null,source:SOURCE,version:1},
    {id:'work-roof-18',entityId:'roof-18',title:'Локальный ремонт кровли',description:'Учебная смета на восстановление мембраны и примыканий.',status:'planned',priority:'normal',contractorId:'org-contractor',dueDate:'2027-04-20',plannedAmount:1420000,actualAmount:0,acceptedAt:null,source:SOURCE,version:1},
    {id:'work-facade-18',entityId:'facade-18',title:'Герметизация фасадных швов',description:'Учебный план: обследование и герметизация участков фасада.',status:'planned',priority:'normal',contractorId:'org-contractor',dueDate:'2027-05-30',plannedAmount:4200000,actualAmount:0,acceptedAt:null,source:SOURCE,version:1},
    {id:'work-water',entityId:'network-water-1',title:'Обследование соединения водопровода',description:'Учебное обследование участка у дома 22. Затронутые дома доступны через связи сети.',status:'planned',priority:'high',contractorId:'org-water',dueDate:'2026-12-02',plannedAmount:86000,actualAmount:0,acceptedAt:null,source:SOURCE,version:1},
    {id:'work-light',entityId:'lighting-18',title:'Замена светильника во дворе',description:'Учебная работа завершена, ожидает проверки и приёмки.',status:'acceptance',priority:'normal',contractorId:'org-electric',dueDate:'2026-11-28',plannedAmount:42000,actualAmount:0,acceptedAt:null,source:SOURCE,version:1},
    {id:'work-heat',entityId:'heat-unit-18',title:'Подготовка теплового узла',description:'Учебный пример принятой сезонной работы. Реальный акт отсутствует.',status:'completed',priority:'normal',contractorId:'org-heat',dueDate:'2026-10-15',plannedAmount:180000,actualAmount:180000,acceptedAt:'2026-10-14T11:00:00.000Z',source:SOURCE,version:3},
  ];
  const documents:WorkspaceState['documents']=[
    ['doc-passport','building-18','Паспорт дома · учебный образец','Паспорт','passport-demo.txt','public'],
    ['doc-management','building-18','Договор управления · учебная карточка','Договор','management-demo.txt','members'],
    ['doc-report','building-18','Финансовый отчёт · ноябрь 2026','Отчёт','finance-demo.txt','members'],
    ['doc-lift','lift-18-2','Паспорт лифта № 2 · учебный образец','Паспорт','lift-demo.txt','public'],
    ['doc-network','network-water-1','Схема водоснабжения · учебная','Схема','network-demo.txt','staff'],
    ['doc-inspection','roof-18','Осмотр кровли · учебная карточка','Осмотр','inspection-demo.txt','members'],
  ].map(([id,entityId,title,category,filename,vis])=>({id,entityId,title,category,filename,uploadedAt:'2026-11-20T10:00:00.000Z',validUntil:null,visibility:vis as 'public'|'members'|'staff',source:SOURCE,fileKey:null,mime:'text/plain',size:0,version:1,demo:true}));
  const tariffs:WorkspaceState['tariffs']=[
    {id:'tariff-water',entityId:'building-18',providerId:'org-water',service:'Холодная вода',rate:142.5,unit:'₸/м³',validFrom:'2026-01-01',validTo:null,category:'Учебная категория: население',basis:'Учебная ставка. Официальное решение не загружено.',demo:true},
    {id:'tariff-heat',entityId:'building-18',providerId:'org-heat',service:'Теплоснабжение',rate:4850,unit:'₸/Гкал',validFrom:'2026-01-01',validTo:null,category:'Учебная категория: население',basis:'Учебная ставка. Официальное решение не загружено.',demo:true},
    {id:'tariff-electric',entityId:'building-18',providerId:'org-electric',service:'Электроэнергия',rate:27.8,unit:'₸/кВт·ч',validFrom:'2026-01-01',validTo:null,category:'Учебная категория: общие зоны',basis:'Учебная ставка. Официальное решение не загружено.',demo:true},
    {id:'tariff-management',entityId:'building-18',providerId:'org-manager',service:'Содержание общего имущества',rate:65,unit:'₸/м² в месяц',validFrom:'2026-01-01',validTo:null,category:'Учебный взнос собственников',basis:'Учебный пример. Решение собрания отсутствует.',demo:true},
  ];
  const ledger:WorkspaceState['ledger']=[
    {id:'fin-1',entityId:'building-18',fund:'current',kind:'opening',amount:6800000,date:'2026-11-01',title:'Входящий остаток текущих средств',workId:null,source:SOURCE},
    {id:'fin-2',entityId:'building-18',fund:'current',kind:'income',amount:1600000,date:'2026-11-25',title:'Поступления взносов за период',workId:null,source:SOURCE},
    {id:'fin-3',entityId:'building-18',fund:'current',kind:'expense',amount:920000,date:'2026-11-25',title:'Учебные расходы на содержание',workId:null,source:SOURCE},
    {id:'fin-4',entityId:'building-18',fund:'current',kind:'commitment',amount:430000,date:'2026-11-26',title:'Обязательство по ремонту лифта',workId:'work-lift-18',source:SOURCE},
    {id:'fin-5',entityId:'building-18',fund:'current',kind:'commitment',amount:1420000,date:'2026-11-26',title:'Обязательство по ремонту кровли',workId:'work-roof-18',source:SOURCE},
    {id:'fin-6',entityId:'building-18',fund:'savings',kind:'opening',amount:12400000,date:'2026-11-01',title:'Накопления на начало периода',workId:null,source:SOURCE},
    {id:'fin-7',entityId:'building-18',fund:'savings',kind:'income',amount:960000,date:'2026-11-25',title:'Учебные накопительные поступления',workId:null,source:SOURCE},
    {id:'fin-8',entityId:'building-18',fund:'savings',kind:'commitment',amount:4200000,date:'2026-11-26',title:'Резерв по фасадным работам',workId:'work-facade-18',source:SOURCE},
  ];
  return {schemaVersion:1,revision:1,name:'QALA Atlas · учебный город',mode:'demo',entities,relations,types,works,documents,tariffs,ledger,audit:[
    {id:'audit-seed-1',entityId:null,action:'workspace.created',description:'Создана учебная модель города. Все объекты, документы и суммы вымышлены.',actor:'Учебный набор QALA Atlas',at:'2026-11-20T09:00:00.000Z'},
    {id:'audit-seed-2',entityId:'building-18',action:'entity.reviewed',description:'Добавлены учебные характеристики дома и связанные инженерные сети.',actor:'Учебный оператор',at:'2026-11-22T10:20:00.000Z'},
    {id:'audit-seed-3',entityId:'lift-18-2',action:'work.started',description:'Учебная работа по замене привода переведена в выполнение.',actor:'Учебная лифтовая организация',at:'2026-11-25T08:30:00.000Z'},
    {id:'audit-seed-4',entityId:'building-18',action:'finance.recorded',description:'Добавлены учебные остатки, поступления и отдельные обязательства. Банковское подключение отсутствует.',actor:'Учебный оператор',at:NOW},
  ]};
}
