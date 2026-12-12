// Execute actual TS callbacks and JSX branches. This is not a DOM/browser harness.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { getHouseScopeId } from '../lib/house-scope.ts';
import { getHousePassportRecordLocation } from '../lib/house-passport-search.ts';
import { resolveOperationRecordTarget, parseWorkspaceRoute, navigationWorkspaceId } from '../lib/workspace-route.ts';
import { formatRecordRoute, parseRecordRoute } from '../lib/record-tree.ts';
import { parseAktauRoute, normalizeHousePassportLocation } from '../lib/house-passport-route.ts';
import { navigationMembershipId, navigationContextError } from '../lib/workspace-context.ts';
import type { WorkspaceMeta, WorkspaceState } from '../lib/contracts.ts';

type Call = { setter: string; args: unknown[] };
type Env = Record<string, unknown>;
export const sourceRoot=path.resolve(fileURLToPath(new URL('..',import.meta.url)));
export const componentTypes=Object.fromEntries(['AktauExplorer','HousePassportNavigator','HouseDossier','Empty','CityEvidence'].map(name=>[name,()=>null]));
const sourceFile=(name:string,text:string)=>ts.createSourceFile(name,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
export function evaluate(expression:string,environment:Env):unknown {
  const context={React,...environment};
  const code=ts.transpileModule('globalThis.actual=('+expression+');',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText;
  vm.runInNewContext(code,context);return(context as Env).actual;
}
export function expression(source:string,predicate:(node:ts.Node,file:ts.SourceFile)=>boolean):string {
  const file=sourceFile('Actual.tsx',source);let found:ts.Node|undefined;
  const visit=(node:ts.Node)=>{if(!found&&predicate(node,file))found=node;else if(!found)ts.forEachChild(node,visit);};visit(file);
  if(!found)throw Error('Actual production expression absent');return found.getText(file);
}
export function callback(name:string,source:string,environment:Env):(...args:unknown[])=>unknown {
  const text=expression(source,node=>(ts.isFunctionDeclaration(node)||ts.isVariableDeclaration(node))&&node.name?.getText()===name);
  const file=sourceFile('Callback.tsx',text);const declaration=file.statements[0];
  const value=ts.isFunctionDeclaration(declaration)?text:text.slice(text.indexOf('=')+1);
  return evaluate(value,environment) as (...args:unknown[])=>unknown;
}
export function pendingRecord(source:string,state:WorkspaceState,id:string,meta:WorkspaceMeta={canWrite:true,storage:'standalone',signedIn:true,userLabel:'test',role:'owner',isOwner:true,demonstration:false}) {
  const fn=expression(source,node=>ts.isArrowFunction(node)&&node.body.getText().includes('const id=pendingRecordId;const record='));
  const names=[...new Set([...fn.matchAll(/\b(set[A-Z]\w*)\(/g)].map(match=>match[1]))],calls:Call[]=[];
  const environment={state,meta,pendingRecordId:id,getHouseScopeId,getHousePassportRecordLocation,resolveOperationRecordTarget,writeAktauRoute:(route:unknown)=>calls.push({setter:'writeAktauRoute',args:[route]}),aktauRouteRef:{current:{view:'city',featureId:null}},...Object.fromEntries(names.map(setter=>[setter,(...args:unknown[])=>calls.push({setter,args})]))};
  (evaluate(fn,environment) as ()=>void)();
  const value=(setter:string)=>calls.find(call=>call.setter===setter)?.args[0];
  return {calls,page:value('setPage') as string|undefined,selectedId:value('setSelectedId') as string|undefined,houseLocation:value('setHouseLocation'),section:value('setSection'),error:value('setError')};
}
export function houseRender(citySource:string,explorerSource:string,state:WorkspaceState,resolved:ReturnType<typeof pendingRecord>,synthetic:unknown,extra:Env={}) {
  const house=state.entities.find(entity=>entity.id===resolved.selectedId),noop=()=>{};
  const environment={...componentTypes,page:resolved.page,operationalHouse:house,houses:state.entities.filter(entity=>['building','geo_building'].includes(entity.typeId)),houseNodeId:(resolved.houseLocation as {nodeId:string})?.nodeId,houseLocation:resolved.houseLocation,state,meta:{isOwner:true,role:'owner'},activeWorkspaceId:'ws_'+'a'.repeat(32),isContextCurrent:()=>true,select:noop,setHouseNodeId:noop,setHouseLocation:noop,changeHouseLocation:noop,navigateAktau:noop,setAktauFeatureId:noop,acceptResponse:noop,openWorkspaceRecord:noop,openDocument:noop,renderHouseActivity:noop,openHouseModule:noop,openWorkCase:noop,setHouseEditor:noop,apiLink:(value:string)=>value,openAktauMap:noop,MapPin:()=>null,...extra};
  const jsx=expression(citySource,(node,file)=>ts.isJsxExpression(node)&&!!node.expression&&node.expression.getText(file).startsWith("page==='house-operations'&&"));
  const tree=evaluate(jsx.slice(1,-1),environment);
  const explorer=elements(tree).find(element=>element.type===componentTypes.AktauExplorer);
  if(!explorer)return {tree,navigator:elements(tree).find(element=>element.type===componentTypes.HousePassportNavigator)};
  const branch=expression(explorerSource,(node,file)=>ts.isConditionalExpression(node)&&node.getText(file).startsWith("view === 'house'")&&node.getText(file).includes('<HouseDossier'));
  const content=evaluate(branch,{...environment,view:'house',selectedSynthetic:synthetic,initialNodeId:explorer.props.initialNodeId,location:explorer.props.location,onLocationChange:explorer.props.onLocationChange,workspace:state,workspaceId:environment.activeWorkspaceId,onCommitted:noop,onOpenPassport:noop,onOpenDocument:noop,onOpenWork:noop,setRecordEditor:noop,transport:{url:(value:string)=>value},showHouseOnMap:noop,showHouseRecordOnMap:noop,syntheticByEntity:new Map(),houseBuilding:{id:'real-building'},FEATURED_HOUSE_ID:'real-featured',houseDossier:null,guide:{},showPlace:noop,t2DemoRequest:undefined,trainingSelection:React.createElement('div',null,'synthetic summary'),...extra});
  return {tree,explorer,content,navigator:elements(content).find(element=>element.type===componentTypes.HousePassportNavigator)};
}
export function panel(source:string) {
  const exports:Record<string,unknown>={};const code=ts.transpileModule(source.replace(/^import.*$/gm,''),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText;
  vm.runInNewContext(code,{React,exports});return exports as {default:(props:{state:WorkspaceState;recordId:string;onOpenRecord:(id:string)=>void})=>unknown;caspianCaseReferences:(state:WorkspaceState)=>Array<{id:string;targetId:string;title:string;context?:string}>};
}
export function elements(tree:unknown):Array<{type:unknown;props:Record<string,unknown>}> {if(Array.isArray(tree))return tree.flatMap(elements);if(!tree||typeof tree!=='object'||!('props'in tree))return[];const node=tree as {type:unknown;props:Record<string,unknown>};return[node,...elements(node.props.children)];}
export function textOf(tree:unknown):string {if(Array.isArray(tree))return tree.map(textOf).join('');if(typeof tree==='string'||typeof tree==='number')return String(tree);return tree&&typeof tree==='object'&&'props'in tree?textOf((tree as {props:{children?:unknown}}).props.children):'';}
export function historyCallback(source:string,hash:string) {
  const text=expression(source,node=>ts.isVariableDeclaration(node)&&node.name.getText()==='sync'&&node.initializer?.getText().includes('pendingWorkspaceEntry.current=null')===true),calls:Call[]=[];
  const fn=text.slice(text.indexOf('=')+1),setters=[...new Set([...fn.matchAll(/\b(set[A-Z]\w*)\(/g)].map(match=>match[1]))];
  const env={window:{location:{hash},sessionStorage:{}},mapRequestNonce:{current:0},setAktauMapRequest:(update:(current:null)=>unknown)=>calls.push({setter:'setAktauMapRequest',args:[update(null)]})};
  const syncMapRequest=callback('syncMapRequest',source,env);
  (evaluate(fn,{...env,syncMapRequest,navigationWorkspaceId,navigationMembershipId,navigationContextError,parseWorkspaceRoute,parseRecordRoute,parseAktauRoute,restoreWorkspaceContext:()=>'',normalizeHousePassportLocation,pendingWorkspaceEntry:{current:null},selectedWorkspaceRef:{current:'ws_'+'a'.repeat(32)},selectedMembershipRef:{current:''},projection:{current:null},loadedWorkspaceRef:{current:''},mutationEpoch:{current:0},loadGeneration:{current:0},contextEpoch:{current:0},aktauRouteRef:{current:null},...Object.fromEntries(setters.map(setter=>[setter,(...args:unknown[])=>calls.push({setter,args})]))}) as ()=>void)();return calls;
}
export function readSources(root=sourceRoot){return {city:fs.readFileSync(path.join(root,'components/CityApp.tsx'),'utf8'),explorer:fs.readFileSync(path.join(root,'components/AktauExplorer.tsx'),'utf8'),panel:fs.readFileSync(path.join(root,'components/CaspianCasePanel.tsx'),'utf8')};}
export {formatRecordRoute,parseRecordRoute};
