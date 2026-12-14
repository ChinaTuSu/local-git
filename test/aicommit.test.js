import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { cleanGeneratedMessage, generateCommitMessage } from '../lib/aicommit.js'
import * as git from '../lib/git.js'

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-git-ai-'))
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
  execFileSync('git', ['config', '--local', 'user.name', 'Test User'], { cwd: dir })
  execFileSync('git', ['config', '--local', 'user.email', 'test@example.com'], { cwd: dir })
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n')
  return dir
}

function fakeCtx({ streamText = 'feat: add hello file', fail = null } = {}) {
  const state = { system: '', user: '', calls: 0 }
  const llm = {
    async prepareCall() {
      state.calls += 1
      return {
        config: { provider: 'p', model: 'm' },
        async *stream(options) {
          state.system = options.system
          state.user = options.messages[0].content[0].text
          if (fail) throw fail
          yield { type: 'text-delta', text: streamText }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  }
  return {
    state,
    ctx: {
      get(name) {
        if (name === 'llm') return llm
        if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p', model: 'm' }) }
        return undefined
      },
    },
  }
}

test('cleanGeneratedMessage removes fences and labels', () => {
  assert.equal(cleanGeneratedMessage('```text\nfeat: 更新按钮\n```'), 'feat: 更新按钮')
  assert.equal(cleanGeneratedMessage('提交说明：修复登录问题'), '修复登录问题')
  assert.throws(() => cleanGeneratedMessage('   '), /没有写出内容/)
})

test('generateCommitMessage only reads staged diff and fills the message', async () => {
  const repo = makeRepo()
  await git.stage(repo, ['a.txt'])
  const { ctx, state } = fakeCtx()
  const message = await generateCommitMessage(ctx, repo, { locale: 'zh-CN' })
  assert.equal(message, 'feat: add hello file')
  assert.match(state.user, /a\.txt/)
  assert.match(state.user, /已暂存/)
  assert.match(state.system, /提交说明/)
  fs.rmSync(repo, { recursive: true, force: true })
})

test('generateCommitMessage refuses when nothing is staged', async () => {
  const repo = makeRepo()
  const { ctx, state } = fakeCtx()
  await assert.rejects(() => generateCommitMessage(ctx, repo, {}), /先暂存文件/)
  assert.equal(state.calls, 0)
  fs.rmSync(repo, { recursive: true, force: true })
})

test('generateCommitMessage reports a missing default model', async () => {
  const repo = makeRepo()
  await git.stage(repo, ['a.txt'])
  const ctx = {
    get(name) {
      if (name === 'llm') return { prepareCall: async () => ({}) }
      return undefined
    },
  }
  await assert.rejects(() => generateCommitMessage(ctx, repo, {}), /请先在 DSH 里选择默认模型/)
  fs.rmSync(repo, { recursive: true, force: true })
})

test('generateCommitMessage turns model failures into friendly errors', async () => {
  const repo = makeRepo()
  await git.stage(repo, ['a.txt'])
  const { ctx } = fakeCtx({ fail: new Error('401 Unauthorized') })
  await assert.rejects(() => generateCommitMessage(ctx, repo, {}), /模型认证失败/)
  fs.rmSync(repo, { recursive: true, force: true })
})
