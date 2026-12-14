import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import * as git from '../lib/git.js'

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-git-test-'))
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
  execFileSync('git', ['config', '--local', 'user.name', 'Test User'], { cwd: dir })
  execFileSync('git', ['config', '--local', 'user.email', 'test@example.com'], { cwd: dir })
  return dir
}

function write(repo, name, content) {
  const file = path.join(repo, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

test('parseStatus understands branch, staged, unstaged, untracked and rename records', () => {
  const out = [
    '## main...origin/main [ahead 2, behind 1]',
    'M  added.txt',
    'R  renamed.txt',
    'old.txt',
    ' M changed.txt',
    '?? new.txt',
    'UU conflict.txt',
    '',
  ].join('\0')
  const status = git.parseStatus(out)
  assert.equal(status.current, 'main')
  assert.equal(status.upstream, 'origin/main')
  assert.equal(status.ahead, 2)
  assert.equal(status.behind, 1)
  assert.deepEqual(status.staged.map((x) => x.path), ['added.txt', 'renamed.txt'])
  assert.equal(status.staged[1].original, 'old.txt')
  assert.deepEqual(status.unstaged.map((x) => x.path), ['changed.txt', 'conflict.txt'])
  assert.equal(status.unstaged[1].label, '冲突')
  assert.deepEqual(status.untracked.map((x) => x.path), ['new.txt'])
  assert.equal(status.clean, false)
})

test('empty repository shows an unborn branch without commits', async () => {
  const repo = makeRepo()
  const status = await git.readStatus(repo)
  assert.equal(status.unborn, true)
  assert.equal(status.current, 'main')
  assert.equal(status.clean, true)
  assert.deepEqual(await git.readCommits(repo, ''), [])
  const branches = await git.readBranches(repo)
  assert.equal(branches.current, 'main')
  assert.equal(branches.local.length, 1)
})

test('stage, commit, branch, search and detail share one real repository', async () => {
  const repo = makeRepo()
  write(repo, 'a.txt', 'one\n')
  let status = await git.readStatus(repo)
  assert.deepEqual(status.untracked.map((x) => x.path), ['a.txt'])

  await git.stage(repo, ['a.txt'])
  status = await git.readStatus(repo)
  assert.deepEqual(status.staged.map((x) => x.path), ['a.txt'])
  assert.equal(status.untracked.length, 0)
  assert.equal(await git.hasStaged(repo), true)

  await git.unstage(repo, ['a.txt'])
  status = await git.readStatus(repo)
  assert.equal(status.staged.length, 0)
  assert.deepEqual(status.untracked.map((x) => x.path), ['a.txt'])

  await git.stageAll(repo)
  await git.commit(repo, 'feat: add a file')
  status = await git.readStatus(repo)
  assert.equal(status.clean, true)

  const commits = await git.readCommits(repo, '')
  assert.equal(commits.length, 1)
  assert.equal(commits[0].subject, 'feat: add a file')
  assert.equal(commits[0].author, 'Test User')
  assert.equal(commits[0].refs[0].type, 'current')
  assert.equal((await git.readCommits(repo, 'feat')).length, 1)
  assert.equal((await git.readCommits(repo, 'no such message')).length, 0)
  assert.equal((await git.readCommits(repo, 'Test')).length, 1)
  assert.match(await git.readCommitDetail(repo, commits[0].hash), /a\.txt/)

  await git.createBranch(repo, 'feature/demo')
  let branches = await git.readBranches(repo)
  assert.equal(branches.current, 'feature/demo')
  assert.equal(branches.local.length, 2)
  await git.switchBranch(repo, 'main')
  branches = await git.readBranches(repo)
  assert.equal(branches.current, 'main')

  write(repo, 'a.txt', 'two\n')
  status = await git.readStatus(repo)
  assert.deepEqual(status.unstaged.map((x) => x.path), ['a.txt'])
  await git.stageAll(repo)
  const diff = await git.readCachedDiff(repo, 12_000)
  assert.deepEqual(diff.files, ['a.txt'])
  assert.match(diff.text, /-one/)
  assert.match(diff.text, /\+two/)

  await assert.rejects(() => git.commit(repo, '   '), /提交说明不能为空/)
  await assert.rejects(() => git.checkBranchName(repo, 'bad name'), /分支名不合法/)
})

test('identity can be read and set in the repository config', async () => {
  const repo = makeRepo()
  const before = await git.readUserIdentity(repo)
  assert.equal(before.missing, false)
  await git.setUserIdentity(repo, 'Another Name', 'another@example.com')
  const after = await git.readUserIdentity(repo)
  assert.deepEqual({ name: after.name, email: after.email }, { name: 'Another Name', email: 'another@example.com' })

  fs.rmSync(repo, { recursive: true, force: true })
})

test('remotes can be added, updated and removed', async () => {
  const repo = makeRepo()
  let remotes = await git.readRemotes(repo)
  assert.deepEqual(remotes, [])

  const added = await git.saveRemote(repo, 'origin', 'https://example.com/demo.git')
  assert.equal(added.created, true)
  remotes = await git.readRemotes(repo)
  assert.equal(remotes.length, 1)
  assert.equal(remotes[0].name, 'origin')
  assert.equal(remotes[0].url, 'https://example.com/demo.git')

  const updated = await git.saveRemote(repo, 'origin', 'git@example.com:demo.git')
  assert.equal(updated.created, false)
  assert.equal(updated.changed, true)
  remotes = await git.readRemotes(repo)
  assert.equal(remotes[0].url, 'git@example.com:demo.git')

  const unchanged = await git.saveRemote(repo, 'origin', 'git@example.com:demo.git')
  assert.equal(unchanged.changed, false)

  await assert.rejects(() => git.saveRemote(repo, 'bad name', 'https://example.com/a.git'), /远程名称/)
  await assert.rejects(() => git.saveRemote(repo, 'origin', '  '), /远程地址不能为空/)

  await git.removeRemote(repo, 'origin')
  assert.deepEqual(await git.readRemotes(repo), [])
  await assert.rejects(() => git.removeRemote(repo, 'origin'), /没有这个远程仓库/)

  fs.rmSync(repo, { recursive: true, force: true })
})
