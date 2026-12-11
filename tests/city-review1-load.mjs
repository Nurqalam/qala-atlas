#!/usr/bin/env node
// REVIEW1 actual compiled Worker HTTP reads. Bulk setup is direct synthetic D1 seeding,
// explicitly excluded from the measured API workload.
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { CityRuntime, newOutput, root, today, day, hash, writeReport } from './city-test-runtime.mjs';

const directory = await newOutput(process.argv[2]);
const startedAt = new Date().toISOString(), counts = [1000, 10000], runs = [];
let harness, failure;
function statistics(values) { const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2); return { minimum: sorted[0], median: sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2, p95: sorted[Math.ceil(sorted.length * .95) - 1], maximum: sorted.at(-1) }; }
assert.equal(statistics([1, 2, 3, 4]).median, 2.5);
async function seed(count) {
  const db = await harness.runtime.getD1Database('DB'), createdAt = new Date().toISOString(), seedEntities = [], works = [], relations = [], incidents = [];
  const state = (await harness.get()).state, prototype = state.entities.find(item => item.id === 'building-18'); assert.ok(prototype);
  const geoFields = [
    { key: 'geo_longitude', label: 'Synthetic longitude', type: 'number', section: 'technical' },
    { key: 'geo_latitude', label: 'Synthetic latitude', type: 'number', section: 'technical' },
    { key: 'geo_source_id', label: 'Synthetic source ID', type: 'text', section: 'technical' },
    { key: 'geo_source_url', label: 'Synthetic source URL', type: 'text', section: 'technical' },
  ];
  for (const type of state.types.filter(type => ['equipment', 'meter'].includes(type.id))) {
    const payload = { ...type, fields: [...type.fields, ...geoFields.filter(field => !type.fields.some(previous => previous.key === field.key))] };
    await db.prepare('UPDATE object_types SET payload=? WHERE workspace_id=? AND id=?').bind(JSON.stringify(payload), harness.workspace, type.id).run();
  }
  for (let index = 0; index < count; index++) {
    const id = 'city-load-object-' + String(index).padStart(6, '0'), entity = { ...prototype, id, typeId: index % 2 ? 'equipment' : 'meter', parentId: 'building-18', name: 'SYNTHETIC load object ' + index,
      description: 'Generated performance fixture, not a real Aktau object.', address: 'Synthetic test grid', visibility: 'staff', status: index % 7 ? 'active' : 'attention', position: undefined, verified: false,
      data: { ...(index % 5 ? { geo_longitude: 51.16 + (index % 100) / 10000, geo_latitude: 43.64 + Math.floor(index / 100) / 10000, geo_source_id: 'synthetic-load-' + index, geo_source_url: 'https://synthetic.invalid/load-fixture' } : {}) }, source: 'SYNTHETIC v023 seeded fixture; no cadastral assertion.', updatedAt: createdAt, version: 1 };
    seedEntities.push(entity);
    if (index % 10 === 0) {
      works.push({ id: 'city-load-work-' + index, entityId: id, title: 'SYNTHETIC work ' + index, description: 'Generated load fixture.', status: index % 20 ? 'in_progress' : 'acceptance', priority: 'normal', contractorId: null, dueDate: index % 30 ? day(2) : day(-2), plannedAmount: null, actualAmount: 0, acceptedAt: null, source: 'Synthetic load fixture.', version: 1, createdAt });
      relations.push({ id: 'city-load-relation-' + index, fromId: id, toId: 'building-18', type: 'located', label: 'SYNTHETIC registered relation; no network route.', source: 'Synthetic load fixture.', validFrom: today, version: 1 });
      const input = { organizationId: 'org-manager', entityId: id, affectedEntityIds: [], category: 'Synthetic load', priority: index % 20 ? 'normal' : 'high', title: 'SYNTHETIC incident ' + index, description: 'Generated workload; no real incident.', discoveredAt: createdAt, dueDate: index % 30 ? day(2) : day(-2), source: 'Synthetic load fixture.', documentIds: [] };
      incidents.push({ ...input, id: 'city-load-incident-' + index, number: 'SYN-' + index, workspaceId: harness.workspace, version: 1, status: 'registered', registeredAt: createdAt, updatedAt: createdAt, responsibleId: null, responsibleLabel: null, reviewerId: null, reviewerLabel: null, works: [], closures: [],
        history: [{ id: 'city-load-incident-history-' + index, at: createdAt, actorLabel: 'Synthetic load fixture', action: 'register', version: 1, status: 'registered', reason: 'Synthetic workload registration.', input, responsibleId: null, responsibleLabel: null, reviewerId: null, reviewerLabel: null }] });
    }
  }
  const notices=incidents.map((incident,index)=>({id:'city-review1-load-notice-'+String(index).padStart(6,'0'),entityId:incident.entityId,incidentId:incident.id,version:1,kind:'register',recipientIds:['owner'],at:createdAt}));
  const receipts=notices.filter((_,index)=>index%3===0).map(notice=>({id:'city-review1-load-receipt-'+notice.id,entityId:notice.entityId,participantId:'owner',notificationId:notice.id,readAt:createdAt}));
  const statements = [
    ...seedEntities.map(entity => db.prepare('INSERT INTO entities(workspace_id,id,type_id,parent_id,name,status,visibility,version,payload) VALUES(?,?,?,?,?,?,?,?,?)').bind(harness.workspace, entity.id, entity.typeId, entity.parentId, entity.name, entity.status, entity.visibility, entity.version, JSON.stringify(entity))),
    ...works.map(work => db.prepare('INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) VALUES(?,?,?,?,?)').bind(harness.workspace, 'works', work.id, work.entityId, JSON.stringify(work))),
    ...incidents.map(incident => db.prepare('INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) VALUES(?,?,?,?,?)').bind(harness.workspace, 'cityIncidents', incident.id, incident.entityId, JSON.stringify(incident))),
    ...notices.map(notice => db.prepare('INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) VALUES(?,?,?,?,?)').bind(harness.workspace, 'cityIncidentEvents', notice.id, notice.entityId, JSON.stringify(notice))),
    ...receipts.map(receipt => db.prepare('INSERT INTO module_records(workspace_id,collection,id,entity_id,payload) VALUES(?,?,?,?,?)').bind(harness.workspace, 'cityIncidentReceipts', receipt.id, receipt.entityId, JSON.stringify(receipt))),
    ...relations.map(relation => db.prepare('INSERT INTO relations(workspace_id,id,from_id,to_id,type,payload) VALUES(?,?,?,?,?,?)').bind(harness.workspace, relation.id, relation.fromId, relation.toId, relation.type, JSON.stringify(relation))),
  ];
  for (let start = 0; start < statements.length; start += 100) await db.batch(statements.slice(start, start + 100));
  await db.prepare('UPDATE workspaces SET revision=revision+1 WHERE id=?').bind(harness.workspace).run();
  return { generator: 'fixed arithmetic grid v1; every fifth object has no coordinates; every tenth has work, registered incident and located relation', runId: harness.runId, workspaceId: harness.workspace, syntheticObjectsAdded: count, syntheticWorksAdded: works.length, syntheticRelationsAdded: relations.length, syntheticIncidentsAdded: incidents.length,
    generatedAt: createdAt, actualEntities: (await db.prepare('SELECT COUNT(*) AS count FROM entities WHERE workspace_id=?').bind(harness.workspace).first()).count,
    syntheticNoticeEventsAdded:notices.length,syntheticReadReceiptsAdded:receipts.length,
    seedSha256: hash({ entities: seedEntities, works, relations, incidents,notices,receipts }), baseSeedEntities: state.entities.length, databaseSetup: 'direct D1 batch; not included as HTTP performance' };
}
async function scenario(name, route, count = 20) {
  const warmup = [], measurements = [];
  for (let index = 0; index < 3; index++) { const result = await harness.request(route, { raw: true }); warmup.push(result.reading); }
  for (let index = 0; index < count; index++) {
    const before = process.memoryUsage(), result = await harness.request(route, { raw: true, measured: true });
    measurements.push({ index, ...result.reading, harnessMemoryBefore: before, harnessMemoryAfter: process.memoryUsage() });
  }
  return { name, route, warmup, measurements, requestCount: measurements.length, latencyMs: statistics(measurements.map(item => item.elapsedMs)), responseBytes: statistics(measurements.map(item => item.bytes)), harnessRssBytes: statistics(measurements.map(item => item.harnessMemoryAfter.rss)) };
}
try {
  for (const count of counts) {
    const scenarioDirectory = path.join(directory, String(count)); await mkdir(scenarioDirectory); harness = new CityRuntime(scenarioDirectory, 'city-review1-load'); await harness.start(); await harness.migrate(); await harness.initialize();
    const fixture = await seed(count), scenarios = [];
    for (const [name, route] of [
      ['object-list', '/api/city?kind=objects&limit=50'],
      ['map-filter', '/api/city?kind=map&limit=100&geo=located&status=attention&bbox=51.1,43.6,51.3,43.8'],
      ['summary', '/api/city?kind=summary'],
      ['incident-registry-get', '/api/city/incidents?limit=50'],
      ['incident-selected-snapshot-get', '/api/city/incidents?id=city-load-incident-0&limit=1'],
      ['incident-inbox-first-page-get', '/api/city/incidents?limit=1&inboxLimit=50&inboxRead=all'],
      ['incident-inbox-unread-filter-get', '/api/city/incidents?limit=1&inboxLimit=50&inboxRead=unread'],
    ]) scenarios.push(await scenario(name, route));
    const firstInbox=await harness.request('/api/city/incidents?limit=1&inboxLimit=50&inboxRead=all');assert.ok(firstInbox.inbox.nextCursor);
    const secondInboxRoute='/api/city/incidents?limit=1&inboxLimit=50&inboxRead=all&inboxCursor='+encodeURIComponent(firstInbox.inbox.nextCursor);
    scenarios.push(await scenario('incident-inbox-next-page-get',secondInboxRoute));
    const concurrent = [], concurrency = 4;
    for (let wave = 0; wave < 5; wave++) {
      const routes=['/api/city?kind=objects&limit=50','/api/city/incidents?limit=50','/api/city/incidents?id=city-load-incident-0&limit=1',secondInboxRoute];
      const responses = await Promise.all(routes.map(route => harness.request(route, { raw: true, measured: true })));
      concurrent.push(...responses.map(result => ({ wave, ...result.reading })));
    }
    const query = await harness.request('/api/city?kind=objects&limit=20'); assert.ok(query.items.length <= 20);
    const beforeWrite = await harness.request('/api/city/incidents?limit=1'), input = { organizationId: 'org-manager', entityId: 'city-load-object-000001', affectedEntityIds: [], category: 'Synthetic concurrent load', priority: 'normal', title: 'SYNTHETIC concurrent command', description: 'Local concurrent CAS validation on the measured-size fixture.', discoveredAt: new Date().toISOString(), dueDate: day(2), source: 'Synthetic load fixture.', documentIds: [] };
    const writes = await Promise.all([1, 2].map(index => harness.request('/api/city/incidents', { body: { action: 'register', key: 'load-cas-' + harness.runId + '-' + index, revision: beforeWrite.revision, input: { ...input, title: input.title + ' ' + index } }, expected: [200, 409], raw: true })));
    assert.deepEqual(writes.map(result => result.status).sort(), [200, 409]);
    const afterWrite = await harness.request('/api/city/incidents?limit=1'); assert.equal(afterWrite.revision, beforeWrite.revision + 1);
    const staleInbox=await harness.request(secondInboxRoute,{expected:409,raw:true});assert.equal(staleInbox.payload.code,'INCIDENT_INBOX_CURSOR');
    const exportResult = await harness.request('/api/city?kind=objects&format=json', { expected: count === 10000 ? 422 : 200, raw: true });
    if (count === 10000) assert.equal(exportResult.payload.code, 'CITY_EXPORT_LIMIT'); else assert.equal(exportResult.payload.items.length, fixture.actualEntities);
    runs.push({ count, fixture, artifact: harness.artifact, scenarios, concurrentRead: { concurrency,kind:'mixed objects/incident registry/selected snapshot/notice next page', requests: concurrent, latencyMs: statistics(concurrent.map(item => item.elapsedMs)), responseBytes: statistics(concurrent.map(item => item.bytes)) },
      concurrentWrite: { revisionBefore: beforeWrite.revision, revisionAfter: afterWrite.revision, results: writes.map(result => ({ status: result.status, reading: result.reading, result: result.payload.result, code: result.payload.code })) },staleInboxCursor:{status:staleInbox.status,code:staleInbox.payload.code}, fullExport: { status: exportResult.status, responseBytes: exportResult.reading.bytes, code: exportResult.payload.code, count: exportResult.payload.items?.length }, requestCount: harness.requests.length, snapshot: await harness.snapshot() });
    await writeReport(scenarioDirectory, 'raw-results.json', runs.at(-1)); await harness.stop(); harness = undefined;
  }
} catch (error) { failure = error.stack || error.message; console.error(failure); process.exitCode = 1; }
finally { if (harness) await harness.stop(); }
const report = { command: [process.execPath, ...process.argv.slice(1)], format: 'qala-city-review1-http-load-v1', completed: !failure, failure, startedAt, finishedAt: new Date().toISOString(), environment: { node: process.version, platform: process.platform, architecture: process.arch, osRelease: os.release(), cpuModel: os.cpus()[0]?.model, logicalCpus: os.cpus().length, totalSystemMemoryBytes: os.totalmem(), root },
  method: 'Real corrected compiled Worker dispatchFetch HTTP through complete response-body read. Three warmups excluded; twenty sequential samples for each of eight GET scenarios (including selected snapshot and notice pages/filter). Five waves of four mixed simultaneous reads. Registry GET is not creation throughput. Median averages both central even samples; p95 is nearest rank. Direct synthetic D1 seed excluded. Node harness RSS/heap recorded; native workerd process memory is not measured. No browser, real accounts, external requests or industrial-scale claim.', runs };
await writeReport(directory, 'summary.json', report); console.log(JSON.stringify({ completed: report.completed, directory, counts: runs.map(run => run.count) }));
