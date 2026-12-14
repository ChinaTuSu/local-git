import { execFile } from 'node:child_process'

const GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_PAGER: 'cat',
  PAGER: 'cat',
  LC_ALL: 'C',
  LANGUAGE: 'C',
}

export class GitError extends Error {
  constructor(message, options = {}) {
    super(message)
    this.name = 'GitError'
    this.friendly = true
    this.exitCode = options.exitCode
    this.raw = options.raw
  }
}

function sanitize(text) {
  return String(text ?? '')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1')
    .replace(/\r/g, '')
    .trim()
}

export function friendlyGitError(raw, fallback = 'Git 操作失败，请稍后再试') {
  const text = sanitize(raw)
  const tests = [
    [/not a git repository/i, '这不是一个 Git 仓库'],
    [/index\.lock/i, '仓库正被另一个 Git 操作占用，请稍后再试'],
    [/please tell me who you are|unable to auto-detect email|author identity unknown/i, '还没有配置 Git 用户名和邮箱'],
    [/terminal prompts disabled|authentication failed|could not read username|permission denied \(publickey/i, '需要登录远程仓库，请先在终端完成认证'],
    [/could not resolve host|network is unreachable|connection timed out|failed to connect/i, '连不上远程仓库，请检查网络'],
    [/no upstream branch|no configured push destination|no configured push remote|couldn't find remote ref|does not appear to be a git repository/i, '远程仓库没有配置或没有上游分支'],
    [/not possible to fast-forward|divergent branches|need to specify how to reconcile/i, '本地和远程已经分叉，无法直接拉取'],
    [/would be overwritten|please commit your changes or stash them|uncommitted changes/i, '当前未提交的改动会被覆盖，请先提交或储藏'],
    [/conflict|automatic merge failed|fix conflicts/i, '存在冲突，需要先处理'],
    [/unborn branch|does not have any commits yet|bad default revision|bad revision|ambiguous argument 'head'/i, '仓库还没有提交'],
  ]
  for (const [pattern, message] of tests) {
    if (pattern.test(text)) return message
  }
  const line = text
    .split('\n')
    .map((item) => item.trim())
    .filter((item) => /fatal:|error:/i.test(item))
    .pop() ?? text.split('\n').map((item) => item.trim()).filter(Boolean).pop()
  if (!line) return fallback
  return line.replace(/^fatal:\s*/i, '').slice(0, 160) || fallback
}

export function runGit(repo, args, options = {}) {
  const { timeout = 10_000, maxBuffer = 8 * 1024 * 1024, signal } = options
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      repo ? ['-C', repo, ...args] : args,
      {
        env: GIT_ENV,
        timeout,
        maxBuffer,
        killSignal: 'SIGKILL',
        encoding: 'utf8',
        signal,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve({ stdout, stderr })
          return
        }
        if (error.code === 'ENOENT') {
          reject(new GitError('本机没有找到 git 命令'))
          return
        }
        if (error.killed || error.signal === 'SIGKILL') {
          reject(new GitError('Git 操作超时，请稍后再试'))
          return
        }
        reject(new GitError(friendlyGitError(stderr || error.message), {
          exitCode: typeof error.code === 'number' ? error.code : undefined,
          raw: stderr,
        }))
      },
    )
  })
}

const CODE_LABELS = {
  M: '修改',
  A: '新增',
  D: '删除',
  R: '重命名',
  C: '复制',
  U: '冲突',
  T: '类型变更',
  '?': '新文件',
}

function statusLabel(code) {
  return CODE_LABELS[code] ?? '改动'
}

function parseBranchLine(line) {
  const result = {
    current: '',
    upstream: '',
    ahead: 0,
    behind: 0,
    detached: false,
    unborn: false,
    gone: false,
  }
  if (!line) return result
  if (line.startsWith('No commits yet on ')) {
    result.unborn = true
    result.current = line.slice('No commits yet on '.length).trim()
    return result
  }
  if (line.startsWith('HEAD (no branch)')) {
    result.detached = true
    return result
  }
  let rest = line
  const bracket = rest.match(/^(.*?)(?:\s+\[([^\]]*)\])?$/)
  if (bracket) {
    rest = bracket[1]
    if (bracket[2]) {
      const ahead = bracket[2].match(/ahead (\d+)/)
      const behind = bracket[2].match(/behind (\d+)/)
      result.ahead = ahead ? Number(ahead[1]) : 0
      result.behind = behind ? Number(behind[1]) : 0
      result.gone = /\bgone\b/.test(bracket[2])
    }
  }
  const split = rest.indexOf('...')
  if (split >= 0) {
    result.current = rest.slice(0, split)
    result.upstream = rest.slice(split + 3)
  } else {
    result.current = rest
  }
  return result
}

export function parseStatus(stdout) {
  const tokens = stdout.split('\0')
  let index = 0
  let branchLine = ''
  if (tokens[0] && tokens[0].startsWith('## ')) {
    branchLine = tokens[0].slice(3)
    index = 1
  }
  const branch = parseBranchLine(branchLine)
  const staged = []
  const unstaged = []
  const untracked = []
  const conflicted = []
  const seenStaged = new Set()
  const seenUnstaged = new Set()

  while (index < tokens.length) {
    const record = tokens[index]
    index += 1
    if (!record) continue
    const x = record[0] ?? ' '
    const y = record[1] ?? ' '
    const path = record.slice(3)
    if (!path) continue
    let original
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      original = tokens[index]
      index += 1
    }
    const inConflict = x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')
    if (inConflict) {
      const item = { path, code: 'U', label: statusLabel('U'), original }
      if (!seenUnstaged.has(path)) {
        seenUnstaged.add(path)
        conflicted.push(item)
        unstaged.push(item)
      }
      continue
    }
    if (x === '?' && y === '?') {
      untracked.push({ path, code: '?', label: statusLabel('?') })
      continue
    }
    if (x !== ' ' && x !== '?' && x !== '!' && !seenStaged.has(path)) {
      seenStaged.add(path)
      staged.push({ path, code: x, label: statusLabel(x), original })
    }
    if (y !== ' ' && y !== '?' && y !== '!' && !seenUnstaged.has(path)) {
      seenUnstaged.add(path)
      unstaged.push({ path, code: y, label: statusLabel(y), original })
    }
  }
  return {
    ...branch,
    staged,
    unstaged,
    untracked,
    conflicted,
    clean: staged.length === 0 && unstaged.length === 0 && untracked.length === 0,
  }
}

export async function readStatus(repo) {
  const { stdout } = await runGit(repo, ['status', '--porcelain=v1', '-z', '--branch'])
  return parseStatus(stdout)
}

export async function readBranches(repo) {
  let current = ''
  let detached = false
  let headHash = ''
  try {
    const { stdout } = await runGit(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    current = stdout.trim()
  } catch {
    detached = true
    try {
      const { stdout } = await runGit(repo, ['rev-parse', '--short', 'HEAD'])
      headHash = stdout.trim()
    } catch {
      headHash = ''
    }
  }

  const local = []
  try {
    const { stdout } = await runGit(repo, [
      'for-each-ref',
      '--format=%(refname:short)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(HEAD)',
      'refs/heads',
    ])
    for (const line of stdout.split('\n')) {
      if (!line.trim()) continue
      const [name, upstream = '', track = '', head = ''] = line.split('\0')
      const ahead = track.match(/ahead (\d+)/)
      const behind = track.match(/behind (\d+)/)
      const isCurrent = head.trim() === '*' || (name === current && !detached)
      local.push({
        name,
        upstream,
        ahead: ahead ? Number(ahead[1]) : 0,
        behind: behind ? Number(behind[1]) : 0,
        gone: /\bgone\b/.test(track),
        current: isCurrent,
      })
    }
  } catch {
    // A repository without commits still returns the branch through symbolic-ref.
  }
  if (current && !local.some((item) => item.name === current)) {
    local.push({
      name: current,
      upstream: '',
      ahead: 0,
      behind: 0,
      gone: false,
      current: true,
    })
  }
  local.sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name))

  const remote = []
  try {
    const { stdout } = await runGit(repo, [
      'for-each-ref',
      '--format=%(refname:short)%00%(symref)',
      'refs/remotes',
    ])
    for (const line of stdout.split('\n')) {
      if (!line.trim()) continue
      const [name, symref = ''] = line.split('\0')
      if (symref.trim()) continue
      const slash = name.indexOf('/')
      if (slash <= 0) continue
      remote.push({
        remote: name.slice(0, slash),
        branch: name.slice(slash + 1),
        full: name,
      })
    }
  } catch {
    // ignore
  }
  remote.sort((a, b) => a.remote.localeCompare(b.remote) || a.branch.localeCompare(b.branch))

  let tagCount = 0
  try {
    const { stdout } = await runGit(repo, ['tag', '--list'])
    tagCount = stdout.split('\n').filter((line) => line.trim()).length
  } catch {
    // ignore
  }

  return {
    current,
    detached,
    headHash,
    local,
    remote,
    remoteNames: [...new Set(remote.map((item) => item.remote))],
    tagCount,
  }
}

const LOG_FORMAT = '%H%x00%h%x00%an%x00%ad%x00%at%x00%D%x00%s%x1e'

function parseRefs(raw) {
  const refs = []
  for (const part of String(raw ?? '').split(',').map((item) => item.trim()).filter(Boolean)) {
    if (part.startsWith('HEAD -> ')) {
      refs.push({ name: part.slice('HEAD -> '.length), type: 'current' })
    } else if (part.startsWith('tag: ')) {
      refs.push({ name: part.slice('tag: '.length), type: 'tag' })
    } else if (part.startsWith('HEAD, ')) {
      continue
    } else if (part === 'HEAD') {
      continue
    } else if (part.includes('/')) {
      refs.push({ name: part, type: 'remote' })
    } else {
      refs.push({ name: part, type: 'local' })
    }
  }
  return refs
}

function parseLog(stdout) {
  const commits = []
  for (const record of stdout.split('\x1e')) {
    if (!record.trim()) continue
    const fields = record.split('\0')
    if (fields.length < 7) continue
    const [hash, short, author, date, timestamp, rawRefs, subject] = fields
    commits.push({
      hash: hash.trim(),
      short: short.trim(),
      author,
      date: date.trim(),
      at: Number(timestamp) || 0,
      refs: parseRefs(rawRefs),
      subject: subject.trim(),
    })
  }
  return commits
}

async function gitLog(repo, extraArgs) {
  try {
    const { stdout } = await runGit(repo, [
      'log',
      '-n',
      '50',
      '--date=short',
      `--pretty=format:${LOG_FORMAT}`,
      ...extraArgs,
    ])
    return parseLog(stdout)
  } catch (error) {
    if (error instanceof GitError && /还没有提交/.test(error.message)) return []
    if (error instanceof GitError && /bad revision|unknown revision|ambiguous argument/i.test(error.message)) return []
    throw error
  }
}

export async function readCommits(repo, query = '') {
  const text = String(query ?? '').trim()
  if (!text) return gitLog(repo, [])
  const merged = new Map()
  const add = (list) => {
    for (const item of list) merged.set(item.hash, item)
  }
  if (/^[0-9a-f]{4,40}$/i.test(text)) {
    try {
      const { stdout } = await runGit(repo, [
        'log',
        '-n',
        '1',
        '--date=short',
        `--pretty=format:${LOG_FORMAT}`,
        text,
        '--',
      ])
      add(parseLog(stdout))
    } catch {
      // not a hash prefix
    }
  }
  try {
    add(await gitLog(repo, ['-i', '--fixed-strings', `--grep=${text}`]))
  } catch {
    // ignore one failing search branch
  }
  try {
    add(await gitLog(repo, ['-i', '--fixed-strings', `--author=${text}`]))
  } catch {
    // ignore
  }
  return [...merged.values()].sort((a, b) => b.at - a.at).slice(0, 50)
}

export async function readCommitDetail(repo, hash) {
  if (!/^[0-9a-f]{4,40}$/i.test(String(hash ?? ''))) {
    throw new GitError('无法读取这条提交')
  }
  const { stdout } = await runGit(repo, [
    'show',
    '--stat=120',
    '--date=short',
    '--format=%H%n%an <%ae>%n%ad%n%s%n%b',
    hash,
    '--',
  ], { maxBuffer: 16 * 1024 * 1024 })
  return stdout.slice(0, 1000)
}

export async function hasStaged(repo) {
  const { stdout } = await runGit(repo, ['diff', '--cached', '--name-only'])
  return stdout.trim().length > 0
}

export async function readCachedDiff(repo, limit = 12_000) {
  const { stdout: names } = await runGit(repo, ['diff', '--cached', '--name-only'])
  const files = names.split('\n').map((line) => line.trim()).filter(Boolean)
  if (files.length === 0) return { files: [], text: '' }
  const { stdout: stat } = await runGit(repo, ['diff', '--cached', '--stat', '--no-color', '--no-ext-diff'])
  const { stdout: diff } = await runGit(repo, [
    'diff',
    '--cached',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
  ], { maxBuffer: 24 * 1024 * 1024 })
  let text = `文件：\n${files.slice(0, 80).map((file) => `- ${file}`).join('\n')}\n`
  if (files.length > 80) text += `- ……还有 ${files.length - 80} 个文件\n`
  text += `\n统计：\n${stat.trim()}\n\n改动：\n${diff.trim()}`
  if (text.length > limit) {
    text = `${text.slice(0, limit)}\n…（改动过大，后面已截断）`
  }
  return { files, text }
}

export async function stage(repo, paths) {
  if (!paths.length) throw new GitError('先选中要暂存的文件')
  await runGit(repo, ['add', '--', ...paths])
}

export async function stageAll(repo) {
  await runGit(repo, ['add', '-A'])
}

export async function unstage(repo, paths) {
  if (!paths.length) throw new GitError('先选中要取消暂存的文件')
  let hasHead = true
  try {
    await runGit(repo, ['rev-parse', '--verify', 'HEAD'])
  } catch {
    hasHead = false
  }
  if (hasHead) {
    await runGit(repo, ['restore', '--staged', '--', ...paths])
  } else {
    await runGit(repo, ['rm', '--cached', '-r', '--ignore-unmatch', '--', ...paths])
  }
}

export async function commit(repo, message) {
  const text = String(message ?? '').trim()
  if (!text) throw new GitError('提交说明不能为空')
  if (!(await hasStaged(repo))) throw new GitError('暂存区为空，先暂存文件')
  await runGit(repo, ['commit', '-m', text], { timeout: 30_000 })
}

export async function checkBranchName(repo, name) {
  const text = String(name ?? '').trim()
  if (!text) throw new GitError('先填写分支名')
  if (text.startsWith('-') || text.length > 200 || /[\s~^:?*[\\]/.test(text) || text.includes('..') || text.includes('@{') || text.endsWith('.lock') || text.endsWith('/') || text.startsWith('/')) {
    throw new GitError('分支名不合法')
  }
  try {
    await runGit(repo, ['check-ref-format', '--branch', text])
  } catch {
    throw new GitError('分支名不合法')
  }
  return text
}

export async function switchBranch(repo, name) {
  const text = String(name ?? '').trim()
  if (!text) throw new GitError('分支名不能为空')
  await runGit(repo, ['switch', text], { timeout: 20_000 })
}

export async function createBranch(repo, name) {
  const text = await checkBranchName(repo, name)
  await runGit(repo, ['switch', '-c', text], { timeout: 20_000 })
  return text
}

export async function checkoutRemote(repo, remote, branch) {
  const localName = String(branch ?? '').trim()
  const remoteName = String(remote ?? '').trim()
  if (!localName || !remoteName) throw new GitError('远程分支信息不完整')
  let exists = false
  try {
    await runGit(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${localName}`])
    exists = true
  } catch {
    exists = false
  }
  if (exists) {
    await runGit(repo, ['switch', localName], { timeout: 20_000 })
    return { local: localName, tracked: false }
  }
  await runGit(repo, ['switch', '-c', localName, '--track', `${remoteName}/${localName}`], { timeout: 20_000 })
  return { local: localName, tracked: true }
}

export async function pull(repo) {
  try {
    await runGit(repo, ['pull', '--ff-only'], { timeout: 60_000 })
  } catch (error) {
    if (error instanceof GitError && /没有配置或没有上游分支|远程仓库没有配置/.test(error.message)) {
      throw new GitError('当前分支还没有设置上游分支')
    }
    throw error
  }
}

export async function push(repo) {
  let hasUpstream = false
  try {
    await runGit(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])
    hasUpstream = true
  } catch {
    hasUpstream = false
  }
  if (hasUpstream) {
    await runGit(repo, ['push'], { timeout: 60_000 })
    return { upstream: true }
  }
  const { stdout: remotesOut } = await runGit(repo, ['remote'])
  const remotes = remotesOut.split('\n').map((line) => line.trim()).filter(Boolean)
  if (remotes.length === 0) throw new GitError('还没有配置远程仓库')
  if (remotes.length > 1) throw new GitError('有多个远程仓库，请先在终端设置上游分支')
  let branch = ''
  try {
    const { stdout } = await runGit(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    branch = stdout.trim()
  } catch {
    throw new GitError('当前不在任何分支上')
  }
  if (!branch) throw new GitError('当前不在任何分支上')
  await runGit(repo, ['push', '-u', remotes[0], branch], { timeout: 60_000 })
  return { upstream: false }
}

export async function readUserIdentity(repo) {
  let name = ''
  let email = ''
  try {
    name = (await runGit(repo, ['config', '--get', 'user.name'])).stdout.trim()
  } catch { /* unset */ }
  try {
    email = (await runGit(repo, ['config', '--get', 'user.email'])).stdout.trim()
  } catch { /* unset */ }
  return { name, email, missing: !name || !email }
}

export async function setUserIdentity(repo, name, email) {
  const userName = String(name ?? '').trim()
  const userEmail = String(email ?? '').trim()
  if (!userName) throw new GitError('用户名不能为空')
  if (!userEmail) throw new GitError('邮箱不能为空')
  if (/[\r\n]/.test(userName) || /[\r\n]/.test(userEmail)) throw new GitError('用户名和邮箱不能换行')
  await runGit(repo, ['config', '--local', 'user.name', userName])
  await runGit(repo, ['config', '--local', 'user.email', userEmail])
}

export async function readRemotes(repo) {
  try {
    const { stdout } = await runGit(repo, ['remote', '-v'])
    const map = new Map()
    for (const line of stdout.split('\n')) {
      const match = line.match(/^(\S+)\t(.+) \((fetch|push)\)$/)
      if (!match) continue
      const [, name, url, kind] = match
      if (!map.has(name)) map.set(name, { name, url: '', pushUrl: '' })
      const item = map.get(name)
      if (kind === 'fetch') item.url = url
      else item.pushUrl = url
    }
    return [...map.values()].map((item) => ({
      name: item.name,
      url: item.url || item.pushUrl,
      pushUrl: item.pushUrl && item.pushUrl !== (item.url || item.pushUrl) ? item.pushUrl : '',
    }))
  } catch {
    return []
  }
}

export async function saveRemote(repo, rawName, rawUrl) {
  const name = String(rawName ?? '').trim()
  const url = String(rawUrl ?? '').trim()
  if (!name) throw new GitError('远程名称不能为空')
  if (name.length > 100 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
    throw new GitError('远程名称只能用字母、数字和 . _ -')
  }
  if (!url) throw new GitError('远程地址不能为空')
  if (url.length > 1000 || /[\r\n]/.test(url) || url.startsWith('-')) {
    throw new GitError('远程地址不合法')
  }
  const existing = await readRemotes(repo)
  const found = existing.find((item) => item.name === name)
  if (found) {
    if (found.url === url) return { name, url, created: false, changed: false }
    await runGit(repo, ['remote', 'set-url', name, url])
    return { name, url, created: false, changed: true }
  }
  await runGit(repo, ['remote', 'add', name, url])
  return { name, url, created: true, changed: true }
}

export async function removeRemote(repo, rawName) {
  const name = String(rawName ?? '').trim()
  if (!name) throw new GitError('先选择一个远程仓库')
  const existing = await readRemotes(repo)
  if (!existing.some((item) => item.name === name)) throw new GitError('没有这个远程仓库')
  await runGit(repo, ['remote', 'remove', name])
  return name
}

export async function readHeadShorthand(repo) {
  try {
    const { stdout } = await runGit(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    return stdout.trim()
  } catch {
    return ''
  }
}
