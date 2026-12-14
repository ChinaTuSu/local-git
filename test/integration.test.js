import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginDir = path.resolve(here, '..')
const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const { createTestHost } = await import(
  pathToFileURL(path.join(dshHome, 'skills', 'dsh-go-plugin', 'kit', 'lib', 'testing.js')).href
)

function waitFor(check, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const tick = () => {
      try {
        const value = check()
        if (value) return resolve(value)
      } catch (error) {
        return reject(error)
      }
      if (Date.now() - started > timeout) return reject(new Error('timed out waiting for test condition'))
      setTimeout(tick, 30)
    }
    tick()
  })
}

test('panel actions add a repository, stage a selected file, use AI and commit', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'local-git-home-'))
  process.env.DSH_HOME = home
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'local-git-int-'))
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo })
  execFileSync('git', ['config', '--local', 'user.name', 'Test User'], { cwd: repo })
  execFileSync('git', ['config', '--local', 'user.email', 'test@example.com'], { cwd: repo })
  fs.writeFileSync(path.join(repo, 'a.txt'), 'hello\n')

  let prepared = 0
  const llm = {
    async prepareCall() {
      prepared += 1
      return {
        config: { provider: 'p', model: 'm' },
        async *stream() {
          yield { type: 'text-delta', text: 'feat: add a file' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  }
  const host = createTestHost({
    dir: pluginDir,
    services: {
      llm,
      agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) },
    },
  })
  const plugin = await import('../lib/index.js')
  plugin.apply(host.ctx)

  const added = await host.invoke('git', {
    action: 'addRepo',
    value: { values: { 'data.form.repoPath': repo } },
  })
  assert.ok(added.pending)
  assert.equal((await added.settled).t, 'done')

  const feed = host.subscribe('git', {})
  const first = await waitFor(() => feed.data?.repo === repo && feed.data)
  assert.equal(first.counts.untracked, 1)
  assert.equal(first.form.authorName, 'Test User')
  assert.equal(first.remoteList[0].title, '还没有配置远程仓库')

  const savedRemote = await host.invoke('git', {
    action: 'saveRemote',
    value: { values: { 'data.form.remoteName': 'origin', 'data.form.remoteUrl': 'https://example.com/demo.git' } },
  })
  assert.equal((await savedRemote.settled).t, 'done')
  await waitFor(() => feed.data?.remoteList?.[0]?.title === 'origin')
  const firstRemove = await host.invoke('git', { action: 'removeRemote', value: {} })
  assert.equal(firstRemove.effects.some((effect) => effect.type === 'toast'), true)
  const secondRemove = await host.invoke('git', { action: 'removeRemote', value: {} })
  assert.ok(secondRemove.pending)
  assert.equal((await secondRemove.settled).t, 'done')
  await waitFor(() => feed.data?.remoteList?.[0]?.title === '还没有配置远程仓库')

  await host.invoke('git', { action: 'toggleSelect', value: { path: 'a.txt' } })
  await waitFor(() => feed.data?.counts.untracked === 1 && /1/.test(feed.data.stageSelectedLabel))

  const staged = await host.invoke('git', { action: 'stageSelected', value: {} })
  assert.equal((await staged.settled).t, 'done')
  const afterStage = await waitFor(() => feed.data?.counts.staged === 1 && feed.data)
  assert.equal(afterStage.counts.untracked, 0)

  const ai = await host.invoke('git', { action: 'aiCommit', value: {} })
  assert.ok(ai.pending)
  const aiResult = await ai.settled
  assert.equal(aiResult.t, 'done')
  assert.equal(prepared, 1)
  assert.equal(aiResult.effects.some((effect) => effect.type === 'patch'), true)
  const afterAi = await waitFor(() => feed.data?.form.commitMessage === 'feat: add a file' && feed.data)
  assert.equal(afterAi.form.commitMessage, 'feat: add a file')

  const committed = await host.invoke('git', {
    action: 'commit',
    value: { values: { 'data.form.commitMessage': afterAi.form.commitMessage } },
  })
  assert.equal((await committed.settled).t, 'done')
  const afterCommit = await waitFor(() => feed.data?.commitCountText.startsWith('最近 1') && feed.data)
  assert.equal(afterCommit.counts.staged, 0)
  assert.equal(afterCommit.commitList[0].title, 'feat: add a file')

  const view = await host.view('git', {})
  assert.equal(view.view.type, 'stack')
  assert.ok(view.view.children.length > 0)
  assert.equal(feed.errors.length, 0)

  feed.stop()
  host.dispose()
  fs.rmSync(repo, { recursive: true, force: true })
  fs.rmSync(home, { recursive: true, force: true })
})
