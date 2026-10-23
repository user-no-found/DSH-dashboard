import assert from 'node:assert/strict'
import test from 'node:test'
import { gpuSnapshots, parseNvidiaMetrics, readNvidiaMetrics } from '../lib/host/gpu.js'
import { resolveConfig } from '../lib/config.js'

const controller = (busAddress, extra = {}) => ({ vendor: 'NVIDIA', model: 'Tesla P4', busAddress, vram: 7680, ...extra })

test('an idle NVIDIA card reports real zeros even when the graphics library drops its zero fields', () => {
  const metrics = parseNvidiaMetrics('00000000:C7:00.0, Tesla P4, 0, 7680, 0\n')
  const [gpu] = gpuSnapshots([controller('c7:00.0')], metrics)
  assert.equal(gpu.percent, 0)
  assert.equal(gpu.memoryUsed, 0)
  assert.equal(gpu.memoryTotal, 7680 * 1048576)
  const [unsupported] = gpuSnapshots([controller('c7:00.0')], [])
  assert.equal(unsupported.percent, null)
  assert.equal(unsupported.memoryUsed, null)
})

test('driver rows match PCI identity across domains and never the controller list position', () => {
  const metrics = parseNvidiaMetrics('00000001:C7:00.0, "Tesla, remote", 78, 8192, 512\n00000000:C7:00.0, Tesla P4, 0, 7680, 0')
  const values = gpuSnapshots([controller('c7:00.0'), controller('0001:c7:00.0'),
    controller('c8:00.0', { vendor: 'AMD', model: 'Radeon', utilizationGpu: 12, memoryUsed: 64 })], metrics)
  assert.deepEqual(values.map(value => value.percent), [0, 78, 12])
  assert.equal(values[1].memoryUsed, 512 * 1048576)
  assert.equal(values[2].memoryUsed, 64 * 1048576)
  assert.equal(gpuSnapshots([], metrics)[0].model, 'Tesla, remote', 'driver measurements remain usable if general inventory fails')
})

test('unsupported, malformed and out-of-range NVIDIA data remain unknown', () => {
  const values = parseNvidiaMetrics('00000000:C7:00.0, Tesla P4, [Not Supported], 7680, N/A\n'
    + '00000000:C8:00.0, Tesla P4, 101, -5, NaN\ninvalid, wrong, 30, 100, 10\n"unterminated')
  assert.equal(values.length, 2)
  assert.equal(values[0].percent, null)
  assert.equal(values[0].memoryUsed, null)
  assert.equal(values[1].percent, null)
  assert.equal(values[1].memoryTotal, null)
})

test('a configured command failure cannot take down CPU, memory or the resource snapshot', async () => {
  const config = resolveConfig({ gpu: { nvidiaCommand: process.execPath, timeoutSeconds: .1 } }).gpu
  assert.deepEqual(await readNvidiaMetrics(config), [])
  assert.throws(() => resolveConfig({ gpu: { timeoutSeconds: 0 } }), /gpu.timeoutSeconds/)
  assert.throws(() => resolveConfig({ gpu: { nvidiaCommand: '' } }), /gpu.nvidiaCommand/)
})
