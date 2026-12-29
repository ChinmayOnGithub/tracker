'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Wifi, WifiOff, RefreshCw, LoaderCircle } from 'lucide-react'

type ConnectionState = 'checking' | 'online' | 'offline' | 'reconnecting' | 'restored'

const CHECK_INTERVAL_MS = 15_000
const CHECK_TIMEOUT_MS = 5_000
const RESTORED_VISIBLE_MS = 2_500

export function NetworkStatusBanner() {
  const [state, setState] = useState<ConnectionState>('checking')
  const stateRef = useRef<ConnectionState>('checking')
  const wasOfflineRef = useRef(false)
  const requestRef = useRef<AbortController | null>(null)
  const restoredTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(false)

  const updateState = useCallback((next: ConnectionState) => {
    stateRef.current = next
    if (next === 'offline') wasOfflineRef.current = true
    if (next === 'online') wasOfflineRef.current = false
    if (next !== 'restored' && restoredTimerRef.current) {
      clearTimeout(restoredTimerRef.current)
      restoredTimerRef.current = null
    }
    if (mountedRef.current) setState(next)
  }, [])

  const markOnline = useCallback(() => {
    if (!wasOfflineRef.current) {
      updateState('online')
      return
    }
    wasOfflineRef.current = false
    updateState('restored')
    restoredTimerRef.current = setTimeout(() => updateState('online'), RESTORED_VISIBLE_MS)
  }, [updateState])

  const checkConnection = useCallback(async () => {
    requestRef.current?.abort()
    const controller = new AbortController()
    requestRef.current = controller

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      updateState('offline')
      requestRef.current = null
      return
    }

    if (stateRef.current === 'offline') updateState('reconnecting')

    const timeout = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS)
    try {
      const response = await fetch(`/api/sync/health?probe=${Date.now()}`, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
        signal: controller.signal,
      })
      if (!response.ok) throw new Error(`Health check failed: ${response.status}`)
      if (requestRef.current === controller) markOnline()
    } catch {
      if (requestRef.current === controller && mountedRef.current) updateState('offline')
    } finally {
      clearTimeout(timeout)
      if (requestRef.current === controller) requestRef.current = null
    }
  }, [markOnline, updateState])

  useEffect(() => {
    mountedRef.current = true
    const onOffline = () => {
      requestRef.current?.abort()
      updateState('offline')
    }
    const onOnline = () => void checkConnection()
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    void checkConnection()

    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') void checkConnection()
    }, CHECK_INTERVAL_MS)
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void checkConnection()
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      mountedRef.current = false
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisibility)
      clearInterval(interval)
      requestRef.current?.abort()
      requestRef.current = null
      if (restoredTimerRef.current) clearTimeout(restoredTimerRef.current)
    }
  }, [checkConnection, updateState])

  if (state === 'checking' || state === 'online') return null
  const restored = state === 'restored'
  const reconnecting = state === 'reconnecting'

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed inset-x-3 top-3 z-[10000] mx-auto flex max-w-xl items-center gap-3 rounded-2xl border px-3 py-3 shadow-2xl backdrop-blur-xl"
      style={{
        background: 'var(--color-bg-surface)',
        borderColor: restored ? 'rgb(34 197 94 / 45%)' : 'rgb(245 158 11 / 45%)',
        color: 'var(--color-text-main)',
      }}
    >
      <span
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
        style={{ background: restored ? 'rgb(34 197 94 / 12%)' : 'rgb(245 158 11 / 12%)' }}
      >
        {restored ? <Wifi size={19} className="text-emerald-500" /> : reconnecting ? <LoaderCircle size={19} className="animate-spin text-amber-500" /> : <WifiOff size={19} className="text-amber-500" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold">
          {restored ? 'Connection restored' : reconnecting ? 'Reconnecting…' : 'Connection lost'}
        </span>
        <span className="block text-xs" style={{ color: 'var(--color-text-muted)' }}>
          {restored
            ? 'Tracker is connected again. Sync will resume.'
            : reconnecting
              ? 'Checking the connection to Tracker.'
              : "Tracker can't reach the server. Cached data is still available; changes may not sync yet."}
        </span>
      </span>
      {!restored && !reconnecting && (
        <button
          type="button"
          onClick={() => void checkConnection()}
          className="flex min-h-10 shrink-0 items-center gap-1.5 rounded-xl px-3 text-xs font-bold transition-opacity hover:opacity-75"
          style={{ color: 'var(--color-primary)' }}
        >
          <RefreshCw size={14} />
          Retry
        </button>
      )}
    </div>
  )
}
