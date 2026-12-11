import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const source=path.join(root,'node_modules/pdfjs-dist');
const {version}=JSON.parse(await readFile(path.join(source,'package.json'),'utf8'));
if(version!=='6.5.438')throw new Error('Review PDF.js API and preview version before updating its assets.');
const target=path.join(root,'public/pdfjs',version);await mkdir(target,{recursive:true});
await cp(path.join(source,'build/pdf.worker.min.mjs'),path.join(target,'pdf.worker.min.mjs'));
for(const directory of ['cmaps','standard_fonts','iccs'])await cp(path.join(source,directory),path.join(target,directory),{recursive:true});
await mkdir(path.join(target,'wasm'),{recursive:true});
for(const filename of await readdir(path.join(source,'wasm')))if(!filename.toLowerCase().includes('quickjs'))await cp(path.join(source,'wasm',filename),path.join(target,'wasm',filename));
await cp(path.join(source,'LICENSE'),path.join(target,'LICENSE'));
await writeFile(path.join(target,'README.txt'),'PDF preview support assets from Mozilla pdfjs-dist '+version+'.\nSource: https://github.com/mozilla/pdf.js/releases/tag/v'+version+'\nCopied with scripts/copy-pdf-preview-assets.mjs.\nIncludes the module worker, character maps, standard fonts, colour profile, and image decoders with their licences.\nThe scripting sandbox and QuickJS assets are not included.\nThe worker is served as an untransformed public asset from the pinned npm dependency.\n');
console.log('Prepared local PDF preview assets for '+version);
