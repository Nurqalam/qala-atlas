/**
 * Evidence of source access on a particular day, not a certification of the law,
 * the latest consolidated edition, or compliance of any house or organisation.
 * Keep these dates separate from RegulatorySource.checkedAt and rule versions.
 */
export const SOURCE_REVIEW_DATE = '2026-12-01';

export type SourceReviewOutcome = 'technical_unavailable' | 'partial' | 'verified';

export interface SourceReview {
  sourceId: string;
  checkedOn: string;
  outcome: SourceReviewOutcome;
  scopeNote: string;
  url: string;
  evidenceUrls: readonly string[];
}

/**
 * verified: the complete artifact at url was readable; only the stated scope was checked.
 * partial: official indexed excerpts/metadata or a separate official copy were readable.
 * technical_unavailable: no usable primary text was obtained during this review.
 */
export const sourceReviewCatalog: SourceReview[] = [
  {
    sourceId: 'housing-law', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/Z970000094_',
    scopeNote: 'Текст портала недоступен для повторного чтения. Прочитаны индексированные официальные фрагменты главы 7 и статьи 46, а также реквизиты изменения от 14.09.2026. Полная актуальная редакция закона не прочитана; отсутствие последующих изменений не подтверждено.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/Z970000094_', 'https://old.adilet.zan.kz/rus/docs/Z970000094_/info', 'https://old.adilet.zan.kz/eng/docs/Z970000094_/compare'],
  },
  {
    sourceId: 'housing-reform-2025', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/Z2500000207',
    scopeNote: 'Текст портала недоступен для повторного чтения. В официальном поисковом индексе прочитаны реквизиты закона № 207-VIII и фрагменты изменений об отчётности и запросе документов. Полный акт и вся история вступления положений в силу повторно не проверены.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/Z2500000207', 'https://adilet.zan.kz/kaz/docs/Z2500000207'],
  },
  {
    sourceId: 'meeting-report-rules', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/V2000020283',
    scopeNote: 'Полный текст портала недоступен для повторного чтения. В официальном индексе доступны реквизиты и фрагменты с изменениями № 380/2025 и № 358/2026. Все формы, вопросы голосования и действующая редакция целиком не сверены.',
    evidenceUrls: ['https://adilet.zan.kz/rus/docs/V2000020283', 'https://old.adilet.zan.kz/rus/docs/V2000020283/info', 'https://old.adilet.zan.kz/rus/docs/V2000020283/history'],
  },
  {
    sourceId: 'meeting-report-2026', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/V2600039329',
    scopeNote: 'Текст портала недоступен для повторного чтения. Официальный индекс подтверждает приказ № 358 от 16.07.2026, регистрацию № 39329 и приложение 8 с формой месячного отчёта. Полный состав полей обеих форм и публикационная карточка в этом просмотре не прочитаны.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/V2600039329', 'https://old.adilet.zan.kz/kaz/docs/V2600039329/compare'],
  },
  {
    sourceId: 'management-rules', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/V1500010528',
    scopeNote: 'Полный текст портала недоступен для повторного чтения. Прочитаны индексированные реквизиты и отдельные акты № 80/2026 и № 363/2026. Карточка содержит дату 01.07.2026 и пометку об исправлении ошибки, тогда как найдено июльское изменение; полная консолидация требует отдельной сверки.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/V1500010528/info', 'https://old.adilet.zan.kz/rus/docs/V2600038099', 'https://adilet.zan.kz/kaz/docs/V2600039326'],
  },
  {
    sourceId: 'management-inspection-2026', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/V2600039379',
    scopeNote: 'Текст портала недоступен для повторного чтения. В официальном индексе прочитаны реквизиты совместного приказа № 364/112 и фрагменты приложения 3 о документах отчётности, осмотрах и квалификации. Весь проверочный лист и его применимость конкретному субъекту не проверены.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/V2600039379'],
  },
  {
    sourceId: 'annual-estimate', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/V2000020284',
    scopeNote: 'Текст портала недоступен для повторного чтения. Прочитаны официальные индексированные реквизиты и начальные положения методик в редакции № 381 от 22.09.2025. Полные формулы, приложения и отдельный местный минимум взноса Актау повторно не проверены.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/V2000020284'],
  },
  {
    sourceId: 'housing-digital-rules', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/V2000020245',
    scopeNote: 'Полный текст портала недоступен для повторного чтения. Индекс первичного источника содержит редакцию № 129/2026 с датой введения 12.07.2026 и фрагмент о машиночитаемых отчётах и передаче через интеграцию. Полный текст требований и фактическое подключение платформы не подтверждены.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/V2000020245', 'https://old.adilet.zan.kz/rus/docs/V2000020245/info', 'https://old.adilet.zan.kz/rus/docs/V2600038228'],
  },
  {
    sourceId: 'personal-data', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/Z1300000094',
    scopeNote: 'Текст портала недоступен для повторного чтения. Прочитаны индексированные официальные фрагменты статьи 12 о размещении базы, статьи 25 и метаданные изменения от 14.09.2026. Полная редакция закона, все основания обработки и применимость к инфраструктуре платформы повторно не проверены.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/Z1300000094', 'https://old.adilet.zan.kz/rus/docs/Z1300000094/info', 'https://old.adilet.zan.kz/rus/docs/V2400034919'],
  },
  {
    sourceId: 'digital-code', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/K2600000255',
    scopeNote: 'Полный текст основного источника недоступен для повторного чтения. Дополнительная официальная PDF-копия на gov.kz читается полностью (55 страниц); просмотрены статьи 61, 62 и 106. Путь копии датирован 21.07.2026, а карточка акта указывает изменение 23.07.2026: актуальная консолидация этой копии не подтверждена.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/K2600000255', 'https://old.adilet.zan.kz/rus/docs/K2600000255/info', 'https://www.gov.kz/api/v1/public/assets/2026/7/21/6ac0915a6e68e617a3dc56721f4e816d_original.270072.pdf'],
  },
  {
    sourceId: 'cybersecurity', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/Z1500000418',
    scopeNote: 'Текст портала недоступен для повторного чтения. Прочитаны индексированные реквизиты действующего наименования «О кибербезопасности», фрагменты статей 50 и 54-1 и дата изменения 25.08.2026. Полный текст и классификация конкретной системы не проверены.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/Z1500000418', 'https://old.adilet.zan.kz/rus/docs/Z1500000418/info'],
  },
  {
    sourceId: 'aktau-utilities', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/G22MA20216A',
    scopeNote: 'Текст портала недоступен для повторного чтения. Первичная карточка подтверждает вид акта: постановление акимата города Актау № 02-02/16 от 13.01.2022; ошибочное слово «решение» в названии каталога исправлено. Прочитаны индексированные реквизиты изменения 20.03.2025 и фрагменты новой редакции правил; полный актуальный текст не прочитан.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/G22MA20216A/info', 'https://adilet.zan.kz/rus/docs/G25MA11078A'],
  },
  {
    sourceId: 'national-utilities', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/V2000020542',
    scopeNote: 'Текст портала недоступен для повторного чтения. В официальном индексе прочитаны реквизиты приказа № 249, изменение № 336 от 29.08.2025 и фрагменты об услугах, приборах и общем имуществе. Полная редакция и договорные условия конкретной услуги не проверены.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/V2000020542', 'https://adilet.zan.kz/rus/docs/V2000020542/info', 'https://old.adilet.zan.kz/rus/docs/V2500036782/history'],
  },
  {
    sourceId: 'metrology', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/Z000000053_',
    scopeNote: 'Текст портала недоступен для повторного чтения. Прочитан официальный индексированный фрагмент статьи 19 о поверке и карточка с датой изменения 25.08.2026. Полная редакция и межповерочные интервалы конкретных приборов не проверены.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/Z000000053_', 'https://old.adilet.zan.kz/rus/docs/Z000000053_/info'],
  },
  {
    sourceId: 'gas-supply', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/Z1200000532',
    scopeNote: 'Текст портала недоступен для повторного чтения. Прочитан официальный индексированный фрагмент статьи 19 о состоянии систем, договорах и обслуживании. Полная редакция закона, состав оборудования и полномочия обслуживающей организации не проверены.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/Z1200000532'],
  },
  {
    sourceId: 'lift-rules', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/V1400010332',
    scopeNote: 'Текст портала недоступен для повторного чтения. Прочитаны индексированные реквизиты и отдельные положения главы 5, включая документацию и эксплуатацию лифтов. Весь акт, все последующие изменения и документы конкретного лифта не сверены.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/V1400010332'],
  },
  {
    sourceId: 'lift-tr', checkedOn: SOURCE_REVIEW_DATE, outcome: 'verified',
    url: 'https://eec.eaeunion.org/upload/medialibrary/203/P_824_1.pdf',
    scopeNote: 'Полный текст именно указанного PDF ЕЭК доступен (22 страницы); просмотрены статьи 4 и 6, включая периодическое освидетельствование. Консолидированная редакция со всеми изменениями не подтверждена. Статус означает чтение файла, а не актуальность всех норм или безопасность конкретного лифта.',
    evidenceUrls: ['https://eec.eaeunion.org/upload/medialibrary/203/P_824_1.pdf', 'https://docs.eaeunion.org/documents/200/635/', 'https://docs.eaeunion.org/documents/338/4874/'],
  },
  {
    sourceId: 'fire-rules', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/V2200026867',
    scopeNote: 'Текст портала недоступен для повторного чтения. В официальном индексе прочитаны пункт 12, фрагменты пунктов 32–36 и реквизиты изменения 25.08.2026. Полная редакция, проектные решения и применимость к конкретному зданию не проверены.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/V2200026867', 'https://old.adilet.zan.kz/rus/docs/V2200026867/info'],
  },
  {
    sourceId: 'consumer-rights', checkedOn: SOURCE_REVIEW_DATE, outcome: 'partial',
    url: 'https://old.adilet.zan.kz/rus/docs/Z100000274_',
    scopeNote: 'Текст портала недоступен для повторного чтения. Прочитан официальный индексированный текст статьи 42-4(2) об ответе при несогласии с претензией. Полная актуальная редакция закона и квалификация конкретного обращения не проверены.',
    evidenceUrls: ['https://old.adilet.zan.kz/rus/docs/Z100000274_'],
  },
];
