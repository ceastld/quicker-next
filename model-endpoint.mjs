import { Problem } from './quicker.mjs';
import { validatePublicURL } from './model-transport.mjs';

const ping = 'https://api.pingstream.online';
const invalid = () => new Problem(400, '请填写有效的公网 HTTPS 服务地址，并核对接口协议。');

// 老配置和旧客户端没有传地址，仍使用原来的 PingStream 适配器。
export function normalizeEndpoint(input, previous) {
  if (input.baseURL === undefined && input.provider !== undefined && input.provider !== 'pingstream' && !previous?.baseURL) throw invalid();
  const raw = input.baseURL === undefined ? previous?.baseURL ?? ping : input.baseURL;
  if (typeof raw !== 'string' || raw.length > 2048) throw invalid();
  const value = raw.trim().replace(/\/+$/, '');
  let provider = input.provider;
  if (provider === undefined) {
    provider = input.baseURL === undefined || value === previous?.baseURL
      ? previous?.provider ?? (value === ping ? 'pingstream' : 'openai')
      : value === ping ? 'pingstream' : 'openai';
  }
  if (provider === 'pingstream' && value === ping) return { provider, baseURL: ping };
  if (!['openai', 'anthropic'].includes(provider)) throw invalid();
  let url;
  try {
    url = validatePublicURL(value);
  } catch {
    throw invalid();
  }
  const suffix = provider === 'anthropic' ? /\/messages$/i : /\/chat\/completions$/i;
  const path = url.pathname.replace(suffix, '').replace(/\/+$/, '');
  if (suffix.test(path)) throw invalid();
  return { provider, baseURL: url.origin + path };
}
