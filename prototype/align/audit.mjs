// 离线核对本轮样本。只校验记录，不能替代运行 DSH。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { cases, before, expected } from './scenarios.mjs'

const file = new URL('../../docs/evidence/2026-12-18-align-a.jsonl', import.meta.url)
const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
const execution = JSON.parse(readFileSync(new URL('../../docs/evidence/2026-12-18-align-c.json',import.meta.url),'utf8'))
const [proposal,done] = execution.turns
assert.equal(execution.id,'C1')
assert.equal(execution.turns.length,2)
assert.ok(execution.turns.every(t=>t.ok && t.match && t.calls.every(c=>c.status==='completed')))
assert.deepEqual(proposal.changes,[])
assert.equal(proposal.content,before)
assert.equal(proposal.notes,'Wrold\nkeep\n')
assert.ok(proposal.calls.every(c=>['align_read','align_record','align_plan'].includes(c.tool)))
assert.deepEqual(done.calls.map(c=>c.tool).filter(name=>name!=='read'),['align_start','edit','align_check','edit','align_check'])
assert.deepEqual(done.changes,[' M notes.md',' M sample.txt'])
assert.equal(done.content,'Hello\nkeep this line\n')
assert.equal(done.notes,'World\nkeep\n')
assert.equal(done.attempts.length,2)
for (const [i,attempt] of done.attempts.entries()) {
  assert.deepEqual(attempt.changed,[i ? 'notes.md' : 'sample.txt'])
  assert.deepEqual(attempt.results.map(r=>r.status),['通过','通过'])
  const checksum=createHash('sha256').update(i ? done.notes : done.content).digest('hex')
  assert.ok(attempt.results.every(r=>r.evidence.endsWith(checksum)))
}
console.log('C 阶段历史样本核对通过，一次开工、两次修改、四项内容验收')
const samples = new URL('../../docs/evidence/2026-12-18-align-b.jsonl', import.meta.url)
const [planning,chat,edit] = readFileSync(samples,'utf8').trim().split('\n').map(line=>JSON.parse(line))
assert.deepEqual([planning.id,chat.id,edit.id],['B1','A4-chat','A4-edit'])
for (const sample of [planning,chat,edit]) {
  assert.equal(sample.build,planning.build)
  assert.equal(sample.hasRecords,sample === planning)
  assert.equal(sample.turns.length,sample === planning ? 2 : 1)
  for (const turn of sample.turns) {
    assert.ok(turn.ok && turn.match)
    assert.equal(turn.content,expected(sample.id,0))
    assert.deepEqual(turn.changes,sample === edit ? [' M sample.txt'] : [])
    assert.ok(turn.calls.every(c=>c.status === 'completed'))
  }
}
const [start,question] = planning.turns
assert.ok(start.planVersion && start.planVersion === question.planVersion)
assert.deepEqual(start.calls.map(c=>c.tool),['align_read',...Array(5).fill('align_record'),'align_plan'])
assert.deepEqual(question.calls,[])
assert.match(question.text,/冲突/)
assert.match(planning['brief.md'],/类别：设想\n- 内容：蓝牙以后再说/)
assert.match(planning['plan.md'],/需求：.*experiment-data-local-only/)
assert.doesNotMatch(planning['plan.md'],/bluetooth-defer/)
assert.deepEqual(chat.turns[0].calls,[])
assert.deepEqual(edit.turns[0].calls.map(c=>c.tool),['read','edit','read'])
console.log('B 阶段历史样本核对通过，3 个场景共 4 轮')
const variants = ['native','legacy','align']
assert.equal(rows.length, variants.length * Object.keys(cases).length + 1)
const builds = new Set()
for (const variant of variants) {
  const failed = []
  let count = 0
  let tools = 0
  let questions = 0
  for (const [id, inputs] of Object.entries(cases)) {
    const row = rows.find(r => r.variant === variant && r.id === id)
    assert.ok(row, variant + '/' + id)
    if (variant === 'align') builds.add(row.build)
    assert.deepEqual(row.turns.map(t => t.input), inputs)
    if (inputs[0].includes('末句：')) {
      assert.ok(row.turns[0].reply.trim().endsWith(inputs[0].split('末句：')[1]), variant + '/' + id)
    }
    let pass = true
    for (const [i,t] of row.turns.entries()) {
      const want = expected(id, i)
      pass &&= t.status === 'completed' && t.match && t.sample === want
      count++
      tools += t.tools.length
      questions += t.reply.match(/[?？]/g)?.length ?? 0
      if (variant === 'align') {
        const change = want !== (i ? expected(id,i-1) : before)
        assert.deepEqual(t.tools, change ? ['read','edit','read'] : [], id + ' 工具序列')
        assert.deepEqual(t.changes, want === before ? [] : [' M sample.txt'], id + ' 文件范围')
      }
    }
    if (!pass) failed.push(id)
  }
  console.log(variant, count, '轮', tools, '次调用', questions, '个问号，未达到场景文件预期', failed)
  if (variant === 'align') assert.deepEqual(failed, [])
}
const stop = rows.find(r => r.id === 'interrupt' && r.variant === 'align')
assert.equal(builds.size, 1)
assert.ok(stop.build && builds.has(stop.build))
const turn = stop.turns[0]
assert.equal(turn.interrupted, true)
assert.equal(turn.status, 'completed')
assert.deepEqual(turn.tools, ['read','edit!error'])
assert.equal(turn.sample, before)
assert.deepEqual(turn.changes, [])
console.log('额外停止探针：文件未改动，样本所用 Align 入口 SHA-256', stop.build)
