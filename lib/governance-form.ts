/** Explicit three-way reconciliation, shared by administrative forms. */
export function reconcileGovernanceDraft<T extends object>(baseline:T,draft:T,current:T):{draft:T;conflicts:Array<keyof T>}{
 const next={...draft},conflicts:Array<keyof T>=[];
 for(const key of Object.keys(current) as Array<keyof T>){
  const before=JSON.stringify(baseline[key]),local=JSON.stringify(draft[key]),remote=JSON.stringify(current[key]);
  if(local===before)next[key]=current[key];else if(remote!==before&&local!==remote)conflicts.push(key);
 }
 return{draft:next,conflicts};
}
