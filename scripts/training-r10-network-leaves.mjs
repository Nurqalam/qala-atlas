const houses = ['H1','H2','H3','H4'];
const buildings = [...houses,'SHOP','OFFICE'];
const labels = {H1:'Т-1',H2:'Т-2',H3:'Т-3',H4:'Т-4',SHOP:'Магазин',OFFICE:'Офис',UTILITY:'Технический узел'};
const ownerIds = {H1:'ORG-KSK',H2:'ORG-KSK',H3:'ORG-OSI',H4:'ORG-H4',SHOP:'ORG-SHOP',OFFICE:'ORG-OFFICE',UTILITY:'ORG-KSK'};

/** Populate named asset roles while preserving all existing map shapes and IDs. */
export function networkLeavesR10(ctx) {
  const byId = new Map(ctx.baseline.entities.map(row=>[row.id,row]));
  const documents = new Map();
  const root = site=>'CS28-'+site;
  function approved(id,site,type) {
    const row = byId.get(id);
    if (row?.parentId!==root(site)||row.typeId!==type||row.data.geo_dataset_kind!=='training'||row.data.syntheticFixtureKey!==id) {
      throw new Error('R10 network leaf source changed: '+id);
    }
    return row;
  }
  function describe(site,id,line) {
    const section = documents.get(site) ?? {ids:[],contents:[]};
    if (!section.ids.includes(id)) section.ids.push(id);
    section.contents.push(line);
    documents.set(site,section);
  }
  function add(site,short,name,assetKind,resource,anchor,details) {
    const id = 'CS29-R10-NET-'+site+'-'+short;
    const related = approved(anchor,site,'hop_network_asset');
    ctx.create({
      id,parentId:root(site),typeId:'hop_network_asset',name:name+' · '+labels[site],
      description:'Учебная карточка отдельной функции на существующей схеме. Родственный узел и его геометрия сохранены.',
      data:{
        assetKind,resource,location:details.location,material:details.material,capacity:details.capacity,
        pressureVoltage:details.pressureVoltage ?? related.data.pressureVoltage,
        ...(details.diameter===undefined ? {} : {diameter:details.diameter}),
        ...(details.length===undefined ? {} : {length:details.length}),
        testDate:related.data.testDate,commissioned:related.data.commissioned,
        nextInspection:related.data.nextInspection,condition:'Рабочее учебное состояние; при изменении схемы требуется повторная сверка.',
        isolationPoints:details.isolation,upstream:anchor,downstream:root(site),
        responsibilityBoundary:'Собственный контур '+labels[site]+'. Общерайонная магистраль в эту карточку не входит.',
        maintenance:'Осмотр маркировки, доступа и состояния при плановом обслуживании. Ответственная организация: '+ownerIds[site]+'.',
        emergencyProcedure:'Ограничить доступ к участку и передать учебное обращение ответственной организации.',
        documentRefs:'R10-NET-LEAVES-'+site,evidenceDate:'2026-12-10',
      },
    });
    ctx.link({
      id:id+'-EXISTING',fromId:id,toId:anchor,type:'serves',
      label:'Связанный элемент существующей инженерной схемы',
    });
    describe(site,id,name+': '+details.location+' '+details.material+' '+details.capacity+' Связанный объект существующей схемы: '+anchor+'.');
  }
  for (const [typeId,id,site,assetKind,text] of [
    ['equipment','CS29-E31-OFFICE-FIRE-TANK','OFFICE','reservoir','Пожарный резервуар офиса: выделенный бак 20 м³, габариты 4×2,5×2 м; сохранены исходные ID и положение.'],
    ['network','CS29-TRUNK-SEWER','UTILITY','pipe','Общая самотёчная магистраль DN200: карта и оконечные точки остаются прежними.'],
  ]) {
    approved(id,site,typeId);
    if (!ctx.baseline.types.find(type=>type.id===typeId)?.fields.some(field=>field.key==='assetKind')) {
      ctx.field(typeId,{key:'assetKind',label:'Вид инженерного элемента',type:'text',section:'technical'});
    }
    ctx.patch(id,{assetKind});
    describe(site,id,text);
  }
  for (const site of buildings) {
    const household = houses.includes(site);
    const electrical = 'CS29-NODE-'+site+'-ELECTRIC-ENTRY';
    const access = approved(electrical,site,'hop_network_asset');
    add(site,'ELECTRIC-INLET','Граница электрического ввода','Ввод','Электроснабжение',electrical,{
      location:'Граница кабельного ввода перед вводным щитом.',material:access.data.material,capacity:access.data.capacity,
      isolation:'Вводной аппарат собственного щита. Диаметр трубы к кабельной линии не применяется.',
    });
    if(site!=='OFFICE'){
      const anchor='NET-'+site+'-INLET', inlet=approved(anchor,site,'hop_network_asset');
      const sectionLength={H1:14,H2:16,H3:18,H4:12,SHOP:9}[site];
      add(site,'WATER-PIPE','Распределительный водопровод после ввода','Трубопровод','Водоснабжение',anchor,{
        location:'Собственный горизонтальный участок от узла ввода до первого разветвления.',
        material:'Полиэтилен ПЭ100 для холодной воды. Стыки на заводских фитингах.',
        diameter:inlet.data.diameter,length:sectionLength,
        capacity:'Учебная экспликация: внутренний участок '+sectionLength+' м, диаметр '+inlet.data.diameter+' мм. Параметры схемы ввода учтены отдельно.',
        isolation:'Отсечение на собственном вводе до ответвления. Осмотр согласно ведомости.',
      });
    }
    const outlet = household ? 'NET-'+site+'-SEWER' : 'CS29-NET-'+site+'-SEWER';
    const line = approved(outlet,site,'hop_network_asset');
    add(site,'SEWER-PIPE','Внутренний горизонтальный коллектор','Трубопровод','Канализация',outlet,{
      location:'Внутренний сборный участок перед существующим самотёчным выпуском.',material:line.data.material,diameter:line.data.diameter,
      length:{H1:16,H2:14,H3:19,H4:12,SHOP:11,OFFICE:17}[site],
      capacity:'Пропускная способность ограничена действующим выпуском '+line.data.capacity+'.',
      isolation:'Доступ через ревизию перед выпуском. Длина участка дана отдельно по учебной экспликации.',
    });
  }
  for (const site of houses) {
    const heat = 'CS29-NODE-'+site+'-HEAT-ENTRY';
    const inlet = approved(heat,site,'hop_network_asset');
    const riser = 'CS29-E31-'+site+'-RISERS-HEAT-E1';
    add(site,'HEAT-INLET','Граница теплового ввода','Ввод','Теплоснабжение',heat,{
      location:'Первичная сторона собственного теплового узла.',material:inlet.data.material,capacity:inlet.data.capacity,diameter:inlet.data.diameter,
      isolation:'Граница до запорной арматуры первичного контура.',
    });
    add(site,'HEAT-RADIATOR','Отопительный прибор общих зон','Отопительный прибор','Теплоснабжение',riser,{
      location:'Лестничная площадка первого подъезда; местный прибор общего помещения.',
      material:'Стальной панельный прибор с защитным покрытием и стальной подводкой.',
      capacity:'Учебная паспортная мощность 1,2 кВт; не суммируется с мощностью теплового ввода.',
      isolation:'Местный кран подводки. Диаметр корпуса прибора не задаётся.',
    });
    add(site,'HEAT-VALVE','Регулирующая арматура отопления','Запорная и регулирующая арматура','Теплоснабжение',riser,{
      location:'Балансировочный клапан ветви первого подъезда.',
      material:'Латунный корпус с маркировкой настройки и стальной подводкой.',diameter:25,
      capacity:'Соответствует DN25 связанного парного стояка; значение настройки берётся из ведомости.',
      isolation:'Запорный элемент ветви перед регулирующей арматурой.',
    });
  }
  add('H1','GAS-INLET','Учебная граница газового ввода','Ввод','Газоснабжение','CS29-NODE-H1-GAS-ENTRY',{
    location:'На границе своего здания возле существующего вводного запорного узла.',
    material:'Стальная труба и наружная антикоррозионная защита.',diameter:50,capacity:'Учебная граница потока 25 м³/ч.',
    isolation:'Запорный узел относится только к учебному вводу Т-1.',
  });
  add('UTILITY','SEWER-PUMP','Переносной дренажный насос обслуживания','Насос','Канализация','CS29-NODE-UTILITY-SEWER',{
    location:'Хранение у технического узла для отдельной учебной работы на изолированном участке.',
    material:'Корпус из нержавеющей стали и отдельный гибкий отвод.',
    capacity:'Учебный переносной насос до 5 м³/ч. Постоянной насосной станции в самотёчной схеме нет.',
    pressureVoltage:'Отдельное питание 230 В при плановом подключении учебного оборудования.',
    isolation:'Стационарного подключения к самотёчной сети нет.',
  });
  for (const [site,id,width,height,flow,speed] of [
    ...houses.map(site=>[site,'NET-'+site+'-VENT',400,400,800,'1,39']),
    ['OFFICE','CS29-NET-OFFICE-VENT-DUCT',600,400,4000,'4,63'],
    ['OFFICE','CS29-OFFICE-VENT-OUTLET',600,400,4000,'4,63'],
  ]) {
    const profile = approved(id,site,'hop_network_asset');
    const section = 'Учебное прямоугольное сечение '+width+'×'+height+' мм; '+flow+' м³/ч, скорость около '+speed+' м/с.';
    ctx.patch(id,{material:profile.data.material+' '+section});
    describe(site,id,profile.name+': '+section+' Круглый диаметр неприменим.');
  }
  for (const [site,{ids,contents}] of documents) {
    ctx.document({
      key:'R10-NET-LEAVES-'+site,entityId:root(site),linkedRecordIds:ids,
      title:'Учебная ведомость инженерных элементов · '+labels[site],category:'Учебное инженерное досье',
      body:['Учебный район Каспия. Ведомость от 10.12.2026.',...contents,
        'Контуры и привязки карты сохранены. Длины внутренних участков относятся к вымышленной учебной экспликации. Положение на общей карте из них не выводится.',
        'Новых приборов в разделе «Прочие приборы» нет: установленные учётные приборы относятся к заявленным ресурсам.',
      ],
    });
  }
}
