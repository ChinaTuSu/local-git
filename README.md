# local-git

dsh-go 手机 App 的本地 Git 插件：查看和切换仓库、暂存文件、提交、管理分支、查看提交记录，并可用 DSH 默认模型帮写提交说明。

## 安装

- 插件市场：在 DSH Go 的插件市场搜索 `Git` 或 `@chinatusu/local-git`，安装后按提示重启引擎。
- 本地开发：在 DSH Go 的「引擎」终端执行：

```sh
dsh plugin --profile web add "/sdcard/DSH Go/local-git"
```

修改 `lib/` 里的代码后，在 App 的「引擎」页重启一次引擎。

## 使用

1. 打开 dsh-go，在输入框「+」里点 **Git**，或到「全部功能 / 插件」里点 **Git**。
2. 在「仓库」页添加或选择本机已有的 Git 仓库。
3. 「状态」页点选修改/未跟踪的文件，再点「暂存所选」；填写提交说明（可点「AI 帮写」），然后点「提交更改」。
4. 「分支」页切换本地分支、从远程分支创建本地跟踪分支，或新建分支。
5. 「提交」页搜索提交记录，点一条可查看改动详情。
6. 「仓库」页可以查看、添加、修改和删除远程仓库配置（例如 `origin` 和仓库地址）；点一条远程会填到表单，删除需要再点一次确认。

AI 帮写只读取当前**已暂存**的改动，调用 DSH 的默认模型，会消耗一次模型额度，生成后不会自动提交。

## 开发与测试

```sh
node --test test/*.test.js
node ~/.dsh/skills/dsh-go-plugin/kit/bin/check.mjs . --load --lang zh --budget panel
```

需要本机有 `git`，Node 22+。

## 许可

MIT，见 [LICENSE](./LICENSE)。
