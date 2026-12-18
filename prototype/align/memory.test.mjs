import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readFileSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { memory } from './dist/memory.js'

const folder = () => mkdtempSync(join(tmpdir(),'align-test-'))
const item = {id:'keep',kind:'要求',text:'仅在本地保存',priority:'核心',reason:'避免外传',seq:1}
const step = {id:'save',title:'保存',needs:['keep'],scope:'store.ts',check:'断网读回'}
const project = {...item,id:'goal',kind:'目标',text:'过夜不丢数据'}
function fixture() {
  const cwd = folder()
  const a = memory({cwd,id:'../unsafe'})
  const b = memory({cwd,id:'.._unsafe'})
  const read = path => readFileSync(join(a.dir,path),'utf8')
  return {cwd,a,b,read}
}

test('空读无痕，独立窗口只共享项目目标，重启可读回同一份计划',()=>{
  const {cwd,a,b,read} = fixture()
  const empty = a.read()
  assert.equal(existsSync(join(cwd,'.dsh-align')),false)
  const v1 = a.record(empty.version,item)
  assert.equal(existsSync(join(a.dir,'plan.md')),false)
  const v2 = a.plan(v1.version,[step],3)
  assert.match(read('plan.md'),/keep/)
  const restart = memory({cwd,id:'../unsafe'}).read()
  assert.deepEqual(restart,v2)
  assert.equal(restart.current,true)
  assert.deepEqual(b.read().items,[])
  b.record(b.read().version,project,true)
  assert.deepEqual(a.read().items.map(i=>i.id),['goal','keep'])
  assert.equal(a.read().current,false)
  assert.throws(()=>a.plan(v2.version,[step],4),/版本/)
  assert.throws(()=>a.record(a.read().version,{...project,kind:'要求'}),/项目/)
  assert.equal(existsSync(join(cwd,'.planmd')),false)
})

test('项目决定跨窗口可明确替代，新的窗口有独立事件编号，子代理只能读父计划',()=>{
  const {a,b,cwd} = fixture()
  const v1 = a.record(a.read().version,{...project,seq:36},true)
  const v2 = b.record(b.read().version,{...project,text:'全程断网'},true,true)
  assert.match(v2.items[0].replaces,/过夜不丢数据/)
  const child = memory({cwd,id:'child',parentSession:'../unsafe'})
  assert.equal(child.read().version,a.read().version)
  assert.throws(()=>child.record(v1.version,item),/子代理/)
  assert.throws(()=>b.record(v2.version,item,true),/目标或约束/)
})

test('同版本写入只接受一次，锁被占用时不抢锁，保留手改、损坏及部分写入现场',()=>{
  for(const file of ['plan.md','brief.md','state.json']) {
    const {a,read} = fixture()
    const first = a.record(a.read().version,item)
    const v = a.plan(first.version,[step],2)
    assert.throws(()=>a.record(first.version,{...item,id:'other',text:'另一个'}),/版本/)
    const path = join(a.dir,file)
    const edited = file==='state.json' ? '{' : read(file)+'\n我手动补充的内容'
    writeFileSync(path,edited)
    assert.throws(()=>a.plan(v.version,[step],3),new RegExp(file))
    assert.equal(read(file),edited)
  }
  const {a,cwd} = fixture()
  const v = a.record(a.read().version,item)
  writeFileSync(join(cwd,'.dsh-align','write.lock'),'busy')
  assert.throws(()=>a.plan(v.version,[step],3),/写入中/)
})

test('计划按基线失效，重排不要求重批，重新呈现后旧轮次无效，消费许可持久化',()=>{
  const {a,cwd} = fixture()
  const v1 = a.record(a.read().version,item)
  const v2 = a.plan(v1.version,[step],3)
  const v3 = a.plan(v2.version,[{...step,risk:true}],5)
  assert.equal(v3.proposed,3)
  const v4 = a.plan(v3.version,[{...step,check:'重启读回'}],7)
  assert.equal(v4.proposed,7)
  assert.throws(()=>a.consume(v4.version,6),/授权/)
  a.consume(v4.version,9)
  const again = memory({cwd,id:'../unsafe'})
  assert.throws(()=>again.consume(again.read().version,9),/授权/)
  const changed = a.record(a.read().version,{...item,seq:10,text:'改为云同步'},false,true)
  assert.equal(changed.current,false)
  assert.throws(()=>a.consume(changed.version,11),/授权/)
})

test('外链目录拒写，敏感信息不写入',()=>{
  const {cwd,a} = fixture()
  assert.throws(()=>a.record(a.read().version,{...item,text:'密钥：demo'}),/密钥/)
  const other = folder()
  const linked = folder()
  symlinkSync(other,join(linked,'.dsh-align'),'junction')
  assert.throws(()=>memory({cwd:linked,id:'x'}).read(),/链接/)
  assert.equal(existsSync(join(other,'sessions')),false)
  const dir = memory({cwd,id:'more'}).dir
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'brief.md'),'手工记录')
  assert.throws(()=>memory({cwd,id:'more'}).read(),/brief.md/)
})
