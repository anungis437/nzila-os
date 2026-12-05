/**
 * Honouring a member's notification preferences (C17). Pure: given the stored preferences, the notification and the
 * organization's time zone, decide whether it is sent now, suppressed or deferred.
 *
 *   - a channel the member turned off is never used;
 *   - a category the member turned off is not sent, except security alerts, which no preference suppresses;
 *   - during the member's quiet hours (read in the organization's own time zone) a notification that is neither urgent nor a
 *     security alert is deferred to the end of the quiet period, never dropped: a retry with the same idempotency key is
 *     decided again and sends once the period has ended.
 */
export const NOTIFICATION_CATEGORIES = ['claim_update', 'document_update', 'deadline_alert', 'system_announcement', 'security_alert'] as const
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number]

export interface StoredNotificationPreferences {
  emailEnabled: boolean | null
  smsEnabled: boolean | null
  pushEnabled: boolean | null
  inAppEnabled: boolean | null
  claimUpdates: boolean | null
  documentUpdates: boolean | null
  deadlineAlerts: boolean | null
  systemAnnouncements: boolean | null
  quietHoursStart: string | null
  quietHoursEnd: string | null
}

export type PreferenceDecision =
  | { action: 'send' }
  | { action: 'suppress'; reason: string }
  | { action: 'defer'; reason: string; until: string }

const CATEGORY_PREFERENCE: Record<Exclude<NotificationCategory, 'security_alert'>, keyof StoredNotificationPreferences> = {
  claim_update: 'claimUpdates',
  document_update: 'documentUpdates',
  deadline_alert: 'deadlineAlerts',
  system_announcement: 'systemAnnouncements',
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/
const minutes = (value: string) => {
  const m = HHMM.exec(value)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

/** The local wall-clock minute of the day and calendar day of `now` in `timeZone`. */
function localClock(now: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .formatToParts(now).map((p) => [p.type, p.value]))
  return { minute: Number(parts.hour) * 60 + Number(parts.minute) }
}

export function decideNotificationPreference(input: {
  preferences: StoredNotificationPreferences | null
  channel: 'email' | 'sms' | 'push' | 'in_app'
  category?: NotificationCategory
  priority?: string
  now: Date
  timeZone: string
}): PreferenceDecision {
  const prefs = input.preferences
  if (!prefs) return { action: 'send' }
  const channelEnabled = { email: prefs.emailEnabled, sms: prefs.smsEnabled, push: prefs.pushEnabled, in_app: prefs.inAppEnabled }[input.channel]
  if (channelEnabled === false) return { action: 'suppress', reason: `suppressed: ${input.channel} disabled by user preference` }
  const category = input.category
  const security = category === 'security_alert'
  if (category && category !== 'security_alert' && prefs[CATEGORY_PREFERENCE[category]] === false)
    return { action: 'suppress', reason: `suppressed: ${category} disabled by user preference` }
  if (security || input.priority === 'urgent') return { action: 'send' }
  const start = prefs.quietHoursStart ? minutes(prefs.quietHoursStart) : null
  const end = prefs.quietHoursEnd ? minutes(prefs.quietHoursEnd) : null
  if (start === null || end === null || start === end) return { action: 'send' }
  const now = localClock(input.now, input.timeZone).minute
  const inside = start < end ? now >= start && now < end : now >= start || now < end
  if (!inside) return { action: 'send' }
  const wait = (end - now + 1440) % 1440
  const until = new Date(Math.floor(input.now.getTime() / 60000) * 60000 + wait * 60000).toISOString()
  return { action: 'defer', reason: `deferred: quiet hours until ${prefs.quietHoursEnd}`, until }
}
