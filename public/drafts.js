export function listDrafts(prefix) {
  const drafts = [];
  let failed = false;
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      try {
        const value = localStorage.getItem(key);
        const data = JSON.parse(value);
        if (typeof data?.content === 'string') drafts.push({ key, value, data });
      } catch { failed = true; }
    }
  } catch { failed = true; }
  return { drafts: drafts.sort((a, b) => b.data.time - a.data.time), failed };
}
