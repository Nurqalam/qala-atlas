import { ApiError } from './api-error';

export interface StandaloneIdentity {
  principalId:string; email:string; actor:string; admin:boolean;
  sessionHash:string; credentialVersion:number;
}
export interface StandaloneAccount {
  principalId:string; email:string; displayName:string; admin:boolean;
  status:'pending'|'active'|'disabled'; version:number; createdAt:string;
}
export interface StandaloneRuntime {
  auth:{
    identity(headers:Headers):StandaloneIdentity|null;
    assertSession(identity:StandaloneIdentity|null):unknown;
    assertAdmin(identity:StandaloneIdentity|null):unknown;
    checkRequest(request:Request):void;
    handle(request:Request):Promise<Response>;
    account(principalId:string):StandaloneAccount|null;
    transaction<T>(actor:StandaloneIdentity|null,fn:()=>T,admin?:boolean):T;
  };
  db:D1Database & {raw:{prepare(sql:string):{get(...values:unknown[]):Record<string,unknown>|undefined;all(...values:unknown[]):Record<string,unknown>[];run(...values:unknown[]):unknown}}};
  bucket:R2Bucket;
  installation:{ownerPrincipalId:string;workspaceId:string;mode:string};
  currentIdentity():StandaloneIdentity|null;
}

/** Only a trusted standalone build enables this hook; an absent runtime fails closed. */
export function standaloneRuntime():StandaloneRuntime|null {
  if((import.meta.env as ImportMetaEnv & {QALA_STANDALONE?:boolean}).QALA_STANDALONE!==true) return null;
  const runtime=(globalThis as typeof globalThis & {__qalaStandalone?:StandaloneRuntime}).__qalaStandalone;
  if(!runtime) throw new ApiError(503,'STANDALONE_UNAVAILABLE','Серверное хранилище недоступно.');
  return runtime;
}
export function requireStandalone():StandaloneRuntime {
  const runtime=standaloneRuntime();
  if(!runtime) throw new ApiError(404,'NOT_FOUND','Маршрут недоступен в этом профиле.');
  return runtime;
}
export async function standaloneAuthRoute(request:Request):Promise<Response> {
  try {return await requireStandalone().auth.handle(request);}
  catch(error) {
    const status=error instanceof ApiError?error.status:503;
    return Response.json({error:status===404?'Маршрут недоступен.':'Сервис входа временно недоступен.'},{status,headers:{'Cache-Control':'no-store'}});
  }
}
