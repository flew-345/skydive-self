// Names are matched only against the local app catalog or known folders.
// Never interpret model data as a path, URL, command, or executable argument.
export function parseLaunch(call, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null
  let names
  if (call === 'open_apps' || call === 'open_app') {
    if (Object.keys(args).some(k => !['targets','target','name','app','remaining'].includes(k))) return null
    const provided = ['targets','target','name','app'].filter(k => args[k] !== undefined)
    if (provided.length !== 1) return null
    names = args[provided[0]]
  } else if (call === 'desktop_action') {
    if (Object.keys(args).some(k => !['action','target','targets','app','text','remaining'].includes(k))) return null
    if (['open','open_app','launch','open_apps'].includes(args.action)) {
      const provided = ['targets','target','app','text'].filter(k => args[k] !== undefined)
      if (provided.length !== 1) return null
      names = args[provided[0]]
    } else if (Object.keys(args).length === 1 && ['open_explorer','open_browser'].includes(args.action)) {
      names = args.action === 'open_browser' ? '默认浏览器' : '文件资源管理器'
    }
  }
  if (typeof names === 'string') names = [names]
  if (!Array.isArray(names) || !names.length || names.length > 6) return null
  if (!names.every(name => typeof name === 'string' && name.trim() && name.length <= 70 &&
      !/[\x00-\x1f\\/:*?"<>|;&$`]/u.test(name) && !/\.(exe|bat|vbs|cmd|ps1|lnk)$/i.test(name.trim()))) return null
  const targets = [...new Set(names.map(n=>n.trim()))]
  const remaining = typeof args.remaining === 'string' ? args.remaining.slice(0,240) : ''
  return {targets,remaining}
}
