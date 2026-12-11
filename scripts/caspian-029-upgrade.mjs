import { isDeepStrictEqual } from 'node:util';
import { applyMutation } from '../lib/domain.ts';
import { createCaspian029Plan, CASPIAN_029_SEED_VERSION, trainingClassificationField } from '../lib/caspian-029.ts';

const same = isDeepStrictEqual;

export function planCaspian029Commands(state, createdAt) {
  const wanted = createCaspian029Plan(createdAt);
  const types = new Map(state.types.map(type => [type.id, type]));
  const entities = new Map(state.entities.map(entity => [entity.id, entity]));
  const relations = new Map(state.relations.map(relation => [relation.id, relation]));
  const readings = new Map((state.readings ?? []).map(reading => [reading.id, reading]));
  const versions = new Map();
  const conflicts = [];
  const commands = [];
  const conflict = (kind, id, field, reason) => conflicts.push({ kind, id, field, reason });

  if (state.mode !== 'demo' || entities.get('CS28-DISTRICT')?.data.syntheticFixtureKey !== 'CS28-DISTRICT') {
    conflict('workspace', 'CS28-DISTRICT', null, 'Ожидается отдельный исходный учебный набор Каспия.');
    return { status: 'CONFLICT', commands: [], conflicts };
  }

  // Plan the entire change first. A conflict is reported before any command,
  // including a schema change, is sent.
  for (const { typeId, field } of wanted.fields) {
    const type = types.get(typeId);
    if (!type) {
      conflict('type', typeId, field.key, 'Тип отсутствует.');
      continue;
    }
    const existing = type.fields.filter(candidate => candidate.key === field.key);
    if (existing.length) {
      if (existing.length !== 1 || !same(existing[0], field)) conflict('type', typeId, field.key, 'У поля другая схема или раздел доступа.');
      continue;
    }
    const version = versions.get(typeId) ?? type.version;
    if (!Number.isSafeInteger(version)) {
      conflict('type', typeId, field.key, 'Версия типа не подтверждена.');
      continue;
    }
    commands.push({ action: 'type.field.add', typeId, version, field });
    versions.set(typeId, version + 1);
  }
  const installedGeography = new Map([
    ['geo_synthetic_geometry', 'text'], ['geo_source_id', 'text'],
    ['geo_longitude', 'number'], ['geo_latitude', 'number'],
  ]);
  for (const { legacy, data } of wanted.updates) {
    const entity = entities.get(legacy.id);
    if (!entity || entity.typeId !== legacy.typeId || entity.parentId !== legacy.parentId
      || entity.data.syntheticFixtureKey !== legacy.id || entity.visibility === 'public' || entity.status === 'archived') {
      conflict('entity', legacy.id, null, 'Изменена принадлежность, тип или доступ исходной записи.');
      continue;
    }
    const type = types.get(entity.typeId);
    if (legacy.data.geo_synthetic_geometry !== undefined) {
      for (const [key, kind] of installedGeography) {
        const count = type?.fields.filter(field => field.key === key);
        if (count?.length !== 1 || count[0].section !== 'technical' || count[0].type !== kind) {
          conflict('type', entity.typeId, key, 'У исходной геометрии изменена схема доступа.');
        }
      }
    }
    const patch = {};
    for (const [key, value] of Object.entries(data)) {
      if (same(entity.data[key], value)) continue;
      if (!same(entity.data[key], legacy.data[key])) {
        conflict('entity', entity.id, key, 'Текущее значение отличается от ожидаемого. Правка сохранена.');
        continue;
      }
      patch[key] = value;
    }
    if (Object.keys(patch).length) commands.push({ action: 'entity.update', id: entity.id, version: entity.version, patch: { data: patch } });
  }
  for (const { id, entity } of wanted.creates) {
    const existing = entities.get(id);
    if (!existing) commands.push({ action: 'entity.create', provisionedId: id, entity });
    else if (Object.entries(entity).some(([key, value]) => !same(existing[key], value))) {
      conflict('entity', id, null, 'Закреплённый идентификатор уже используется другой записью.');
    }
  }
  for (const { id, relation } of wanted.relations) {
    const existing = relations.get(id);
    if (!existing) {
      const occupying = state.relations.some(candidate => candidate.type === relation.type && candidate.fromId === relation.fromId && candidate.toId === relation.toId);
      if (occupying) conflict('relation', id, null, 'Эти узлы уже соединены отдельной записью.');
      else commands.push({ action: 'relation.create', provisionedId: id, relation });
    } else if (Object.entries(relation).some(([key, value]) => !same(existing[key], value))) {
      conflict('relation', id, null, 'Связь с закреплённым идентификатором изменена.');
    }
  }
  for (const { id, reading } of wanted.readings) {
    const existing = readings.get(id);
    if (!existing) {
      const occupying = [...readings.values()].some(item => item.meterId === reading.meterId && item.date === reading.date && !item.voidedAt);
      if (occupying) conflict('reading', id, 'date', 'На эту дату записано своё показание.');
      else commands.push({ action: 'reading.create', provisionedId: id, reading });
    } else if (existing.voidedAt || existing.entityId !== reading.meterId
      || Object.entries(reading).some(([key,value]) => !same(existing[key], value))) {
      conflict('reading', id, null, 'Учебное показание уже изменено.');
    }
  }
  return { status: conflicts.length ? 'CONFLICT' : commands.length ? 'READY' : 'NO_OP', commands: conflicts.length ? [] : commands, conflicts };
}

/** Repair an installed 0.29 on confirmed fixture identities only. This plan
 * intentionally ignores other field values and does not replay old edits. */
export function planCaspian029R1Commands(state, createdAt) {
  const wanted = createCaspian029Plan(createdAt);
  const types = new Map(state.types.map(type => [type.id, type]));
  const entities = new Map(state.entities.map(entity => [entity.id, entity]));
  const conflicts = [];
  const commands = [];
  const { key } = trainingClassificationField;
  const conflict = (kind, id, field, reason) => conflicts.push({ kind, id, field, reason });
  if (state.mode !== 'demo') {
    conflict('workspace', 'CS28-DISTRICT', null, 'Ожидается существующий учебный набор Каспия 0.29.');
    return { status: 'CONFLICT', commands: [], conflicts };
  }
  for (const { typeId, field } of wanted.fields.filter(item => item.field.key === key)) {
    const type = types.get(typeId);
    const existing = type?.fields.filter(candidate => candidate.key === key);
    if (existing?.length === 1 && same(existing[0], field)) continue;
    if (!type || existing?.length || !Number.isSafeInteger(type.version)) {
      conflict('type', typeId, key, 'У поля другая схема, раздел доступа или версия типа.');
      continue;
    }
    commands.push({ action: 'type.field.add', typeId, version: type.version, field });
  }
  const records = [...wanted.updates.map(({ legacy }) => ({ id: legacy.id, entity: legacy })), ...wanted.creates];
  for (const { id, entity: expected } of records) {
    const entity = entities.get(id);
    if (!entity || entity.typeId !== expected.typeId || entity.parentId !== expected.parentId
      || entity.data.syntheticFixtureKey !== id || entity.visibility === 'public') {
      conflict('entity', id, null, 'Не подтверждена принадлежность записи установленному учебному набору.');
      continue;
    }
    if (entity.data[key] === 'training') continue;
    if (entity.data[key] !== undefined || !Number.isSafeInteger(entity.version)) {
      conflict('entity', id, key, 'Текущий класс данных или версия отличаются от ожидаемых. Правка сохранена.');
      continue;
    }
    commands.push({ action: 'entity.update', id, version: entity.version, patch: { data: { [key]: 'training' } } });
  }
  return { status: conflicts.length ? 'CONFLICT' : commands.length ? 'READY' : 'NO_OP', commands: conflicts.length ? [] : commands, conflicts };
}

const snapshot = state => ({
  revision: state.revision, entities: state.entities.length, relations: state.relations.length,
  types: state.types.length, documents: state.documents.length, works: state.works.length,
  readings: state.readings?.length ?? 0, audit: state.audit.length,
});
const publicStep = command => {
  if (command.action === 'type.field.add') return { action: command.action, id: command.typeId, field: command.field.key, expectedVersion: command.version };
  if (command.action === 'entity.update') return { action: command.action, id: command.id, fields: Object.keys(command.patch.data), expectedVersion: command.version };
  return { action: command.action, id: command.provisionedId };
};

/** Entry for the explicit isolated installer. Its client has authenticated as
 * owner on a new local test profile; normal startup never calls this function.
 * Every write uses the existing workspace API transaction, revision CAS, audit,
 * and validation. If interrupted, another call reads durable state and resumes.
 */
async function runCaspianUpgrade({ client, createdAt, workspaceId }, makePlan) {
  const url = new URL(client.base);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password) throw new Error('Обновление разрешено только на отдельном loopback-экземпляре.');
  const startedAt = new Date().toISOString();
  // The complete synchronous preflight can outlast the server's idle timeout.
  // Close this read's connection so the first write uses a live socket.
  const current = await client.get('admin', { headers: { connection: 'close' } });
  if (!current.meta?.isOwner || !current.meta.workspaceId || (workspaceId && current.meta.workspaceId !== workspaceId)) {
    throw new Error('Не подтверждены полномочия владельца учебного экземпляра.');
  }
  const baseline = snapshot(current.state);
  const plan = makePlan(current.state, createdAt);
  const commands = [];
  const conflicts = [...plan.conflicts];
  let state = current.state;
  let status = plan.status;
  const result = () => ({ status, seedVersion: CASPIAN_029_SEED_VERSION, workspaceId: current.meta.workspaceId,
    startedAt, finishedAt: new Date().toISOString(), baseline, final: snapshot(state), commands, conflicts });
  if (status !== 'READY') return result();
  let validated = state;
  for (const command of plan.commands) {
    try {
      validated = applyMutation(validated, command, 'Сверка учебного набора', startedAt, { isOwner: true, organizationId: null });
    } catch (error) {
      const step = publicStep(command);
      status = 'CONFLICT';
      conflicts.push({ kind: step.action, id: step.id, field: step.field ?? null, reason: error.message });
      return result();
    }
  }
  for (const command of plan.commands) {
    try {
      const response = await client.mutate(command);
      state = response.state;
      commands.push({ ...publicStep(command), revision: state.revision });
    } catch {
      // A response can be lost after a commit. Read durable truth and offer
      // safe retry on the same fixture instead of regenerating its IDs.
      state = (await client.get()).state;
      const remainder = makePlan(state, createdAt);
      conflicts.push(...remainder.conflicts);
      status = remainder.status === 'NO_OP' ? 'PASS' : remainder.status === 'CONFLICT' ? 'CONFLICT' : 'PARTIAL';
      return { ...result(), interruptedAt: publicStep(command) };
    }
  }
  const final = makePlan(state, createdAt);
  conflicts.push(...final.conflicts);
  status = final.status === 'NO_OP' ? 'PASS' : 'PARTIAL';
  return result();
}

export function upgradeCaspian029(options) {
  return runCaspianUpgrade(options, planCaspian029Commands);
}

export function upgradeCaspian029R1(options) {
  return runCaspianUpgrade(options, planCaspian029R1Commands);
}
