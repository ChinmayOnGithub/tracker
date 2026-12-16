import { db } from '../db'
import { analyzeRecurrence, isOccurrenceValidForDate, getTodayDateStr } from '../recurrence'
import { zonedDateTimeToUTC } from '../dateUtils'
import { ActivityTemplate, ActivityLog, TimelineItem, RecurrenceType, Priority } from '@/types'
import { ParsedCalendarEvent } from '../providers'

export async function fetchRecurrenceLogs(
  userId: string,
  templates: { id: string; recurrenceType: string }[],
  adminCheck: boolean = false
): Promise<ActivityLog[]> {
  // Only current templates are relevant to recurrence calculations. Excluding
  // logs for removed templates avoids scanning unrelated user history.
  const templateIds = templates.map((template) => template.id)
  const whereClause = adminCheck
    ? { OR: [{ userId }, { userId: null }], deletedAt: null, activityId: { in: templateIds } }
    : { userId, deletedAt: null, activityId: { in: templateIds } }

  // 1. Get the latest log of each template
  const latestLogs = await db.activityLog.findMany({
    where: whereClause,
    orderBy: { logDate: 'desc' },
    distinct: ['activityId']
  })

  // 2. Get the latest completion log of each template
  const latestCompletions = await db.activityLog.findMany({
    where: {
      ...whereClause,
      status: { notIn: ['skipped', 'postponed', 'reminder'] }
    },
    orderBy: { logDate: 'desc' },
    distinct: ['activityId']
  })

  // 3. Get recent logs (last 30 days) for daily templates to compute streaks
  const dailyTemplates = templates.filter(t => t.recurrenceType === 'daily')
  const dailyTemplateIds = dailyTemplates.map(t => t.id)
  
  const thirtyDaysAgo = new Date()
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30)

  const recentDailyLogs = dailyTemplateIds.length > 0 ? await db.activityLog.findMany({
    where: {
      ...whereClause,
      activityId: { in: dailyTemplateIds },
      logDate: { gte: thirtyDaysAgo },
      status: { notIn: ['skipped', 'postponed', 'reminder'] }
    },
    orderBy: { logDate: 'desc' }
  }) : []

  // 4. Get all logs of the ±7 days window to cover recent history and upcoming scheduled tasks
  const sevenDaysAgo = new Date()
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7)
  sevenDaysAgo.setHours(0, 0, 0, 0)

  const sevenDaysAhead = new Date()
  sevenDaysAhead.setDate(sevenDaysAhead.getDate() + 7)
  sevenDaysAhead.setHours(23, 59, 59, 999)

  const windowLogs = await db.activityLog.findMany({
    where: {
      ...whereClause,
      logDate: {
        gte: sevenDaysAgo,
        lte: sevenDaysAhead,
      }
    },
    orderBy: { logDate: 'desc' }
  })

  // Combine and de-duplicate by ID
  const logsMap = new Map<string, ActivityLog>()
  latestLogs.forEach(l => logsMap.set(l.id, l as unknown as ActivityLog))
  latestCompletions.forEach(l => logsMap.set(l.id, l as unknown as ActivityLog))
  recentDailyLogs.forEach(l => logsMap.set(l.id, l as unknown as ActivityLog))
  windowLogs.forEach(l => logsMap.set(l.id, l as unknown as ActivityLog))

  return Array.from(logsMap.values())
}

export class TimelineService {
  /**
   * Generates the unified timeline of occurrences for a specific user and date.
   */
  static async generateTimeline(params: {
    userId: string
    todayStr: string
    calendarEvents: ParsedCalendarEvent[]
  }): Promise<TimelineItem[]> {
    const { userId, todayStr, calendarEvents } = params

    // 1. Fetch templates, logs, approved leaves, and user timezone for the day
    const [templatesRaw, logsRaw, leaveRecords, generalSetting] = await Promise.all([
      db.activityTemplate.findMany({
        where: { userId, isActive: true, deletedAt: null },
        include: { tags: true },
        orderBy: { sortOrder: 'asc' }
      }),
      db.activityLog.findMany({
        where: { userId, logDate: new Date(`${todayStr}T12:00:00.000Z`), deletedAt: null }
      }),
      db.leaveRecord.findMany({
        where: {
          userId,
          status: 'APPROVED',
          deletedAt: null,
          startDate: { lte: new Date(`${todayStr}T23:59:59.999Z`) },
          endDate: { gte: new Date(`${todayStr}T00:00:00.000Z`) }
        }
      }),
      db.userSetting.findUnique({
        where: {
          userId_module: {
            userId,
            module: 'GENERAL'
          }
        }
      })
    ])

    const config = (generalSetting?.config || {}) as Record<string, unknown>
    const userTimezone = (typeof config.timezone === 'string' && config.timezone) ? config.timezone : 'UTC'

    const templates = templatesRaw.map(t => ({
      ...t,
      recurrenceType: t.recurrenceType as RecurrenceType,
      targetDate: t.targetDate ? t.targetDate.toISOString().split('T')[0] : null,
      metadata: t.metadata
    }))

    const logs = logsRaw.map(l => ({
      ...l,
      date: l.logDate.toISOString().split('T')[0],
      payload: l.payload
    }))

    const occurrences: TimelineItem[] = []

    // 2. Process Google Calendar events as MEETING occurrences
    for (const event of calendarEvents) {
      const isAllDay = event.isAllDay
      const start = new Date(event.start)
      const end = new Date(event.end)
      const now = new Date()
      const isFinished = !isAllDay && end < now

      occurrences.push({
        id: `google_${event.id}`,
        templateName: event.summary,
        type: 'MEETING',
        priority: 'HIGH',
        start,
        end,
        isAllDay,
        location: event.location,
        htmlLink: event.htmlLink,
        completed: isFinished,
        status: isFinished ? 'done' : undefined,
        icon: 'Calendar'
      })
    }

    // Pre-fetch all historical logs for the user to resolve the N+1 query loop
    const allLogsList = await fetchRecurrenceLogs(userId, templates)

    const logsByActivityId: Record<string, typeof allLogsList> = {}
    for (const logItem of allLogsList) {
      if (!logsByActivityId[logItem.activityId]) {
        logsByActivityId[logItem.activityId] = []
      }
      logsByActivityId[logItem.activityId].push(logItem)
    }

    // 3. Process local due activities based on recurrence analysis
    for (const template of templates) {
      // Check if the occurrence is valid for this date based on effectiveFrom
      if (!isOccurrenceValidForDate(template as unknown as ActivityTemplate, todayStr)) continue

      const templateLogsRaw = logsByActivityId[template.id] || []
      const allTemplateLogs = templateLogsRaw.map(l => ({
        ...l,
        date: l.logDate ? l.logDate.toISOString().split('T')[0] : l.date
      }))

      const analysis = analyzeRecurrence(template as unknown as ActivityTemplate, allTemplateLogs as unknown as ActivityLog[], todayStr)
      const log = logs.find(l => l.activityId === template.id)

      // Exclude completed tasks on the current day
      if (template.type === 'TASK' && todayStr === getTodayDateStr()) {
        const isCompleted = log && (log.status === 'done' || log.status === 'paid' || log.status === 'completed')
        if (isCompleted) continue
      }

      // For one_time tasks: only show on the exact due date (not overdue on future days).
      // Recurring tasks: show if due today OR overdue.
      // Always show if there's a log for today (preserves postponed/done history).
      let isDue = false
      if (log) {
        isDue = true // Always show items that have a log for today
      } else if (analysis.nextDueDate) {
        if (template.recurrenceType === 'one_time') {
          isDue = analysis.nextDueDate === todayStr // Exact date match only
        } else {
          isDue = analysis.nextDueDate <= todayStr // Due or overdue
        }
      }

      if (!isDue) continue
      const meta = (template.metadata || {}) as Record<string, unknown>
      const isAllDay = (meta.isAllDay ?? (template.type !== 'MEETING')) as boolean
      const startTime = (meta.startTime ?? '09:00') as string
      const location = (meta.location ?? undefined) as string | undefined

      let start = new Date(`${todayStr}T00:00:00Z`)
      let end = new Date(`${todayStr}T23:59:59Z`)

      if (!isAllDay) {
        start = zonedDateTimeToUTC(todayStr, startTime, userTimezone)
        const durationMins = template.estimatedDuration || 60
        end = new Date(start.getTime() + durationMins * 60 * 1000)
      }

      occurrences.push({
        id: `local_${template.id}`,
        templateId: template.id,
        templateName: template.name,
        type: template.type,
        priority: template.priority as Priority,
        start,
        end,
        isAllDay,
        location,
        notes: template.notes,
        completed: !!log,
        logId: log?.id,
        status: log?.status,
        icon: template.icon
      })
    }

    // 4. Inject leaves spanning today
    for (const leave of leaveRecords) {
      occurrences.push({
        id: `leave_${leave.id}`,
        templateName: `Time Off: ${leave.leaveType}`,
        type: 'LEAVE',
        priority: 'HIGH',
        start: leave.startDate,
        end: leave.endDate,
        isAllDay: true,
        completed: true,
        status: 'done',
        icon: 'Calendar',
        notes: leave.notes
      })
    }

    // 5. Sort occurrences: Timed (non-all-day) items first, then all-day sorted by priority
    return occurrences.sort((a, b) => {
      if (a.isAllDay !== b.isAllDay) return a.isAllDay ? 1 : -1
      if (!a.isAllDay) return a.start.getTime() - b.start.getTime()
      
      const priorityWeight = (p: string) => {
        if (p === 'CRITICAL') return 4
        if (p === 'HIGH') return 3
        if (p === 'MEDIUM' || p === 'NORMAL') return 2
        return 1
      }
      return priorityWeight(b.priority) - priorityWeight(a.priority)
    })
  }
}
