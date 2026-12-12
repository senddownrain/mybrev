import { getToken, initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { boundedAttestation } from './boundedAttestation';

const appChecks = new WeakMap();

class BoundedReCaptchaEnterpriseProvider extends ReCaptchaEnterpriseProvider {
  constructor(siteKey) {
    super(siteKey);
    // The SDK waits for the Enterprise script. A blocked script must let SDK
    // requests proceed without attestation during the monitoring rollout.
    this.attest = boundedAttestation(() => super.getToken(), {
      onLateToken: () => this.onLateToken?.(),
    });
  }

  getToken() {
    return this.attest();
  }
}

export function initializeClientAppCheck(app, siteKey) {
  const key = siteKey?.trim();
  if (!key) return undefined;

  const provider = new BoundedReCaptchaEnterpriseProvider(key);
  const appCheck = initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
  // Hand a token that arrived after the limit to the SDK and its listeners.
  provider.onLateToken = () => { getToken(appCheck).catch(() => {}); };
  appChecks.set(app, appCheck);
  return appCheck;
}

export async function getClientAppCheckToken(app) {
  const appCheck = appChecks.get(app);
  if (!appCheck) return undefined;
  // Keep the feedback admin request available during monitoring if attestation fails.
  try {
    return (await getToken(appCheck)).token;
  } catch {
    return undefined;
  }
}
