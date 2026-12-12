import { field, flattenSteps, displayPath, stepBranches } from './model.js';
import { list } from './studio-model.js';
import { t } from './i18n.js';

// 锚定原列表和相邻步骤。预览时不创建空分支，提交时才允许变更原始动作。
export function captureInsertion(scope, selected, before, target) {
  if (!scope) return null;
  const entries = flattenSteps(scope.steps);
  const owners = [{ data: scope.data, path: '' }, ...entries];
  for (const owner of owners) {
    if (target && target.parent !== owner.data) continue;
    const keys = owner.path ? stepBranches(owner).map(([key]) => key) : ['steps'];
    for (const key of keys) {
      if (target && target.key !== key) continue;
      const items = field(owner.data, key);
      if (items != null && !Array.isArray(items)) continue;
      const size = items?.length ?? 0;
      let index;
      if (target) index = target.index;
      else if (selected) {
        const at = items?.indexOf(selected) ?? -1;
        if (at < 0) continue;
        index = at + (before ? 0 : 1);
      } else index = size;
      if (!Number.isSafeInteger(index) || index < 0 || index > size) return null;
      const address = Object.freeze({ path: owner.path, branch: key, index });
      return { address, parent: owner.data, items, size, left: items?.[index - 1], right: items?.[index] };
    }
  }
  return null;
}

export function insertionCurrent(scope, point) {
  if (!scope?.data || !point?.address) return false;
  const { parent, items, size, left, right, address: { path, branch, index } } = point;
  if (!parent || typeof path !== 'string' || !Number.isSafeInteger(size)
      || !Number.isSafeInteger(index) || index < 0 || index > size
      || !['steps', 'ifSteps', 'elseSteps'].includes(branch)) return false;
  const current = field(parent, branch);
  if (items !== current || size !== (current?.length ?? 0)
    || left !== current?.[index - 1] || right !== current?.[index]) return false;
  if (!path) return parent === scope.data && branch === 'steps';
  // 视图重建前也要拒绝已经从原始树脱离的分支。
  let data = scope.data;
  let key = 'steps';
  for (const segment of path.split('.')) {
    const number = Number(segment.replace(/·否则$/, ''));
    data = field(data, key)?.[number - 1];
    if (!data) return false;
    key = segment.endsWith('·否则') ? 'elseSteps' : 'ifSteps';
  }
  if (data !== parent) return false;
  const owner = flattenSteps(scope.steps).find((entry) => entry.path === path && entry.data === parent);
  return !!owner && stepBranches(owner).some(([key]) => key === branch);
}

export function insertAt(scope, point, steps) {
  if (!insertionCurrent(scope, point)) throw new Error(t('文档、作用域或选中步骤已变化，请重新生成。'));
  list(point.parent, point.address.branch).splice(point.address.index, 0, ...steps);
}

export function insertionLabel(name, { path, branch, index }) {
  const owner = !path ? name : branch === 'elseSteps'
    ? t('步骤 {0} 的否则分支', displayPath(path)) : t('步骤 {0} 的子步骤', displayPath(path));
  return t('在「{0}」第 {1} 位插入', owner, index + 1);
}
