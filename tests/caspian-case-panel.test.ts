import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createCaspianState } from '../lib/caspian-seed.ts';
import type { WorkspaceState } from '../lib/contracts.ts';

const source=readFileSync(new URL('../components/CaspianCasePanel.tsx',import.meta.url),'utf8');
const moduleCode=ts.transpileModule(source.replace(/^import.*$/gm,''),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React}}).outputText;
const exported:{default?:(props:{state:WorkspaceState;recordId:string;onOpenRecord:(id:string)=>void})=>React.ReactNode}={};
vm.runInNewContext(moduleCode,{React,exports:exported});
const Panel=exported.default!;
function elements(tree:React.ReactNode):React.ReactElement<Record<string,unknown>>[]{
  if(Array.isArray(tree))return tree.flatMap(elements);
  if(!React.isValidElement<Record<string,unknown>>(tree))return [];
  return [tree,...elements(tree.props.children as React.ReactNode)];
}
test('C28 case UI renders actual projected record titles and routes clicks to their actual IDs',()=>{
  const state=createCaspianState('2026-12-08T10:00:00Z'),opened:string[]=[],tree=Panel({state,recordId:'CS28-OFFICE',onOpenRecord:id=>opened.push(id)}),html=renderToStaticMarkup(React.createElement(React.Fragment,null,tree));
  assert.match(html,/Офис · отдельное владение/);assert.match(html,/Офис · вентиляция/);
  const target=elements(tree).find(element=>element.type==='button'&&element.props.children===state.entities.find(entity=>entity.id==='HVAC-OFFICE-01')!.name)!;
  assert.ok(target);(target.props.onClick as ()=>void)();assert.deepEqual(opened,['HVAC-OFFICE-01']);assert.doesNotMatch(html,/geo_synthetic_geometry|\[&quot;CS28-/);
});
test('C28 case UI never manufactures links or names for foreign IDs missing from the current server projection',()=>{
  const state=createCaspianState('2026-12-08T10:00:00Z'),own=state.entities.find(entity=>entity.id==='CS28-OFFICE-C01')!;
  own.data.caseRecordIds=JSON.stringify(['SECRET_FOREIGN_ID','PROPERTY-OFFICE']);
  state.entities=state.entities.filter(entity=>['CS28-OFFICE','CS28-OFFICE-C01','PROPERTY-OFFICE'].includes(entity.id));
  const tree=Panel({state,recordId:'CS28-OFFICE',onOpenRecord:()=>{}}),html=renderToStaticMarkup(React.createElement(React.Fragment,null,tree));
  assert.doesNotMatch(html,/SECRET_FOREIGN_ID|Магазин|CS28-H1/);assert.ok(html.includes(state.entities.find(entity=>entity.id==='PROPERTY-OFFICE')!.name));
  const cleared=structuredClone(state);cleared.entities=[];assert.equal(Panel({state:cleared,recordId:'CS28-OFFICE',onOpenRecord:()=>{}}),null,'revoked or switched projection leaves no cached old case content');
});
test('C28 malformed case JSON yields no executable links and record text is escaped by the normal React renderer',()=>{
  const state=createCaspianState('2026-12-08T10:00:00Z'),item=state.entities.find(entity=>entity.id==='CS28-OFFICE-C01')!;
  item.data.caseRecordIds='{broken';item.name='<script>foreign()</script>';state.entities=state.entities.filter(entity=>entity.id===item.id);
  const tree=Panel({state,recordId:'CS28-OFFICE',onOpenRecord:()=>{}}),html=renderToStaticMarkup(React.createElement(React.Fragment,null,tree));
  assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script>/);assert.equal(elements(tree).filter(element=>element.type==='button').length,1,'only actual case navigation remains');
});
