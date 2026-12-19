import { readFileSync } from 'node:fs';
import { GoogleAuth } from 'google-auth-library';
import { digest, requireCondition as check, same, sha256 } from './canonical.mjs';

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
  check(!keys.nextPageToken && (!Object.hasOwn(keys, 'keys') || (Array.isArray(keys.keys) && !keys.keys.length))
    && same(account.bindings, [{
    role: 'roles/iam.workloadIdentityUser', members: ['principal://iam.googleapis.com/' + pool + '/subject/' + expected],
  }]), 'Production identity has keys or another impersonation route');
}

// Compare the Google-managed agent AND its service role. Default Compute,
// App Engine and application runtime identities are not control-plane agents.
const serviceAgents = new Map([
  ['roles/cloudbuild.serviceAgent', 'service-344097781816@gcp-sa-cloudbuild.iam.gserviceaccount.com'],
  ['roles/cloudfunctions.standardServiceAgent', 'service-344097781816@gcf-admin-robot.iam.gserviceaccount.com'],
  ['roles/compute.instanceGroupManagerServiceAgent', '344097781816@cloudservices.gserviceaccount.com'],
  ['roles/editor', '344097781816@cloudservices.gserviceaccount.com'], // Google APIs service agent
  ['roles/compute.serviceAgent', 'service-344097781816@compute-system.iam.gserviceaccount.com'],
  ['roles/firebasemods.serviceAgent', 'service-344097781816@gcp-sa-firebasemods.iam.gserviceaccount.com'],
  ['roles/notebooks.serviceAgent', 'service-344097781816@gcp-sa-notebooks.iam.gserviceaccount.com'],
  ['roles/run.serviceAgent', 'service-344097781816@serverless-robot-prod.iam.gserviceaccount.com'],
  ['roles/firebase.managementServiceAgent', 'service-344097781816@gcp-sa-firebase.iam.gserviceaccount.com'],
]);
// Fingerprints of the reviewed human project administrators keep personal
// addresses out of the public repository. Never trust groups or runtime SAs here.
const humanAdmins = new Map([
  ['77483b8dac0260d2b276e6b4f77bf1d4512556b74c93daa8a3198fe565120645', 'roles/editor'],
  ['cb3bd32d66d2294af3bd20fee8fda56526373ab0d90b35d8e7dfab386f6b9b81', 'roles/owner'],
  ['9ace5300395f3f8f64897e546cbadc1c893bd9dcedd418127a16b69e60b019b4', 'roles/owner'],
  ['72d3197b2bc778916a9c54e50cf1c19654cd0d7a4b9e11a4bef55be6cbfb601b', 'roles/owner'],
  ['e399c66ff5b82d95b82a5c0d0a07dfcba591a77d8aa01c13485f6f314e212175', 'roles/owner'],
]);

const hostingUpdate = 'firebasehosting.sites.update';
const webRead = new Set([
  'firebase.clients.get', 'firebase.clients.list', 'firebase.projects.get',
  'firebasehosting.sites.get', 'firebasehosting.sites.list', 'resourcemanager.projects.list',
  'resourcemanager.projects.get', 'resourcemanager.projects.getIamPolicy', 'iam.roles.get',
  'iam.serviceAccountKeys.list', 'iam.serviceAccounts.getIamPolicy', 'iam.workloadIdentityPoolProviders.list',
  'iam.denypolicies.get', 'iam.denypolicies.list', 'iam.serviceAccounts.listEffectiveTags',
]);
const impersonation = new Set([
  'iam.serviceAccounts.getAccessToken', 'iam.serviceAccounts.getOpenIdToken', 'iam.serviceAccounts.actAs',
  'iam.serviceAccounts.signBlob', 'iam.serviceAccounts.signJwt', 'iam.serviceAccounts.implicitDelegation',
  'iam.serviceAccountKeys.create', 'iam.serviceAccountKeys.upload', 'iam.serviceAccounts.setIamPolicy',
]);
const changeTrust = new Set([
  'iam.roles.update', 'resourcemanager.projects.setIamPolicy', 'resourcemanager.folders.setIamPolicy',
  'resourcemanager.organizations.setIamPolicy', 'iam.workloadIdentityPoolProviders.create',
  'iam.workloadIdentityPoolProviders.update', 'iam.workloadIdentityPools.update',
]);
const releaseMutations = new Set([
  hostingUpdate, 'firebasehosting.sites.create', 'firebasehosting.sites.delete',
  'datastore.entities.create', 'datastore.entities.update', 'datastore.entities.delete',
  'storage.objects.create', 'storage.objects.delete', 'storage.objects.update', 'storage.objects.setIamPolicy',
  'storage.buckets.update', 'storage.buckets.setIamPolicy', 'storage.buckets.delete',
  'cloudbuild.builds.create', 'secretmanager.versions.access',
]);

async function checkInheritedGrant(member, role, permissions, troubleshoot, verified) {
  const trusted = (member.startsWith('user:') && humanAdmins.get(sha256(member)) === role)
    || (serviceAgents.has(role) && member === 'serviceAccount:' + serviceAgents.get(role))
    || (role === 'roles/firebase.managementServiceAgent'
      && member === 'serviceAccount:firebase-service-account@firebase-sa-management.iam.gserviceaccount.com');
  if (trusted) return;
  // A resource-specific deny can protect these two identities without
  // changing a legacy runtime's project role. Never infer a deny from
  // the role name, a permission error, or absence of a local binding.
  check(member.startsWith('serviceAccount:') && !permissions.some(p => changeTrust.has(p)) && troubleshoot,
    'Untrusted inherited production identity grant: ' + role);
  for (const permission of permissions.filter(p => impersonation.has(p))) {
    for (const target of [principal('reader'), writer]) {
      const tuple = { principal: member.slice('serviceAccount:'.length), permission,
        fullResourceName: '//iam.googleapis.com/projects/' + project + '/serviceAccounts/' + target };
      const key = digest(tuple);
      if (verified.has(key)) continue;
      const result = await troubleshoot(tuple);
      check(result.overallAccessState === 'CANNOT_ACCESS'
        && result.denyPolicyExplanation?.denyAccessState === 'DENY_ACCESS_STATE_DENIED'
        && Object.entries(tuple).every(([k, v]) => result.accessTuple?.[k] === v),
      'Inherited service account permission is not explicitly denied: ' + role + ' / ' + permission);
      verified.add(key);
    }
  }
}

async function webAuthority(bindings, roles, troubleshoot) {
  const reader = 'serviceAccount:' + principal('reader'), publisher = 'serviceAccount:' + writer;
  const evidence = [];
  const verified = new Set();
  let canPublish = false;
  for (const { role, members, condition: restriction } of bindings) {
    const permissions = roles[role];
    check(Array.isArray(permissions), 'Unresolved IAM role');
    for (const member of members) {
      if (member === reader || member === publisher) {
        check(permissions.every(p => webRead.has(p) || (p === hostingUpdate && member === publisher)),
          'Web release identity has excess project permissions');
        if (member === publisher && !restriction && permissions.includes(hostingUpdate)) canPublish = true;
      } else if (permissions.some(p => impersonation.has(p) || changeTrust.has(p))) {
        await checkInheritedGrant(member, role, permissions, troubleshoot, verified);
      } else if (member === 'allUsers' || member === 'allAuthenticatedUsers' || member.startsWith('group:')
        || member.startsWith('domain:') || member.startsWith('principalSet:') || member.startsWith('principal:')) {
        // A broad grant can cover the pre-approval identity directly. Group
        // membership and arbitrary CEL conditions are not guessed by the CI.
        check(!permissions.some(p => releaseMutations.has(p)), 'Unresolved shared or federated release grant');
        continue;
      } else continue;
      evidence.push(digest({ role, member, restriction: restriction ?? null, permissions: [...permissions].sort() }));
    }
  }
  check(canPublish, 'Missing Web publisher Hosting update grant');
  return evidence.sort();
}

export function checkProductionEnvironment(environment, policies) {
  const rules = environment.protection_rules ?? [];
  const review = rules.find(r => r.type === 'required_reviewers');
  check(environment.id === 24742952230 && environment.name === 'production' && environment.can_admins_bypass === false
    && same(rules.map(r => r.type).sort(), ['branch_policy', 'required_reviewers'])
    && review.prevent_self_review === false && same(review.reviewers.map(r => [r.type, r.reviewer.id])
      .sort((a, b) => a[1] - b[1]), [['User', 8506065], ['User', 65718268]])
    && environment.deployment_branch_policy?.custom_branch_policies === true
    && environment.deployment_branch_policy.protected_branches === false
    && policies.total_count === 1 && same(policies.branch_policies.map(p => [p.type, p.name]), [['branch', 'main']]),
  'Unexpected GitHub production approval policy');
}

export async function isolation({ providers, keys, bindings, roles, account, content }, troubleshoot) {
  const [github] = providers.workloadIdentityPoolProviders ?? [];
  check(!providers.nextPageToken && providers.workloadIdentityPoolProviders?.length === 1 && github.name === provider
    && github.state === 'ACTIVE' && !github.disabled
    && same(github.oidc, { issuerUri: 'https://token.actions.githubusercontent.com' })
    && same(github.attributeMapping, { 'google.subject': subjectMapping })
    && github.attributeCondition === condition, 'Unsafe production WIF trust');
  checkIdentity({ keys, account }, 'publisher');
  check(typeof content === 'boolean', 'Missing release authority scope');
  if (!content) return digest({ scope: 'web', provider: github.name, condition, subjectMapping,
    grants: await webAuthority(bindings, roles, troubleshoot) });
  const required = new Set([hostingUpdate, 'datastore.entities.update', 'datastore.entities.create']);
  const sensitive = new Set([...required, 'iam.serviceAccounts.getAccessToken', 'iam.serviceAccounts.signBlob',
    'iam.serviceAccounts.signJwt', 'iam.serviceAccounts.actAs', 'iam.serviceAccountKeys.create',
    'datastore.entities.delete']);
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
  // Both endpoints are public for this public repository. Never send a Google
  // access token to GitHub. Fail closed if policy metadata is unavailable.
  async function github(path) {
    const response = await fetch('https://api.github.com/repos/' + repo + '/environments/production' + path,
      { redirect: 'error', signal: AbortSignal.timeout(15000) });
    check(response.ok, 'GitHub production environment metadata unavailable');
    return response.json();
  }
  checkProductionEnvironment(...await Promise.all([github(''), github('/deployment-branch-policies')]));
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
    check(Array.isArray(grant.bindings), 'Missing IAM policy bindings');
    bindings.push(...grant.bindings);
    resource = metadata.parent;
  }
  const roles = {};
  await Promise.all([...new Set(bindings.map(b => b.role))].map(async role => {
    roles[role] = (await get(iam + role)).includedPermissions?.sort();
  }));
  return isolation({ providers, keys, bindings, roles, account, content }, accessTuple =>
    get('https://policytroubleshooter.googleapis.com/v3/iam:troubleshoot', { accessTuple }));
}

export async function checkHostingAccess(auth, role) {
  const permissions = ['firebasehosting.sites.get', hostingUpdate];
  const { data } = await auth.request({ url: crm + 'projects/' + project + ':testIamPermissions',
    method: 'POST', data: { permissions }, timeout: 15000 });
  check(['reader', 'publisher'].includes(role) && Array.isArray(data.permissions)
    && same([...data.permissions].sort(), role === 'publisher' ? permissions : [permissions[0]]),
  'Unexpected effective Hosting permissions for ' + role);
}
