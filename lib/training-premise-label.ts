import type { Entity, WorkspaceState } from './contracts.ts';
import { reportDatasetKind } from './report-dataset.ts';

export function trainingPremiseEntrance(record: Entity | undefined, lookup: (id:string)=>Entity | undefined) {
  if (!record || record.typeId!=='premise') return undefined;
  const floor=record.parentId ? lookup(record.parentId) : undefined;
  const entrance=floor?.typeId==='floor'&&floor.parentId ? lookup(floor.parentId) : undefined;
  const number=entrance?.typeId==='entrance' ? entrance.data.number : undefined;
  return typeof number==='number' && Number.isSafeInteger(number) && number>0 ? number : undefined;
}

export function trainingPremiseLabel(record: Entity, state?: Pick<WorkspaceState,'entities'>) {
  const number=record.data.settlementNumber;
  if (record.typeId!=='premise' || reportDatasetKind(record)!=='training' || typeof number!=='number' ||
    !Number.isSafeInteger(number) || number<=0) return record.name;
  const entrance=trainingPremiseEntrance(record,id=>state?.entities.find(item=>item.id===id));
  return 'Помещение № ' + number + (entrance ? ', подъезд ' + entrance : '');
}
