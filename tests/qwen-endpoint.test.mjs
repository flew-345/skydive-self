import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { QwenTurn, qwenEndpoint } from '../src/provider-broker/qwen.mjs'

test('builds the workspace-bound Qwen 3.8 endpoint and keeps legacy fallback', () => {
  assert.equal(qwenEndpoint({ model: 'qwen3.8-omni-flash-realtime', workspaceId: 'ws-test' }),
    'wss://ws-test.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime')
  assert.equal(qwenEndpoint(), 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3.5-omni-plus-realtime')
})

test('QwenTurn accepts model and workspace options without changing legacy defaults', t => {
  class Socket extends EventEmitter {
    constructor(url) { super(); this.url = url }
    send() {}
    terminate() { this.emit('close') }
  }
  const preferred = new QwenTurn('fake', { stop() {} }, Socket, { workspaceId: 'ws-test', model: 'qwen3.8-omni-flash-realtime' })
  assert.equal(preferred.model, 'qwen3.8-omni-flash-realtime')
  assert.match(preferred.socket.url, /ws-test\.cn-beijing\.maas\.aliyuncs\.com/)
  t.after(() => preferred.end())
  const legacy = new QwenTurn('fake', { stop() {} }, Socket)
  assert.equal(legacy.model, 'qwen3.5-omni-plus-realtime')
  assert.match(legacy.socket.url, /^wss:\/\/dashscope\.aliyuncs\.com\//)
  t.after(() => legacy.end())
})
