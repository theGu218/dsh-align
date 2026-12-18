// 离线核对本轮样本。只校验记录，不能替代运行 DSH。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cases, before, expected } from './scenarios.mjs'

const file = new URL('../../docs/evidence/2026-12-18-align-a.jsonl', import.meta.url)
const rows = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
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
