import { writeAction, errorMessage, fetchModels } from './engine.mjs';
import { setLocale, t } from '../public/i18n.js';

// 每个用户发起的请求使用一个独立 Worker，取消和结束都会销毁它。
self.onmessage = async ({ data }) => {
  const progress = (label, key, args) => self.postMessage({ type: 'progress', label, key, args });
  try {
    if (data.locale) await setLocale(data.locale);
    const signal = AbortSignal.timeout(data.kind === 'models' ? 18_000 : 150_000);
    const result = data.kind === 'models' ? await fetchModels(data.config, signal)
      : await writeAction(data, { signal, progress });
    self.postMessage({ type: 'done', result });
  } catch (error) {
    // SDK 原始错误可能带请求、模型返回文本或鉴权信息，不传出 Worker。
    const failure = errorMessage(error, (key, ...args) => ({ type: 'error', message: t(key, ...args), key, args }));
    if (error.issue) Object.assign(failure, { issue: error.issue, repeated: error.repeated });
    self.postMessage(failure);
  }
};
