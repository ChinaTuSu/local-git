import { readCachedDiff, readHeadShorthand } from './git.js'

function userError(message) {
  const error = new Error(message)
  error.friendly = true
  return error
}

function resolveDefaultModel(ctx) {
  let selection
  try {
    const service = ctx.get('agentDefaultModel')
    selection = service?.currentSelection?.()
  } catch {
    selection = undefined
  }
  if (selection?.provider && selection?.model) {
    return { provider: selection.provider, model: selection.model, reasoningEffort: selection.reasoningEffort }
  }
  throw userError('请先在 DSH 里选择默认模型')
}

export function cleanGeneratedMessage(raw, locale) {
  let text = String(raw ?? '').replace(/\r\n/g, '\n').trim()
  const fence = text.match(/^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$/)
  if (fence) text = fence[1].trim()
  text = text.replace(/^```[a-zA-Z0-9_-]*\s*/,'').replace(/\s*```$/,'').trim()
  const en = String(locale ?? '').startsWith('en')
  const labels = en
    ? [/^commit message\s*[:：]\s*/i, /^message\s*[:：]\s*/i]
    : [/^提交说明\s*[:：]\s*/u, /^提交信息\s*[:：]\s*/u]
  for (const pattern of labels) text = text.replace(pattern, '')
  text = text.replace(/\n{3,}/g, '\n\n').trim()
  if (!text) throw userError(en ? 'AI returned an empty message' : 'AI 没有写出内容')
  return text.slice(0, 2000)
}

function buildPrompt(diffText, branch, locale) {
  const en = String(locale ?? '').startsWith('en')
  const branchLine = branch ? (en ? `Branch: ${branch}` : `分支：${branch}`) : ''
  if (en) {
    return {
      system: 'You write Git commit messages. Reply with the commit message only; do not explain and do not use code fences.',
      user: [
        'Write a commit message for the staged changes below, describing what changed in this round.',
        'Requirements: the first line is a concise summary of at most 50 characters; if useful add 1-3 bullet points starting with "- "; do not invent changes that are not shown.',
        branchLine,
        '',
        'Staged changes:',
        diffText,
      ].filter((line, index) => line !== '' || index === 3).join('\n'),
    }
  }
  return {
    system: '你是 Git 提交说明助手。只输出提交说明本身，不要解释，不要代码块。',
    user: [
      '请根据下面这些已暂存的改动，用中文写一条提交说明，说明这一轮改了什么。',
      '要求：第一行是简洁摘要（不超过 50 字）；如果有必要，再写 1-3 条以「- 」开头的要点；不要编造没有出现的改动。',
      branchLine,
      '',
      '已暂存的改动：',
      diffText,
    ].filter((line, index) => line !== '' || index === 3).join('\n'),
  }
}

function translateModelError(error) {
  if (error?.friendly) return error
  const message = String(error?.message ?? '')
  const code = String(error?.code ?? '')
  if (/abort|cancel/i.test(message) || /aborted/i.test(code)) return userError('AI 生成已取消')
  if (/timeout|timed out/i.test(message)) return userError('AI 生成超时，请稍后再试')
  if (/NO_ADAPTER|no adapter|not configured|model.*not found/i.test(`${code} ${message}`)) {
    return userError('没有可用的模型，请先在 DSH 里配置')
  }
  if (/AUTH|credential|401|403|unauthorized|api key/i.test(`${code} ${message}`)) {
    return userError('模型认证失败，请检查 DSH 模型设置')
  }
  if (/RATE_LIMIT|QUOTA|quota|429/i.test(`${code} ${message}`)) {
    return userError('模型额度不足或请求过多，请稍后再试')
  }
  return userError('AI 生成失败，请稍后再试')
}

export async function generateCommitMessage(ctx, repo, options = {}) {
  const { signal, locale = 'zh-CN' } = options
  const { files, text } = await readCachedDiff(repo, 12_000)
  if (files.length === 0) throw userError(String(locale).startsWith('en') ? 'Stage some files first' : '先暂存文件')
  const llm = ctx.get('llm')
  if (!llm || typeof llm.prepareCall !== 'function') throw userError('模型服务不可用，请稍后再试')
  const selection = resolveDefaultModel(ctx)
  const branch = await readHeadShorthand(repo)
  const { system, user } = buildPrompt(text, branch, locale)
  const messages = [{ role: 'user', content: [{ type: 'text', text: user }] }]

  let prepared
  try {
    prepared = await llm.prepareCall({
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      maxTokens: 350,
    }, signal)
  } catch (error) {
    throw translateModelError(error)
  }

  let textOut = ''
  let finish
  try {
    for await (const chunk of prepared.stream({
      ...prepared.config,
      system,
      messages,
      signal,
    })) {
      if (signal?.aborted) throw userError(String(locale).startsWith('en') ? 'AI generation cancelled' : 'AI 生成已取消')
      if (chunk.type === 'text-delta') {
        textOut += chunk.text
        if (textOut.length > 6000) break
      } else if (chunk.type === 'finish') {
        finish = chunk.reason
      }
    }
  } catch (error) {
    throw translateModelError(error)
  }
  if (finish?.kind === 'error') {
    throw translateModelError(finish.failure)
  }
  if (finish?.kind === 'aborted') {
    throw userError(String(locale).startsWith('en') ? 'AI generation cancelled' : 'AI 生成已取消')
  }
  if (finish && finish.kind !== 'stop' && finish.kind !== 'max-tokens') {
    throw userError(String(locale).startsWith('en') ? 'AI did not finish normally' : 'AI 没有正常写完')
  }
  return cleanGeneratedMessage(textOut, locale)
}
