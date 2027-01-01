/** Counts documents returned to the SDK, including the minimum charge for an empty query. */
export function meterReads(db) {
  let reads = 0;
  const counted = (result) => {
    if (Array.isArray(result)) reads += result.length;
    else reads += result.docs ? Math.max(result.size, 1) : 1;
    return result;
  };
  const run = db.runTransaction.bind(db);
  db.runTransaction = (work, options) => run((tx) => work(new Proxy(tx, {
    get(target, name) {
      const value = Reflect.get(target, name);
      if (typeof value !== 'function') return value;
      return name === 'get' || name === 'getAll' ? async (...args) => counted(await value.apply(target, args)) : value.bind(target);
    },
  })), options);
  const doc = db.doc.bind(db);
  db.doc = (path) => {
    const ref = doc(path);
    const get = ref.get.bind(ref);
    ref.get = async () => counted(await get());
    return ref;
  };
  return { take() { const value = reads; reads = 0; return value; } };
}
