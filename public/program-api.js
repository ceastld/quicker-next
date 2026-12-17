// 网页与 CLI 共用预览和确认协议。创建没有云端版本，更新必须携带已读条目的版本。
export function createProgramApi(request) {
  return {
    previewCreate: (content) => request('/api/program/prepare', { create: true, content }),
    previewSave: ({ key, etag }, content) => request('/api/program/prepare', { key, etag, content }),
    save: (ticket, version) => request('/api/program/apply', { ticket, confirmed: true, version }),
  };
}
