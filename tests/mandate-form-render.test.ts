import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import type { MandateRecord } from '../lib/mandate-contracts.ts';
import type { WorkspaceMeta, WorkspaceState } from '../lib/contracts.ts';
import * as dateInput from '../lib/mandate-date-input.ts';
import * as mandateUi from '../lib/mandate-ui.ts';
import * as access from '../lib/access.ts';
import * as houseScope from '../lib/house-scope.ts';
import * as records from '../lib/record-tree.ts';
import * as workspaceContext from '../lib/workspace-context.ts';

// Execute the real TSX with React's server renderer. No browser or DOM events are
// emulated: native date input interaction still requires a real browser check.
const source = await readFile(new URL('../components/MandatesPanel.tsx', import.meta.url), 'utf8');
const require = createRequire(import.meta.url);
const contextSource = await readFile(new URL('../components/WorkspaceContext.tsx', import.meta.url), 'utf8');
const contextCompilation = ts.transpileModule(contextSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } });
const contextModule = { exports: {} };
new Function('require', 'module', 'exports', contextCompilation.outputText)((name: string) => name === '@/lib/workspace-context' ? workspaceContext : require(name), contextModule, contextModule.exports);
type InputProps = { [key: string]: unknown; defaultValue?: string; onInput?: (event: { currentTarget: { value: string; validity: { valid: boolean } } }) => void };
type Component = React.ComponentType<Record<string, unknown>>;
type PanelExports = { MandateForm: Component; DecisionForm: Component; Snapshot: Component; default: Component };
function loadPanel() {
  const dateControls = new Map<string, InputProps>();
  const uiHelpers = {
    Field: ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => React.createElement('label', null, label, children, hint && React.createElement('small', null, hint)),
    Empty: ({ title, text }: { title: string; text: string }) => React.createElement('div', null, title, text),
    Modal: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children),
    date: (value: string | null | undefined) => value || 'Не указана',
  };
  const wrapJsx = (fn: typeof jsxRuntime.jsx) => (type: React.ElementType, props: Record<string, unknown>, key?: string) => {
    if (type === 'input' && props.type === 'date') dateControls.set(String(props['data-mandate-date']), props);
    return fn(type, props, key);
  };
  const dependencies: Record<string, unknown> = {
    react: React, 'react/jsx-runtime': { ...jsxRuntime, jsx: wrapJsx(jsxRuntime.jsx), jsxs: wrapJsx(jsxRuntime.jsxs) },
    '@/lib/access': access, '@/lib/house-scope': houseScope, '@/lib/record-tree': records,
    '@/lib/mandate-date-input': dateInput, '@/lib/mandate-ui': mandateUi, './ui-helpers': uiHelpers, './mandates.css': {},
    './WorkspaceContext': contextModule.exports,
  };
  const result = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } });
  const compiledModule = { exports: {} as PanelExports };
  const evaluate = new Function('require', 'module', 'exports', result.outputText + '\nObject.assign(module.exports, { MandateForm, DecisionForm, Snapshot });');
  evaluate((name: string) => Object.hasOwn(dependencies, name) ? dependencies[name] : require(name), compiledModule, compiledModule.exports);
  return { ...compiledModule.exports, dateControls };
}

function fixture() {
  const record: MandateRecord = {
    id: 'mandate-one', entityId: 'house-one', subjectId: 'member-one', subjectLabel: 'Участник', organizationId: 'org-one', houseIds: ['house-one', 'house-two'],
    functionKind: 'representative', basisKind: 'power_of_attorney', basisDetails: 'Договоры по каждому дому', basisDate: '2024-02-29', validFrom: '2024-03-01', validTo: '2027-02-28',
    scope: 'Действия по двум домам', restrictions: '', documentIds: [], multiHouseBasis: 'Два отдельных договора', delegationBasis: '', actingReason: '', actingCouncilBasis: '', parentPowerEndsOn: '2027-02-28',
    status: 'submitted', version: 2, createdAt: '2026-12-02T09:00:00Z', updatedAt: '2026-12-02T09:00:00Z', createdBy: 'Владелец', history: [], termination: null,
  };
  const state = { entities: [], documents: [], mandates: [record] } as unknown as WorkspaceState;
  const meta: WorkspaceMeta = {
    canWrite: true, storage: 'cloud', signedIn: true, userLabel: 'Участник', role: 'member', currentParticipantId: 'member-one', organizationId: 'org-one', demonstration: true,
    mandates: { createHouseIds: ['house-one', 'house-two'], permissions: { [record.id]: { edit: true, submit: true, review: true, terminate: true, checkMaterials: false, returnMaterials: true } }, effectiveHouseIds: {}, termStates: { [record.id]: 'current' }, selfReviewBlockedIds: [], technicalAccess: {}, warnings: {}, generatedAt: '2026-12-02T09:00:00Z', inbox: { generatedAt: '2026-12-02T09:00:00Z', items: [], unreadCount: 0 } },
  };
  const props = { state, meta, record, onSubmit: async () => true, onOpenEntity: () => {}, onClose: () => {} };
  return { state, meta, record, props };
}

test('all five rendered date controls use initial DOM values and native-validity input handling', () => {
  const panel = loadPanel(), { props } = fixture();
  renderToStaticMarkup(React.createElement(panel.MandateForm, props));
  renderToStaticMarkup(React.createElement(panel.DecisionForm, { ...props, mode: 'terminate' }));
  assert.deepEqual([...panel.dateControls.keys()].sort(), ['basisDate', 'parentPowerEndsOn', 'terminationDate', 'validFrom', 'validTo']);
  for (const [name, control] of panel.dateControls) {
    assert.equal(Object.hasOwn(control, 'value'), false, name + ' must not become controlled');
    assert.equal(Object.hasOwn(control, 'onChange'), false, name + ' must capture native input');
    assert.equal(typeof control.defaultValue, 'string', name);
    assert.equal(typeof control.onInput, 'function', name);
    assert.equal(control.min, '1900-01-01', name);
    assert.equal(name === 'terminationDate' ? String(control.max).length : control.max, name === 'terminationDate' ? 10 : '2199-12-31');
  }
  assert.equal(panel.dateControls.get('basisDate')!.defaultValue, '2024-02-29');
  assert.equal(panel.dateControls.get('validTo')!.defaultValue, '2027-02-28');
});

test('date conversion leaves raw incomplete input untouched and captures valid or cleared calendar values', () => {
  const partial = { value: '2026-12-', validity: { valid: false } }, before = structuredClone(partial);
  assert.equal(dateInput.mandateDateInputValue(partial), '');
  assert.deepEqual(partial, before, 'Partial segments must remain owned by the native control');
  assert.equal(dateInput.mandateDateInputValue({ value: '2024-02-29', validity: { valid: true } }), '2024-02-29');
  assert.equal(dateInput.mandateDateInputValue({ value: '', validity: { valid: true } }), '');
  assert.equal(dateInput.mandateDateInputValue({ value: '2200-01-01', validity: { valid: false } }), '');
  const { record } = fixture(), defaults = dateInput.mandateDateDefaults(record);
  record.basisDate = '2026-12-02'; record.validTo = null;
  assert.equal(defaults.basisDate, '2024-02-29', 'An existing form keeps its original defaults during refresh');
  assert.equal(defaults.validTo, '2027-02-28');
  assert.equal(dateInput.mandateDateDefaults(record).basisDate, '2026-12-02', 'A newly mounted form receives new values');
});

test('fresh form mounts receive their own dates and record switches use distinct form keys', () => {
  const panel = loadPanel(), { props, record } = fixture();
  renderToStaticMarkup(React.createElement(panel.MandateForm, props));
  assert.equal(panel.dateControls.get('basisDate')!.defaultValue, '2024-02-29');
  renderToStaticMarkup(React.createElement(panel.MandateForm, { ...props, record: { ...record, id: 'mandate-two', basisDate: '2026-12-02', parentPowerEndsOn: null } }));
  assert.equal(panel.dateControls.get('basisDate')!.defaultValue, '2026-12-02');
  assert.equal(panel.dateControls.get('parentPowerEndsOn')!.defaultValue, '');
  const tree = ts.createSourceFile('MandatesPanel.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const keys: Array<{ name: string; text: string }> = [];
  function visit(node: ts.Node) {
    if (ts.isJsxSelfClosingElement(node) && ['MandateForm', 'DecisionForm'].includes(node.tagName.getText(tree))) {
      const key = node.attributes.properties.find(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(tree) === 'key');
      assert.ok(key, node.tagName.getText(tree) + ' must remount for a different record or a fresh draft');
      keys.push({ name: node.tagName.getText(tree), text: key.getText(tree) });
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  assert.equal(keys.length, 3);
  assert.ok(keys.some(item => item.name === 'MandateForm' && item.text.includes('record.id')));
  assert.ok(keys.some(item => item.name === 'DecisionForm' && item.text.includes('record.id') && item.text.includes('action')));
  assert.ok(keys.some(item => item.name === 'MandateForm' && item.text === 'key="new"'));
});

test('changing away from a power of attorney clears its hidden date without losing other draft values', () => {
  const panel = loadPanel(), { props, record } = fixture(), before = structuredClone(record);
  const changed = mandateUi.withMandateBasisKind(record, 'meeting');
  assert.equal(changed.parentPowerEndsOn, null);
  assert.equal(changed.basisDetails, record.basisDetails);
  assert.equal(changed.validFrom, record.validFrom);
  assert.equal(changed.validTo, record.validTo);
  assert.deepEqual(record, before);
  const restored = mandateUi.withMandateBasisKind(changed, 'power_of_attorney');
  renderToStaticMarkup(React.createElement(panel.MandateForm, { ...props, record: restored }));
  assert.equal(panel.dateControls.get('parentPowerEndsOn')!.defaultValue, '', 'An unmounted date must not resurrect its original value');
});

test('several-house wording accepts independent grounds and limits article 49 to an explicit OSI claim', () => {
  const panel = loadPanel(), { props } = fixture();
  const form = renderToStaticMarkup(React.createElement(panel.MandateForm, props));
  const snapshot = renderToStaticMarkup(React.createElement(panel.Snapshot, { ...props, input: props.record }));
  assert.ok(form.includes('Основание полномочий по нескольким домам'));
  assert.ok(form.includes('решения, договоры или иные основания полномочий по каждому выбранному дому'));
  assert.ok(form.includes('Если заявлено управление несколькими домами одним ОСИ'));
  assert.ok(snapshot.includes('Основание полномочий по нескольким домам'));
  assert.equal(form.includes('Общий фундамент'), false);
  assert.equal(snapshot.includes('Объединение домов'), false);
});

test('revoked-subject review exposes only return and never renders an enabled checked option', () => {
  const panel = loadPanel(), { props } = fixture();
  const html = renderToStaticMarkup(React.createElement(panel.DecisionForm, { ...props, mode: 'review' }));
  assert.ok(html.includes('<option value="returned" selected="">'));
  assert.equal(html.includes('<option value="checked"'), false);
  assert.ok(html.includes('Сейчас доступен только возврат с пояснением'));
});

test('restricted historical content stays hidden even if an outdated caller retained a snapshot or reason', () => {
  const panel = loadPanel(), { state, meta, record, props } = fixture();
  record.historyRestricted = true;
  record.history = [{ id: 'history-one', kind: 'submitted', at: record.createdAt, actorLabel: 'Участник', reason: 'СЕКРЕТНОЕ ПОЯСНЕНИЕ', historyRestricted: true, snapshot: { ...record, basisDetails: 'СКРЫТЫЕ РЕКВИЗИТЫ', documentIds: ['hidden-file'] } }];
  record.termination = { date: '2026-12-02', reason: 'СКРЫТОЕ ПРЕКРАЩЕНИЕ', documentIds: ['hidden-file'], historyRestricted: true };
  const html = renderToStaticMarkup(React.createElement(panel.default, { ...props, state, meta, initialRecordId: record.id }));
  for (const hidden of ['СЕКРЕТНОЕ ПОЯСНЕНИЕ', 'СКРЫТЫЕ РЕКВИЗИТЫ', 'СКРЫТОЕ ПРЕКРАЩЕНИЕ', 'hidden-file']) assert.equal(html.includes(hidden), false, hidden);
  assert.ok(html.includes('Исторические материалы недоступны в текущей области'));
  assert.ok(html.includes('Исторические сведения о прекращении недоступны'));
  assert.ok(html.includes('Вернуть материалы'));
  assert.equal(html.includes('Проверить или вернуть'), false);
});
