// Only explicit app commands constrain final state. A tab, setting, or text
// being dictated is not evidence that a top-level window should exist.
const normalize = value => String(value || '').normalize('NFKC').toLowerCase()
  .replace(/\.exe$/u, '').replace(/[\s._-]+/gu, '')
const aliases = new Map([
  ['浏览器', /^(?:msedge|chrome|firefox|brave|opera|vivaldi|360se|360chrome|qqbrowser|browser)$/],
  ['资源管理器', /^explorer$/],
  ['记事本', /^notepad$/],
  ['计算器', /^(calculatorapp|calculator|calc)$/],
  ['网易云音乐', /^cloudmusic$/],
])

export function windowGoals(goal) {
  const expected = new Map()
  const clauses = goal.replace(/“[^”]*”|"[^"]*"|「[^」]*」/gu, ' ')
    .split(/[，。；,.!?！？\n]|然后|接着|最后|(?:后再?|并且?|再)(?=关闭|关掉|退出|打开|启动|开启|输入|点击|搜索|按下|保存)/u)
  for (const clause of clauses) {
    const match = /^(?:请|你|帮我|给我|麻烦|先|再|并|依次|分别|\s)*(关闭|关掉|退出|打开|启动|开启)\s*(?:一下)?(.+)$/u.exec(clause.trim())
    if (!match) continue
    const verb = match[1]
    for (const item of match[2].split(/、|和|以及/u)) {
      const label = item.trim().replace(/(?:吧|呢|啊|之后|后)$/u, '').replace(/(?:窗口|应用|程序|软件)$/u, '').trim()
      if (label.length < 2 || label.length > 24 || /当前|这个|那个|里的|中的|里面|页面|标签|菜单|图标|按钮|选项|网址|开关|面板|设置项|[:/\\]/u.test(label)) continue
      const name = normalize(label).replace(/^文件资源管理器$/, '资源管理器').replace(/^网易云$/, '网易云音乐')
      if (!name) continue
      expected.set(name, { verb, name, open: /打开|启动|开启/.test(verb) })
    }
  }
  return [...expected.values()]
}

export function matchesWindow(window, name) {
  const exe = normalize(window.exe)
  const title = normalize(window.title)
  const alias = aliases.get(name)
  if (alias?.test(exe) || exe === name) return true
  return title === name || title.endsWith(name) || title.startsWith(name)
}
