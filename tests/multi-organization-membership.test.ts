import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { ApiError } from '../lib/api-error.ts';
import { requestContextSelectors } from '../lib/membership-context.ts';
import { acceptInvitation, createInvitation, findMembership, findMembershipById, getAccessSubject, ownWorkspaceChoices, publicMembership, revokeAccess, updateMembership } from '../lib/membership-store.ts';
import type { InviteInput } from '../lib/membership-contracts.ts';
import { createSeedState } from '../lib/seed.ts';
import { SqliteD1 } from './sqlite-d1.ts';

const NOW='2026-12-02T08:00:00.000Z', LATER='2026-12-02T09:00:00.000Z';
const WORKSPACE='ws_'+'a'.repeat(32), OTHER='ws_'+'b'.repeat(32);
const OWNER='owner-private-principal', PRINCIPAL='person-x', EMAIL='x@example.test';
const error=(status:number,code?:string)=>(value:unknown)=>value instanceof ApiError&&value.status===status&&(!code||value.code===code);
const grant=(organizationId:string|null='org-manager',patch:Partial<InviteInput>={}):InviteInput=>({email:EMAIL,organizationId,role:'manager',entityIds:['building-18'],modules:['overview','documents','works'],validTo:null,...patch});
function setup(context:TestContext) {
  const db=new SqliteD1();context.after(()=>db.close());
  const state=createSeedState();
  const insert=db.sqlite.prepare('INSERT INTO workspaces (id,owner_id,name,initialized,revision,created_at) VALUES (?,?,?,1,?,?)');
  insert.run(WORKSPACE,OWNER,'Shared',state.revision,NOW);insert.run(OTHER,'other-owner','Other',state.revision,NOW);
  return {db,state};
}
async function connect(context:ReturnType<typeof setup>,organizationId:string|null='org-manager',patch:Partial<InviteInput>={}) {
  const invitation=await createInvitation(context.db,WORKSPACE,OWNER,context.state,grant(organizationId,patch),NOW);
  const accepted=await acceptInvitation(context.db,invitation.token,PRINCIPAL,EMAIL,NOW);
  return getAccessSubject(context.db,WORKSPACE,'member',accepted.membershipId);
}

test('one account accepts independent organizations concurrently and can only resolve a precise representation',async context=>{
  const value=setup(context), {db}=value;
  const [a,b]=await Promise.all([connect(value,'org-manager'),connect(value,'org-lift',{entityIds:['building-20'],modules:['overview','technical']})]);
  assert.notEqual(a.id,b.id);assert.equal(a.principalId,b.principalId);
  assert.equal(a.version,1);assert.equal(b.version,1);
  assert.deepEqual(await findMembershipById(db,WORKSPACE,PRINCIPAL,a.id,NOW),a);
  assert.deepEqual(await findMembership(db,WORKSPACE,PRINCIPAL,NOW,b.id),b);
  await assert.rejects(findMembership(db,WORKSPACE,PRINCIPAL,NOW),error(409,'MEMBERSHIP_REQUIRED'));
  for(const [workspace,principal,id] of [[WORKSPACE,'other-person',a.id],[OTHER,PRINCIPAL,a.id],[WORKSPACE,PRINCIPAL,'missing-member']]) {
    assert.equal(await findMembership(db,workspace,principal,NOW,id),null);
  }
  await revokeAccess(db,WORKSPACE,OWNER,'member',a.id,LATER,a.version);
  assert.equal(await findMembership(db,WORKSPACE,PRINCIPAL,LATER,a.id),null,'revoked selected A never resolves to B');
  assert.deepEqual(await findMembership(db,WORKSPACE,PRINCIPAL,LATER),b,'single surviving membership keeps legacy entry');
  assert.deepEqual(await getAccessSubject(db,WORKSPACE,'member',b.id),b);
});

test('personal null-organization access is a separate unique representation and reactivation retains each ID',async context=>{
  const value=setup(context),{db,state}=value;
  const a=await connect(value),individual=await connect(value,null,{role:'resident',modules:['overview']});
  const duplicate=await createInvitation(db,WORKSPACE,OWNER,state,grant(null,{role:'operator'}),NOW);
  await assert.rejects(acceptInvitation(db,duplicate.token,PRINCIPAL,EMAIL,NOW),error(409,'INVITATION_USED'));
  assert.equal(db.sqlite.prepare('SELECT accepted_at FROM workspace_invitations WHERE id=?').get(duplicate.invitation.id)!.accepted_at,null);
  await revokeAccess(db,WORKSPACE,OWNER,'member',individual.id,LATER,individual.version);
  const accepted=await acceptInvitation(db,duplicate.token,PRINCIPAL,EMAIL,LATER);
  assert.equal(accepted.membershipId,individual.id);
  const renewed=await getAccessSubject(db,WORKSPACE,'member',individual.id);
  assert.equal(renewed.organizationId,null);assert.equal(renewed.version,3);
  assert.deepEqual(await getAccessSubject(db,WORKSPACE,'member',a.id),a);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS count FROM workspace_members').get()!.count,2);
});

test('reactivation in A preserves A identity and author without editing B or consuming B invitations',async context=>{
  const value=setup(context),{db,state}=value;
  const a=await connect(value),b=await connect(value,'org-lift');
  await revokeAccess(db,WORKSPACE,OWNER,'member',a.id,LATER,a.version);
  const invitation=await createInvitation(db,WORKSPACE,OWNER,state,grant('org-manager',{entityIds:['building-19'],role:'resident',modules:['overview']}),LATER);
  const accepted=await acceptInvitation(db,invitation.token,PRINCIPAL,EMAIL,LATER);
  assert.equal(accepted.membershipId,a.id);
  const renewed=await getAccessSubject(db,WORKSPACE,'member',a.id);
  assert.equal(renewed.version,3);assert.equal(renewed.createdBy,a.createdBy);assert.equal(renewed.organizationId,a.organizationId);
  assert.deepEqual(renewed.entityIds,['building-19']);assert.deepEqual(await getAccessSubject(db,WORKSPACE,'member',b.id),b);
});

test('racing same-organization invitations consume exactly one token and retain the winning grant',async context=>{
  for(const organization of ['org-manager',null]) {
    const value=setup(context),{db,state}=value;
    const first=await createInvitation(db,WORKSPACE,OWNER,state,grant(organization,{role:'resident',modules:['overview']}),NOW);
    const second=await createInvitation(db,WORKSPACE,OWNER,state,grant(organization,{role:'operator',entityIds:['building-20']}),NOW);
    const results=await Promise.allSettled([acceptInvitation(db,first.token,PRINCIPAL,EMAIL,NOW),acceptInvitation(db,second.token,PRINCIPAL,EMAIL,NOW)]);
    assert.equal(results.filter(item=>item.status==='fulfilled').length,1);
    assert.equal(results.filter(item=>item.status==='rejected'&&error(409,'INVITATION_USED')(item.reason)).length,1);
    const invitations=db.sqlite.prepare('SELECT role,entity_ids,accepted_at,accepted_by,claim_token FROM workspace_invitations').all();
    const winner=invitations.find(item=>item.accepted_at!==null)!,loser=invitations.find(item=>item.accepted_at===null)!;
    assert.equal(loser.accepted_by,null);assert.equal(loser.claim_token,null);
    const member=(await findMembership(db,WORKSPACE,PRINCIPAL,NOW))!;
    assert.equal(member.role,winner.role);assert.equal(JSON.stringify(member.entityIds),winner.entity_ids);assert.equal(member.version,1);
  }
});

test('racing reactivations in one organization do not consume the losing invitation',async context=>{
  const value=setup(context),{db,state}=value,a=await connect(value);
  await revokeAccess(db,WORKSPACE,OWNER,'member',a.id,LATER,a.version);
  const invitations=await Promise.all([createInvitation(db,WORKSPACE,OWNER,state,grant('org-manager',{role:'resident',modules:['overview']}),LATER),createInvitation(db,WORKSPACE,OWNER,state,grant('org-manager',{entityIds:['building-20']}),LATER)]);
  const results=await Promise.allSettled(invitations.map(item=>acceptInvitation(db,item.token,PRINCIPAL,EMAIL,LATER)));
  assert.equal(results.filter(item=>item.status==='fulfilled').length,1);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS count FROM workspace_members').get()!.count,1);
  const current=(await findMembership(db,WORKSPACE,PRINCIPAL,LATER))!;assert.equal(current.id,a.id);assert.equal(current.version,3);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS count FROM workspace_invitations WHERE id<>? AND accepted_at IS NOT NULL').get(db.sqlite.prepare('SELECT id FROM workspace_invitations ORDER BY created_at LIMIT 1').get()!.id)!.count,1);
});

test('a generated ID collision rolls back the claim instead of rewriting a different organization',async context=>{
  const value=setup(context),{db,state}=value,member=await connect(value);
  const collision='00000000-0000-4000-8000-000000000000';
  const collisionId='member-'+collision;
  db.sqlite.prepare('UPDATE workspace_members SET id=? WHERE id=?').run(collisionId,member.id);
  const original=await getAccessSubject(db,WORKSPACE,'member',collisionId);
  const invitation=await createInvitation(db,WORKSPACE,OWNER,state,grant('org-lift',{entityIds:['building-20']}),NOW);
  context.mock.method(crypto,'randomUUID',()=>collision);
  await assert.rejects(acceptInvitation(db,invitation.token,PRINCIPAL,EMAIL,NOW),/UNIQUE constraint failed: workspace_members.id/);
  context.mock.restoreAll();
  assert.deepEqual(await getAccessSubject(db,WORKSPACE,'member',collisionId),original);
  const pending=db.sqlite.prepare('SELECT accepted_at,accepted_by,claim_token FROM workspace_invitations WHERE id=?').get(invitation.invitation.id)!;
  assert.equal(pending.accepted_at,null);assert.equal(pending.accepted_by,null);assert.equal(pending.claim_token,null);
  const retry=await acceptInvitation(db,invitation.token,PRINCIPAL,EMAIL,NOW);
  assert.notEqual(retry.membershipId,collisionId);
});

test('forbidden organization transfer covers null and organizational memberships while normal grant edits work',async context=>{
  const value=setup(context),{db,state}=value;
  for(const organization of ['org-manager',null]) {
    const member=await connect(value,organization);
    for(const destination of ['org-lift',organization===null?'org-manager':null]) {
      const {email,...replacement}=grant(destination);void email;
      await assert.rejects(updateMembership(db,WORKSPACE,OWNER,state,member.id,member.version,replacement,NOW),error(422,'MEMBERSHIP_ORGANIZATION'));
      assert.deepEqual(await getAccessSubject(db,WORKSPACE,'member',member.id),member);
    }
    const {email,...replacement}=grant(organization,{entityIds:['building-19'],validTo:'2027-01-01T00:00:00.000Z'});void email;
    const changed=await updateMembership(db,WORKSPACE,OWNER,state,member.id,member.version,replacement,NOW);
    assert.equal(changed.id,member.id);assert.equal(changed.organizationId,organization);assert.equal(changed.version,2);
  }
});

test('database indexes enforce one representation per principal, workspace and organization including null',context=>{
  const {db}=setup(context);
  const insert=db.sqlite.prepare('INSERT INTO workspace_members (id,workspace_id,principal_id,email,organization_id,role,entity_ids,modules,valid_from,created_by) VALUES (?,?,?,?,?,\'resident\',\'["building-18"]\',\'["overview"]\',?,?)');
  for(const organization of ['org-a','org-b',null]) insert.run('id-'+String(organization),WORKSPACE,PRINCIPAL,EMAIL,organization,NOW,OWNER);
  for(const organization of ['org-a','org-b',null]) assert.throws(()=>insert.run('duplicate-'+String(organization),WORKSPACE,PRINCIPAL,EMAIL,organization,NOW,OWNER),/UNIQUE constraint/);
  insert.run('other-workspace',OTHER,PRINCIPAL,EMAIL,null,NOW,'other-owner');
  insert.run('other-principal',WORKSPACE,'other-person','other@example.test',null,NOW,OWNER);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS count FROM workspace_members').get()!.count,5);
});

test('explicit expired or future membership never substitutes another active representation',async context=>{
  const value=setup(context),{db}=value,a=await connect(value),b=await connect(value,'org-lift');
  for(const [column,date] of [['valid_to',NOW],['valid_from','2099-01-01T00:00:00.000Z']]) {
    db.sqlite.prepare(`UPDATE workspace_members SET valid_to=NULL,valid_from=?,${column}=? WHERE id=?`).run(NOW,date,a.id);
    assert.equal(await findMembershipById(db,WORKSPACE,PRINCIPAL,a.id,NOW),null);
    assert.deepEqual(await findMembershipById(db,WORKSPACE,PRINCIPAL,b.id,NOW),b);
    assert.deepEqual(await findMembership(db,WORKSPACE,PRINCIPAL,NOW),b);
  }
});

test('own choices group all contexts before any workspace limit and do not leak other people or private identity',async context=>{
  const value=setup(context),{db}=value;
  db.sqlite.prepare('INSERT INTO workspaces (id,owner_id,name,initialized,created_at) VALUES (?,?,?,1,?)').run('ws_'+'c'.repeat(32),PRINCIPAL,'Personal',NOW);
  const insert=db.sqlite.prepare('INSERT INTO workspace_members (id,workspace_id,principal_id,email,organization_id,role,entity_ids,modules,valid_from,created_by) VALUES (?,?,?,?,?,\'resident\',\'[]\',\'["overview"]\',?,?)');
  for(let index=0;index<135;index++) insert.run('membership-'+index,WORKSPACE,PRINCIPAL,EMAIL,'org-'+index,NOW,OWNER);
  insert.run('last-workspace',OTHER,PRINCIPAL,EMAIL,null,NOW,'other-owner');
  insert.run('someone-else',WORKSPACE,'private-other-person','secret@example.test','other-org',NOW,OWNER);
  const choices=await ownWorkspaceChoices(db,PRINCIPAL,NOW);
  assert.equal(choices.length,3);assert.equal(choices.find(item=>item.id===WORKSPACE)!.contexts!.length,135);
  assert.equal(choices.find(item=>item.id===OTHER)!.contexts![0].membershipId,'last-workspace');
  assert.equal(choices.find(item=>item.role==='owner')!.contexts![0].membershipId,null);
  const serialized=JSON.stringify(choices);
  for(const privateValue of [PRINCIPAL,EMAIL,OWNER,'secret@example.test','private-other-person','someone-else','entityIds','modules','createdBy']) assert.equal(serialized.includes(privateValue),false,privateValue);
  assert.equal(serialized.includes('principalId'),false);
});

test('public access rows preserve exact representation data without principal and author identifiers',async context=>{
  const value=setup(context),member=await connect(value),visible=publicMembership(member);
  assert.equal(visible.id,member.id);assert.equal(visible.email,EMAIL);assert.equal(visible.organizationId,member.organizationId);
  assert.equal('principalId' in visible,false);assert.equal('createdBy' in visible,false);
  assert.equal(member.principalId,PRINCIPAL,'serialization does not mutate the server policy record');
});

test('request selectors accept matching link and fetch context and reject conflicting or duplicate values',()=>{
  assert.deepEqual(requestContextSelectors(),{workspaceId:null,membershipId:null});
  for(const headers of [undefined,{'x-qala-workspace':WORKSPACE,'x-qala-membership-id':'member-a'}]) {
    assert.deepEqual(requestContextSelectors(new Request(`https://test.invalid/api/workspace?workspaceId=${WORKSPACE}&membershipId=member-a`,{headers})),{workspaceId:WORKSPACE,membershipId:'member-a'});
  }
  for(const url of [`?workspaceId=${WORKSPACE}&workspaceId=${WORKSPACE}`,'?membershipId=a&membershipId=a','?membershipId=','?membershipId=with%20space','?membershipId=a,b']) {
    assert.throws(()=>requestContextSelectors(new Request('https://test.invalid/'+url)),error(422));
  }
  for(const [query,headers] of [[`?workspaceId=${WORKSPACE}`,{'x-qala-workspace':OTHER}],['?membershipId=member-a',{'x-qala-membership-id':'member-b'}]] as const) {
    assert.throws(()=>requestContextSelectors(new Request('https://test.invalid/'+query,{headers})),error(422,'CONTEXT_CONFLICT'));
  }
});

test('v0.20 indexes-only upgrade preserves all existing table values and permits new representations',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys=ON');
    for(const name of ['0000_absurd_ted_forrester.sql','0001_oval_warhawk.sql']) db.exec(readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
    db.prepare('INSERT INTO workspaces (id,owner_id,name,initialized,revision,write_token,created_at) VALUES (?,?,?,1,19,?,?)').run(WORKSPACE,OWNER,'Legacy workspace','old-write-token',NOW);
    db.prepare('INSERT INTO workspace_members VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run('old-stable-id',WORKSPACE,PRINCIPAL,'CasePreserved@example.test','org-manager','manager','[ "building-18", "building-19" ]','[ "overview", "documents" ]','2024-02-03T04:05:06.123Z','2027-01-02T03:04:05.678Z',null,17,'original-author');
    db.prepare('INSERT INTO workspace_invitations (id,workspace_id,email,organization_id,role,entity_ids,modules,token_hash,expires_at,created_at,created_by,accepted_at,accepted_by,claim_token) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run('legacy-invitation',WORKSPACE,'CasePreserved@example.test','org-manager','manager','["building-18"]','["overview"]','old-hash','2027-01-01T00:00:00.000Z',NOW,OWNER,NOW,PRINCIPAL,'old-claim');
    const record=db.prepare('INSERT INTO module_records (workspace_id,collection,id,entity_id,payload) VALUES (?,?,?,?,?)');
    for(const collection of ['works','requests','requestEvents','requestReceipts','mandates','mandateEvents','mandateReceipts','documents','inboxReceipts','organizationAssignments']) record.run(WORKSPACE,collection,'record-'+collection,'building-18',JSON.stringify({id:'record-'+collection,participantId:'old-stable-id',principalId:PRINCIPAL,version:12,fileKey:'original-r2-key',history:[{by:'old-stable-id',at:NOW}]}));
    const tables=['workspaces','workspace_members','workspace_invitations','module_records','entities','relations','object_types','access_grants'];
    const snapshot=()=>Object.fromEntries(tables.map(table=>[table,db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()]));
    const before=snapshot();
    db.exec(readFileSync(new URL('../drizzle/0002_multi_organization_memberships.sql',import.meta.url),'utf8'));
    assert.deepEqual(snapshot(),before);
    db.prepare('INSERT INTO workspace_members SELECT ?,workspace_id,principal_id,email,?,role,entity_ids,modules,valid_from,valid_to,revoked_at,version,created_by FROM workspace_members WHERE id=?').run('new-id','org-lift','old-stable-id');
    db.prepare('INSERT INTO workspace_members SELECT ?,workspace_id,principal_id,email,NULL,role,entity_ids,modules,valid_from,valid_to,revoked_at,version,created_by FROM workspace_members WHERE id=?').run('new-personal-id','old-stable-id');
    assert.deepEqual(db.prepare('SELECT * FROM workspace_members WHERE id=?').get('old-stable-id'),before.workspace_members[0]);
    assert.deepEqual(db.prepare('SELECT * FROM module_records ORDER BY rowid').all(),before.module_records);
  } finally {db.close();}
});
