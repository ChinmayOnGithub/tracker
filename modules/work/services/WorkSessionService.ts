import { db } from '@/lib/db';
import { ActivityService, type TransactionalDbClient } from '@/lib/services/ActivityService';
import { createLocalDateTime, utcToZonedDateTime } from '@/lib/dateUtils';
import { getWeekDates } from '@/lib/recurrence';
import {
  getWorkSessionDayBoundary,
  getWorkSessionElapsedSeconds,
  reconcileWorkSessionState,
  type WorkSessionDurationInput,
} from '../utils/sessionDuration';

function formatSessionWithServerState<
  T extends WorkSessionDurationInput & {
    id: string;
    userId: string;
    date: string;
    mode: string;
    durationMinutes: number;
    durationSeconds: number;
    loggingMode: string;
    manualMinutes: number;
    endedAt: Date | null;
    activityLog?: unknown;
  },
>(ws: T, nowMs: number, timeZone = 'UTC') {
  const reconciled = reconcileWorkSessionState(ws);
  const elapsedSeconds = getWorkSessionElapsedSeconds(ws, nowMs, timeZone);
  const activityPayload = (ws.activityLog as { payload?: Record<string, unknown> } | undefined)?.payload;
  const { activityLog: _activityLog, ...rest } = ws;
  return {
    ...rest,
    status: reconciled.status,
    startedAt: reconciled.startedAt,
    elapsedSeconds,
    inTime: typeof activityPayload?.inTime === 'string' ? activityPayload.inTime : null,
    outTime: typeof activityPayload?.outTime === 'string' ? activityPayload.outTime : null,
  };
}

export class WorkSessionConflictError extends Error {
  constructor(message = 'This work session changed on another device. Refresh and try again.') {
    super(message);
    this.name = 'WorkSessionConflictError';
  }
}

function assertExpectedVersion(session: { version?: number }, expectedVersion?: number) {
  if (expectedVersion !== undefined && session.version !== expectedVersion) throw new WorkSessionConflictError();
}

export interface WorkSessionUpdateInput {
  mode?: string;
  loggingMode?: 'timer' | 'manual';
  durationMinutes?: number;
  status?: string;
  inTime?: string | null;
  outTime?: string | null;
  timeZone?: string;
}

export class WorkSessionService {
  /**
   * Close timer sessions from prior local dates at their exact local midnight.
   * A zero-duration PAUSED session is created for the current day so the user
   * must explicitly resume; no time is carried into the new day.
   */
  public static async reconcileMidnightRollover(
    userId: string,
    timeZone = 'UTC',
    now = new Date(),
  ) {
    const today = utcToZonedDateTime(now, timeZone).dateStr
    const hasExpiredSession = await db.workSession.findFirst({
      where: {
        userId,
        date: { lt: today },
        status: { in: ['ACTIVE', 'PAUSED'] },
        loggingMode: 'timer',
        endedAt: null,
        deletedAt: null,
      },
      select: { id: true },
    })
    if (!hasExpiredSession) return { closedCount: 0, pausedSession: null }

    return db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('work-session:' || ${userId}))`

      const expiredSessions = await tx.workSession.findMany({
        where: {
          userId,
          date: { lt: today },
          status: { in: ['ACTIVE', 'PAUSED'] },
          loggingMode: 'timer',
          endedAt: null,
          deletedAt: null,
        },
        include: { activityLog: true },
        orderBy: [{ date: 'desc' }, { updatedAt: 'desc' }],
      })

      if (expiredSessions.length === 0) return { closedCount: 0, pausedSession: null }

      const nextDayMode: 'office' | 'wfh' = expiredSessions[0].mode === 'wfh' ? 'wfh' : 'office'
      let workTemplateId: string | null = null
      let closedCount = 0

      for (const session of expiredSessions) {
        const boundary = getWorkSessionDayBoundary(session.date, timeZone)
        const storedSeconds = session.durationSeconds > 0
          ? session.durationSeconds
          : session.durationMinutes * 60
        const currentStatus = session.status?.toUpperCase() || (session.endedAt ? 'COMPLETED' : 'ACTIVE')
        const startedAt = session.startedAt ? new Date(session.startedAt) : null
        const segmentSeconds = currentStatus === 'ACTIVE' && startedAt
          ? Math.max(0, Math.floor((Math.min(now.getTime(), boundary.getTime()) - startedAt.getTime()) / 1000))
          : 0
        const totalSeconds = Math.max(0, storedSeconds + segmentSeconds)
        const totalMinutes = Math.round(totalSeconds / 60)
        const hours = parseFloat((totalSeconds / 3600).toFixed(2))

        const log = await tx.activityLog.findFirst({
          where: { workSessionId: session.id, userId, deletedAt: null },
        })
        if (log) {
          workTemplateId = workTemplateId ?? log.activityId
        }

        await tx.workSession.update({
          where: { id: session.id },
          data: {
            version: { increment: 1 },
            status: 'COMPLETED',
            startedAt: null,
            endedAt: boundary,
            durationSeconds: totalSeconds,
            durationMinutes: totalMinutes,
          },
        })

        if (log) {
          const previousPayload = (log.payload || {}) as Record<string, unknown>
          const outTime = utcToZonedDateTime(boundary, timeZone).timeStr
          await ActivityService.logActivity({
            id: log.id,
            userId,
            templateId: log.activityId,
            date: session.date,
            status: session.mode === 'office' ? 'done' : 'wfh',
            workSessionId: session.id,
            amount: hours,
            note: `Automatically closed at midnight: ${Math.floor(totalSeconds / 3600)}h ${Math.floor((totalSeconds % 3600) / 60)}m (${session.mode.toUpperCase()})`,
            payload: {
              ...previousPayload,
              sessionState: 'completed',
              outTime,
              accumulatedSeconds: totalSeconds,
              currentSegmentStartedAt: null,
              hours,
              workSessionId: session.id,
              rolloverClosed: true,
            },
          }, tx as TransactionalDbClient)
        }
        closedCount += 1
      }

      // Do not create a second session if the user already recorded anything today.
      if (!workTemplateId) {
        const workTemplate = await tx.activityTemplate.findFirst({
          where: { userId, name: 'Work Tracker', deletedAt: null },
          select: { id: true },
        })
        workTemplateId = workTemplate?.id ?? null
      }

      const existingTodaySession = await tx.workSession.findFirst({
        where: { userId, date: today, deletedAt: null },
      })
      const todayLogDate = new Date(`${today}T12:00:00.000Z`)
      const existingTodayLog = workTemplateId ? await tx.activityLog.findFirst({
        where: { userId, activityId: workTemplateId, logDate: todayLogDate, deletedAt: null },
      }) : null

      let pausedSession: unknown = null
      if (!existingTodaySession && !existingTodayLog && workTemplateId) {
        const created = await tx.workSession.create({
          data: {
            userId,
            date: today,
            mode: nextDayMode,
            status: 'PAUSED',
            startedAt: null,
            endedAt: null,
            durationMinutes: 0,
            durationSeconds: 0,
            loggingMode: 'timer',
            manualMinutes: 0,
          },
        })
        await ActivityService.logActivity({
          userId,
          templateId: workTemplateId,
          date: today,
          status: nextDayMode === 'office' ? 'done' : 'wfh',
          workSessionId: created.id,
          amount: 0,
          note: `Work session carried to ${today}; resume when ready.`,
          payload: {
            sessionState: 'paused',
            accumulatedSeconds: 0,
            currentSegmentStartedAt: null,
            inTime: null,
            outTime: null,
            loggingMode: 'time',
            workSessionId: created.id,
            isWfh: nextDayMode === 'wfh',
            midnightRollover: true,
          },
        }, tx as TransactionalDbClient)
        pausedSession = created
      }

      return { closedCount, pausedSession }
    }, { maxWait: 10_000, timeout: 15_000 })
  }
  /**
   * Starts a new work session using a timer.
   */
  public static async startSession(
    userId: string,
    date: string,
    mode: 'office' | 'wfh',
    id?: string,
    requestedStartTime?: string,
    timeZone?: string
  ) {
    await this.reconcileMidnightRollover(userId, timeZone || 'UTC');
    // Atomically acquire per-user advisory lock, verify state, and create session + log (#155, #156)
    return await db.$transaction(async (tx) => {
      // 1. Acquire per-user advisory lock to serialize concurrent start requests
      // Fail closed: without this transaction-scoped lock, concurrent requests
      // could both pass the state check and commit conflicting transitions.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('work-session:' || ${userId}))`;

      // Stable client IDs make retries safe even if the original response was lost.
      if (id) {
        const priorRequest = await tx.workSession.findFirst({ where: { id, userId, deletedAt: null } });
        if (priorRequest) {
          if (priorRequest.date !== date || priorRequest.mode !== mode || priorRequest.loggingMode !== 'timer') {
            throw new WorkSessionConflictError('This request ID was already used for a different work-session operation.');
          }
          return priorRequest;
        }
      }

      // Capture time only after acquiring the lock. A request waiting across
      // midnight must not start a session against yesterday's date.
      const now = new Date();
      const localToday = utcToZonedDateTime(now, timeZone || 'UTC').dateStr;
      if (date < localToday) {
        throw new Error('A timer cannot be started for a previous local date. Use a manual entry for historical work.');
      }
      if (date > localToday) {
        throw new Error('Work session start date cannot be in the future.');
      }

      // Work-session dates and times are user wall-clock values. Always convert them
      // with the browser/device IANA timezone; Vercel commonly runs in UTC.
      const effectiveStart = requestedStartTime
        ? createLocalDateTime(date, requestedStartTime, timeZone || 'UTC')
        : now;
      if (effectiveStart.getTime() > now.getTime()) {
        throw new Error('Work session start time cannot be in the future.');
      }

      const inTime = requestedStartTime
        ? `${String(Number(requestedStartTime.split(':')[0])).padStart(2, '0')}:${String(Number(requestedStartTime.split(':')[1])).padStart(2, '0')}`
        : utcToZonedDateTime(now, timeZone || 'UTC').timeStr;

      // 2. Re-check if there is already an active or paused session under the lock
      const activeCandidates = await tx.workSession.findMany({
        where: {
          userId,
          status: { in: ['ACTIVE', 'PAUSED'] },
          deletedAt: null
        },
        include: { activityLog: { select: { payload: true } } },
        orderBy: { updatedAt: 'desc' },
      });

      let active: typeof activeCandidates[number] | null = null;
      for (const candidate of activeCandidates) {
        const reconciled = reconcileWorkSessionState(candidate);
        if (reconciled.status === 'COMPLETED') {
          await tx.workSession.update({
            where: { id: candidate.id },
            data: {
              version: { increment: 1 },
              status: 'COMPLETED',
              startedAt: null,
              endedAt: candidate.endedAt ?? candidate.updatedAt,
            },
          });
          continue;
        }
        if (reconciled.status === 'PAUSED' && candidate.status !== 'PAUSED') {
          await tx.workSession.update({
            where: { id: candidate.id },
            data: {
              version: { increment: 1 },
              status: 'PAUSED',
              startedAt: null,
            },
          });
        }
        if (!active) {
          active = candidate;
        }
      }

      if (active) {
        // A retry with the same client-generated ID is idempotent. A different
        // request must not silently adopt another session, even on the same date.
        if (id && active.id === id) return active;
        const reconciledActive = reconcileWorkSessionState(active);
        throw new Error(
          `A work session is already ${reconciledActive.status.toLowerCase()} on ${active.date}.`
        );
      }

      // 3. Create session record
      const session = await tx.workSession.create({
        data: {
          id: id || undefined,
          userId,
          date,
          mode,
          status: 'ACTIVE',
          startedAt: effectiveStart,
          loggingMode: 'timer',
          durationMinutes: 0
        }
      });

      // 4. Retrieve or create template using the active transaction
      const template = await ActivityService.getOrCreateDefaultTemplate(
        userId,
        'PERSONAL',
        'Work Tracker',
        'productivity',
        'Briefcase',
        'amber',
        tx
      );

      // 5. Create corresponding ActivityLog inside the exact same transaction
      await ActivityService.logActivity({
        userId,
        templateId: template.id,
        date,
        status: mode === 'office' ? 'done' : 'wfh',
        workSessionId: session.id,
        amount: 0,
        note: `Started work session (${mode.toUpperCase()})`,
        payload: {
          sessionState: 'running',
          accumulatedSeconds: 0,
          currentSegmentStartedAt: effectiveStart.toISOString(),
          inTime,
          outTime: null,
          loggingMode: 'time',
          workSessionId: session.id,
          isWfh: mode === 'wfh'
        }
      }, tx);

      return session;
    }, {
      // Starting a session performs a serialized state check plus session/log writes.
      // The default 5s interactive-transaction timeout is too short under normal
      // Postgres cold-start or connection-pool contention and can expire mid-write.
      maxWait: 10_000,
      timeout: 15_000,
    });
  }

  /**
   * Pauses an active work session, calculating the elapsed segment duration and accumulating it.
   * Session status is set to PAUSED without setting endedAt (#155).
   * Fully atomic: WorkSession update and ActivityLog update commit or rollback together.
   */
  public static async pauseSession(userId: string, id: string, expectedVersion?: number, timeZone = 'UTC') {
    await this.reconcileMidnightRollover(userId, timeZone);
    return await db.$transaction(async (tx) => {
      // Fail closed: without this transaction-scoped lock, concurrent requests
      // could both pass the state check and commit conflicting transitions.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('work-session:' || ${userId}))`;

      const session = await tx.workSession.findFirst({
        where: { id, userId, deletedAt: null }
      });
      if (!session) {
        throw new Error('Work session not found.');
      }

      const currentStatus = session.status?.toUpperCase() || (session.endedAt ? 'COMPLETED' : 'ACTIVE');

      // Idempotent: already paused
      if (currentStatus === 'PAUSED') {
        return session;
      }
      assertExpectedVersion(session, expectedVersion);
      if (currentStatus === 'COMPLETED') {
        throw new Error('Cannot pause a completed work session.');
      }

      const now = new Date();
      const localToday = utcToZonedDateTime(now, timeZone).dateStr;
      if (session.date !== localToday) {
        throw new WorkSessionConflictError('This session crossed local midnight. Refresh the tracker; the previous day will be closed automatically.');
      }
      const started = session.startedAt ? new Date(session.startedAt) : now;
      const segmentMs = Math.max(0, now.getTime() - started.getTime());
      const segmentSeconds = Math.max(0, Math.floor(segmentMs / 1000));
      const currentAccumulated = (session.durationSeconds && session.durationSeconds > 0)
        ? session.durationSeconds
        : (session.durationMinutes * 60);
      const totalSeconds = currentAccumulated + segmentSeconds;
      const totalMinutes = Math.round(totalSeconds / 60);

      const updatedSession = await tx.workSession.update({
        where: { id },
        data: {
          version: { increment: 1 },
          status: 'PAUSED',
          durationSeconds: totalSeconds,
          durationMinutes: totalMinutes,
          startedAt: null,
        }
      });

      const log = await tx.activityLog.findFirst({
        where: { workSessionId: id, userId, deletedAt: null }
      });
      if (log) {
        const prevPayload = (log.payload || {}) as Record<string, unknown>;
        const hours = parseFloat((totalSeconds / 3600).toFixed(2));
        await ActivityService.logActivity({
          id: log.id,
          userId,
          templateId: log.activityId,
          date: session.date,
          status: session.mode === 'office' ? 'done' : 'wfh',
          workSessionId: id,
          amount: hours,
          note: `Paused work session: ${Math.floor(totalSeconds / 3600)}h ${Math.floor((totalSeconds % 3600) / 60)}m (${session.mode.toUpperCase()})`,
          payload: {
            ...prevPayload,
            sessionState: 'paused',
            accumulatedSeconds: totalSeconds,
            currentSegmentStartedAt: null,
            workSessionId: id,
          }
        }, tx as TransactionalDbClient);
      }

      return updatedSession;
    });
  }

  /**
   * Resumes a paused work session without losing accumulated duration.
   * Fully atomic: WorkSession update and ActivityLog update commit or rollback together.
   */
  public static async resumeSession(userId: string, id: string, expectedVersion?: number, timeZone = 'UTC') {
    await this.reconcileMidnightRollover(userId, timeZone);
    return await db.$transaction(async (tx) => {
      // Fail closed: without this transaction-scoped lock, concurrent requests
      // could both pass the state check and commit conflicting transitions.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('work-session:' || ${userId}))`;

      const session = await tx.workSession.findFirst({
        where: { id, userId, deletedAt: null }
      });
      if (!session) {
        throw new Error('Work session not found.');
      }

      const currentStatus = session.status?.toUpperCase() || (session.endedAt ? 'COMPLETED' : 'ACTIVE');

      // Idempotent: already running
      if (currentStatus === 'ACTIVE' && session.endedAt === null) {
        return session;
      }
      assertExpectedVersion(session, expectedVersion);
      if (currentStatus === 'COMPLETED') {
        throw new Error('Cannot resume a completed work session.');
      }

      const now = new Date();
      const localToday = utcToZonedDateTime(now, timeZone).dateStr;
      if (session.date !== localToday) {
        throw new WorkSessionConflictError('This session crossed local midnight. Refresh the tracker; the previous day will be closed automatically.');
      }
      const updatedSession = await tx.workSession.update({
        where: { id },
        data: {
          version: { increment: 1 },
          status: 'ACTIVE',
          startedAt: now,
          endedAt: null,
        }
      });

      const log = await tx.activityLog.findFirst({
        where: { workSessionId: id, userId, deletedAt: null }
      });
      if (log) {
        const prevPayload = (log.payload || {}) as Record<string, unknown>;
        const currentAccumulated = (session.durationSeconds && session.durationSeconds > 0)
          ? session.durationSeconds
          : (session.durationMinutes * 60);
        const hours = parseFloat((currentAccumulated / 3600).toFixed(2));
        await ActivityService.logActivity({
          id: log.id,
          userId,
          templateId: log.activityId,
          date: session.date,
          status: session.mode === 'office' ? 'done' : 'wfh',
          workSessionId: id,
          amount: hours,
          note: `Resumed work session (${session.mode.toUpperCase()})`,
          payload: {
            ...prevPayload,
            sessionState: 'running',
            accumulatedSeconds: currentAccumulated,
            currentSegmentStartedAt: now.toISOString(),
            workSessionId: id,
          }
        }, tx as TransactionalDbClient);
      }

      return updatedSession;
    });
  }

  /**
   * Finalizes/stops a work session and logs the final duration.
   * Fully atomic: WorkSession update and ActivityLog update commit or rollback together.
   */
  public static async finishSession(userId: string, id: string, expectedVersion?: number, timeZone = 'UTC', finishedAt?: Date) {
    await this.reconcileMidnightRollover(userId, timeZone, finishedAt ?? new Date());
    return await db.$transaction(async (tx) => {
      // Fail closed: without this transaction-scoped lock, concurrent requests
      // could both pass the state check and commit conflicting transitions.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('work-session:' || ${userId}))`;

      const session = await tx.workSession.findFirst({
        where: { id, userId, deletedAt: null }
      });
      if (!session) {
        throw new Error('Work session not found.');
      }

      const currentStatus = session.status?.toUpperCase() || (session.endedAt ? 'COMPLETED' : 'ACTIVE');

      // Idempotent: already completed
      if (currentStatus === 'COMPLETED') {
        return session;
      }
      assertExpectedVersion(session, expectedVersion);

      // Use the timestamp captured by the user's Finish click, not request-arrival time.
      const now = finishedAt ?? new Date();
      if (!Number.isFinite(now.getTime())) throw new Error('Invalid finish timestamp.');
      if (session.startedAt && now.getTime() < new Date(session.startedAt).getTime()) {
        throw new Error('Finish time cannot be earlier than the session start time.');
      }
      let totalSeconds = (session.durationSeconds && session.durationSeconds > 0)
        ? session.durationSeconds
        : (session.durationMinutes * 60);

      // If currently running, add the elapsed time of the active segment
      if (currentStatus === 'ACTIVE' && session.startedAt !== null) {
        const started = new Date(session.startedAt);
        const segmentSeconds = Math.max(0, Math.floor((now.getTime() - started.getTime()) / 1000));
        totalSeconds += segmentSeconds;
      }

      const finalDurationMinutes = Math.round(totalSeconds / 60);
      const finalHours = parseFloat((totalSeconds / 3600).toFixed(2));

      const updatedSession = await tx.workSession.update({
        where: { id },
        data: {
          version: { increment: 1 },
          status: 'COMPLETED',
          startedAt: null,
          endedAt: now,
          durationSeconds: totalSeconds,
          durationMinutes: finalDurationMinutes
        }
      });

      const log = await tx.activityLog.findFirst({
        where: { workSessionId: id, userId, deletedAt: null }
      });
      if (log) {
        const prevPayload = (log.payload || {}) as Record<string, unknown>;
        const outTime = utcToZonedDateTime(now, timeZone).timeStr;

        await ActivityService.logActivity({
          id: log.id,
          userId,
          templateId: log.activityId,
          date: session.date,
          status: session.mode === 'office' ? 'done' : 'wfh',
          workSessionId: id,
          amount: finalHours,
          note: `Worked ${Math.floor(totalSeconds / 3600)}h ${Math.floor((totalSeconds % 3600) / 60)}m (${session.mode.toUpperCase()})`,
          payload: {
            ...prevPayload,
            sessionState: 'completed',
            outTime,
            accumulatedSeconds: totalSeconds,
            currentSegmentStartedAt: null,
            hours: finalHours,
            workSessionId: id,
          }
        }, tx as TransactionalDbClient);
      }

      return updatedSession;
    });
  }

  /**
   * Stops an active work session (alias for finishSession for backward compatibility).
   */
  public static async stopSession(userId: string, id: string) {
    return this.finishSession(userId, id);
  }

  /**
   * Updates an existing work session. Rejects invalid updates without false success reports (#192).
   */
  public static async updateSession(userId: string, id: string, updates: WorkSessionUpdateInput, expectedVersion?: number) {
    return db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('work-session:' || ${userId}))`;
      const session = await tx.workSession.findFirst({
        where: { id, userId, deletedAt: null },
      });
      if (!session) throw new Error('Work session not found or unauthorized.');
      assertExpectedVersion(session, expectedVersion);

      const data: { mode?: string; loggingMode?: string; manualMinutes?: number; durationMinutes?: number; durationSeconds?: number; startedAt?: Date | null; endedAt?: Date | null } = {};
      if (updates.mode !== undefined) data.mode = updates.mode;
      if (updates.loggingMode !== undefined) {
        data.loggingMode = updates.loggingMode;
        data.manualMinutes = updates.loggingMode === 'manual' ? (updates.durationMinutes ?? session.manualMinutes) : 0;
      }
      if (updates.durationMinutes !== undefined) {
        data.durationMinutes = updates.durationMinutes;
        data.durationSeconds = updates.durationMinutes * 60;
        if (updates.loggingMode === 'manual') data.manualMinutes = updates.durationMinutes;
        else if (updates.loggingMode === 'timer') data.manualMinutes = 0;
      }
      if ((updates.inTime !== undefined && updates.inTime !== null) || (updates.outTime !== undefined && updates.outTime !== null)) {
        if (session.status !== 'COMPLETED') {
          throw new WorkSessionConflictError('Finish the session before editing its in/out times.');
        }
        if (!updates.inTime || !updates.outTime || !updates.timeZone) {
          throw new Error('Both inTime and outTime plus a valid timeZone are required.');
        }
        const startAt = createLocalDateTime(session.date, updates.inTime, updates.timeZone);
        const endAt = createLocalDateTime(session.date, updates.outTime, updates.timeZone);
        if (endAt.getTime() <= startAt.getTime()) {
          throw new Error('Out time must be later than in time on the same date.');
        }
        const seconds = Math.floor((endAt.getTime() - startAt.getTime()) / 1000);
        if (seconds <= 0 || seconds > 86400) {
          throw new Error('Session duration must be between 0 and 24 hours.');
        }
        data.startedAt = startAt;
        data.endedAt = endAt;
        data.durationSeconds = seconds;
        data.durationMinutes = Math.round(seconds / 60);
      }
      if (updates.durationMinutes !== undefined && (updates.durationMinutes < 0 || updates.durationMinutes > 1440)) {
        throw new Error('Session duration cannot exceed 24 hours.');
      }
      if (data.durationSeconds !== undefined || updates.durationMinutes !== undefined) {
        const proposedSeconds = data.durationSeconds ?? (updates.durationMinutes! * 60);
        const daySessions = await tx.workSession.findMany({
          where: { userId, date: session.date, deletedAt: null, id: { not: session.id } },
        });
        const existingSeconds = daySessions.reduce(
          (sum, item) => sum + (item.durationSeconds > 0 ? item.durationSeconds : item.durationMinutes * 60),
          0
        );
        if (existingSeconds + proposedSeconds > 86400) {
          throw new Error('Total work duration for a single day cannot exceed 24 hours.');
        }
      }
      if (updates.status !== undefined) {
        throw new Error('Use the dedicated pause, resume, or finish action to change session status.');
      }
      if (Object.keys(data).length === 0) throw new Error('No valid update fields provided.');
      if (session.status === 'ACTIVE' && updates.durationMinutes !== undefined) {
        throw new WorkSessionConflictError('Pause or finish the running session before editing its duration.');
      }

      const updated = await tx.workSession.update({
        where: { id },
        data: { ...data, version: { increment: 1 } },
      });
      const log = await tx.activityLog.findFirst({
        where: { workSessionId: id, userId, deletedAt: null },
      });

      // Work Tracker keeps a legacy daily ActivityLog projection, which may
      // point only to the latest session for a date. WorkSession remains the
      // canonical record, so an older same-day session must still be editable.
      if (log) {
        const prevPayload = (log.payload || {}) as Record<string, unknown>;
        const totalSeconds = getWorkSessionElapsedSeconds(updated);
        const hours = parseFloat((totalSeconds / 3600).toFixed(2));
        await ActivityService.logActivity({
          id: log.id,
          userId,
          templateId: log.activityId,
          date: session.date,
          status: updated.mode === 'office' ? 'done' : 'wfh',
          workSessionId: id,
          amount: hours,
          note: `Updated work session: ${Math.floor(totalSeconds / 3600)}h ${Math.floor((totalSeconds % 3600) / 60)}m (${updated.mode.toUpperCase()})`,
          payload: {
            ...prevPayload,
            loggingMode: updated.loggingMode,
            manualHours: updated.loggingMode === 'manual' ? updated.manualMinutes / 60 : null,
            sessionState: updated.status.toLowerCase(),
            accumulatedSeconds: totalSeconds,
            hours,
            workSessionId: id,
            isWfh: updated.mode === 'wfh',
            inTime: updates.inTime !== undefined ? updates.inTime : (prevPayload.inTime ?? null),
            outTime: updates.outTime !== undefined ? updates.outTime : (prevPayload.outTime ?? null),
          },
        }, tx as TransactionalDbClient);
      }
      return updated;
    });
  }

  /**
   * Manually logs a completed work session with duration in minutes.
   */
  public static async createManualSession(params: {
    id?: string;
    userId: string;
    date: string;
    mode: 'office' | 'wfh';
    durationMinutes?: number;
    inTime?: string;
    outTime?: string;
    timeZone?: string;
  }) {
    let durationMinutes = params.durationMinutes;
    let durationSeconds: number;
    let startedAt: Date | null = null;
    let endedAt: Date | null = null;

    if (params.inTime || params.outTime) {
      if (!params.inTime || !params.outTime || !params.timeZone) {
        throw new Error('Both start and end times plus a valid timezone are required.');
      }
      startedAt = createLocalDateTime(params.date, params.inTime, params.timeZone);
      endedAt = createLocalDateTime(params.date, params.outTime, params.timeZone);
      durationSeconds = Math.floor((endedAt.getTime() - startedAt.getTime()) / 1000);
      if (durationSeconds <= 0 || durationSeconds > 86400) {
        throw new Error('Manual session times must form a positive interval within one day (maximum 24 hours).');
      }
      durationMinutes = Math.round(durationSeconds / 60);
    } else {
      if (!Number.isFinite(durationMinutes) || durationMinutes! <= 0 || durationMinutes! > 1440) {
        throw new Error('Manual work duration must be between 1 minute and 24 hours.');
      }
      durationSeconds = durationMinutes! * 60;
    }
    // Atomically create session + ActivityLog; set status=COMPLETED immediately (#P0, #P1)
    return await db.$transaction(async (tx) => {
      // Manual inserts share the same user-level serialization boundary as timer sessions.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('work-session:' || ${params.userId}))`;
      const daySessions = await tx.workSession.findMany({
        where: { userId: params.userId, date: params.date, deletedAt: null },
      });
      const existingMinutes = daySessions.reduce(
        (sum, item) => sum + (item.durationSeconds > 0 ? Math.round(item.durationSeconds / 60) : item.durationMinutes),
        0
      );
      if (existingMinutes + durationMinutes! > 1440) {
        throw new Error('Total work duration for a single day cannot exceed 24 hours.');
      }
      if (params.id) {
        const priorRequest = await tx.workSession.findFirst({ where: { id: params.id, userId: params.userId, deletedAt: null } });
        if (priorRequest) {
          if (priorRequest.date !== params.date || priorRequest.mode !== params.mode || priorRequest.loggingMode !== 'manual' || priorRequest.durationMinutes !== durationMinutes) {
            throw new WorkSessionConflictError('This request ID was already used for a different manual work entry.');
          }
          return priorRequest;
        }
      }
      // A generated midnight placeholder is only a prompt to resume a timer.
      // If the user chooses a manual entry instead, soft-delete that empty
      // placeholder and its linked log so it cannot hide the manual record.
      const rolloverPlaceholder = await tx.workSession.findFirst({
        where: {
          userId: params.userId,
          date: params.date,
          status: 'PAUSED',
          loggingMode: 'timer',
          deletedAt: null,
        },
        include: { activityLog: { select: { payload: true } } },
      })
      const placeholderPayload = rolloverPlaceholder?.activityLog?.payload as Record<string, unknown> | null
      if (rolloverPlaceholder && placeholderPayload?.midnightRollover === true) {
        const deletedAt = new Date()
        await tx.workSession.update({
          where: { id: rolloverPlaceholder.id },
          data: { deletedAt, version: { increment: 1 } },
        })
        await tx.activityLog.updateMany({
          where: { workSessionId: rolloverPlaceholder.id, userId: params.userId, deletedAt: null },
          data: { deletedAt, version: { increment: 1 } },
        })
      }

      const session = await tx.workSession.create({
        data: {
          id: params.id || undefined,
          userId: params.userId,
          date: params.date,
          mode: params.mode,
          status: 'COMPLETED', // Manual sessions are already complete — never ACTIVE
          loggingMode: 'manual',
          durationMinutes: durationMinutes!,
          durationSeconds,
          manualMinutes: durationMinutes!,
          startedAt,
          endedAt
        }
      });

      const template = await ActivityService.getOrCreateDefaultTemplate(
        params.userId,
        'PERSONAL',
        'Work Tracker',
        'productivity',
        'Briefcase',
        'amber',
        tx
      );

      const sessionHours = parseFloat((durationSeconds / 3600).toFixed(2));

      await ActivityService.logActivity({
        userId: params.userId,
        templateId: template.id,
        date: params.date,
        status: params.mode === 'office' ? 'done' : 'wfh',
        workSessionId: session.id,
        amount: sessionHours,
        note: `Logged work: ${Math.floor(durationSeconds / 3600)}h ${Math.floor((durationSeconds % 3600) / 60)}m (${params.mode.toUpperCase()})`,
        payload: {
          sessionState: 'completed',
          accumulatedSeconds: durationSeconds,
          hours: sessionHours,
          inTime: params.inTime ?? null,
          outTime: params.outTime ?? null,
          workSessionId: session.id,
          loggingMode: 'manual',
          isWfh: params.mode === 'wfh',
        },
      }, tx);
      return session;
    });
  }

  /**
   * Soft deletes a work session and removes the corresponding ActivityLog atomically.
   */
  public static async deleteSession(userId: string, id: string, expectedVersion?: number) {
    return await db.$transaction(async (tx) => {
      // Fail closed: without this transaction-scoped lock, concurrent requests
      // could both pass the state check and commit conflicting transitions.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('work-session:' || ${userId}))`;

      const session = await tx.workSession.findFirst({
        where: { id, userId }
      });
      if (!session) throw new Error('Work session not found.');
      // A retry after a lost DELETE response is successful once the row is already soft-deleted.
      if (session.deletedAt) return;
      assertExpectedVersion(session, expectedVersion);

      await tx.workSession.update({
        where: { id },
        data: { deletedAt: new Date(), version: { increment: 1 } }
      });

      await tx.activityLog.updateMany({
        where: { workSessionId: id, userId, deletedAt: null },
        data: { deletedAt: new Date(), version: { increment: 1 } },
      });
    });
  }

  /**
   * Retrieves work sessions for a user and date range.
   */
  public static async getSessionsForRange(userId: string, startDate: string, endDate: string) {
    return db.workSession.findMany({
      where: {
        userId,
        deletedAt: null,
        date: { gte: startDate, lte: endDate }
      },
      orderBy: { date: 'asc' }
    });
  }

  /**
   * Canonical server summary used identically by both Web and Mobile.
   */
  public static async getSessionSummary(
    userId: string,
    date: string,
    startDate?: string | null,
    endDate?: string | null,
    timeZone = 'UTC'
  ) {
    await this.reconcileMidnightRollover(userId, timeZone);
    // Both settings share the same user key; fetch them in one indexed query.
    const settings = await db.userSetting.findMany({
      where: { userId, module: { in: ['WORK_HOURS', 'GENERAL'] } },
      select: { module: true, config: true },
    });
    const workHoursSetting = settings.find((setting) => setting.module === 'WORK_HOURS');
    const generalSetting = settings.find((setting) => setting.module === 'GENERAL');

    const workHoursCfg = workHoursSetting?.config as { weeklyGoal?: number; startOfWeek?: string } | null;
    const generalCfg = generalSetting?.config as { weekStartDay?: 'monday' | 'sunday' } | null;
    const weeklyGoal = typeof workHoursCfg?.weeklyGoal === 'number' ? workHoursCfg.weeklyGoal : 40;
    const rawWeekStart = workHoursCfg?.startOfWeek ?? generalCfg?.weekStartDay;
    const weekStartDay: 'monday' | 'sunday' = rawWeekStart === 'sunday' ? 'sunday' : 'monday';

    const weekDates = getWeekDates(date, weekStartDay);

    const [activeCandidates, rawWeekSessions, rawRangeSessions] = await Promise.all([
      db.workSession.findMany({
        where: {
          userId,
          status: { in: ['ACTIVE', 'PAUSED'] },
          deletedAt: null,
        },
        include: { activityLog: { select: { payload: true } } },
        orderBy: { updatedAt: 'desc' },
      }),
      db.workSession.findMany({
        where: {
          userId,
          date: { in: weekDates },
          deletedAt: null,
        },
        include: { activityLog: { select: { payload: true } } },
        orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      }),
      startDate && endDate
        ? db.workSession.findMany({
            where: {
              userId,
              date: { gte: startDate, lte: endDate },
              deletedAt: null,
            },
            include: { activityLog: { select: { payload: true } } },
            orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
          })
        : Promise.resolve([]),
    ]);

    const now = Date.now();

    const normalizedActiveCandidates = activeCandidates
      .map((ws) => formatSessionWithServerState(ws, now, timeZone))
      .filter((ws) => ws.status === 'ACTIVE' || ws.status === 'PAUSED');

    const activeSession =
      normalizedActiveCandidates.find((ws) => ws.status === 'ACTIVE') ||
      normalizedActiveCandidates[0] ||
      null;

    // The requested date is part of weekDates, so reuse this result instead of
    // issuing a second query for the same user's sessions on that date.
    const sessionsForDate = rawWeekSessions
      .filter((ws) => ws.date === date)
      .map((ws) => formatSessionWithServerState(ws, now, timeZone));
    const sessionForDate =
      sessionsForDate.find((ws) => ws.status === 'ACTIVE') ||
      sessionsForDate.find((ws) => ws.status === 'PAUSED') ||
      sessionsForDate[sessionsForDate.length - 1] ||
      null;

    const weekSessions = rawWeekSessions.map((ws) => formatSessionWithServerState(ws, now, timeZone));
    const rangeSessions = rawRangeSessions.map((ws) => formatSessionWithServerState(ws, now, timeZone));

    let weeklyOfficeSec = 0;
    let weeklyWfhSec = 0;

    for (const ws of weekSessions) {
      if (ws.mode === 'office') {
        weeklyOfficeSec += ws.elapsedSeconds;
      } else {
        weeklyWfhSec += ws.elapsedSeconds;
      }
    }

    const weeklyOfficeHours = parseFloat((weeklyOfficeSec / 3600).toFixed(2));
    const weeklyWfhHours = parseFloat((weeklyWfhSec / 3600).toFixed(2));
    const weeklyTotalHours = parseFloat(((weeklyOfficeSec + weeklyWfhSec) / 3600).toFixed(2));

    return {
      activeSession,
      sessionForDate,
      sessionsForDate,
      weekDates,
      weekStartDay,
      weekSessions,
      rangeSessions,
      weeklyTotalHours,
      weeklyOfficeHours,
      weeklyWfhHours,
      // Keep exact totals for progress-bar accounting; rounded hour values are display-only.
      weeklyOfficeSeconds: weeklyOfficeSec,
      weeklyWfhSeconds: weeklyWfhSec,
      weeklyGoal,
      serverNow: new Date(now).toISOString(),
    };
  }
}
