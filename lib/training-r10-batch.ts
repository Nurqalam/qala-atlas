import type { Mutation, WorkspaceState } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import { ApiError } from './api-error.ts';
import { applyMutation } from './domain.ts';

export const R10_WORKSPACE = 'ws_acc53cd25d231c295cbdcd7cf4c6a940';
export const R10_DISTRICT = 'CS28-DISTRICT';
export const R10_BATCH_LIMIT = 24;

export function assertR10Target(state: WorkspaceState, context: Pick<WorkspaceSession,'isOwner'|'workspaceId'>) {
  const district=state.entities.find(record=>record.id===R10_DISTRICT);
  if (context.workspaceId!==R10_WORKSPACE || !context.isOwner || state.mode!=='demo' ||
    district?.typeId!=='district' || district.data.syntheticFixtureKey!==R10_DISTRICT ||
    district.data.geo_dataset_kind!=='training' || district.visibility==='public') {
    throw new ApiError(403,'R10_TARGET','Наполнение доступно владельцу отдельного учебного района.');
  }
}

function checkBatchCommand(state: WorkspaceState, command: Mutation, openingReview: boolean) {
  const scoped=(id: string | null | undefined) => {
    const entity=state.entities.find(item=>item.id===id);
    return Boolean(entity && entity.visibility!=='public' && entity.data.geo_dataset_kind==='training' && isWithinHouseScopeForDistrict(state,entity.id));
  };
  const reserved=(id: unknown) => typeof id==='string' && id.startsWith('CS29-R10-');
  let permitted=false;
  switch (command.action) {
    case 'entity.create':
      permitted=reserved(command.provisionedId) && scoped(command.entity?.parentId) && command.entity?.visibility!=='public'
        && command.entity?.data?.geo_dataset_kind==='training' && !command.entity.position && !('geo_synthetic_geometry' in command.entity.data);
      break;
    case 'entity.update':
      permitted=scoped(command.id) && Object.keys(command.patch || {}).join()==='data' && !!command.patch?.data &&
        !Object.keys(command.patch.data).some(key=>key.startsWith('geo_') || key.startsWith('synthetic'));
      break;
    case 'relation.create':
      permitted=reserved(command.provisionedId) && scoped(command.relation?.fromId) && scoped(command.relation?.toId);
      break;
    case 'tariff.create':
      permitted=reserved(command.provisionedId) && scoped(command.tariff?.entityId) && scoped(command.tariff?.providerId);
      break;
    case 'reading.create':
      permitted=reserved(command.provisionedId) && scoped(command.reading?.meterId);
      break;
    case 'ledger.create':
      permitted=reserved(command.provisionedId) && scoped(command.entry?.entityId) && (command.entry?.kind!=='opening' || openingReview);
      break;
    case 'ledger.void': {
      const row=state.ledger.find(item=>item.id===command.id);
      permitted=Boolean(openingReview && row?.kind==='opening' && row.date==='2026-12-01' && scoped(row.entityId) &&
        row.source.startsWith('CS31-FIN-') && command.reason?.startsWith('R10 ·'));
      break;
    }
    case 'type.field.add':
      permitted=Boolean(['facility','premise','building'].includes(command.typeId) &&
        ['settlementNumber','billingAccountRef','floors','commissioned','population','livingRoomsArea','privateAuxiliaryArea'].includes(command.field?.key) ||
        ['equipment','network'].includes(command.typeId) && command.field?.key==='assetKind' ||
        command.typeId==='building' && ['areaResidentialPremises','areaLivingRooms','areaPrivateAuxiliary','areaPrivateCommercialPremises','areaCommonCirculation','areaCommonTechnicalBasement','areaCommonUsable','areaTotalUsablePremises','areaAboveGroundStructural','areaBasementStructural','areaStructural','areaGrossIncludingBasement','areaAboveGroundGross','areaTechnicalFootprint','areaMapSchematicFloor','areaMapSchematicFootprint','areaAssessmentCurrent','areaAssessmentSavings','areaOdnDenominator','areaSourceKey','areaSourceNature','areaBasisDate','areaLegacyTreatment'].includes(command.field?.key));
      break;
  }
  if (!permitted) throw new ApiError(422,'R10_COMMAND','В пакете есть изменение за пределами учебного наполнения.');
}

// Unlike a house scope, a district contains several independent buildings.
function isWithinHouseScopeForDistrict(state: WorkspaceState, id: string) {
  const entities=new Map(state.entities.map(item=>[item.id,item]));
  const seen=new Set<string>();
  let item=entities.get(id);
  while (item && !seen.has(item.id)) {
    if (item.id===R10_DISTRICT) return true;
    seen.add(item.id);
    item=item.parentId ? entities.get(item.parentId) : undefined;
  }
  return false;
}

export function applyR10Batch(state: WorkspaceState, session: WorkspaceSession, value: unknown, now: string) {
  assertR10Target(state,session);
  if (!value || typeof value!=='object' || Array.isArray(value)) throw new ApiError(422,'R10_INPUT','Нужен пакет изменений.');
  const input=value as Record<string,unknown>;
  if (Object.keys(input).some(key=>!['action','expectedRevision','commands','openingReview'].includes(key)) ||
    !Number.isSafeInteger(input.expectedRevision) || !Array.isArray(input.commands) || input.commands.length<1 || input.commands.length>R10_BATCH_LIMIT ||
    input.openingReview!==undefined && input.openingReview!==true) {
    throw new ApiError(422,'R10_INPUT','Проверьте ревизию и размер пакета.');
  }
  if (input.expectedRevision!==state.revision) throw new ApiError(409,'CONFLICT','Ревизия изменилась. Составьте новый план.');
  let prepared=state;
  for (const value of input.commands) {
    if (!value || typeof value!=='object' || Array.isArray(value)) throw new ApiError(422,'R10_INPUT','Команда должна быть объектом.');
    const command=value as Mutation;
    checkBatchCommand(prepared,command,input.openingReview===true);
    prepared=applyMutation(prepared,command,session.actor,now,{organizationId:null,principalId:session.principalId,isOwner:true});
  }
  // The repository commits the prepared rows and all domain audit events in one CAS revision.
  return {...prepared,revision:state.revision+1};
}
