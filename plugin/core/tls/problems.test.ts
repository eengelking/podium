// problems.ts: what an error code means to the person, word for word (#584, #650, #672, #948).
import { describe, test, expect } from 'claude-code/testing'
import { CLOCK_SKEW_MS, configProblemFor, localStamp, nameMismatchProblem, problemFor, refusedProblem } from './problems.ts'

const NOW = Date.parse('2026-02-01T00:00:00Z')

describe('what a helper error means to the person (#584)', () => {
  test('each failure a person can act on has words, and an outage has none', () => {
    expect(problemFor('CLIENT_CERT_REJECTED', 'h')?.text).toContain('Admin')
    expect(problemFor('ALTNAME', 'podium.lan:4318')?.text).toContain('podium.lan:4318')
    expect(problemFor('UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'h')?.text).toContain('CA')
    expect(problemFor('CERT_HAS_EXPIRED', 'h')?.status).toBe('server certificate expired')
    expect(problemFor('ECONNREFUSED', 'h')).toBeNull()
  })

  test('the three ways a server certificate fails to chain to the CA read the same', () => {
    for (const code of ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT']) {
      expect(problemFor(code, 'h')).toEqual({ code, status: 'server not trusted', text: 'The server’s certificate is not signed by the CA in your reporter config file. Ask an Admin for a new file.' })
    }
  })

  test('a wrong server name, a refused certificate and any other certificate code have their own words', () => {
    expect(problemFor('ALTNAME', 'podium.lan:4318')).toEqual({ code: 'ALTNAME', status: 'wrong server name', text: "The server's certificate is not for podium.lan:4318. The address in the reporter config file does not match the server." })
    expect(problemFor('CLIENT_CERT_REJECTED', 'h')).toMatchObject({ status: 'certificate refused' })
    expect(problemFor('CERT_HAS_EXPIRED', 'h')?.text).toBe("The server's own certificate has expired. Tell whoever runs the Podium server.")
    expect(problemFor('CERT_REVOKED', 'h')).toEqual({ code: 'CERT_REVOKED', status: 'server certificate refused', text: "The server's certificate was refused (CERT_REVOKED)." })
  })

  test('an expired or not-yet-valid server certificate with the server\'s time unknown says the clock may be wrong, with this machine\'s date (#650)', () => {
    const clock = { now: NOW }
    for (const code of ['CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID']) {
      const p = problemFor(code, 'h', clock)
      expect(p).toMatchObject({ code, status: 'check the clock' })
      expect(p?.text).toContain('2026-02-01 00:00 UTC')
      expect(p?.text).toMatch(/check the system (date|clock)/i)
      expect(p?.text).not.toMatch(/is wrong\b|is certainly/i)
    }
  })

  test('with the server\'s time known, only a clock that disagrees with it is blamed (#650)', () => {
    const apart = problemFor('CERT_HAS_EXPIRED', 'h', { now: NOW, serverNow: NOW - 2 * 86_400_000 })
    expect(apart?.status).toBe('check the clock')
    expect(apart?.text).toContain('2026-02-01 00:00 UTC')
    expect(apart?.text).toContain('2026-01-30 00:00 UTC')
    // Within a few minutes the clock is not the cause: the certificate really is expired.
    expect(problemFor('CERT_HAS_EXPIRED', 'h', { now: NOW, serverNow: NOW - 60_000 })?.status).toBe('server certificate expired')
    expect(problemFor('CERT_NOT_YET_VALID', 'h', { now: NOW, serverNow: NOW })?.status).toBe('server certificate refused')
    expect(problemFor('CERT_HAS_EXPIRED', 'h', { now: NOW, serverNow: NOW - CLOCK_SKEW_MS })?.status).toBe('server certificate expired')
    expect(problemFor('CERT_HAS_EXPIRED', 'h', { now: NOW, serverNow: NOW - CLOCK_SKEW_MS - 1 })?.status).toBe('check the clock')
  })

  test('an expired certificate names the date and asks for a new config, and a renewal the server refused asks for a reissue (#585, #665)', () => {
    expect(problemFor('CERT_EXPIRED', 'h', undefined, '2026-01-15')).toMatchObject({ status: 'certificate expired' })
    expect(problemFor('CERT_EXPIRED', 'h', undefined, '2026-01-15')?.text).toBe('Your Podium certificate expired on 2026-01-15. Ask an Admin to generate a new reporter config.')
    expect(problemFor('CERT_EXPIRED', 'h')?.text).toContain('Admin')
    expect(problemFor('CERT_PAST_GRACE', 'h')).not.toMatchObject({ status: 'certificate expired' })
    expect(problemFor('CERT_RENEWAL_REFUSED', 'h')).toMatchObject({ status: 'certificate refused' })
    expect(problemFor('CERT_RENEWAL_REFUSED', 'h')?.text).toContain('reissue')
  })

  test('a connection closed right after the handshake is worded as a maybe, not as a revoked certificate', () => {
    const t = problemFor('CLOSED_AFTER_HANDSHAKE', 'h')
    expect(t?.status).toBe('server closed connection')
    expect(t?.text).toContain('restarted')
    expect(t?.text).toContain('did not accept your certificate')
  })
})

describe('what a config file failure means to the person (#672, #948)', () => {
  test('a config file other people can read says how to close it', () => {
    expect(configProblemFor('CONFIG_PERMISSIONS', undefined, '/p')).toEqual({ code: 'CONFIG_PERMISSIONS', status: 'config too open', text: 'The reporter config file /p can be read by other people, and it holds your private key. Run: chmod 600 /p' })
  })

  test('a file that cannot be used says why, in the status line cut to fit and in the sentence whole', () => {
    expect(configProblemFor('CONFIG_INVALID', 'x', '/p')).toEqual({ code: 'CONFIG_INVALID', status: 'config unreadable: x', text: 'The reporter config file /p cannot be used: x.' })
    expect(configProblemFor('CONFIG_MISSING', undefined, '/p')).toEqual({ code: 'CONFIG_MISSING', status: 'config unreadable', text: 'The reporter config file /p cannot be used: CONFIG_MISSING.' })
    expect(configProblemFor('CONFIG_INVALID', '', '/p')?.status).toBe('config unreadable')
    const long = configProblemFor('CONFIG_INVALID', 'x'.repeat(200), '/p')
    expect(long?.status).toBe(`config unreadable: ${'x'.repeat(59)}…`)
    expect(long?.text).toBe(`The reporter config file /p cannot be used: ${'x'.repeat(200)}.`)
    expect(configProblemFor('CONFIG_INVALID', 'x'.repeat(60), '/p')?.status).toBe(`config unreadable: ${'x'.repeat(60)}`)
  })

  test('any other code is not about the config file, and each reporter words it for its own connection', () => {
    expect(configProblemFor('HELPER_EXITED', undefined, '/p')).toBeNull()
    expect(configProblemFor('CERT_EXPIRED', 'x', '/p')).toBeNull()
  })
})

describe('a file for another name (#948)', () => {
  test('says whose file it is and what to change', () => {
    expect(nameMismatchProblem('Dana', 'Boss')).toEqual({ code: 'NAME_MISMATCH', status: 'wrong config for this name', text: 'The reporter config file is for "Dana", but this session reports as "Boss". Use the file for "Boss", or change the name.' })
    expect(nameMismatchProblem('Dana', 'Boss', 'PODIUM_USER', true).text).toBe('The reporter config file is for "Dana", but this session reports as "Boss", and "Boss" comes from PODIUM_USER. Use the file for "Boss", or leave that empty so the session takes the file\'s name.')
    expect(nameMismatchProblem('Dana', 'Boss', 'the held identity', false).text).toContain('or change the name.')
  })
})

describe('a refused certificate that an Admin replaced says so (#1434)', () => {
  // Built from local parts: the words are in the machine's own time, so the test holds in any time zone.
  const AT = new Date(2026, 10, 26, 14, 2).getTime()

  test('the server names who replaced it and when, in the same words for every harness', () => {
    const p = refusedProblem('h', JSON.stringify({ ok: false, error: 'client certificate refused', replaced: { by: 'Dana', at: AT } }))
    expect(p).toEqual({ code: 'CERT_REPLACED', status: 'certificate replaced', text: 'This certificate was replaced by Dana (an Admin) on Nov 26 at 2:02 PM. Save the new reporter config in ~/.podium/ and start a new session.' })
  })

  test('the admin secret is "Admin" alone, and a person who is an Admin is "Dana (an Admin)"', () => {
    for (const by of ['Admin', 'admin', 'ADMIN']) {
      expect(refusedProblem('h', JSON.stringify({ replaced: { by, at: AT } }))?.text).toBe('This certificate was replaced by Admin on Nov 26 at 2:02 PM. Save the new reporter config in ~/.podium/ and start a new session.')
    }
    expect(refusedProblem('h', JSON.stringify({ replaced: { by: 'Dana', at: AT } }))?.text).toContain('replaced by Dana (an Admin) on')
  })

  test('a time is told in the machine\'s own time, 12-hour, with no zone: midnight is 12:05 AM and noon 12:30 PM', () => {
    expect(localStamp(new Date(2026, 10, 26, 0, 5).getTime())).toBe('Nov 26 at 12:05 AM')
    expect(localStamp(new Date(2026, 10, 26, 12, 30).getTime())).toBe('Nov 26 at 12:30 PM')
    expect(localStamp(new Date(2026, 0, 3, 9, 7).getTime())).toBe('Jan 3 at 9:07 AM')
    expect(localStamp(new Date(2026, 11, 31, 23, 59).getTime())).toBe('Dec 31 at 11:59 PM')
  })

  test('a refusal with no word of a replacement, a body that is not JSON and a replacement that is not well formed read as a refused certificate', () => {
    for (const body of ['', 'not json', '{}', '{"replaced":{"by":"Dana"}}', '{"replaced":{"by":7,"at":1}}', '{"replaced":{"by":"Dana","at":"x"}}', 'null', '[1]']) {
      expect(refusedProblem('h', body)).toEqual(problemFor('CLIENT_CERT_REJECTED', 'h'))
    }
  })

  test('a name with control characters or a long one cannot take over the line', () => {
    const p = refusedProblem('h', JSON.stringify({ replaced: { by: `Da\u001b[31mna${'x'.repeat(200)}`, at: AT } }))
    expect(p?.text).not.toMatch(/[\u0000-\u001f]/)
    expect(p?.text.length).toBeLessThan(300)
  })
})
