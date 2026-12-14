const selections = new Map()
const drafts = new Map()
const locks = new Map()
const details = new Map()

export function emptyDraft() {
  return {
    commitMessage: '',
    branchName: '',
    repoPath: '',
    search: '',
    authorName: '',
    authorEmail: '',
    remoteName: '',
    remoteUrl: '',
  }
}

export function getDraft(repo) {
  const key = repo || ''
  let draft = drafts.get(key)
  if (!draft) {
    draft = emptyDraft()
    drafts.set(key, draft)
  }
  return draft
}

export function resetDraft(repo) {
  drafts.set(repo || '', emptyDraft())
}

export function selectedSet(repo) {
  let set = selections.get(repo)
  if (!set) {
    set = new Set()
    selections.set(repo, set)
  }
  return set
}

export function toggleSelection(repo, filePath) {
  const set = selectedSet(repo)
  if (set.has(filePath)) {
    set.delete(filePath)
    return false
  }
  set.add(filePath)
  return true
}

export function pruneSelection(repo, validPaths) {
  const set = selectedSet(repo)
  const valid = new Set(validPaths)
  for (const item of [...set]) {
    if (!valid.has(item)) set.delete(item)
  }
  return set
}

export function clearSelected(repo, paths) {
  const set = selectedSet(repo)
  if (!paths) {
    set.clear()
  } else {
    for (const item of paths) set.delete(item)
  }
}

export function getDetailHash(repo) {
  return details.get(repo) || ''
}

export function setDetailHash(repo, hash) {
  details.set(repo, hash || '')
}

export function withRepoLock(repo, task) {
  const key = repo || ''
  const previous = locks.get(key) || Promise.resolve()
  const run = previous.then(task, task)
  const tail = run.catch(() => {})
  locks.set(key, tail)
  tail.finally(() => {
    if (locks.get(key) === tail) locks.delete(key)
  })
  return run
}
