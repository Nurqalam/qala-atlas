import {useState} from 'react';
import {ChevronRight, Droplets, Layers, Wrench} from 'lucide-react';
import {entrances,stateLabels,type HomeFacts,type Theme} from './atlas-r13';
import type {SyntheticMapFeature} from '@/lib/caspian-map';
import {getWorkListDeadline} from '@/lib/work-list';

type Props={facts:HomeFacts;theme:Theme;branch?:SyntheticMapFeature;openLine:(item:SyntheticMapFeature)=>void;openWork?:(id:string)=>void;open:(id:string)=>void};
export function AtlasHomeR13({facts,theme,branch,openLine,openWork,open}:Props){
 const [cutaway,setCutaway]=useState(false);
 const {home,works,records,info}=facts;
 const entries=entrances(records);
 const [chosen,setChosen]=useState('');
 const [level,setLevel]=useState('');
 const active=entries.find(it=>it.entry.id===chosen)??entries[0];
 const floor=active?.floors.find(f=>f.floor.id===level)??active?.floors.at(-1);
 const metric=info[theme];
 const parts=records.filter(e=>['hop_roof_asset','hop_facade_asset','lift','meter','hop_structure_asset'].includes(e.typeId));
 const rows=theme==='odn'?facts.periods:theme==='lifts'?facts.lifts:theme==='condition'?facts.issues:[];
 return <div className="qa-brief">
  {metric&&<div className="qa-metric" style={{borderLeftColor:metric[2]}}><b>{metric[0]}</b> · {metric[1]}</div>}
  {!metric&&theme!=='standard'&&<div className="qa-metric">Нет доступных сведений по выбранной теме</div>}
  {rows.length>0&&<details className="qa-list"><summary>Записи по теме ({rows.length})</summary>{rows.map(e=><button key={e.id} onClick={()=>open(e.id)}>{e.name}<ChevronRight size={14}/></button>)}</details>}
  {!!works.length&&<div className="qa-works"><strong><Wrench size={15}/> Работы · {works.length}</strong>
  {works.slice(0,2).map(w=><button type="button" key={w.id} disabled={!openWork} onClick={()=>openWork?.(w.id)}><span>{w.title}<small>{stateLabels[w.status]}{(()=>{const due=getWorkListDeadline(w);return due?' · до '+due.split('-').reverse().join('.'):'';})()}</small></span>{openWork&&<ChevronRight size={16}/>}</button>)}</div>}
  {branch&&<button type="button" className="qa-line" onClick={()=>openLine(branch)}><Droplets size={17}/> Ввод воды на карте {('length' in branch)&&<small>{Math.round(branch.length)} м</small>}</button>}
  {active&&floor&&<><button type="button" className="qa-line" aria-expanded={cutaway} onClick={()=>setCutaway(v=>!v)}><Layers size={17}/> {cutaway?'Свернуть разрез':'Разрез дома и квартиры'}<small>{records.filter(e=>e.typeId==='premise').length}</small></button>
   {cutaway&&<section className="qa-cut" aria-label="Разрез дома">
    <div className="qa-entries">{entries.map(e=><button type="button" aria-pressed={e===active} key={e.entry.id} onClick={()=>{setChosen(e.entry.id);setLevel('')}}>Подъезд {e.no}</button>)}</div>
    <div className="qa-section"><div className="qa-building">{active.floors.map(f=><button type="button" key={f.floor.id} title={f.floor.name} aria-label={'Этаж '+f.no} aria-pressed={floor===f} onClick={()=>setLevel(f.floor.id)}><span>{f.no}</span><span className="qa-windows">{f.flats.map(a=><i key={a.flat.id}/>)}</span></button>)}</div>
    <div className="qa-floor"><button type="button" onClick={()=>open(floor.floor.id)}>Этаж {floor.no} ↗</button>
    {floor.flats.map(a=><button type="button" key={a.flat.id} title={a.flat.name} onClick={()=>open(a.flat.id)}>Кв. {a.no||a.flat.name}{typeof a.flat.data.area==='number'&&<small>{a.flat.data.area} м²</small>}</button>)}
    {!floor.flats.length&&<p>Нет доступных квартир</p>}</div></div>
    <small>Схема по паспорту. Видны только доступные помещения.</small>
   </section>}</>}
  {!!parts.length&&<details className="qa-list"><summary>Конструкции и оборудование</summary>{parts.map(e=><button type="button" key={e.id} onClick={()=>open(e.id)}>{e.name}<ChevronRight size={14}/></button>)}</details>}
  {home.data.floors && typeof home.data.apartments==='number'?<small className="qa-facts">{home.data.floors} эт. · {home.data.apartments} кв. {typeof home.data.year==='number'?' · '+home.data.year+' г.':''}</small>:null}
 </div>
}
