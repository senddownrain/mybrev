// Serves the G1 coverage chain (#367, run it from a checkout that has it) on
// loopback for readers outside Node (Flutter VM).
//   node scripts/c6/e2e/serve-chain.mjs <command> [args...]
// The command gets C6_PORT_BASE (content origin) and C6_PORT_CONTROL:
// GET <control>/deploy/<head 1..3>, /fault/<corrupt|missing> (the object that
// is new in N+1) and /log (JSON list of requested paths).

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { ROOT, canonicalApi, coverageTree } from './chain.mjs';
import { startHostingPort } from './hosting-port.mjs';

const objectsOf = (tree) => {
  const pointer = canonicalApi.parseCanonical(tree[ROOT + 'current.json']);
  const manifest = canonicalApi.parseCanonical(tree[`${ROOT}releases/${pointer.releaseSeq}-${pointer.manifest.sha256}.json`]);
  return Object.values(manifest.collections).flatMap(({ objects }) => objects.map(({ sha256 }) => `${ROOT}objects/${sha256}.json`));
};
const host = await startHostingPort(coverageTree(1));
const known = new Set(objectsOf(coverageTree(1)));
const added = objectsOf(coverageTree(2)).find((path) => !known.has(path));
const control = createServer((req, res) => {
  const [, action, value] = req.url.split('/');
  let body = 'ok';
  if (action === 'deploy' && ['1', '2', '3'].includes(value)) host.deploy(coverageTree(value));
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
