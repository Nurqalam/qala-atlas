import type { Entity, WorkspaceMeta, WorkspaceState, SectionKey } from '../lib/contracts.ts';
export const atlasThemes = { standard:'Обзор', works:'Работы', condition:'Состояние', lifts:'Лифты', tickets:'Обращения', docs:'Документы', finance:'Расходы', odn:'ОДН', managers:'Управление', passports:'Паспорта' };
export type Theme = keyof typeof atlasThemes;
export const stateLabels = {planned:'Запланировано',in_progress:'В работе',acceptance:'На приёмке',completed:'Завершено'};
export function canSee(meta:WorkspaceMeta,id:string,s:SectionKey) {
  return !!(meta.isOwner || meta.role==='owner'||meta.permissions?.[id]?.read.includes(s));
}
export function atlasIndex(state:WorkspaceState,meta:WorkspaceMeta, ids:string[]){
  const roots=new Set(ids);
  const byId=new Map(state.entities.map(e=>[e.id,e]));
  const members=new Map<string,string>();
  const groups=new Map<string,Entity[]>();
  for(const e of state.entities){
    if(!canSee(meta,e.id,'overview'))continue;
    let p:Entity|undefined=e;
    const visited=new Set<string>();
    while(p&&!roots.has(p.id)&&p.parentId&&!visited.has(p.id)){visited.add(p.id);p=byId.get(p.parentId);if(p&&!canSee(meta,p.id,'overview'))break;}
    if(!p||!roots.has(p.id)||!canSee(meta,p.id,'overview'))continue;
    members.set(e.id,p.id);
    const list=groups.get(p.id)??[];list.push(e);groups.set(p.id,list);
  }
  return new Map([...groups].map(([id,records])=>{
    const home=byId.get(id)!;
    const permitted=(eid:string,s:SectionKey)=>members.get(eid)===id&&canSee(meta,eid,s);
    const works=state.works.filter(w=>permitted(w.entityId,'works')&&w.status!=='completed')
      .sort((a,b)=>Number(b.status==='acceptance')-Number(a.status==='acceptance')||a.dueDate.localeCompare(b.dueDate));
    const count=(type:string)=>records.filter(e=>e.typeId===type);
    const requests=(state.requests??[]).filter(t=>members.get(t.entityId)===id);
    const docs=state.documents.filter(t=>permitted(t.entityId,'documents'));
    const expenses=state.ledger.filter(t=>permitted(t.entityId,'finance')&&t.kind==='expense'&&!t.voidedAt);
    const lifts=count('lift').filter(e=>canSee(meta,e.id,'technical'));
    const periods=count('hop_common_resource_period').filter(e=>canSee(meta,e.id,'utilities'));
    const issues=records.filter(e=>e.status==='attention'&&canSee(meta,e.id,'condition'));
    const visible=(s:SectionKey)=>canSee(meta,id,s);
    const manager=count('hop_management').find(e=>canSee(meta,e.id,'overview')&&typeof e.data.organizationName==='string');
    const amounts=expenses.reduce((v,t)=>v+t.amount,0);
    const year=home.data.year;
    const info:Partial<Record<Theme,[string,string,string]>>={};
    if(visible('works'))info.works=['Работ '+works.length,'Незавершённые работы',works.length?'#b75a14':'#147368'];
    if(visible('condition'))info.condition=[issues.length?'Внимание '+issues.length:'Без отметок','Объекты с отметкой «Требует внимания»',issues.length?'#b14c2d':'#34767c'];
    if(visible('technical'))info.lifts=[lifts.length?'Лифтов '+lifts.length:'Нет записей','Лифты в доступных записях','#595399'];
    if(requests.length)info.tickets=['Заявок '+requests.length,'Доступные обращения за всё время','#1464a4'];
    if(visible('documents'))info.docs=['Док. '+docs.length,'Документы по объекту и его составу','#286589'];
    if(visible('finance')&&expenses.length)info.finance=[new Intl.NumberFormat('ru',{notation:'compact',maximumFractionDigits:1}).format(amounts)+' ₸','Расходы за всё время · '+amounts.toLocaleString('ru')+' ₸','#017665'];
    if(periods.length)info.odn=['Периодов '+periods.length,'Записи общедомового потребления по всем ресурсам','#306f9b'];
    if(manager)info.managers=[String(manager.data.managementForm||manager.data.organizationName).slice(0,16),'Организация · '+manager.data.organizationName,'#76529c'];
    info.passports=[year&&visible('technical')?String(year)+' г.':'Карточка','Паспорт объекта · год постройки при наличии данных','#00756e'];
    return [id,{home,records,works,lifts,periods,issues,requests,info}] as const;
  }));
}
export type HomeFacts=ReturnType<typeof atlasIndex> extends Map<string,infer V>?V:never;
export function entrances(records: Entity[]){
 const child=(id:string,t:string)=>records.filter(r=>r.parentId===id&&r.typeId===t);
 const n=(e:Entity)=>Number(e.data.number)||Number(e.name.match(/\d+/u)?.[0])||0;
 return records.filter(r=>r.typeId==='entrance').sort((a,b)=>n(a)-n(b)).map(entry=>({entry,no:n(entry),floors:child(entry.id,'floor').sort((a,b)=>n(b)-n(a)).map(floor=>({floor,no:n(floor),flats:child(floor.id,'premise').sort((a,b)=>n(a)-n(b)).map(flat=>({flat,no:n(flat)}))}))})).filter(row=>row.floors.length);
}
