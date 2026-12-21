import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'

const run = promisify(execFile)
const windows = process.env.SystemRoot || 'C:\\Windows'
let cached

// Only a fixed inventory query runs here. No spoken or model-generated
// string is interpolated into PowerShell or treated as an executable path.
export async function startApps() {
  if (cached && Date.now() - cached.time < 120000) return cached.apps
  const program = path.join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const query = '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress'
  const { stdout } = await run(program, ['-NoProfile', '-NonInteractive', '-Command', query],
    { windowsHide: true, timeout: 7500, maxBuffer: 2 * 1024 * 1024 })
  const apps = [JSON.parse(stdout)].flat().filter(row => row?.Name && row.AppID)
  cached = { time: Date.now(), apps }
  return apps
}

export function windowsApps() {
  const koffi = createRequire(import.meta.url)('koffi')
  const kernel = koffi.load('kernel32.dll')
  const user = koffi.load('user32.dll')
  const execute = koffi.load('shell32.dll').func('intptr_t ShellExecuteW(uintptr_t, str16, str16, str16, str16, int)')
  const foreground = user.func('uintptr_t GetForegroundWindow()')
  const classOf = user.func('int GetClassNameW(uintptr_t, void *, int)')
  const titleOf = user.func('int GetWindowTextW(uintptr_t, void *, int)')
  const owner = user.func('uint32_t GetWindowThreadProcessId(uintptr_t, void *)')
  const open = kernel.func('uintptr_t OpenProcess(uint32_t, int, uint32_t)')
  const imageName = kernel.func('int QueryFullProcessImageNameW(uintptr_t, uint32_t, void *, void *)')
  const close = kernel.func('int CloseHandle(uintptr_t)')
  function current() {
    const handle = foreground()
    const buf = Buffer.alloc(4096)
    const read = fn => buf.toString('utf16le', 0, fn(handle, buf, buf.length / 2) * 2)
    const kind = read(classOf)
    const title = read(titleOf)
    const pid = Buffer.alloc(4)
    owner(handle, pid)
    const proc = open(0x1000, 0, pid.readUInt32LE())
    let exe = ''
    if (proc) {
      try {
        const size = Buffer.alloc(4)
        size.writeUInt32LE(buf.length / 2)
        if (imageName(proc, 0, buf, size)) exe = path.win32.basename(buf.toString('utf16le', 0, size.readUInt32LE() * 2)).toLowerCase()
      } finally { close(proc) }
    }
    return { handle, kind, exe, title }
  }
  function launch(spec) {
    let file, args = null
    if (spec.kind === 'folder') file = spec.folder || path.join(windows, 'explorer.exe')
    else if (spec.kind === 'browser') {
      file = spec.file
      args = 'about:blank'
    } else {
      file = path.join(windows, 'explorer.exe')
      args = '"shell:AppsFolder\\' + spec.id + '"'
    }
    if (Number(execute(0, 'open', file, args, null, 1)) <= 32) throw Error('Launch failed')
  }
  return { current, launch }
}
