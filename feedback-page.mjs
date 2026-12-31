export const feedbackHtml = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><title>Quicker 反馈与 Webhook</title>
<link rel="stylesheet" href="/feedback.css"><script type="module" src="/feedback.js"></script></head>
<body><main>
<nav><a href="/">← Quicker 工作台</a><span id="feedback-account"></span></nav>
<header><div><h1>反馈与 Webhook</h1><p class="hint">集中查看自动收取、事件队列及签名推送。服务器独立运行，无需保持网页打开。</p></div><button id="feedback-refresh" type="button" class="secondary">刷新状态</button></header>
<section aria-labelledby="state-title"><h2 id="state-title">收取状态</h2>
<p id="feedback-state" role="status" aria-live="polite">正在检查登录状态…</p>
<div id="feedback-dashboard" hidden>
<div class="metrics"><div><span>待处理</span><strong id="feedback-pending">—</strong></div><div><span>已处理</span><strong id="feedback-handled">—</strong></div><div><span>累计收取</span><strong id="feedback-total">—</strong></div></div>
<dl><dt>最近成功收取</dt><dd id="feedback-last"></dd><dt>通知水位</dt><dd id="feedback-watermark"></dd><dt>授权有效期</dt><dd id="feedback-expiry"></dd><dt>收取间隔</dt><dd id="feedback-interval"></dd></dl></div>
<form id="feedback-enable" hidden><label for="feedback-baseline">起始通知 ID（可选）</label>
<input id="feedback-baseline" type="number" min="0" step="1" inputmode="numeric" placeholder="默认从当前通知开始">
<p class="hint">填写之前已处理的通知 ID 可继续收取未处理反馈，不填则不重放历史。授权可随时撤销。</p>
<button type="submit">授权并开始收取</button></form>
<button id="feedback-disable" type="button" hidden>撤销授权并停止收取</button></section>
<section id="feedback-webhook" hidden aria-labelledby="webhook-title">
<h2 id="webhook-title">Webhook 与 API</h2><p id="webhook-state"></p>
<dl><dt>成功推送</dt><dd id="webhook-delivered"></dd><dt>等待重试</dt><dd id="webhook-retrying"></dd><dt>后端回复权限</dt><dd id="feedback-replies"></dd></dl>
<p class="hint">Webhook 由服务器管理员配置，仅推送签名事件编号；未配置时仍可通过独立密钥拉取队列。这里不会显示签名密钥、账号令牌或私密回调地址。</p>
<details><summary>接入接口</summary><ul><li><code>GET /api/v1/feedback/status</code> · 收取状态</li><li><code>GET /api/v1/feedback/events?after=0</code> · 读取待处理事件</li><li><code>GET /api/v1/feedback/topic?eventId=…</code> · 读取原话题</li><li><code>POST /api/v1/feedback/reply</code> · 确认后回复</li><li><code>POST /api/v1/feedback/archive</code> · 归档已处理话题</li><li><code>POST /api/v1/feedback/ack</code> · 确认处理</li></ul><p class="hint">接口使用独立 Bearer 密钥，Webhook 使用 X-Quicker-Timestamp 和 X-Quicker-Signature 验证。</p></details>
</section>
<section id="feedback-history" hidden aria-labelledby="history-title"><h2 id="history-title">最近反馈事件</h2><p class="hint">最近 50 条，包含已处理事件。点击话题打开原帖，不会改变队列。</p><div id="feedback-events"></div></section>
</main></body></html>`;
export const feedbackCss = `:root { color-scheme: light dark; font-family: "Segoe UI", "Microsoft YaHei", sans-serif; --paper: light-dark(#fff,#222329); --line: light-dark(#dde1e8,#393b43); --muted: light-dark(#606872,#b1b5bf); --accent: light-dark(#155bbb,#95bcff); }
* { box-sizing: border-box; } [hidden] { display: none !important; }
body { margin: 0; background: light-dark(#f7f8fa,#16171a); color: light-dark(#222,#e9e9ec); font-size: 15px; line-height: 1.6; }
main { max-width: 960px; margin: 32px auto; padding: 24px; }
nav,header { display: flex; gap: 16px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
nav span { color: var(--muted); font-size: 14px; }
header { margin: 22px 0 12px; } header h1 { margin: 0; font-size: 1.8rem; } header p { margin: 6px 0; }
section { margin: 18px 0; padding: 24px; background: var(--paper); border: 1px solid var(--line); border-radius: 12px; }
h2 { font-size: 1.15rem; margin: 0 0 12px; } p { margin: 8px 0 16px; overflow-wrap: anywhere; } a { color: var(--accent); }
label { display: block; margin-top: 18px; } input { margin-top: 8px; width: 100%; padding: 10px 12px; border: 1px solid var(--line); background: var(--paper); border-radius: 6px; font: inherit; }
button { font: inherit; min-height: 44px; padding: 9px 16px; border: 1px solid transparent; border-radius: 7px; cursor: pointer; background: light-dark(#165dcc,#9bbcff); color: light-dark(white,#10254f); }
button:disabled { opacity: .5; cursor: default; } button.secondary, #feedback-disable { background: transparent; border-color: var(--line); color: inherit; } #feedback-disable { color: light-dark(#ae3636,#ffa5a5); }
.metrics { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: 12px; margin: 16px 0; }
.metrics div { border: 1px solid var(--line); border-radius: 8px; padding: 12px; } .metrics span { display: block; color: var(--muted); font-size: 13px; } .metrics strong { font-size: 1.65rem; }
dl { display: grid; grid-template-columns: minmax(100px,auto) minmax(0,1fr); gap: 6px 16px; margin: 12px 0 20px; } dt { color: var(--muted); } dd { margin: 0; overflow-wrap: anywhere; }
.hint { color: var(--muted); font-size: .9rem; } summary { cursor: pointer; color: var(--accent); min-height: 32px; }
code { overflow-wrap: anywhere; font-size: .9em; }
.event { border-top: 1px solid var(--line); padding: 14px 0; } .event:last-child { padding-bottom: 0; } .event-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; } .event-head a { font-weight: 600; } .event p { margin: 6px 0; white-space: pre-wrap; } .event small { color: var(--muted); }
.badge { color: var(--muted); font-size: 13px; } .badge.pending { color: light-dark(#875400,#ffc36d); }
@media(max-width:600px) { main { margin: 0 auto; padding: 16px; } section { padding: 16px; } .metrics { gap: 6px; } .metrics div { padding: 9px; } dl { gap: 6px 12px; } }`;
