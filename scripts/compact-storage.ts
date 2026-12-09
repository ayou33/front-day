import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadPreferences } from '../server/preferences.ts'
import { Store } from '../server/storage/index.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const defaultDirectory = resolve(process.env.FRONT_DAY_DATA_DIR || resolve(root, '.front-day'))
const preferencesFile = resolve(process.env.FRONT_DAY_PREFERENCES_FILE || resolve(root, '.front-day.preferences.json'))
const { dataDirectory } = loadPreferences(preferencesFile, defaultDirectory)
const filename = resolve(dataDirectory, 'workbench.sqlite')

function diskSize() {
  return statSync(filename).size + (statSync(`${filename}-wal`, { throwIfNoEntry: false })?.size ?? 0)
}

const before = diskSize()
const store = new Store(filename)
try {
  store.compactStorage()
} finally {
  store.close()
}
const mib = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
console.log(`${filename}\n数据库和 WAL 合计从 ${mib(before)} 缩至 ${mib(diskSize())}`)
