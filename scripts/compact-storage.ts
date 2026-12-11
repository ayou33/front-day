import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadPreferences, workbenchPaths } from '../server/preferences.ts'
import { Store } from '../server/storage/index.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const { defaultDataDirectory, preferencesFile } = workbenchPaths(root)
const { dataDirectory } = loadPreferences(preferencesFile, defaultDataDirectory)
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
