import { uploadDocument } from '@/lib/document-upload';
import { apiFailure } from '@/lib/server-context';
export const dynamic='force-dynamic';
export async function POST(request:Request){
  try{return await uploadDocument(request);}catch(error){return apiFailure(error);}
}
