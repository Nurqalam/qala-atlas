// Actual component bodies and native React elements, without DOM or a browser.
// Only hook storage and the wire/props supplied by each test are controlled.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import ts from 'typescript';
import React from 'react';
import { CityClientError, cityRequest } from '../lib/city-client.ts';
import { incidentPriorityLabels, incidentStatusLabels } from '../lib/city-incident-contracts.ts';
import { HOUSE_NETWORK_RELATION_LABELS } from '../lib/house-network.ts';

export const incidentSource=readFileSync(new URL('../components/CityIncidentsPanel.tsx',import.meta.url),'utf8');
export const relationSource=readFileSync(new URL('../components/CityRelationsPanel.tsx',import.meta.url),'utf8');
type Callback=(...args:unknown[])=>unknown;
export function declaration(name:string,source:string):string {
  const file=ts.createSourceFile('ActualReview1.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let found:ts.Node|undefined;
  const visit=(node:ts.Node)=>{if(ts.isFunctionDeclaration(node)&&node.name?.text===name)found=node;if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text===name){const value=node.initializer;found=value&&ts.isCallExpression(value)&&value.expression.getText(file)==='useCallback'?value.arguments[0]:value;}ts.forEachChild(node,visit);};visit(file);
  if(!found)throw new Error('Actual declaration missing: '+name);return found.getText(file);
}
export function valueOf(text:string,environment:Record<string,unknown>):unknown {
  const context={...environment};vm.runInNewContext(ts.transpileModule('globalThis.actual=('+text+');',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.React}}).outputText,context);return(context as Record<string,unknown>).actual;
}
export function actualCallback(name:string,source:string,environment:Record<string,unknown>):Callback{return valueOf(declaration(name,source),environment) as Callback;}
export function attribute(tag:string,name:string,source:string,environment:Record<string,unknown>):Callback {
  const file=ts.createSourceFile('ActualReview1.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let expression:ts.Expression|undefined;
  const visit=(node:ts.Node)=>{if((ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node))&&node.tagName.getText(file)===tag){const attr=node.attributes.properties.find(p=>ts.isJsxAttribute(p)&&p.name.getText(file)===name);if(attr&&ts.isJsxAttribute(attr)&&attr.initializer&&ts.isJsxExpression(attr.initializer))expression=attr.initializer.expression;}ts.forEachChild(node,visit);};visit(file);if(!expression)throw new Error('Actual attribute missing: '+tag+'.'+name);return valueOf(expression.getText(file),environment) as Callback;
}
export function hookComponent(name:string,source:string,capture:string,environment:Record<string,unknown>={},returnTag='form') {
  const cells:unknown[]=[],effects=new Map<number,{deps?:unknown[];cleanup?:()=>void}>(),updates:Array<{index:number;value:unknown}>=[];
  let index=0,captured:Record<string,unknown>={},mounted=true;const pending:Array<()=>void>=[];
  function effect(callback:()=>void|(()=>void),deps?:unknown[]){const n=index++,prior=effects.get(n);if(prior&&deps&&prior.deps&&deps.length===prior.deps.length&&deps.every((v,i)=>Object.is(v,prior.deps![i])))return;pending.push(()=>{prior?.cleanup?.();const cleanup=callback();effects.set(n,{deps,cleanup:typeof cleanup==='function'?cleanup:undefined});});}
  const fnText=declaration(name,source).replace(/^export default /,'').replace(`return <${returnTag}`,`globalThis.capture(${capture});return <${returnTag}`);
  const fn=valueOf(fnText,{
    React,crypto:webcrypto,Date,Intl,JSON,Error,CityClientError,cityRequest,
    Field:()=>null,DocumentPicker:()=>null,incidentPriorityLabels,incidentStatusLabels,HOUSE_NETWORK_RELATION_LABELS,date:(v:unknown)=>String(v||''),
    useState(initial:unknown){const n=index++;if(!(n in cells))cells[n]=typeof initial==='function'?(initial as ()=>unknown)():initial;return[cells[n],(next:unknown)=>{cells[n]=typeof next==='function'?(next as (value:unknown)=>unknown)(cells[n]):next;updates.push({index:n,value:cells[n]});}];},
    useRef(initial:unknown){const n=index++;if(!(n in cells))cells[n]={current:initial};return cells[n];},
    useEffect:effect,useLayoutEffect:effect,useCallback:(callback:unknown)=>callback,capture:(next:Record<string,unknown>)=>{captured=next;},...environment,
  }) as (props:Record<string,unknown>)=>unknown;
  return {
    render(props:Record<string,unknown>){if(!mounted)throw new Error('Unmounted harness instance cannot be rendered again');index=0;const result=fn(props);while(pending.length)pending.shift()!();return result;},
    get capture(){return captured;},cells,updates,
    call(name:string,...args:unknown[]){const fn=captured[name];if(typeof fn!=='function')throw new Error('Actual callback not captured: '+name);return(fn as Callback)(...args);},
    unmount(){mounted=false;for(const entry of effects.values())entry.cleanup?.();effects.clear();},
  };
}
export function incidentFormHarness(){return hookComponent('IncidentForm',incidentSource,'{submit,compare,current,stale,base,pending,uncertain,input,setInput,setReason,setConfirmation,setResponsible,setReviewer,setTemplate,setExecutor,setWorkTitle,setWorkDescription,setWorkDue,setRequired,setDocuments}',{inputFrom:actualCallback('inputFrom',incidentSource,{}),actionLabels:valueOf(declaration('actionLabels',incidentSource),{})});}
export function relationEditorHarness(){return hookComponent('RelationEditor',relationSource,'{save,compare,current,input,setInput,setReason,version,busy,error,conflict}');}
export function elements(tree:unknown):Array<{type:unknown;props:Record<string,unknown>}> {if(Array.isArray(tree))return tree.flatMap(elements);if(!tree||typeof tree!=='object'||!('props'in tree))return[];const node=tree as {type:unknown;props:Record<string,unknown>};return[node,...elements(node.props.children)];}
export function textOf(tree:unknown):string {if(Array.isArray(tree))return tree.map(textOf).join('');if(typeof tree==='string'||typeof tree==='number')return String(tree);return tree&&typeof tree==='object'&&'props'in tree?textOf((tree as {props:{children?:unknown}}).props.children):'';}
