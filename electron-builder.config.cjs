const fs = require('node:fs')

const runtime = process.env.SKYDIVE_ELECTRON_DIST

module.exports = {
  appId: 'local.skydive.self',
  productName: 'Skydive Self',
  win: {
    icon: 'assets/icon.ico',
    target: ['nsis', 'portable'],
    artifactName: 'Skydive-Self-${version}-${arch}.${ext}',
    signAndEditExecutable: false,
  },
  directories: { output: 'release' },
  files: ['src/**/*', 'package.json', 'README.md'],
  asarUnpack: ['node_modules/koffi/**', 'src/native/uia-helper.ps1', 'src/native/frame-worker.mjs'],
  ...(runtime && fs.existsSync(runtime) ? { electronDist: runtime } : {}),
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
  },
  portable: { artifactName: 'Skydive-Self-${version}-portable.${ext}' },
}
