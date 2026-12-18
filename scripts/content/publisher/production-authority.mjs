import { readFileSync } from 'node:fs';
import { GoogleAuth } from 'google-auth-library';
import { digest, requireCondition as check, same } from './canonical.mjs';

const project = 'ibreviaryby';
const iam = 'https://iam.googleapis.com/v1/';
const crm = 'https://cloudresourcemanager.googleapis.com/v3/';
const repo = 'senddownrain/mybrev';
const workflow = repo + '/.github/workflows/deploy-firebase-hosting.yml@refs/heads/main';
const subject = 'repo:' + repo + ':environment:production';
const pool = 'projects/344097781816/locations/global/workloadIdentityPools/prod-release';
export const provider = pool + '/providers/github';
export const principal = role => 'prod-' + role + '@ibreviaryby.iam.gserviceaccount.com';
const writer = principal('publisher');

export function credentials(role) {
  const keyFilename = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  const config = JSON.parse(readFileSync(keyFilename));
  const audience = '//iam.googleapis.com/' + (role === 'publisher' ? provider : provider.replace('prod-release/', 'prod-plan/'));
  check(config.type === 'external_account' && config.audience === audience
    && config.service_account_impersonation_url === 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'
      + principal(role) + ':generateAccessToken', 'Unexpected federated identity');
  return new GoogleAuth({ keyFilename, scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
}

// Private pool, exact GitHub subject and claims. Do not accept extra providers,
// broad project impersonation, legacy keys or an alternative Hosting writer.
export const condition = [
  "assertion.repository_id == '596520022'", "assertion.repository_owner_id == '8506065'",
  "assertion.ref == 'refs/heads/main'", "assertion.event_name == 'workflow_dispatch'", "assertion.actor_id == '8506065'",
  "assertion.workflow_ref == '" + workflow + "'", "assertion.run_attempt == '1'",
  "assertion.sub == '" + subject + "'",
].join(' && ');

export function isolation({ providers, keys, bindings, roles, account, content }) {
  const [github] = providers.providers ?? [];
  check(!providers.nextPageToken && providers.providers?.length === 1 && github.name === provider
    && github.state === 'ACTIVE' && !github.disabled && github.oidc?.issuerUri === 'https://token.actions.githubusercontent.com'
    && github.attributeMapping?.['google.subject'] === 'assertion.sub'
    && github.attributeCondition === condition, 'Unsafe production WIF trust');
  check(!keys.keys?.length && same(account.bindings, [{
    role: 'roles/iam.workloadIdentityUser', members: ['principal://iam.googleapis.com/' + pool + '/subject/' + subject],
  }]), 'Publisher has keys or another impersonation route');
  const required = new Set(['firebasehosting.sites.update']);
  if (content) required.add('datastore.entities.update');
  const sensitive = new Set([...required, 'iam.serviceAccounts.getAccessToken', 'iam.serviceAccounts.signBlob',
    'iam.serviceAccounts.signJwt', 'iam.serviceAccounts.actAs', 'iam.serviceAccountKeys.create']);
  for (const { role, members } of bindings) {
    const permissions = roles[role];
    check(Array.isArray(permissions), 'Unresolved IAM role');
    if (!permissions.some(permission => sensitive.has(permission))) continue;
    check(same(members, ['serviceAccount:' + writer]), 'Another privileged IAM binding exists');
    for (const permission of permissions) required.delete(permission);
  }
  check(!required.size, 'Missing exclusive publisher grant');
  return digest({ providers, keys, bindings, roles, account, content });
}

export async function inspectAuthority(auth, content) {
  async function get(url, data) {
    return (await auth.request({ url, ...(data && { method: 'POST', data }), timeout: 15000 })).data;
  }
  const sa = iam + 'projects/' + project + '/serviceAccounts/' + writer;
  const policy = { options: { requestedPolicyVersion: 3 } };
  const [account, keys, providers] = await Promise.all([
    get(sa + ':getIamPolicy', policy), get(sa + '/keys?keyTypes=USER_MANAGED'), get(iam + pool + '/providers'),
  ]);
  let resource = 'projects/' + project;
  const bindings = [];
  while (resource) {
    const metadata = await get(crm + resource);
    const grant = await get(crm + metadata.name + ':getIamPolicy', policy);
    bindings.push(...(grant.bindings ?? []));
    resource = metadata.parent;
  }
  const roles = {};
  await Promise.all([...new Set(bindings.map(b => b.role))].map(async role => {
    roles[role] = (await get(iam + role)).includedPermissions;
  }));
  return isolation({ providers, keys, bindings, roles, account, content });
}
