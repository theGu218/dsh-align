import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { addItem, contract, digest, schedule, type Item, type Step } from './planning.js'
import type { Run } from './execution.js'

interface Header { id: string, cwd: string, parentSession?: string }
interface State {
  owner: string
  brief: string
  plan: string
  project: string
  baseline?: string
  proposed?: number
  consumed?: number
  run?: Run
}
const labels = {
  kind:'类别',text:'内容',priority:'重要性',reason:'理由',seq:'用户事件',origin:'来源会话',replaces:'替代',
  title:'操作',needs:'需求',scope:'允许范围',check:'验收',after:'前置步骤',first:'用户指定优先',risk:'高风险前提',costly:'返工代价高'
}
const fields = Object.entries(labels)
const limit = 256 * 1024

// Markdown 是唯一正文。保留单行字段，遇到格式外的手改不尝试重排或丢弃。
function document(title: string, rows: (Item | Step)[]): string {
  const blocks = rows.map(row=>{
    const lines = ['## ' + row.id]
    for (const [key,label] of fields) {
      const value = (row as unknown as Record<string,unknown>)[key]
      if (value === undefined) continue
      lines.push('- ' + label + '：' + (Array.isArray(value) ? value.join(', ') : value === true ? '是' : value))
    }
    return lines.join('\n')
  })
  return ['# ' + title,...blocks].join('\n\n') + '\n'
}

function parse<T extends Item | Step>(body: string, title: string): T[] {
  if (!body || body === '# ' + title + '\n') return []
  const rows = body.trimEnd().split('\n\n').slice(1).map(part=>{
    const [heading,...lines] = part.split('\n')
    const row: Record<string,unknown> = {id:heading.slice(3)}
    for (const line of lines) {
      const field = fields.find(([,label])=>line.startsWith('- ' + label + '：'))
      if (!field) throw Error(title + ' 格式损坏')
      const [key,label] = field
      const value = line.slice(label.length + 3)
      row[key] = key === 'seq' ? Number(value) : ['needs','after'].includes(key) ? (value ? value.split(', ') : [])
        : ['first','risk','costly'].includes(key) ? value === '是' : value
    }
    return row as unknown as T
  })
  if (!rows.length || document(title,rows) !== body) throw Error(title + ' 内容不完整')
  return rows
}

function inspect(path: string, directory = false): boolean {
  const stat = lstatSync(path,{throwIfNoEntry:false})
  if (!stat) return false
  if (stat.isSymbolicLink()) throw Error('拒绝读写链接 ' + path)
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink > 1 || stat.size > limit)
    throw Error('文件类型或大小异常 ' + path)
  return true
}
const read = (path: string) => inspect(path) ? readFileSync(path,'utf8') : undefined

function atomic(path: string, before: string | undefined, body: string) {
  if (Buffer.byteLength(body) > limit) throw Error('记录超过大小上限')
  const tmp = path + '.' + randomUUID() + '.tmp'
  writeFileSync(tmp,body,{flag:'wx',mode:0o600})
  try {
    if (read(path) !== before) throw Error('写入期间内容变化，保留原件 ' + path)
    renameSync(tmp,path)
  } catch (e) {
    unlinkSync(tmp)
    throw e
  }
}
function verify(file: string, actual: string, expected: string) {
  if (actual !== expected) throw Error(file + ' 有外部修改或写入不完整，已暂停。预期 ' +
    String(expected).slice(0,10) + '，当前 ' + actual.slice(0,10) + '。请保留原文并核对差异')
}

export function memory(header: Header) {
  if (!header.id || !isAbsolute(header.cwd)) throw Error('缺少会话或工作区')
  const owner = digest(header.parentSession || header.id)
  const root = join(header.cwd,'.dsh-align')
  const sessions = join(root,'sessions')
  const dir = join(sessions,owner)
  const projectFile = join(root,'project.md')
  const briefFile = join(dir,'brief.md')
  const planFile = join(dir,'plan.md')
  const stateFile = join(dir,'state.json')
  const lock = join(root,'write.lock')
  const hash = (value?: string) => value === undefined ? '无' : digest(value)

  function load() {
    for (const folder of [root,sessions,dir]) inspect(folder,true)
    const shared = read(projectFile)
    const brief = read(briefFile)
    const plan = read(planFile)
    const raw = read(stateFile)
    const project = hash(shared)
    let projectBody = ''
    if (shared !== undefined) {
      const split = shared.indexOf('\n')
      projectBody = shared.slice(split+1)
      verify('project.md',digest(projectBody),shared.slice(0,split).replace(/^<!-- ([a-f0-9]{64}) -->$/,'$1'))
      if (!projectBody) throw Error('project.md 内容缺失')
    }
    let state: State = {owner,brief:'无',plan:'无',project}
    if (raw !== undefined) {
      try {
        const parsed = JSON.parse(raw)
        if (parsed.state.owner !== owner || parsed.checksum !== digest(JSON.stringify(parsed.state))) throw Error()
        state = parsed.state
      } catch { throw Error('state.json 损坏或被手改，已暂停。请核对原文件') }
    }
    verify('brief.md',hash(brief),state.brief)
    verify('plan.md',hash(plan),state.plan)
    const global = parse<Item>(projectBody,'项目共识')
    const local = parse<Item>(brief ?? '','会话需求')
    const steps = parse<Step>(plan ?? '','当前计划')
    const items = [...global,...local]
    for (const entry of local) if (global.some(i=>i.id === entry.id))
      throw Error('项目与会话标识冲突 ' + entry.id + '，保留两份原文，请核对')
    const current = !!steps.length && state.proposed !== undefined && state.project === project && state.baseline === contract(items,steps)
    const view = {items,steps,current,proposed:state.proposed,consumed:state.consumed,run:state.run,version:digest(project + hash(raw))}
    return {view,global,local,state,shared,brief,plan,raw,project}
  }
  type Snapshot = ReturnType<typeof load>
  function write(version: string, action: (snapshot: Snapshot)=>void) {
    if (header.parentSession) throw Error('子代理只能读取父会话')
    inspect(root,true)
    mkdirSync(root,{recursive:true})
    let fd: number
    try { fd = openSync(lock,'wx') } catch { throw Error('项目写入中或锁不可用，请稍后重新读取') }
    try {
      const snapshot = load()
      if (snapshot.view.version !== version) throw Error('版本已变化，请重新读取当前决定与计划')
      action(snapshot)
      return load().view
    } finally {
      closeSync(fd)
      unlinkSync(lock)
    }
  }
  function save(s: Snapshot, state: State, file?: 'brief'|'plan', body?: string) {
    mkdirSync(dir,{recursive:true})
    if (file && body) {
      atomic(file === 'brief' ? briefFile : planFile,s[file],body)
      state[file] = digest(body)
    }
    // 状态最后落盘，中断后不匹配的摘要会阻止继续推进。
    const checksum = digest(JSON.stringify(state))
    atomic(stateFile,s.raw,JSON.stringify({state,checksum},null,2) + '\n')
  }

  return {
    dir,
    read: () => load().view,
    record: (version: string, item: Item, shared = false, replace = false) => write(version,s=>{
      if (shared && !['目标','约束'].includes(item.kind)) throw Error('项目级只接受长期目标或约束')
      const other = shared ? s.local : s.global
      const clash = other.find(i=>i.id === item.id || i.text === item.text)
      const promote = shared && clash && clash.id === item.id && clash.text === item.text
        && clash.kind === item.kind && clash.priority === item.priority
      if (clash && !promote) throw Error('与' + (shared?'会话':'项目') + '记录 ' + clash.id + '「' + clash.text + '」冲突，不能覆盖为「' + item.text + '」')
      const rows = shared ? s.global : s.local
      const updated = addItem(rows,{...item,origin:shared ? owner : undefined},replace)
      if (updated === rows) return
      if (shared) {
        const body = document('项目共识',updated)
        atomic(projectFile,s.shared,'<!-- ' + digest(body) + ' -->\n' + body)
        if (promote) {
          // 先写共享记录。若进程中断，重名或摘要不一致会触发暂停，不会丢掉原决定。
          save(s,{...s.state},'brief',document('会话需求',s.local.filter(i=>i !== clash)))
        }
      } else {
        const state = {...s.state}
        if (state.baseline !== contract([...s.global,...updated],s.view.steps)) delete state.proposed
        save(s,state,'brief',document('会话需求',updated))
      }
    }),
    plan: (version: string, steps: Step[], seq: number) => write(version,s=>{
      const ordered = schedule(s.view.items,steps)
      const baseline = contract(s.view.items,ordered)
      const proposed = s.view.current && s.state.baseline === baseline ? s.state.proposed ?? seq : seq
      const keep = s.view.current && s.state.baseline === baseline
      const run = keep ? s.state.run : undefined
      if (run && !run.done && ordered.find(row=>!run.completed.includes(row.id))?.id !== run.active)
        throw Error('执行中请保留当前步骤，只调整后续步骤')
      if (run && ordered.some(row=>run.completed.includes(row.id) && row.after?.some(dep=>!run.completed.includes(dep))))
        throw Error('新依赖与已验收步骤冲突，请修订方案')
      save(s,{...s.state,run,baseline,proposed,project:s.project},'plan',document('当前计划',ordered))
    }),
    progress: (version: string, run: Run) => write(version,s=>{
      if (!s.view.current) throw Error('方案变化，请核对并重新展示')
      save(s,{...s.state,consumed:run.seq,run})
    }),
    consume: (version: string, seq: number) => write(version,s=>{
      if (!s.view.current || s.state.proposed === undefined || seq <= s.state.proposed || seq <= (s.state.consumed ?? -1))
        throw Error('授权已失效或使用过，请核对当前方案')
      save(s,{...s.state,consumed:seq})
    })
  }
}
