import { describe, expect, it } from 'vitest'
import { decideNotificationPreference, type StoredNotificationPreferences } from '../preference-policy'

const prefs = (over: Partial<StoredNotificationPreferences> = {}): StoredNotificationPreferences => ({
  emailEnabled: true, smsEnabled: false, pushEnabled: true, inAppEnabled: true,
  claimUpdates: true, documentUpdates: true, deadlineAlerts: true, systemAnnouncements: true,
  quietHoursStart: null, quietHoursEnd: null, ...over,
})
// 23:30 in Toronto (EST, UTC-5) on 2027-01-15.
const lateEvening = new Date('2027-01-16T04:30:00Z')
const zone = 'America/Toronto'

describe('notification preferences', () => {
  it('never uses a channel the member turned off', () => {
    expect(decideNotificationPreference({ preferences: prefs(), channel: 'sms', now: lateEvening, timeZone: zone }))
      .toEqual({ action: 'suppress', reason: 'suppressed: sms disabled by user preference' })
  })

  it('honours a category the member turned off, but never suppresses a security alert', () => {
    const off = prefs({ claimUpdates: false, systemAnnouncements: false })
    expect(decideNotificationPreference({ preferences: off, channel: 'email', category: 'claim_update', now: lateEvening, timeZone: zone }))
      .toMatchObject({ action: 'suppress' })
    expect(decideNotificationPreference({ preferences: off, channel: 'email', category: 'security_alert', now: lateEvening, timeZone: zone }))
      .toEqual({ action: 'send' })
    expect(decideNotificationPreference({ preferences: off, channel: 'email', category: 'deadline_alert', now: lateEvening, timeZone: zone }))
      .toEqual({ action: 'send' })
  })

  it('defers, never drops, a routine notification inside quiet hours read in the organization zone, to the end of the period', () => {
    const quiet = prefs({ quietHoursStart: '22:00', quietHoursEnd: '07:00' })
    expect(decideNotificationPreference({ preferences: quiet, channel: 'email', category: 'claim_update', now: lateEvening, timeZone: zone }))
      .toEqual({ action: 'defer', reason: 'deferred: quiet hours until 07:00', until: '2027-01-16T12:00:00.000Z' })
    // The same instant is early afternoon in Tokyo: outside the member's quiet hours there.
    expect(decideNotificationPreference({ preferences: quiet, channel: 'email', category: 'claim_update', now: lateEvening, timeZone: 'Asia/Tokyo' }))
      .toEqual({ action: 'send' })
  })

  it('urgent and security notifications ignore quiet hours', () => {
    const quiet = prefs({ quietHoursStart: '22:00', quietHoursEnd: '07:00' })
    expect(decideNotificationPreference({ preferences: quiet, channel: 'email', priority: 'urgent', now: lateEvening, timeZone: zone })).toEqual({ action: 'send' })
    expect(decideNotificationPreference({ preferences: quiet, channel: 'email', category: 'security_alert', now: lateEvening, timeZone: zone })).toEqual({ action: 'send' })
  })

  it('a member with no stored preferences receives everything', () => {
    expect(decideNotificationPreference({ preferences: null, channel: 'sms', now: lateEvening, timeZone: zone })).toEqual({ action: 'send' })
  })
})
