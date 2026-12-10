import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { findDroppedPath } from '../server/directories.ts'

test('拖入的文件可以在子目录定位，同名同大小的文件都保留为候选', async t => {
  const projectRoot = await mkdtemp(join(tmpdir(), 'front-day-dropped-file-'))
  t.after(() => rm(projectRoot, { recursive: true, force: true }))
  const currentDirectory = join(projectRoot, 'public')
  const nested = join(currentDirectory, 'assets')
  const dependency = join(projectRoot, 'node_modules')
  await mkdir(nested, { recursive: true })
  await mkdir(dependency)

  const name = `${basename(projectRoot)}-ads.txt`
  const direct = join(projectRoot, name)
  const nestedMatch = join(nested, name)
  await Promise.all([
    writeFile(direct, 'abc'),
    writeFile(nestedMatch, 'xyz'),
    writeFile(join(currentDirectory, name), 'different size'),
    writeFile(join(dependency, name), 'xyz'),
  ])

  const matches = await findDroppedPath({ name, size: 3, currentDirectory, projectRoot })
  assert.deepEqual(matches.map(entry => entry.path), [direct, nestedMatch])
})
