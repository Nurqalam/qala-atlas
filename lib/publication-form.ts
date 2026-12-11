import type { Publication, PublicationInput } from './media-contracts.ts';
export const publicationInputKeys=['entityId','title','summary','body','coverDocumentId','documentIds','visibility','source'] as const;
export type PublicationInputKey=typeof publicationInputKeys[number];
export function publicationDraft(publication?:Publication,entityId=''):PublicationInput {
  return {entityId:publication?.entityId||entityId,title:publication?.title||'',summary:publication?.summary||'',body:publication?.body||'',coverDocumentId:publication?.coverDocumentId||null,documentIds:[...(publication?.documentIds||[])],visibility:publication?.visibility||'staff',source:publication?.source||''};
}
const equal=(a:PublicationInput[PublicationInputKey],b:PublicationInput[PublicationInputKey])=>Array.isArray(a)&&Array.isArray(b)?a.length===b.length&&a.every(id=>b.includes(id)):a===b;
export function reconcilePublicationDraft(baseline:PublicationInput,local:PublicationInput,current:PublicationInput):{draft:PublicationInput;conflicts:PublicationInputKey[]}{
  const conflicts=publicationInputKeys.filter(key=>!equal(local[key],baseline[key])&&!equal(current[key],baseline[key])&&!equal(local[key],current[key]));
  const draft=Object.fromEntries(publicationInputKeys.map(key=>[key,equal(local[key],baseline[key])?current[key]:local[key]])) as unknown as PublicationInput;
  return {draft,conflicts};
}
