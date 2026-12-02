export const ADMIN_TAG_SAVE_DEADLINE = 85_000;

export async function withAdminCatalogDeadline(operation, timeout) {
  let timer;
  try {
    return await Promise.race([
      operation(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('catalog-request-timeout'), {
          code: 'deadline-exceeded',
        })), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
