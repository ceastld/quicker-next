#requires -Version 7.0
# 从可信的 quicker-workspace 读取登记，只输出本地编译请求。生成物含账号动作 ID，请勿提交。
param(
    [Parameter(Mandatory)][string]$WorkspaceRoot,
    [Parameter(Mandatory)][string]$Version,
    [Parameter(Mandatory)][ValidateLength(1, 2000)][string]$ChangeLog,
    [string]$LastShortcutVersion
)

$ErrorActionPreference = 'Stop'
if (-not $ChangeLog.Trim()) { throw '请填写更新日志。' }
foreach ($name in 'Version', 'LastShortcutVersion') {
    if (-not $PSBoundParameters.ContainsKey($name)) { continue }
    $value = $PSBoundParameters[$name]
    $parsed = $null
    if (-not [version]::TryParse($value, [ref]$parsed) -or $parsed.Revision -lt 0 -or $parsed.ToString() -cne $value) {
        throw "-$name 需要四段版本号，例如 0.34.12.0。"
    }
}

$module = Join-Path $WorkspaceRoot 'scripts/publish/PublishRegistry.psm1'
Import-Module -Name (Get-Item -LiteralPath $module).FullName -Scope Local
$keys = @('clipboard')
if ($LastShortcutVersion) {
    # 保持截止版本不变。超过此版后，编译器会跳过这些快捷入口。
    $keys += 'super-menu', 'restart', 'clipboard-paste-second', 'collect-selection', 'ceabox',
             'bookmark-menu', 'window-menu', 'text-menu', 'file-menu'
}

$actions = foreach ($key in $keys) {
    $row = Resolve-PublishRegistryKey -WorkspaceRoot $WorkspaceRoot -RegistryKey "eaclip/$key"
    if (-not ($row.ActionId -as [guid]) -or -not ($row.SharedActionId -as [guid])) {
        throw "请检查 eaclip/$key 登记的动作 ID 和分享 ID。"
    }
    $action = [ordered]@{ actionId = $row.ActionId; sharedActionId = $row.SharedActionId }
    if ($key -eq 'clipboard') {
        $action.clipHost = @{ entry = 'standalone' }
    } else {
        $action.clipHost = [ordered]@{
            entry = 'shortcut'
            minimumLauncherVersion = '0.31.14.1'
            updateGlobals = $true
        }
        $action.lastVersion = $LastShortcutVersion
    }
    $action
}

[ordered]@{
    mode = 'compile'
    version = $Version
    changeLog = $ChangeLog
    actions = @($actions)
} | ConvertTo-Json -Depth 6
