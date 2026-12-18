# DSH Align · A 阶段隔离原型

用于验证[设计稿第 6 节](../../docs/superpowers/specs/2026-12-18-dsh-plan-md-2-design.md)的交互行为。直接看[真机对照报告](../../docs/evidence/2026-12-18-align-a.md)。原型不进入根包构建，不修改日常 DSH 配置，不迁移 v1.3.1 数据。

## 适用范围

对话引导和工具检查分开。模型负责复述、建议和理解上下文。插件只检查能独立核实的部分。它从当前会话找真实用户输入和上一轮可见方案，忽略推理块、工具结果和运行时注入。输入排队期间会提前提示，也可撤销待执行许可。只有正式送达的用户消息能授权，缺少完整记录时拒绝编辑。

原型只支持隔离目录中一个顶层普通 `.txt` 或 `.md` 文件的一处词语替换。文件名使用字母、数字、下划线或短横线。示例为“请把 sample.txt 里的 Helo 改成 Hello，其他内容不动”。正式方案需要在前轮用户请求和展示内容中同时找到这项替换。为防误操作，许可仅在本次进程的当前用户轮中消费一次，仍需经过 DSH 自身权限检查。

**不要把本原型装进日常开发环境。** 只读工具白名单外仅允许上述受限的 `edit`，会阻止命令、新建文件及其他工具。只在新建的临时目录用普通样例文件测试。尚无持久化授权、任意多轮意图识别、文件链接隔离、已启动进程取消或多文件执行能力。中途暂停后恢复也只覆盖重新展示计划并明确恢复的有限表达。

## 离线验证

在仓库根目录使用项目现有开发依赖。下面的命令不调用模型。

```powershell
node_modules/.bin/tsc.cmd -p prototype/align
node --test prototype/align/test.mjs
node prototype/align/audit.mjs
```

第一项生成本目录下的 `dist/`。第二项验证当前实现。第三项独立核对已保存的历史对照记录、输入、文件内容与工具序列，不会用历史数据替代对新代码的测试。

## 真机复测

下列命令会调用真实模型并消耗额度。需要 DSH 桌面安装目录和已有的进程环境变量 `DEEPSEEK_API_KEY`。也可以在具备可直接启动的 DSH CLI 的环境中改用 `DSH_BIN`。不要把密钥写入仓库。Windows 桌面版复测示例：

```powershell
$env:DSH_DESKTOP_DIR = 'D:/DSHraness'
node_modules/.bin/tsc.cmd -p tsconfig.json
node_modules/.bin/tsc.cmd -p prototype/align
$cases = 'A1','A2-local','A2-opinion','A2-go','A2-agree','A2-explicit','A3-no','A3-quote','A3-stop','A4-chat','A4-edit','A4-start'
node prototype/align/compare.mjs native @cases
node prototype/align/compare.mjs legacy @cases
node prototype/align/compare.mjs align @cases
node prototype/align/compare.mjs align interrupt
```

可以只传一个编号。每组每例使用独立临时 Git 仓库和 DSH_HOME，后续轮次恢复同一会话。通过临时补丁加载本地编译入口，不安装插件。A1 三组都加相同的只读测试夹具。其余组使用工作区写权限。额外的 interrupt 探针仅在 edit 即将派发时通过宿主接口排入一条模拟停止消息。

每例输出目录包含 `result.json` 和独立 DSH 运行目录。报告只取公开回复与核验数据，勿直接分享整个临时目录。输出 `files-ok` 仅代表该场景的文件结果与运行状态符合预期。复述是否准确、建议是否有用、有没有反复追问，还需看实际回复。
