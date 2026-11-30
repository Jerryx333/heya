// Before rolling code back past #533 (docs/deploy.md「回滚」), with the daemon stopped:
// puts every archived request text back into pal.db, so older code that knows no
// pal-archive.db reads it. Usage: PAL_HOME=~/.pal node scripts/unarchive-requests.ts
import { join } from 'node:path';
import { homedir } from 'node:os';
import { Store } from '../src/store/index.ts';
import { unarchiveRequests } from '../src/store/request-archive.ts';

const home = process.env.PAL_HOME || join(homedir(), '.pal');
const store = new Store(join(home, 'pal.db'));
try {
  const { restored, missing } = unarchiveRequests(store.db);
  console.log(`restored ${restored}${missing ? `, ${missing} not found in the archive (left as they are)` : ''}`);
  if (missing) process.exitCode = 1;
} finally { store.close(); }
