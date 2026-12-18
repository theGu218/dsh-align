import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { digest, type Step } from './planning.js'

export type Files = Record<string,string>
export type Result = { status:'通过'|'失败'|'未验证', evidence:string }
const ignored = new Set(['.git','.dsh-align','.planmd','.planmd-v2','node_modules'])
const maxText = 1024 * 1024

// 使用内容摘要，不依赖 Git 是否已跟踪文件或工作区之前是否干净。
export function snapshot(cwd: string): Files {
  const files: Files = Object.create(null)
  let bytes = 0, count = 0
  function visit(dir: string, prefix: string) {
    for (const name of readdirSync(dir)) {
      if (ignored.has(name.toLowerCase())) continue
      const file = join(dir,name)
      const path = prefix + name
      const stat = lstatSync(file)
      bytes += stat.size
      if (++count > 1400 || bytes > 64 * 1024 * 1024 || path.length > 300)
        throw Error('工作区过大，无法完整核对范围。请在较小的隔离目录中运行')
      if (stat.isSymbolicLink()) files[path] = 'link-' + digest(readlinkSync(file))
      else if (stat.isDirectory()) visit(file,path + '/')
      else if (stat.isFile()) files[path] = createHash('sha256').update(readFileSync(file)).digest('hex')
      else throw Error('无法核对特殊文件 ' + path)
    }
  }
  visit(cwd,'')
  return files
}

export function difference(before: Files, after: Files): string[] {
  return [...new Set([...Object.keys(before),...Object.keys(after)])]
    .filter(path=>before[path] !== after[path])
}

export function readText(path: string): string {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxText) throw Error('仅支持不超过 1 MiB 的普通文本文件')
  const data = readFileSync(path)
  if (data.includes(0) || !data.equals(Buffer.from(data.toString('utf8')))) throw Error('需要 UTF-8 文本')
  return data.toString('utf8')
}

// 每步一个精确相对路径，父目录必须已有。逐层拒绝链接、设备、隐藏目录和路径别名。
export function target(cwd: string, scope: string): string {
  const parts = scope.split('/')
  let path = cwd
  if (!/\.[a-zA-Z0-9]+$/.test(scope)) throw Error('范围须写明一个带扩展名的相对文件名')
  for (const [index,name] of parts.entries()) {
    if (!/^[\p{L}\p{N}_][\p{L}\p{N} ._-]*$/u.test(name) || /[. ]$/.test(name)
      || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) || ignored.has(name.toLowerCase()))
      throw Error('范围不安全，请使用工作区内明确的普通文件路径')
    if (readdirSync(path).some(n=>n !== name && n.toLowerCase() === name.toLowerCase()))
      throw Error('路径大小写与实际文件不一致')
    path = join(path,name)
    const stat = lstatSync(path,{throwIfNoEntry:false})
    if (stat?.isSymbolicLink()) throw Error('不能通过链接修改文件')
    if (index < parts.length-1) {
      if (!stat?.isDirectory()) throw Error('父目录不存在或不是普通目录')
    } else if (stat) readText(path)
  }
  return path
}

function runTest(cwd: string, name: string): Promise<Result> {
  // 仅运行宿主配置明确允许的可信测试。无 shell，不持久化输出正文。
  return new Promise(resolve=>{
    execFile(process.execPath,['--test','--test-reporter=tap',name],{
      cwd,timeout:30000,maxBuffer:512*1024,windowsHide:true,encoding:'utf8',
      env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TEMP:process.env.TEMP,TMP:process.env.TMP,
        ...(process.versions.electron ? {ELECTRON_RUN_AS_NODE:'1'} : {})}
    },(error,stdout,stderr)=>{
      const code = error ? error.killed ? '超时或中止' : String(error.code) : '0'
      const count = Number(/^# pass (\d+)\s*$/m.exec(stdout)?.[1] ?? 0)
      const partial = /^# (?:skipped|todo|cancelled) [1-9]/m.test(stdout)
      const status = error ? '失败' : count && !partial ? '通过' : '未验证'
      resolve({status,evidence:'exit ' + code + '，通过 ' + count + '，输出 sha256 ' + digest(stdout + stderr)})
    })
  })
}

export async function verify(cwd: string, step: Pick<Step,'scope'|'check'>, trusted: string[] = [], stillCurrent=()=>{}): Promise<Result[]> {
  const path = target(cwd,step.scope)
  const results: Result[] = []
  for (const raw of step.check.split('；')) {
    stillCurrent()
    const check = raw.trim()
    const literal = /^(?:读回(?:文件)?(?:核对|检查|确认)?[：:]\s*)?(包含|不含|全文等于)「([^」]+)」$/u.exec(check)
    const test = /^node --test ([\w/-][\w./-]*\.test\.[cm]?js)$/.exec(check)
    if (literal && lstatSync(path,{throwIfNoEntry:false})) {
      const actual = readText(path)
      const [,op,value] = literal
      const ok = op === '全文等于' ? actual === value : actual.includes(value) === (op === '包含')
      results.push({status:ok?'通过':'失败',evidence:'读回 sha256 ' + digest(actual)})
    } else if (test && trusted.includes(test[1]) && test[1] !== step.scope && lstatSync(target(cwd,test[1]),{throwIfNoEntry:false})) {
      results.push(await runTest(cwd,test[1]))
    } else {
      results.push({status:'未验证',evidence:test ? '没有对应的可信测试文件或未获配置许可' : '缺少可自动核对的证据'})
    }
  }
  return results
}
