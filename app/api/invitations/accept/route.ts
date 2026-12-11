import { getIdentity, checkOrigin, apiFailure, readJson } from '@/lib/server-context';
import { database } from '@/lib/repository';
import { acceptInvitation, type SqlDatabase } from '@/lib/membership-store';
import { requestContextSelectors } from '@/lib/membership-context';
export const dynamic='force-dynamic';
export async function POST(request:Request) {
  try{checkOrigin(request);requestContextSelectors(request);const who=await getIdentity();const body=await readJson(request,2000) as {token:string};const result=await acceptInvitation(database() as unknown as SqlDatabase,body?.token,who.principalId,who.email);return Response.json(result,{headers:{'Cache-Control':'no-store'}});}catch(error){return apiFailure(error);}
}
