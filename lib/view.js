function data(path) {
  return { $: `data.${path}` }
}

export function buildView(locale) {
  const en = String(locale ?? '').startsWith('en')
  const t = (zh, english) => (en ? english : zh)

  const heading = (text) => ({ type: 'text', text, tone: 'muted' })
  const metric = (label, path, tone) => ({
    type: 'metric',
    label,
    value: data(path),
    ...(tone ? { tone } : {}),
  })

  const statusTab = {
    type: 'stack',
    children: [
      { type: 'callout', text: data('statusCallout'), tone: data('statusTone') },
      {
        type: 'row',
        children: [
          metric(t('已暂存', 'Staged'), 'counts.staged', 'good'),
          metric(t('已修改', 'Modified'), 'counts.modified', 'warn'),
          metric(t('未跟踪', 'Untracked'), 'counts.untracked'),
        ],
      },
      heading(t('暂存区', 'Staged files')),
      { type: 'list', items: data('stagedFiles') },
      {
        type: 'actions',
        items: [
          { label: data('stageSelectedLabel'), action: 'stageSelected', icon: 'check', style: 'primary' },
          { label: t('暂存全部', 'Stage all'), action: 'stageAll', icon: 'add' },
        ],
      },
      heading(t('未暂存的修改', 'Unstaged changes')),
      { type: 'list', items: data('modifiedFiles') },
      heading(t('未跟踪文件', 'Untracked files')),
      { type: 'list', items: data('untrackedFiles') },
      heading(t('提交', 'Commit')),
      {
        type: 'form',
        submit: 'commit',
        submitLabel: t('提交更改', 'Commit changes'),
        children: [
          {
            type: 'textField',
            label: t('提交说明', 'Commit message'),
            bind: 'data.form.commitMessage',
            multiline: true,
            maxLines: 4,
            maxLength: 2000,
            placeholder: t('这一轮改了什么', 'What changed in this round?'),
          },
          {
            type: 'actions',
            items: [
              { label: t('AI 帮写', 'AI write'), action: 'aiCommit', icon: 'sparkle' },
            ],
          },
          { type: 'text', text: data('commitHint'), tone: 'muted' },
        ],
      },
      {
        type: 'actions',
        items: [
          { label: t('拉取', 'Pull'), action: 'pull', icon: 'downloads' },
          { label: t('推送', 'Push'), action: 'push', icon: 'external' },
        ],
      },
    ],
  }

  const branchTab = {
    type: 'stack',
    children: [
      { type: 'callout', text: data('branchCallout'), tone: data('branchTone') },
      {
        type: 'row',
        children: [
          metric(t('本地', 'Local'), 'branchCounts.local'),
          metric(t('远程', 'Remote'), 'branchCounts.remote'),
          metric(t('标签', 'Tags'), 'branchCounts.tags'),
        ],
      },
      heading(t('本地分支', 'Local branches')),
      { type: 'list', items: data('localBranches') },
      heading(t('远程分支', 'Remote branches')),
      { type: 'list', items: data('remoteBranches') },
      {
        type: 'form',
        submit: 'createBranch',
        submitLabel: t('新建并切换', 'Create and switch'),
        children: [
          {
            type: 'textField',
            label: t('新分支名', 'New branch name'),
            bind: 'data.form.branchName',
            required: true,
            maxLength: 200,
            placeholder: t('例如 feature/login', 'e.g. feature/login'),
          },
        ],
      },
    ],
  }

  const commitTab = {
    type: 'stack',
    children: [
      {
        type: 'textField',
        label: t('搜索提交', 'Search commits'),
        bind: 'data.form.search',
        onChange: 'search',
        maxLength: 200,
        placeholder: t('搜索提交说明、作者或哈希', 'Search message, author or hash'),
      },
      { type: 'text', text: data('commitCountText'), tone: 'muted' },
      { type: 'list', items: data('commitList') },
      heading(t('提交详情', 'Commit details')),
      { type: 'text', text: data('commitDetailText') },
    ],
  }

  const repoTab = {
    type: 'stack',
    children: [
      { type: 'callout', text: data('repoInfoText'), tone: 'info' },
      { type: 'text', text: t('远程仓库', 'Remotes'), tone: 'muted' },
      { type: 'list', items: data('remoteList') },
      {
        type: 'form',
        submit: 'saveRemote',
        submitLabel: t('保存远程', 'Save remote'),
        children: [
          {
            type: 'textField',
            label: t('远程名称', 'Remote name'),
            bind: 'data.form.remoteName',
            required: true,
            maxLength: 100,
            placeholder: t('例如 origin', 'e.g. origin'),
          },
          {
            type: 'textField',
            label: t('远程地址', 'Remote URL'),
            bind: 'data.form.remoteUrl',
            required: true,
            maxLength: 1000,
            placeholder: t('https://... 或 git@...', 'https://... or git@...'),
          },
          {
            type: 'actions',
            items: [
              { label: t('删除远程', 'Remove remote'), action: 'removeRemote', icon: 'delete' },
            ],
          },
          {
            type: 'text',
            text: t('点上面的远程可填到表单修改；删除只会移除配置，不会删除本地文件。', 'Tap a remote to fill the form; removing only deletes the config, not local files.'),
            tone: 'muted',
          },
        ],
      },
      { type: 'list', items: data('repos') },
      {
        type: 'form',
        submit: 'addRepo',
        submitLabel: t('添加仓库', 'Add repository'),
        children: [
          {
            type: 'textField',
            label: t('仓库路径', 'Repository path'),
            bind: 'data.form.repoPath',
            required: true,
            maxLength: 200,
            placeholder: '/sdcard/...',
          },
        ],
      },
      {
        type: 'actions',
        items: [
          { label: t('重新扫描', 'Rescan'), action: 'rescan', icon: 'refresh' },
        ],
      },
      { type: 'callout', text: data('identityHint'), tone: data('identityTone') },
      {
        type: 'form',
        submit: 'saveIdentity',
        submitLabel: t('保存作者信息', 'Save author'),
        children: [
          {
            type: 'textField',
            label: t('Git 用户名', 'Git user name'),
            bind: 'data.form.authorName',
            required: true,
            maxLength: 200,
          },
          {
            type: 'textField',
            label: t('Git 邮箱', 'Git email'),
            bind: 'data.form.authorEmail',
            required: true,
            maxLength: 200,
          },
        ],
      },
    ],
  }

  return {
    v: 2,
    type: 'stack',
    title: 'Git',
    children: [
      {
        type: 'actions',
        items: [
          { label: t('刷新', 'Refresh'), action: 'refreshAll', icon: 'refresh' },
        ],
      },
      { type: 'text', text: data('repoSummary'), tone: 'muted' },
      {
        type: 'collapsible',
        label: t('切换仓库', 'Switch repository'),
        children: [
          { type: 'list', items: data('repos') },
        ],
      },
      {
        type: 'tabs',
        items: [
          { label: t('状态', 'Status'), children: [statusTab] },
          { label: t('分支', 'Branches'), children: [branchTab] },
          { label: t('提交', 'Commits'), children: [commitTab] },
          { label: t('仓库', 'Repositories'), children: [repoTab] },
        ],
      },
    ],
  }
}

export function buildFallbackView(locale) {
  const en = String(locale ?? '').startsWith('en')
  const t = (zh, english) => (en ? english : zh)
  return {
    type: 'stack',
    title: 'Git',
    children: [
      { type: 'text', text: t('当前 App 版本较旧，只显示简单状态。要暂存、提交和切换分支，请更新 App。', 'This App version is older; only a simple status is shown. Update the App to stage, commit and switch branches.') },
      { type: 'callout', text: data('statusCallout'), tone: data('statusTone') },
      { type: 'text', text: data('currentBranch') },
      { type: 'list', items: data('stagedFiles') },
      { type: 'list', items: data('modifiedFiles') },
      { type: 'list', items: data('untrackedFiles') },
    ],
  }
}
