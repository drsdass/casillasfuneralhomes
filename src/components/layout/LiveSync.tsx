import type { RealtimeChannel } from '@supabase/supabase-js'
import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase, USE_MOCK } from '@/lib/supabase'

const TABLES = ['cases', 'case_notes', 'service_orders', 'contracts', 'contract_line_items', 'calendar_events', 'custody_log', 'case_documents', 'case_tasks', 'case_contacts', 'payments', 'family_messages', 'obituary_drafts', 'case_statements']

/**
 * Keeps every open screen in step with changes made by OTHER people/devices:
 * instant when Supabase Realtime is on for the table, and a slow refresh as a safety net.
 * Everything here is throttled: refreshing every query on every open screen is the heaviest thing the app does,
 * and ~7 open devices doing it every 20 seconds once overloaded the database.
 */
export default function LiveSync() {
  const qc = useQueryClient()
  useEffect(() => {
    let last = 0
    // Never refresh everything more than once every 15 seconds, however many things trigger it.
    let trailing: number | undefined
    const refreshAll = () => {
      const wait = 15_000 - (Date.now() - last)
      if (wait > 0) {
        // Too soon: do it once, a bit later, so a change is never missed — just not repeated every second.
        if (trailing === undefined) trailing = window.setTimeout(() => { trailing = undefined; refreshAll() }, wait + 50)
        return
      }
      last = Date.now()
      void qc.invalidateQueries()
    }
    const refresh = () => { if (document.visibilityState === 'visible') refreshAll() }
    const timer = window.setInterval(refresh, 120_000)
    // Coming back to the tab only refreshes if it has been away a while (the queries are also refreshed when stale).
    let hiddenAt = 0
    const onVis = () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return }
      if (hiddenAt && Date.now() - hiddenAt > 60_000) refreshAll()
    }
    document.addEventListener('visibilitychange', onVis)
    let channel: RealtimeChannel | null = null
    let pending: number | undefined
    if (!USE_MOCK && supabase) {
      const sb = supabase
      try {
        channel = sb.channel('live-sync')
        for (const t of TABLES) {
          channel = channel.on('postgres_changes', { event: '*', schema: 'public', table: t }, () => {
            window.clearTimeout(pending)
            pending = window.setTimeout(refresh, 1500)
          })
        }
        channel.subscribe()
      } catch { /* the slow refresh still covers it */ }
    }
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
      window.clearTimeout(pending)
      window.clearTimeout(trailing)
      if (channel && supabase) void supabase.removeChannel(channel)
    }
  }, [qc])
  return null
}
