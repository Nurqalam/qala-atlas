// CLI alias for checks whose argv contains no secrets.
import {runEvidence} from './district-r1-evidence.mjs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
export {runEvidence} from './district-r1-evidence.mjs';
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 const [label,profile,...input]=process.argv.slice(2);let cwd;const args=[...input];if(args[0]==='--cwd'){args.shift();cwd=args.shift();if(args[0]==='--')args.shift();}
 if(!args.length)throw Error('Usage: node scripts/district-r1-run.mjs LABEL PROFILE SCRIPT [ARGS...]');
 const result=await runEvidence({label,profile,args,cwd});console.log(JSON.stringify(result));process.exitCode=result.exitCode??1;
}
