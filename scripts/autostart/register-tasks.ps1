<#
.SYNOPSIS
    注册（或移除）NMRC 的开机自启计划任务：固定入口隧道 + 后端。

.DESCRIPTION
    两个任务都以 SYSTEM 身份在「系统启动时」运行：
    - 会话 0，没有控制台窗口，也不需要先登录；
    - 进程退出后按策略自动重启（1 分钟后重试，最多 999 次）；
    - 后端输出写入 logs\server.log，隧道输出写入 logs\tunnel.log。

    需要管理员权限。用 -Remove 卸载。

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\autostart\register-tasks.ps1
    powershell -ExecutionPolicy Bypass -File scripts\autostart\register-tasks.ps1 -Remove
#>
[CmdletBinding()]
param(
    [switch]$Remove
)

$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$logDir = Join-Path $repo 'logs'
if (-not (Test-Path $logDir)) {
    New-Item -ItemType Directory -Path $logDir | Out-Null
}

# Node（跑启动器用，任意版本都行）：优先环境变量，其次项目固定版本，最后退回本机安装 / PATH
$node = $env:NMRC_NODE
if (-not $node -or -not (Test-Path $node)) {
    $pinned = 'H:\tools\node22\node.exe'
    $fallback = 'H:\tools\node\node.exe'
    if (Test-Path $pinned) {
        $node = $pinned
    } elseif (Test-Path $fallback) {
        $node = $fallback
    } else {
        $node = (Get-Command node -ErrorAction Stop).Source
    }
}

# 服务端 Node：必须能真正打开 better-sqlite3（原生模块与 Node ABI 绑定），逐个实测。
# 探测必须实例化内存库并执行查询——只 require 包名会假阳性。
$nativeModule = Join-Path $repo 'node_modules\better-sqlite3'
$probeJs = "const D = require(process.argv[1]); const db = new D(':memory:'); db.prepare('select 1 as x').get(); db.close();"

function Test-NodeSqlite([string]$exe) {
    if (-not $exe) { return $false }
    if ($exe -ne 'node' -and -not (Test-Path $exe)) { return $false }
    # 探测失败时 Node 会往 stderr 写报错；这里必须容忍，否则在 ErrorActionPreference=Stop 下会中断整个脚本
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $exe -e $probeJs $nativeModule 2>&1 | Out-Null
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    } finally {
        $ErrorActionPreference = $previous
    }
}

$nodeCandidates = @()
if ($env:NMRC_NODE) { $nodeCandidates += $env:NMRC_NODE }
$nodeCandidates += 'H:\tools\node22\node.exe'
$nodeCandidates += 'H:\tools\node\node.exe'
$wbRoot = Join-Path $env:USERPROFILE '.workbuddy\binaries\node\versions'
if (Test-Path $wbRoot) {
    $nodeCandidates += (Get-ChildItem -Path $wbRoot -Directory | Sort-Object Name -Descending | ForEach-Object { Join-Path $_.FullName 'node.exe' })
}
$onPath = Get-Command node -ErrorAction SilentlyContinue
if ($onPath) { $nodeCandidates += $onPath.Source }

$serverNode = $null
foreach ($cand in ($nodeCandidates | Select-Object -Unique)) {
    if (Test-NodeSqlite $cand) { $serverNode = $cand; break }
}
if (-not $serverNode) {
    throw '找不到能打开 better-sqlite3 的 Node：请设置环境变量 NMRC_NODE，或在仓库根目录执行 npm rebuild better-sqlite3'
}
'SERVER_NODE ' + $serverNode

# cloudflared：优先环境变量，其次默认安装位置
$cloudflared = $env:NMRC_CLOUDFLARED
if (-not $cloudflared -or -not (Test-Path $cloudflared)) {
    $cloudflared = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
}
if (-not (Test-Path $cloudflared)) {
    throw ('找不到 cloudflared：' + $cloudflared + '（可用环境变量 NMRC_CLOUDFLARED 指定）')
}

$tunnelName = 'nmrc-orangestar'
if ($env:NMRC_TUNNEL_NAME) { $tunnelName = $env:NMRC_TUNNEL_NAME }

$tunnelConfig = Join-Path $env:USERPROFILE '.cloudflared\config.yml'
if ($env:NMRC_TUNNEL_CONFIG) { $tunnelConfig = $env:NMRC_TUNNEL_CONFIG }

$publicUrl = 'https://music.orangestar.asia'
if ($env:NMRC_PUBLIC_URL) { $publicUrl = $env:NMRC_PUBLIC_URL }

$q = [char]34
$serverArgs = $q + (Join-Path $repo 'scripts\autostart\run-server.mjs') + $q + ' --public-url ' + $publicUrl + ' --node ' + $q + $serverNode + $q
# 隧道同样交给启动器：cloudflared 的参数位置（标志必须在 run 之前）与自动重启都集中在 run-tunnel.mjs 里
$tunnelArgs = $q + (Join-Path $repo 'scripts\autostart\run-tunnel.mjs') + $q + ' --cloudflared ' + $q + $cloudflared + $q + ' --config ' + $q + $tunnelConfig + $q + ' --name ' + $tunnelName

$tasks = @(
    @{
        Name        = 'NMRC-Server'
        Exe         = $node
        Args        = $serverArgs
        Description = 'NMRC 后端（固定入口 music.orangestar.asia），系统启动时运行，进程退出后由启动器自动重启'
    },
    @{
        Name        = 'NMRC-Tunnel'
        Exe         = $node
        Args        = $tunnelArgs
        Description = 'NMRC 固定入口隧道 nmrc-orangestar，系统启动时运行，进程退出后由启动器自动重启'
    }
)

if ($Remove) {
    foreach ($task in $tasks) {
        if (Get-ScheduledTask -TaskName $task.Name -ErrorAction SilentlyContinue) {
            Unregister-ScheduledTask -TaskName $task.Name -Confirm:$false
            'REMOVED ' + $task.Name
        } else {
            'SKIP ' + $task.Name + '（不存在）'
        }
    }
    return
}

foreach ($task in $tasks) {
    $action = New-ScheduledTaskAction -Execute $task.Exe -Argument $task.Args
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew

    Register-ScheduledTask -TaskName $task.Name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description $task.Description -Force | Out-Null

    'REGISTERED ' + $task.Name
    '  EXE  ' + $task.Exe
    '  ARGS ' + $task.Args
}

'--- 现有任务 ---'
Get-ScheduledTask -TaskName 'NMRC-Server', 'NMRC-Tunnel' -ErrorAction SilentlyContinue | ForEach-Object { 'TASK=' + $_.TaskName + ' STATE=' + $_.State }
