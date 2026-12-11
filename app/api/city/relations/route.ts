import { apiFailure, ApiError, checkOrigin, getContext, readJson } from '@/lib/server-context';
import { loadWorkspace, saveWorkspace } from '@/lib/repository';
import { applyMutation } from '@/lib/domain';
import { authorizeMutation, permitted } from '@/lib/workspace-policy';
import { projectCityRelation } from '@/lib/city-relations';
import type { Mutation } from '@/lib/contracts';
export const dynamic='force-dynamic';
export async function POST(request:Request){
  try{
    checkOrigin(request);const context=await getContext(request),input=await readJson(request,20_000) as Mutation;
    if(!input||!['relation.create','relation.update'].includes(input.action))throw new ApiError(422,'RELATION_COMMAND','Укажите создание или изменение связи.');
    const previous=await loadWorkspace(context.ownerId);authorizeMutation(previous,context,input);
    const state=applyMutation(previous,input,context.actor,new Date().toISOString());
    const relation=input.action==='relation.update'?state.relations.find(r=>r.id===input.id):state.relations.find(r=>!previous.relations.some(old=>old.id===r.id));
    const visible=relation&&projectCityRelation(relation,(id,section)=>permitted(state,context,id,section));
    const json=JSON.stringify({revision:state.revision,relation:visible});if(new TextEncoder().encode(json).byteLength>200_000)throw new ApiError(422,'RELATION_LIMIT','Ответ связи превышает 200 КБ.');
    await saveWorkspace(context.ownerId,previous,state,context);
    return new Response(json,{headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store'}});
  }catch(error){return apiFailure(error);}
}
