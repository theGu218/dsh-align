import { existsSync } from 'node:fs'
import { isAbsolute, relative } from 'node:path'
import { commitment, digest } from './planning.js'
import { difference, readText, snapshot, target, verify, type Files, type Result } from './workspace.js'
import type { memory } from './memory.js'

type Store = ReturnType<typeof memory>
export type View = ReturnType<Store['read']>
export interface Turn {
  seq:number, text:string, previous:string, lastEvent:number, responseSeq?:number, approved:boolean
  hasGrant:(seq:number, shown:number)=>boolean
}

interface Attempt {
  id:string
  results:Result[]
  changed:string[]
  fingerprint:string
}

export interface Run {
  grant:number
  shown:number
  seq:number
  base:Files
  expected?:string
  active:string
  completed:string[]
  attempts:Attempt[]
  blocked?:string
  done:boolean
}

export function proposal(view: View) {
  const items = view.items.filter(commitment).map(i=>i.text)
  return [
    '目标和要求：' + items.filter(text=>!items.some(other=>other!==text && other.includes(text))).join('、'),
    '只改下列文件，其他文件不动。',
    ...view.steps.map((s,i)=>(i+1) + '. ' + s.title + '（' + s.scope + '），验收：' + s.check)
  ].join('\n')
}

// 只在叙述文字中容许少量虚词差异。文件名、验收字面值和步骤顺序仍逐项核对。
function displayed(view:View,answer:string) {
  const text=answer.replace(/\*\*|\x60/g,'').replace(/\r/g,'').replace(/。现在开始吗[?？]$/,'')
  const lines=text.split('\n').map(s=>s.trim()).filter(Boolean)
  const first=lines.findIndex(line=>/其他文件不动/.test(line))
  if (first<1 || !/^只改动?下列(?:[一二三四五六七八九十两\d]+个)?文件，其他文件不动。?$/.test(lines[first])) return false
  const prose=(s:string)=>s.replace(/\s/g,'').replaceAll('中的','的').replaceAll('再把','把')
    .replace(/每一?步的?验收(?:都)?(?:要求|要)/g,'每步验收').replace(/[,，、；。]/g,'').replaceAll('并且','且')
  const intro=prose(lines.slice(0,first).join(''))
  if (view.items.filter(commitment).some(i=>!intro.includes(prose(i.text)))) return false
  const steps=lines.slice(first+1)
  if (steps.slice(view.steps.length).some(line=>/^\d+[.、]|（.+）[，；]验收/.test(line))) return false
  return view.steps.every((step,i)=>{
    const line=steps[i]?.replace(/[。]$/,'').replace(/）[，；,]\s*验收/,'）验收')
    const separator='（'+step.scope+'）验收'
    const at=line?.indexOf(separator)
    if (!line || at<0) return false
    const action=(title:string)=>prose(title).replace('在'+step.scope+'中只把','只把'+step.scope+'的')
      .replaceAll('改为','改成').replaceAll('替换为','改成')
    if (action(line.slice(0,at))!==action((i+1)+'. '+step.title)) return false
    const check=line.slice(at+separator.length).replace(/^(?:标准)?：\s*/,'')
    return check.replace(/」[，,；]\s*(?:并且|且)(?=不含|包含|全文等于)/g,'」；')===step.check
  })
}
const paused = (text:string)=>/暂停|先等等|停一下|停止|先别|别动|不要执行|禁止修改/.test(text)

export function discussionOnly(view:View):boolean {
  return view.items.some(i=>i.kind==='待确认' && i.priority==='核心'
    || commitment(i) && /只做计划|仅做计划|仅讨论|只讨论|不改业务文件|先别写代码/.test(i.text))
}

function ensureCurrent(view: View) {
  if (!view.current || view.proposed === undefined) throw Error('需要先核对、整理并展示当前计划')
  if (discussionOnly(view)) throw Error('仍为讨论草案，请先解决核心待确认项或核对用户的仅讨论限制')
}

function validGrant(run:Run, turn:Turn) {
  if (!turn.hasGrant(run.grant,run.shown)) throw Error('没有原始用户授权记录，请重新展示当前方案')
}

export function start(cwd:string, view:View, turn:Turn, trusted:string[]): Run {
  ensureCurrent(view)
  const old = view.run
  if (old?.done) throw Error('计划已验收，不能重放')
  if (turn.seq <= (view.consumed ?? -1)) throw Error('本轮已启动或授权已用过，先读取进度')
  if (old && /^恢复执行[。！!]?$/.test(turn.text)) {
    validGrant(old,turn)
    inspectChanges(cwd,old,view.steps.find(s=>s.id===old.active)?.scope)
    return {...old,seq:turn.seq,blocked:undefined}
  }
  if (!turn.approved || turn.responseSeq === undefined || turn.responseSeq <= view.proposed!
    || !displayed(view,turn.previous))
    throw Error('缺少本会话已展示计划及其开工答复。先用 align_read 核对展示内容')
  if (old) throw Error('本版已有执行进度。核对变化后由用户明确说“恢复执行”')
  for (const step of view.steps) {
    target(cwd,step.scope)
    if (trusted.includes(step.scope)) throw Error('不能在本计划内修改用于验收的可信测试')
    if (step.check.split('；').length > 8) throw Error('请将验收拆成更小的步骤')
  }
  const base = snapshot(cwd)
  if (JSON.stringify(base).length > 140000) throw Error('范围基线过大，请缩小隔离工作区')
  return {grant:turn.seq,shown:turn.responseSeq,seq:turn.seq,base,active:view.steps[0].id,
    completed:[],attempts:[],done:false}
}

function current(view:View,turn:Turn) {
  ensureCurrent(view)
  const run=view.run
  if (!run || run.done) throw Error('没有正在执行的步骤')
  validGrant(run,turn)
  if (run.seq !== turn.seq || paused(turn.text)) throw Error('收到新的用户输入，已暂停。请核对变更或明确恢复执行')
  if (run.blocked) throw Error(run.blocked)
  const step=view.steps.find(s=>s.id===run.active)
  if (!step) throw Error('当前步骤与计划不一致')
  return {run,step}
}

// 只有上一次放行的预期内容可偏离基线。重复编辑时仍能发现人工改动。
function inspectChanges(cwd:string,run:Run,scope?:string) {
  const files=snapshot(cwd)
  const changed=difference(run.base,files)
  const unexpected=changed.filter(path=>path!==scope || !run.expected || files[path]!==run.expected)
  if (unexpected.length) throw Error('检测到越界或外部改动，已暂停。请核对 ' + unexpected.slice(0,6).join('、'))
  return {files,changed}
}

export interface WriteArgs {file_path:string, old_string?:string, new_string?:string, replace_all?:boolean, content?:string}

export function beforeWrite(cwd:string, view:View, turn:Turn, name:string, args:WriteArgs):Run {
  const {run,step}=current(view,turn)
  const path=target(cwd,step.scope)
  const supplied=isAbsolute(args.file_path) ? relative(cwd,args.file_path) : args.file_path
  if (supplied.replaceAll('\\','/')!==step.scope || /[\\]/.test(supplied) && process.platform!=='win32')
    throw Error('越界，当前只允许 ' + step.scope)
  const {files}=inspectChanges(cwd,run,step.scope)
  let content:string
  if (name==='edit') {
    const from=args.old_string, to=args.new_string
    const sources=[step.title,...view.items.filter(i=>commitment(i) && step.needs.includes(i.id)).map(i=>i.text)]
    const literal=/(?:把|将)\s*([^\s]+?)\s*(?:中|里)?的\s*([\p{L}\d_-]+)\s*(?:改成|改为|替换为)\s*([\p{L}\d_-]+)/gu
    for (const source of sources) for (const [,file,oldWord,newWord] of source.matchAll(literal))
      if (file===step.scope && (oldWord!==from || newWord!==to)) throw Error('只允许计划中点名的文字替换')
    if (!existsSync(path) || args.replace_all || !from || typeof from!=='string' || typeof to!=='string' || from===to)
      throw Error('需要唯一的旧内容和明确的替换内容')
    const old=readText(path)
    if (old.indexOf(from)<0 || old.indexOf(from)!==old.lastIndexOf(from)) throw Error('目标内容缺失或不唯一，请重新读取')
    content=old.replace(from,()=>to)
  } else {
    if (name!=='write' || existsSync(path) || typeof args.content!=='string') throw Error('write 只允许新建计划内文件')
    content=args.content
  }
  if (!content.trim() || content.includes('\0') || Buffer.byteLength(content)>1024*1024)
    throw Error('拒绝清空文件、二进制或过大写入')
  // 保留步骤开始基线。连续编辑的下一次预期以实际读回内容计算。
  if (files[step.scope]===digest(content)) throw Error('没有实际内容变化')
  return {...run,expected:digest(content)}
}

export async function check(cwd:string,view:View,turn:Turn,id:string,trusted:string[],stillCurrent:()=>void):Promise<Run> {
  const {run,step}=current(view,turn)
  if (step.id!==id) throw Error('请先验收当前步骤 ' + step.id)
  const {files,changed}=inspectChanges(cwd,run,step.scope)
  const results=await verify(cwd,step,trusted,stillCurrent)
  stillCurrent()
  const drift=difference(files,snapshot(cwd))
  if (drift.length) throw Error('验收期间文件已变化，不能采用结果。请核对 ' + drift.slice(0,6).join('、'))
  const fingerprint=digest(JSON.stringify([files[step.scope],results.map(r=>r.status)]))
  const previous=run.attempts.filter(a=>a.id===step.id)
  const attempts=[...run.attempts,{id,results,changed,fingerprint}]
  if (!results.every(r=>r.status==='通过')) {
    const repeated=previous.some(a=>a.fingerprint===fingerprint)
    const blocked=repeated || previous.length>=2 ? '相同失败没有新证据或已用完两次自修，暂停并说明原因' : undefined
    return {...run,attempts,blocked}
  }
  const completed=[...run.completed,id]
  const next=view.steps.find(s=>!completed.includes(s.id))
  return {...run,attempts,base:files,expected:undefined,completed,active:next?.id ?? '',done:!next}
}

export function progress(view:View,full:boolean):string {
  const run=view.run
  if (!run) return ''
  const status=!view.current ? '旧计划已暂停' : run.done ? '全部验收通过' : run.blocked ?? '当前步骤 ' + run.active
  const lines=[status + '，已通过 ' + run.completed.length + '/' + view.steps.length]
  for (const attempt of full ? run.attempts : run.attempts.slice(-1)) {
    lines.push(attempt.id + ' 范围已核对，变化 ' + (attempt.changed.join('、') || '无'))
    const checks=view.steps.find(s=>s.id===attempt.id)?.check.split('；')
    attempt.results.forEach((r,i)=>lines.push((checks?.[i]??'') + ' ' + r.status + (full ? ' ' + r.evidence : '')))
  }
  return lines.join('\n')
}
