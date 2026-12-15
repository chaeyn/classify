import { app } from 'electron'
import { join } from 'node:path'
import { APP_NAME, userDataDir } from './appInfo'
import { runWithCompileCache } from './compileCache'

app.setName(APP_NAME)
const dataDir = process.env['MARU_USER_DATA_DIR'] || userDataDir(app.getPath('appData'))
runWithCompileCache(dataDir, app.getVersion(), () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require(join(__dirname, 'app.js'))
})
