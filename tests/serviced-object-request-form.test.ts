import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createCaspianState } from '../lib/caspian-seed.ts';
import { isHouseEntity } from '../lib/house-scope.ts';
import { requestKindLabels,requestRelationLabels } from '../lib/request-contracts.ts';
import { actualCallback,elements,hookComponent } from './city-review1-component-harness.ts';
import type { WorkspaceMeta } from '../lib/contracts.ts';

const source=readFileSync(new URL('../components/RequestsPanel.tsx',import.meta.url),'utf8');
const requiresBasis=(kind:string)=>['protocol_copy','financial_documents'].includes(kind);
const LegalHelp=actualCallback('LegalHelp',source,{React}) as (props:{housing:boolean})=>React.ReactNode;
function harness(){return hookComponent('NewRequestForm',source,'{draft,change,submit,available}',{isHouseEntity,requiresBasis,requestKindLabels,requestRelationLabels,LegalHelp,Send:()=>null});}
function props(entityId:string,onSubmit=async()=>true){return {state:createCaspianState('2026-12-08T10:00:00Z'),meta:{requests:{createEntityIds:['CS28-H2','CS28-SHOP','CS28-OFFICE']}} as WorkspaceMeta,initialEntityId:entityId,busy:false,onSubmit,onClose:()=>{}};}
function offeredKinds(tree:unknown){const select=elements(tree).find(element=>element.type==='select'&&['general','maintenance','financial_documents','protocol_copy'].includes(String(element.props.value)))!;return [...elements(select.props.children)].filter(element=>element.type==='option').map(element=>element.props.value);}
test('C28 actual request form offers only neutral general/maintenance kinds for standalone office and shop',()=>{
  for(const id of ['CS28-OFFICE','CS28-SHOP']){const h=harness(),tree=h.render(props(id));assert.deepEqual(offeredKinds(tree),['general','maintenance']);const help=elements(tree).find(element=>element.type===LegalHelp)!;assert.equal(help.props.housing,false);h.unmount();}
  const home=harness(),tree=home.render(props('CS28-H2'));assert.deepEqual(new Set(offeredKinds(tree)),new Set(Object.keys(requestKindLabels)));assert.equal(elements(tree).find(element=>element.type===LegalHelp)!.props.housing,true);home.unmount();
});
test('C28 changing a housing request draft to a separate business clears an inapplicable housing kind',()=>{
  const h=harness(),input=props('CS28-H2');h.render(input);h.call('change','kind','financial_documents');h.render(input);assert.equal((h.capture.draft as {kind:string}).kind,'financial_documents');h.call('change','entityId','CS28-OFFICE');const tree=h.render(input);assert.equal((h.capture.draft as {kind:string}).kind,'general');assert.deepEqual(offeredKinds(tree),['general','maintenance']);h.unmount();
});
test('C28 revoked object choice keeps draft visible and prevents ordinary form submission',async()=>{
  let submissions=0;const h=harness(),input=props('CS28-OFFICE',async()=>{submissions++;return true;});h.render(input);input.meta={requests:{createEntityIds:[]}} as unknown as WorkspaceMeta;h.render(input);assert.equal(h.capture.available,false);await h.call('submit',{preventDefault(){}});assert.equal(submissions,0);assert.equal((h.capture.draft as {entityId:string}).entityId,'CS28-OFFICE');h.unmount();
});
test('C28 standalone explanatory UI gives internal control dates while housing reference remains conditional',()=>{
  const standalone=renderToStaticMarkup(React.createElement(React.Fragment,null,LegalHelp({housing:false}))),residential=renderToStaticMarkup(React.createElement(React.Fragment,null,LegalHelp({housing:true})));
  assert.match(standalone,/внутреннюю контрольную дату/);assert.doesNotMatch(standalone,/href="https:\/\/adilet|Для копии протокола/);assert.match(residential,/adilet\.zan\.kz/);assert.match(residential,/жилого дома/);
});
