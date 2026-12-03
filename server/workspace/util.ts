import { createHash } from 'node:crypto'
import { relative } from 'node:path'

export const samePath = (left: string, right: string) => relative(left, right) === ''
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
