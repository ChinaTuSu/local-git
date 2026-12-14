import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { runGit } from './git.js'

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'vendor', 'target', '__pycache__'])

export function stateFilePath() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'dsh-go', 'local-git', 'state.json')
}

export function loadState() {
  const empty = { currentRepo: '', repos: [] }
  try {
    const data = JSON.parse(fs.readFileSync(stateFilePath(), 'utf8'))
    if (!data || typeof data !== 'object') return empty
    return {
      currentRepo: typeof data.currentRepo === 'string' ? data.currentRepo : '',
      repos: Array.isArray(data.repos)
        ? [...new Set(data.repos.filter((item) => typeof item === 'string' && item))]
        : [],
    }
  } catch {
    return empty
  }
}

export function saveState(state) {
  const file = stateFilePath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify({
    currentRepo: state.currentRepo || '',
    repos: [...new Set(state.repos || [])],
  }, null, 2))
  fs.renameSync(tmp, file)
}

export function expandHome(input) {
  const text = String(input ?? '').trim()
  if (text === '~') return os.homedir()
  if (text.startsWith('~/')) return path.join(os.homedir(), text.slice(2))
  return text
}

export async function validateRepoPath(input) {
  const text = expandHome(input)
  if (!text) throw new Error('请填写仓库路径')
  let absolute
  try {
    absolute = path.resolve(text)
    if (!(await fsp.stat(absolute)).isDirectory()) throw new Error('not a directory')
  } catch {
    throw friendlyPathError('这个路径不存在或不是文件夹')
  }
  let top
  try {
    const { stdout } = await runGit(absolute, ['rev-parse', '--show-toplevel'], { timeout: 6_000 })
    top = stdout.trim()
  } catch {
    throw friendlyPathError('这个路径不是 Git 仓库')
  }
  if (!top) throw friendlyPathError('这个路径不是 Git 仓库')
  try {
    return await fsp.realpath(top)
  } catch {
    return path.resolve(top)
  }
}

function friendlyPathError(message) {
  const error = new Error(message)
  error.friendly = true
  return error
}

export function defaultRoots() {
  const candidates = [
    process.cwd(),
    '/sdcard/DSH Go',
    '/root/workspace',
    '/sdcard/Download',
    '/sdcard/Documents',
  ]
  const seen = new Set()
  const roots = []
  for (const candidate of candidates) {
    if (!candidate) continue
    const absolute = path.resolve(candidate)
    if (seen.has(absolute)) continue
    seen.add(absolute)
    try {
      if (fs.statSync(absolute).isDirectory()) roots.push(absolute)
    } catch {
      // unavailable location on this host
    }
  }
  return roots
}

export async function discoverRepos(options = {}) {
  const { max = 30, maxDirs = 1600, maxDepth = 3, roots = defaultRoots() } = options
  const found = new Set()
  let visited = 0
  const queue = roots.map((root) => ({ dir: root, depth: 0 }))
  const seenDirs = new Set()

  while (queue.length > 0 && found.size < max && visited < maxDirs) {
    const { dir, depth } = queue.shift()
    if (seenDirs.has(dir)) continue
    seenDirs.add(dir)
    if (visited >= maxDirs) break
    visited += 1
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    const names = new Set(entries.map((entry) => entry.name))
    if (names.has('.git')) {
      found.add(dir)
      continue
    }
    if (depth >= maxDepth) continue
    for (const entry of entries) {
      if (found.size >= max || visited >= maxDirs) break
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue
      const child = path.join(dir, entry.name)
      if (!seenDirs.has(child)) queue.push({ dir: child, depth: depth + 1 })
    }
  }
  return [...found].sort((a, b) => path.basename(a).localeCompare(path.basename(b)) || a.localeCompare(b))
}
