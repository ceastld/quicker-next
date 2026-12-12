// 浏览器和 CLI 只需各自实现会话传输。所有资源都使用服务端发回的 key + etag。
export function createWorkspaceApi(request) {
  return {
    session: () => request('/api/session'),
    login: (credentials) => request('/api/login', credentials),
    logout: () => request('/api/logout', {}),
    catalog: () => request('/api/catalog'),
    refresh: (options = {}) => request('/api/catalog/refresh', options),
    item: ({ key, etag }) => request('/api/item?' + new URLSearchParams({ key, etag: etag ?? '', view: 'designer' })),
    previewSave: ({ key, etag }, content) => request('/api/program/prepare', { key, etag, content }),
    save: (ticket, version) => request('/api/program/apply', { ticket, confirmed: true, version }),
    previewRelease: ({ key, etag }) => request('/api/publish/prepare', { key, etag }),
    release: (draftId, { title, description, changeLog, isPublic, includeDependencies }) =>
      request('/api/publish/submit', { draftId, title, description, changeLog, isPublic, includeDependencies }),
  };
}
