import { makeViewer, resolveStepTarget } from './model.js';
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
    // 同一份正文为参数编辑器提供签名，也为只读预览提供带模块定义的完整流程。
    const model = makeViewer(item, result.content, state.moduleCatalog);
    const scope = model?.scopes?.[0];
    const value = scope ? { name: scope.name || item.title, variables: scope.variables, model } : null;
    signatures.set(result, { content: result.content, locale: locale(), value });
    return value;
  }
  return function loadSubprogram(key, draft = true) {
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
      // 连续展开多个公共子程序时保留正在预览的主文档，返回设计器仍要使用它的原文。
      if (!state.cache.has(key) && state.cache.size >= 5) {
        const oldest = [...state.cache.keys()].find((key) => key !== state.selected?.key);
        state.cache.delete(oldest);
      }
      state.cache.set(key, result);
      return signature(item, result);
    }).catch(() => null).finally(() => pending.delete(item));
    pending.set(item, run);
    return run;
  };
}

// 步骤切换时原占位元素会被移除，迟到的请求不能覆盖当前步骤或关闭后的弹窗。
export function subprogramTarget({ step, scope, model, items, loadSubprogram }) {
  if (step.key.toLowerCase() !== 'sys:subprogram') return null;
  const link = resolveStepTarget(step, scope, model, items);
  if (!link) return null;
  if (link.scope) return model.scopes.find((entry) => entry.path === link.scope);
  const sample = items.find((entry) => entry.key === link.key && entry.sample);
  if (sample) return makeViewer(sample, sample.content)?.scopes?.[0] ?? null;
  return loadSubprogram?.(link.key) ?? null;
}
