import {test} from 'node:test';
import assert from 'node:assert/strict';
import {canAccess,inScope,type AccessGrant} from '../lib/access.ts';
import {createSeedState} from '../lib/seed.ts';
const at='2026-11-26T12:00:00.000Z';
test('access is principal-bound, scoped, and expires independently of UI role previews',()=>{
 const s=createSeedState(); const e=s.entities.find(e=>e.typeId==='lift')!;
 assert.ok(e);
 const grant:AccessGrant={principalId:'lift-tech',role:'lift',entityIds:[e.id],modules:['technical','finance','works'],validFrom:'2026-01-01T00:00:00.000Z',validTo:'2026-12-01T00:00:00.000Z'};
 assert.equal(canAccess(s,[grant],'lift-tech',e.id,'technical','edit',at),true);
 assert.equal(canAccess(s,[grant],'other-user',e.id,'technical','edit',at),false);
 assert.equal(canAccess(s,[grant],'lift-tech','building-18','technical','edit',at),false);
 assert.equal(canAccess(s,[grant],'lift-tech',e.id,'finance','read',at),false);
 assert.equal(canAccess(s,[grant],'lift-tech',e.id,'works','accept',at),false);
 assert.equal(canAccess(s,[grant],'lift-tech',e.id,'technical','edit','2026-12-01T00:00:00.000Z'),false);
});
test('owner-like operator grants do not escape their workspace object scope',()=>{
 const s=createSeedState();
 const grant:AccessGrant={principalId:'city-admin',role:'operator',entityIds:['building-18'],modules:['technical'],validFrom:'2026-01-01',validTo:null};
 assert.equal(canAccess(s,[grant],'city-admin','building-18','technical','configure',at),true);
 assert.equal(canAccess(s,[grant],'city-admin','city-1','technical','configure',at),false);
 assert.equal(canAccess(s,[grant],'city-admin','building-18','finance','read',at),false);
});
test('public and resident visibility limits apply even when a grant requests more modules',()=>{
 const s=createSeedState(); const house=s.entities.find(e=>e.id==='building-18')!;
 const grant:AccessGrant={principalId:'person',role:'public',entityIds:['building-18'],modules:['overview','finance'],validFrom:'2026-01-01',validTo:null};
 house.visibility='public'; assert.equal(canAccess(s,[grant],'person',house.id,'overview','read',at),true);
 assert.equal(canAccess(s,[grant],'person',house.id,'overview','edit',at),false);
 assert.equal(canAccess(s,[grant],'person',house.id,'finance','read',at),false);
 house.visibility='members';assert.equal(canAccess(s,[grant],'person',house.id,'overview','read',at),false);
 grant.role='resident';assert.equal(canAccess(s,[grant],'person',house.id,'finance','read',at),true);
 house.visibility='staff';assert.equal(canAccess(s,[grant],'person',house.id,'finance','read',at),false);
});
test('scope walking terminates with malformed cyclic legacy data',()=>{
 const s=createSeedState();const a=s.entities[0],b=s.entities[1];a.parentId=b.id;b.parentId=a.id;
 assert.equal(inScope(s,a.id,['missing']),false);
});
