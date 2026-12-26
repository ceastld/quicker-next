const drafts = new Set();

// 步骤和嵌套弹窗分别持有草稿。只有应用之后，修改才会进入文档。
export function trackDraft(owner, changed) {
  const modal = owner.closest('dialog');
  const active = () => modal.open && owner.isConnected;
  const check = () => active() && changed();
  drafts.add(check);
  modal.addEventListener('close', function cleanup() {
    // 同一个 dialog 可能已经换了内容，甚至已重新打开。
    if (active()) return;
    modal.removeEventListener('close', cleanup);
    drafts.delete(check);
  });
}

export function trackField(input) {
  const original = input.value;
  trackDraft(input, () => input.value !== original);
}

export function hasDialogChanges() {
  for (const check of drafts) if (check()) return true;
  return false;
}

// 文件读取完成时，用户可能正在另一份文档里编辑。嵌套弹窗要逐层等到关闭。
export async function waitForDialogs(root = document) {
  let modal;
  while ((modal = root.querySelector('dialog[open]'))) {
    await new Promise((resolve) => modal.addEventListener('close', resolve, { once: true }));
  }
}

// 已确认退出后，在请求结束前阻止继续编辑即将关闭的文档。
export async function withBusyDialog(label, task, root = document) {
  const modal = root.createElement('dialog');
  modal.textContent = label;
  modal.setAttribute('aria-label', label);
  modal.setAttribute('aria-busy', 'true');
  modal.addEventListener('cancel', (event) => event.preventDefault());
  root.body.append(modal);
  try {
    modal.showModal();
    return await task();
  } finally {
    modal.close();
    modal.remove();
  }
}
