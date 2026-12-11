import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { SectionKey } from '../lib/contracts.ts';
import { HOUSE_PASSPORT_SECTIONS } from '../lib/house-passport-navigation.ts';
import { formatAktauRoute, normalizeHousePassportLocation, parseAktauRoute } from '../lib/house-passport-route.ts';
import {
  accountHref, canOpenUserManagement, groupHouseSections, groupWorkspaceNavigation,
  isWorkspaceNavigationVisible, standaloneLoginDestination, userManagementHref, workingSystemHref,
  type ShellPage,
} from '../lib/interface-navigation.ts';
import { formatWorkspaceRoute, parseWorkspaceRoute, workspacePages } from '../lib/workspace-route.ts';

test('R9 standalone entry points return to the correct authenticated surface', () => {
  assert.equal(standaloneLoginDestination(true), '/admin/accounts');
  assert.equal(standaloneLoginDestination(false), '/');
  assert.equal(workingSystemHref, '/');
  assert.equal(userManagementHref, '/admin/accounts');
  assert.equal(accountHref, '/account');
});

test('only the signed-in standalone platform administrator sees user management', () => {
  assert.equal(canOpenUserManagement({ storage: 'standalone', signedIn: true, platformAdmin: true }), true);
  assert.equal(canOpenUserManagement({ storage: 'standalone', signedIn: true }), false);
  assert.equal(canOpenUserManagement({ storage: 'standalone', signedIn: true, platformAdmin: false }), false);
  assert.equal(canOpenUserManagement({ storage: 'standalone', signedIn: false, platformAdmin: true }), false);
  assert.equal(canOpenUserManagement({ storage: 'cloud', signedIn: true, platformAdmin: true }), false);
  assert.equal(canOpenUserManagement({ storage: 'preview', signedIn: true, platformAdmin: true }), false);
  const displayOwner = { storage: 'standalone' as const, signedIn: true, role: 'owner', isOwner: true };
  assert.equal(canOpenUserManagement(displayOwner), false);
});

test('workspace groups cover every route once and retain the original module restrictions', () => {
  const entries = (['aktau', ...workspacePages] satisfies ShellPage[]).map(id => ({ id }));
  const groupEntries = (choices: typeof entries) => groupWorkspaceNavigation(choices)
    .flatMap(group => [...group.primary, ...group.more]).map(item => item.id);
  assert.equal(entries.length, 21);
  assert.deepEqual(groupEntries(entries).sort(), entries.map(item => item.id).sort());

  const hasModule = (section: SectionKey) => section === 'utilities' || section === 'documents';
  const visible = entries.filter(item => isWorkspaceNavigationVisible(item.id, false, hasModule));
  const retained = groupEntries(visible);
  assert.ok(retained.includes('operations'));
  assert.ok(retained.includes('documents'));
  for (const id of ['works', 'finance', 'import', 'builder'] as const) assert.ok(!retained.includes(id));
  assert.equal(isWorkspaceNavigationVisible('builder', true, () => true), true);
  assert.equal(isWorkspaceNavigationVisible('operations', false, () => false), false);
  const checked = formatWorkspaceRoute({
    page: 'networks', workspaceId: 'ws_0123456789abcdef0123456789abcdef', membershipId: 'member-test-1',
    objectId: 'CS28-NETWORK-WATER',
  });
  const restored = parseWorkspaceRoute(checked);
  assert.equal(restored?.page, 'networks');
  assert.equal(restored?.workspaceId, 'ws_0123456789abcdef0123456789abcdef');
  assert.equal(restored?.objectId, 'CS28-NETWORK-WATER');
});

test('all 21 passport sections stay in the grouped directory with their canonical route IDs', () => {
  const groups = groupHouseSections(HOUSE_PASSPORT_SECTIONS);
  assert.equal(groups.length, 4);
  const sections = groups.flatMap(group => group.items.map(section => section.id));
  assert.equal(sections.length, 21);
  assert.deepEqual(sections.slice().sort(), HOUSE_PASSPORT_SECTIONS.map(section => section.id).sort());
  const accountIds = groups.find(group => group.id === 'money')?.items.map(section => section.id);
  assert.ok(accountIds?.includes('current-account'));
  assert.ok(accountIds?.includes('savings-account'));
  for (const nodeId of [...sections, 'networks.water.meter', 'technical.roof.condition', 'current-account.statements']) {
    const location = normalizeHousePassportLocation({ nodeId, recordId: null, recordTab: 'properties' });
    assert.equal(location.nodeId, nodeId);
    const route = formatAktauRoute({ view: 'house', featureId: 'synthetic:caspian-v028:CS28-H1', location });
    assert.deepEqual(parseAktauRoute(route)?.location, location);
  }
});

test('admin and workspace use native document navigation across the authentication surfaces', () => {
  for (const [file, target] of [
    ['../components/StandaloneAuth.tsx', 'workingSystemHref'],
    ['../components/CityApp.tsx', 'userManagementHref'],
  ]) {
    const source = ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), 'utf8'),
      ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const nativeLinks: ts.JsxOpeningElement[] = [];
    function visit(node: ts.Node) {
      if (ts.isJsxOpeningElement(node) && node.tagName.getText(source) === 'a' &&
        node.attributes.properties.some(attr => ts.isJsxAttribute(attr) && attr.name.getText(source) === 'href' &&
          attr.initializer?.getText(source) === '{' + target + '}')) nativeLinks.push(node);
      ts.forEachChild(node, visit);
    }
    visit(source);
    assert.ok(nativeLinks.length, target + ' must be a native link');
    assert.ok(nativeLinks.every(node => node.attributes.properties.every(attr =>
      ts.isJsxAttribute(attr) && !['onClick', 'onNavigate', 'target'].includes(attr.name.getText(source)))));
  }
});
