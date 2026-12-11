import type { Entity, ObjectTypeDefinition, Relation, WorkspaceState } from './contracts';
import { database } from './repository';
import { ApiError } from './api-error';

export const CITY_GRAPH_LIMIT=25_000;
const recordLimit=50_000;
/** Read only the operational graph and summary collections, never bank data,
 * correspondence, originals or an entire WorkspaceState. D1 batch is a snapshot. */
export async function loadCityGraph(workspaceId:string):Promise<WorkspaceState> {
  const db=database();
  const selected=['works','organizationAssignments','dataReviews','cityIncidents'];
  const results=await db.batch<{payload?:string;collection?:string;name?:string;revision?:number}>([
    db.prepare('SELECT name,revision FROM workspaces WHERE id=? AND initialized=1').bind(workspaceId),
    db.prepare('SELECT payload FROM entities WHERE workspace_id=? ORDER BY id LIMIT ?').bind(workspaceId,CITY_GRAPH_LIMIT+1),
    db.prepare('SELECT payload FROM relations WHERE workspace_id=? ORDER BY id LIMIT ?').bind(workspaceId,recordLimit+1),
    db.prepare('SELECT payload FROM object_types WHERE workspace_id=? ORDER BY id LIMIT 1001').bind(workspaceId),
    db.prepare(`SELECT collection,payload FROM module_records WHERE workspace_id=? AND collection IN (${selected.map(()=>'?').join(',')}) ORDER BY collection,id LIMIT ?`).bind(workspaceId,...selected,recordLimit+1),
  ]);
  if(!results[0].results[0])throw new ApiError(404,'WORKSPACE','Пространство недоступно.');
  if(results[1].results.length>CITY_GRAPH_LIMIT||results[2].results.length>recordLimit||results[3].results.length>1000||results[4].results.length>recordLimit)throw new ApiError(422,'CITY_GRAPH_LIMIT','Доступный локальный режим чтения графа превышает проверенный предел. Требуется серверный индекс; частичный результат не выдаётся.');
  let bytes=0;for(const result of results.slice(1))for(const row of result.results){bytes+=new TextEncoder().encode(String(row.payload)).length;if(bytes>64_000_000)throw new ApiError(422,'CITY_GRAPH_LIMIT','Граф превышает 64 МБ. Частичный результат не выдаётся.');}
  const header=results[0].results[0] as {name:string;revision:number};
  const state:WorkspaceState={schemaVersion:1,mode:'demo',name:header.name,revision:header.revision,entities:results[1].results.map(r=>JSON.parse(String(r.payload)) as Entity),relations:results[2].results.map(r=>JSON.parse(String(r.payload)) as Relation),types:results[3].results.map(r=>JSON.parse(String(r.payload)) as ObjectTypeDefinition),works:[],documents:[],ledger:[],tariffs:[],audit:[]};
  for(const row of results[4].results){const key=String(row.collection) as 'works';const records=(state[key]||=[]) as unknown[];records.push(JSON.parse(String(row.payload)));}
  return state;
}
