import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedState } from '../lib/seed.ts';
import { applyMutation, DomainError, financialSummary, getDescendants, getRelatedEntities } from '../lib/domain.ts';
import type { Mutation, Entity } from '../lib/contracts.ts';

const NOW='2026-11-26T12:00:00.000Z';
const mutate=(mutation:Mutation)=>applyMutation(createSeedState(),mutation,'Test owner',NOW);
const update=(patch: Partial<Entity>):Mutation=>({action:'entity.update',id:'building-18',version:1,patch});
function reject(mutation:Mutation,code:DomainError['code']='VALIDATION') { assert.throws(()=>mutate(mutation),(error:unknown)=>error instanceof DomainError && error.code===code); }

test('seed is a referentially coherent, expressly synthetic graph',()=>{
 const s=createSeedState(); const ids=new Set(s.entities.map(e=>e.id)); const types=new Map(s.types.map(t=>[t.id,t]));
 assert.equal(ids.size,s.entities.length);assert.ok(s.entities.length>=45);assert.equal(s.mode,'demo');
 for(const e of s.entities){assert.ok(types.has(e.typeId));assert.ok(e.parentId===null||ids.has(e.parentId));assert.equal(e.verified,false);assert.match(e.source,/Учебный/);assert.equal(getDescendants(s,e.id).some(x=>x.id===e.id),false);for(const key of Object.keys(e.data))assert.ok(types.get(e.typeId)!.fields.some(f=>f.key===key));}
 for(const r of s.relations){assert.ok(ids.has(r.fromId)&&ids.has(r.toId));}
 for(const w of s.works){assert.ok(ids.has(w.entityId));assert.ok(w.contractorId===null||ids.has(w.contractorId));}
 for(const d of s.documents){assert.ok(ids.has(d.entityId));assert.equal(d.demo,true);assert.equal(d.mime,'text/plain');assert.match(d.filename,/\.txt$/);}
 for(const l of s.ledger){assert.ok(ids.has(l.entityId));assert.ok(l.workId===null||s.works.some(w=>w.id===l.workId));}
});
test('seed editions do not share mutable arrays',()=>{const a=createSeedState(),b=createSeedState();a.entities[0].name='Changed';assert.notEqual(a.entities[0].name,b.entities[0].name);});
test('house financial proof separates cash, funds and outstanding commitments',()=>{
 const s=financialSummary(createSeedState(),'building-18');assert.equal(s.current,7480000);assert.equal(s.savings,13360000);assert.equal(s.total,20840000);assert.equal(s.commitments,6050000);assert.equal(s.available,14790000);assert.equal(s.income,2560000);assert.equal(s.expenses,920000);assert.equal(s.asOf,'2026-11-26');assert.equal(s.funds.current.available,5630000);assert.equal(s.funds.savings.available,9160000);
});
test('city aggregation counts ledger postings once and does not count connected neighbors twice',()=>{const state=createSeedState();assert.equal(financialSummary(state,'city-1').total,financialSummary(state,'building-18').total);assert.equal(financialSummary(state,'building-19').total,0);assert.equal(financialSummary(state,'network-water-1').total,0);});
test('absence of financial records stays empty rather than implying a bank verification',()=>{const v=financialSummary(createSeedState(),'building-19');assert.equal(v.asOf,null);assert.equal(v.total,0);});
test('entity update preserves old immutable revision in audit and caller input',()=>{
 const original=createSeedState();const out=applyMutation(original,update({name:'Новый заголовок'}),'Test owner',NOW);const old=original.entities.find(e=>e.id==='building-18')!;const changed=out.entities.find(e=>e.id===old.id)!;
 assert.equal(old.version,1);assert.equal(changed.version,2);assert.equal(out.revision,original.revision+1);assert.equal(out.audit.length,original.audit.length+1);assert.equal((out.audit.at(-1)!.previous as Entity).name,old.name);assert.equal((out.audit.at(-1)!.current as Entity).name,'Новый заголовок');assert.equal(changed.verified,false);
});
test('stale entity edit is rejected',()=>reject({action:'entity.update',id:'building-18',version:0,patch:{name:'Stale'}},'CONFLICT'));
test('reparenting to a descendant cannot create a hierarchy cycle',()=>reject(update({parentId:'premise-18-a'})));
test('entity cannot parent itself',()=>reject(update({parentId:'building-18'})));
test('unknown parent and object type are rejected',()=>{reject(update({parentId:'missing'}),'NOT_FOUND');reject(update({typeId:'missing'}),'NOT_FOUND');});
test('numeric fields reject NaN, infinity and wrong typed input',()=>{for(const value of [NaN,Infinity,'nine'])reject(update({data:{floors:value as number}}));});
test('calendar validity is checked, not only date spelling',()=>reject(update({data:{commissioned:'2026-02-30'}})));
test('a validated optional custom field can be added and used without altering other values',()=>{
 let s=createSeedState();s=applyMutation(s,{action:'type.field.add',typeId:'building',field:{key:'seismicSurvey',label:'Сейсмическое обследование',type:'date',section:'condition'}},'Test owner',NOW);
 s=applyMutation(s,{action:'entity.update',id:'building-18',version:1,patch:{data:{seismicSurvey:'2026-11-20'}}},'Test owner',NOW);
 assert.equal(s.entities.find(e=>e.id==='building-18')!.data.seismicSurvey,'2026-11-20');assert.equal(s.entities.find(e=>e.id==='building-18')!.data.floors,9);assert.equal(s.types.find(t=>t.id==='building')!.version,2);
});
test('unknown ad hoc fields are rejected until schema registration',()=>reject(update({data:{unexpected:'x'}})));
test('adding a required field to populated type is blocked to preserve existing valid records',()=>reject({action:'type.field.add',typeId:'building',field:{key:'must',label:'Обязательное',type:'text',section:'technical',required:true}}));
test('duplicate field and prototype keys are rejected',()=>{
 reject({action:'type.field.add',typeId:'building',field:{key:'floors',label:'Этаж',type:'number',section:'technical'}});
 reject({action:'type.field.add',typeId:'building',field:{key:'constructor',label:'Bad',type:'text',section:'technical'}});
 reject({action:'entity.update',id:'building-18',version:1,patch:{data:JSON.parse('{"__proto__":"x"}')}});
});
test('readonly verification and identity cannot be injected through untyped API data',()=>{reject({action:'entity.update',id:'building-18',version:1,patch:{verified:true}} as unknown as Mutation);reject({action:'entity.create',entity:{...createSeedState().entities[0],verified:true}} as unknown as Mutation);});
test('cross object links retain direction and reject duplicate endpoints',()=>{
 const s=createSeedState();const links=getRelatedEntities(s,'building-18');assert.ok(links.some(l=>l.entity.id==='network-water-1'&&l.direction==='in'));assert.ok(links.some(l=>l.entity.id==='building-19'&&l.direction==='out'));
 reject({action:'relation.create',relation:{fromId:'network-water-1',toId:'building-18',type:'supplies',label:'Duplicate',source:'Test'}});
 reject({action:'relation.create',relation:{fromId:'building-19',toId:'building-18',type:'adjacent',label:'Reverse duplicate',source:'Test'}});
});
test('link period may not end before it starts',()=>reject({action:'relation.create',relation:{fromId:'building-18',toId:'building-20',type:'adjacent',label:'Связь',source:'Test',validFrom:'2027-01-01',validTo:'2026-12-31'}}));
test('deleting a relation leaves an auditable historical record',()=>{const s=createSeedState();const r=s.relations[0];const out=applyMutation(s,{action:'relation.delete',id:r.id},'Test owner',NOW);assert.equal(out.relations.some(x=>x.id===r.id),false);assert.equal((out.audit.at(-1)!.previous as {id:string}).id,r.id);assert.equal(s.relations.length,out.relations.length+1);});
test('work cannot skip execution and acceptance or reopen completed state',()=>{reject({action:'work.update',id:'work-roof-18',version:1,status:'completed'});reject({action:'work.update',id:'work-heat',version:3,status:'planned'});});
test('work acceptance is explicit, versioned and does not silently create a payment',()=>{
 const s=createSeedState();const before=financialSummary(s,'building-18');let changed=applyMutation(s,{action:'work.update',id:'work-lift-18',version:1,status:'acceptance'},'Test owner',NOW);assert.equal(changed.works.find(w=>w.id==='work-lift-18')!.acceptedAt,null);
 changed=applyMutation(changed,{action:'work.update',id:'work-lift-18',version:2,status:'completed',acceptanceBasis:'Акт проверки №1'},'Test owner',NOW);assert.equal(changed.works.find(w=>w.id==='work-lift-18')!.acceptedAt,NOW);assert.deepEqual(financialSummary(changed,'building-18'),before);
});
test('stale work transition is rejected',()=>reject({action:'work.update',id:'work-lift-18',version:0,status:'acceptance'},'CONFLICT'));
test('new work cannot assert completed work or paid costs',()=>{
 const base={entityId:'building-18',title:'Test',description:'',status:'planned' as const,priority:'normal' as const,contractorId:null,dueDate:'2027-01-01',plannedAmount:20,actualAmount:0,source:'Test'};
 reject({action:'work.create',work:{...base,status:'completed'}});reject({action:'work.create',work:{...base,actualAmount:20}});
});
test('new type and entity preserve registry-driven extension',()=>{
 let s=applyMutation(createSeedState(),{action:'type.create',definition:{id:'bridge',label:'Мост',plural:'Мосты',icon:'Landmark',color:'#123456',fields:[{key:'span',label:'Пролёт',type:'number',section:'technical',required:true}]}},'Test owner',NOW);
 s=applyMutation(s,{action:'entity.create',entity:{typeId:'bridge',name:'Учебный мост',parentId:'city-1',description:'',address:'Учебный город',status:'planned',visibility:'public',data:{span:25},source:'Test'}},'Test owner',NOW);
 assert.equal(s.types.at(-1)!.builtIn,false);assert.equal(s.entities.at(-1)!.data.span,25);assert.equal(s.entities.at(-1)!.verified,false);
});
test('document metadata validates size and object linkage',()=>{
 reject({action:'document.add',document:{entityId:'building-18',title:'Test',category:'Паспорт',filename:'a.pdf',validUntil:null,visibility:'public',source:'Test',fileKey:'test',mime:'application/pdf',size:21*1024*1024}});
});
