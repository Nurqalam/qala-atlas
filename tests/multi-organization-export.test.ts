import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { buildRecordExport, documentDownloadUrl, recordApiUrl, recordExportCsv } from '../lib/record-export.ts';

test('exported original and relationship links retain the exact selected representation without custom headers', () => {
  const state = createSeedState(), workspaceId = 'ws_' + 'a'.repeat(32), membershipId = 'member-organization-A';
  const document = state.documents.find(entry => entry.entityId === 'building-18')!;
  assert.ok(document);
  const exported = buildRecordExport(state, 'building-18', { workspaceId, membershipId, scope: 'subtree' });
  const original = exported.records.find(entry => entry.id === document.id)!;
  const originalUrl = new URL(String(original.data.downloadUrl), 'https://qala.test');
  assert.equal(originalUrl.searchParams.get('workspaceId'), workspaceId);
  assert.equal(originalUrl.searchParams.get('membershipId'), membershipId);
  const links = exported.records.flatMap(entry => entry.links);
  assert.ok(links.length > 0);
  for (const link of links) assert.equal(new URL(link.url, 'https://qala.test').searchParams.get('membershipId'), membershipId);
  assert.ok(recordExportCsv(exported).includes('membershipId=member-organization-A'));
  const b = buildRecordExport(state, 'building-18', { workspaceId, membershipId: 'member-organization-B', scope: 'subtree' });
  assert.equal(JSON.stringify(b).includes('member-organization-A'), false);
});

test('single access and owner export links preserve their earlier shape when no representation is selected', () => {
  assert.equal(documentDownloadUrl('doc-1', 'space'), '/api/documents/doc-1?workspaceId=space');
  assert.equal(recordApiUrl('record-1', 'space'), '/api/records/record-1?workspaceId=space&scope=record&format=json');
});
