import { flushSync } from 'react-dom';
import { useSyncExternalStore } from 'react';

// 只把预览需要的字段交给 React。账号、待提交票据与重试参数始终留在各自控制器中。
function createView() {
  const initial = {};
  let snapshot = initial;
  const listeners = new Set();
  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  function update(fields) {
    snapshot = fields ? { ...snapshot, ...fields } : initial;
    // 现有发布流程在更新后立刻恢复焦点、检查表单有效性。
    flushSync(() => { for (const listener of listeners) listener(); });
  }
  return {
    update,
    useView: () => useSyncExternalStore(subscribe, () => snapshot, () => initial),
  };
}

export const releaseView = createView();
export const manifestView = createView();
