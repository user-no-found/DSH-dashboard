import assert from 'node:assert/strict'
import test from 'node:test'
import { localStorage } from '../lib/host/storage.js'

const fs = (source, mount, type = 'ext4', size = 1e12) => ({ fs: source, mount, type, size, used: size * .2, available: size * .75 })
test('storage sums independent local volumes once and rejects virtual, network and container capacity', () => {
  const rows = [fs('/dev/root', '/'), fs('/dev/nvme0n1p2', '/alias'), fs('/dev/mapper/a', '/vol1', 'ext4', 2e12),
    fs('/dev/mapper/a', '/vol00/alias'), fs('/dev/mapper/b', '/vol2'), fs('trimafs', '/fs', 'trimafs', 3e12),
    fs('overlay', '/docker/one', 'overlay'), fs('cloud:remote', '/cloud', 'fuse.rclone', 2 ** 50),
    fs('server:/share', '/network', 'nfs'), fs('tmpfs', '/run', 'tmpfs'), fs('/dev/loop0', '/image')]
  const result = localStorage(rows, new Map([['/dev/root', 'device-root'], ['/dev/nvme0n1p2', 'device-root']]))
  assert.equal(result.disks.length, 3)
  assert.equal(result.storage.total, 4e12)
  assert.equal(result.storage.used, .8e12)
  assert.equal(result.storage.available, 3e12)
  assert.ok(Math.abs(result.storage.percent - .8 / 3.8 * 100) < 1e-10)
  assert.deepEqual(result.disks.map(disk => disk.mount).sort(), ['/', '/vol1', '/vol2'])
})
test('equal-size physical volumes remain distinct and unavailable storage is not zero', () => {
  assert.equal(localStorage([fs('/dev/a', '/a'), fs('/dev/b', '/b')]).storage.total, 2e12)
  assert.equal(localStorage([fs('overlay', '/', 'overlay')]).storage, null)
  assert.equal(localStorage([fs('C:', 'C:', 'NTFS'), fs('c:', 'C:/alias', 'NTFS')]).disks.length, 1)
})
