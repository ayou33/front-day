import { execFile, spawn } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { taskNotificationPath } from '../shared/task-notifications.ts'
import type { TaskNotification } from '../shared/task-notifications.ts'

type DesktopPayload = { title: string; body: string; url: string }
type DesktopCommand = (program: string, args: string[], timeout?: number) => Promise<string>
const exec = promisify(execFile)
const macNotificationScript = `on run argv
  display notification (item 2 of argv) with title (item 1 of argv)
end run`

async function desktopCommand(program: string, args: string[], timeout = 5000) {
  const { stdout } = await exec(program, args, { timeout, maxBuffer: 32_768, windowsHide: true })
  return stdout
}

function openDesktopUrl(url: string) {
  const child = spawn('xdg-open', [url], { stdio: 'ignore' })
  child.once('error', error => console.error(`无法从任务通知打开浏览器 · ${error.message}`))
  child.once('exit', code => { if (code) console.error(`无法从任务通知打开浏览器 · 退出码 ${code}`) })
  child.unref()
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'
const plainNotificationBody = (body: string) => body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

async function macTaskNotification({ title, body, url }: DesktopPayload, command: DesktopCommand) {
  try { await command('terminal-notifier', ['-title', title, '-message', body, '-open', url]) }
  catch (error) {
    if (!isMissing(error)) throw error
    await command('/usr/bin/osascript', ['-e', macNotificationScript, '--', title, body])
  }
}

// A transient notification-area icon works in the signed-in Windows desktop session.
const windowsScript = Buffer.from(`
$ErrorActionPreference = 'Stop'
if (-not [Environment]::UserInteractive) { exit 2 }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$payload = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:FRONT_DAY_NOTICE_PAYLOAD)) | ConvertFrom-Json
$icon = New-Object System.Windows.Forms.NotifyIcon
$timer = New-Object System.Windows.Forms.Timer
try {
  $icon.Icon = [System.Drawing.SystemIcons]::Information
  $icon.Text = 'Front Day'
  $icon.add_BalloonTipClicked({ Start-Process -FilePath $payload.url; [System.Windows.Forms.Application]::ExitThread() })
  $icon.add_BalloonTipClosed({ [System.Windows.Forms.Application]::ExitThread() })
  $timer.Interval = 12000
  $timer.add_Tick({ [System.Windows.Forms.Application]::ExitThread() })
  $icon.Visible = $true
  $timer.Start()
  $icon.ShowBalloonTip(8000, $payload.title, $payload.body, [System.Windows.Forms.ToolTipIcon]::Info)
  [System.Windows.Forms.Application]::Run()
} finally {
  $timer.Dispose()
  $icon.Dispose()
}
`, 'utf16le').toString('base64')

function windowsTaskNotification(notice: DesktopPayload) {
  const payload = Buffer.from(JSON.stringify(notice)).toString('base64')
  const root = process.env.SystemRoot
  const program = root ? join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : 'powershell.exe'
  const child = spawn(program, ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', windowsScript], {
    env: { ...process.env, FRONT_DAY_NOTICE_PAYLOAD: payload }, windowsHide: true, stdio: 'ignore', timeout: 15_000,
  })
  child.once('error', error => console.error(`Windows 任务通知无法启动 · ${error.message}`))
  child.once('exit', code => { if (code) console.error(`Windows 任务通知未送达 · 退出码 ${code}`) })
  return new Promise<void>(resolve => { child.once('close', () => resolve()); child.unref() })
}

export function createDesktopNotifier(platform = process.platform, command: DesktopCommand = desktopCommand, openUrl = openDesktopUrl) {
  let linuxHelp: Promise<string> | undefined
  return async (notice: TaskNotification, origin: string) => {
    const payload = { title: `Front Day · ${notice.label}`,
      body: [notice.title, notice.stage].filter(Boolean).join(' · ').replaceAll('\0', '').slice(0, 180).toWellFormed(),
      url: new URL(taskNotificationPath(notice), origin).href }
    try {
      if (platform === 'win32') return await windowsTaskNotification(payload)
      if (platform === 'darwin') return await macTaskNotification(payload, command)
      if (platform !== 'linux') return

      linuxHelp ??= command('notify-send', ['--help']).catch(error => { linuxHelp = undefined; throw error })
      const help = await linuxHelp
      const actions = /--action\b/.test(help)
      const args = ['--expire-time=10000']
      if (/--app-name\b/.test(help)) args.push('--app-name=Front Day')
      if (actions) args.push('--action=front-day-open=打开任务')
      args.push('--', payload.title, plainNotificationBody(payload.body))
      const picked = await command('notify-send', args, 12_000).catch(error => {
        // A desktop may keep a notification after notify-send stops waiting for its action.
        if (actions && error?.killed && error?.signal === 'SIGTERM') return ''
        throw error
      })
      if (actions && picked.trim() === 'front-day-open') openUrl(payload.url)
    } catch (error) {
      if (platform === 'linux' && isMissing(error)) throw new Error('Linux 系统通知需要可用的 notify-send')
      const result = error as NodeJS.ErrnoException & { signal?: string }
      throw new Error(`${platform} 桌面通知命令执行失败（${result.code ?? result.signal ?? '未知错误'}）`)
    }
  }
}
