import type { SectionKey, WorkspaceState, ViewRole } from './contracts.ts';
import type { WorkspaceSession } from './membership-contracts.ts';
import { isAccessPeriodActive } from './access.ts';
import { isHouseEntity } from './house-scope.ts';

const modules: Record<ViewRole, SectionKey[]> = {
  operator:['overview','technical','utilities','condition','facade','finance','works','documents','relations','history'],
  manager:['overview','technical','utilities','condition','facade','finance','works','documents','relations','history'],
  lift:['overview','technical','utilities','condition','works','documents','history'],
  resident:['overview','technical','utilities','condition','facade','finance','works','documents'],
  public:['overview','utilities','condition'],
};
/** Request-local read index, equivalent to permitted(read). It grants no writes.
 * House boundaries follow access.inScope, including a district root above houses.
 * No shared cache survives a permission/revision change. */
export function createCityAccess(state: WorkspaceState, session: WorkspaceSession, now: string) {
  const byId = new Map(state.entities.map(e=>[e.id,e]));
  const houseMemo = new Map<string, boolean>();
  const hasHouseAncestor = (id:string) => {
    if(houseMemo.has(id))return houseMemo.get(id)!;
    const seen=new Set<string>();let e=byId.get(id),found=false;
    while(e&&!seen.has(e.id)){if(houseMemo.has(e.id)){found=houseMemo.get(e.id)!;break;}seen.add(e.id);if(isHouseEntity(e)){found=true;break;}e=e.parentId?byId.get(e.parentId):undefined;}
    for(const key of seen)houseMemo.set(key,found);return found;
  };
  const scope=(roots:string[])=>{
    const rootSet=new Set(roots),memo=new Map<string,boolean>();
    return (id:string)=>{
      if(memo.has(id))return memo.get(id)!;
      const seen=new Set<string>();let e=byId.get(id),crossed=false,found=false;
      while(e&&!seen.has(e.id)){
        if(rootSet.has(e.id)&&(!crossed||!hasHouseAncestor(e.id))){found=true;break;}
        if(isHouseEntity(e))crossed=true;seen.add(e.id);e=e.parentId?byId.get(e.parentId):undefined;
      }
      memo.set(id,found);return found;
    };
  };
  const member=session.membership;
  const valid=!!member&&!member.revokedAt&&member.workspaceId===session.workspaceId&&member.principalId===session.principalId&&isAccessPeriodActive(member.validFrom,member.validTo,now);
  const memberScope=scope(member?.entityIds||[]),assignment=state.organizationAssignments?.find(a=>a.organizationId===member?.organizationId);
  const organization=member?.organizationId?byId.get(member.organizationId):null;
  const assignmentScope=scope(assignment?.entityIds||[]);
  const orgValid=!member?.organizationId||!!organization&&organization.typeId==='organization'&&organization.status!=='archived';
  const assignmentValid=!assignment||!assignment.revokedAt&&isAccessPeriodActive(assignment.validFrom,assignment.validTo,now);
  return (id:string,section:SectionKey='overview'):boolean=>{
    const e=byId.get(id);if(!e)return false;if(session.isOwner)return true;
    return valid&&!!member&&member.modules.includes(section)&&modules[member.role]?.includes(section)&&memberScope(id)&&orgValid&&assignmentValid&&(!assignment||assignment.modules.includes(section)&&assignmentScope(id))&&
      (member.role==='public'?e.visibility==='public':member.role==='resident'?e.visibility!=='staff':true);
  };
}
