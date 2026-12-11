import type { Entity, ObjectTypeDefinition, SectionKey } from './contracts.ts';

export interface CityGeography { coordinates:[number,number]|null; source:string|null }
/** Every value comes through its actual registered field. Field names alone
 * never imply a section or permission; a missing/ambiguous schema fails closed.
 * A source fallback uses only an independently readable field, never raw data. */
export function cityGeography(entity:Entity,type:ObjectTypeDefinition|undefined,read:(id:string,section:SectionKey)=>boolean):CityGeography {
  const empty:CityGeography={coordinates:null,source:null};
  if(!type||!read(entity.id,'technical'))return empty;
  const value=(key:string,kind:'number'|'text')=>{
    const matches=type.fields.filter(field=>field.key===key);
    if(matches.length!==1||!read(entity.id,matches[0].section))return undefined;
    if(kind==='number'&&matches[0].type!=='number'||kind==='text'&&!['text','select'].includes(matches[0].type))return undefined;
    return entity.data[key];
  };
  const lon=value('geo_longitude','number'),lat=value('geo_latitude','number');
  if(typeof lon!=='number'||typeof lat!=='number'||!Number.isFinite(lon)||!Number.isFinite(lat)||lon < -180||lon > 180||lat < -90||lat > 90||lon===0&&lat===0)return empty;
  const url=value('geo_source_url','text');
  const source=typeof url==='string'&&url.trim()?url.trim():value('geo_source_id','text');
  if(typeof source!=='string'||!source.trim())return empty;
  // Position3D remains exclusively an educational-scene position.
  return {coordinates:[lon,lat],source:source.trim()};
}
