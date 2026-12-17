// 首页和侧栏共用一个会话。只发布渲染需要的字段，模型配置和密钥留在会话控制器中。
const initial = { turns: [], home: true };
let view = initial;
const listeners = new Set();

export const chatView = {
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  snapshot: () => view,
  server: () => initial,
  update(fields) {
    view = { ...view, ...fields };
    for (const listener of listeners) listener();
  },
};
