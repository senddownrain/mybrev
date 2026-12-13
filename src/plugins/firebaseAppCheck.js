import { getToken, initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';

const appChecks = new WeakMap();

class BoundedReCaptchaEnterpriseProvider extends ReCaptchaEnterpriseProvider {
  async getToken() {
    // The SDK waits for the Enterprise script. A blocked script must let SDK
    // requests proceed without attestation during the monitoring rollout.
    let timer;
    try {
      return await Promise.race([
        super.getToken(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('App Check attestation timed out')), 8000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}

// The public V1 route uses Hosting. The Firebase SDK can still request
// attestation when an authenticated or editor surface uses Firebase.
class OnDemandReCaptchaEnterpriseProvider extends BoundedReCaptchaEnterpriseProvider {
  initialize(app) {
    this.start = () => super.initialize(app);
  }

  getToken() {
    this.start?.();
    this.start = undefined;
    return super.getToken();
  }
}

export function initializeClientAppCheck(app, siteKey, { onDemand = false } = {}) {
  const key = siteKey?.trim();
  if (!key) return undefined;

  const Provider = onDemand ? OnDemandReCaptchaEnterpriseProvider : BoundedReCaptchaEnterpriseProvider;
  const appCheck = initializeAppCheck(app, {
    provider: new Provider(key),
    isTokenAutoRefreshEnabled: !onDemand,
  });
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
