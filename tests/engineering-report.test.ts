import test from 'node:test';
import assert from 'node:assert/strict';
import { accountDefinitions, createCaspianState } from '../lib/caspian-seed.ts';
import { projectSyntheticMap, syntheticCoordinates, type SyntheticMapKind } from '../lib/caspian-map.ts';
import { applyMutation } from '../lib/domain.ts';
import { buildEngineeringReport, engineeringReportCsv } from '../lib/engineering-report.ts';
import { buildRootReport, rootReportCsv } from '../lib/organization-report.ts';
import { buildRecordExport, recordExportCsv } from '../lib/record-export.ts';
import { createSeedState } from '../lib/seed.ts';
import { houseOperationTypes } from '../lib/house-operations-catalog.ts';
import { parseRecordRoute } from '../lib/record-tree.ts';
import { filterWorkspace, workspacePermissions } from '../lib/workspace-policy.ts';
import type { Entity, FieldDefinition, Mutation, Relation, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { MapPoint } from '../lib/aktau-types.ts';
import { planCaspian029Commands } from '../scripts/caspian-029-upgrade.mjs';

const workspaceId = 'ws_' + '2'.repeat(32);
const generatedAt = '2026-12-09T09:00:00Z';
const window = { workspaceId, from: '2026-12-01', to: '2026-12-31', generatedAt };
const geoFields: FieldDefinition[] = [
  { key:'geo_dataset_kind',label:'Набор данных',type:'text',section:'overview' },
  { key:'geo_source_id',label:'Источник схемы',type:'text',section:'technical' },
  { key:'geo_synthetic_geometry',label:'Геометрия',type:'text',section:'technical' },
  { key:'geo_longitude',label:'Долгота',type:'number',section:'technical' },
  { key:'geo_latitude',label:'Широта',type:'number',section:'technical' },
];
const relation = (fromId: string, toId: string, type: Relation['type'] = 'supplies'): Relation =>
  ({ id: fromId + '/' + toId, fromId, toId, type, source:'Запись проверки', label:'' });

function fixture(): WorkspaceState {
  const seed = createSeedState(), entities: Entity[] = [];
  const types = [...seed.types, ...houseOperationTypes.filter(type => !seed.types.some(existing => existing.id === type.id))]
    .map(type => ({ ...type, fields:[...type.fields.filter(field => !geoFields.some(candidate => candidate.key === field.key)), ...geoFields] }));
  const add = (id: string, typeId: string, parentId: string | null, data: Entity['data'] = {}, training = true) => {
    const entity: Entity = { id, parentId, typeId, name:id, status:'active', data: { ...data, ...(training ? { geo_dataset_kind:'training' } : {}) },
      visibility:'members',description:'',address:'',source:'Проверочная запись',verified:false,updatedAt:generatedAt,version:1 };
    entities.push(entity);
    return entity;
  };
  const shape = (record: Entity, kind: SyntheticMapKind, center: MapPoint, geometry: Record<string, unknown>) => {
    const [lon,lat] = syntheticCoordinates(center);
    Object.assign(record.data, { geo_source_id:'synthetic:caspian-v028:'+record.id, geo_longitude:lon, geo_latitude:lat,
      geo_synthetic_geometry:JSON.stringify({kind,height:0,levels:null,...geometry}) });
  };
  const building = (id: string, kind: 'house'|'shop'|'office'|'utility', x: number) => {
    const record = add(id,kind==='house'?'building':'facility','CS28-DISTRICT');
    shape(record,kind,[x,0],{ polygon:[[x-5,-5],[x+5,-5],[x+5,5],[x-5,5],[x-5,-5]], height:9,levels:3 });
    return record;
  };
  add('operational-city','city',null,{},false);
  add('operational-home','building','operational-city',{},false);
  add('CS28-DISTRICT','district','operational-city');
  building('CS28-H1','house',-3270);
  building('CS28-H2','house',-3260);
  building('CS28-H3','house',-3250);
  building('CS28-H4','house',-3240);
  building('CS28-SHOP','shop',-3210);
  building('CS28-OFFICE','office',-3200);
  building('CS28-UTILITY','utility',-3300);
  for (const [id,point,parent] of [
    ['junction-a',[-3300,0],'CS28-UTILITY'],
    ['junction-b',[-3294,4],'CS28-UTILITY'],
    ['foreign-junction',[-3200,0],'CS28-OFFICE'],
  ] as Array<[string,MapPoint,string]>) {
    shape(add(id,'hop_network_asset',parent),'node',point,{point,resource:'water',elevation:-1});
  }
  shape(add('shared-water','network','CS28-UTILITY',{resource:'water',length:8}), 'network',[-3297,2], { path:[[-3300,0],[-3297,4],[-3294,4]],resource:'water',elevation:-1,foreignInternal:'never-expose' });
  shape(add('shared-private-end','network','CS28-UTILITY',{resource:'water',length:100}), 'network',[-3250,0], { path:[[-3300,0],[-3200,0]],resource:'water',elevation:-1 });
  add('no-drawing','network','CS28-UTILITY',{ resource:'water',length:12345 });
  add('METER-SHOP-WATER','meter','CS28-SHOP',{ resource:'water',unit:'м³' });
  add('LIFT-H1-01','lift','CS28-H1',{ nextInspection:'2026-12-03' });
  add('LIFT-H1-02','lift','CS28-H1');
  add('LIFT-H3-01','lift','CS28-H3');
  add('LIFT-H3-02','lift','CS28-H3');
  add('lift-dossier','hop_lift_asset','LIFT-H1-01',{ liftReference:'LIFT-H1-01',nextInspection:'2026-12-03' });
  add('DEF-H1-LIFT','hop_defect','CS28-H1',{ reportedAt:'2026-12-05',caseStatus:'Получено' });
  add('ORG-KSK','organization','CS28-DISTRICT');
  add('ORG-OSI','organization','CS28-DISTRICT');
  add('ORG-H4','organization','CS28-DISTRICT');
  add('ORG-SHOP','organization','CS28-DISTRICT');
  add('ORG-OFFICE','organization','CS28-DISTRICT');
  add('ORG-LIFT','organization','CS28-DISTRICT');
  return { ...seed, mode:'operational', entities, types, audit:[], tariffs:[],
    relations:[
      relation('junction-a','shared-water'),relation('shared-water','junction-b'),
      relation('junction-a','shared-private-end'),relation('shared-private-end','foreign-junction'),
      relation('shared-water','CS28-H1'),relation('shared-water','CS28-H2'),
      relation('shared-water','CS28-H3'),
    ],
    ledger:[
      { id:'operational-ledger',entityId:'operational-home',fund:'current',kind:'income',amount:123,date:'2026-12-04',title:'Рабочее поступление',source:'Проверка',workId:null },
      { id:'training-ledger',entityId:'CS28-H1',fund:'current',kind:'income',amount:99,date:'2026-12-04',title:'Учебное поступление',source:'Проверка',workId:null },
    ],
    works:[{ id:'work-due',entityId:'CS28-H1',title:'Ремонт',description:'',priority:'normal',status:'in_progress',contractorId:null,
      dueDate:'2026-12-04',plannedAmount:0,actualAmount:0,acceptedAt:null,source:'Проверка',version:1 }],
    documents:[{ id:'doc-training',entityId:'CS28-H1',title:'Акт',category:'Осмотр',filename:'act.pdf',uploadedAt:'2026-11-30T21:00:00Z',
      validUntil:null,visibility:'staff',source:'Проверка',fileKey:'private-storage-key',mime:'application/pdf',size:1,version:1 }],
    readings:[{ id:'reading-shop',entityId:'CS28-SHOP',meterId:'METER-SHOP-WATER',date:'2026-12-01',value:27,
      createdAt:generatedAt,voidedAt:null,voidReason:null,source:'Ручной журнал',version:1 }],
  };
}
function session(account: string): WorkspaceSession {
  const definition = accountDefinitions.find(item => item.key === account)!;
  const principalId = 'test-' + account;
  return { principalId,email:definition.email,actor:definition.label,workspaceId,ownerId:'test-admin',isOwner:definition.admin,
    membership:definition.admin || definition.disabled || !definition.roots.length ? null : {
      id:'member-'+account,workspaceId,principalId,email:definition.email,organizationId:definition.organizationId,
      role:definition.role,entityIds:definition.roots,modules:definition.modules,validFrom:'2020-01-01T00:00:00Z',
      validTo:null,revokedAt:null,version:1,createdBy:'test-admin',
    } };
}
function permitted(state: WorkspaceState, who: WorkspaceSession, rootIds?: string[]) {
  return buildEngineeringReport(filterWorkspace(state, who), { ...window, rootIds,
    isOwner:who.isOwner, permissions:workspacePermissions(state, who), membershipId:who.membership?.id,
  });
}

test('engineering summary deduplicates overlapping selections and computes lengths from permitted paths', () => {
  const state = fixture();
  const report = permitted(state, session('admin'), ['CS28-H1','CS28-H2','CS28-UTILITY','CS28-H1']);
  assert.equal(report.asOf, '2026-12-09');
  assert.equal(report.roots.length, 3);
  const group = report.groups[0];
  assert.equal(group.kind, 'training');
  assert.equal(group.counts.house, 2);
  assert.equal(group.counts.utility, 1);
  assert.equal(group.counts.lift, 2);
  assert.equal(group.counts.overdueInspections, 1);
  assert.equal(group.counts.overdueWorks, 1);
  assert.equal(group.counts.defects, 1);
  assert.equal(group.counts.documents, 1);
  assert.equal(group.resources.find(item => item.key === 'water')?.lengthM, 108);
  assert.equal(group.resources.find(item => item.key === 'water')?.tracksWithoutPath, 1);
  assert.equal(group.records.filter(row => row.id === 'shared-water').length, 1);
  assert.doesNotMatch(JSON.stringify(report), /12345|private-storage-key|training-ledger|CS28-H3/);
  assert.match(engineeringReportCsv(report), /Учебные данные.*трасс|Учебные данные.*shared-water/);
});

test('engineering report applies persisted Caspian account scopes and replaces a previous role selection', () => {
  const state = fixture();
  const known = ['CS28-H1','CS28-H2','CS28-H3','CS28-H4','CS28-SHOP','CS28-OFFICE','CS28-UTILITY'];
  const roles: Record<string,string[]> = { admin:known, ksk:['CS28-H1','CS28-H2','CS28-UTILITY'], osi:['CS28-H3'],
    representative:['CS28-H4'], shop:['CS28-SHOP'], office:['CS28-OFFICE'], resident:['CS28-H2'], lift:[], unassigned:[], disabled:[] };
  for (const [account, allowed] of Object.entries(roles)) {
    const who = session(account), report = permitted(state, who);
    const buildings = report.groups.flatMap(group => group.records.filter(row => row.section === 'objects' && known.includes(row.id)).map(row => row.id));
    assert.deepEqual([...buildings].sort(), [...allowed].sort(), account);
    if (account === 'unassigned' || account === 'disabled') assert.deepEqual(report.groups, [], account);
    if (account === 'lift') assert.equal(report.groups[0].counts.lift, 4);
    if (account === 'ksk') {
      const water = report.groups[0].resources.find(row => row.key === 'water')!;
      assert.equal(water.lengthM, 8);
      assert.equal(water.tracksWithoutPath, 2);
      assert.doesNotMatch(JSON.stringify(report), /foreign-junction|CS28-OFFICE/);
      assert.match(report.groups.flatMap(item => item.records).find(row => row.id === 'doc-training')?.originalUrl || '', /membershipId=member-ksk/);
    }
    if (account === 'shop') {
      const reading = report.groups[0].records.find(row => row.id === 'reading-shop')!;
      assert.deepEqual([reading.date, reading.value, reading.unit, reading.openId], ['2026-12-01',27,'м³','METER-SHOP-WATER']);
    }
  }
  assert.throws(() => permitted(state, session('office'), ['CS28-OFFICE','CS28-SHOP']), { code:'NOT_FOUND' });
  assert.throws(() => permitted(state, session('shop'), ['CS28-OFFICE']), { code:'NOT_FOUND' });
});

test('authorized raw workspace projection does not expose a shared line’s private path or its derived length', () => {
  const state=fixture();
  const member=filterWorkspace(state, session('ksk'));
  const visible=member.entities.find(entity=>entity.id==='shared-water')!;
  const hidden=member.entities.find(entity=>entity.id==='shared-private-end')!;
  assert.match(String(visible.data.geo_synthetic_geometry), /water/);
  assert.doesNotMatch(JSON.stringify(visible), /never-expose/);
  for (const key of ['geo_synthetic_geometry','geo_source_id','geo_longitude','geo_latitude','length']) {
    assert.equal(hidden.data[key], undefined, key);
  }
  const owner=filterWorkspace(state, session('admin')).entities.find(entity=>entity.id==='shared-private-end')!;
  assert.deepEqual(owner.data,state.entities.find(entity=>entity.id===owner.id)!.data);
  assert.doesNotMatch(JSON.stringify(buildRecordExport(member,hidden.id,{workspaceId})), /\[-3300|foreign-junction/);
});

test('mixed scopes keep explicit training groups, financial totals, and document exports separate', () => {
  const state = fixture(), report = permitted(state, session('admin'), ['CS28-DISTRICT','operational-city']);
  assert.equal(report.groups.length, 2);
  assert.equal(report.groups.find(group => group.kind === 'operational')?.counts.house, 1);
  assert.equal(report.groups.find(group => group.kind === 'training')?.counts.house, 4);
  assert.equal(report.groups.find(group => group.kind === 'training')?.counts.shop, 1);
  assert.equal(report.groups.find(group => group.kind === 'training')?.counts.office, 1);
  const operational = buildRootReport(state, { ...window, rootId:'operational-city',isOwner:true });
  assert.equal(operational.finance?.current.income, 123);
  assert.doesNotMatch(JSON.stringify(operational), /training-ledger|doc-training/);
  const training = buildRootReport(state, { ...window, rootId:'CS28-DISTRICT',isOwner:true });
  assert.equal(training.finance?.current.income, 99);
  assert.equal(training.classification?.kind, 'training');
  assert.match(rootReportCsv(training), /Учебные данные/);
  const exported = buildRecordExport(state,'doc-training',{ workspaceId });
  assert.equal(exported.classification?.kind, 'training');
  assert.match(recordExportCsv(exported), /Учебные данные/);
});

test('the upgraded Caspian report counts the six mapped parcels and keeps each documentary record navigable', () => {
  const initial = createCaspianState({ createdAt: generatedAt, principalId: 'test-admin' });
  const upgrade = planCaspian029Commands(initial, generatedAt);
  assert.equal(upgrade.status, 'READY');
  const state = (upgrade.commands as Mutation[]).reduce((current, mutation) =>
    applyMutation(current, mutation, 'Администратор проверки', generatedAt, { isOwner: true, organizationId: null }),
  initial);
  const parcelIds = projectSyntheticMap(state, () => true, generatedAt).features
    .filter(feature => feature.kind === 'plot').map(feature => feature.entityId).sort();
  assert.equal(parcelIds.length, 6);
  const { groups } = permitted(state, session('admin'), ['CS28-DISTRICT']);
  assert.equal(groups.reduce((sum, group) => sum + group.counts.plot, 0), 6);
  const rows = groups.flatMap(group => group.records);
  assert.deepEqual(rows.filter(row => row.objectKind === 'plot').map(row => row.id).sort(), parcelIds);
  const fileRecordIds = ['PROPERTY-H1', 'PROPERTY-H2', 'PROPERTY-H3', 'PROPERTY-H4', 'PROPERTY-SHOP', 'PROPERTY-OFFICE'].sort();
  const fileRecords = rows.filter(row => row.objectKind === 'property_record');
  assert.deepEqual(fileRecords.map(row => row.id).sort(), fileRecordIds);
  for (const record of fileRecords) assert.equal(parseRecordRoute(record.route)?.id, record.id);

  const shop = session('shop');
  const documentOnly = { ...shop, membership: { ...shop.membership!, entityIds: ['PROPERTY-SHOP'] } };
  state.documents.push({
    id: 'parcel-proof', entityId: 'PROPERTY-SHOP', title: 'Основание участка', category: 'Правоустанавливающий документ',
    filename: 'parcel.pdf', uploadedAt: generatedAt, validUntil: null, visibility: 'staff', source: 'Проверка',
    fileKey: 'private-parcel-key', mime: 'application/pdf', size: 3, version: 1,
  });
  const restricted = permitted(state, documentOnly);
  assert.equal(restricted.groups.reduce((sum, group) => sum + group.counts.plot, 0), 1);
  const restrictedRows = restricted.groups.flatMap(group => group.records);
  assert.deepEqual(restrictedRows.filter(row => row.objectKind === 'plot').map(row => [row.id, row.mapped]),
    [['PROPERTY-SHOP', false]]);
  assert.ok(restrictedRows.find(row => row.id === 'parcel-proof')?.originalUrl);
  assert.doesNotMatch(JSON.stringify(restricted), /CS28-PLOT-SHOP|PROPERTY-OFFICE|private-parcel-key/);
  assert.throws(() => permitted(state, documentOnly, ['CS28-PLOT-SHOP']), { code: 'NOT_FOUND' });
});

test('unmapped operational parcels count by their visible land identifier within their dataset', () => {
  const state = fixture();
  const home = state.entities.find(entity => entity.id === 'operational-home')!;
  const addParcelRecord = (id: string, parentId: string, landIdentifier: string, training = false) => {
    state.entities.push({ ...home, id, name: id, parentId, typeId: 'hop_property_scope',
      data: { landIdentifier, ...(training ? { geo_dataset_kind: 'training' } : {}) } });
  };
  addParcelRecord('registry-parcel', 'operational-city', '19:301:001:923');
  addParcelRecord('property-card', 'operational-home', ' 19:301:001:923 ');
  addParcelRecord('second-parcel', 'operational-home', '19:301:001:924');
  addParcelRecord('unidentified', 'operational-home', '  ');
  addParcelRecord('training-parcel', 'CS28-H1', '19:301:001:923', true);
  const { groups } = permitted(state, session('admin'), ['operational-city']);
  const working = groups.find(group => group.kind === 'operational')!;
  const training = groups.find(group => group.kind === 'training')!;
  assert.equal(working.counts.plot, 2);
  assert.equal(training.counts.plot, 1);
  assert.deepEqual(working.records.filter(row => row.objectKind === 'plot').map(row => row.mapped), [false, false]);
  assert.equal(working.records.filter(row => row.objectKind === 'property_record').length, 1);
  assert.ok(working.records.every(row => row.id !== 'unidentified'));
});
