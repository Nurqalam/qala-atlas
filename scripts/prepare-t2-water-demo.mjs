import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { caspian029DataRoot, caspian029ResultRoot, loadCaspianAccounts, readCaspian029Build, readCaspian029Marker } from './caspian-029-profile.mjs';
import { createCaspianClient, sha } from './caspian-http-client.mjs';

const [flag, receipt, ...extra] = process.argv.slice(2);
assert.ok(flag === '--build' && receipt && extra.length === 0,
  'Использование: node scripts/prepare-t2-water-demo.mjs --build PATH_TO_NODE_BUILD_RECEIPT');

const profile = await readCaspian029Marker(caspian029DataRoot);
const build = await readCaspian029Build(receipt);
const credentials = await loadCaspianAccounts(path.join(caspian029DataRoot, 'LOCAL_TEST_CREDENTIALS.json'));
const coverage = JSON.parse(await fs.readFile(path.join(caspian029DataRoot, 'CASPIAN_COVERAGE.json'), 'utf8'));
const houseId = 'CS28-H2';
const requestId = coverage.keyMap['REQ-H2-WATER'];
const incidentId = coverage.keyMap['INCIDENT-H2-WATER'];
const workId = coverage.keyMap['W-H2-WATER'];
assert.ok([requestId, incidentId, workId].every(id => typeof id === 'string' && id.length > 0),
  'В учебном профиле отсутствуют записи сценария водяного ввода Т-2.');

const bytes = await fs.readFile(new URL('../fixture-assets/caspian-v029-t2-demo/act-t2-water.pdf', import.meta.url));
const title = 'Акт выполненных работ № Т2-ВВ-01';
const output = path.join(caspian029ResultRoot, 'private', `t2-water-demo-${randomUUID()}`);
const client = await createCaspianClient({ dataRoot: caspian029DataRoot, outDir: build.artifact.root,
  output, workspaceId: profile.workspaceId, accounts: { admin: credentials.admin, ksk: credentials.ksk } });

try {
  await client.start();
  await client.login('admin');
  const getIncident = async () => (await client.call(`/api/city/incidents?id=${encodeURIComponent(incidentId)}`)).payload;
  let { state } = await client.get();
  let work = state.works.find(item => item.id === workId);
  let report = state.workReports?.find(item => item.workId === workId);
  let request = state.requests?.find(item => item.id === requestId);
  let incident = await getIncident();
  assert.equal(work?.entityId, houseId);
  assert.equal(request?.entityId, houseId);
  assert.equal(incident.selected?.sourceRequestId, requestId);
  assert.ok(incident.selected.works.some(link => link.workId === workId && link.required));
  assert.ok(work.status === 'acceptance' && report?.status === 'submitted' || work.status === 'completed' && report?.status === 'accepted',
    'В учебном сценарии ожидается поданный или принятый отчёт.');

  let act = state.documents.find(item => item.workId === workId && item.title === title);
  if (!act) {
    assert.equal(work.status, 'acceptance');
    act = await client.upload({ entityId: houseId, workId, filename: 'act-t2-water.pdf', bytes, title,
      category: 'Акт выполненных работ', source: 'Учебный набор QALA Atlas. Все сведения вымышлены.' });
  }
  assert.equal(act.sha256, sha(bytes), 'Содержимое прикреплённого учебного акта отличается от образца.');

  if (work.status === 'acceptance') {
    ({ state } = await client.mutate({ action: 'work-report.review', id: report.id, version: report.version,
      workVersion: work.version, decision: 'accept', comment: 'Прокладка заменена. Контрольный осмотр подтвердил устранение учебной утечки.',
      acceptanceDocumentId: act.id }));
    work = state.works.find(item => item.id === workId);
    report = state.workReports.find(item => item.workId === workId);
  }
  assert.equal(work.status, 'completed');
  assert.equal(work.acceptanceDocumentId, act.id);
  assert.equal(report.status, 'accepted');
  const original = (await client.call(`/api/documents/${act.id}`, { binary: true })).payload;
  assert.equal(sha(original), act.sha256);

  incident = await getIncident();
  const changeIncident = async (action, fields) => {
    await client.call('/api/city/incidents', { body: { action, id: incidentId, version: incident.selected.version,
      revision: incident.revision, key: randomUUID(), ...fields } });
    incident = await getIncident();
  };
  if (incident.selected.status === 'in_progress') {
    await changeIncident('review', { reason: 'Связанная учебная работа принята по акту.' });
  }
  if (incident.selected.status === 'review') {
    await changeIncident('close', { reason: 'Утечка на учебном водяном вводе устранена.',
      confirmation: 'Работа принята по акту № Т2-ВВ-01.', documentIds: [act.id] });
  }
  assert.equal(incident.selected.status, 'closed');

  if (request.status === 'in_progress') {
    await client.login('ksk');
    const assigned = (await client.get('ksk')).state.requests.find(item => item.id === requestId);
    const response = await client.mutate({ action: 'request.respond', id: requestId, version: assigned.version,
      text: 'В учебном сценарии КСК устранило течь на вводе. Контрольный осмотр выполнен, работа принята по акту № Т2-ВВ-01.' }, 'ksk');
    request = response.state.requests.find(item => item.id === requestId);
  }
  assert.ok(['answered', 'closed'].includes(request.status));
  console.log(JSON.stringify({ status: 'PASS', houseId, workStatus: work.status,
    incidentStatus: incident.selected.status, requestStatus: request.status, document: title }));
} finally {
  try {
    for (const person of ['ksk', 'admin']) {
      if (client.cookies[person]) await client.call('/api/auth/logout', { person, selector: false, body: {} });
    }
  } finally {
    await client.stop();
  }
}
