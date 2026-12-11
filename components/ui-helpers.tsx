'use client';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { ArrowLeft, X, Building2, MapPin, Network, Gauge, Store, Trees, Boxes, Wrench, FileText, Landmark, DoorOpen } from 'lucide-react';
import { canLeaveWorkspaceDraft } from '@/lib/workspace-navigation-trail';
import type { EntityStatus, WorkStatus } from '@/lib/contracts';

export const money = (value: number) => new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 2}).format(value) + ' ₸';
export const number = (value: number) => new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 2}).format(value);
export const date = (value?: string | null) => { if (!value) return 'Не указана'; const parsed = new Date(value.slice(0,10) + 'T12:00:00'); return Number.isNaN(parsed.getTime()) ? 'Некорректная дата' : parsed.toLocaleDateString('ru-RU', {day:'numeric',month:'short',year:'numeric'}); };
export const plural = (count:number, forms:readonly [string,string,string]) => { const n=Math.abs(count)%100; const last=n%10; return `${count} ${n>=11&&n<=14?forms[2]:last===1?forms[0]:last>=2&&last<=4?forms[1]:forms[2]}`; };
export const statusLabel: Record<EntityStatus,string> = {active:'В эксплуатации',attention:'Требует внимания',planned:'Планируется',archived:'В архиве'};
export const workLabel: Record<WorkStatus,string> = {planned:'Запланировано',in_progress:'В работе',acceptance:'На приёмке',completed:'Принято'};
export function EntityIcon({type,size=18}:{type:string;size?:number}) {
 const icons:Record<string,typeof Building2>={city:Landmark,district:MapPin,block:Boxes,building:Building2,geo_building:Building2,entrance:DoorOpen,floor:Boxes,premise:DoorOpen,lift:Boxes,meter:Gauge,network:Network,organization:Landmark,business:Store,park:Trees,facility:Wrench};
 const Icon=icons[type]||Boxes; return <Icon size={size} strokeWidth={1.7}/>;
}
export function Status({status,work=false}:{status:EntityStatus|WorkStatus;work?:boolean}) {return <span className={'status status-'+status}>{work?workLabel[status as WorkStatus]:statusLabel[status as EntityStatus]}</span>}
export function Empty({title,text,action}:{title:string;text:string;action?:ReactNode}) {return <div className="empty-state"><Boxes size={28}/><h3>{title}</h3><p>{text}</p>{action}</div>}
export function Modal({title,children,onClose,wide=false,size,active=true,contextBack}:{title:string;children:ReactNode;onClose:()=>void;wide?:boolean;size?:'default'|'wide'|'large';active?:boolean;contextBack?:{label:string;onClick:()=>void}}) {
 const ref=useRef<HTMLDialogElement>(null);const titleId=useId();const closeRef=useRef(onClose);
 const dialogSize=size??(wide?'wide':'default');
 useEffect(()=>{closeRef.current=onClose},[onClose]);
 useEffect(()=>{
   const el=ref.current;
   if(active)el?.showModal();else el?.close();
   const cancel=(e:Event)=>{e.preventDefault();if(canLeaveWorkspaceDraft(document,message=>window.confirm(message)))closeRef.current()};
   el?.addEventListener('cancel',cancel);return()=>{el?.removeEventListener('cancel',cancel);el?.close()};
 },[active]);
 const close=()=>{if(canLeaveWorkspaceDraft(document,message=>window.confirm(message)))onClose()};
 return <dialog ref={ref} className={'modal'+(dialogSize==='default'?'':' modal-'+dialogSize)}
   onChangeCapture={event=>{if(event.target instanceof HTMLElement&&event.target.closest('form'))event.currentTarget.dataset.workspaceDirty='true'}}
   onClick={event=>{if(event.target===event.currentTarget)close()}} aria-labelledby={titleId}>
   <div className="modal-head"><h2 id={titleId}>{title}</h2><button type="button" className="icon-button" aria-label="Закрыть окно" onClick={close}><X size={20}/></button></div>
   {contextBack&&<button type="button" className="button secondary small workspace-context-back modal-context-back" onClick={()=>{if(canLeaveWorkspaceDraft(document,message=>window.confirm(message)))contextBack.onClick()}}><ArrowLeft size={16} aria-hidden="true"/><span>{contextBack.label}</span></button>}
   {children}</dialog>
}
export function Field({label,children,hint}:{label:string;children:ReactNode;hint?:string}) {return <label className="form-field"><span>{label}</span>{children}{hint&&<small>{hint}</small>}</label>}
export function DocumentIcon(){return <span className="document-icon"><FileText size={21}/></span>}
