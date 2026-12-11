import test from 'node:test';
import assert from 'node:assert/strict';
import { canReadMandate } from '../lib/mandates.ts';
import { createSeedState } from '../lib/seed.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { MandateRecord } from '../lib/mandate-contracts.ts';

test('imported private mandate remains readable by authenticated platform admin without changing historical owner or granting a forged owner context',()=>{
  const state=createSeedState();
  const record={id:'historic-mandate',subjectId:'owner',subjectPrincipalId:'historic-owner'} as MandateRecord;
  const session:WorkspaceSession={workspaceId:'ws_'+'a'.repeat(32),ownerId:'historic-owner',principalId:'new-platform-admin',email:'admin@synthetic.invalid',actor:'Synthetic admin',isOwner:true,membership:null};
  assert.equal(canReadMandate(state,session,record),false);
  assert.equal(canReadMandate(state,{...session,platformAdmin:true},record),true);
  assert.equal(canReadMandate(state,{...session,isOwner:false,platformAdmin:true},record),false);
  assert.equal(canReadMandate(state,{...session,principalId:'historic-owner'},record),true);
  assert.equal(record.subjectPrincipalId,'historic-owner');
});
