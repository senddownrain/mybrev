import { canonical, isId, isSha, issue, positive } from './profile.mjs';

export function checkRevisions(plans, history, mode) {
  if (!Array.isArray(history) || !['normal', 'restore', 'rollback'].includes(mode)) {
    return [issue('REVISION_HISTORY', '/plans')];
  }

  const byId = new Map();
  for (const entry of history) {
    if (!isId(entry?.planId) || !positive(entry.revision) || !isSha(entry.planSha256)) {
      return [issue('REVISION_HISTORY', '/plans')];
    }
    const revisions = byId.get(entry.planId) ?? new Map();
    const previous = revisions.get(entry.revision);
    if (previous !== undefined && previous !== entry.planSha256) {
      return [issue('REVISION_HISTORY', '/plans', { planId: entry.planId })];
    }
    revisions.set(entry.revision, entry.planSha256);
    byId.set(entry.planId, revisions);
  }

  const issues = [];
  plans.forEach(({ planId, revision, planSha256 }, index) => {
    const revisions = byId.get(planId);
    let maximum = 0;
    for (const used of revisions?.keys() ?? []) maximum = Math.max(maximum, used);
    const exact = revisions?.get(revision) === planSha256;
    const valid = mode === 'normal' ? revision > maximum || (revision === maximum && exact) : exact;
    if (!valid) issues.push(issue('REVISION_REUSE', '/plans/' + index + '/revision', { planId }, { maximum }));
  });
  return issues;
}

export function diffCatalogs(previous, current) {
  const before = new Map((previous?.plans ?? []).map((plan, index) => [plan.id, { plan, index }]));
  const after = new Set(current.plans.map(({ id }) => id));
  const plans = current.plans.map((plan, index) => {
    const old = before.get(plan.id);
    return {
      planId: plan.id,
      status: old ? 'retained' : 'added',
      moved: old !== undefined && old.index !== index,
      revisionChanged: old !== undefined && old.plan.revision !== plan.revision,
      metadataChanged: old !== undefined && ['kind', 'title', 'description'].some((key) => old.plan[key] !== plan[key]),
      days: diffDays(old?.plan.days ?? [], plan.days),
    };
  });
  for (const [planId, { plan }] of before) {
    if (!after.has(planId)) plans.push({
      planId, status: 'removed', moved: false, revisionChanged: false, metadataChanged: false,
      days: diffDays(plan.days, []),
    });
  }
  return {
    recommendationsChanged: canonical(previous?.recommendations ?? []) !== canonical(current.recommendations ?? []),
    plans,
  };
}

function diffDays(previous, current) {
  const before = new Map(previous.map((day, index) => [day.id, { day, index }]));
  const after = new Set(current.map(({ id }) => id));
  const changes = [];
  current.forEach((day, index) => {
    const old = before.get(day.id);
    if (!old) changes.push({ dayId: day.id, status: 'added', to: index });
    else {
      const contentChanged = canonical(old.day) !== canonical(day);
      if (old.index !== index || contentChanged) {
        changes.push({ dayId: day.id, status: 'retained', from: old.index, to: index, contentChanged });
      }
    }
  });
  previous.forEach((day, index) => {
    if (!after.has(day.id)) changes.push({ dayId: day.id, status: 'removed', from: index });
  });
  return changes;
}
