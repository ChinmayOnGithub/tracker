import { db } from '@/lib/db'
import { CalendarService } from './CalendarService'
import { CalendarMonthSummaryDTO } from '../dto/CalendarMonthSummaryDTO'
import { CalendarWeekDTO, CalendarWeekDayDTO, CalendarWeekEventDTO } from '../dto/CalendarWeekDTO'
import { CalendarDayDTO, CalendarDayEventDTO } from '../dto/CalendarDayDTO'
import { getWorkedHoursByDate } from '@/modules/work/utils/sessionDuration'

function getDateStrInTimezone(d: Date, timezone?: string): string {
  if (!timezone) {
    const y = d.getUTCFullYear()
    const m = String(d.getUTCMonth() + 1).padStart(2, '0')
    const day = String(d.getUTCDate()).padStart(2, '0')
    return `${y}-${m}-${day}`
  }
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d)
    const y = parts.find(p => p.type === 'year')?.value
    const m = parts.find(p => p.type === 'month')?.value
    const day = parts.find(p => p.type === 'day')?.value
    if (y && m && day) return `${y}-${m}-${day}`
  } catch {
    // Fallback if timezone is invalid
  }
  return d.toISOString().split('T')[0]
}

export class CalendarAggregationService {
  /**
   * Generates month DTO summary list for a given year and month (1-indexed).
   */
  static async getMonthSummary(
    userId: string,
    year: number,
    month: number,
    timezone?: string
  ): Promise<CalendarMonthSummaryDTO[]> {
    // Determine start and end of the month
    const startOfMonth = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0))
    const endOfMonth = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999))
    const queryStart = new Date(startOfMonth.getTime() - 24 * 3600 * 1000)
    const queryEnd = new Date(endOfMonth.getTime() + 24 * 3600 * 1000)

    // 1. Fetch CalendarEvents with 24h buffer for timezone safety
    const occurrences = await CalendarService.getEvents(userId, queryStart, queryEnd)

    // 2. Fetch Tasks (activity templates of type TASK)
    const taskTemplates = await db.activityTemplate.findMany({
      where: {
        userId,
        type: 'TASK',
        isActive: true,
        deletedAt: null,
      },
    })
    const taskTemplateIds = taskTemplates.map(t => t.id)

    // 3. Fetch Work Tracker template ID
    const workTemplate = await db.activityTemplate.findFirst({
      where: { userId, name: 'Work Tracker', deletedAt: null },
    })
    const workTemplateId = workTemplate?.id

    // 4. Fetch all ActivityLogs in the date range
    const logs = await db.activityLog.findMany({
      where: {
        userId,
        deletedAt: null,
        logDate: {
          gte: queryStart,
          lte: queryEnd,
        },
      },
    })

    // 5. Fetch journal entries, weight records, leave records, and work sessions in the month
    const monthDaysCount = new Date(year, month, 0).getDate()
    const monthStartStr = `${year}-${String(month).padStart(2, '0')}-01`
    const monthEndStr = `${year}-${String(month).padStart(2, '0')}-${String(monthDaysCount).padStart(2, '0')}`
    const [journalEntries, weightRecords, leaveRecords, workSessions] = await Promise.all([
      db.journalEntry.findMany({
        where: { userId, deletedAt: null, journalDate: { gte: startOfMonth, lte: endOfMonth } },
      }),
      db.weightRecord.findMany({
        where: { userId, deletedAt: null, date: { gte: startOfMonth, lte: endOfMonth } },
      }),
      db.leaveRecord.findMany({
        where: {
          userId,
          status: 'APPROVED',
          deletedAt: null,
          startDate: { lte: endOfMonth },
          endDate: { gte: startOfMonth },
        },
      }),
      db.workSession.findMany({
        where: { userId, deletedAt: null, date: { gte: monthStartStr, lte: monthEndStr } },
        include: { activityLog: { select: { payload: true } } },
      }),
    ])
    const workedHoursByDate = getWorkedHoursByDate(workSessions, Date.now(), timezone)

    // Helper map to quickly find things by date string "YYYY-MM-DD"
    const daysCount = new Date(year, month, 0).getDate()
    const summaries: CalendarMonthSummaryDTO[] = []

    for (let day = 1; day <= daysCount; day++) {
      const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`

      // Filter events occurring on this day using timezone-aware dates
      const dayOccurrences = occurrences.filter(occ => {
        const occStartStr = getDateStrInTimezone(occ.start, timezone)
        const adjustedEnd = new Date(Math.max(occ.start.getTime(), occ.end.getTime() - 1))
        const occEndStr = getDateStrInTimezone(adjustedEnd, timezone)
        return dateStr >= occStartStr && dateStr <= occEndStr
      })

      // Filter logs for this day
      const dayLogs = logs.filter(l => l.logDate.toISOString().split('T')[0] === dateStr)

      // Calculate task count (logs of TASK templates completed/logged on this day)
      const dayTaskLogs = dayLogs.filter(l => taskTemplateIds.includes(l.activityId))
      const taskCount = dayTaskLogs.length

      // Filter worked hours (canonical source: WorkSession records, fallback to ActivityLog)
      const workLog = workTemplateId ? dayLogs.find(l => l.activityId === workTemplateId) : null
      const sessionHours = workedHoursByDate.get(dateStr)
      const workedHours = sessionHours !== undefined ? sessionHours : (workLog ? (workLog.amount ?? 0) : 0)

      // Check journal, weight, leave
      const hasJournal = journalEntries.some(j => j.journalDate.toISOString().split('T')[0] === dateStr)
      const hasWeight = weightRecords.some(w => w.date.toISOString().split('T')[0] === dateStr)
      const hasLeave = leaveRecords.some(l => {
        const lStartStr = l.startDate.toISOString().split('T')[0]
        const lEndStr = l.endDate.toISOString().split('T')[0]
        return dateStr >= lStartStr && dateStr <= lEndStr
      })

      // Determine highest priority task on this day
      let highestPriorityTask = null
      if (dayTaskLogs.length > 0) {
        // Find the log linked to highest priority template
        const sortedTasks = dayTaskLogs
          .map(l => taskTemplates.find(t => t.id === l.activityId))
          .filter((t): t is Exclude<typeof t, undefined> => !!t)
          .sort((a, b) => {
            const priorities: Record<string, number> = { LOW: 1, MEDIUM: 2, NORMAL: 3, HIGH: 4, CRITICAL: 5 }
            return (priorities[b.priority] || 0) - (priorities[a.priority] || 0)
          })
        if (sortedTasks.length > 0) {
          highestPriorityTask = {
            id: sortedTasks[0].id,
            title: sortedTasks[0].name,
            priority: sortedTasks[0].priority as 'LOW' | 'MEDIUM' | 'NORMAL' | 'HIGH' | 'CRITICAL',
            color: sortedTasks[0].color,
          }
        }
      }

      // Compute statusColor mapping
      let statusColor = 'bg-slate-100 dark:bg-zinc-800'
      if (hasLeave) {
        statusColor = 'bg-amber-100 dark:bg-amber-950/40 border border-amber-300'
      } else if (workedHours >= 8) {
        statusColor = 'bg-emerald-100 dark:bg-emerald-950/40 border border-emerald-300'
      }

      summaries.push({
        date: dateStr,
        taskCount,
        eventCount: dayOccurrences.length,
        workedHours,
        highestPriorityTask,
        hasJournal,
        hasWeight,
        hasLeave,
        statusColor,
      })
    }

    return summaries
  }

  /**
   * Generates week DTO for 7 days starting from startOfWeekStr ("YYYY-MM-DD").
   */
  static async getWeekView(
    userId: string,
    startOfWeekStr: string,
    timezone?: string
  ): Promise<CalendarWeekDTO> {
    const startOfWeek = new Date(`${startOfWeekStr}T00:00:00.000Z`)
    const endOfWeek = new Date(startOfWeek.getTime() + 7 * 24 * 3600 * 1000 - 1)
    const queryStart = new Date(startOfWeek.getTime() - 24 * 3600 * 1000)
    const queryEnd = new Date(endOfWeek.getTime() + 24 * 3600 * 1000)

    // 1. Get occurrences in the range with 24h buffer for timezone safety
    const occurrences = await CalendarService.getEvents(userId, queryStart, queryEnd)

    // 2. Fetch Work Tracker template ID and logs
    const workTemplate = await db.activityTemplate.findFirst({
      where: { userId, name: 'Work Tracker', deletedAt: null },
    })
    const workTemplateId = workTemplate?.id

    const logs = await db.activityLog.findMany({
      where: {
        userId,
        deletedAt: null,
        logDate: { gte: queryStart, lte: queryEnd },
      },
    })

    // 3. Fetch leaves and work sessions
    const weekEndStr = new Date(startOfWeek.getTime() + 6 * 24 * 3600 * 1000).toISOString().split('T')[0]
    const [leaves, workSessions] = await Promise.all([
      db.leaveRecord.findMany({
        where: {
          userId,
          status: 'APPROVED',
          deletedAt: null,
          startDate: { lte: endOfWeek },
          endDate: { gte: startOfWeek },
        },
      }),
      db.workSession.findMany({
        where: { userId, deletedAt: null, date: { gte: startOfWeekStr, lte: weekEndStr } },
        include: { activityLog: { select: { payload: true } } },
      }),
    ])
    const workedHoursByDate = getWorkedHoursByDate(workSessions, Date.now(), timezone)

    const days: CalendarWeekDayDTO[] = []

    for (let i = 0; i < 7; i++) {
      const d = new Date(startOfWeek.getTime() + i * 24 * 3600 * 1000)
      const dateStr = d.toISOString().split('T')[0]

      // Filter events occurring on this day using timezone-aware dates
      const dayOccurrences = occurrences.filter(occ => {
        const occStartStr = getDateStrInTimezone(occ.start, timezone)
        const adjustedEnd = new Date(Math.max(occ.start.getTime(), occ.end.getTime() - 1))
        const occEndStr = getDateStrInTimezone(adjustedEnd, timezone)
        return dateStr >= occStartStr && dateStr <= occEndStr
      })

      const dayLogs = logs.filter(l => l.logDate.toISOString().split('T')[0] === dateStr)

      const dayEvents: CalendarWeekEventDTO[] = dayOccurrences.map(occ => {
        let status: string | undefined = undefined
        if (occ.trackerArtifactType === 'task' && occ.trackerArtifactId) {
          const matchingLog = dayLogs.find(l => l.activityId === occ.trackerArtifactId)
          if (matchingLog && (matchingLog.status === 'done' || matchingLog.status === 'paid')) {
            status = 'done'
          }
        }
        return {
          id: occ.id,
          title: occ.title,
          start: occ.start.toISOString(),
          end: occ.end.toISOString(),
          allDay: occ.allDay,
          color: occ.color,
          type: occ.type,
          trackerArtifactId: occ.trackerArtifactId,
          trackerArtifactType: occ.trackerArtifactType,
          status,
        }
      })

      // Get worked hours from WorkSession records (fallback to ActivityLog)
      const workLog = workTemplateId ? dayLogs.find(l => l.activityId === workTemplateId) : null
      const sessionHours = workedHoursByDate.get(dateStr)
      const workedHours = sessionHours !== undefined ? sessionHours : (workLog ? (workLog.amount ?? 0) : 0)

      // Check if leave exists on this day
      const isLeave = leaves.some(l => {
        const lStartStr = l.startDate.toISOString().split('T')[0]
        const lEndStr = l.endDate.toISOString().split('T')[0]
        return dateStr >= lStartStr && dateStr <= lEndStr
      })

      days.push({
        date: dateStr,
        events: dayEvents,
        workedHours,
        isLeave,
      })
    }

    return { days }
  }

  /**
   * Generates detailed Day DTO for dateStr ("YYYY-MM-DD").
   */
  static async getDayView(
    userId: string,
    dateStr: string,
    timezone?: string
  ): Promise<CalendarDayDTO> {
    const dayStart = new Date(`${dateStr}T00:00:00.000Z`)
    const dayEnd = new Date(`${dateStr}T23:59:59.999Z`)
    const midDay = new Date(`${dateStr}T12:00:00.000Z`)

    // 1. Fetch CalendarEvents
    const occurrences = await CalendarService.getEvents(userId, dayStart, dayEnd)
    const dayEvents: CalendarDayEventDTO[] = occurrences.map(occ => ({
      id: occ.id,
      title: occ.title,
      start: occ.start.toISOString(),
      end: occ.end.toISOString(),
      allDay: occ.allDay,
      color: occ.color,
      type: occ.type,
      trackerArtifactId: occ.trackerArtifactId,
      trackerArtifactType: occ.trackerArtifactType,
      status: 'confirmed',
      description: occ.description,
    }))

    // 2. Fetch Tasks (all active TASK templates)
    const tasksRaw = await db.activityTemplate.findMany({
      where: { userId, type: 'TASK', isActive: true, deletedAt: null },
    })

    // Fetch logs of the day to see status
    const dayLogs = await db.activityLog.findMany({
      where: { userId, logDate: midDay, deletedAt: null },
    })

    const tasks = tasksRaw.map(t => {
      const log = dayLogs.find(l => l.activityId === t.id)
      return {
        id: t.id,
        title: t.name,
        status: log ? log.status : 'cleared',
        priority: t.priority,
        color: t.color,
      }
    })

    // 3. Work hours (canonical source: WorkSession records)
    const [workTemplate, dayWorkSessions] = await Promise.all([
      db.activityTemplate.findFirst({
        where: { userId, name: 'Work Tracker', deletedAt: null },
      }),
      db.workSession.findMany({
        where: { userId, date: dateStr, deletedAt: null },
        include: { activityLog: { select: { payload: true } } },
        orderBy: { createdAt: 'asc' },
      }),
    ])
    const workLog = workTemplate ? dayLogs.find(l => l.activityId === workTemplate.id) : null
    const dayWorkedHoursMap = getWorkedHoursByDate(dayWorkSessions, Date.now(), timezone)
    const sessionDayHours = dayWorkedHoursMap.get(dateStr)
    const dayWorkedHours = sessionDayHours !== undefined ? sessionDayHours : (workLog ? (workLog.amount ?? 0) : 0)

    let workStatus: 'office' | 'wfh' | 'cleared' = 'cleared'
    let workDetails = null

    if (dayWorkSessions.length > 0) {
      const latestSession = dayWorkSessions[dayWorkSessions.length - 1]
      workStatus = latestSession.mode === 'wfh' ? 'wfh' : 'office'
      const payload = workLog?.payload as Record<string, unknown> | null
      workDetails = {
        inTime: (payload?.inTime as string) || undefined,
        outTime: (payload?.outTime as string) || undefined,
        hours: dayWorkedHours,
      }
    } else if (workLog) {
      workStatus = workLog.status === 'wfh' ? 'wfh' : 'office'
      const payload = workLog.payload as Record<string, unknown> | null
      workDetails = {
        inTime: (payload?.inTime as string) || undefined,
        outTime: (payload?.outTime as string) || undefined,
        hours: workLog.amount || undefined,
      }
    }

    // 4. Journal Entry
    const journalEntryRaw = await db.journalEntry.findFirst({
      where: { userId, journalDate: { gte: dayStart, lte: dayEnd }, deletedAt: null },
    })
    const journalEntry = journalEntryRaw
      ? {
          id: journalEntryRaw.id,
          title: journalEntryRaw.mood || 'Journal Entry',
          content: journalEntryRaw.content,
        }
      : null

    // 5. Weight Record
    const weightRecord = await db.weightRecord.findFirst({
      where: { userId, date: { gte: dayStart, lte: dayEnd }, deletedAt: null },
    })
    const weight = weightRecord ? weightRecord.weight : null

    // 6. Leave Record
    const leaveRecord = await db.leaveRecord.findFirst({
      where: {
        userId,
        status: 'APPROVED',
        deletedAt: null,
        startDate: { lte: dayEnd },
        endDate: { gte: dayStart },
      },
    })
    const isLeave = !!leaveRecord
    const leaveDetails = leaveRecord
      ? {
          type: leaveRecord.leaveType,
          status: leaveRecord.status,
        }
      : null

    // 7. Habits (all other active daily activity templates)
    const habitTemplates = await db.activityTemplate.findMany({
      where: {
        userId,
        isActive: true,
        deletedAt: null,
        recurrenceType: 'daily',
        NOT: {
          OR: [
            { type: 'TASK' },
            { name: 'Work Tracker' },
          ],
        },
      },
    })

    const habits = habitTemplates.map(h => {
      const log = dayLogs.find(l => l.activityId === h.id)
      return {
        id: h.id,
        name: h.name,
        completed: log ? log.status === 'done' || log.status === 'paid' : false,
        streak: 0, // Simplified for DTO representation
      }
    })

    return {
      date: dateStr,
      events: dayEvents,
      tasks,
      workedHours: dayWorkedHours,
      workStatus,
      workDetails,
      journalEntry,
      weight,
      habits,
      isLeave,
      leaveDetails,
    }
  }
}
