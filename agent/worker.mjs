import { chat, routeAction, writeAction, errorMessage, fetchModels, AgentProblem } from './engine.mjs';
import { setLocale, t } from '../public/i18n.js';

// 每个用户发起的请求使用一个独立 Worker，取消和结束都会销毁它。
self.onmessage = async ({ data }) => {
  const activity = (event) => self.postMessage({ type: 'activity', event });
  try {
    if (!['models', 'route', 'chat', 'write'].includes(data?.kind)) throw new AgentProblem('不支持的助手请求。');
    if (data.locale) await setLocale(data.locale);
    const signal = AbortSignal.timeout(['models', 'route'].includes(data.kind) ? 18_000 : 150_000);
    let result;
    if (data.kind === 'models') result = await fetchModels(data.config, signal);
    else if (data.kind === 'route') result = await routeAction(data, { signal });
    else if (data.kind === 'chat') result = await chat(data, { signal, activity });
    else result = await writeAction(data, { signal, activity });
    self.postMessage({ type: 'done', result });
  } catch (error) {
    // SDK 原始错误可能带请求、模型返回文本或鉴权信息，不传出 Worker。
    const failure = errorMessage(error, (key, ...args) => ({ type: 'error', message: t(key, ...args), key, args }));
    failure.interrupted = !(error instanceof AgentProblem);
    if (data?.kind === 'models' && Number.isInteger(error?.status)) failure.status = error.status;
    if (data?.kind === 'write' && error instanceof AgentProblem && error.issue) {
      Object.assign(failure, { issue: error.issue, repeated: error.repeated });
    }
    self.postMessage(failure);
  }
};
