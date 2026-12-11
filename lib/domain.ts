import { applyServiceWorkflowMutation, captureWorkPlan, serviceForWork } from './service-workflow.ts';
import { assertRelationGraph, assertLocatedHierarchy, RELATION_HISTORY_LIMIT } from './city-relations.ts';
import { accountingFields } from './training-utility-accounting.ts';
import { applyOperationsMutation, entityOperationsError, getCommitmentSettlements } from './operations.ts';
import { validateHouseOperationParent } from './house-operations-catalog.ts';
import { isWorkReferenceInScope, isHouseEntity, isWithinHouseScope } from './house-scope.ts';
import { assignmentForOrganization, validateOrganizationAssignment, organizationStructureError } from './organization-assignments.ts';
import { declaredDatasetKind, reportDatasetField, reportDatasetKind } from './report-dataset.ts';
import type { Entity, FieldDefinition, FieldValue, Mutation, ObjectTypeDefinition, Relation, WorkspaceState, WorkOrder, OrganizationAssignment } from './contracts.ts';

export class DomainError extends Error {
  code: 'VALIDATION' | 'NOT_FOUND' | 'CONFLICT';
  constructor(message: string, code: DomainError['code'] = 'VALIDATION') { super(message); this.name = 'DomainError'; this.code = code; }
}
const fail = (message: string, code: DomainError['code'] = 'VALIDATION'): never => { throw new DomainError(message, code); };
const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);
const sections = new Set(['overview','technical','utilities','condition','facade','finance','works','documents','relations','history']);
const statuses = new Set(['active','attention','planned','archived']);
const visibility = new Set(['public','members','staff']);
const relationTypes = new Set(['supplies','maintains','owns','measures','located','adjacent','serves']);
function record(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label}: ожидается объект.`);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) fail(`${label}: некорректный объект.`);
  for (const key of Object.keys(value as Record<string, unknown>)) if (forbiddenKeys.has(key)) fail(`${label}: недопустимое имя поля.`);
}
function text(value: unknown, label: string, max = 500, required = true): asserts value is string {
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max || /\u0000/.test(value)) fail(`${label}: укажите текст${required ? '' : ' (можно пустой)'} до ${max} символов.`);
}
function number(value: unknown, label: string, min = 0, max = 1e12): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(`${label}: число должно быть от ${min} до ${max}.`);
}
function date(value: unknown, label: string, optional = false) {
  if (optional && (value === undefined || value === null || value === '')) return;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(`${label}: требуется дата ГГГГ-ММ-ДД.`);
  const str = value as string;
  const parsed = new Date(`${str}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== str) fail(`${label}: дата не существует.`);
}
function keys(value: Record<string, unknown>, allowed: string[], label: string) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`${label}: неизвестное поле «${key}».`);
}
function assertEntity(state: WorkspaceState, id: unknown): Entity {
  if (typeof id !== 'string') fail('Не указан объект.');
  const entity = state.entities.find(e => e.id === id);
  return entity ?? fail('Объект не найден.', 'NOT_FOUND');
}
function assertType(state: WorkspaceState, id: unknown): ObjectTypeDefinition {
  const type = state.types.find(t => t.id === id);
  return type ?? fail('Тип объекта не найден.', 'NOT_FOUND');
}
function validateField(field: FieldDefinition) {
  record(field, 'Поле'); keys(field as unknown as Record<string, unknown>, ['key','label','type','section','unit','required','options'], 'Поле');
  text(field.key, 'Ключ поля', 64);
  if (!/^[a-z][a-zA-Z0-9_]*$/.test(field.key) || forbiddenKeys.has(field.key)) fail('Ключ поля должен начинаться с латинской буквы и содержать только буквы, цифры и _.');
  text(field.label, 'Название поля', 100);
  if (!['text','number','date','boolean','select'].includes(field.type)) fail('Неизвестный формат поля.');
  if (!sections.has(field.section)) fail('Неизвестный раздел поля.');
  if (field.unit !== undefined) text(field.unit, 'Единица измерения', 30, false);
  if (field.required !== undefined && typeof field.required !== 'boolean') fail('Признак обязательности должен быть логическим.');
  if (field.type === 'select') {
    if (!Array.isArray(field.options) || !field.options.length || field.options.length > 50) fail('У списка должно быть от 1 до 50 вариантов.');
    for (const option of field.options!) text(option, 'Вариант', 100);
    if (new Set(field.options).size !== field.options!.length) fail('Варианты не должны повторяться.');
  } else if (field.options !== undefined) fail('Варианты применяются только к полю-списку.');
}
function validateData(data: Record<string, FieldValue>, definition: ObjectTypeDefinition) {
  record(data, 'Характеристики');
  const allowed = new Map(definition.fields.map(f => [f.key,f]));
  for (const key of Object.keys(data)) if (!allowed.has(key) && key !== reportDatasetField.key) fail(`Поле «${key}» отсутствует в схеме типа. Сначала добавьте его в конструкторе.`);
  for (const field of definition.fields) {
    const value = data[field.key];
    if (value === null || value === undefined || value === '') { if (field.required) fail(`Заполните поле «${field.label}».`); continue; }
    if (field.type === 'number') number(value, field.label, -1e12);
    else if (field.type === 'boolean') { if (typeof value !== 'boolean') fail(`${field.label}: требуется логическое значение.`); }
    else if (field.type === 'date') date(value, field.label);
    else { text(value, field.label, 4000); if (field.type === 'select' && !field.options?.includes(value as string)) fail(`${field.label}: выберите допустимое значение.`); }
  }
}
function validateDatasetDeclaration(value: FieldValue | undefined) {
  if (value !== undefined && value !== null && value !== '' && !declaredDatasetKind(value)) fail('Недопустимый класс данных.');
}
function validateEntity(state: WorkspaceState, entity: Entity) {
  const definition = assertType(state, entity.typeId);
  text(entity.name, 'Название', 180); text(entity.description, 'Описание', 5000, false); text(entity.address, 'Адрес', 350, false); text(entity.source, 'Источник', 1000);
  if (!statuses.has(entity.status)) fail('Недопустимое состояние объекта.');
  if (!visibility.has(entity.visibility)) fail('Недопустимая видимость объекта.');
  if (entity.parentId !== null) {
    let parent: Entity | undefined = assertEntity(state, entity.parentId);
    const visited = new Set([entity.id]);
    while (parent) {
      if (visited.has(parent.id)) fail('Перемещение создаёт цикл в иерархии.');
      if (isHouseEntity(entity) && isHouseEntity(parent)) fail('Дом не может находиться внутри другого дома в иерархии.');
      visited.add(parent.id);
      parent = parent.parentId ? state.entities.find(e => e.id === parent!.parentId) : undefined;
    }
  }
  const parentError = validateHouseOperationParent(state, entity.typeId, entity.parentId);
  if (parentError) fail(parentError);
  const computed = accountingFields(state, entity);
  if (computed) entity.data = { ...entity.data, ...computed };
  validateData(entity.data, definition);
  const periodFields = entity.typeId === 'hop_service_report' ? ['periodFrom','periodTo'] : ['hop_service_plan','hop_business_service'].includes(entity.typeId) ? ['validFrom','validTo'] : null;
  if (periodFields) {
    const from = entity.data[periodFields[0]], to = entity.data[periodFields[1]];
    if (typeof from === 'string' && from && typeof to === 'string' && to && from > to) fail('Окончание периода не может быть раньше начала.');
  }
  if (entity.position !== undefined) {
    record(entity.position, 'Положение');
    keys(entity.position as unknown as Record<string,unknown>, ['x','z','width','depth','height','rotation'],'Положение');
    number(entity.position.x,'Координата X',-1e7,1e7); number(entity.position.z,'Координата Z',-1e7,1e7);
    number(entity.position.width,'Ширина',0.1,1e5); number(entity.position.depth,'Глубина',0.1,1e5); number(entity.position.height,'Высота',0.1,1e5);
    if (entity.position.rotation !== undefined) number(entity.position.rotation,'Поворот',-360,360);
  }
}
export function getChildren(state: WorkspaceState, entityId: string): Entity[] { return state.entities.filter(e => e.parentId === entityId); }
export function getDescendants(state: WorkspaceState, entityId: string): Entity[] {
  const result: Entity[] = []; const seen = new Set([entityId]); const queue = [entityId];
  while (queue.length) {
    const current = queue.shift();
    for (const entity of state.entities) if (entity.parentId === current && !seen.has(entity.id)) { seen.add(entity.id); result.push(entity); queue.push(entity.id); }
  }
  return result;
}
export function getRelatedEntities(state: WorkspaceState, entityId: string): {entity: Entity; relation: Relation; direction: 'in' | 'out'}[] {
  return state.relations.flatMap(relation => {
    const direction = relation.fromId === entityId ? 'out' : relation.toId === entityId ? 'in' : null;
    if (!direction) return [];
    const entity = state.entities.find(e => e.id === (direction === 'out' ? relation.toId : relation.fromId));
    return entity ? [{entity, relation, direction}] : [];
  });
}
export interface FinancialFundSummary {
  /** Arithmetic over entered records only; never a reconciled bank balance. */
  balance: number;
  commitments: number;
  available: number;
  hasEntries: boolean;
  hasCashEntries: boolean;
  hasOpening: boolean;
  entryCount: number;
  cashEntryCount: number;
  commitmentEntryCount: number;
  asOf: string | null;
  cashAsOf: string | null;
  commitmentsAsOf: string | null;
}

export function financialSummary(state: WorkspaceState, entityId?: string) {
  const house = entityId ? state.entities.find(entity => entity.id === entityId && isHouseEntity(entity)) : undefined;
  const ids = entityId === undefined ? null : new Set([entityId,...getDescendants(state,entityId).filter(entity => !house || isWithinHouseScope(state, entity.id, house.id)).map(e => e.id)]);
  const entries = state.ledger.filter(e => (!ids || ids.has(e.entityId)) && !e.voidedAt);
  const settlements = getCommitmentSettlements({ ledger: entries });
  const commitmentsById = new Map(entries.filter(entry => entry.kind === 'commitment').map(entry => [entry.id, entry]));
  const cents = (n: number) => Math.round(n * 100);
  const emptyFund = (): FinancialFundSummary => ({balance:0,commitments:0,available:0,hasEntries:false,hasCashEntries:false,hasOpening:false,entryCount:0,cashEntryCount:0,commitmentEntryCount:0,asOf:null,cashAsOf:null,commitmentsAsOf:null});
  const sums = {current:emptyFund(),savings:emptyFund()};
  const newest = (previous: string | null, next: string) => previous === null || next > previous ? next : previous;
  let income=0,expenses=0;
  for (const entry of entries) {
    const fund = sums[entry.fund]; const amount=cents(entry.amount);
    fund.hasEntries = true; fund.entryCount += 1; fund.asOf = newest(fund.asOf, entry.date);
    if (entry.kind === 'commitment') {
      fund.commitments += cents(settlements.get(entry.id)?.remainingAmount ?? entry.amount); fund.commitmentEntryCount += 1;
      fund.commitmentsAsOf = newest(fund.commitmentsAsOf, entry.date);
    } else {
      fund.hasCashEntries = true; fund.cashEntryCount += 1;
      fund.cashAsOf = newest(fund.cashAsOf, entry.date);
      const settled = entry.kind === 'expense' && entry.commitmentId ? commitmentsById.get(entry.commitmentId) : undefined;
      if (settled && settled.entityId === entry.entityId && settled.fund === entry.fund && settled.workId === entry.workId) fund.commitmentsAsOf = newest(fund.commitmentsAsOf, entry.date);
      if (entry.kind === 'opening') fund.hasOpening = true;
      if (entry.kind === 'expense') { fund.balance -= amount; expenses += amount; }
      else { fund.balance += amount; if(entry.kind === 'income') income += amount; }
    }
  }
  for (const fund of Object.values(sums)) { fund.balance /= 100; fund.commitments /= 100; fund.available = Math.round((fund.balance-fund.commitments)*100)/100; }
  return {
    current:sums.current.balance,savings:sums.savings.balance,total:Math.round((sums.current.balance+sums.savings.balance)*100)/100,
    commitments:Math.round((sums.current.commitments+sums.savings.commitments)*100)/100,available:Math.round((sums.current.available+sums.savings.available)*100)/100,
    income:income/100,expenses:expenses/100,asOf:entries.map(e => e.date).sort().at(-1) ?? null,
    hasEntries:entries.length > 0,hasCashEntries:sums.current.hasCashEntries || sums.savings.hasCashEntries,
    hasCommitments:sums.current.commitmentEntryCount + sums.savings.commitmentEntryCount > 0,
    cashAsOf:[sums.current.cashAsOf,sums.savings.cashAsOf].filter((value): value is string => value !== null).sort().at(-1) ?? null,
    commitmentsAsOf:[sums.current.commitmentsAsOf,sums.savings.commitmentsAsOf].filter((value): value is string => value !== null).sort().at(-1) ?? null,
    funds:sums,
  };
}
function validateWork(state: WorkspaceState, work: WorkOrder) {
  serviceForWork(state, work);
  assertEntity(state,work.entityId); text(work.title,'Название работы',180); text(work.description,'Описание работы',5000,false); text(work.source,'Источник',1000);
  date(work.dueDate,'Срок выполнения'); if(work.plannedAmount!==null) number(work.plannedAmount,'Плановая сумма'); number(work.actualAmount,'Фактическая сумма');
  if (!['normal','high'].includes(work.priority)) fail('Неизвестный приоритет работы.');
  if (work.contractorId !== null) { const contractor=assertEntity(state,work.contractorId); if(contractor.typeId !== 'organization') fail('Подрядчиком должна быть организация.'); }
  for (const [key, typeId, label] of [['defectId', 'hop_defect', 'Дефект'], ['estimateId', 'hop_estimate', 'Смета'], ['contractId', 'hop_contract', 'Договор']] as const) {
    const referenceId = work[key];
    if (referenceId === undefined || referenceId === null) continue;
    text(referenceId, label, 180);
    const reference = assertEntity(state, referenceId);
    if (reference.typeId !== typeId) fail(`${label}: выбран неверный тип записи.`);
    if (!isWorkReferenceInScope(state, work.entityId, referenceId)) fail(`${label} должна относиться к тому же дому или составу обслуживаемого объекта.`);
  }
}
export interface MutationProvenance { organizationId: string | null; principalId?: string; isOwner?: boolean }
function provisionedTrainingId(value: unknown, provenance: MutationProvenance | undefined, training: boolean, exists: (id: string) => boolean): string | undefined {
  if (value === undefined) return;
  if (!provenance?.isOwner || !training || typeof value !== 'string' || !/^CS29-[A-Z0-9]+(?:-[A-Z0-9]+)*$/u.test(value) || value.length > 96) {
    return fail('Закреплённый идентификатор доступен владельцу учебного района.');
  }
  if (exists(value)) fail('Закреплённый идентификатор уже занят.', 'CONFLICT');
  return value;
}
export function applyMutation(state: WorkspaceState, mutation: Mutation, actor: string, now = new Date().toISOString(), provenance?: MutationProvenance): WorkspaceState {
  record(mutation,'Изменение'); text(actor,'Автор',180);
  if (!Number.isFinite(Date.parse(now))) fail('Некорректное время изменения.');
  const serviceWorkflow = applyServiceWorkflowMutation(state, mutation, actor, now, provenance);
  if (serviceWorkflow) return serviceWorkflow;
  const operational = applyOperationsMutation(state, mutation, actor, now, provenance?.isOwner);
  if (operational) return operational;
  const next = structuredClone(state); let entityId: string | null=null; let previous: unknown; let current: unknown; let description='';
  const id = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;
  switch (mutation.action) {
    case 'organization.assign': {
      keys(mutation as unknown as Record<string,unknown>, ['action','version','assignment'], 'Закрепление организации');
      if (!Number.isSafeInteger(mutation.version) || mutation.version < 0) fail('Укажите версию закрепления.');
      const input = validateOrganizationAssignment(state, mutation.assignment);
      const old = assignmentForOrganization(state, input.organizationId);
      if (mutation.version !== (old?.version ?? 0)) fail('Закрепление уже изменено. Обновите данные.', 'CONFLICT');
      const assignment: OrganizationAssignment = { ...input, id: old?.id || id('org-scope'), revokedAt: null, revokeReason: null, version: (old?.version || 0) + 1, updatedAt: now, createdBy: old?.createdBy || actor, updatedBy: actor };
      next.organizationAssignments = old ? (next.organizationAssignments || []).map(item => item.id === old.id ? assignment : item) : [...(next.organizationAssignments || []), assignment];
      entityId = input.organizationId; previous = old; current = assignment; description = `Обновлено закрепление организации: ${input.entityIds.length} объектов.`; break;
    }
    case 'organization.revoke': {
      keys(mutation as unknown as Record<string,unknown>, ['action','id','version','reason'], 'Отзыв закрепления');
      const old = state.organizationAssignments?.find(item => item.id === mutation.id) ?? fail('Закрепление не найдено.', 'NOT_FOUND');
      if (old.version !== mutation.version) fail('Закрепление уже изменено. Обновите данные.', 'CONFLICT');
      if (old.revokedAt) fail('Закрепление уже отозвано.');
      text(mutation.reason, 'Основание отзыва', 1000);
      const assignment = { ...old, revokedAt: now, revokeReason: mutation.reason.trim(), version: old.version + 1, updatedAt: now, updatedBy: actor };
      next.organizationAssignments = next.organizationAssignments!.map(item => item.id === old.id ? assignment : item);
      entityId = old.organizationId; previous = old; current = assignment; description = 'Отозвано закрепление организации; записи сохранены.'; break;
    }
    case 'entity.create': {
      record(mutation.entity,'Объект'); keys(mutation.entity as unknown as Record<string,unknown>,['typeId','name','parentId','description','address','status','visibility','data','position','source'],'Объект');
      const input = mutation.entity;
      record(input.data, 'Характеристики');
      validateDatasetDeclaration(input.data.geo_dataset_kind);
      const parent = input.parentId === null ? null : assertEntity(state, input.parentId);
      // Persist the inherited class even for types without an editor field.
      // An explicitly classified owner-created record starts its own dataset scope.
      const data = !declaredDatasetKind(input.data.geo_dataset_kind) && parent && reportDatasetKind(parent) === 'training'
        ? { ...input.data, geo_dataset_kind: 'training' } : input.data;
      const requestedId = provisionedTrainingId(mutation.provisionedId, provenance,
        input.data.geo_dataset_kind === 'training' && input.visibility !== 'public',
        requested => state.entities.some(entity => entity.id === requested));
      const entity: Entity={...input,data,id:requestedId ?? id('obj'),version:1,verified:false,updatedAt:now,...(provenance ? { createdByOrganizationId: provenance.organizationId, createdBy: actor, createdAt: now } : {})}; validateEntity(state,entity);
      next.entities.push(entity); entityId=entity.id; current=entity; description=`Создан объект «${entity.name}».`; break;
    }
    case 'entity.update': {
      const old=assertEntity(state,mutation.id); if(old.version!==mutation.version) fail('Объект уже изменён. Обновите данные перед сохранением.','CONFLICT');
      record(mutation.patch,'Изменения'); keys(mutation.patch as unknown as Record<string,unknown>,['typeId','name','parentId','description','address','status','visibility','data','position','source'],'Изменения');
      if(Object.keys(mutation.patch).length===0) fail('Нет изменений для сохранения.');
      if (mutation.patch.data !== undefined) record(mutation.patch.data, 'Характеристики');
      const touchesDataset = !!mutation.patch.data && Object.hasOwn(mutation.patch.data, reportDatasetField.key);
      if (touchesDataset) validateDatasetDeclaration(mutation.patch.data?.geo_dataset_kind);
      const datasetOnly = touchesDataset && Object.keys(mutation.patch).length === 1 && Object.keys(mutation.patch.data!).length === 1;
      const entity: Entity={...old,...mutation.patch,data:mutation.patch.data===undefined?old.data:{...old.data,...mutation.patch.data},id:old.id,verified:datasetOnly ? old.verified : false,version:old.version+1,updatedAt:now};
      validateEntity(state,entity);
      if (entity.parentId !== old.parentId && (reportDatasetKind(entity) !== reportDatasetKind(old)
        || entity.parentId !== null && reportDatasetKind(entity) !== reportDatasetKind(assertEntity(state, entity.parentId)))) {
        fail('Запись нельзя переместить между учебным и рабочим наборами данных.', 'CONFLICT');
      }
      const candidateState = { ...state, entities: state.entities.map(item => item.id === entity.id ? entity : item) };
      const organizationError = organizationStructureError(state, candidateState, now);
      if (organizationError) fail(organizationError);
      const operationsError = entityOperationsError(state, candidateState, entity.id);
      if (operationsError) fail(operationsError);
      if (entity.parentId !== old.parentId || entity.typeId !== old.typeId) {
        for (const work of state.works) validateWork(candidateState, work);
      }
      if(entity.parentId&&entity.parentId!==old.parentId)assertLocatedHierarchy(candidateState,{fromId:entity.id,toId:entity.parentId,type:'located',label:'Размещение в иерархии',source:entity.source});
      if (entity.typeId !== old.typeId) {
        for (const child of state.entities.filter(item => item.parentId === entity.id)) {
          const childError = validateHouseOperationParent(candidateState, child.typeId, child.parentId);
          if (childError) fail(childError);
        }
      }
      next.entities[next.entities.findIndex(e=>e.id===entity.id)]=entity; entityId=entity.id; previous=old; current=entity; description=`Обновлён паспорт «${entity.name}».`; break;
    }
    case 'relation.create':
    case 'relation.update': {
      const old=mutation.action==='relation.update'?state.relations.find(r=>r.id===mutation.id):undefined;
      if(mutation.action==='relation.update'){
        keys(mutation as unknown as Record<string,unknown>,['action','id','version','relation','reason'],'Изменение связи');
        if(!old)fail('Связь не найдена.','NOT_FOUND');
        if(mutation.version!==(old!.version||1))fail('Связь уже изменена. Сверьте редакции.','CONFLICT');
        text(mutation.reason,'Причина изменения связи',1000);
        if((old!.history?.length||0)>=RELATION_HISTORY_LIMIT)fail('Достигнут предел 100 редакций связи.');
      }
      record(mutation.relation,'Связь'); keys(mutation.relation as unknown as Record<string,unknown>,['fromId','toId','type','label','source','validFrom','validTo'],'Связь');
      const r=mutation.relation; const from=assertEntity(state,r.fromId), to=assertEntity(state,r.toId); if(r.fromId===r.toId) fail('Объект нельзя связать с самим собой.');
      if(!relationTypes.has(r.type)) fail('Неизвестный вид связи.'); text(r.label,'Название связи',150); text(r.source,'Источник',1000); date(r.validFrom,'Начало связи',true); date(r.validTo,'Окончание связи',true);
      if(r.validFrom&&r.validTo&&r.validFrom>r.validTo) fail('Окончание связи раньше её начала.');
      try{assertRelationGraph(state,r,old?.id);}catch(error){if(error instanceof Error&&'code' in error&&error.code==='VALIDATION')fail(error.message);throw error;}
      const requestedId = mutation.action === 'relation.create' ? provisionedTrainingId(mutation.provisionedId, provenance,
        [from,to].every(entity => entity.data.geo_dataset_kind === 'training' && entity.visibility !== 'public'),
        requested => state.relations.some(relation => relation.id === requested)) : undefined;
      const relation:Relation={...r,id:old?.id || requestedId || id('rel'),version:(old?.version||0)+(old&&!old.version?2:1),updatedAt:now};
      if(old){relation.history=[...(old.history||[]),{version:old.version||1,at:now,actor,fromId:old.fromId,toId:old.toId,type:old.type,label:old.label,source:old.source,...(old.validFrom?{validFrom:old.validFrom}:{}),...(old.validTo?{validTo:old.validTo}:{}),reason:mutation.action==='relation.update'?mutation.reason:''}];next.relations[next.relations.findIndex(e=>e.id===old.id)]=relation;previous=old;}else next.relations.push(relation);
      entityId=r.fromId;current=relation;description=`${old?'Обновлена':'Добавлена'} связь «${r.label}».`; break;
    }
    case 'relation.delete': {
      const relation=state.relations.find(r=>r.id===mutation.id); if(!relation) fail('Связь не найдена.','NOT_FOUND');
      // Legacy undated records retain their old contract. Once versioned, even
      // removal must name the version the caller actually reviewed.
      if((relation!.version!==undefined||mutation.version!==undefined)&&mutation.version!==(relation!.version||1))fail('Связь уже изменена. Сверьте редакцию перед удалением.','CONFLICT');
      next.relations=next.relations.filter(r=>r.id!==mutation.id); entityId=relation!.fromId; previous=relation; description=`Удалена связь «${relation!.label}»; запись сохранена в истории.`; break;
    }
    case 'work.create': {
      record(mutation.work,'Работа'); keys(mutation.work as unknown as Record<string,unknown>,['entityId','title','description','status','priority','contractorId','dueDate','plannedAmount','actualAmount','source','defectId','estimateId','contractId','serviceId'],'Работа');
      if(mutation.work.status!=='planned') fail('Новая работа должна начинаться с планирования.'); if(mutation.work.actualAmount!==0) fail('У новой работы фактические затраты должны быть равны нулю.');
      const work: WorkOrder={...mutation.work,id:id('work'),version:1,acceptedAt:null,...(provenance ? {createdByOrganizationId:provenance.organizationId,createdByPrincipalId:provenance.principalId||actor,createdBy:actor,createdAt:now} : {})}; validateWork(state,work); next.works.push(work); entityId=work.entityId; current=work; description=`Запланирована работа «${work.title}».`; break;
    }
    case 'work.revise': {
      keys(mutation as unknown as Record<string,unknown>, ['action','id','version','patch'], 'Изменение работы');
      const work = state.works.find(item => item.id === mutation.id) ?? fail('Работа не найдена.', 'NOT_FOUND');
      if (work.version !== mutation.version) fail('Работа уже изменена. Обновите данные.', 'CONFLICT');
      if (work.status === 'completed') fail('Принятая работа сохраняется в истории и не редактируется.');
      if ((work.serviceId || mutation.patch?.serviceId) && work.status !== 'planned') fail('Условия начатой работы по услуге зафиксированы. Выполнение и замечания сохраняйте в отчёте.');
      record(mutation.patch, 'Изменения работы');
      keys(mutation.patch as Record<string,unknown>, ['title','description','priority','contractorId','dueDate','plannedAmount','defectId','estimateId','contractId','serviceId','source'], 'Изменения работы');
      if (!Object.keys(mutation.patch).length) fail('Нет изменений для сохранения.');
      if (work.responsibility && [work.responsibility.executorId, work.responsibility.reviewerId, work.responsibility.reviewerDeputyId].some(Boolean) && (['contractorId','serviceId'] as const).some(key => Object.hasOwn(mutation.patch,key) && mutation.patch[key] !== work[key])) fail('Перед сменой услуги или организации снимите персональные назначения и назначьте сотрудников для новых условий.');
      if (work.responsibility?.reviewDueDate && mutation.patch.dueDate && mutation.patch.dueDate > work.responsibility.reviewDueDate) fail('Сначала измените срок проверки: он не может предшествовать сроку выполнения.');
      const changed: WorkOrder = { ...work, ...mutation.patch, version: work.version + 1 };
      validateWork(state, changed);
      if (!work.serviceId && changed.serviceId && state.ledger.some(entry => entry.workId === work.id && entry.kind === 'expense')) fail('Работа с уже учтёнными расходами сохраняет прежний процесс; создайте отдельное задание по услуге.');
      next.works[next.works.findIndex(item => item.id === work.id)] = changed;
      entityId = work.entityId; previous = work; current = changed; description = `Уточнена работа «${changed.title}».`; break;
    }
    case 'work.update': {
      keys(mutation as unknown as Record<string,unknown>, ['action','id','version','status','acceptanceBasis','acceptanceDocumentId'], 'Этап работы');
      const work=state.works.find(w=>w.id===mutation.id); if(!work) fail('Работа не найдена.','NOT_FOUND'); if(work!.version!==mutation.version) fail('Работа уже изменена. Обновите данные.','CONFLICT');
      if (work!.serviceId && mutation.status !== 'in_progress') fail('Передайте отчёт на проверку и выполните приёмку представленной версии.');
      const allowed: Record<string,string>={planned:'in_progress',in_progress:'acceptance',acceptance:'completed'};
      if(allowed[work!.status]!==mutation.status) fail('Сначала выполните предыдущий этап: план → выполнение → приёмка → завершено.');
      if (mutation.status !== 'completed' && (mutation.acceptanceBasis != null || mutation.acceptanceDocumentId != null)) fail('Основание приёмки указывается на этапе завершения работы.');
      if (mutation.acceptanceBasis != null) text(mutation.acceptanceBasis, 'Основание приёмки', 2000, false);
      const acceptanceBasis = mutation.acceptanceBasis?.trim() || null;
      const acceptanceDocumentId = mutation.acceptanceDocumentId ?? null;
      if (acceptanceDocumentId !== null) {
        text(acceptanceDocumentId, 'Документ приёмки', 180);
        const document = state.documents.find(document => document.id === acceptanceDocumentId) ?? fail('Документ приёмки не найден.', 'NOT_FOUND');
        if (document.entityId !== work!.entityId || document.workId !== work!.id) fail('Документ приёмки должен быть прикреплён к этой работе.');
      }
      if (mutation.status === 'completed' && !acceptanceBasis && !acceptanceDocumentId) fail('Укажите основание приёмки или выберите документ этой работы.');
      const changed={...work!,...(work!.serviceId && mutation.status === 'in_progress' ? {planSnapshot:captureWorkPlan(state,work!,now)} : {}),status:mutation.status,version:work!.version+1,acceptedAt:mutation.status==='completed'?now:null,...(mutation.status === 'completed' ? {acceptanceBasis,acceptanceDocumentId} : {})}; next.works[next.works.findIndex(w=>w.id===mutation.id)]=changed; entityId=work!.entityId; previous=work; current=changed; description=`Работа «${work!.title}»: ${mutation.status==='in_progress'?'начата':mutation.status==='acceptance'?'передана на приёмку':'принята и завершена'}.`; break;
    }
    case 'type.create': {
      record(mutation.definition,'Тип'); keys(mutation.definition as unknown as Record<string,unknown>,['id','label','plural','icon','color','fields'],'Тип'); const d=mutation.definition;
      text(d.id,'Ключ типа',60); if(!/^[a-z][a-z0-9_-]*$/.test(d.id)||forbiddenKeys.has(d.id)) fail('Ключ типа должен содержать латинские буквы, цифры, _ или -.');
      if(state.types.some(t=>t.id===d.id)) fail('Тип с таким ключом уже существует.'); text(d.label,'Название типа',100); text(d.plural,'Название во множественном числе',100); text(d.icon,'Значок',60); if(!/^#[0-9a-fA-F]{6}$/.test(d.color)) fail('Цвет должен иметь формат #RRGGBB.');
      if(!Array.isArray(d.fields)||d.fields.length>80) fail('У типа может быть не более 80 полей.'); for(const f of d.fields) validateField(f); if(new Set(d.fields.map(f=>f.key)).size!==d.fields.length) fail('Ключи полей должны быть уникальны.');
      const definition={...d,builtIn:false,version:1}; next.types.push(definition); current=definition; description=`Добавлен тип объектов «${d.label}».`; break;
    }
    case 'type.field.add': {
      const type=assertType(state,mutation.typeId);
      if(mutation.version!==undefined&&mutation.version!==type.version)fail('Тип объекта уже изменён. Повторите сверку полей.','CONFLICT');
      validateField(mutation.field); if(type.fields.length>=80) fail('Достигнут предел полей типа.'); if(type.fields.some(f=>f.key===mutation.field.key)) fail('Поле с таким ключом уже существует.');
      if(mutation.field.required&&state.entities.some(e=>e.typeId===type.id)) fail('Сначала добавьте необязательное поле и заполните существующие объекты.');
      const changed={...type,fields:[...type.fields,mutation.field],version:type.version+1}; next.types[next.types.findIndex(t=>t.id===type.id)]=changed; previous=type; current=changed; description=`В тип «${type.label}» добавлено поле «${mutation.field.label}».`; break;
    }
    case 'document.add': {
      record(mutation.document,'Документ'); keys(mutation.document as unknown as Record<string,unknown>,['entityId','title','category','filename','validUntil','visibility','source','fileKey','mime','size','demo','workId','previewKind','dataClass'],'Документ'); const d=mutation.document;
      assertEntity(state,d.entityId); text(d.title,'Название документа',200); text(d.category,'Категория',80); text(d.filename,'Имя файла',250); text(d.source,'Источник',1000); text(d.mime,'Тип файла',100); date(d.validUntil,'Срок действия',true);
      if(!visibility.has(d.visibility)) fail('Недопустимая видимость документа.'); number(d.size,'Размер файла',0,20*1024*1024); if(!Number.isInteger(d.size)) fail('Размер файла должен быть целым.');
      if(d.dataClass!==undefined) validateDocumentDataClass(d,d.visibility);
      if(d.previewKind!==undefined && (!['image','pdf'].includes(d.previewKind) || d.demo || !d.fileKey || (d.previewKind==='pdf' ? d.mime!=='application/pdf' : !['image/png','image/jpeg','image/webp'].includes(d.mime)))) fail('Некорректный тип предварительного просмотра.');
      if(d.fileKey!==null) text(d.fileKey,'Ключ файла',300); if(d.demo!==undefined&&typeof d.demo!=='boolean') fail('Некорректный признак учебного документа.');
      if (d.workId !== undefined && d.workId !== null) {
        text(d.workId, 'Работа документа', 180);
        const work = state.works.find(work => work.id === d.workId) ?? fail('Работа не найдена.', 'NOT_FOUND');
        if (work.entityId !== d.entityId) fail('Документ должен относиться к объекту выбранной работы.');
      }
      const doc={...d,id:id('doc'),version:1,uploadedAt:now}; next.documents.push(doc); entityId=d.entityId; current=doc; description=`Добавлен документ «${d.title}».`; break;
    }
    default: fail('Неизвестное действие.');
  }
  next.revision=state.revision+1;
  next.audit.push({id:id('audit'),entityId,action:mutation.action,description,actor,at:now,...(previous===undefined?{}:{previous}),...(current===undefined?{}:{current})});
  return next;
}
import { validateDocumentDataClass } from './data-governance.ts';
