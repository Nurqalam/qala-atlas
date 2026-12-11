import * as atlasModule from '../components/atlas-r13.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import * as icons from 'lucide-react';
import ts from 'typescript';
import * as evidence from '../lib/aktau-evidence.ts';
import { formatAktauRoute, parseAktauRoute } from '../lib/house-passport-route.ts';
import { createCaspianState } from '../lib/caspian-seed.ts';
import { projectSyntheticMap } from '../lib/caspian-map.ts';
import * as syntheticSync from '../lib/synthetic-map-sync.ts';
import type { AktauView } from '../lib/aktau-evidence.ts';
import type { WorkspaceMeta } from '../lib/contracts.ts';
import type { AktauExplorerMemory } from '../components/AktauExplorer';

const workspaceId = 'ws_acc53cd25d231c295cbdcd7cf4c6a940';
const room = 'synthetic:caspian-v028:CS28-H1';
const tick = () => new Promise<void>(done => setImmediate(done));
const compile = (source: string) => ts.transpileModule(source,{compilerOptions:{
  module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX,
}}).outputText;
const component = (name: string) => readFileSync(new URL('../components/'+name,import.meta.url),'utf8');
const hookCode = compile(component('useAktauAssets.ts'));
const explorerSource = component('AktauExplorer.tsx');
const explorerCode = compile(explorerSource);

type Assets = ReturnType<typeof import('../components/useAktauAssets').useAktauAssets>;
function assetsHarness() {
  const requests: Array<{filename: string; signal: AbortSignal; respond: (response: Response) => void}> = [];
  type Slot = { value?: unknown; deps?: unknown[]; cleanup?: () => void };
  const slots: Slot[] = [];
  const effects: (()=>void)[] = [];
  let cursor = 0;
  const hooks = {
    useState<T>(value: T) {
      const slot = slots[cursor++] ?? (slots[cursor-1]={value});
      return [slot.value, (updated: T) => { slot.value=updated; }];
    },
    useEffect(run: ()=>(()=>void)|undefined,deps: unknown[]) {
      const slot=slots[cursor++] ?? (slots[cursor-1]={});
      if (!slot.deps || deps.some((dep,index)=>dep!==slot.deps?.[index])) effects.push(()=>{
        slot.cleanup?.();
        slot.deps=deps;
        slot.cleanup=run();
      });
    },
  };
  const load = (name: string) => {
    if (name==='react') return hooks;
    if (name.endsWith('/aktau-evidence')) return evidence;
    if (name.endsWith('/synthetic-map-sync')) return syntheticSync;
    throw Error('Unexpected hook dependency '+name);
  };
  const fetchAsset = (url: string, options: RequestInit) => new Promise<Response>((resolve,reject)=>{
    assert.ok(options.signal);
    const signal=options.signal;
    const filename=url.replace('/data/aktau/','');
    requests.push({filename,signal,respond:resolve});
    signal.addEventListener('abort',()=>reject(new Error('Aborted')),{once:true});
  });
  const exports = {} as {useAktauAssets:(view:AktauView,selectedId:string|null)=>Assets};
  new Function('require','exports','fetch',hookCode)(load,exports,fetchAsset);
  return {
    requests,
    render(view:AktauView,selectedId:string|null=null) {
      cursor=0;
      const result=exports.useAktauAssets(view,selectedId);
      effects.splice(0).forEach(run=>run());
      return result;
    },
    finish:()=>slots.forEach(slot=>slot.cleanup?.()),
  };
}

test('deep training links for seven principal sites issue no map, dossier, guide or places requests',()=>{
  const app=assetsHarness();
  try {
    for (const id of ['H1','H2','H3','H4','SHOP','OFFICE','UTILITY']) {
      const url=formatAktauRoute({view:'house',featureId:'synthetic:caspian-v028:CS28-'+id,workspaceId,location:{nodeId:'services.reports'}});
      const route=parseAktauRoute(url);
      assert.ok(route);
      app.render(route.view,route.featureId);
    }
    assert.equal(app.requests.length,0);
    app.render('sources');
    assert.deepEqual(app.requests.map(item=>item.filename),['city-guide.json']);
    app.render('house',room);
    assert.ok(app.requests[0].signal.aborted);
    assert.equal(app.requests.length,1);
  } finally { app.finish(); }
});

test('map, places and dossier settle independently, with a scoped retry and retained completed files',async()=>{
  const app=assetsHarness();
  try {
    app.render('city');
    assert.deepEqual(app.requests.map(item=>item.filename),['city.json','green-plaza-8.json','places.json']);
    app.requests[0].respond(new Response('unavailable',{status:503}));
    app.requests[1].respond(Response.json({schemaVersion:1,id:'green-plaza-8',featureId:evidence.FEATURED_HOUSE_ID,complexFeatureIds:[],places:[],sources:[],facts:[],documents:[]}));
    app.requests[2].respond(Response.json({schemaVersion:1,places:[],sourceTimestamp:'2026-12-10'}));
    await tick();
    let value=app.render('city');
    assert.equal(value.city.phase,'error');
    assert.equal(value.dossier.phase,'ready');
    assert.equal(value.places.phase,'ready');
    app.render('house',room);
    assert.equal(app.requests.length,3);
    value=app.render('district');
    value.city.retry();
    value=app.render('district');
    assert.equal(value.city.phase,'loading');
    assert.equal(app.requests[3].filename,'city.json');
    app.requests[3].respond(Response.json({schemaVersion:1,buildings:[],roads:[],areas:[],labels:[],initialBounds:[0,0,1,1],manifest:{datasetId:'test-map',origin:[0,0],statistics:{}}}));
    await tick();
    assert.equal(app.render('district').city.phase,'ready');
    app.render('house',room);
    assert.equal(app.render('city').city.phase,'ready');
    assert.equal(app.requests.length,4,'successfully read files are reused between views');
  } finally {app.finish();}
});

test('switching pilot houses only displays material for the active contour', async () => {
  const app = assetsHarness();
  const ids = evidence.aktauDossierFeatures;
  const show = (id: keyof typeof ids) => app.render('house', ids[id]).dossier;
  const reply = (id: keyof typeof ids) => Response.json({
    schemaVersion: 1, id, featureId: ids[id], complexFeatureIds: [ids[id]], places: [], sources: [], facts: [], documents: [],
  });
  try {
    assert.equal(show('renion-park-27').phase, 'loading');
    const park = app.requests.find(request => request.filename === 'renion-park-27.json')!;
    park.respond(reply('renion-park-27'));
    await tick();
    assert.equal(show('renion-park-27').data?.id, 'renion-park-27');
    assert.equal(show('renion-house-43').data, undefined);
    const house = app.requests.find(request => request.filename === 'renion-house-43.json')!;
    house.respond(reply('renion-park-27'));
    await tick();
    const failed = show('renion-house-43');
    assert.equal(failed.phase, 'error');
    failed.retry();
    assert.equal(show('renion-house-43').phase, 'loading');
    app.requests.at(-1)!.respond(reply('renion-house-43'));
    await tick();
    assert.equal(show('renion-house-43').data?.id, 'renion-house-43');
  } finally { app.finish(); }
});

const libraries = new Map<string,unknown>();
for (const [,id] of explorerSource.matchAll(/from ['"](@\/lib\/[^'"]+)['"]/gu)) {
  libraries.set(id,await import(new URL('../'+id.slice(2)+'.ts',import.meta.url).href));
}
const trainingState=createCaspianState('2026-12-08T10:00:00.000Z');
const meta: WorkspaceMeta={workspaceId,storage:'standalone',signedIn:true,role:'owner',isOwner:true,canWrite:true,demonstration:false,userLabel:'Owner'};
const snapshot=projectSyntheticMap(trainingState,()=>true);
function renderExplorer(phase: 'ready'|'denied', view: AktauView, featureId: string|null, memory?: React.RefObject<AktauExplorerMemory|null>, overrideMeta=meta) {
  const camera = React.createContext(null);
  const noop=()=>null;
  const retry=()=>{};
  const unavailable={phase:'error',retry};
  const exports={} as {default:React.ComponentType<Record<string,unknown>>};
  const modules: Record<string,unknown>={
    react:React,'react/jsx-runtime':jsxRuntime,'lucide-react':icons,
    './WorkspaceContext':{useWorkspaceTransport:()=>({url:(value:string)=>value})},
    './useAktauAssets':{useAktauAssets:()=>({city:unavailable,dossier:unavailable,guide:unavailable,places:unavailable})},
    './useSyntheticMap':{useSyntheticMap:()=>({status:phase==='ready'?{phase,data:snapshot}:{phase},retry})},
    './atlas-r13':atlasModule,'./AtlasHomeR13':{AtlasHomeR13:noop},
    './aktau-camera-context':{AktauCameraContext:camera},
    './AktauDossier':{CityEvidence:noop,HouseDossier:noop,PlaceCards:noop,PlaceIcon:noop,SourceLinks:noop},
    './HousePassportNavigator':{default:(props:{houseId:string;location:{nodeId:string}})=>React.createElement('h2',null,[props.houseId,props.location.nodeId].join(' '))},
    './HouseRecordEditor':{default:noop},'./CityOperationsPanel':{default:noop},
    './DocumentLibrary':{ObjectMediaGallery:noop},'./ui-helpers':{Modal:noop,date:String,number:Number},
  };
  const load=(name:string)=>{
    if (name in modules) return modules[name];
    if (libraries.has(name)) return libraries.get(name);
    if (name.endsWith('.css')) return {};
    throw Error('Unexpected Explorer dependency '+name);
  };
  new Function('require','exports',explorerCode)(load,exports);
  return renderToStaticMarkup(React.createElement(exports.default,{
    workspace:trainingState,meta:overrideMeta,workspaceId,view,selectedId:featureId,mapMemory:memory,location:{nodeId:'services.reports'},
    onSelect:noop,onViewChange:noop,onOpenPassport:noop,onCommitted:noop,isContextCurrent:()=>true,
  }));
}

test('the live Explorer branch renders a training record when all public assets failed',()=>{
  assert.match(renderExplorer('ready','house',room),/<h2>CS28-H1 services\.reports<\/h2>/u);
  const denied=renderExplorer('denied','house',room);
  assert.match(denied,/Учебный слой недоступен/u);
  assert.doesNotMatch(denied,/CS28-H1 services\.reports|Здание не найдено/u);
  const map=renderExplorer('ready','city',room);
  assert.match(map,/Не удалось загрузить карту города/u);
  assert.match(map,/Открыть рабочий паспорт/u,'the training map sidecard remains available');
  assert.match(renderExplorer('ready','city',null),/Здания района/u,'the training district remains selectable without base geometry');
});

test('a same-context remount restores the map search and mode, while another actor receives fresh defaults',()=>{
  const memory={current:{scope:JSON.stringify([workspaceId,workspaceId,undefined,undefined,true,undefined,'Owner','owner',true,undefined,undefined,undefined]),areas:{atlas:{query:'Учебный поиск',mode:'2d'}}}} as React.RefObject<AktauExplorerMemory>;
  const saved=renderExplorer('ready','city',room,memory);
  assert.match(saved,/value="Учебный поиск"/u);
  assert.match(saved,/aria-pressed="true" class="active">2D/u);
  const switched=renderExplorer('ready','city',room,memory,{...meta,userLabel:'Another actor'});
  assert.doesNotMatch(switched,/Учебный поиск/u);
  assert.match(switched,/aria-pressed="true" class="active">3D/u);
});
