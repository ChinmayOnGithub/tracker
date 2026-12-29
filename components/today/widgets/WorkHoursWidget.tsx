"use client"

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { Briefcase, Clock, Play, Square, Pencil, Pause, RotateCcw, SlidersHorizontal, ChevronDown } from 'lucide-react'
import { Card, CardHeader, CardBody, Button, Input, ConfirmDialog } from '@/design-system'
import { ActivityLog } from '@/types'
import { createLocalDateTime } from '@/lib/dateUtils'
import {
  getWorkSessionSummaryAction,
  startWorkSessionAction,
  pauseWorkSessionAction,
  resumeWorkSessionAction,
  finishWorkSessionAction,
  logManualWorkSessionAction,
  updateWorkSessionAction,
  deleteWorkSessionAction,
} from '@/app/actions/work'

interface WorkHoursWidgetProps {
  todayWorkLog: ActivityLog | null
  workTemplateId: string | null
  todayStr: string
  weekDates: string[]
  logs: ActivityLog[]
  weeklyGoal: number
  logWorkPresenceAction: (data: unknown) => Promise<unknown>
  restoreWorkPresenceAction: (logId: string) => Promise<unknown>
  gridW?: number
  gridH?: number
}

export type WorkSessionState = 'idle' | 'running' | 'paused' | 'completed'

function formatClockValue(value: string, format: '12h' | '24h'): string {
  if (format === '24h') return value
  const match = value.match(/^([01]\\d|2[0-3]):([0-5]\\d)$/)
  if (!match) return value
  const hour = Number(match[1])
  return String(hour % 12 || 12) + ':' + match[2] + ' ' + (hour >= 12 ? 'PM' : 'AM')
}

export function calculateLiveOfficeSessionSeconds(
  sessionState: WorkSessionState,
  currentElapsedSeconds: number,
  accumulatedSeconds: number,
): number {
  if (sessionState !== 'running') return 0
  return Math.max(0, Math.round(currentElapsedSeconds - accumulatedSeconds))
}

interface WorkFormState {
  status: 'office' | 'wfh' | 'cleared'
  mode: 'time' | 'manual'
  sessionState: WorkSessionState
  accumulatedSeconds: number
  currentSegmentStartedAt: string | null
  inTime: string
  outTime: string
  manualHours: number
}

function parseInitialWorkState(todayWorkLog: ActivityLog | null): WorkFormState {
  if (todayWorkLog && todayWorkLog.status !== 'cleared') {
    const payload = todayWorkLog.payload as Record<string, unknown> | null
    const status = todayWorkLog.status === 'wfh' ? 'wfh' : 'office'
    const mode = (payload?.loggingMode as 'time' | 'manual') || (payload?.manualHours ? 'manual' : 'time')
    const inTime = (payload?.inTime as string) || ''
    const outTime = (payload?.outTime as string) || ''
    const manualHours = payload?.manualHours !== undefined ? Number(payload.manualHours) : (todayWorkLog.amount || 8.0)
    
    // Explicit session state resolution
    let sessionState: WorkSessionState = 'idle'
    if (payload?.sessionState) {
      sessionState = payload.sessionState as WorkSessionState
    } else if (outTime) {
      sessionState = 'completed'
    } else if (payload?.currentSegmentStartedAt) {
      sessionState = 'running'
    } else if (todayWorkLog.amount && todayWorkLog.amount > 0) {
      sessionState = 'completed'
    }

    const accumulatedSeconds = typeof payload?.accumulatedSeconds === 'number'
      ? payload.accumulatedSeconds
      : (todayWorkLog.amount ? Math.round(todayWorkLog.amount * 3600) : 0)

    const currentSegmentStartedAt = (payload?.currentSegmentStartedAt as string) || null

    return {
      status,
      mode,
      sessionState,
      accumulatedSeconds,
      currentSegmentStartedAt,
      inTime,
      outTime,
      manualHours,
    }
  }

  return {
    status: 'office',
    mode: 'time',
    sessionState: 'idle',
    accumulatedSeconds: 0,
    currentSegmentStartedAt: null,
    inTime: '',
    outTime: '',
    manualHours: 8.0,
  }
}

/**
 * WorkHoursWidget
 * Dashboard widget for tracking daily work hours, in/out timings, live session timers (running/paused),
 * and weekly office vs WFH goals against target work hours.
 */

export const WorkHoursWidget: React.FC<WorkHoursWidgetProps> = ({
  todayWorkLog,
  workTemplateId,
  todayStr,
  weekDates,
  logs,
  weeklyGoal,
  logWorkPresenceAction,
  restoreWorkPresenceAction,
  gridW: _gridW = 7,
  gridH = 5,
}) => {
  const isCompactHeight = gridH <= 4
  const [prevSyncKey, setPrevSyncKey] = useState<string>(`${todayStr}:${todayWorkLog?.id || 'none'}`)
  const [formState, setFormState] = useState<WorkFormState>(() => parseInitialWorkState(todayWorkLog))
  const [isEditingTimes, setIsEditingTimes] = useState(false)
  const [isAdvancedOptionsOpen, setIsAdvancedOptionsOpen] = useState(false)
  const [timeFormat, setTimeFormat] = useState<'12h' | '24h'>('24h')
  useEffect(() => {
    const syncClockFormat = () => setTimeFormat(localStorage.getItem('personal_time_format') === '12h' ? '12h' : '24h')
    syncClockFormat()
    window.addEventListener('personal_settings_changed', syncClockFormat)
    return () => window.removeEventListener('personal_settings_changed', syncClockFormat)
  }, [])

  // Synchronize when date or todayWorkLog changes externally
  const currentKey = `${todayStr}:${todayWorkLog?.id || 'none'}`
  if (prevSyncKey !== currentKey) {
    setPrevSyncKey(currentKey)
    setFormState(parseInitialWorkState(todayWorkLog))
  }

  const [isLoggingWork, setIsLoggingWork] = useState(false)
  const [pendingAction, setPendingAction] = useState<'start' | 'pause' | 'resume' | 'finish' | 'save' | 'clear' | 'undo' | null>(null)
  const [isClearConfirmOpen, setIsClearConfirmOpen] = useState(false)
  const [validationError, setValidationError] = useState<string | null>(null)
  const [nowTimestamp, setNowTimestamp] = useState(() => Date.now())
  const [clearedLogId, setClearedLogId] = useState<string | null>(null)
  const [lastClearedState, setLastClearedState] = useState<WorkFormState | null>(null)
  const [_showClearUndo, setShowClearUndo] = useState(false)
  const [activeWorkSessionId, setActiveWorkSessionId] = useState<string | null>(null)
  const [activeWorkSessionVersion, setActiveWorkSessionVersion] = useState<number | null>(null)
  const startRequestIdRef = useRef<string | null>(null)
  // Synchronous mutex: React state updates alone leave a gap for rapid clicks.
  const actionInFlightRef = useRef(false)
  const manualRequestIdRef = useRef<string | null>(null)
  const [serverSnapshot, setServerSnapshot] = useState<{
    baseElapsedSeconds: number
    receivedAtMs: number
    weeklyOfficeHours: number
    weeklyWfhHours: number
    weeklyOfficeSeconds: number
    weeklyWfhSeconds: number
    weeklyGoal: number
    hasLoaded: boolean
  }>({
    baseElapsedSeconds: 0,
    receivedAtMs: 0,
    weeklyOfficeHours: 0,
    weeklyWfhHours: 0,
    weeklyOfficeSeconds: 0,
    weeklyWfhSeconds: 0,
    weeklyGoal,
    hasLoaded: false,
  })
  const summarySeqRef = useRef(0)

  const refreshFromServer = useCallback(async () => {
    const seq = ++summarySeqRef.current
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      const res = await getWorkSessionSummaryAction(todayStr, timeZone)
      if (!res.success || !res.summary || seq !== summarySeqRef.current) return
      const s = res.summary
      const receivedAtMs = Date.now()

      // A rollover may happen while this dashboard is still open and its
      // initial todayStr prop is stale. The canonical active/paused session
      // must win so the new day's PAUSED session is shown immediately.
      const primary = s.activeSession || s.sessionForDate || null

      setActiveWorkSessionId(primary?.id ?? null)
      setActiveWorkSessionVersion(primary?.version ?? null)

      const primaryStatus = primary?.status
      const mappedState: WorkSessionState =
        primaryStatus === 'ACTIVE'
          ? 'running'
          : primaryStatus === 'PAUSED'
            ? 'paused'
            : primaryStatus === 'COMPLETED'
              ? 'completed'
              : 'idle'

      const primaryElapsed = primary?.elapsedSeconds ?? (
        primary?.durationSeconds && primary.durationSeconds > 0
          ? primary.durationSeconds
          : (primary?.durationMinutes || 0) * 60
      )

      setServerSnapshot({
        baseElapsedSeconds: primaryElapsed,
        receivedAtMs,
        weeklyOfficeHours: s.weeklyOfficeHours ?? 0,
        weeklyWfhHours: s.weeklyWfhHours ?? 0,
        weeklyOfficeSeconds: s.weeklyOfficeSeconds ?? Math.round((s.weeklyOfficeHours ?? 0) * 3600),
        weeklyWfhSeconds: s.weeklyWfhSeconds ?? Math.round((s.weeklyWfhHours ?? 0) * 3600),
        weeklyGoal: typeof s.weeklyGoal === 'number' ? s.weeklyGoal : weeklyGoal,
        hasLoaded: true,
      })

      if (primary) {
        setFormState((prev) => ({
          ...prev,
          status: primary.mode === 'wfh' ? 'wfh' : 'office',
          mode: primary.loggingMode === 'manual' ? 'manual' : 'time',
          sessionState: mappedState,
          accumulatedSeconds: primaryElapsed,
          currentSegmentStartedAt: primary.startedAt ? new Date(primary.startedAt).toISOString() : null,
          inTime: primary.startedAt
            ? `${String(new Date(primary.startedAt).getHours()).padStart(2, '0')}:${String(new Date(primary.startedAt).getMinutes()).padStart(2, '0')}`
            : prev.inTime,
          outTime: primary.endedAt
            ? `${String(new Date(primary.endedAt).getHours()).padStart(2, '0')}:${String(new Date(primary.endedAt).getMinutes()).padStart(2, '0')}`
            : '',
          manualHours: primary.loggingMode === 'manual' ? parseFloat((primaryElapsed / 3600).toFixed(2)) : prev.manualHours,
        }))
      }
    } catch (error) {
      // Keep the current state, but make background sync failures visible in diagnostics.
      console.warn('[WorkHoursWidget] Background refresh failed:', error)
    }
  }, [todayStr, weeklyGoal])

  useEffect(() => {
    // Defer the async refresh so its state updates do not run inside the effect setup.
    const timeoutId = window.setTimeout(() => {
      void refreshFromServer()
    }, 0)
    return () => window.clearTimeout(timeoutId)
  }, [refreshFromServer])

  // Synchronize when tab returns to focus/visibility
  useEffect(() => {
    const onVisible = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void refreshFromServer()
      }
    }
    window.addEventListener('focus', onVisible)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', onVisible)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [refreshFromServer])

  // Keep the display smooth locally; refresh authoritative server state every 30 seconds.
  useEffect(() => {
    let interval: Timer | null = null
    let syncInterval: Timer | null = null
    if (formState.sessionState === 'running') {
      interval = setInterval(() => {
        setNowTimestamp(Date.now())
      }, 1000)
      syncInterval = setInterval(() => {
        void refreshFromServer()
      }, 30_000)
    }
    return () => {
      if (interval) clearInterval(interval)
      if (syncInterval) clearInterval(syncInterval)
    }
  }, [formState.sessionState, refreshFromServer])

  // Clock-skew-independent display interpolation anchored to server's elapsedSeconds & local receivedAtMs
  const currentElapsedSeconds = useMemo(() => {
    if (formState.sessionState === 'running') {
      if (serverSnapshot.hasLoaded) {
        const deltaSec = Math.max(0, Math.floor((nowTimestamp - serverSnapshot.receivedAtMs) / 1000))
        return serverSnapshot.baseElapsedSeconds + deltaSec
      }
      if (formState.currentSegmentStartedAt) {
        const segmentStartMs = new Date(formState.currentSegmentStartedAt).getTime()
        const segmentElapsedSec = Math.max(0, Math.floor((nowTimestamp - segmentStartMs) / 1000))
        return formState.accumulatedSeconds + segmentElapsedSec
      }
    }
    return serverSnapshot.hasLoaded ? serverSnapshot.baseElapsedSeconds : formState.accumulatedSeconds
  }, [formState.sessionState, formState.currentSegmentStartedAt, formState.accumulatedSeconds, nowTimestamp, serverSnapshot])

  // Stats calculation — prefer authoritative serverSummary (sums all WorkSessions), fall back to logs prop
  const weeklyWorkLogs = useMemo(() => {
    return workTemplateId
      ? logs.filter(l => l.activityId === workTemplateId && weekDates.includes(l.date))
      : []
  }, [workTemplateId, logs, weekDates])

  const effectiveWeeklyGoal = serverSnapshot.hasLoaded ? serverSnapshot.weeklyGoal : weeklyGoal

  const totalOfficeSeconds = useMemo(() => {
    if (serverSnapshot.hasLoaded) return serverSnapshot.weeklyOfficeSeconds
    return Math.round(weeklyWorkLogs
      .filter(l => l.status === 'done')
      .reduce((sum, l) => sum + (l.amount ?? 0), 0) * 3600)
  }, [serverSnapshot.hasLoaded, serverSnapshot.weeklyOfficeSeconds, weeklyWorkLogs])
  const totalOfficeHours = totalOfficeSeconds / 3600

  const totalWfhHours = useMemo(() => {
    if (serverSnapshot.hasLoaded) return serverSnapshot.weeklyWfhHours
    return weeklyWorkLogs
      .filter(l => l.status === 'wfh')
      .reduce((sum, l) => sum + (l.amount ?? 0), 0)
  }, [serverSnapshot.hasLoaded, serverSnapshot.weeklyWfhHours, weeklyWorkLogs])

  // The server's weekly total already includes the active session as of the snapshot.
  // Split that snapshot into completed time and the full current session, then let the
  // current segment advance from its actual (possibly backdated) start time.
  const hasCurrentOfficeSession = formState.status === 'office' &&
    (formState.sessionState === 'running' || formState.sessionState === 'paused')
  const currentOfficeSessionHours = hasCurrentOfficeSession
    ? Math.max(0, currentElapsedSeconds / 3600)
    : 0
  const snapshotCurrentOfficeSessionHours = hasCurrentOfficeSession
    ? Math.max(0, (serverSnapshot.hasLoaded ? serverSnapshot.baseElapsedSeconds : formState.accumulatedSeconds) / 3600)
    : 0
  const completedOfficeHours = Math.max(0, totalOfficeHours - snapshotCurrentOfficeSessionHours)
  const trackedOfficeHours = completedOfficeHours + currentOfficeSessionHours
  const completedBarWidth = effectiveWeeklyGoal > 0
    ? Math.min(100, (completedOfficeHours / effectiveWeeklyGoal) * 100)
    : 0
  const currentBarWidth = effectiveWeeklyGoal > 0
    ? Math.min(Math.max(0, 100 - completedBarWidth), (currentOfficeSessionHours / effectiveWeeklyGoal) * 100)
    : 0
  const isGoalMet = trackedOfficeHours >= effectiveWeeklyGoal

  // Display precision is separate from storage precision: live sessions show exact seconds,
  // while completed/weekly summaries show decimal hours.
  const formatElapsedDisplay = (totalSec: number): string => {
    const h = Math.floor(totalSec / 3600)
    const m = Math.floor((totalSec % 3600) / 60)
    const s = totalSec % 60
    return `${h}h ${m}m ${s}s`
  }

  const _formatDecimalHours = (totalSec: number): string => `${(totalSec / 3600).toFixed(2)}h`

  const computeDurationSeconds = (inT: string, outT: string): number => {
    if (!inT || !outT) return 0
    const [inH, inM] = inT.split(':').map(Number)
    const [outH, outM] = outT.split(':').map(Number)
    let diffSeconds = ((outH * 60 + outM) - (inH * 60 + inM)) * 60
    if (diffSeconds < 0) diffSeconds += 24 * 60 * 60
    return diffSeconds
  }

  const handleSaveWorkPresence = useCallback(async (stateToSave: WorkFormState, action: 'start' | 'pause' | 'resume' | 'finish' | 'save' | 'clear' = 'save'): Promise<boolean> => {
    if (!workTemplateId || isLoggingWork || actionInFlightRef.current) return false
    setValidationError(null)

    if (stateToSave.status !== 'cleared') {
      if (stateToSave.mode === 'manual') {
        if (isNaN(stateToSave.manualHours) || stateToSave.manualHours < 0 || stateToSave.manualHours > 24) {
          setValidationError('Please enter a valid number of hours between 0 and 24.')
          return false
        }
      }
    }

    // Callers optimistically update formState before persistence. Capture the
    // committed state from this render so every mutation path can roll back
    // consistently when the server rejects the write.
    const previousFormState = formState
    const previousClearedLogId = clearedLogId
    const previousLastClearedState = lastClearedState
    const previousShowClearUndo = _showClearUndo

    actionInFlightRef.current = true
    setIsLoggingWork(true)
    setPendingAction(action)
    try {
      if (stateToSave.status !== 'cleared') {
        setShowClearUndo(false)
        setClearedLogId(null)
        setLastClearedState(null)
      }
      let computedSeconds = 0
      if (stateToSave.status !== 'cleared') {
        if (stateToSave.mode === 'manual') {
          computedSeconds = Math.round(stateToSave.manualHours * 3600)
        } else if (stateToSave.sessionState === 'completed' && stateToSave.outTime && stateToSave.inTime && !stateToSave.accumulatedSeconds) {
          computedSeconds = computeDurationSeconds(stateToSave.inTime, stateToSave.outTime)
        } else {
          computedSeconds = Math.max(0, Math.round(stateToSave.accumulatedSeconds))
        }
      }
      const computedHours = computedSeconds / 3600

      const result = await logWorkPresenceAction({
        templateId: workTemplateId,
        date: todayStr,
        status: stateToSave.status,
        inTime: stateToSave.status !== 'cleared' && stateToSave.mode === 'time' ? (stateToSave.inTime || null) : null,
        outTime: stateToSave.status !== 'cleared' && stateToSave.mode === 'time' ? (stateToSave.outTime || null) : null,
        hours: computedHours,
        loggingMode: stateToSave.status !== 'cleared' ? stateToSave.mode : null,
        manualHours: stateToSave.status !== 'cleared' && stateToSave.mode === 'manual' ? stateToSave.manualHours : null,
        sessionState: stateToSave.status !== 'cleared' ? stateToSave.sessionState : null,
        accumulatedSeconds: computedSeconds,
        currentSegmentStartedAt: stateToSave.currentSegmentStartedAt,
        workSessionId: activeWorkSessionId,
        expectedVersion: activeWorkSessionVersion ?? undefined,
      })

      if (typeof result === 'object' && result !== null && 'success' in result && result.success === false) {
        throw new Error('Failed to save presence record.')
      }

      setIsEditingTimes(false)
      return true
    } catch (err) {
      console.error('Failed to log work presence:', err)
      setFormState(previousFormState)
      setClearedLogId(previousClearedLogId)
      setLastClearedState(previousLastClearedState)
      setShowClearUndo(previousShowClearUndo)
      setValidationError(err instanceof Error ? err.message : 'Failed to save presence records.')
      return false
    } finally {
      actionInFlightRef.current = false
      setIsLoggingWork(false)
      setPendingAction(null)
    }
  }, [workTemplateId, isLoggingWork, todayStr, logWorkPresenceAction])

  // Explicit Start via canonical WorkSessionService
  const handleStartSession = async (chosenStatus: 'office' | 'wfh') => {
    if (isLoggingWork || actionInFlightRef.current || formState.sessionState === 'running') return
    setValidationError(null)
    actionInFlightRef.current = true
    setIsLoggingWork(true)
    setPendingAction('start')
    try {
      const requestId = startRequestIdRef.current ?? (startRequestIdRef.current = crypto.randomUUID())
      const res = await startWorkSessionAction({
        id: requestId,
        date: todayStr,
        mode: chosenStatus,
        inTime: formState.inTime || undefined,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      })
      if (!res.success) {
        throw new Error(res.error || 'Failed to start work session.')
      }
      startRequestIdRef.current = null
      await refreshFromServer()
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : 'Failed to start work session.')
    } finally {
      actionInFlightRef.current = false
      setIsLoggingWork(false)
      setPendingAction(null)
    }
  }

  // Explicit Pause via canonical WorkSessionService (server computes segment duration)
  const handlePauseSession = async () => {
    if (isLoggingWork || actionInFlightRef.current || formState.sessionState !== 'running') return
    setValidationError(null)
    actionInFlightRef.current = true
    setIsLoggingWork(true)
    setPendingAction('pause')
    try {
      if (!activeWorkSessionId || activeWorkSessionVersion === null) {
        await refreshFromServer()
        throw new Error('The work session could not be verified. The latest state was refreshed; please try Pause again.')
      }
      const res = await pauseWorkSessionAction(
        activeWorkSessionId,
        activeWorkSessionVersion,
        Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      )
      if (!res.success) {
        throw new Error(res.error || 'Failed to pause work session.')
      }
      await refreshFromServer()
    } catch (err) {
      void refreshFromServer()
      setValidationError(err instanceof Error ? err.message : 'Failed to pause work session.')
    } finally {
      actionInFlightRef.current = false
      setIsLoggingWork(false)
      setPendingAction(null)
    }
  }

  // Explicit Resume via canonical WorkSessionService
  const handleResumeSession = async () => {
    if (isLoggingWork || actionInFlightRef.current || formState.sessionState !== 'paused') return
    setValidationError(null)
    actionInFlightRef.current = true
    setIsLoggingWork(true)
    setPendingAction('resume')
    try {
      if (!activeWorkSessionId || activeWorkSessionVersion === null) {
        await refreshFromServer()
        throw new Error('The work session could not be verified. The latest state was refreshed; please try Resume again.')
      }
      const res = await resumeWorkSessionAction(
        activeWorkSessionId,
        activeWorkSessionVersion,
        Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      )
      if (!res.success) {
        throw new Error(res.error || 'Failed to resume work session.')
      }
      await refreshFromServer()
    } catch (err) {
      void refreshFromServer()
      setValidationError(err instanceof Error ? err.message : 'Failed to resume work session.')
    } finally {
      actionInFlightRef.current = false
      setIsLoggingWork(false)
      setPendingAction(null)
    }
  }

  // Capture the user's click time and stop the visible timer before any network request.
  const handleFinishSession = async () => {
    if (isLoggingWork || actionInFlightRef.current || formState.sessionState !== 'running' && formState.sessionState !== 'paused') return

    const previousState = formState
    const finishedAtMs = Date.now()
    const finishedAtIso = new Date(finishedAtMs).toISOString()
    const finishedAtDate = new Date(finishedAtMs)
    const outTime = `${String(finishedAtDate.getHours()).padStart(2, '0')}:${String(finishedAtDate.getMinutes()).padStart(2, '0')}`
    let finalElapsedSeconds = currentElapsedSeconds
    if (previousState.sessionState === 'running') {
      if (serverSnapshot.hasLoaded) {
        finalElapsedSeconds = serverSnapshot.baseElapsedSeconds
          + Math.max(0, Math.floor((finishedAtMs - serverSnapshot.receivedAtMs) / 1000))
      } else if (previousState.currentSegmentStartedAt) {
        finalElapsedSeconds = previousState.accumulatedSeconds
          + Math.max(0, Math.floor((finishedAtMs - new Date(previousState.currentSegmentStartedAt).getTime()) / 1000))
      } else {
        finalElapsedSeconds = previousState.accumulatedSeconds
      }
    }

    setValidationError(null)
    actionInFlightRef.current = true
    setIsLoggingWork(true)
    setPendingAction('finish')
    setNowTimestamp(finishedAtMs)
    setFormState({
      ...previousState,
      sessionState: 'completed',
      accumulatedSeconds: finalElapsedSeconds,
      currentSegmentStartedAt: null,
      outTime,
    })
    setServerSnapshot(prev => ({ ...prev, baseElapsedSeconds: finalElapsedSeconds, receivedAtMs: finishedAtMs }))

    try {
      if (!activeWorkSessionId || activeWorkSessionVersion === null) {
        await refreshFromServer()
        throw new Error('The work session could not be verified. The latest state was refreshed; please try Finish again.')
      }

      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      const res = await finishWorkSessionAction(
        activeWorkSessionId,
        activeWorkSessionVersion,
        timeZone,
        finishedAtIso
      )
      if (!res.success) {
        throw new Error(res.error || 'Failed to finish work session.')
      }

      // The server has committed both WorkSession and ActivityLog. Refresh totals in the background.
      void refreshFromServer()
    } catch (err) {
      // Restore the active state on failure; a failed request must not look completed.
      setFormState(previousState)
      void refreshFromServer()
      setValidationError(err instanceof Error ? err.message : 'Failed to finish work session.')
    } finally {
      actionInFlightRef.current = false
      setIsLoggingWork(false)
      setPendingAction(null)
    }
  }

  const handleClearPresence = () => {
    if (formState.status === 'cleared' || isLoggingWork || actionInFlightRef.current) return
    setIsClearConfirmOpen(true)
  }

  const confirmClearPresence = async () => {
    if (actionInFlightRef.current) return
    setIsClearConfirmOpen(false)
    setValidationError(null)
    if (activeWorkSessionId) actionInFlightRef.current = true
    setIsLoggingWork(true)
    setPendingAction('clear')

    const previousState = formState
    const clearedState: WorkFormState = {
      ...previousState,
      sessionState: 'idle',
      accumulatedSeconds: 0,
      currentSegmentStartedAt: null,
      inTime: '',
      outTime: '',
    }

    try {
      if (activeWorkSessionId) {
        const res = await deleteWorkSessionAction(activeWorkSessionId, activeWorkSessionVersion ?? undefined)
        if (!res.success) {
          throw new Error(res.error || 'Failed to clear work session.')
        }
        setFormState(clearedState)
        setActiveWorkSessionId(null)
        setActiveWorkSessionVersion(null)
        await refreshFromServer()
      } else {
        const saved = await handleSaveWorkPresence({
          ...clearedState,
          status: 'cleared',
        }, 'clear')
        if (saved) {
          setFormState(clearedState)
          setLastClearedState(previousState)
          setClearedLogId(todayWorkLog?.id || null)
          setShowClearUndo(!!todayWorkLog?.id)
        }
      }
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : 'Failed to clear work session.')
    } finally {
      if (activeWorkSessionId) actionInFlightRef.current = false
      setIsLoggingWork(false)
      setPendingAction(null)
    }
  }

  const _handleUndoClear = async () => {
    if (!clearedLogId || !lastClearedState || isLoggingWork || actionInFlightRef.current) return

    setValidationError(null)
    actionInFlightRef.current = true
    setIsLoggingWork(true)
    setPendingAction('undo')
    try {
      const result = await restoreWorkPresenceAction(clearedLogId)
      if (typeof result === 'object' && result !== null && 'success' in result && result.success === false) {
        throw new Error(
          'error' in result && typeof result.error === 'string'
            ? result.error
            : 'Failed to restore the cleared work record.'
        )
      }

      setFormState(lastClearedState)
      setShowClearUndo(false)
      setClearedLogId(null)
      setLastClearedState(null)
    } catch (err) {
      console.error('Failed to undo cleared work record:', err)
      setValidationError(err instanceof Error ? err.message : 'Failed to restore the cleared work record.')
    } finally {
      actionInFlightRef.current = false
      setIsLoggingWork(false)
      setPendingAction(null)
    }
  }

  const activeModeLabel = formState.status === 'office' ? 'Office' : 'WFH'

  return (
    <Card className="hover:shadow-[var(--card-hover-shadow)] transition-all duration-200">
      <CardHeader className="pb-2 border-b border-[var(--color-border)]/40 mb-2 flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-widest font-extrabold text-[var(--color-text-muted)] flex items-center gap-2">
          <Briefcase className="w-3.5 h-3.5 text-emerald-500" />
          Work Hours
        </span>
      </CardHeader>

      <CardBody className={isCompactHeight ? 'space-y-2 py-1' : 'space-y-3'}>
        {/*
          Temporarily hidden while the restore flow is being fixed.
          Keep the handler/state intact so Undo can be re-enabled without rebuilding the recovery path.

        {showClearUndo && lastClearedState && (
          <div
            role="status"
            className="flex items-center justify-between gap-2 rounded-[var(--radius-lg)] border border-amber-500/30 bg-amber-50/60 px-3 py-2 dark:bg-amber-950/20"
          >
            <span className="text-[10px] font-semibold text-[var(--color-text-muted)]">
              Work record cleared. You can restore the previous entry.
            </span>
            <Button
              type="button"
              onClick={() => void handleUndoClear()}
              isLoading={pendingAction === 'undo'}
              disabled={isLoggingWork}
              variant="outline"
              size="sm"
              className="shrink-0 text-xs font-bold"
            >
              Undo
            </Button>
          </div>
        )}
        */}
        {/* RUNNING STATE */}
        {formState.sessionState === 'running' && !isEditingTimes && (
          <div className={isCompactHeight ? 'space-y-2' : 'space-y-3'}>
            <div className={`flex ${isCompactHeight ? 'py-1.5 px-3 flex-row justify-between' : 'flex-col justify-center py-4'} items-center bg-[var(--color-bg-base)] border border-[var(--color-border)] rounded-[var(--radius-lg)]`}>
              <div className="flex flex-col">
                <span className="text-[9px] uppercase tracking-wider font-extrabold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                  Active ({activeModeLabel})
                </span>
                <span className="text-[9px] text-[var(--color-text-muted)]">
                  {formState.inTime ? `Started at ${formatClockValue(formState.inTime, timeFormat)}` : 'In progress'}
                </span>
              </div>
              <span className={`${isCompactHeight ? 'text-2xl' : 'text-3xl'} font-mono font-black text-[var(--color-primary)] tracking-tight tabular-nums`}>
                {formatElapsedDisplay(currentElapsedSeconds)}
              </span>
            </div>

            <div className="flex gap-1.5">
              <Button
                onClick={handlePauseSession}
                isLoading={pendingAction === 'pause'}
                disabled={isLoggingWork}
                variant="outline"
                size="sm"
                className="flex-1 font-bold text-xs"
                icon={<Pause className="w-3.5 h-3.5 text-amber-500" />}
              >
                Pause
              </Button>
              <Button
                onClick={handleFinishSession}
                isLoading={pendingAction === 'finish'}
                disabled={isLoggingWork}
                variant="primary"
                size="sm"
                className="flex-1 font-bold text-xs"
                icon={<Square className="w-3.5 h-3.5" />}
              >
                Finish
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsEditingTimes(true)}
                title="Edit times manually"
                icon={<Pencil className="w-3.5 h-3.5" />}
              />
            </div>
          </div>
        )}

        {/* PAUSED STATE */}
        {formState.sessionState === 'paused' && !isEditingTimes && (
          <div className="space-y-3">
            <div className="flex flex-col items-center justify-center py-4 bg-[var(--color-bg-base)] border border-amber-500/30 rounded-[var(--radius-lg)] space-y-1">
              <span className="text-[9px] uppercase tracking-wider font-extrabold text-amber-500 flex items-center gap-1.5">
                <Pause className="w-3 h-3" />
                Session Paused ({activeModeLabel})
              </span>
              <span className="text-2xl font-mono font-black text-[var(--color-text-muted)] tracking-tight">
                {formatElapsedDisplay(formState.accumulatedSeconds)}
              </span>
              <span className="text-[9px] text-[var(--color-text-muted)]">
                Accumulated time preserved
              </span>
            </div>

            <div className="flex gap-2">
              <Button
                onClick={handleResumeSession}
                isLoading={pendingAction === 'resume'}
                disabled={isLoggingWork}
                variant="primary"
                size="sm"
                className="flex-1 font-bold text-xs"
                icon={<Play className="w-3.5 h-3.5" />}
              >
                Resume
              </Button>
              <Button
                onClick={handleFinishSession}
                isLoading={pendingAction === 'finish'}
                disabled={isLoggingWork}
                variant="outline"
                size="sm"
                className="flex-1 font-bold text-xs"
                icon={<Square className="w-3.5 h-3.5" />}
              >
                Finish Day
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsEditingTimes(true)}
                title="Edit times manually"
                icon={<Pencil className="w-3.5 h-3.5" />}
              />
            </div>
          </div>
        )}

        {/* COMPLETED STATE */}
        {formState.sessionState === 'completed' && !isEditingTimes && (
          <div className="space-y-3">
            <div className="flex flex-col items-center justify-center py-4 bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-500/30 rounded-[var(--radius-lg)] space-y-1">
              <span className="text-[9px] uppercase tracking-wider font-extrabold text-emerald-600 dark:text-emerald-400">
                Completed Day ({activeModeLabel})
              </span>
              <span className="text-3xl font-mono font-black text-emerald-600 dark:text-emerald-400 tracking-tight tabular-nums">
                {(formState.accumulatedSeconds / 3600).toFixed(2)}h
              </span>
              {formState.inTime && formState.outTime && (
                <span className="text-[9px] text-[var(--color-text-muted)]">
                  {formatClockValue(formState.inTime, timeFormat)} – {formatClockValue(formState.outTime, timeFormat)}
                </span>
              )}
            </div>

            <div className="flex gap-2">
              <Button
                onClick={() => handleStartSession(formState.status === 'wfh' ? 'wfh' : 'office')}
                isLoading={pendingAction === 'start'}
                disabled={isLoggingWork}
                variant="outline"
                size="sm"
                className="flex-1 font-bold text-xs"
                icon={<RotateCcw className="w-3.5 h-3.5" />}
              >
                Start New Session
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setIsEditingTimes(true)}
                title="Edit times manually"
                icon={<Pencil className="w-3.5 h-3.5" />}
              />
              <Button
                variant="outline"
                size="sm"
                onClick={handleClearPresence}
                title="Clear today's work record (confirmation required)"
                className="text-rose-500 hover:text-rose-600"
              >
                Clear
              </Button>
            </div>
          </div>
        )}

        {/* IDLE OR EDITING TIMES STATE */}
        {(formState.sessionState === 'idle' || isEditingTimes) && (
          <div className="space-y-3">
            <div className="flex flex-col items-center justify-center py-3 sm:py-4 rounded-[var(--radius-lg)] bg-[var(--color-bg-base)]/70 border border-[var(--color-border)]/60">
              <span className={`font-mono font-black tracking-tight tabular-nums text-[var(--color-text-main)] ${isCompactHeight ? 'text-3xl' : 'text-4xl sm:text-5xl'}`}>
                {(() => {
                  const seconds = Math.max(0, Math.floor(currentElapsedSeconds))
                  const hours = Math.floor(seconds / 3600)
                  const minutes = Math.floor((seconds % 3600) / 60)
                  const remainder = seconds % 60
                  return [hours, minutes, remainder].map(value => String(value).padStart(2, '0')).join(':')
                })()}
              </span>
              <span className="mt-1 text-[10px] sm:text-xs font-semibold text-[var(--color-text-muted)]">
                {formState.sessionState === 'completed'
                  ? 'Work session completed'
                  : isEditingTimes
                    ? 'Edit your recorded work hours'
                    : 'Ready to track work'}
              </span>
            </div>

            {!isEditingTimes && (
              <div className="grid grid-cols-2 gap-2 rounded-[var(--radius-lg)] bg-[var(--color-bg-base)] p-1 border border-[var(--color-border)]">
                <button
                  type="button"
                  onClick={() => setFormState(prev => ({ ...prev, mode: 'time' }))}
                  aria-pressed={formState.mode === 'time'}
                  className={`min-h-11 rounded-[var(--radius-md)] px-3 py-2 text-xs sm:text-sm font-bold transition-all duration-200 ${formState.mode === 'time' ? 'bg-[var(--color-bg-surface)] text-[var(--color-primary)] border border-[var(--color-primary)]/50 shadow-sm' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'}`}
                >
                  <span className="inline-flex items-center justify-center gap-2"><Clock className="w-4 h-4" /> Live Timer</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFormState(prev => ({ ...prev, mode: 'manual' }))
                    setIsAdvancedOptionsOpen(true)
                  }}
                  aria-pressed={formState.mode === 'manual'}
                  className={`min-h-11 rounded-[var(--radius-md)] px-3 py-2 text-xs sm:text-sm font-bold transition-all duration-200 ${formState.mode === 'manual' ? 'bg-[var(--color-bg-surface)] text-[var(--color-primary)] border border-[var(--color-primary)]/50 shadow-sm' : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'}`}
                >
                  <span className="inline-flex items-center justify-center gap-2"><Pencil className="w-4 h-4" /> Manual Log</span>
                </button>
              </div>
            )}

            <div className="overflow-hidden">
              <button
                type="button"
                aria-expanded={isAdvancedOptionsOpen}
                onClick={() => setIsAdvancedOptionsOpen(open => !open)}
                className="w-full min-h-11 flex items-center justify-between gap-3 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-bg-base)] px-3.5 py-3 text-sm font-bold text-[var(--color-text-main)] transition-colors hover:border-[var(--color-primary)]/50"
              >
                <span className="inline-flex items-center gap-2.5">
                  <SlidersHorizontal className="w-4 h-4 text-[var(--color-text-muted)]" />
                  Advanced options
                </span>
                <ChevronDown className={`w-4 h-4 text-[var(--color-text-muted)] transition-transform duration-300 ${isAdvancedOptionsOpen ? 'rotate-180' : ''}`} />
              </button>
              <div
                className={`grid transition-[grid-template-rows,opacity] duration-300 ease-in-out ${isAdvancedOptionsOpen || isEditingTimes ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}`}
                aria-hidden={!isAdvancedOptionsOpen && !isEditingTimes}
              >
                <div className="min-h-0 overflow-hidden">
                  <div className="pt-3">
                              {/* Status Segmented Control */}
                              <div className="flex bg-[var(--color-bg-base)] p-0.5 rounded-[var(--radius-lg)] border border-[var(--color-border)]">
                                {(['office', 'wfh'] as const).map((status) => (
                                  <button
                                    key={status}
                                    type="button"
                                    onClick={() => setFormState(prev => ({ ...prev, status }))}
                                    className={`flex-1 py-1.5 text-[10px] font-bold rounded-[var(--radius-md)] capitalize transition-all duration-150 cursor-pointer ${
                                      formState.status === status
                                        ? 'bg-[var(--color-bg-surface)] text-[var(--color-text-main)] shadow-xs border border-[var(--color-border)]'
                                        : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'
                                    }`}
                                  >
                                    {status === 'wfh' ? 'WFH' : 'Office'}
                                  </button>
                                ))}
                              </div>
                  
                              {formState.status !== 'cleared' && (
                                <div className="space-y-3">
                                  {/* Mode is controlled by the always-visible Live Timer / Manual Log switch. */}
                                  <div className="hidden">
                                    {(['time', 'manual'] as const).map((mode) => (
                                      <button
                                        key={mode}
                                        type="button"
                                        onClick={() => setFormState(prev => ({ ...prev, mode }))}
                                        className={`flex-1 py-1.5 text-[10px] font-bold rounded-[var(--radius-md)] capitalize transition-all duration-150 cursor-pointer ${
                                          formState.mode === mode
                                            ? 'bg-[var(--color-bg-surface)] text-[var(--color-text-main)] shadow-xs border border-[var(--color-border)]'
                                            : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-main)]'
                                        }`}
                                      >
                                        {mode === 'time' ? 'Timer' : 'Manual'}
                                      </button>
                                    ))}
                                  </div>
                  
                                  {formState.mode === 'time' ? (
                                    <div className="space-y-2">
                                      {isEditingTimes ? (
                                        <div className="grid grid-cols-2 gap-2">
                                          <Input
                                            type="time"
                                            label="Start Time"
                                            value={formState.inTime}
                                            onChange={(e) => setFormState(prev => ({ ...prev, inTime: e.target.value }))}
                                            className="font-mono text-xs"
                                          />
                                          <Input
                                            type="time"
                                            label="End Time"
                                            value={formState.outTime}
                                            onChange={(e) => setFormState(prev => ({ ...prev, outTime: e.target.value }))}
                                            className="font-mono text-xs"
                                          />
                                        </div>
                                      ) : (
                                        <div className="space-y-2 py-1">
                                          <div>
                                            <Input
                                              type="time"
                                              label="Start Time"
                                              value={formState.inTime}
                                              onChange={(e) => {
                                                setValidationError(null)
                                                setFormState(prev => ({ ...prev, inTime: e.target.value }))
                                              }}
                                              className="font-mono text-xs"
                                            />
                                          </div>
                                          {validationError && (
                                            <p className="text-[10px] text-rose-500 font-semibold text-center">{validationError}</p>
                                          )}
                                          <Button
                                            onClick={() => handleStartSession(formState.status === 'office' ? 'office' : 'wfh')}
                                            isLoading={pendingAction === 'start'}
                                            disabled={isLoggingWork}
                                            variant="primary"
                                            size="sm"
                                            className="hidden"
                                            icon={<Play className="w-3.5 h-3.5" />}
                                          >
                                            Start {formState.status === 'office' ? 'Office' : 'WFH'} Session
                                          </Button>
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    <div className="space-y-1.5">
                                      <Input
                                        type="number"
                                        label="Total Hours Worked"
                                        min="0"
                                        max="24"
                                        step="0.01"
                                        value={formState.manualHours}
                                        onChange={(e) => setFormState(prev => ({ ...prev, manualHours: parseFloat(e.target.value) || 0 }))}
                                        className="text-xs"
                                      />
                                    </div>
                                  )}
                                </div>
                              )}
                  
                              {/* Save / Cancel Footer for Manual or Editing Times */}
                              {formState.status !== 'cleared' && (formState.mode === 'manual' || isEditingTimes) && (
                                <div className="space-y-2">
                                  {validationError && (
                                    <p className="text-[10px] text-rose-500 font-semibold text-center">{validationError}</p>
                                  )}
                                  <div className="flex gap-2">
                                    <Button
                                      onClick={() => {
                                        if (isEditingTimes && formState.sessionState === 'completed' && activeWorkSessionId) {
                                          setValidationError(null)
                                          if (formState.mode === 'manual' && (!Number.isFinite(formState.manualHours) || formState.manualHours < 0.25 || formState.manualHours > 24)) {
                                            setValidationError('Please enter a valid number of hours between 0.25 and 24.')
                                            return
                                          }
                                          if (formState.mode === 'time' && (!formState.inTime || !formState.outTime)) {
                                            setValidationError('Enter both start and end times.')
                                            return
                                          }
                  
                                          const updatedSeconds = formState.mode === 'manual'
                                            ? Math.round(formState.manualHours * 3600)
                                            : computeDurationSeconds(formState.inTime, formState.outTime)
                                          if (actionInFlightRef.current) return
                                          actionInFlightRef.current = true
                                          setIsLoggingWork(true)
                                          setPendingAction('save')
                                          void updateWorkSessionAction(
                                            activeWorkSessionId,
                                            {
                                              mode: formState.status === 'wfh' ? 'wfh' : 'office',
                                              loggingMode: formState.mode === 'manual' ? 'manual' : 'timer',
                                              ...(formState.mode === 'manual'
                                                ? {
                                                    durationMinutes: Math.round(formState.manualHours * 60),
                                                    inTime: null,
                                                    outTime: null,
                                                  }
                                                : {
                                                    inTime: formState.inTime,
                                                    outTime: formState.outTime,
                                                    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                                                  }),
                                            },
                                            activeWorkSessionVersion ?? undefined
                                          )
                                            .then((res) => {
                                              if (!res.success) throw new Error(res.error || 'Failed to update saved work hours.')
                                              setFormState(prev => ({
                                                ...prev,
                                                sessionState: 'completed',
                                                accumulatedSeconds: updatedSeconds,
                                                currentSegmentStartedAt: null,
                                                manualHours: formState.mode === 'manual' ? formState.manualHours : prev.manualHours,
                                              }))
                                              if (res.session) {
                                                setActiveWorkSessionId(res.session.id)
                                                setActiveWorkSessionVersion(res.session.version)
                                              }
                                              setIsEditingTimes(false)
                                              void refreshFromServer()
                                            })
                                            .catch((err) => {
                                              setValidationError(err instanceof Error ? err.message : 'Failed to update saved work hours.')
                                            })
                                            .finally(() => {
                                              actionInFlightRef.current = false
                                              setIsLoggingWork(false)
                                              setPendingAction(null)
                                            })
                                          return
                                        }
                  
                                        if (formState.mode === 'manual' && !isEditingTimes) {
                                          const hours = formState.manualHours
                                          if (!Number.isFinite(hours) || hours < 0.25 || hours > 24) {
                                            setValidationError('Please enter a valid number of hours between 0.25 and 24.')
                                            return
                                          }
                                          setValidationError(null)
                                          if (actionInFlightRef.current) return
                                          actionInFlightRef.current = true
                                          setIsLoggingWork(true)
                                          setPendingAction('save')
                                          const requestId = manualRequestIdRef.current ?? (manualRequestIdRef.current = crypto.randomUUID())
                                          void logManualWorkSessionAction({
                                            id: requestId,
                                            date: todayStr,
                                            mode: formState.status === 'wfh' ? 'wfh' : 'office',
                                            durationMinutes: Math.round(hours * 60),
                                          })
                                            .then(async (res) => {
                                              if (!res.success) {
                                                throw new Error(res.error || 'Failed to log manual session.')
                                              }
                                              manualRequestIdRef.current = null
                                              await refreshFromServer()
                                            })
                                            .catch((err) => {
                                              setValidationError(err instanceof Error ? err.message : 'Failed to log manual session.')
                                            })
                                            .finally(() => {
                                              actionInFlightRef.current = false
                                              setIsLoggingWork(false)
                                              setPendingAction(null)
                                            })
                                          return
                                        }
                                        if (isEditingTimes && formState.mode === 'time' && formState.inTime && formState.outTime) {
                                          const computedSeconds = computeDurationSeconds(formState.inTime, formState.outTime)
                                          const updated: WorkFormState = {
                                            ...formState,
                                            sessionState: 'completed',
                                            accumulatedSeconds: computedSeconds,
                                          }
                                          setFormState(updated)
                                          handleSaveWorkPresence(updated, 'save')
                                        } else if (isEditingTimes && formState.mode === 'time' && formState.sessionState === 'running' && formState.inTime) {
                                          try {
                                            const effectiveStart = createLocalDateTime(todayStr, formState.inTime)
                                            if (effectiveStart.getTime() > Date.now()) {
                                              setValidationError('Start time cannot be in the future.')
                                              return
                                            }
                                            const updated: WorkFormState = {
                                              ...formState,
                                              currentSegmentStartedAt: effectiveStart.toISOString(),
                                            }
                                            setFormState(updated)
                                            handleSaveWorkPresence(updated, 'save')
                                          } catch (err) {
                                            setValidationError(err instanceof Error ? err.message : 'Invalid start time')
                                            return
                                          }
                                        } else {
                                          handleSaveWorkPresence(formState, 'save')
                                        }
                                      }}
                                      isLoading={pendingAction === 'save'}
                                      disabled={isLoggingWork}
                                      variant="primary"
                                      size="sm"
                                      className="flex-1 font-bold text-xs"
                                    >
                                      Save Hours
                                    </Button>
                                    {isEditingTimes && (
                                      <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => setIsEditingTimes(false)}
                                      >
                                        Cancel
                                      </Button>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                  
                  </div>
                </div>
              </div>
            </div>

            {!isEditingTimes && formState.mode === 'time' && formState.status !== 'cleared' && (
              <Button
                onClick={() => handleStartSession(formState.status === 'wfh' ? 'wfh' : 'office')}
                isLoading={pendingAction === 'start'}
                disabled={isLoggingWork}
                variant="primary"
                size="sm"
                className="w-full min-h-12 font-extrabold text-sm sm:text-base shadow-sm"
                icon={<Play className="w-4 h-4" />}
              >
                Start {formState.status === 'office' ? 'Office' : 'WFH'} Timer
              </Button>
            )}
          </div>
        )}

        <ConfirmDialog
          isOpen={isClearConfirmOpen}
          onClose={() => setIsClearConfirmOpen(false)}
          onConfirm={() => void confirmClearPresence()}
          title="Clear today’s work record?"
          description="This removes today’s Office/WFH entry, including the recorded times and hours. The current recovery control is disabled, so you will need to enter the session again manually."
          confirmText="Clear record"
          cancelText="Keep record"
          variant="danger"
          isLoading={pendingAction === 'clear'}
        />

        {/* Weekly Progress Grid */}
        <div className="border-t border-[var(--color-border)]/50 pt-3 space-y-2.5">
          <div className="flex items-center justify-between text-[10px] font-bold text-[var(--color-text-muted)]">
            <span>Weekly Office Presence</span>
            <span className="font-mono text-[var(--color-text-main)] tabular-nums">
              {trackedOfficeHours.toFixed(2)}h / {effectiveWeeklyGoal.toFixed(2)}h
            </span>
          </div>

          <div
            className="relative w-full h-4 bg-[var(--color-bg-base)] border border-[var(--color-border)] rounded-full overflow-hidden shadow-inner"
            aria-label={currentOfficeSessionHours > 0
              ? `Completed office time: ${totalOfficeHours.toFixed(2)} hours. Current office session: ${currentOfficeSessionHours.toFixed(2)} hours.`
              : `Completed office time: ${totalOfficeHours.toFixed(2)} hours.`}
          >
            <div
              className="absolute inset-y-0 left-0 bg-emerald-500 rounded-l-full transition-[width] duration-700 ease-out"
              style={{ width: `${completedBarWidth}%`, backgroundImage: "repeating-linear-gradient(135deg, rgba(255,255,255,0.22) 0px, rgba(255,255,255,0.22) 7px, transparent 7px, transparent 14px)" }}
            />
            {currentOfficeSessionHours > 0 && (
              <div
                className="absolute inset-y-0 bg-pink-500 transition-[width] duration-1000 linear"
                style={{
                  left: `${completedBarWidth}%`,
                  width: `${currentBarWidth}%`,
                  backgroundImage: "repeating-linear-gradient(135deg, rgba(255,255,255,0.24) 0px, rgba(255,255,255,0.24) 7px, transparent 7px, transparent 14px)",
                }}
              />
            )}
          </div>

          <div className="flex items-center justify-between text-[9px] font-semibold text-[var(--color-text-muted)]">
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                Completed
              </span>
              {currentOfficeSessionHours > 0 && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-pink-500" />
                  Current
                </span>
              )}
            </div>
            <span className="font-mono tabular-nums">
              {isGoalMet ? '🎉 Weekly Goal Met!' : `${Math.max(0, effectiveWeeklyGoal - trackedOfficeHours).toFixed(2)}h remaining`}
            </span>
          </div>

          {totalWfhHours > 0 && (
            <div className="text-right text-[9px] font-semibold text-[var(--color-text-muted)]">
              WFH: <span className="font-mono text-[var(--color-text-main)] tabular-nums">{totalWfhHours.toFixed(2)}h</span>
            </div>
          )}
        </div>

      </CardBody>
    </Card>
  )
}
