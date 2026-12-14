import { randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync,
  unlinkSync, writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'

export function matchesFile(path: string, data: Buffer) {
  if (!lstatSync(path).isFile()) return false
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = fstatSync(fd)
    return stat.isFile() && stat.size === data.length && readFileSync(fd).equals(data)
  } finally {
    closeSync(fd)
  }
}

// A hard link adds a complete file without replacing a concurrent writer's file.
export function publishFile(path: string, content: Buffer) {
  const temporary = join(dirname(path), '.pending-' + randomUUID())
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, content)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    try {
      linkSync(temporary, path)
      return { path, state: 'created' }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (!matchesFile(path, content)) throw new Error('Existing file collision')
      return { path, state: 'existing' }
    }
  } finally {
    unlinkSync(temporary)
  }
}
