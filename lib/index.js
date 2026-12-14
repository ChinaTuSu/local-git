import * as git from './git.js'
import * as repoStore from './repos.js'
import * as store from './store.js'
import { buildView, buildFallbackView } from './view.js'
import { generateCommitMessage } from './aicommit.js'

export const name = 'local-git'

let state = repoStore.loadState()
const subscribers = new Set()
let scanPromise = null
let lastScanAt = 0
const remoteDeleteConfirm = new Map()

const MAX_FILES_PER_LIST = 10
const MAX_BRANCHES = 10
const MAX_COMMITS = 12
const MAX_REPOS = 12

function toastText(value) {
  const chars = Array.from(String(value ?? ''))
  return chars.slice(0, 40).join('')
}

function short(value, max = 200) {
  const text = String(value ?? '')
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text
}

function isEnglish(locale) {
  return String(locale ?? '').startsWith('en')
}

function describeError(error, fallback) {
  if (error?.friendly && error.message) return error.message
  return fallback || '操作失败，请稍后再试'
}

function repoName(repoPath) {
  if (!repoPath) return ''
  const parts = String(repoPath).split('/').filter(Boolean)
  return parts[parts.length - 1] || repoPath
}

function hasComponent(caps, component) {
  const list = caps?.components
  if (Array.isArray(list)) return list.includes(component)
  if (list instanceof Set) return list.has(component)
  if (list && typeof list.has === 'function') return list.has(component)
  return false
}

function withPlaceholder(items, placeholder) {
  if (items.length > 0) return items
  return [placeholder]
}

function truncateRows(rows, total, message) {
  if (total <= rows.length) return rows
  return [...rows, { title: message, icon: 'info', tone: 'muted' }]
}

function emptyData(locale) {
  const en = isEnglish(locale)
  const t = (zh, english) => (en ? english : zh)
  return {
    repo: state.currentRepo || '',
    repoSummary: t('还没有选择仓库', 'No repository selected'),
    currentBranch: '',
    statusCallout: t('还没有选择仓库，在「仓库」页添加一个 Git 仓库。', 'No repository selected yet. Add one in the Repositories tab.'),
    statusTone: 'info',
    counts: { staged: 0, modified: 0, untracked: 0 },
    stagedFiles: [],
    modifiedFiles: [],
    untrackedFiles: [],
    stageSelectedLabel: t('暂存所选', 'Stage selected'),
    commitHint: '',
    branchCallout: '',
    branchTone: 'info',
    branchCounts: { local: 0, remote: 0, tags: 0 },
    localBranches: [],
    remoteBranches: [],
    commitCountText: '',
    commitList: [],
    commitDetailText: '',
    repos: [],
    repoInfoText: t('还没有选择仓库', 'No repository selected'),
    remoteList: [],
    identityHint: '',
    identityTone: 'info',
    form: {
      commitMessage: '',
      branchName: '',
      repoPath: '',
      search: '',
      authorName: '',
      authorEmail: '',
      remoteName: '',
      remoteUrl: '',
    },
  }
}

async function scanOnce(force = false) {
  if (scanPromise) return scanPromise
  if (!force && Date.now() - lastScanAt < 30_000) return state.repos
  scanPromise = (async () => {
    let found = []
    try {
      found = await repoStore.discoverRepos()
    } catch {
      found = []
    }
    lastScanAt = Date.now()
    const merged = [...new Set([...state.repos, ...found])]
    const changed = merged.length !== state.repos.length || merged.some((item, index) => item !== state.repos[index])
    state.repos = merged
    if (!state.currentRepo && merged.length > 0) {
      state.currentRepo = found[0] || merged[0]
    }
    if (changed || !state.currentRepo) repoStore.saveState(state)
    return found
  })()
  try {
    return await scanPromise
  } finally {
    scanPromise = null
  }
}

async function buildData(scope, caps) {
  const locale = caps?.locale
  const en = isEnglish(locale)
  const t = (zh, english) => (en ? english : zh)
  const data = emptyData(locale)
  const repo = state.currentRepo

  const knownRepos = [...new Set([...(state.repos || []), ...(repo ? [repo] : [])])]
  const orderedRepos = [...new Set([...(repo ? [repo] : []), ...knownRepos])]
  const repoRows = orderedRepos.slice(0, MAX_REPOS).map((item) => ({
    title: short(repoName(item), 80),
    subtitle: short(item, 160),
    icon: item === repo ? 'check' : 'folder',
    ...(item === repo ? { tone: 'info' } : {}),
    ...(item === repo ? {} : { action: { id: 'pickRepo', args: { path: item } } }),
  }))
  data.repos = withPlaceholder(
    truncateRows(
      repoRows,
      orderedRepos.length,
      t(`还有 ${orderedRepos.length - repoRows.length} 个仓库未显示`, `${orderedRepos.length - repoRows.length} more repositories`),
    ),
    { title: t('还没有发现仓库', 'No repositories found yet'), subtitle: t('在下面填写仓库路径，或先克隆一个仓库', 'Enter a repository path below, or clone one first'), icon: 'info' },
  )

  if (!repo) {
    data.statusCallout = t('还没有选择仓库。', 'No repository selected yet.')
    data.commitHint = t('先选择仓库。', 'Choose a repository first.')
    data.branchCallout = t('先选择仓库。', 'Choose a repository first.')
    data.commitCountText = t('没有提交记录', 'No commits')
    data.commitList = withPlaceholder([], { title: t('先选择仓库', 'Choose a repository first'), icon: 'info' })
    data.commitDetailText = t('先选择仓库', 'Choose a repository first')
    data.localBranches = withPlaceholder([], { title: t('先选择仓库', 'Choose a repository first'), icon: 'info' })
    data.remoteBranches = withPlaceholder([], { title: t('先选择仓库', 'Choose a repository first'), icon: 'info' })
    data.stagedFiles = withPlaceholder([], { title: t('先选择仓库', 'Choose a repository first'), icon: 'info' })
    data.modifiedFiles = withPlaceholder([], { title: t('先选择仓库', 'Choose a repository first'), icon: 'info' })
    data.untrackedFiles = withPlaceholder([], { title: t('先选择仓库', 'Choose a repository first'), icon: 'info' })
    data.repoInfoText = t('还没有选择仓库', 'No repository selected')
    data.remoteList = withPlaceholder([], { title: t('先选择仓库', 'Choose a repository first'), icon: 'info' })
    data.identityHint = t('选择仓库后可以查看和设置作者信息。', 'Choose a repository to see its author settings.')
    return data
  }

  let validated
  try {
    validated = await repoStore.validateRepoPath(repo)
  } catch (error) {
    const message = describeError(error, t('这个仓库不见了，请重新选择', 'This repository is unavailable'))
    data.repo = repo
    data.repoSummary = `${repoName(repo)} · ${repo}`
    data.statusCallout = message
    data.statusTone = 'bad'
    data.commitHint = message
    data.branchCallout = message
    data.branchTone = 'bad'
    data.commitCountText = t('无法读取提交记录', 'Cannot read commits')
    data.commitList = withPlaceholder([], { title: message, icon: 'warning', tone: 'bad' })
    data.commitDetailText = message
    data.stagedFiles = withPlaceholder([], { title: message, icon: 'warning', tone: 'bad' })
    data.modifiedFiles = withPlaceholder([], { title: message, icon: 'warning', tone: 'bad' })
    data.untrackedFiles = withPlaceholder([], { title: message, icon: 'warning', tone: 'bad' })
    data.localBranches = withPlaceholder([], { title: message, icon: 'warning', tone: 'bad' })
    data.remoteBranches = withPlaceholder([], { title: message, icon: 'warning', tone: 'bad' })
    data.repoInfoText = `${t('路径', 'Path')}：${repo}\n${message}`
    data.remoteList = withPlaceholder([], { title: message, icon: 'warning', tone: 'bad' })
    data.identityHint = message
    data.identityTone = 'bad'
    return data
  }

  if (validated !== repo) {
    state.currentRepo = validated
    repoStore.saveState(state)
  }
  const currentRepo = validated

  const draft = store.getDraft(currentRepo)
  const detailHash = store.getDetailHash(currentRepo)

  let status = null
  let branches = null
  let commits = []
  let identity = { name: '', email: '', missing: true }
  let remotes = []
  const [statusResult, branchResult, commitResult, identityResult, remotesResult] = await Promise.allSettled([
    git.readStatus(currentRepo),
    git.readBranches(currentRepo),
    git.readCommits(currentRepo, draft.search),
    git.readUserIdentity(currentRepo),
    git.readRemotes(currentRepo),
  ])
  if (statusResult.status === 'fulfilled') status = statusResult.value
  if (branchResult.status === 'fulfilled') branches = branchResult.value
  if (commitResult.status === 'fulfilled') commits = commitResult.value
  if (identityResult.status === 'fulfilled') identity = identityResult.value
  if (remotesResult.status === 'fulfilled') remotes = remotesResult.value

  if (identity.name && !draft.authorName) draft.authorName = identity.name
  if (identity.email && !draft.authorEmail) draft.authorEmail = identity.email

  const statusError = statusResult.status === 'rejected'
    ? describeError(statusResult.reason, t('读取工作区状态失败', 'Could not read the working tree'))
    : ''

  data.repo = currentRepo
  data.currentBranch = branches?.current || status?.current || ''
  data.repoSummary = `${repoName(currentRepo)} · ${currentRepo}`

  if (status) {
    const selected = store.pruneSelection(currentRepo, [
      ...status.unstaged.map((item) => item.path),
      ...status.untracked.map((item) => item.path),
    ])
    data.counts = {
      staged: status.staged.length,
      modified: status.unstaged.length,
      untracked: status.untracked.length,
    }
    const trackingParts = []
    if (status.detached) trackingParts.push(t('分离 HEAD', 'detached HEAD'))
    else if (status.upstream) trackingParts.push(t(`跟踪 ${status.upstream}`, `tracking ${status.upstream}`))
    else trackingParts.push(t('没有上游分支', 'no upstream'))
    if (status.ahead) trackingParts.push(t(`领先 ${status.ahead}`, `${status.ahead} ahead`))
    if (status.behind) trackingParts.push(t(`落后 ${status.behind}`, `${status.behind} behind`))
    const tracking = trackingParts.join(' · ')
    data.statusCallout = status.clean
      ? t(`工作区干净，没有改动（${tracking}）`, `Working tree clean (${tracking})`)
      : t(
          `已暂存 ${status.staged.length}，已修改 ${status.unstaged.length}，未跟踪 ${status.untracked.length}（${tracking}）`,
          `${status.staged.length} staged, ${status.unstaged.length} modified, ${status.untracked.length} untracked (${tracking})`,
        )
    data.statusTone = status.clean ? 'good' : 'info'

    const stagedRows = status.staged.slice(0, MAX_FILES_PER_LIST).map((item) => ({
      title: short(item.path, 100),
      subtitle: item.original ? `${item.label} · ${short(item.original, 60)}` : item.label,
      icon: 'check',
      tone: 'good',
      action: { id: 'unstage', args: { path: item.path } },
    }))
    data.stagedFiles = withPlaceholder(
      truncateRows(stagedRows, status.staged.length, t(`还有 ${status.staged.length - stagedRows.length} 个暂存文件未显示`, `${status.staged.length - stagedRows.length} more staged files`)),
      { title: t('暂存区为空', 'Nothing staged'), subtitle: t('点选下面的文件，再点“暂存所选”', 'Pick files below, then tap Stage selected'), icon: 'info' },
    )

    const modifiedRows = status.unstaged.slice(0, MAX_FILES_PER_LIST).map((item) => {
      const chosen = selected.has(item.path)
      return {
        title: short(item.path, 100),
        subtitle: `${item.label}${chosen ? t(' · 已选', ' · selected') : ''}`,
        icon: chosen ? 'check' : 'add',
        ...(chosen ? { tone: 'info' } : {}),
        action: { id: 'toggleSelect', args: { path: item.path } },
      }
    })
    data.modifiedFiles = withPlaceholder(
      truncateRows(modifiedRows, status.unstaged.length, t(`还有 ${status.unstaged.length - modifiedRows.length} 个修改文件未显示`, `${status.unstaged.length - modifiedRows.length} more modified files`)),
      { title: t('没有未暂存的修改', 'No unstaged changes'), icon: 'check', tone: 'good' },
    )

    const untrackedRows = status.untracked.slice(0, MAX_FILES_PER_LIST).map((item) => {
      const chosen = selected.has(item.path)
      return {
        title: short(item.path, 100),
        subtitle: `${t('新文件', 'New file')}${chosen ? t(' · 已选', ' · selected') : ''}`,
        icon: chosen ? 'check' : 'add',
        ...(chosen ? { tone: 'info' } : {}),
        action: { id: 'toggleSelect', args: { path: item.path } },
      }
    })
    data.untrackedFiles = withPlaceholder(
      truncateRows(untrackedRows, status.untracked.length, t(`还有 ${status.untracked.length - untrackedRows.length} 个未跟踪文件未显示`, `${status.untracked.length - untrackedRows.length} more untracked files`)),
      { title: t('没有未跟踪文件', 'No untracked files'), icon: 'check', tone: 'good' },
    )
    data.stageSelectedLabel = selected.size > 0
      ? t(`暂存所选 (${selected.size})`, `Stage selected (${selected.size})`)
      : t('暂存所选', 'Stage selected')
    data.commitHint = status.staged.length > 0
      ? t('AI 帮写会读取已暂存的改动并消耗一次模型额度；生成后请检查再提交。', 'AI write reads the staged diff and uses one model request; check the result before committing.')
      : t('暂存区为空，先点选文件并暂存，或点“暂存全部”。', 'Nothing is staged yet. Select files and stage them, or tap Stage all.')
    data.branchCallout = status.detached
      ? t('当前处于分离 HEAD 状态，不能直接提交到分支。', 'HEAD is detached; switch to a branch before committing.')
      : branches?.current || status.current
        ? t(`当前分支：${branches?.current || status.current}`, `Current branch: ${branches?.current || status.current}`)
        : t('还没有分支', 'No branch yet')
    data.branchTone = status.detached ? 'warn' : 'info'
  } else {
    data.statusCallout = statusError
    data.statusTone = 'bad'
    data.commitHint = statusError
    data.branchCallout = statusError
    data.branchTone = 'bad'
    data.stagedFiles = withPlaceholder([], { title: statusError, icon: 'warning', tone: 'bad' })
    data.modifiedFiles = withPlaceholder([], { title: statusError, icon: 'warning', tone: 'bad' })
    data.untrackedFiles = withPlaceholder([], { title: statusError, icon: 'warning', tone: 'bad' })
    data.stageSelectedLabel = t('暂存所选', 'Stage selected')
  }

  if (branches) {
    data.branchCounts = {
      local: branches.local.length,
      remote: branches.remote.length,
      tags: branches.tagCount,
    }
    if (!data.branchCallout || data.branchCallout === t('还没有分支', 'No branch yet')) {
      if (branches.detached) {
        data.branchCallout = t(`分离 HEAD：${branches.headHash || ''}`, `Detached HEAD: ${branches.headHash || ''}`)
        data.branchTone = 'warn'
      } else if (branches.current) {
        data.branchCallout = t(`当前分支：${branches.current}`, `Current branch: ${branches.current}`)
      }
    }
    const localRows = branches.local.slice(0, MAX_BRANCHES).map((item) => {
      const bits = []
      if (item.current) bits.push(t('当前分支', 'current'))
      if (item.upstream) bits.push(t(`跟踪 ${item.upstream}`, `tracking ${item.upstream}`))
      else if (!item.current) bits.push(t('没有上游', 'no upstream'))
      if (item.gone) bits.push(t('上游已删除', 'upstream gone'))
      if (item.ahead) bits.push(t(`领先 ${item.ahead}`, `${item.ahead} ahead`))
      if (item.behind) bits.push(t(`落后 ${item.behind}`, `${item.behind} behind`))
      return {
        title: short(item.name, 100),
        subtitle: bits.join(' · '),
        icon: item.current ? 'check' : 'fork',
        ...(item.current ? { tone: 'info' } : {}),
        ...(item.current ? {} : { action: { id: 'switchBranch', args: { name: item.name } } }),
      }
    })
    data.localBranches = withPlaceholder(
      truncateRows(localRows, branches.local.length, t(`还有 ${branches.local.length - localRows.length} 个本地分支未显示`, `${branches.local.length - localRows.length} more local branches`)),
      { title: t('还没有本地分支', 'No local branches'), icon: 'info' },
    )

    const localNames = new Set(branches.local.map((item) => item.name))
    const remoteRows = []
    let shownRemote = 0
    for (const remote of branches.remoteNames) {
      remoteRows.push({ title: remote, subtitle: t('远程', 'remote'), icon: 'cloud', tone: 'muted' })
      for (const item of branches.remote.filter((entry) => entry.remote === remote)) {
        if (shownRemote >= MAX_BRANCHES) break
        shownRemote += 1
        remoteRows.push({
          title: `  ${short(item.branch, 90)}`,
          subtitle: localNames.has(item.branch)
            ? t('切到本地同名分支', 'Switch to the local branch')
            : t('点按创建本地分支并切换', 'Tap to check out locally'),
          icon: 'downloads',
          action: { id: 'checkoutRemote', args: { remote: item.remote, branch: item.branch } },
        })
      }
      if (shownRemote >= MAX_BRANCHES) break
    }
    const remoteTotal = branches.remote.length
    data.remoteBranches = withPlaceholder(
      truncateRows(remoteRows, remoteTotal + branches.remoteNames.length, t(`还有 ${Math.max(0, remoteTotal - shownRemote)} 个远程分支未显示`, `${Math.max(0, remoteTotal - shownRemote)} more remote branches`)),
      { title: t('没有远程分支', 'No remote branches'), subtitle: t('点“推送”可把当前分支推到远程', 'Use Push to publish the current branch'), icon: 'info' },
    )
  } else {
    const message = describeError(branchResult.reason, t('读取分支失败', 'Could not read branches'))
    data.branchCallout = message
    data.branchTone = 'bad'
    data.localBranches = withPlaceholder([], { title: message, icon: 'warning', tone: 'bad' })
    data.remoteBranches = withPlaceholder([], { title: message, icon: 'warning', tone: 'bad' })
  }

  if (commitResult.status === 'fulfilled') {
    const query = draft.search.trim()
    data.commitCountText = query
      ? t(`找到 ${commits.length} 条提交（最多显示 ${MAX_COMMITS} 条）`, `${commits.length} commits found (up to ${MAX_COMMITS} shown)`)
      : t(`最近 ${commits.length} 条提交`, `Latest ${commits.length} commits`)
    const rows = commits.slice(0, MAX_COMMITS).map((item) => {
      const refs = item.refs
        .map((ref) => {
          if (ref.type === 'tag') return `tag:${ref.name}`
          if (ref.type === 'current') return `● ${ref.name}`
          return ref.name
        })
        .join(' · ')
      const chosen = detailHash === item.hash
      return {
        title: short(item.subject || '(无提交说明)', 80),
        subtitle: `${item.short} · ${short(item.author, 40)} · ${item.date}`,
        ...(refs ? { trailing: short(refs, 40) } : {}),
        icon: chosen ? 'check' : 'note',
        ...(chosen ? { tone: 'info' } : {}),
        action: { id: 'showCommit', args: { hash: item.hash } },
      }
    })
    data.commitList = withPlaceholder(
      rows,
      { title: query ? t('没有匹配的提交', 'No matching commits') : t('还没有提交记录', 'No commits yet'), subtitle: query ? '' : t('暂存文件并提交后会出现在这里', 'Commits will appear here after you commit'), icon: 'info' },
    )
  } else {
    const message = describeError(commitResult.reason, t('读取提交记录失败', 'Could not read commits'))
    data.commitCountText = message
    data.commitList = withPlaceholder([], { title: message, icon: 'warning', tone: 'bad' })
  }

  if (detailHash) {
    try {
      data.commitDetailText = await git.readCommitDetail(currentRepo, detailHash)
    } catch (error) {
      data.commitDetailText = describeError(error, t('读取提交详情失败', 'Could not read commit details'))
    }
  } else {
    data.commitDetailText = t('点按上面的一条提交，查看完整说明和改动文件。', 'Tap a commit above to see its full message and changed files.')
  }

  data.repoInfoText = t(
    `路径：${currentRepo}\n远程：${remotes.length ? remotes.map((item) => item.name).join('、') : '无'}\n作者：${identity.name || '未设置'} <${identity.email || '未设置'}>`,
    `Path: ${currentRepo}\nRemotes: ${remotes.length ? remotes.map((item) => item.name).join(', ') : 'none'}\nAuthor: ${identity.name || 'unset'} <${identity.email || 'unset'}>`,
  )
  data.remoteList = withPlaceholder(
    truncateRows(
      remotes.slice(0, 10).map((item) => ({
        title: short(item.name, 60),
        subtitle: short(item.pushUrl ? `${item.url}（推送：${item.pushUrl}）` : item.url, 160),
        icon: 'cloud',
        action: { id: 'editRemote', args: { name: item.name } },
      })),
      remotes.length,
      t(`还有 ${remotes.length - 10} 个远程未显示`, `${remotes.length - 10} more remotes`),
    ),
    { title: t('还没有配置远程仓库', 'No remote configured'), subtitle: t('在下面填名称和地址添加，例如 origin', 'Fill name and URL below, e.g. origin'), icon: 'info' },
  )
  data.identityHint = identity.missing
    ? t('还没有设置 Git 用户名和邮箱，提交前需要填一下（只写入这个仓库的本地配置）。', 'Git user name and email are not set. Fill them in before committing (saved only in this repository).')
    : t(`当前作者：${identity.name} <${identity.email}>`, `Current author: ${identity.name} <${identity.email}>`)
  data.identityTone = identity.missing ? 'warn' : 'info'

  data.form = {
    commitMessage: draft.commitMessage,
    branchName: draft.branchName,
    repoPath: draft.repoPath,
    search: draft.search,
    authorName: draft.authorName,
    authorEmail: draft.authorEmail,
    remoteName: draft.remoteName,
    remoteUrl: draft.remoteUrl,
  }
  return data
}

async function emitTo(subscriber) {
  if (subscriber.closed) return
  const seq = ++subscriber.seq
  let data
  try {
    data = await buildData(subscriber.scope, subscriber.caps)
  } catch {
    data = emptyData(subscriber.caps?.locale)
  }
  if (subscriber.closed || seq !== subscriber.seq) return
  subscriber.emit(data)
}

async function emitAll() {
  await Promise.all([...subscribers].map((subscriber) => emitTo(subscriber)))
}

function deferred(label, work, timeoutMs = 60_000) {
  return {
    pending: { label, timeoutMs },
    result: async (signal) => {
      try {
        return await work(signal)
      } catch (error) {
        return { toast: toastText(describeError(error)) }
      }
    },
  }
}

function formValues(event) {
  return event?.value?.values ?? {}
}

function fromEvent(event, key) {
  const value = event?.value
  if (!value || typeof value !== 'object') return undefined
  if (key === 'path' && typeof value.value === 'string') return value.value
  if (key === 'path' && typeof value.path === 'string') return value.path
  if (typeof value[key] === 'string') return value[key]
  return undefined
}

export function apply(ctx) {
  ctx.inject(['dshGo'], (ctx) => {
    const currentLocale = (event) => event?.locale || 'zh-CN'
    const t = (event, zh, en) => (isEnglish(currentLocale(event)) ? en : zh)

    ctx.dshGo.panel('git', {
      view: (_scope, caps) => {
        const supported = hasComponent(caps, 'tabs') && hasComponent(caps, 'form') && hasComponent(caps, 'textField')
        return supported ? buildView(caps?.locale) : buildFallbackView(caps?.locale)
      },
      data: (scope, emit, caps) => {
        const subscriber = { scope, caps, emit, seq: 0, closed: false }
        subscribers.add(subscriber)
        void (async () => {
          await emitTo(subscriber)
          if (!state.currentRepo) {
            try {
              await scanOnce(false)
              await emitAll()
            } catch {
              // ignore
            }
          }
        })()
        const timer = setInterval(() => {
          void emitTo(subscriber)
        }, 5000)
        if (Date.now() - lastScanAt > 60_000) {
          void scanOnce(false).then(() => emitAll()).catch(() => {})
        }
        return () => {
          subscriber.closed = true
          clearInterval(timer)
          subscribers.delete(subscriber)
        }
      },
      actions: {
        pickRepo: (scope, event) => {
          const path = fromEvent(event, 'path') || fromEvent(event, 'value')
          if (!path) return undefined
          return deferred(t(event, '正在切换仓库', 'Switching'), async () => {
            const canonical = await repoStore.validateRepoPath(path)
            if (state.currentRepo === canonical) {
              return { toast: toastText(t(event, '已经在用这个仓库', 'Already using this repository')) }
            }
            state.currentRepo = canonical
            if (!state.repos.includes(canonical)) state.repos.push(canonical)
            repoStore.saveState(state)
            await emitAll()
            return { toast: toastText(t(event, '已切换仓库', 'Repository switched')) }
          })
        },
        toggleSelect: (scope, event) => {
          const path = fromEvent(event, 'path')
          if (!path || !state.currentRepo) return undefined
          store.toggleSelection(state.currentRepo, path)
          void emitAll()
          return undefined
        },
        stageSelected: (scope, event) => deferred(t(event, '正在暂存', 'Staging'), async () => {
          const repo = state.currentRepo
          if (!repo) return { toast: toastText(t(event, '先选择仓库', 'Choose a repository first')) }
          const paths = [...store.selectedSet(repo)]
          if (paths.length === 0) return { toast: toastText(t(event, '先选中要暂存的文件', 'Select files to stage first')) }
          await store.withRepoLock(repo, () => git.stage(repo, paths))
          store.clearSelected(repo, paths)
          await emitAll()
          return { toast: toastText(t(event, `已暂存 ${paths.length} 个文件`, `Staged ${paths.length} files`)) }
        }),
        stageAll: (scope, event) => deferred(t(event, '正在暂存', 'Staging'), async () => {
          const repo = state.currentRepo
          if (!repo) return { toast: toastText(t(event, '先选择仓库', 'Choose a repository first')) }
          await store.withRepoLock(repo, () => git.stageAll(repo))
          store.clearSelected(repo)
          await emitAll()
          return { toast: toastText(t(event, '已暂存全部改动', 'Staged all changes')) }
        }),
        unstage: (scope, event) => deferred(t(event, '正在取消暂存', 'Unstaging'), async () => {
          const repo = state.currentRepo
          const path = fromEvent(event, 'path')
          if (!repo || !path) return { toast: toastText(t(event, '没有选中文件', 'No file selected')) }
          await store.withRepoLock(repo, () => git.unstage(repo, [path]))
          store.clearSelected(repo, [path])
          await emitAll()
          return { toast: toastText(t(event, '已取消暂存', 'Unstaged')) }
        }),
        commit: (scope, event) => deferred(t(event, '正在提交', 'Committing'), async () => {
          const repo = state.currentRepo
          if (!repo) return { toast: toastText(t(event, '先选择仓库', 'Choose a repository first')) }
          const values = formValues(event)
          const message = String(values['data.form.commitMessage'] ?? store.getDraft(repo).commitMessage ?? '')
          if (!message.trim()) return { toast: toastText(t(event, '提交说明不能为空', 'Commit message is empty')) }
          if (!(await git.hasStaged(repo))) return { toast: toastText(t(event, '暂存区为空，先暂存文件', 'Stage files first')) }
          await store.withRepoLock(repo, () => git.commit(repo, message))
          const draft = store.getDraft(repo)
          draft.commitMessage = ''
          await emitAll()
          return { toast: toastText(t(event, '已提交', 'Committed')) }
        }),
        aiCommit: (scope, event) => deferred(t(event, 'AI 正在写', 'AI writing'), async (signal) => {
          const repo = state.currentRepo
          if (!repo) return { toast: toastText(t(event, '先选择仓库', 'Choose a repository first')) }
          const draft = store.getDraft(repo)
          const text = await generateCommitMessage(ctx, repo, { signal, locale: currentLocale(event) })
          draft.commitMessage = text
          await emitAll()
          return {
            patch: { form: { commitMessage: text } },
            toast: toastText(t(event, '提交说明已生成，请检查', 'Commit message ready — review it')),
          }
        }, 60_000),
        switchBranch: (scope, event) => deferred(t(event, '正在切换分支', 'Switching branch'), async () => {
          const repo = state.currentRepo
          const branchName = fromEvent(event, 'name')
          if (!repo || !branchName) return { toast: toastText(t(event, '没有选中分支', 'No branch selected')) }
          await store.withRepoLock(repo, () => git.switchBranch(repo, branchName))
          await emitAll()
          return { toast: toastText(t(event, `已切换到 ${branchName}`, `Switched to ${branchName}`)) }
        }),
        checkoutRemote: (scope, event) => deferred(t(event, '正在切换分支', 'Switching branch'), async () => {
          const repo = state.currentRepo
          const remote = fromEvent(event, 'remote')
          const branchName = fromEvent(event, 'branch')
          if (!repo || !remote || !branchName) return { toast: toastText(t(event, '远程分支信息不完整', 'Remote branch is incomplete')) }
          await store.withRepoLock(repo, () => git.checkoutRemote(repo, remote, branchName))
          await emitAll()
          return { toast: toastText(t(event, `已切换到 ${branchName}`, `Switched to ${branchName}`)) }
        }),
        createBranch: (scope, event) => deferred(t(event, '正在新建分支', 'Creating branch'), async () => {
          const repo = state.currentRepo
          if (!repo) return { toast: toastText(t(event, '先选择仓库', 'Choose a repository first')) }
          const values = formValues(event)
          const name = String(values['data.form.branchName'] ?? '').trim()
          const created = await store.withRepoLock(repo, () => git.createBranch(repo, name))
          store.getDraft(repo).branchName = ''
          await emitAll()
          return { toast: toastText(t(event, `已新建并切换到 ${created}`, `Created and switched to ${created}`)) }
        }),
        search: (scope, event) => {
          const repo = state.currentRepo
          if (!repo) return undefined
          const value = String(event?.value?.value ?? '')
          store.getDraft(repo).search = value
          void emitAll()
          return undefined
        },
        showCommit: (scope, event) => deferred(t(event, '正在读取', 'Loading'), async () => {
          const repo = state.currentRepo
          const hash = fromEvent(event, 'hash')
          if (!repo || !hash) return { toast: toastText(t(event, '没有选中提交', 'No commit selected')) }
          store.setDetailHash(repo, hash)
          await emitAll()
          return { toast: toastText(t(event, '已读取提交详情', 'Commit details loaded')) }
        }),
        addRepo: (scope, event) => deferred(t(event, '正在添加仓库', 'Adding repository'), async () => {
          const values = formValues(event)
          const input = String(values['data.form.repoPath'] ?? '').trim()
          if (!input) return { toast: toastText(t(event, '先填写仓库路径', 'Enter a repository path')) }
          const canonical = await repoStore.validateRepoPath(input)
          if (!state.repos.includes(canonical)) state.repos.push(canonical)
          state.currentRepo = canonical
          const draft = store.getDraft(canonical)
          draft.repoPath = ''
          repoStore.saveState(state)
          await emitAll()
          return { toast: toastText(t(event, '已添加并切换仓库', 'Repository added')) }
        }),
        saveIdentity: (scope, event) => deferred(t(event, '正在保存作者', 'Saving author'), async () => {
          const repo = state.currentRepo
          if (!repo) return { toast: toastText(t(event, '先选择仓库', 'Choose a repository first')) }
          const values = formValues(event)
          const name = String(values['data.form.authorName'] ?? '').trim()
          const email = String(values['data.form.authorEmail'] ?? '').trim()
          await store.withRepoLock(repo, () => git.setUserIdentity(repo, name, email))
          const draft = store.getDraft(repo)
          draft.authorName = name
          draft.authorEmail = email
          await emitAll()
          return { toast: toastText(t(event, '作者信息已保存', 'Author saved')) }
        }),
        editRemote: (scope, event) => deferred(t(event, '正在读取', 'Loading'), async () => {
          const repo = state.currentRepo
          const name = fromEvent(event, 'name')
          if (!repo || !name) return { toast: toastText(t(event, '没有选中远程仓库', 'No remote selected')) }
          const remotes = await git.readRemotes(repo)
          const found = remotes.find((item) => item.name === name)
          if (!found) return { toast: toastText(t(event, '这个远程已经不存在', 'That remote no longer exists')) }
          const draft = store.getDraft(repo)
          draft.remoteName = found.name
          draft.remoteUrl = found.url
          await emitAll()
          return { toast: toastText(t(event, '已填到表单，可修改或删除', 'Loaded into the form')) }
        }),
        saveRemote: (scope, event) => deferred(t(event, '正在保存远程', 'Saving remote'), async () => {
          const repo = state.currentRepo
          if (!repo) return { toast: toastText(t(event, '先选择仓库', 'Choose a repository first')) }
          const values = formValues(event)
          const name = String(values['data.form.remoteName'] ?? '').trim()
          const url = String(values['data.form.remoteUrl'] ?? '').trim()
          const result = await store.withRepoLock(repo, () => git.saveRemote(repo, name, url))
          const draft = store.getDraft(repo)
          draft.remoteName = result.name
          draft.remoteUrl = result.url
          remoteDeleteConfirm.delete(repo)
          await emitAll()
          if (result.created) return { toast: toastText(t(event, `已添加远程 ${result.name}`, `Added remote ${result.name}`)) }
          if (result.changed) return { toast: toastText(t(event, `已更新远程 ${result.name}`, `Updated remote ${result.name}`)) }
          return { toast: toastText(t(event, '远程地址没有变化', 'Remote URL unchanged')) }
        }),
        removeRemote: (scope, event) => {
          const repo = state.currentRepo
          if (!repo) return { toast: toastText(t(event, '先选择仓库', 'Choose a repository first')) }
          const draft = store.getDraft(repo)
          const name = String(draft.remoteName ?? '').trim()
          if (!name) return { toast: toastText(t(event, '先点上面的远程仓库填到表单', 'Tap a remote above to fill the form')) }
          const now = Date.now()
          const armed = remoteDeleteConfirm.get(repo)
          if (!armed || armed.name !== name || now - armed.at > 10_000) {
            remoteDeleteConfirm.set(repo, { name, at: now })
            return { toast: toastText(t(event, '再点一次确认删除', 'Tap remove again to confirm')) }
          }
          remoteDeleteConfirm.delete(repo)
          return deferred(t(event, '正在删除远程', 'Removing remote'), async () => {
            await store.withRepoLock(repo, () => git.removeRemote(repo, name))
            const current = store.getDraft(repo)
            current.remoteName = ''
            current.remoteUrl = ''
            await emitAll()
            return { toast: toastText(t(event, '已删除远程配置', 'Remote removed')) }
          })
        },
        rescan: (scope, event) => deferred(t(event, '正在扫描仓库', 'Scanning'), async () => {
          const found = await scanOnce(true)
          await emitAll()
          return { toast: toastText(t(event, `找到 ${found.length} 个仓库`, `Found ${found.length} repositories`)) }
        }),
        refreshAll: (scope, event) => deferred(t(event, '正在刷新', 'Refreshing'), async () => {
          await emitAll()
          return { toast: toastText(t(event, '已刷新', 'Refreshed')) }
        }),
        pull: (scope, event) => deferred(t(event, '正在拉取', 'Pulling'), async () => {
          const repo = state.currentRepo
          if (!repo) return { toast: toastText(t(event, '先选择仓库', 'Choose a repository first')) }
          await store.withRepoLock(repo, () => git.pull(repo))
          await emitAll()
          return { toast: toastText(t(event, '拉取完成', 'Pull finished')) }
        }, 60_000),
        push: (scope, event) => deferred(t(event, '正在推送', 'Pushing'), async () => {
          const repo = state.currentRepo
          if (!repo) return { toast: toastText(t(event, '先选择仓库', 'Choose a repository first')) }
          const result = await store.withRepoLock(repo, () => git.push(repo))
          await emitAll()
          return { toast: toastText(result.upstream ? t(event, '推送完成', 'Push finished') : t(event, '已推送并设置上游', 'Pushed and set upstream')) }
        }, 60_000),
      },
    })
  })
}
