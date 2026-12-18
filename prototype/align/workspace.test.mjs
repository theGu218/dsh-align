import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync, symlinkSync, linkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { snapshot, difference, target, verify } from './dist/workspace.js'

const folder = ()=>mkdtempSync(join(tmpdir(),'align-scope-'))
test('范围按真实内容对比，能发现已有改动再次变化、删除和新增，忽略插件记录',()=>{
  const cwd=folder()
  for (const f of ['已改.txt','old.md','still.txt']) writeFileSync(join(cwd,f),'before')
  const before=snapshot(cwd)
  mkdirSync(join(cwd,'.dsh-align'))
  writeFileSync(join(cwd,'.dsh-align','project.md'),'private')
  writeFileSync(join(cwd,'已改.txt'),'after')
  unlinkSync(join(cwd,'old.md'))
  writeFileSync(join(cwd,'new.md'),'file')
  assert.deepEqual(difference(before,snapshot(cwd)).sort(),['new.md','old.md','已改.txt'])
})

test('拒绝越界、内部目录、通配符、设备名、链接、二进制和隐藏写入',()=>{
  const cwd=folder()
  writeFileSync(join(cwd,'bin.txt'),Buffer.from([0,1]))
  symlinkSync(folder(),join(cwd,'outside'),'junction')
  linkSync(join(cwd,'bin.txt'),join(cwd,'hard.txt'))
  for(const f of ['../x.txt','a/../x.md','.dsh-align/state.json','x/.git/config','*.txt','/tmp/out','C:\\x.txt',
    'foo.txt:data','aux.txt','node_modules/lib/a.js','outside/a.md','bin.txt','hard.txt','--help']) {
    assert.throws(()=>target(cwd,f),undefined,f)
  }
  mkdirSync(join(cwd,'src'))
  assert.equal(target(cwd,'src/标题 1.ts'),join(cwd,'src','标题 1.ts'))
})

test('内容验收逐项区分通过、失败、未验证，范围无误不能证明过夜运行',async()=>{
  const cwd=folder()
  writeFileSync(join(cwd,'app.txt'),'Hello\n')
  const checks = await verify(cwd,{scope:'app.txt',check:'包含「Hello」；不含「Hell」；运行一整晚'})
  assert.deepEqual(checks.map(c=>c.status),['通过','失败','未验证'])
  assert.match(checks[0].evidence,/sha256/)
})

test('真实 DSH 的读回提示可以核对，额外语义仍保留为未验证',async()=>{
  const cwd=folder()
  writeFileSync(join(cwd,'sample.txt'),'Hello\nkeep this line\n')
  const results=await verify(cwd,{scope:'sample.txt',check:'读回文件核对：包含「Hello」；不含「Helo」；运行一晚后包含「Hello」'})
  assert.deepEqual(results.map(r=>r.status),['通过','通过','未验证'])
})

test('仅显式信任的测试能执行，保留退出码，输出不落盘，无测试不能算通过',async()=>{
  const cwd=folder()
  const name='check.test.mjs'
  const step={scope:'app.txt',check:'node --test '+name}
  writeFileSync(join(cwd,'app.txt'),'sample')
  const run=async files=>(await verify(cwd,step,files))[0]
  writeFileSync(join(cwd,name),"import test from 'node:test';test('demo',()=>{throw Error('secret-example')})")
  assert.equal((await run([])).status,'未验证')
  const failed=await run([name])
  assert.equal(failed.status,'失败')
  assert.match(failed.evidence,/exit 1/)
  assert.doesNotMatch(failed.evidence,/secret-example/)
  writeFileSync(join(cwd,name),"import test from 'node:test';test('demo',()=>{})")
  assert.equal((await run([name])).status,'通过')
  writeFileSync(join(cwd,name),"import test from 'node:test';test.skip('todo',()=>{})")
  assert.equal((await run([name])).status,'未验证')
})
