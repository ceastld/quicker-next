import { resolveStepTarget, subprogramSignature } from './model.js';
import { cloudKey } from './sync.js';
import { locale } from './i18n.js';

// 公共子程序的签名只在查看调用步骤时获取。复用当前版本的已打开文档和正文缓存。
// 同步路径保持编辑器焦点及滚动位置，异步路径按条目版本合并并发请求。
export function createSubprogramLoader(state, request) {
  const pending = new WeakMap();
  const signatures = new WeakMap();
  function signature(item, result) {
    if (!result?.content || result.truncated) return null;
    const cached = signatures.get(result);
    if (cached?.content === result.content && cached.locale === locale()) return cached.value;
    const value = subprogramSignature(item, result.content);
    signatures.set(result, { content: result.content, locale: locale(), value });
    return value;
  }
  function loadSubprogram(key, draft = true) {
    const item = state.items.find((entry) => entry.key === key && entry.type === 2);
    if (!item) return null;
    const existing = (draft && state.documents.get(cloudKey(item))) || state.cache.get(key);
    if (existing) return signature(item, existing);
    if (state.offline || !state.user) return null;
    if (pending.has(item)) return pending.get(item);
    const session = state.session;
    const current = () => state.items.includes(item) && state.session === session;
    const run = Promise.resolve().then(() => request(item, current)).then((result) => {
      if (!result || !current()) return null;
      // 连续编辑多个调用的参数时保留主文档。
      if (!state.cache.has(key) && state.cache.size >= 5) {
        const oldest = [...state.cache.keys()].find((key) => key !== state.selected?.key);
        state.cache.delete(oldest);
      }
      state.cache.set(key, result);
      return signature(item, result);
    }).catch(() => null).finally(() => pending.delete(item));
    pending.set(item, run);
    return run;
  }
  // 流程预览只使用已有云端缓存，不发请求，也不读取编辑器中的本地草稿。
  loadSubprogram.cachedSignature = (item) => signature(item, state.cache.get(item.key));
  return loadSubprogram;
}

// 步骤切换时原占位元素会被移除，迟到的请求不能覆盖当前步骤或关闭后的弹窗。
export function subprogramTarget({ step, scope, model, items, loadSubprogram }) {
  if (step.key.toLowerCase() !== 'sys:subprogram') return null;
  const link = resolveStepTarget(step, scope, model, items);
  if (!link) return null;
  if (link.scope) return model.scopes.find((entry) => entry.path === link.scope);
  const sample = items.find((entry) => entry.key === link.key && entry.sample);
  if (sample) return subprogramSignature(sample, sample.content);
  return loadSubprogram?.(link.key) ?? null;
}
