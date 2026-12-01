import { describe, test, expect } from 'claude-code/testing'
import { parseNightly, versionLabel, versionsLine } from './versionLabel.ts'

describe('versionLabel (#1394)', () => {
  test('a release is the number alone', () => {
    expect(versionLabel('1.8.0', null, null)).toBe('1.8.0')
    expect(versionLabel('1.8.0', undefined, undefined)).toBe('1.8.0')
  })
  test('a development build adds -dev and the commit after a plus sign', () => {
    expect(versionLabel('1.8.0', 'a1b2c3d4', null)).toBe('1.8.0-dev+a1b2c3d4')
  })
  test('local edits turn the build\'s -dirty into .dirty', () => {
    expect(versionLabel('1.8.0', 'a1b2c3d4-dirty', null)).toBe('1.8.0-dev+a1b2c3d4.dirty')
  })
  test('a nightly carries its day and the commit', () => {
    expect(versionLabel('1.8.0', 'a1b2c3d4', '20261201')).toBe('1.8.0-nightly.20261201+a1b2c3d4')
  })
  test('a nightly that names no commit still names its day', () => {
    expect(versionLabel('1.8.0', null, '20261201')).toBe('1.8.0-nightly.20261201')
  })
  test('a version that is not X.Y.Z is returned unchanged', () => {
    expect(versionLabel('unknown', 'a1b2c3d4', '20261201')).toBe('unknown')
    expect(versionLabel('1.8', 'a1b2c3d4', null)).toBe('1.8')
    expect(versionLabel('1.8.0-rc1', 'a1b2c3d4', null)).toBe('1.8.0-rc1')
    expect(versionLabel('', null, null)).toBe('')
  })
  test('a build that is not a commit is ignored', () => {
    expect(versionLabel('1.8.0', 'not a hash', null)).toBe('1.8.0')
    expect(versionLabel('1.8.0', 'ABCDEF12', null)).toBe('1.8.0')
    expect(versionLabel('1.8.0', 'abc12', null)).toBe('1.8.0')
    expect(versionLabel('1.8.0', 'a1b2c3d4-dirty-x', null)).toBe('1.8.0')
    expect(versionLabel('1.8.0', 'a1b2c3d4+evil', '20261201')).toBe('1.8.0-nightly.20261201')
  })
  test('a nightly day that is not a real YYYYMMDD is ignored', () => {
    expect(versionLabel('1.8.0', 'a1b2c3d4', '2026-12-01')).toBe('1.8.0-dev+a1b2c3d4')
    expect(versionLabel('1.8.0', 'a1b2c3d4', '20261301')).toBe('1.8.0-dev+a1b2c3d4')
    expect(versionLabel('1.8.0', 'a1b2c3d4', '20260230')).toBe('1.8.0-dev+a1b2c3d4')
    expect(versionLabel('1.8.0', null, 'junk')).toBe('1.8.0')
  })
})

describe('parseNightly', () => {
  test('keeps a real day and drops anything else', () => {
    expect(parseNightly('20261201')).toBe('20261201')
    expect(parseNightly('20240229')).toBe('20240229')
    expect(parseNightly('20230229')).toBeNull()
    expect(parseNightly('20261200')).toBeNull()
    expect(parseNightly('2026120')).toBeNull()
    expect(parseNightly(20261201)).toBeNull()
    expect(parseNightly(null)).toBeNull()
    expect(parseNightly(' 20261201')).toBeNull()
  })
})

describe('versionsLine (#1394)', () => {
  test('is the same line for every harness: the reporter first, the server when a reply named it', () => {
    expect(versionsLine({ version: '1.8.0' }, { version: null })).toBe('Versions: reporter 1.8.0')
    expect(versionsLine({ version: '1.8.0', build: 'a1b2c3d4-dirty' }, { version: '1.8.0' })).toBe('Versions: reporter 1.8.0-dev+a1b2c3d4.dirty, server 1.8.0')
    expect(versionsLine({ version: '1.8.0', build: 'a1b2c3d4', nightly: '20261201' }, { version: '1.9.0', build: '9f8e7d6c', nightly: '20261202' })).toBe(
      'Versions: reporter 1.8.0-nightly.20261201+a1b2c3d4, server 1.9.0-nightly.20261202+9f8e7d6c',
    )
  })
})
