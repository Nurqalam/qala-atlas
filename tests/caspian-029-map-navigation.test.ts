import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { accountDefinitions, createCaspianState } from '../lib/caspian-seed.ts';
import { planCaspian029Commands } from '../scripts/caspian-029-upgrade.mjs';
import { applyMutation } from '../lib/domain.ts';
import { projectSyntheticMap, syntheticBounds, syntheticLayerKey, isSyntheticBuilding, isSyntheticIndoor, isSyntheticPoint } from '../lib/caspian-map.ts';
import { pickProjectedSynthetic, syntheticDrawElevation, visibleSyntheticFeature, type SyntheticVisibility } from '../lib/aktau-scene-geometry.ts';
import { formatAktauRoute, normalizeHousePassportLocation } from '../lib/house-passport-route.ts';
import { recordMapContext, type AktauMapRequest } from '../lib/aktau-map-navigation.ts';
import { formatWorkspaceRoute, parseWorkspaceRoute } from '../lib/workspace-route.ts';
import { filterWorkspace, permitted } from '../lib/workspace-policy.ts';
import { getHouseNetwork } from '../lib/house-network.ts';
import type { Mutation, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { MapPoint } from '../lib/aktau-types.ts';
import { callback, componentTypes, elements, evaluate, expression, historyCallback, readSources, sourceRoot, textOf } from './caspian-r1-navigation-harness.ts';

const now = '2026-12-09T08:00:00Z';
const workspaceId = 'ws_' + 'a'.repeat(32);
const ownerId = 'map-test-owner';
const seed = createCaspianState({ createdAt: now, principalId: ownerId });
const plan = planCaspian029Commands(seed, now);
assert.equal(plan.status, 'READY');
const state = (plan.commands as Mutation[]).reduce((state, command) => applyMutation(state, command, ownerId, now, { isOwner: true, organizationId: null }), seed);
const overlay = projectSyntheticMap(state, () => true, now);
const featureByEntity = new Map(overlay.features.map(feature => [feature.entityId, feature]));
const source = readSources();
const feature = (id: string) => {
  const found = featureByEntity.get(id);
  assert.ok(found, id);
  return found;
};
const noop = () => {};
const current = () => true;
const callbackHook = (fn: unknown) => fn;
const snapshot = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

function explorerState(features = overlay.features) {
  const syntheticById = new Map(features.map(feature => [feature.id, feature]));
  const scope = 'map-test-scope';
  let visibility: SyntheticVisibility = { buildings: false, roads: false, areas: true, engineeringDepth: 'above', enabledLayers: new Set(['electric']) };
  let focusNonce = 0;
  let shownSynthetic = false;
  const selectedIdRef: { current: string | null } = { current: null };
  const onSelect = (id: string | null) => { selectedIdRef.current = id; };
  const settings = {
    useCallback: callbackHook, operationalScope: scope, currentScope: { current: scope },
    setShowSynthetic: (shown: boolean) => { shownSynthetic = shown; },
    setRevealedFeature: (item: { id: string }) => { visibility = { ...visibility, explicitlyRevealedId: item.id }; },
    syntheticLayerKey, isSyntheticIndoor, isSyntheticBuilding,
    setEnabledLayers: (next: (old: SyntheticVisibility['enabledLayers']) => SyntheticVisibility['enabledLayers']) => {
      visibility = { ...visibility, enabledLayers: next(visibility.enabledLayers) };
    },
    setInterior: (interior: SyntheticVisibility['interior']) => { visibility = { ...visibility, interior }; },
    setLayers: (next: (old: SyntheticVisibility) => SyntheticVisibility) => { visibility = next(visibility); },
    setEngineeringOpen: noop,
  };
  return {
    settings, syntheticById, selectedIdRef, onSelect,
    applySyntheticReveal: callback('applySyntheticReveal', source.explorer, settings),
    setFocusNonce: (update: (value: number) => number) => { focusNonce = update(focusNonce); },
    get visibility() { return visibility; },
    get focusNonce() { return focusNonce; },
    get shownSynthetic() { return shownSynthetic; },
  };
}

test('MAP-01 actual Networks JSX, scene and search callbacks keep the current view and settings', () => {
  const map = explorerState();
  const lift = feature('LIFT-H1-01');
  const pipe = feature('CS28-NETWORK-WATER');
  const officeEquipment = feature('HVAC-OFFICE-01');
  map.applySyntheticReveal(lift);
  const before = map.visibility;
  let hash = '';
  let page = 'networks';
  let recordId = '';
  let citySelection: unknown;
  const environment = {
    isContextCurrent: current, workspaceRequest: 4, state, activeWorkspaceId: workspaceId, meta: {},
    aktauExplorerMemory:{current:null}, writeInternalHash:(route:string)=>{hash=route},
    formatWorkspaceRoute, setNetworkMapSelection: noop, setAktauMapRequest: noop,
    setSelectedId: (id: string) => { recordId = id; },
    setNetworkCityRoute: (route: unknown) => { citySelection = snapshot(route); },
    window: { location: { get hash() { return hash; } }, history: { pushState: (_state: unknown, _unused: string, route: string) => { hash = route; } } },
  };
  const changeNetworkCityRoute = callback('changeNetworkCityRoute', source.city, environment);
  const selectNetworkMapRecord = callback('selectNetworkMapRecord', source.city, environment);
  const selectNetworkMapFeature = callback('selectNetworkMapFeature', source.city, { ...environment, selectNetworkMapRecord });
  const branch = expression(source.city, node => ts.isBinaryExpression(node)
    && node.getText().startsWith("page==='networks'&&<AktauExplorer"));
  const jsx = evaluate(branch, {
    ...environment, ...componentTypes, page, changeNetworkCityRoute, selectNetworkMapFeature,
    isOwner: true, Plus: noop, setEditor: noop,
    openCityOperations: () => { page = 'aktau'; }, navigateAktau: () => { page = 'aktau'; },
    networkFeatureId: lift.id, aktauMapRequest: null, networkCityRoute: null,
    load: noop, acceptResponse: noop, openWorkspaceRecord: noop, openDocument: noop, openWorkCase: noop, openEngineeringReport: noop,
  });
  const explorer = elements(jsx)[0].props;
  const openWorkingObject = callback('openWorkingObject', source.explorer, {
    isContextCurrent: current, cityRoute: { tab: 'objects', mapLayer: 'equipment' }, onCityRouteChange: explorer.onCityRouteChange,
  });
  const selectMapBuilding = callback('selectMapBuilding', source.explorer, {
    ...explorer, syntheticById: map.syntheticById, openWorkingObject, setSelectedPlaceId: noop,
  });
  const scene = expression(source.explorer, node => ts.isJsxSelfClosingElement(node) && node.tagName.getText() === 'AktauScene');
  const publicShape = { id: 'public-city-shape' };
  const sceneProps = elements(evaluate(scene, {
    selected: null, selectedSynthetic: lift, AktauScene: () => null, selectMapBuilding, mode: '2d', heightMode: 'volume',
    layers: before, showEstimatedHeight: false, syntheticFeatures: overlay.features, filteredIds: new Set(), visibility: before,
    dataset: {}, focusNonce: 23, focusTarget: [50, 60], dossier: {}, showSynthetic: false, trainingBounds: null, trainingInView: false,
    thematic: new Map(), theme:'standard', visibleSynthetic: overlay.features, isSyntheticBuilding: map.settings.isSyntheticBuilding, workingPoints: [], shownPlaces: [], reportBounds: noop,
  }))[0].props;
  (sceneProps.onSelect as (id: string) => void)(pipe.id);
  assert.equal(page, 'networks');
  assert.equal(recordId, pipe.entityId);
  assert.equal(parseWorkspaceRoute(hash)?.page, 'networks');
  assert.equal(parseWorkspaceRoute(hash)?.objectId, pipe.entityId);
  assert.deepEqual(citySelection, { epoch: 4, route: { tab: 'objects', mapLayer: 'equipment', objectId: pipe.entityId } });
  assert.equal(map.visibility, before);
  assert.equal(map.focusNonce, 0, 'ordinary scene selection never refits the camera');
  assert.equal(sceneProps.mode, '2d');
  assert.equal(sceneProps.focusNonce, 23);
  assert.deepEqual(snapshot(sceneProps.focusTarget), [50, 60]);

  let focused: unknown;
  const revealSynthetic = callback('revealSynthetic', source.explorer, {
    isContextCurrent: current, syntheticById: map.syntheticById, applySyntheticReveal: map.applySyntheticReveal,
    setSearchOpen: noop, setQuery: noop, selectMapBuilding, syntheticBounds, focus: (target: unknown) => { focused = snapshot(target); },
  });
  const searchButton = expression(source.explorer, node => ts.isJsxElement(node)
    && node.openingElement.getText().includes('onClick={() => revealSynthetic(feature)}'));
  const searchProps = elements(evaluate(searchButton, {
    feature: officeEquipment, revealSynthetic, MapPin: noop, syntheticKindLabels: { equipment: 'Оборудование' },
  }))[0].props;
  (searchProps.onClick as () => void)();
  assert.equal(page, 'networks');
  assert.equal(recordId, officeEquipment.entityId);
  assert.deepEqual(focused, syntheticBounds([officeEquipment], 55));
  assert.equal(map.visibility.interior?.entityId, 'CS28-OFFICE');
  assert.equal(map.visibility.interior?.floor, 3);
  assert.equal(map.visibility.engineeringDepth, before.engineeringDepth);
  assert.equal(map.visibility.roads, before.roads);
  assert.ok(map.visibility.enabledLayers.has('electric'));
  assert.ok(map.visibility.enabledLayers.has('ventilation'));

  const choosePublicShape = callback('selectMapBuilding', source.explorer, {
    ...explorer, syntheticById: map.syntheticById, openWorkingObject, setSelectedPlaceId: noop,
    workspace: state, buildingById: new Map([[publicShape.id, publicShape]]),
    openHouse: () => assert.fail('a map click in Networks must not open the public dossier'),
  });
  choosePublicShape(publicShape.id);
  assert.equal(page, 'networks');
});

const effect = expression(source.explorer, node => ts.isArrowFunction(node)
  && node.getText().includes('Resolve the viewport once the current dataset') && ts.isBlock(node.body));
const equipment = [
  ['HVAC-OFFICE-01','CS28-OFFICE',3], ['METER-SHOP-WATER','CS28-SHOP',1],
  ['LIFT-H1-01','CS28-H1',1], ['METER-H1-WATER','CS28-H1',0],
] as const;

function effectEnvironment(map: ReturnType<typeof explorerState>, workspace: WorkspaceState) {
  return {
    dataset: { initialBounds: [0, 0, 100, 100] }, featured: true, queueMicrotask, isContextCurrent: current,
    ...map.settings, engineeringMode: false, view: 'city', districtBounds: null, trainingBounds: syntheticBounds(overlay.features), pendingFocus: { current: null },
    handledMapRequest: { current: null }, initialFrame: { current: null }, byId: map.syntheticById,
    syntheticById: map.syntheticById, sourceByEntity: new Map(workspace.entities.map(entity => [entity.id, entity.data.geo_source_id])),
    applySyntheticReveal: map.applySyntheticReveal, selectedIdRef: map.selectedIdRef, onSelect: map.onSelect,
    setSelectedPlaceId: noop, setFocusTarget: noop, setFocusNonce: map.setFocusNonce, setQuery: noop, setSearchOpen: noop,
  };
}

async function runEffect(env: ReturnType<typeof effectEnvironment>, mapRequest: AktauMapRequest) {
  (evaluate(effect, { ...env, mapRequest }) as () => unknown)();
  await new Promise<void>(resolve => queueMicrotask(resolve));
}

test('MAP-02 facility links and direct routes run one projected reveal per request for office, shop, lift and basement meter', async () => {
  const houseNetwork = fs.readFileSync(path.join(sourceRoot,'components/HouseNetworkPanel.tsx'),'utf8');
  const button = expression(houseNetwork, node => ts.isJsxElement(node)
    && node.openingElement.getText().includes('onMap(focus.mapId!)'));
  const facilityPanel = expression(source.city, node => ts.isJsxSelfClosingElement(node)
    && node.tagName.getText() === 'HouseNetworkPanel');
  for (const [id, building, floor] of equipment) {
    const target = feature(id);
    const model = getHouseNetwork(state, building, { today: now, mappedFeatures: featureByEntity });
    const focus = model.nodes.find(node => node.id === id);
    assert.equal(focus?.mapId, target.id, id);
    const map = explorerState();
    const env = effectEnvironment(map, state);
    let request: AktauMapRequest | undefined;
    let routeHash = '';
    const openAktauMap = callback('openAktauMap', source.city, {
      useCallback: callbackHook, isContextCurrent: current, normalizeHousePassportLocation, canNavigate:()=>true,
      writeAktauRoute: (route: Parameters<typeof formatAktauRoute>[0]) => { routeHash = formatAktauRoute({ ...route, workspaceId }); },
      setAktauMapRequest: (next: AktauMapRequest) => { request = next; },
      mapRequestNonce: { current: 0 }, setPage: noop, setMobileNav: noop,
    });
    const onMap = elements(evaluate(facilityPanel, {
      HouseNetworkPanel: noop, selected: { id: building }, state, facilityFeatures: featureByEntity, openWorkspaceRecord: noop, openAktauMap,
    }))[0].props.onMap;
    const featureMapButton = elements(evaluate(button, { focus, onMap, MapPin: noop }))[0];
    assert.equal(textOf(featureMapButton.props.children), 'На общей карте');
    assert.equal(visibleSyntheticFeature(target, map.visibility), false);
    (featureMapButton.props.onClick as () => void)();
    assert.ok(request);
    assert.equal('featureId' in request ? request.featureId : null, target.id);
    const restored = historyCallback(source.city, routeHash).find(call => call.setter === 'setAktauMapRequest')?.args[0] as AktauMapRequest;
    assert.equal('featureId' in restored ? restored.featureId : null, target.id);
    await runEffect(env, restored);
    assert.equal(map.selectedIdRef.current, target.id);
    assert.equal(map.visibility.interior?.entityId, building);
    assert.equal(map.visibility.interior?.floor, floor);
    assert.ok(map.visibility.buildings);
    assert.ok(map.shownSynthetic);
    assert.ok(visibleSyntheticFeature(target, map.visibility));
    assert.ok(isSyntheticPoint(target));
    for (const mode of ['2d','3d'] as const) {
      const project = ([x,z]: MapPoint, elevation: number): MapPoint => [x * 10,z * 10 - elevation * 5];
      assert.equal(pickProjectedSynthetic(project(target.point, syntheticDrawElevation(target,map.visibility,mode)),
        [target,feature(building)], map.visibility, mode, project)?.id, target.id);
    }
    assert.equal(map.focusNonce, 1);
    await runEffect(env, restored);
    assert.equal(map.focusNonce, 1, 're-rendered request must not recenter');
    await runEffect(env, { ...request, nonce: restored.nonce + 1 });
    assert.equal(map.focusNonce, 2, 'the same target can be requested explicitly again');
    env.currentScope.current = 'another-representation';
    await runEffect(env, { ...request, nonce: restored.nonce + 2 });
    assert.equal(map.focusNonce, 2, 'queued work from a stale scope must be ignored');
  }
});

test('MAP-03 actual passport buttons return to own geometry or nearest allowed parent', async () => {
  const getContext = expression(source.city, node => ts.isVariableDeclaration(node) && node.name.getText() === 'geographicContext');
  const buttonSources = [
    expression(source.city, node => ts.isJsxElement(node) && node.openingElement.getText().includes('title="Найти на карте"')),
    expression(source.city, node => ts.isJsxElement(node) && node.getText().startsWith('<button className="button primary" onClick={returnToRecordMap}') && node.getText().includes('Вернуться к карте Актау')),
  ];
  const shop = accountDefinitions.find(account => account.key === 'shop')!;
  const shopSession: WorkspaceSession = {
    principalId: 'map-shop', ownerId, workspaceId, email: shop.email, actor: shop.label, isOwner: false,
    membership: { id: 'map-member', principalId: 'map-shop', workspaceId, email: shop.email, organizationId: shop.organizationId,
      role: shop.role, entityIds: shop.roots, modules: shop.modules, validFrom: now, validTo: null, revokedAt: null, version: 1, createdBy: ownerId },
  };
  const shopState = filterWorkspace(state, shopSession);
  const canRead: Parameters<typeof projectSyntheticMap>[1] = (id, section) => permitted(state, shopSession, id, section, 'read', now);
  const shopFeatures = new Map(projectSyntheticMap(shopState, canRead, now).features.map(feature => [feature.entityId,feature]));
  assert.equal(shopFeatures.has('CS28-OFFICE'), false);
  for (const [id, expected, restricted] of [
    ['CS28-SHOP','CS28-SHOP',false], ['CS28-OFFICE','CS28-OFFICE',false],
    ['HVAC-OFFICE-01','HVAC-OFFICE-01',false], ['PROPERTY-OFFICE','CS28-OFFICE',false],
    ['ORG-OFFICE','CS28-DISTRICT',false], ['PROPERTY-SHOP','CS28-SHOP',true], ['HVAC-OFFICE-01',undefined,true],
  ] as const) {
    const workspace = restricted ? shopState : state;
    const selected = workspace.entities.find(entity => entity.id === id);
    const target = evaluate(getContext.slice(getContext.indexOf('=') + 1), {
      selected, recordMapContext, state: workspace, mapFeatures: restricted ? shopFeatures : featureByEntity,
      canRead: restricted ? canRead : current,
    }) as ReturnType<typeof recordMapContext>;
    assert.equal(target?.record.id, expected, id);
    const calls: string[] = [];
    const returnToRecordMap = callback('returnToRecordMap', source.city, {
      geographicContext: target, selected, isContextCurrent: current, openAktauMap: (id: string) => calls.push(id), setFocusNonce: noop,
    });
    for (const jsx of buttonSources) {
      const { onClick } = elements(evaluate(jsx, { returnToRecordMap, Focus: noop, MapPin: noop }))[0].props;
      (onClick as () => void)();
    }
    assert.deepEqual(calls, expected ? [feature(expected).id,feature(expected).id] : [], id);
  }
  const map = explorerState([...shopFeatures.values()]);
  const env = effectEnvironment(map, shopState);
  await runEffect(env, { featureId: feature('HVAC-OFFICE-01').id, nonce: 1 });
  assert.equal(map.selectedIdRef.current, null);
  assert.equal(map.visibility.interior, undefined);
  assert.equal(env.handledMapRequest.current, null);
  const organizationOnly = { ...state, entities: state.entities.filter(entity => entity.id === 'ORG-OFFICE') };
  assert.equal(recordMapContext(organizationOnly,'ORG-OFFICE',new Map(),current), undefined);
});
