import type { Relation, WorkspaceState } from './contracts.ts';
import { ApiError } from './api-error.ts';

export const RELATION_HISTORY_LIMIT=100;
/** Inclusive calendar periods; an undated edge overlaps every period. */
export function relationPeriodsOverlap(a:Pick<Relation,'validFrom'|'validTo'>,b:Pick<Relation,'validFrom'|'validTo'>):boolean {
  return (a.validFrom||'0000-01-01')<=(b.validTo||'9999-12-31')&&(b.validFrom||'0000-01-01')<=(a.validTo||'9999-12-31');
}
export function assertRelationGraph(state:WorkspaceState,input:Omit<Relation,'id'>,exceptId?:string):void {
  const byId=new Map(state.entities.map(e=>[e.id,e]));
  if([input.fromId,input.toId].some(id=>!byId.has(id)||byId.get(id)!.status==='archived'))throw new ApiError(422,'RELATION_OBJECT','Выберите существующие неархивные объекты.');
  if(state.relations.some(r=>r.id!==exceptId&&r.type===input.type&&relationPeriodsOverlap(r,input)&&
    (r.fromId===input.fromId&&r.toId===input.toId||input.type==='adjacent'&&r.fromId===input.toId&&r.toId===input.fromId)))throw new ApiError(422,'VALIDATION','Такая связь уже существует в пересекающемся периоде.');
  if(input.type!=='located')return;
  assertLocatedHierarchy(state,input,exceptId);
}
/** Also used when moving an entity: explicit placement cannot be bypassed by its parent field. */
export function assertLocatedHierarchy(state:WorkspaceState,input:Omit<Relation,'id'>,exceptId?:string):void {
  // A dated hierarchy is checked at every date that can change its active graph.
  // An edge outside the proposed period cannot manufacture a false cycle.
  const edges=state.relations.filter(r=>r.id!==exceptId&&r.type==='located'&&relationPeriodsOverlap(r,input));
  if(edges.length>10_000)throw new ApiError(422,'RELATION_LIMIT','Проверка размещения превышает предел 10000 связей.');
  const starts=new Set([input.validFrom||'0000-01-01',...edges.map(e=>e.validFrom||'0000-01-01').filter(d=>d>=(input.validFrom||'0000-01-01')&&d<=(input.validTo||'9999-12-31'))]);
  if(starts.size>1000)throw new ApiError(422,'RELATION_LIMIT','Проверка размещения превышает предел 1000 границ периодов.');
  for(const day of starts){
    const next=new Map<string,string[]>();
    for(const e of edges)if((e.validFrom||'0000-01-01')<=day&&(e.validTo||'9999-12-31')>=day){const list=next.get(e.fromId)||[];list.push(e.toId);next.set(e.fromId,list);}
    // Entity containment is always effective; it is part of the same hierarchy.
    for(const e of state.entities)if(e.parentId){const list=next.get(e.id)||[];list.push(e.parentId);next.set(e.id,list);}
    const seen=new Set<string>(),queue=[input.toId];
    for(let i=0;i<queue.length;i++){const id=queue[i];if(id===input.fromId)throw new ApiError(422,'RELATION_CYCLE','Размещение создаёт иерархический цикл.');if(seen.has(id))continue;seen.add(id);if(seen.size>25_000)throw new ApiError(422,'RELATION_LIMIT','Проверка иерархии превышает предел 25000 объектов.');queue.push(...(next.get(id)||[]));}
  }
}
/** A changed endpoint must not disclose former endpoints through embedded history. */
export function projectCityRelation(relation:Relation,read:(id:string,section:'relations'|'history')=>boolean):Relation|null {
  if(!read(relation.fromId,'relations')||!read(relation.toId,'relations'))return null;
  const result={...relation};
  if(!read(relation.fromId,'history')||!read(relation.toId,'history')||relation.history?.some(h=>!read(h.fromId,'relations')||!read(h.toId,'relations')||!read(h.fromId,'history')||!read(h.toId,'history')))delete result.history;
  else if(result.history)result.history=result.history.map(h=>({...h,actor:'Участник рабочего пространства'}));
  return result;
}
