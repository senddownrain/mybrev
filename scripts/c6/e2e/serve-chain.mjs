// Serves the synthetic chain on loopback for readers outside Node (Flutter VM).
//   node scripts/c6/e2e/serve-chain.mjs <command> [args...]
// The command gets C6_PORT_BASE (content origin) and C6_PORT_CONTROL:
// GET <control>/deploy/<head 1..3>, /fault/<corrupt|missing> (the object that
// is new in N+1) and /log (JSON list of requested paths).

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { ROOT, deployTree, runSyntheticChain } from './chain.mjs';
import { startHostingPort } from './hosting-port.mjs';

const { releases } = runSyntheticChain();
const host = await startHostingPort(deployTree(releases, 0));
const added = Object.keys(releases[1].files).find((p) => p.startsWith(ROOT + 'objects/') && !releases[0].files[p]);
const control = createServer((req, res) => {
  const [, action, value] = req.url.split('/');
  let body = 'ok';
  if (action === 'deploy' && releases[value - 1]) host.deploy(deployTree(releases, value - 1));
  else if (action === 'fault' && ['corrupt', 'missing'].includes(value)) host.fault(added, value);
  else if (action === 'log') body = JSON.stringify(host.log);
  else res.statusCode = 400;
  res.end(body);
});
await new Promise((resolve) => control.listen(0, '127.0.0.1', resolve));
const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: 'inherit', env: { ...process.env,
  C6_PORT_BASE: host.base, C6_PORT_CONTROL: `http://127.0.0.1:${control.address().port}` } });
child.on('exit', (code) => process.exit(code ?? 1));
