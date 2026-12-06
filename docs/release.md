# npm 发布与插件收录

项目为 `claude-desktop-zh`，npm 包为 `magpie-claude-zh`，当前版本为 `1.2.2`。

1.2.2 已发布，npm 的 `latest` 指向 1.2.2，两处下载包的 SHA-256 一致。 [npm](https://www.npmjs.com/package/magpie-claude-zh/v/1.2.2) · [GitHub Release](https://github.com/polang233/claude-desktop-zh/releases/tag/v1.2.2)

## 发布内容

根目录 `package.json` 提供 magpie 入口、设置页、简介和内嵌图标。npm 包包含 CLI、运行时脚本、Windows 适配器源码、内置补丁与恢复器，以及使用文档。运行时方式使用的官方语言文件由插件在本机获取。

已有文件夹安装的用户，先在 magpie 中移除原安装条目，再添加 `magpie-claude-zh`。插件继续使用本机已有状态和备份目录。

原有数据与备份路径继续使用当前目录标识。项目目录保持原位置，已有文件夹安装可继续使用。

## 检查与打包

```sh
npm test
npm run check
npm pack --pack-destination <release-dir>
```

包回归会把 tarball 安装到隔离目录，实际导入插件、调用 CLI，并核对页面、Windows 源码及发布文件清单。

## 发布

确认 GitHub 仓库名为 `polang233/claude-desktop-zh`，根目录及入口文件已进入默认分支。仓库简介与 npm 描述使用：

> 为原版 Claude Desktop 的第三方模式加载官方中文界面，保留原来的设置、会话和历史。默认简体中文。

仓库保留 `magpie-plugin` topic。magpie 会在“发现 → 非官方插件 · GitHub”中读取仓库、简介及根目录图标；npm 的 repository 与仓库一致时，安装来源切换为 npm。

在 npm 登录后发布已验收的 tarball：

```sh
npm login --registry=https://registry.npmjs.org/
npm publish <release-dir>/magpie-claude-zh-1.2.2.tgz --access public
```

发布后核对 npm 的版本、repository、main、magpie.icon，并在真实 magpie 中刷新列表、安装、确认默认简体。首次准备及下次原入口启动按[安装步骤](first-install.md)验收。

magpie 对 GitHub 列表有约十分钟缓存；仓库被索引及实际卡片可见需要另行核对。

规则来源：[magpie 插件文档](https://usemagpie.ai/docs/plugins)。
