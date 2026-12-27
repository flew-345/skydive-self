const fs = require('node:fs')

const runtime = process.env.SKYDIVE_ELECTRON_DIST

module.exports = {
  appId: 'local.skydive.self',
  productName: 'skydive-self deepseek版',
  win: {
    icon: 'assets/icon.ico',
    target: ['nsis', 'portable'],
    artifactName: '${productName}-${version}-${arch}.${ext}',
    signAndEditExecutable: false,
  },
  directories: { output: 'release' },
  // Match DS6-R1's resources/app layout for native capture workers and UIA.
  asar: false,
  files: ['src/**/*', 'assets/icon.ico', 'package.json', 'README.md'],
  ...(runtime && fs.existsSync(runtime) ? { electronDist: runtime } : {}),
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
  },
  portable: { artifactName: '${productName}-${version}-portable.${ext}' },
}
