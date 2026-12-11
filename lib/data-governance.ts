import { ApiError } from './api-error.ts';

export type DocumentDataClass = 'public_source' | 'operational' | 'personal';

export const DOCUMENT_DATA_CLASSES = [
  { value: 'public_source', label: 'Опубликованный источник без персональных данных', description: 'Укажите публикацию или документ, на основании которого материал можно использовать.' },
  { value: 'operational', label: 'Рабочий документ без персональных данных', description: 'Материал для сотрудников или участников с доступом к объекту.' },
  { value: 'personal', label: 'Содержит персональные данные', description: 'Загрузка пока недоступна: условия хранения и обработки не подтверждены.' },
] as const satisfies ReadonlyArray<{ value: DocumentDataClass; label: string; description: string }>;

/** Deployment facts, not a certificate or a scan of the uploaded content. */
export const DATA_POLICY = Object.freeze({
  status: 'unconfirmed',
  requiresUploadClassification: true,
  personalDataUploadsAllowed: false,
  storageJurisdictionConfirmed: false,
  classificationMethod: 'uploader_declaration',
  existingDocumentsClassified: false,
} as const);

export interface DocumentDataClassificationInput { dataClass?: unknown; source?: unknown }

/**
 * Validate an explicit uploader declaration before writing a new file.
 * This does not inspect bytes/text, detect personal data, verify the source,
 * grant access, or certify that any existing record is safe to publish.
 */
export function validateDocumentDataClass(input: DocumentDataClassificationInput, visibility: string): DocumentDataClass {
  const value = input.dataClass;
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
    throw new ApiError(422, 'DATA_CLASS_REQUIRED', 'Выберите состав данных в документе.');
  }
  if (typeof value !== 'string' || !DOCUMENT_DATA_CLASSES.some(option => option.value === value)) {
    throw new ApiError(422, 'DATA_CLASS_INVALID', 'Неизвестная категория данных документа.');
  }
  if (value === 'personal') {
    throw new ApiError(422, 'PERSONAL_DATA_DISABLED', 'Загрузка документов с персональными данными пока недоступна: условия их хранения и обработки не подтверждены.');
  }
  if (visibility === 'public' && value !== 'public_source') {
    throw new ApiError(422, 'PUBLIC_DATA_CLASS_REQUIRED', 'Для общего доступа выберите опубликованный источник без персональных данных и укажите основание использования.');
  }
  if (value === 'public_source' && (typeof input.source !== 'string' || !input.source.trim())) {
    throw new ApiError(422, 'SOURCE_BASIS_REQUIRED', 'Укажите источник и основание использования опубликованного материала.');
  }
  return value as DocumentDataClass;
}

export interface DataReadinessCheck {
  id: string;
  ruleId: string;
  title: string;
  status: 'unconfirmed' | 'not_connected';
  detail: string;
  evidence: readonly string[];
}

/** These items can be opened as cases; closing a case does not change deployment policy. */
export const dataReadinessChecks: readonly DataReadinessCheck[] = [
  {
    id: 'storage-and-processors', ruleId: 'privacy-local-storage', title: 'Размещение и обработчики', status: 'unconfirmed',
    detail: 'Территория хранения текущей базы, файлов и резервных копий документально не подтверждена.',
    evidence: ['Договоры с оператором и обработчиками', 'Подтверждённые регионы базы, файлов и резервных копий', 'Условия трансграничной передачи, если она предусмотрена'],
  },
  {
    id: 'processing-basis', ruleId: 'privacy-processing-basis', title: 'Цели и основания обработки', status: 'unconfirmed',
    detail: 'Для каждой категории персональных данных нужны цель, применимое основание и порядок работы с запросами человека.',
    evidence: ['Перечень данных и получателей по каждой цели', 'Согласие или применимое законное основание', 'Ответственный, сроки хранения, исправление и удаление'],
  },
  {
    id: 'incident-response', ruleId: 'privacy-incident', title: 'Реагирование на инцидент', status: 'unconfirmed',
    detail: 'Нужны ответственный, канал обращения и подтверждение уведомления уполномоченного органа при нарушении безопасности персональных данных.',
    evidence: ['Регламент и контакт ответственного', 'Журнал времени обнаружения и принятых мер', 'Порядок отправки и сохранения подтверждения уведомления'],
  },
  {
    id: 'signature-verification', ruleId: 'digital-signature', title: 'Проверка электронной подписи', status: 'not_connected',
    detail: 'Загрузка PDF и внутреннее согласование не выполняют проверку ЭЦП.',
    evidence: ['Подписанный электронный оригинал', 'Результат криптографической проверки и время проверки', 'Документ о полномочиях подписанта'],
  },
  {
    id: 'official-report-delivery', ruleId: 'housing-monthly-report', title: 'Передача отчётов во внешнюю систему', status: 'not_connected',
    detail: 'Формирование и хранение отчёта учитываются отдельно от его внешней отправки и приёма.',
    evidence: ['Договорённость об интеграции и применимый формат', 'Идентификатор отправки, адресат и дата', 'Квитанция о приёме либо причина отклонения'],
  },
  {
    id: 'security-acceptance', ruleId: 'cyber-launch-review', title: 'Категория системы и приёмка', status: 'unconfirmed',
    detail: 'Требования к испытаниям и аудиту определяются назначением системы, составом данных и интеграциями.',
    evidence: ['Обоснование применимой категории системы', 'Протоколы испытаний или аудита, когда они обязательны', 'Регламенты доступа, восстановления и реагирования'],
  },
];
