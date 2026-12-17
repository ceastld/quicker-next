import { t } from './i18n.js';
import { slotId } from './model.js';
import { editPageSlots, put } from './studio-model.js';

export const pageLimit = 10000;

// 跟服务端预览使用相同的空位规则。尾部空行和 ID 大小写不构成布局修改。
export function pageLayoutKey(model) {
  const slots = model.slots.map(slotId);
  while (slots.length && !slots.at(-1)) slots.pop();
  return JSON.stringify([model.positioned, slots]);
}

export function occupiedPositions(slots, start = 0, end = slots.length - 1) {
  const positions = [];
  const last = Math.min(Math.max(start, end), slots.length - 1, pageLimit - 1);
  for (let i = Math.max(0, Math.min(start, end)); i <= last; i++) {
    if (slotId(slots[i])) positions.push(i);
  }
  return positions;
}

// 用位置区分同一动作的多处引用。跟随排列的 slots 已由查看器按显示顺序过滤。
export function applyPageEdit(model, target, operation) {
  if (!operation.compact && !operation.remove) return editPageSlots(model, target, operation);
  if (model.alias) throw new Error(t('请转到被引用的动作页进行编辑。'));
  const { slots } = model;
  const valid = (i) => Number.isInteger(i) && i >= 0 && i < pageLimit;
  if (!valid(target)) throw new Error(t('无效的位置。'));
  if (operation.compact) {
    if (!model.positioned) return target;
    if (slots.findLastIndex(slotId) >= pageLimit) throw new Error(t('已达到网页编辑上限。'));
    const positions = occupiedPositions(slots);
    if (positions.every((value, i) => i === value)) return target;
    const next = positions.map((i) => slots[i]);
    const index = positions.indexOf(target);
    // 只移动有内容的位置，不缩短固定页的原始记录数组。
    put(model.root, 'actionRecords', next.concat(Array(slots.length - next.length).fill(null)));
    return index < 0 ? next.length : index;
  }
  const indices = new Set(operation.remove);
  if (!indices.size) return target;
  if (![...indices].every((i) => valid(i) && slotId(slots[i]))) throw new Error(t('无效的位置。'));
  const next = model.positioned
    ? slots.map((value, i) => indices.has(i) ? null : value)
    : slots.filter((_, i) => !indices.has(i));
  put(model.root, 'actionRecords', next);
  return model.positioned ? target : Math.min(target, Math.max(0, next.length - 1));
}
