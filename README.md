# DSH Align

**让 DeepSeek Harness（DSH）先听懂你想做什么，再动手。**

需求还模糊时，Align 引导 DSH 用日常语言复述目标，问清最影响方案的那件事。你明确开工后，DSH 按计划逐步修改，每一步都要拿出能核对的结果。

[下载 GitHub 预览版](https://github.com/theGu218/dsh-align/releases/tag/align-v0.0.0-stage-d.2) · [试用说明](#试用预览版) · [实测报告](docs/evidence/2026-12-18-align-d.md) · [旧版文档](docs/dsh-plan-md-1.3.1.md)

> **当前为隔离预览版。** 只在临时工作区中试用。预览版会限制 DSH 可调用的工具，尚未发布到 npm。

## 同一句“可以”，什么时候会开工？

假设你在和 DSH 商量一份数据导出方案。

| DSH 上一句问的是 | 你回答“可以”之后 |
| --- | --- |
| “用 CSV 保存怎么样？” | 确认文件格式，继续讨论 |
| “你觉得这份计划怎么样？” | 认可方案，保留计划 |
| 完整展示计划后问“现在按这版计划开始吗？” | 核对授权和当前版本，条件满足后开始执行 |

普通问答直接回答。像“请把 sample.txt 里的 Helo 改成 Hello”这样范围明确的单处小改，可以直接修改并读回核对。

## 从想法到验收

> **你**　我想做个上位机，实验有时要跑一整晚。能看曲线就行，蓝牙以后再说。
>
> **DSH**　你想在电脑上实时看实验曲线，这一版先不做蓝牙。实验可能过夜，第二天需要回看整晚的数据吗？这会影响我们要不要把数据保存下来。

这是一段示例对话。过夜是使用场景，回看是待确认的需求，自动保存是可能的方案。Align 帮助 DSH 把这几件事分开。

- **排优先级**　根据缺少一项功能会有什么后果判断重要性。步骤先满足依赖和你指定的顺序，再考虑风险与返工代价。
- **保留决定**　已经约定“只在本地保存”，后来又提到云同步时，先指出冲突。目标、范围或验收条件改变后，旧授权失效。
- **按步验收**　每步写明对应需求、允许修改的文件和验收方法。结果分为通过、失败、未验证。读回一份文件，不能证明程序已经连续运行了一整晚。
- **随时暂停**　喊停后阻止后续修改，保留已有成果。核对进度后可以说“恢复执行”。已经启动的操作无法保证中途取消。

## 试用预览版

需要 DSH 和 Node.js 22 或更高版本。下列步骤在 Windows、PowerShell 和 DSH Desktop 0.3.0-rc.2 上验证。请新开一个 PowerShell 窗口，使用不含敏感信息的临时目录。

**1. 下载安装包。** 从 [Release 附件](https://github.com/theGu218/dsh-align/releases/download/align-v0.0.0-stage-d.2/thegu218-dsh-align-0.0.0-stage-d.2.tgz) 下载 `thegu218-dsh-align-0.0.0-stage-d.2.tgz`，在下载目录中运行以下命令。GitHub 自动生成的源码压缩包不能直接用来安装。

```powershell
$package = (Resolve-Path -LiteralPath './thegu218-dsh-align-0.0.0-stage-d.2.tgz').Path
$expected = 'd07241df95c68b6245a1b2098b5ba3f2b1c824e7438e8785a25697b339db04bc'
if ((Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash -ne $expected) {
    throw '校验失败，请重新下载 Release 附件'
}
```

**2. 安装到临时配置。** 下面的命令会新建独立的 DSH 配置和工作目录。请在同一窗口中继续运行。若终端找不到 `dsh`，将第一行的 `'dsh'` 换成桌面版安装目录下 `resources\runtime\cli\bin\dsh.cmd` 的完整路径。

```powershell
$dsh = 'dsh'
$trial = Join-Path $env:TEMP ('dsh-align-' + [guid]::NewGuid())
$env:DSH_HOME = Join-Path $trial 'home'
$work = New-Item -ItemType Directory -Path (Join-Path $trial 'work') -Force
Set-Location -LiteralPath $work.FullName
& $dsh plugin --profile headless add $package --offline --ignore-scripts
& $dsh --profile headless --dump-config | Select-String -SimpleMatch '@thegu218/dsh-align'
```

输出中应出现 `@thegu218/dsh-align`。这一步只检查加载配置，不调用模型。

**3. 试一次需求讨论。** 如果当前窗口已配置可供 DSH 使用的模型凭据，运行下面的命令。它会调用真实模型并消耗额度。

```powershell
& $dsh --profile headless --permission-mode read-only --approval-policy never '我想做个上位机，实验可能跑一整晚。能看曲线就行，蓝牙以后再说。先聊需求。'
```

试用结束后关闭这个窗口，日常 DSH 配置保持不变。临时工作区和记录会保留在 `$trial` 指向的目录，方便复查。

## 当前能力边界

| 场景 | 预览版支持范围 |
| --- | --- |
| 文件修改 | 正式计划可连续处理多个文件，每步一个明确路径，限 1 MiB 以内的 UTF-8 普通文本 |
| 自动验收 | 读回文本并检查包含、不含或全文相等。仅显式配置的可信 Node 测试可以运行 |
| 工具限制 | 拦截通用命令、删除和整文件覆盖等操作。只适合受限试用，无法替代系统沙箱 |
| 会话记录 | 按需写入工作区的 `.dsh-align/`。各会话独立，只有明确指定的长期目标和约束跨会话共享 |

自然语言仍可能被误解。手改记录、出现越界或证据不足时，插件会暂停推进。请保留现场并核对差异。详细限制、工具和复测命令见[技术说明](prototype/align/README.md)。

## 旧版与开发

已安装 `@thegu218/dsh-plan-md@1.3.1` 的用户可以继续使用[旧版](docs/dsh-plan-md-1.3.1.md)。Align 不会自动读取或迁移 `.planmd/`。请勿让两个插件接管同一会话。

Align 源码位于 [`prototype/align/`](prototype/align/)，仓库根包仍对应旧版。依赖在仓库根目录安装，以下检查不调用真实模型。

```sh
npm ci
npm --prefix prototype/align test
npm --prefix prototype/align run test:pack
node prototype/align/audit.mjs
```

[更新日志](CHANGELOG.md) · [MIT 许可证](LICENSE)
