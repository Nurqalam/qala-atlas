// Explicit synthetic retained fixture. Never resets an existing test installation.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setupSyntheticAccounts } from './standalone-bootstrap.mjs';
const dataRoot=path.resolve('.selfhost-test-v027');
const artifact=path.join(dataRoot,'LOCAL_TEST_CREDENTIALS.json');
if(!fs.existsSync(path.join(dataRoot,'application.sqlite'))) {
  const email='admin@synthetic.invalid',password=randomBytes(24).toString('base64url');
  const result=await setupSyntheticAccounts({dataRoot,email,password});
  const saved=JSON.parse(fs.readFileSync(artifact,'utf8'));saved.accounts.unshift({email,password,principalId:result.account.principalId});
  fs.writeFileSync(artifact,JSON.stringify(saved,null,2),{mode:0o600});
}
const db=new DatabaseSync(path.join(dataRoot,'application.sqlite'),{readOnly:true});
try {
  if(db.prepare('SELECT mode FROM qala_installation').get()?.mode!=='test')throw new Error('Retained data is not the synthetic test installation');
  const accounts=db.prepare('SELECT login,status,admin FROM auth_accounts').all();
  if(accounts.length!==6||!accounts.some(account=>account.login==='admin@synthetic.invalid'&&account.status==='active'&&account.admin===1)||!fs.existsSync(artifact))throw new Error('Synthetic retained fixture is incomplete; no data has been reset');
  console.log(JSON.stringify({ready:true,synthetic:true,accounts:accounts.length,dataRoot,credentialArtifact:artifact,adminEmail:'admin@synthetic.invalid',interactivePasswordCommand:'npm run start-selfhost-test -- --set-admin-password',secretsPrinted:false}));
} finally {db.close();}
