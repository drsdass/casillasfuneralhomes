import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Bell, X } from 'lucide-react'
import { useSession } from '@/context/SessionContext'
import { api } from '@/lib/api'
import { atLeast } from '@/lib/permissions'
import { describe, type FeedEntry } from '@/lib/activityText'

interface Toast { id: string; caseId: string; name: string; who: string; lines: string[] }

/**
 * Pop-up when someone ELSE changes something on a decedent's case: "Noemi · JOSEPH MUNOZ RUIZ — Added a note".
 * Changes made in the same moment on the same case are grouped into one pop-up. Supervisor and up (same people who see Case Activity).
 */
export default function ChangeAlerts() {
  const { currentUser } = useSession()
  const nav = useNavigate()
  const can = !!currentUser && atLeast(currentUser.role, 'supervisor')
  const seen = useRef<Set<string> | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const { data } = useQuery({ queryKey: ['change-alerts'], queryFn: () => api.getCaseActivity({ limit: 40, quiet: true }), enabled: can, refetchInterval: 60_000 })

  useEffect(() => {
    if (!data || !currentUser) return
    if (seen.current === null) { seen.current = new Set(data.map((d) => d.id)); return } // the first load is the baseline: nothing pops up for old changes
    const fresh = data.filter((d) => !seen.current!.has(d.id))
    fresh.forEach((d) => seen.current!.add(d.id))
    const others = fresh.filter((d) => d.whoId && d.whoId !== currentUser.id)
    if (others.length === 0) return
    const groups = new Map<string, FeedEntry[]>()
    for (const d of others) { const k = `${d.caseId}|${d.whoId}`; groups.set(k, [...(groups.get(k) ?? []), d]) }
    const made: Toast[] = [...groups.entries()].map(([k, list]) => ({
      id: `${k}|${Date.now()}`, caseId: list[0].caseId, name: list[0].caseName || list[0].caseNumber, who: list[0].who,
      lines: [...new Set(list.slice().reverse().map(describe))].slice(0, 2),
    }))
    setToasts((t) => [...made, ...t].slice(0, 3))
    for (const m of made) window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== m.id)), 9_000)
  }, [data, currentUser])

  if (toasts.length === 0) return null
  return (
    <div className="no-print fixed bottom-4 right-4 z-50 flex max-h-[55vh] w-[20rem] max-w-[calc(100vw-2rem)] flex-col gap-2 overflow-hidden">
      {toasts.length > 1 && <button type="button" onClick={() => setToasts([])} className="self-end rounded-full bg-slate-700/90 px-3 py-1 text-xs text-white shadow hover:bg-slate-800">Clear all</button>}
      {toasts.map((t) => (
        <div key={t.id} className="rounded-lg border border-slate-200 bg-white p-3 shadow-lg">
          <div className="flex items-start gap-2">
            <Bell size={16} className="mt-0.5 shrink-0 text-[#b3925a]" />
            <button type="button" className="min-w-0 flex-1 text-left" onClick={() => { setToasts((x) => x.filter((y) => y.id !== t.id)); nav(`/cases/${t.caseId}`) }}>
              <div className="truncate text-sm font-semibold text-slate-900">{t.name}</div>
              <div className="text-[11px] text-slate-400">{t.who} just made a change</div>
              {t.lines.map((l, i) => <div key={i} className="mt-1 line-clamp-2 text-xs leading-snug text-slate-700">{l}</div>)}
            </button>
            <button type="button" aria-label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))} className="text-slate-400 hover:text-slate-600"><X size={14} /></button>
          </div>
        </div>
      ))}
    </div>
  )
}
