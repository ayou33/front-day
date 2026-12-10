import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, copyFile, lstat, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { Preferences } from '../../shared/preferences.ts'
import type { StorageBackupResult } from '../../shared/storage-management.ts'
import { HttpError } from '../errors.ts'
import { preferencesSchema, savePreferences } from '../preferences.ts'
import { projectDirectory } from '../resources/index.ts'
import { Store } from './index.ts'

const database = 'workbench.sqlite'
const key = `${database}.key`
const preferencesFile = 'preferences.json'
const manifestFile = 'backup.json'
const files = [database, key, preferencesFile] as const
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const manifestSchema = z.object({ version: z.literal(1), createdAt: z.iso.datetime(),
  hashes: z.object({ [database]: digest, [key]: digest.optional(), [preferencesFile]: digest }) })

async function regularFile(path: string, maxBytes?: number) {
  const info = await lstat(path).catch(() => undefined)
  if (!info?.isFile() || (maxBytes !== undefined && info.size > maxBytes)) throw new HttpError(400, '备份文件缺失或格式不正确')
}

async function hash(path: string) {
  await regularFile(path)
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path)) digest.update(chunk)
  return digest.digest('hex')
}

function verifyStore(store: Store): StorageBackupResult['counts'] {
  const integrity = store.db.prepare('PRAGMA integrity_check').all()
  if (integrity.length !== 1 || integrity[0]?.integrity_check !== 'ok' || store.db.prepare('PRAGMA foreign_key_check').get()) {
    throw new HttpError(409, '备份数据库完整性检查失败')
  }
  const { projects, templates, accounts, modelApis } = store.catalog()
  const runs = Number(store.db.prepare('SELECT count(*) AS total FROM runs').get()?.total ?? 0)
  const latest = store.db.prepare('SELECT id FROM runs ORDER BY created_at DESC LIMIT 1').get()?.id
  if (typeof latest === 'string' && !store.getRun(latest)) throw new HttpError(409, '无法读取备份中的任务记录')
  const savedAccounts = accounts.filter(account => account.credentialSource === 'saved')
  const savedApis = modelApis?.filter(profile => profile.hasApiKey) ?? []
  try {
    for (const account of savedAccounts) store.readAccountPassword(account)
    for (const profile of savedApis) store.modelApiKey(profile.id)
  } catch { throw new HttpError(409, '备份中的账户凭据无法解密') }
  return { projects: projects.length, runs, templates: templates.length, credentials: savedAccounts.length + savedApis.length }
}

async function inNewDirectory(parent: string, prefix: string, task: (directory: string) => Promise<StorageBackupResult>) {
  const directory = await mkdtemp(join(await projectDirectory(parent), prefix))
  try { return await task(directory) }
  catch (error) {
    for (const file of [...files, manifestFile, ...['-wal', '-shm', '-journal', '.lock'].map(suffix => database + suffix)]) {
      await rm(join(directory, file), { force: true }).catch(() => {})
    }
    await rmdir(directory).catch(() => {})
    throw error
  }
}

export function createBackup(store: Store, parent: string, preferences: Preferences) {
  return inNewDirectory(parent, '.front-day-backup-', async directory => {
    // copyTo takes a consistent SQLite snapshot and copies its matching key before the next request can write.
    const target = store.copyTo(join(directory, database), () => {})
    let counts: StorageBackupResult['counts']
    try { counts = verifyStore(target) } finally { target.close() }
    const preferencePath = join(directory, preferencesFile)
    savePreferences(preferencePath, { ...preferences, dataDirectory: directory })
    const hasKey = await lstat(join(directory, key)).then(info => info.isFile(), () => false)
    const hashes = { [database]: await hash(join(directory, database)),
      [key]: hasKey ? await hash(join(directory, key)) : undefined, [preferencesFile]: await hash(preferencePath) }
    await writeFile(join(directory, manifestFile), JSON.stringify({ version: 1, createdAt: new Date().toISOString(), hashes }, null, 2),
      { flag: 'wx', mode: 0o600 })
    return { directory, preferencesFile: preferencePath, counts }
  })
}

export async function prepareRestore(source: string, parent: string) {
  source = await projectDirectory(source)
  const path = join(source, manifestFile)
  await regularFile(path, 16_384)
  let manifest: z.infer<typeof manifestSchema>
  try { manifest = manifestSchema.parse(JSON.parse(await readFile(path, 'utf8'))) }
  catch { throw new HttpError(400, '备份清单格式不正确或版本不受支持') }
  return inNewDirectory(parent, '.front-day-restore-', async directory => {
    for (const file of files) {
      const expected = manifest.hashes[file]
      if (!expected) continue
      const from = join(source, file)
      const to = join(directory, file)
      await regularFile(from)
      await copyFile(from, to, constants.COPYFILE_EXCL)
      await chmod(to, 0o600)
      if (await hash(to) !== expected) throw new HttpError(409, `备份校验失败 · ${file}`)
    }
    const preferencePath = join(directory, preferencesFile)
    await regularFile(preferencePath, 65_536)
    const preferences = preferencesSchema.parse(JSON.parse(await readFile(preferencePath, 'utf8')))
    const target = new Store(join(directory, database))
    let counts: StorageBackupResult['counts']
    try { counts = verifyStore(target) } finally { target.close() }
    savePreferences(preferencePath, { ...preferences, dataDirectory: directory })
    return { directory, preferencesFile: preferencePath, counts }
  })
}
