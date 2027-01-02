export const exclusiveRoot = 'accessExclusiveV2/catalog/';
export const exclusiveId = id => typeof id === 'string' && /^sx-[a-f0-9]{32}$/.test(id);
export const exclusiveRow = row => row?.accessLevel === 'superadmin_only' || exclusiveId(row?.id);

export const ACCESS_V2 = Object.freeze({
  sets: 'accessSetsV2',
  profiles: 'accessProfilesV2',
  codes: 'accessCodesV2',
  grants: 'accessDeviceGrantsV2',
  claims: 'accessActivationClaimsV2',
  prayers: 'protectedPrayers',
  categories: 'protectedCategories',
});
