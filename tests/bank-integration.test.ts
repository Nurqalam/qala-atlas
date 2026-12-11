import test from 'node:test';
import assert from 'node:assert/strict';
import type { DocumentRecord, Entity, LedgerEntry, SectionKey, WorkspaceState } from '../lib/contracts.ts';
import type { WorkspaceSession } from '../lib/membership-contracts.ts';
import type { BankReconciliationEvent, BankStatement } from '../lib/bank-reconciliation-contracts.ts';
import { bankCloseSnapshot, bankLedgerSnapshot, buildBankStatementView } from '../lib/bank-reconciliation-view.ts';
import { canEditBankStatement, canReadBankStatement, canReadDocument, canReadHouseFinanceScope, filterWorkspace, workspacePermissions } from '../lib/workspace-policy.ts';
import { documentBacklinks, documentsForRecord } from '../lib/document-links.ts';
import { buildRecordExport, recordExportCsv } from '../lib/record-export.ts';
import { buildHouseFinancialReport, houseFinancialReportCsv, houseFinancialScopeCoverage } from '../lib/house-financial-report.ts';
import { getControlBankStatements, getWorkspaceControlSummary } from '../lib/workspace-control.ts';

const NOW='2026-12-01T08:00:00.000Z', WORKSPACE='ws_'+'a'.repeat(32);
const SOURCE_HASH='a'.repeat(64), STORAGE_KEY='private-r2-bank-original-key';
const reportOptions={houseId:'house-a',workspaceId:WORKSPACE,periodKind:'month' as const,period:'2026-11',generatedAt:NOW,isOwner:true};

function entity(id:string,typeId:string,parentId:string|null,visibility:Entity['visibility']='public'):Entity {
  return {id,typeId,parentId,visibility,name:id,description:'',address:'Тестовый адрес',status:'active',data:{},source:'Синтетическая проверка',verified:false,version:1,updatedAt:NOW};
}
function member(modules:SectionKey[]=['finance','documents','history'],patch:Partial<NonNullable<WorkspaceSession['membership']>>={}):WorkspaceSession {
  return {principalId:'member',email:'member@example.test',actor:'Проверяющий',workspaceId:WORKSPACE,ownerId:'owner',isOwner:false,
    membership:{id:'membership',workspaceId:WORKSPACE,principalId:'member',email:'member@example.test',organizationId:null,role:'manager',entityIds:['house-a'],modules,validFrom:'2020-01-01T00:00:00.000Z',validTo:null,revokedAt:null,version:1,createdBy:'owner',...patch}};
}
function fixture():WorkspaceState {
  const source:DocumentRecord={id:'bank-source',entityId:'house-a',bankStatementId:'statement-a',title:'BANK-PRIVATE-SOURCE',category:'Банковская выписка',filename:'statement.csv',
    uploadedAt:NOW,validUntil:null,visibility:'staff',source:'Синтетический операционный файл',fileKey:STORAGE_KEY,mime:'text/csv',size:150,version:1,dataClass:'operational'};
  const statement:BankStatement={id:'statement-a',entityId:'house-a',fund:'current',accountLabel:'Операционный счёт',periodFrom:'2026-11-01',periodTo:'2026-11-30',openingBalanceMinor:50000,closingBalanceMinor:58000,overlapReason:'',
    currency:'KZT',version:1,status:'open',sourceDocumentId:source.id,sourceDocumentVersion:1,sourceFileName:source.filename,sourceSize:source.size,sourceSha256:SOURCE_HASH,normalizedRowsSha256:'b'.repeat(64),sourceMapping:{date:0,amount:1,description:2,reference:3},sourceDelimiter:';',sourceEncoding:'utf-8',overlapStatementIds:[],
    lines:[{id:'line-in',fingerprint:'c'.repeat(64),rowNumber:2,bookingDate:'2026-11-10',direction:'credit',amountMinor:10000,reference:'IN-1',description:'BANK-PRIVATE-TRANSACTION',balanceMinor:60000},
      {id:'line-out',fingerprint:'d'.repeat(64),rowNumber:3,bookingDate:'2026-11-11',direction:'debit',amountMinor:2000,reference:'OUT-1',description:'Операционный расход',balanceMinor:58000}],
    createdAt:NOW,createdBy:'private-bank-actor@example.test',updatedAt:NOW};
  const ledger:LedgerEntry[]=[
    {id:'opening',entityId:'house-a',fund:'current',kind:'opening',amount:500,date:'2026-11-01',title:'Остаток по реестру',source:'Основание',workId:null,version:1},
    {id:'income-a',entityId:'house-a',fund:'current',kind:'income',amount:100,date:'2026-11-10',title:'Поступление',source:'Подтверждение поступления',workId:null,version:1},
    {id:'expense-a',entityId:'component-a',fund:'current',kind:'expense',amount:20,date:'2026-11-11',title:'Расход',source:'Подтверждение расхода',workId:'work-a',acceptedReportId:'report-hidden',acceptedReportVersion:1,version:1},
    {id:'component-opening',entityId:'component-a',fund:'current',kind:'opening',amount:0,date:'2026-11-01',title:'Нулевой остаток',source:'Основание',workId:null,version:1},
    {id:'outside-ledger',entityId:'house-b',fund:'current',kind:'income',amount:999,date:'2026-11-10',title:'OTHER-HOUSE-PRIVATE',source:'Другая область',workId:null,version:1},
  ];
  return {schemaVersion:1,revision:1,name:'Bank integration fixture',mode:'demo',entities:[entity('city-root','city',null),entity('house-a','building','city-root'),entity('component-a','equipment','house-a'),entity('house-b','building','city-root')],
    types:['city','building','equipment'].map(id=>({id,label:id,plural:id,icon:'house',color:'#000000',builtIn:true,version:1,fields:[]})),relations:[],documents:[source],tariffs:[],ledger,
    works:[{id:'work-a',entityId:'component-a',title:'Работа',description:'',status:'completed',priority:'normal',contractorId:null,dueDate:'2026-11-11',plannedAmount:20,actualAmount:20,acceptedAt:NOW,source:'Основание',version:1}],
    audit:[{id:'bank-audit',entityId:'house-a',action:'bank-statement.import',description:'BANK-PRIVATE-AUDIT',actor:'private-bank-actor@example.test',at:NOW,current:{id:statement.id,status:statement.status,version:1}}],bankStatements:[statement],bankReconciliationEvents:[]};
}
function closedFixture():WorkspaceState {
  const state=fixture(),statement=state.bankStatements![0];
  state.bankReconciliationEvents=statement.lines.map((line,index):BankReconciliationEvent=>{
    const ledger=state.ledger.find(entry=>entry.id===(index===0?'income-a':'expense-a'))!;
    return {id:'match-'+index,statementId:statement.id,entityId:statement.entityId,statementVersion:index+2,kind:'match',lineId:line.id,ledgerEntryId:ledger.id,ledgerSnapshot:bankLedgerSnapshot(ledger),reason:'Подтверждено сопоставление',snapshot:null,createdAt:NOW,createdBy:statement.createdBy};
  });
  statement.version=3;
  const view=buildBankStatementView(state,statement.id,{candidates:false})!;
  state.bankReconciliationEvents.push({id:'close-a',statementId:statement.id,entityId:statement.entityId,statementVersion:4,kind:'close',lineId:null,ledgerEntryId:null,ledgerSnapshot:null,reason:'Сверка завершена',snapshot:bankCloseSnapshot(view,NOW,4),createdAt:NOW,createdBy:statement.createdBy});
  statement.version=4;statement.status='closed';state.revision=4;
  return state;
}
function memberReport(state:WorkspaceState,user:WorkspaceSession) {
  const permissions=workspacePermissions(state,user),scope=houseFinancialScopeCoverage(state,permissions,user.isOwner);
  return buildHouseFinancialReport(filterWorkspace(state,user),{...reportOptions,isOwner:false,permissions,scopeCoverage:scope['house-a']});
}

test('bank originals require both full raw-house finance coverage and normal document access',()=>{
  const state=fixture(),statement=state.bankStatements![0],source=state.documents[0];
  for(const user of [member(['documents']),member(['finance']),member(['finance','documents'],{entityIds:['house-b']}),member(['finance','documents'],{revokedAt:NOW})]) {
    assert.equal(canReadDocument(state,user,source,NOW),false);
    assert.equal(canReadBankStatement(state,user,statement,NOW),false);
    assert.equal(canEditBankStatement(state,user,statement,NOW),false);
  }
  const reader=member();
  assert.equal(canReadDocument(state,reader,source,NOW),true);
  assert.equal(canReadBankStatement(state,reader,statement,NOW),true);
  assert.equal(canEditBankStatement(state,reader,statement,NOW),true);
  assert.equal(canReadDocument(state,reader,{...source,bankStatementId:'missing'},NOW),false);
  assert.equal(canReadDocument(state,reader,{...source,visibility:'public'},NOW),false);
  state.entities.find(item=>item.id==='house-a')!.status='archived';
  assert.equal(canReadBankStatement(state,reader,statement,NOW),true);
  assert.equal(canEditBankStatement(state,reader,statement,NOW),false);
});

test('coverage uses the original hierarchy and stops at a neighbouring nested house',()=>{
  const state=fixture(),resident=member(['finance','documents'],{role:'resident'});
  state.entities.find(item=>item.id==='component-a')!.visibility='staff';
  assert.equal(canReadHouseFinanceScope(state,resident,'house-a',NOW),false);
  assert.equal(houseFinancialScopeCoverage(state,workspacePermissions(state,resident))['house-a'],'partial');
  assert.equal(canReadHouseFinanceScope(filterWorkspace(state,resident),resident,'house-a',NOW),true,'a filtered hierarchy cannot attest raw coverage');
  assert.equal(canReadDocument(state,resident,state.documents[0],NOW),false);
  state.entities.find(item=>item.id==='house-b')!.parentId='house-a';
  assert.equal(canReadHouseFinanceScope(state,member(),'house-a',NOW),true,'other nested houses remain separate scopes');
  assert.equal(canReadHouseFinanceScope(state,member(),'component-a',NOW),false);
});

test('bank collections, source metadata and audit never leak through spread state or known-ID exports',()=>{
  const state=closedFixture();
  for(const user of [member(['documents','history']),member(['finance','history']),member(['finance','documents','history'],{entityIds:['house-b']}),member(['finance','documents','history'],{revokedAt:NOW})]) {
    const projected=filterWorkspace(state,user),serialized=JSON.stringify(projected);
    assert.deepEqual(projected.bankStatements,[]);assert.deepEqual(projected.bankReconciliationEvents,[]);
    assert.ok(!projected.documents.some(document=>document.bankStatementId));
    for(const marker of ['BANK-PRIVATE-SOURCE','BANK-PRIVATE-TRANSACTION','BANK-PRIVATE-AUDIT',STORAGE_KEY]) assert.ok(!serialized.includes(marker),marker);
    assert.throws(()=>buildRecordExport(projected,'statement-a',{workspaceId:WORKSPACE}),{code:'NOT_FOUND'});
    assert.throws(()=>buildRecordExport(projected,'bank-source',{workspaceId:WORKSPACE}),{code:'NOT_FOUND'});
  }
});

test('finance and document readers reconcile without access to optional work/report links or R2 keys',()=>{
  const projected=filterWorkspace(closedFixture(),member());
  assert.equal(projected.documents[0].fileKey,null);
  assert.equal(canReadBankStatement(projected,member(),projected.bankStatements![0],NOW),true);
  assert.ok(!JSON.stringify(projected).includes('private-bank-actor@example.test'));
  const match=projected.bankReconciliationEvents!.find(event=>event.ledgerEntryId==='expense-a')!;
  assert.equal(match.ledgerSnapshot!.workId,null);assert.equal(match.ledgerSnapshot!.acceptedReportId,null);assert.equal(match.ledgerSnapshot!.acceptedReportVersion,null);
  const view=buildBankStatementView(projected,'statement-a',{candidates:false})!;
  assert.equal(view.counts.matched,2);assert.equal(view.closeStale,false);assert.equal(view.sourceRestricted,false);
});

test('a former ledger outside current access cannot survive inside match or closing history',()=>{
  const state=closedFixture();
  const payment=state.ledger.find(entry=>entry.id==='income-a')!;
  payment.entityId='house-b';
  const event=state.bankReconciliationEvents![0];
  event.reason='HIDDEN_LEDGER_DETAIL';event.ledgerSnapshot!.title='HIDDEN_LEDGER_DETAIL';event.ledgerSnapshot!.source='HIDDEN_LEDGER_DETAIL';
  state.bankReconciliationEvents!.at(-1)!.snapshot!.rows[0].ledgerSnapshot!.title='HIDDEN_LEDGER_DETAIL';
  const projected=filterWorkspace(state,member()),saved=projected.bankReconciliationEvents![0];
  assert.equal(saved.ledgerEntryId,null);assert.equal(saved.ledgerSnapshot,null);assert.equal(saved.reason,'');assert.equal(saved.linksRestricted,true);
  assert.equal(projected.bankReconciliationEvents!.at(-1)!.snapshot,null);
  assert.ok(!JSON.stringify(projected).includes('HIDDEN_LEDGER_DETAIL'));
  const exported=buildRecordExport(projected,'statement-a',{workspaceId:WORKSPACE,scope:'subtree'});
  assert.ok(!JSON.stringify(exported).includes('HIDDEN_LEDGER_DETAIL'));assert.ok(!exported.records.some(record=>record.id==='income-a'));
  const evidence=memberReport(state,member()).bankReconciliations[0];
  assert.equal(evidence.reviewStatus,'stale');assert.equal(evidence.closureOutcome,null);assert.equal(evidence.linksRestricted,true);
});

test('hidden unmatched rows invalidate the whole saved close aggregate',()=>{
  const state=closedFixture();
  const prior:LedgerEntry={id:'prior-unmatched',entityId:'house-a',fund:'current',kind:'income',amount:73.21,date:'2026-11-15',title:'OLD-HIDDEN-UNMATCHED',source:'OLD-HIDDEN-UNMATCHED',workId:null,version:1};
  const close=state.bankReconciliationEvents!.at(-1)!;
  close.snapshot!.unmatchedLedger=[bankLedgerSnapshot(prior)!];close.snapshot!.totals.ledgerUnmatchedIncomeMinor=7321;close.reason='OLD-HIDDEN-UNMATCHED';
  state.ledger.push({...prior,entityId:'house-b'});
  const projected=filterWorkspace(state,member()),projectedClose=projected.bankReconciliationEvents!.at(-1)!;
  assert.equal(projectedClose.snapshot,null);assert.equal(projectedClose.reason,'');
  assert.ok(!JSON.stringify(projected).includes('OLD-HIDDEN-UNMATCHED'));
});

test('source backlinks and statement subtree export preserve provenance without unrelated records or binary keys',()=>{
  const state=filterWorkspace(closedFixture(),member());
  const links=documentBacklinks(state,'bank-source');
  assert.ok(links.some(link=>link.id==='statement-a'&&link.kind==='bankStatement'&&link.relationship==='Оригинал банковской выписки'));
  assert.deepEqual(documentsForRecord(state,'statement-a').map(document=>document.id),['bank-source']);
  const result=buildRecordExport(state,'statement-a',{workspaceId:WORKSPACE,scope:'subtree',exportedAt:NOW});
  assert.equal(result.root.kind,'bankStatement');assert.equal(result.root.data.sourceSha256,SOURCE_HASH);
  assert.deepEqual(result.records.map(record=>record.id).sort(),['statement-a','bank-source','income-a','expense-a'].sort());
  assert.equal((result.root.data.events as BankReconciliationEvent[]).at(-1)!.snapshot!.rows.length,2);
  assert.ok(result.root.links.some(link=>link.id==='bank-source'&&link.relationship==='originalStatement'));
  const source=buildRecordExport(state,'bank-source',{workspaceId:WORKSPACE,exportedAt:NOW}).root;
  assert.equal(source.data.bankStatementId,'statement-a');assert.ok(source.links.some(link=>link.id==='statement-a'));
  assert.ok(String(source.data.downloadUrl).startsWith('/api/documents/bank-source?'));
  for(const text of [JSON.stringify(result),recordExportCsv(result)]) {assert.ok(!text.includes(STORAGE_KEY));assert.ok(!text.includes('OTHER-HOUSE-PRIVATE'));}
});

test('bank export applies a second guard to historical references and neutralizes direct CSV text',()=>{
  const state=closedFixture();state.ledger=state.ledger.filter(entry=>entry.id!=='income-a');
  state.bankStatements![0].accountLabel='=SUM(A1:A2)';
  state.bankReconciliationEvents![0].reason='UNAVAILABLE-HISTORY';state.bankReconciliationEvents![0].ledgerSnapshot!.title='UNAVAILABLE-HISTORY';
  const result=buildRecordExport(state,'statement-a',{workspaceId:WORKSPACE,exportedAt:NOW}),csv=recordExportCsv(result);
  assert.ok(!JSON.stringify(result).includes('UNAVAILABLE-HISTORY'));
  assert.ok(!csv.includes('UNAVAILABLE-HISTORY'));assert.ok(csv.includes("'=SUM(A1:A2)"));
  assert.equal((result.root.data.events as BankReconciliationEvent[]).at(-1)!.snapshot,null);
});

test('bank evidence adds source and decision history while ledger totals remain unchanged',()=>{
  const state=closedFixture(),withoutBank={...state,bankStatements:[],bankReconciliationEvents:[]};
  const plain=buildHouseFinancialReport(withoutBank,reportOptions),report=buildHouseFinancialReport(state,reportOptions);
  assert.deepEqual(report.funds,plain.funds);assert.equal(report.funds.current.closingBalance,580);
  assert.equal(report.basis.bankReconciled,false);assert.equal(report.bankReconciliations.length,1);
  const evidence=report.bankReconciliations[0];
  assert.equal(evidence.reviewStatus,'closed');assert.equal(evidence.sourceSha256,SOURCE_HASH);assert.equal(evidence.sourceDocumentId,'bank-source');
  assert.equal(evidence.closeEventId,'close-a');assert.equal(evidence.closureOutcome,'matched');assert.equal(evidence.matchedLineCount,2);
  assert.equal(evidence.bankCredit,100);assert.equal(evidence.bankDebit,20);assert.equal(evidence.amountScope,'statement_period');
  const source=report.documents.find(document=>document.id==='bank-source')!;assert.ok(source.linkedRecordIds.includes('statement-a'));
  const csv=houseFinancialReportCsv(report);assert.ok(csv.includes('bankReconciliations'));assert.ok(csv.includes(SOURCE_HASH));assert.ok(!csv.includes(STORAGE_KEY));
});

test('a statement is evidence only for its own period and does not certify the whole report',()=>{
  const state=closedFixture();state.bankStatements![0].periodFrom='2026-11-05';
  const month=buildHouseFinancialReport(state,reportOptions);
  assert.equal(month.bankReconciliations[0].coversReportPeriod,false);assert.equal(month.bankReconciliations[0].periodFrom,'2026-11-05');
  assert.equal(buildHouseFinancialReport(state,{...reportOptions,periodKind:'year',period:'2026'}).bankReconciliations[0].coversReportPeriod,false);
  assert.deepEqual(buildHouseFinancialReport(state,{...reportOptions,period:'2026-12'}).bankReconciliations,[]);
});

test('overflowed bank-period ledger totals remain unknown in report evidence and CSV instead of becoming zero',()=>{
  const state=closedFixture();
  const statement=state.bankStatements![0];
  statement.status='open';statement.version=3;statement.periodTo='2026-12-31';state.bankReconciliationEvents!.pop();
  // The statement spans two months. December's large journal must not break the November report.
  for(const kind of ['income','expense'] as const) for(let index=0;index<91;index++) state.ledger.push({
    id:`large-${kind}-${index}`,entityId:'house-a',fund:'current',kind,amount:1e12,date:'2026-12-10',title:'Синтетическая крупная операция',source:'Проверка точности',workId:null,version:1,
  });
  const view=buildBankStatementView(state,statement.id,{candidates:false})!;
  assert.equal(view.totals.ledgerIncomeMinor,null);assert.equal(view.totals.ledgerExpenseMinor,null);
  assert.equal(view.totals.ledgerUnmatchedIncomeMinor,null);assert.equal(view.totals.ledgerUnmatchedExpenseMinor,null);assert.equal(view.canClose,false);
  const report=buildHouseFinancialReport(state,reportOptions),evidence=report.bankReconciliations[0];
  assert.equal(report.funds.current.closingBalance,580);
  assert.equal(evidence.unmatchedLedgerIncome,null);assert.equal(evidence.unmatchedLedgerExpenses,null);
  assert.equal(evidence.bankCredit,100);assert.equal(evidence.bankDebit,20);
  const csv=houseFinancialReportCsv(report);
  assert.ok(csv.includes('"unmatchedLedgerIncome","","KZT"'));
  assert.ok(csv.includes('"unmatchedLedgerExpenses","","KZT"'));
  assert.ok(!csv.includes('"unmatchedLedgerIncome","0","KZT"'));
  assert.ok(!csv.includes('"unmatchedLedgerExpenses","0","KZT"'));
});

test('financial report evidence respects both document visibility and trusted full scope',()=>{
  const state=closedFixture();
  assert.deepEqual(memberReport(state,member(['finance'])).bankReconciliations,[]);
  const user=member(),permissions=workspacePermissions(state,user),projected=filterWorkspace(state,user);
  const partial=buildHouseFinancialReport(projected,{...reportOptions,isOwner:false,permissions,scopeCoverage:'partial'});
  assert.equal(partial.financialAccess,'partial');assert.deepEqual(partial.bankReconciliations,[]);
  assert.ok(!partial.documents.some(document=>document.id==='bank-source'));
});

test('a voided ledger row makes saved bank evidence stale without rewriting the decision',()=>{
  const state=closedFixture(),closeBefore=JSON.stringify(state.bankReconciliationEvents!.at(-1));
  const entry=state.ledger.find(item=>item.id==='income-a')!;entry.voidedAt=NOW;entry.voidReason='Исправление';entry.version=2;
  const report=buildHouseFinancialReport(state,reportOptions),evidence=report.bankReconciliations[0];
  assert.equal(evidence.reviewStatus,'stale');assert.equal(evidence.staleLineCount,1);assert.equal(evidence.closureOutcome,'matched');
  assert.equal(evidence.closeEventId,'close-a');assert.equal(report.funds.current.closingBalance,480);
  assert.ok(report.warnings.some(warning=>warning.code==='bank_reconciliation_stale'&&warning.recordIds.includes('statement-a')));
  assert.equal(JSON.stringify(state.bankReconciliationEvents!.at(-1)),closeBefore);
  assert.ok(houseFinancialReportCsv(report).includes('closeStale'));
});

test('control includes open unresolved imports and imports ready for a saved conclusion',()=>{
  const state=fixture();
  let queue=getControlBankStatements(filterWorkspace(state,member()));
  assert.equal(queue.length,1);assert.equal(queue[0].statementId,'statement-a');assert.equal(queue[0].status,'unresolved');assert.equal(queue[0].unmatchedCount,2);
  const ready=closedFixture();ready.bankStatements![0].status='open';ready.bankStatements![0].version=3;ready.bankReconciliationEvents!.pop();
  queue=getControlBankStatements(filterWorkspace(ready,member()));
  assert.equal(queue.length,1);assert.equal(queue[0].status,'ready_to_close');assert.equal(queue[0].unmatchedCount,0);assert.equal(queue[0].staleCount,0);
});

test('control removes current closed and withdrawn imports but resurfaces stale closures',()=>{
  const state=closedFixture();assert.deepEqual(getControlBankStatements(state),[]);
  const payment=state.ledger.find(entry=>entry.id==='income-a')!;payment.voidedAt=NOW;payment.version=2;
  const queue=getControlBankStatements(state);assert.equal(queue.length,1);assert.equal(queue[0].status,'stale');assert.equal(queue[0].staleCount,1);
  state.bankStatements![0].status='withdrawn';assert.deepEqual(getControlBankStatements(state),[]);
  state.bankStatements![0].status='open';state.entities.find(entity=>entity.id==='house-a')!.status='archived';assert.deepEqual(getControlBankStatements(state),[]);
});

test('control depends on accessible originals and never creates reminders for empty or incomplete fixtures',()=>{
  const state=fixture();
  for(const user of [member(['documents']),member(['finance']),member(['finance','documents'],{entityIds:['house-b']})]) assert.deepEqual(getControlBankStatements(filterWorkspace(state,user)),[]);
  assert.deepEqual(getControlBankStatements({...state,documents:[]}),[]);
  assert.deepEqual(getControlBankStatements({...state,bankStatements:[]}),[]);
  assert.deepEqual(getControlBankStatements({documents:state.documents}),[]);
  assert.deepEqual(getWorkspaceControlSummary({documents:[],governanceInstructions:[],regulatoryCases:[]},{},NOW).bankStatements,[]);
  assert.equal(getWorkspaceControlSummary(filterWorkspace(state,member()),{},NOW).bankStatements[0].statementId,'statement-a');
});

test('a reopened review returns to the open queue rather than claiming its previous closure is current',()=>{
  const state=closedFixture();state.bankStatements![0].status='open';state.bankStatements![0].version=5;
  state.bankReconciliationEvents!.push({id:'reopen-a',statementId:'statement-a',entityId:'house-a',statementVersion:5,kind:'reopen',lineId:null,ledgerEntryId:null,ledgerSnapshot:null,reason:'Повторная проверка',snapshot:null,createdAt:NOW,createdBy:'Проверяющий'});
  const queue=getControlBankStatements(state);
  assert.equal(queue.length,1);assert.equal(queue[0].status,'ready_to_close');assert.equal(queue[0].version,5);
});
