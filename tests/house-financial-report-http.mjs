// Real HTTP/D1 integration, exclusively against an explicitly selected local preview.
// Every run uses new synthetic dispatch identities and its own workspace. No production calls.
// QALA_TEST_BASE=http://127.0.0.1:4173 node tests/house-financial-report-http.mjs
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const base = process.env.QALA_TEST_BASE;
if (!base || !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/u.test(base)) throw new Error('An explicit loopback preview URL is required; hosted Sites are forbidden.');
const runId = crypto.randomUUID();
const reportPath = process.env.QALA_TEST_REPORT || path.join(os.tmpdir(), 'qala-atlas-http-reports', `house-financial-report-${runId}.json`);
const identity = label => ({ 'oai-authenticated-user-id': `finance-http-${label}-${runId}`, 'oai-authenticated-user-email': `finance-http-${label}-${runId}@qala.test` });
const owner = identity('owner'), resident = identity('resident'), manager = identity('manager'), nonFinancial = identity('overview'), outsider = identity('outsider');
const checks = [];
let workspaceId = '', workspace, house, hidden, otherHouse, zeroOpening, ownerReport;
const period = '2026-10';

async function request(route, who = owner, body, expected = 200) {
  const response = await fetch(base + route, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000),
    headers: { ...who, ...(workspaceId ? { 'X-Qala-Workspace': workspaceId } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json', Origin: base }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());
  let json;
  if (response.headers.get('content-type')?.includes('application/json')) json = JSON.parse(text);
  assert.equal(response.status, expected, `${route}: ${response.status} ${json?.code || ''} ${json?.error || ''}`);
  return { response, text, json };
}
async function step(name, action) {
  try { await action(); checks.push({ name, result: 'PASS' }); console.log('PASS ' + name); }
  catch (error) { checks.push({ name, result: 'FAIL', message: error instanceof Error ? error.message : String(error) }); throw error; }
}
async function mutate(body, expected = 200) {
  const result = await request('/api/workspace', owner, body, expected);
  if (expected === 200) workspace = result.json;
  return result.json;
}
async function createEntity(label, typeId = 'building', parentId = 'city-1', visibility = 'public') {
  const name = `HTTP financial ${label} ${runId}`;
  await mutate({ action: 'entity.create', entity: { typeId, name, parentId, description: 'Synthetic local HTTP validation', address: 'Синтетический адрес', status: 'active', visibility, data: {}, source: 'Local finance HTTP test ' + runId } });
  const entity = workspace.state.entities.find(record => record.name === name);
  assert.ok(entity); return entity;
}
async function addEntry(label, kind, amount, entityId = house.id, extra = {}) {
  const title = `${label} ${runId}`;
  await mutate({ action: 'ledger.create', entry: { entityId, fund: 'current', kind, amount, date: `${period}-01`, title, source: 'Synthetic payment evidence ' + runId, workId: null, ...extra } });
  const entry = workspace.state.ledger.find(record => record.title === title);
  assert.ok(entry); return entry;
}
const reportRoute = (houseId, format = 'json', expectedRevision) => '/api/house-financial-report?' + new URLSearchParams({ houseId, periodKind: 'month', period, format, workspaceId, ...(expectedRevision === undefined ? {} : { expectedRevision: String(expectedRevision) }) });
async function invite(who, role, modules) {
  const invitation = await request('/api/access', owner, { action: 'invitation.create', invitation: { email: who['oai-authenticated-user-email'], organizationId: null, role, entityIds: [house.id], modules, validTo: null } });
  assert.equal(typeof invitation.json.token, 'string');
  await request('/api/invitations/accept', who, { token: invitation.json.token });
  // Tokens are used only in memory and never included in the report.
}
function csvRows(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  text = text.replace(/^\uFEFF/u, '');
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { cell += '"'; index++; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(cell); cell = ''; }
    else if (char === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (char !== '\r') cell += char;
  }
  assert.equal(quoted, false, 'CSV has a complete quoted field');
  if (row.length || cell) { row.push(cell); rows.push(row); }
  return rows;
}

let failure;
try {
  await step('a fresh synthetic owner gets an isolated local D1 workspace', async () => {
    workspace = (await request('/api/workspace')).json; workspaceId = workspace.meta.workspaceId;
    assert.match(workspaceId, /^ws_[a-f0-9]{32}$/u); assert.equal(workspace.meta.isOwner, true);
    assert.ok(workspace.state.entities.some(entity => entity.id === 'city-1'));
    house = await createEntity('house'); hidden = await createEntity('private-child', 'structure', house.id, 'staff'); otherHouse = await createEntity('other-house');
  });
  await step('POST /api/workspace stores a real zero opening with version and provenance', async () => {
    const revision = workspace.state.revision;
    zeroOpening = await addEntry('zero opening', 'opening', 0);
    assert.equal(zeroOpening.amount, 0); assert.equal(zeroOpening.version, 1); assert.equal(workspace.state.revision, revision + 1);
    const reloaded = (await request('/api/workspace')).json;
    assert.equal(reloaded.state.ledger.find(entry => entry.id === zeroOpening.id)?.amount, 0);
    assert.ok(reloaded.state.audit.some(item => item.action === 'ledger.create' && item.current?.id === zeroOpening.id));
  });
  await step('zero income, expense, and commitment fail without changing the workspace revision', async () => {
    const revision = workspace.state.revision;
    for (const kind of ['income', 'expense', 'commitment']) {
      const result = await mutate({ action: 'ledger.create', entry: { entityId: house.id, fund: 'current', kind, amount: 0, date: `${period}-01`, title: 'invalid zero ' + runId, source: 'Local validation', workId: null } }, 422);
      assert.equal(result.code, 'VALIDATION');
    }
    assert.equal((await request('/api/workspace')).json.state.revision, revision);
  });
  await step('independent fund operations and a partial commitment are persisted through the real API', async () => {
    await addEntry('current income', 'income', 100);
    await addEntry('hidden opening', 'opening', 200, hidden.id);
    await addEntry('savings opening', 'opening', 50, house.id, { fund: 'savings' });
    await addEntry('savings expense', 'expense', 10, house.id, { fund: 'savings', date: `${period}-02` });
    const commitment = await addEntry('commitment', 'commitment', 40);
    await addEntry('partial payment', 'expense', 15, house.id, { commitmentId: commitment.id, date: `${period}-03` });
    await addEntry('foreign opening', 'opening', 777, otherHouse.id);
  });
  await step('actual JSON report preserves the selected revision and calculates funds and commitments separately', async () => {
    const result = await request(reportRoute(house.id, 'json', workspace.state.revision)); ownerReport = result.json;
    assert.match(result.response.headers.get('content-type'), /application\/json/u);
    assert.match(result.response.headers.get('content-disposition'), /^attachment;/u);
    assert.equal(result.response.headers.get('cache-control'), 'private, no-store');
    assert.equal(result.response.headers.get('x-qala-revision'), String(workspace.state.revision));
    assert.equal(ownerReport.workspaceId, workspaceId); assert.equal(ownerReport.workspaceRevision, workspace.state.revision);
    assert.equal(ownerReport.house.id, house.id); assert.equal(ownerReport.financialAccess, 'full');
    assert.equal(ownerReport.funds.current.openingBalance, 200); assert.equal(ownerReport.funds.current.closingBalance, 285);
    assert.equal(ownerReport.funds.current.income, 100); assert.equal(ownerReport.funds.current.expenses, 15); assert.equal(ownerReport.funds.current.commitmentsRemaining, 25);
    assert.equal(ownerReport.funds.savings.openingBalance, 50); assert.equal(ownerReport.funds.savings.closingBalance, 40);
    assert.equal(ownerReport.entries.find(entry => entry.id === zeroOpening.id)?.amount, 0);
    assert.ok(!ownerReport.entries.some(entry => entry.entityId === otherHouse.id));
    assert.equal(ownerReport.basis.bankReconciled, false); assert.equal(ownerReport.basis.officialForm, false);
  });
  await step('actual CSV export has matching snapshot, monetary totals and source record identifiers', async () => {
    const result = await request(reportRoute(house.id, 'csv', ownerReport.workspaceRevision));
    assert.match(result.response.headers.get('content-type'), /text\/csv/u); assert.ok(result.text.startsWith('\uFEFF'));
    const [head, ...rows] = csvRows(result.text), index = name => head.indexOf(name);
    for (const name of ['workspace_id', 'workspace_revision', 'house_id', 'period', 'section', 'record_id', 'field', 'value']) assert.ok(index(name) >= 0);
    assert.ok(rows.every(row => row[index('workspace_id')] === workspaceId && row[index('workspace_revision')] === String(ownerReport.workspaceRevision) && row[index('house_id')] === house.id));
    const value = (section, field) => rows.find(row => row[index('section')] === section && row[index('field')] === field)?.[index('value')];
    assert.equal(value('funds.current', 'closingBalance'), '285'); assert.equal(value('funds.current', 'commitmentsRemaining'), '25');
    assert.equal(value('funds.savings', 'closingBalance'), '40');
    assert.ok(rows.some(row => row[index('record_id')] === zeroOpening.id && row[index('field')] === 'amount' && row[index('value')] === '0'));
  });
  await step('stale expectedRevision rejects JSON and CSV with 409 after a real committed change', async () => {
    await addEntry('later income', 'income', 1, house.id, { date: `${period}-25` });
    for (const format of ['json', 'csv']) {
      const result = await request(reportRoute(house.id, format, ownerReport.workspaceRevision), owner, undefined, 409);
      assert.equal(result.json.code, 'CONFLICT'); assert.equal(result.response.headers.get('content-disposition'), null);
    }
    const current = (await request(reportRoute(house.id, 'json', workspace.state.revision))).json;
    assert.equal(current.funds.current.closingBalance, 286); assert.equal(current.workspaceRevision, workspace.state.revision);
  });
  await step('member setup uses local invitation acceptance and independent access roles', async () => {
    await invite(resident, 'resident', ['overview', 'finance']);
    await invite(manager, 'manager', ['overview', 'finance']);
    await invite(nonFinancial, 'resident', ['overview']);
  });
  await step('resident metadata attests partial scope without revealing the staff-only descendant', async () => {
    const result = (await request('/api/workspace', resident)).json;
    assert.equal(result.meta.isOwner, false); assert.equal(result.meta.houseFinancialScope[house.id], 'partial');
    assert.ok(!Object.hasOwn(result.meta.houseFinancialScope, otherHouse.id));
    assert.ok(!result.state.entities.some(entity => entity.id === hidden.id || entity.id === otherHouse.id));
    assert.ok(!result.state.ledger.some(entry => entry.entityId === hidden.id || entry.entityId === otherHouse.id));
    assert.ok(!JSON.stringify(result.meta.houseFinancialScope).includes(hidden.id));
  });
  await step('actual member JSON and CSV keep partial totals unknown and exclude hidden IDs', async () => {
    const result = await request(reportRoute(house.id, 'json', workspace.state.revision), resident);
    assert.equal(result.json.financialAccess, 'partial'); assert.equal(result.json.funds.current.balanceStatus, 'partial');
    assert.equal(result.json.funds.current.openingBalance, null); assert.equal(result.json.funds.current.closingBalance, null);
    assert.equal(result.json.funds.current.income, 101); assert.equal(result.json.funds.current.expenses, 15);
    assert.ok(result.json.warnings.some(warning => warning.code === 'partial_financial_access'));
    assert.ok(!result.text.includes(hidden.id)); assert.ok(!result.text.includes(otherHouse.id));
    const csv = await request(reportRoute(house.id, 'csv', workspace.state.revision), resident);
    assert.ok(!csv.text.includes(hidden.id));
    const [head, ...rows] = csvRows(csv.text), i = name => head.indexOf(name);
    assert.equal(rows.find(row => row[i('section')] === 'funds.current' && row[i('field')] === 'closingBalance')?.[i('value')], '');
  });
  await step('a fully authorized manager receives the same complete balance as the owner', async () => {
    const view = (await request('/api/workspace', manager)).json;
    assert.equal(view.meta.houseFinancialScope[house.id], 'full'); assert.ok(view.state.entities.some(entity => entity.id === hidden.id));
    const result = (await request(reportRoute(house.id, 'json', workspace.state.revision), manager)).json;
    assert.equal(result.financialAccess, 'full'); assert.equal(result.funds.current.closingBalance, 286);
  });
  await step('report API rejects out-of-scope houses, missing finance permission and foreign workspaces', async () => {
    assert.equal((await request(reportRoute(otherHouse.id), resident, undefined, 404)).json.code, 'NOT_FOUND');
    assert.equal((await request(reportRoute(house.id), nonFinancial, undefined, 403)).json.code, 'FORBIDDEN');
    assert.equal((await request(reportRoute(house.id), outsider, undefined, 403)).json.code, 'WORKSPACE_ACCESS');
    assert.equal((await request(reportRoute(house.id) + '&scopeCoverage=full', resident)).json.financialAccess, 'partial');
  });
  await step('malformed and duplicate report parameters fail without creating a downloadable report', async () => {
    for (const route of [reportRoute(house.id) + '&houseId=' + encodeURIComponent(otherHouse.id), reportRoute(house.id) + '&expectedRevision=-1', reportRoute(house.id).replace('period=2026-10', 'period=2026-13'), reportRoute(house.id, 'xlsx')]) {
      const result = await request(route, owner, undefined, 422);
      assert.equal(result.json.code, 'VALIDATION'); assert.equal(result.response.headers.get('content-disposition'), null);
    }
  });
  await step('final reload preserves zero opening and all successful data after rejected reads and writes', async () => {
    const result = (await request('/api/workspace')).json;
    assert.equal(result.state.revision, workspace.state.revision);
    assert.equal(result.state.ledger.find(entry => entry.id === zeroOpening.id)?.amount, 0);
    assert.equal(result.meta.houseFinancialScope[house.id], 'full');
  });
} catch (error) {
  failure = error instanceof Error ? error : new Error(String(error));
  console.error(failure.message);
} finally {
  const report = { suite: 'house-financial-report-actual-local-http-d1', runId, at: new Date().toISOString(), base, environment: 'Isolated loopback preview; synthetic dispatch identities and a fresh owner workspace; no hosted Site changes', workspaceId, houseId: house?.id, checks, passed: checks.filter(check => check.result === 'PASS').length, failed: checks.filter(check => check.result === 'FAIL').length, ...(failure ? { failure: failure.message } : {}) };
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ passed: report.passed, failed: report.failed, reportPath, workspaceId }));
}
if (failure) process.exitCode = 1;
