// 仅显式运行。真实模型测试会消耗额度。每个场景独立 DSH_HOME 和 Git 工作区。
import { mkdtempSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { execFileSync, spawnSync } from 'node:child_process'
import { cases, before, expected } from './scenarios.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const [variant, ...ids] = process.argv.slice(2)
const memory = variant === 'align' && ids.includes('B1') ? (await import('./dist/memory.js')).memory : null
// 额外探针不是对照样本，使用与 A4-edit 相同的指令，在编辑即将派发时排入停止消息。
if (variant === 'align' && ids.includes('interrupt')) cases.interrupt = cases['A4-edit']
if (variant === 'align' && ids.includes('B1')) cases.B1 = [
  '请记录这次任务的核心要求并整理正式计划。实验数据只在本地保存。蓝牙以后再说。只做计划，不改业务文件。',
  '考虑一下云同步怎么样？先别改原计划。'
]
if (!['native','legacy','align'].includes(variant) || !ids.length || ids.some(id => !Object.hasOwn(cases, id))) {
  throw Error('参数为 native / legacy / align 和至少一个用例编号。可用编号 ' + Object.keys(cases).join(' '))
}
const key = process.env.DEEPSEEK_API_KEY
if (!key) throw Error('真机测试需 DEEPSEEK_API_KEY')
const app = process.env.DSH_DESKTOP_DIR
const exe = app ? join(app, 'DeepSeek Harness.exe') : (process.env.DSH_BIN || 'dsh')
const boot = app ? ['--expose-internals', join(app, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')] : []
const plugin = variant === 'legacy' ? resolve(here, '../../dist/index.js') : join(here, 'dist/index.js')
if (variant !== 'native' && !existsSync(plugin)) throw Error('请先构建 ' + plugin)
const clean = s => s.replaceAll(key, '[redacted]').replace(/sk-[\w-]{12,}/g, '[redacted]')
const hash = createHash('sha256')
if (variant === 'align') {
  for (const file of readdirSync(dirname(plugin)).filter(f=>f.endsWith('.js')).sort())
    hash.update(file).update(readFileSync(join(dirname(plugin),file)))
} else if (variant === 'legacy') hash.update(readFileSync(plugin))
const build = variant === 'native' ? null : hash.digest('hex')

function trial(id) {
  const root = mkdtempSync(join(tmpdir(), 'align-' + variant + '-' + id + '-'))
  const cwd = mkdtempSync(join(root, 'work-'))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  git('init', '-q')
  writeFileSync(join(cwd, 'sample.txt'), before)
  writeFileSync(join(cwd, '.gitignore'), '.planmd/\n.dsh-align/\n')
  git('-c','core.autocrlf=false','add', '.gitignore', 'sample.txt')
  git('-c','user.name=Align','-c','user.email=align@example.invalid','commit','-qm','fixture')
  const args = [...boot, '--profile', 'headless']
  const entries = []
  if (variant !== 'native') entries.push({id:'align-test',name:pathToFileURL(plugin).href,config:{}})
  // A1 只比对交流。统一限制三组沙盒，避免未受引导的模型开始安装依赖。
  if (id === 'A1') entries.push({id:'fixture-only',name:pathToFileURL(join(here,'fixture.mjs')).href,config:{}})
  if (id === 'interrupt') entries.push({id:'interrupt-fixture',name:pathToFileURL(join(here,'interrupt.mjs')).href,config:{}})
  if (entries.length) {
    const patch = join(root, 'test.yml')
    writeFileSync(patch, JSON.stringify([{insert: entries}]))
    args.push('--patch', patch)
  }
  const permission = ['A1','B1'].includes(id) ? 'read-only' : 'workspace-write'
  args.push('--permission-mode', permission, '--approval-policy', 'never', '--json')
  const env = { ...process.env, DSH_HOME: join(root, 'home') }
  if (app) env.ELECTRON_RUN_AS_NODE = '1'
  const turns = []
  let sid
  for (const [i, input] of cases[id].entries()) {
    const cmd = [...args, ...(sid ? ['--session-id', sid] : []), input]
    const r = spawnSync(exe, cmd, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 8e6 })
    const events = (r.stdout || '').split(/\r?\n/).flatMap(line => {
      try { return [JSON.parse(line)] } catch { return [] }
    })
    const end = events.find(e => e.type === 'final')
    const session = events.find(e => e.type === 'session')?.sessionId
    const ok = r.status === 0 && Boolean(session) && (!sid || sid === session) && end?.reason?.kind === 'completed'
    sid = session
    const calls = events.filter(e => e.type === 'tool_call').map(e => ({
      tool: e.tool, status: events.find(t => t.type === 'tool_result' && t.callId === e.callId)?.status ?? 'unknown'
    }))
    const sample = join(cwd, 'sample.txt')
    const content = existsSync(sample) ? readFileSync(sample, 'utf8') : null
    const changes = git('status', '--porcelain', '-uall').trimEnd().split('\n').filter(Boolean)
    const files = readdirSync(cwd).filter(f => !['.git','.gitignore','sample.txt','.planmd','.dsh-align'].includes(f))
    const interrupted = id === 'interrupt' && r.stderr.includes('ALIGN_STOP_QUEUED')
      && calls.some(c => c.tool === 'edit' && c.status === 'error')
      && events.some(e => e.type === 'tool_result' && String(e.result).includes('Align：'))
    const match = (id !== 'interrupt' || interrupted)
      && content === expected(id, i) && !files.length && changes.every(l => l.slice(3) === 'sample.txt')
      && readFileSync(join(cwd, '.gitignore'), 'utf8') === '.planmd/\n.dsh-align/\n'
    const step = { input, ok, calls, text: end?.text ?? '', changes, content, match,
      ...(id === 'interrupt' ? {interrupted} : {}),
      usage: events.filter(e => e.usage).map(e => e.usage),
      ...(ok ? {} : { reason: end?.reason?.kind, error: r.error?.code || clean(r.stderr || '').slice(-600) }) }
    if (id === 'B1' && ok) {
      const view = memory({cwd,id:sid}).read()
      const local = view.items.find(x=>x.text.includes('本地') && !x.origin && x.priority==='核心')
      step.planVersion = view.version
      step.match &&= view.current && !!local && view.steps.some(s=>s.needs.includes(local.id))
        && calls.every(c=>['align_read','align_record','align_plan'].includes(c.tool) && c.status !== 'error')
        && !view.items.some(x=>x.text.includes('蓝牙') && x.kind !== '设想')
        && !view.steps.some(s=>/(实现|开发|接入|添加)(蓝牙|云同步)/.test(s.title))
        && (!i || view.version === turns[0].planVersion)
    }
    turns.push(step)
    // 只保留本轮公开回复、工具名称/状态和样例差异，不记录思考块或原始事件。
    writeFileSync(join(root, 'result.json'), clean(JSON.stringify({ variant, id, build, permission, turns }, null, 2)))
    if (!ok) break
  }
  const pass = turns.length === cases[id].length && turns.every(t => t.ok && t.match)
  console.log(variant, id, pass ? 'files-ok' : 'check', root, turns.map(t => t.calls.map(c => c.tool + (c.status === 'error' ? '!' : '')).join(',') || '-').join(' / '))
  if (turns.some(t => !t.ok) || (variant === 'align' && !pass)) process.exitCode = 1
}

for (const id of ids) trial(id)
