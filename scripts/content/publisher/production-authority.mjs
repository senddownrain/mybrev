import { readFileSync } from 'node:fs';
import { GoogleAuth } from 'google-auth-library';
import { digest, requireCondition as check, same } from './canonical.mjs';

const project = 'ibreviaryby';
const iam = 'https://iam.googleapis.com/v1/';
const crm = 'https://cloudresourcemanager.googleapis.com/v3/';
const repo = 'senddownrain/mybrev';
const workflow = repo + '/.github/workflows/deploy-firebase-hosting.yml@refs/heads/main';
const signing = repo + '/.github/workflows/production-mobile.yml@refs/heads/main';
const subject = 'repo:' + repo + ':environment:production';
const branch = 'repo:' + repo + ':ref:refs/heads/main';
const pool = 'projects/344097781816/locations/global/workloadIdentityPools/prod-release';
export const provider = pool + '/providers/github';
export const principal = role => 'prod-' + role + '@ibreviaryby.iam.gserviceaccount.com';
const writer = principal('publisher');

export function credentials(role) {
  const keyFilename = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  const config = JSON.parse(readFileSync(keyFilename));
  const audience = '//iam.googleapis.com/' + provider;
  check(config.type === 'external_account' && config.audience === audience
    && config.service_account_impersonation_url === 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'
      + principal(role) + ':generateAccessToken', 'Unexpected federated identity');
  return new GoogleAuth({ keyFilename, scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
}

// Both pre-approval jobs have the same default GitHub subject. Only the pinned
// reusable workflow gets the direct signing identity (no builder SA or key).
const signer = "('job_workflow_ref' in assertion && assertion.job_workflow_ref == '" + signing + "')";
export const subjectMapping = signer + " ? 'mobile-sign' : assertion.sub";
export const condition = [
  "assertion.repository_id == '596520022'", "assertion.repository_owner_id == '8506065'",
  "assertion.ref == 'refs/heads/main'", "assertion.event_name == 'workflow_dispatch'", "assertion.actor_id in ['8506065', '65718268']",
  "assertion.workflow_ref == '" + workflow + "'", "assertion.run_attempt == '1'",
  "assertion.runner_environment == 'github-hosted'",
  "(assertion.sub == '" + subject + "' || assertion.sub == '" + branch + "')",
  "(!('job_workflow_ref' in assertion) || assertion.job_workflow_ref == '" + workflow + "' || "
    + "(" + signer + " && assertion.sub == '" + branch + "'))",
].join(' && ');

export function checkBucket(bucket, expected) {
  const iamConfig = bucket.iamConfiguration;
  check(bucket.name === expected && String(bucket.projectNumber) === '344097781816'
    && iamConfig?.uniformBucketLevelAccess?.enabled === true && iamConfig.publicAccessPrevention === 'enforced'
    && Number(bucket.retentionPolicy?.retentionPeriod) >= 86400, 'Release storage must be private and retained');
}

export function checkIdentity({ keys, account }, role) {
  const expected = role === 'publisher' ? subject : branch;
  check(!keys.keys?.length && same(account.bindings, [{
    role: 'roles/iam.workloadIdentityUser', members: ['principal://iam.googleapis.com/' + pool + '/subject/' + expected],
  }]), 'Production identity has keys or another impersonation route');
}

export function isolation({ providers, keys, bindings, roles, account, content }) {
  const [github] = providers.workloadIdentityPoolProviders ?? [];
  check(!providers.nextPageToken && providers.workloadIdentityPoolProviders?.length === 1 && github.name === provider
    && github.state === 'ACTIVE' && !github.disabled && github.oidc?.issuerUri === 'https://token.actions.githubusercontent.com'
    && github.attributeMapping?.['google.subject'] === subjectMapping
    && github.attributeCondition === condition, 'Unsafe production WIF trust');
  checkIdentity({ keys, account }, 'publisher');
  const required = new Set(['firebasehosting.sites.update']);
  if (content) {
    required.add('datastore.entities.update');
    required.add('datastore.entities.create');
  }
  const sensitive = new Set([...required, 'iam.serviceAccounts.getAccessToken', 'iam.serviceAccounts.signBlob',
    'iam.serviceAccounts.signJwt', 'iam.serviceAccounts.actAs', 'iam.serviceAccountKeys.create',
    ...(content ? ['datastore.entities.delete'] : [])]);
  for (const { role, members, condition: restriction } of bindings) {
    const permissions = roles[role];
    check(Array.isArray(permissions), 'Unresolved IAM role');
    if (!permissions.some(permission => sensitive.has(permission))) continue;
    check(same(members, ['serviceAccount:' + writer]), 'Another privileged IAM binding exists');
    if (!restriction) for (const permission of permissions) required.delete(permission);
  }
  check(!required.size, 'Missing exclusive publisher grant');
  // IAM does not guarantee response array order across requests.
  return digest({ providers, keys, bindings: bindings.map(b => ({ ...b, members: [...b.members].sort() }))
    .map(b => digest(b)).sort(), roles, account, content });
}

export async function inspectAuthority(auth, content) {
  async function get(url, data) {
    return (await auth.request({ url, ...(data && { method: 'POST', data }), timeout: 15000 })).data;
  }
  const policy = { options: { requestedPolicyVersion: 3 } };
  async function identity(role) {
    const sa = iam + 'projects/' + project + '/serviceAccounts/' + principal(role);
    const [account, keys] = await Promise.all([
      get(sa + ':getIamPolicy', policy), get(sa + '/keys?keyTypes=USER_MANAGED'),
    ]);
    return { account, keys };
  }
  const bucket = process.env.PROD_BUCKET;
  check(/^[a-z0-9-]{3,63}$/u.test(bucket ?? ''), 'Missing release bucket');
  const [{ account, keys }, reader, providers, storage] = await Promise.all([
    identity('publisher'), identity('reader'), get(iam + pool + '/providers'),
    get('https://storage.googleapis.com/storage/v1/b/' + bucket),
  ]);
  checkBucket(storage, bucket);
  checkIdentity(reader, 'reader');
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
    roles[role] = (await get(iam + role)).includedPermissions?.sort();
  }));
  return isolation({ providers, keys, bindings, roles, account, content });
}
