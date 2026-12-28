import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startApps, windowsApps } from '../native/windows-apps.mjs'

const clean = s => String(s).normalize('NFKC').toLowerCase().replace(/[\s._·-]+/gu, '')
const names = new Map()
function aliases(group, variants) {
  for (const name of variants) names.set(clean(name), group)
}
aliases('explorer', ['文件夹','我的电脑','此电脑','文件管理器','资源管理器','文件资源管理器','explorer','file explorer','folder','this pc'])
aliases('browser', ['浏览器','网页浏览器','默认浏览器','browser','default browser'])
for (const [key, name] of Object.entries({ downloads:'下载', desktop:'桌面', documents:'文档', pictures:'图片', music:'音乐', videos:'视频' })) {
  aliases(key,[key,name,name+'文件夹',key+' folder','我的'+name])
}
const appNames = [
  ['Microsoft Edge','edge浏览器','微软浏览器','Edge','微软edge','微软edge浏览器'],
  ['Google Chrome','Chrome','谷歌浏览器','谷歌Chrome','Chrome浏览器'],
  ['Firefox','Mozilla Firefox','火狐','火狐浏览器'],
  ['微信','WeChat','Weixin'], ['QQ','腾讯QQ'], ['钉钉','DingTalk'], ['飞书','Lark'],
  ['网易云音乐','网易云','CloudMusic'], ['WPS Office','WPS'], ['Visual Studio Code','VS Code','vscode'],
  ['记事本','Notepad'], ['计算器','Calculator','calc'], ['画图','Paint','mspaint'],
  ['Word','Microsoft Word'], ['Excel','Microsoft Excel'], ['PowerPoint','PPT','Microsoft PowerPoint'],
  ['设置','Settings','Windows设置','系统设置'], ['照片','Microsoft Photos']
]
const executable = {
  'Microsoft Edge':['msedge.exe'], 'Google Chrome':['chrome.exe'], Firefox:['firefox.exe'],
  微信:['weixin.exe','wechat.exe'], 计算器:['calculatorapp.exe','calculator.exe'], 画图:['mspaint.exe'],
  记事本:['notepad.exe'], 钉钉:['dingtalk.exe'], 飞书:['feishu.exe','lark.exe'], 网易云音乐:['cloudmusic.exe'],
  Word:['winword.exe'], Excel:['excel.exe'], PowerPoint:['powerpnt.exe'], 'Visual Studio Code':['code.exe'],
  设置:['systemsettings.exe'], 'WPS Office':['wps.exe','wpscloudsvr.exe'], 照片:['photos.exe']
}
const forbidden = /卸载|移除|安装程序|命令提示符|终端|脚本宿主|注册表编辑器|计算机管理|管理员|uninstall|installer|powershell|terminal|cmd\.exe|regedit|command prompt|skydive self/i
export const browsers = /^(?:msedge|chrome|firefox|brave|opera|vivaldi|360se|360chrome|qqbrowser|lenovobrowser|browser)\.exe$/i

export function lookupApp(query, apps) {
  const norm = clean(query)
  if (!norm || forbidden.test(query)) return null
  const group = appNames.find(list => list.some(n => clean(n) === norm))
  const safe = apps.filter(a => !forbidden.test(a.Name) && !/["\r\n]/.test(a.AppID) && !forbidden.test(a.AppID))
  const exact = safe.filter(a => clean(a.Name) === norm)
  let matches = exact.length ? exact : safe.filter(a => group?.some(n => clean(n) === clean(a.Name)))
  if (!matches.length && norm.length >= 2) {
    matches = safe.filter(a => clean(a.Name).startsWith(norm) || (norm.length >= 3 && clean(a.Name).endsWith(norm)))
  }
  if (matches.length !== 1) return null
  const {Name, AppID} = matches[0]
  const expected = [...(executable[group?.[0]] ?? []), clean(Name)+'.exe']
  if (/\.exe$/i.test(AppID)) expected.push(path.win32.basename(AppID).toLowerCase())
  return { kind:'app', id:AppID, name:Name, expected }
}

export function matchesWindow(spec, win) {
  if (!win?.handle) return false
  if (spec.kind === 'folder') {
    if (!['CabinetWClass','ExploreWClass'].includes(win.kind)) return false
    return !spec.folder || [spec.name,path.win32.basename(spec.folder),spec.label].some(n => n && clean(win.title).includes(clean(n)))
  }
  if (spec.expected.includes(win.exe)) return true
  if (spec.kind === 'browser' || win.exe === 'explorer.exe') return false
  const title = clean(win.title)
  return title === clean(spec.name) || title.endsWith(clean(spec.name))
}

const labels = { downloads:'下载',desktop:'桌面',documents:'文档',pictures:'图片',music:'音乐',videos:'视频' }

export function createLauncher(app, native = windowsApps(), catalog = startApps) {
  async function resolve(name) {
    const special = names.get(clean(name))
    if (special === 'explorer') return { kind:'folder', name:'文件资源管理器' }
    if (labels[special]) return { kind:'folder', name:labels[special], label:special, folder:app.getPath(special) }
    if (special === 'browser') {
      // Protocol lookup is local. Only launch the system-registered browser on a blank page.
      const info = await app.getApplicationInfoForProtocol('https://example.com/').catch(() => null)
      if (info?.path && path.win32.isAbsolute(info.path) && browsers.test(path.win32.basename(info.path))) {
        return {kind:'browser', name:'默认浏览器', file:info.path, expected:[path.win32.basename(info.path).toLowerCase()]}
      }
      return info?.name ? lookupApp(info.name,await catalog()) : null
    }
    return lookupApp(name,await catalog())
  }
  return async function launch(name, signal, frame, interrupted) {
    signal.throwIfAborted()
    let spec
    try { spec = await resolve(name) } catch { return {ok:false, reason:'暂时无法读取 Windows 应用列表'} }
    signal.throwIfAborted()
    // Resolution may have awaited the Windows application catalogue.
    if (interrupted?.()) return {ok:false, interrupted:true}
    if (!spec) return {ok:false, reason:'未找到唯一匹配的应用，请核对名称或使用可见图标'}
    const current = native.current()
    if (frame && (!frame.foreground || current.handle !== frame.foreground || Date.now() - frame.time > 30000)) throw Error('Stale target')
    if (matchesWindow(spec,current)) return {ok:true, target:spec.name, state:'already_active', handle:current.handle}
    try { native.launch(spec) } catch { return {ok:false, reason:'Windows 未能启动应用'} }
    // Give slow and single-instance apps time to activate, without accepting a
    // random foreground change as proof that the requested app is ready.
    let prior = null
    const end = Date.now() + 6500
    do {
      await delay(180, null, {signal})
      const win = native.current()
      if (matchesWindow(spec,win)) {
        if (prior === win.handle) return {ok:true, target:spec.name, state:'active', handle:win.handle}
        prior = win.handle
      } else prior = null
    } while (Date.now() < end)
    return {ok:false, reason:'已请求启动，但未确认目标窗口在前台，请根据最新画面判断，不要重复启动'}
  }
}
