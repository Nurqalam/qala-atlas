import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';
import type {WorkspaceResponse, WorkspaceState} from '../lib/contracts.ts';
import * as importer from '../lib/importer.ts';
import {createSeedState} from '../lib/seed.ts';
import {elements,textOf} from './caspian-r1-navigation-harness.ts';

const source = readFileSync(new URL('../components/ImportPanel.tsx',import.meta.url),'utf8');
const code = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
const wireText='typeId;name;source\nbuilding;Учебный объект;Пример';
const waitForHandlers=()=>new Promise<void>(resolve=>setImmediate(resolve));

function harness() {
  const slots: unknown[]=[];
  let position=0;
  const react = {
    useState(initial: unknown) {
      const index=position++;
      if (!(index in slots)) slots[index]=typeof initial==='function'?initial():initial;
      return [slots[index],(next:unknown)=>{slots[index]=typeof next==='function'?next(slots[index]):next;}];
    },
    useRef(current:unknown) {
      const index=position++;
      return slots[index] ?? (slots[index]={current});
    },
    useEffect() {},
  };
  const requests: {path:string;json:unknown;send:(response:Response)=>void}[]=[];
  const transport={fetch:(path:string,init:RequestInit)=>new Promise<Response>(send=>{
    assert.equal(init.method,'POST');
    requests.push({path,json:JSON.parse(String(init.body)),send});
  })};
  type Props={state:WorkspaceState; workspaceId:string; canWrite:boolean; onCommitted:(value:WorkspaceResponse)=>void};
  const compiled:{ImportPanel?:(props:Props)=>{type:(props:Props)=>unknown;props:Props}}={};
  new Function('require','exports',code)((name:string)=>{
    if (name==='react') return react;
    if (name==='react/jsx-runtime') return jsx;
    if (name==='@/lib/importer') return importer;
    if (name==='./WorkspaceContext') return {useWorkspaceTransport:()=>transport};
    if (name==='lucide-react') return new Proxy({},{get:()=>()=>null});
    assert.equal(name,'./import-quality.css');
    return {};
  },compiled);
  const committed:WorkspaceResponse[]=[];
  const state={...createSeedState(),revision:2230};
  const render=(overrides:Partial<Props>={})=>{
    position=0;
    const wrapper=compiled.ImportPanel!({state,workspaceId:'ws_'+'a'.repeat(32),canWrite:true,onCommitted:value=>committed.push(value),...overrides});
    return wrapper.type(wrapper.props);
  };
  return {requests,committed,state,render};
}

const button=(tree:unknown,label:string)=>elements(tree).find(node=>node.type==='button'&&textOf(node.props.children)===label)?.props;
const status=(tree:unknown,id:string)=>elements(tree).find(node=>node.props.id===id&&node.props.role==='status')?.props;
const checked = {preview:{revision:2230,total:96,createCount:96,updateCount:0,errors:[],rows:[],valid:true}};

test('file metadata, preview wait and save wait stay visible without issuing a duplicate request',async()=>{
  const app=harness();
  const file=new File([wireText],'квартиры.csv',{type:'text/csv'});
  const target=elements(app.render()).find(node=>node.type==='input'&&node.props.type==='file')!;
  (target.props.onChange as (event:unknown)=>void)({currentTarget:{files:[file],value:file.name}});
  assert.equal(textOf(status(app.render(),'qala-import-check-status')?.children),'Читаем выбранный файл.');
  await waitForHandlers();
  assert.match(textOf(app.render()),new RegExp(`квартиры\\.csv · ${file.size} Б`,'u'));

  const inspect=button(app.render(),'Проверить данные')!.onClick as ()=>void;
  inspect(); inspect();
  assert.equal(app.requests.length,1);
  assert.deepEqual(app.requests[0].json,{phase:'preview',format:'csv',text:wireText,revision:2230});
  assert.equal(app.requests[0].path,'/api/import');
  const waiting=app.render();
  assert.equal(button(waiting,'Проверяем…')?.disabled,true);
  const wait=status(waiting,'qala-import-check-status');
  assert.equal(wait?.['aria-live'],'polite');
  assert.match(textOf(wait?.children),/данные ещё не сохранены/u);

  app.requests[0].send(Response.json(checked));
  await waitForHandlers();
  const ready=app.render();
  assert.equal(button(ready,'Проверить данные')?.disabled,false);
  assert.equal(button(ready,'Сохранить')?.disabled,false);
  assert.equal(button(app.render({state:{...app.state,revision:2231}}),'Сохранить')?.disabled,true);
  const save=button(ready,'Сохранить')!.onClick as ()=>void;
  save(); save(); inspect();
  assert.equal(app.requests.length,2);
  assert.deepEqual(app.requests[1].json,{phase:'commit',format:'csv',text:wireText,revision:2230});
  const saving=app.render();
  assert.equal(button(saving,'Сохраняем…')?.disabled,true);
  assert.equal(button(saving,'Проверить данные')?.disabled,true);
  assert.match(textOf(status(saving,'qala-import-save-status')?.children),/Дождитесь подтверждения/u);

  const state={...app.state,revision:2231};
  app.requests[1].send(Response.json({state,meta:{canWrite:true},summary:{created:96,updated:0}}));
  await waitForHandlers();
  assert.equal(app.committed.length,1);
  assert.equal(app.committed[0].state.revision,2231);
  assert.match(textOf(app.render()),/Импорт сохранён/u);
  assert.doesNotMatch(textOf(app.render()),/квартиры.csv/u);
});
