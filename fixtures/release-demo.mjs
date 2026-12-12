import clip from '../examples/updates/clip.json' with { type: 'json' };
import raishot from '../examples/updates/raishot.json' with { type: 'json' };

// 演示数据只包含模拟变量和调用关系，没有第三方脚本和实际账号信息。
export function seedReleaseDemo({ rows, shares }) {
  const core = '00000000-0000-4000-8000-000000000301';
  const host = '00000000-0000-4000-8000-000000000302';
  const variable = (key, defaultValue) => ({ key, type: 0, defaultValue });
  const call = (id, params = {}) => ({ stepRunnerKey: 'sys:subprogram', outputParams: {},
    inputParams: { subProgram: { value: '%%' + id }, ...params } });
  function add(type, data, title) {
    rows.set(data.id, { ItemId: data.id, ItemType: type, ItemData: JSON.stringify(data),
      BaseRevision: 7, ServerTimestamp: 95, ReferencedItems: '[]',
      ItemMetadata: JSON.stringify(data.presentation ?? { title }) });
  }
  function action({ actionId: id, sharedActionId }, title, description, icon, variables, steps) {
    const presentation = { title, description, icon };
    add(1, { id, operationType: 'xAction', presentation, sharedActionInfo: { sharedActionId },
      operationPayload: { payloadType: 'xAction', variables, steps, subPrograms: [] } }, title);
    shares.set(sharedActionId, { ...presentation, actionId: sharedActionId, originalActionId: id,
      latestRevision: 4, metadataVersion: 2, isPublic: false, asSubProgram: false });
  }
  add(2, { id: host, name: 'ClipHost', steps: [], variables: [variable('rust_version', '1.0.0.0')] }, 'ClipHost');
  add(2, { id: core, name: 'CeaCore_Run', steps: [call(host)], variables: [
    variable('rust_version', '1.0.0.0'), variable('rust_launcher_version', '0.31.14.1'),
  ] }, 'CeaCore_Run');
  for (const entry of clip.actions) {
    const clipboard = entry.clipHost.command === 'clip toggle';
    action(entry, clipboard ? 'Clip · 剪贴板' : 'Clip · 超级菜单',
      clipboard ? '打开剪贴板历史，快速查找和粘贴最近复制的内容。' : '调出常用操作菜单，快速处理选中的内容。',
      clipboard ? 'fa:Solid_Clipboard:#3164cf' : 'fa:Solid_ThLarge:#7356b3', [], [
        call(core, { 'var:cmd': { value: entry.clipHost.command }, 'var:handleActionParam': { value: 'true' },
          'var:host_backend': { value: 'rust' } }),
      ]);
  }
  action(raishot.actions[0], 'RaiShot · 截图', '启动区域截图，保留自定义启动方式。', 'fa:Solid_Camera:#128372',
    [variable('package_name', 'cea.rustshot'), variable('package_version', '0.4.17'), variable('launch_mode', 'tray')], []);
}
