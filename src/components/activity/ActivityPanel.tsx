import { useQuery } from '@tanstack/react-query'
import { useSession } from '@/context/SessionContext'
import { api } from '@/lib/api'
import { canEditCases, canViewAuditLog } from '@/lib/permissions'
import { Card } from '@/components/ui/Primitives'
import { History } from 'lucide-react'
import { parseISO, formatDistanceToNow } from 'date-fns'
import { Link } from 'react-router-dom'
import type { AuditLogEntry } from '@/types'
import { describe } from '@/lib/activityText'

interface ActivityPanelProps {
  /** Scope the trail to one case (Case Detail, and anything else tied to a specific case). */
  caseId?: string
  /** Scope to one entity type (e.g. 'family', 'event') — optionally combined with entityId for one specific record. */
  entityType?: AuditLogEntry['entityType']
  entityId?: string
  title?: string
  limit?: number
  sticky?: boolean
}

/**
 * Recent activity, filtered however the calling page needs. Visible to
 * Supervisor tier and up — the same bar as case-editing access — since
 * this is operational context, not a restricted admin tool. The full,
 * unfiltered Audit Log (Admin tab) stays Admin+ only, same as before;
 * this panel just links there for anyone who can see it.
 */
export function ActivityPanel({ caseId, entityType, entityId, title = 'Activity', limit = 8, sticky = true }: ActivityPanelProps) {
  const { currentUser } = useSession()
  const canSeeFullLog = currentUser ? canViewAuditLog(currentUser.role) : false
  const canSeePanel = currentUser ? canEditCases(currentUser.role) : false

  const { data: entries = [] } = useQuery({
    queryKey: ['activity-panel', caseId, entityType, entityId],
    queryFn: () => api.getAuditLog({ caseId, entityType }),
    enabled: canSeePanel,
  })

  if (!canSeePanel) return null

  // Case-related panels show the decedent's name and exactly what changed (from the detailed change history);
  // older entries, from before that existed, fall back to the one-line summary with the name added.
  const detailed = !!caseId || entityType === 'case' || (!entityType && !entityId)
  const { data: feed = [] } = useQuery({
    queryKey: ['case-feed', caseId ?? 'all'],
    queryFn: () => api.getCaseActivity({ limit: 40, caseId, quiet: !caseId }),
    enabled: canSeePanel && detailed,
  })
  type Item = { id: string; caseId?: string; name?: string; text: string; who: string; at: string }
  const fromFeed: Item[] = feed.map((f) => ({ id: `f${f.id}`, caseId: f.caseId, name: f.caseName, text: describe(f), who: f.who, at: f.at }))
  const oldest = fromFeed.length ? fromFeed[fromFeed.length - 1].at : undefined
  const base = entityId ? entries.filter((e) => e.entityId === entityId) : entries
  const fromLog: Item[] = base
    .filter((e) => !detailed || !oldest || e.timestamp < oldest)
    .map((e) => ({ id: e.id, caseId: e.caseId, name: e.caseName, text: e.summary.replace(/^Updated case [A-Z0-9-]+$/i, 'Updated the case'), who: e.changedByName, at: e.timestamp }))
  const filtered = (detailed ? [...fromFeed, ...fromLog] : fromLog).slice(0, limit)

  return (
    <Card className={`p-4 ${sticky ? 'sticky top-6' : ''}`}>
      <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500 uppercase tracking-wide mb-3">
        <History size={13} /> {title}
      </div>
      {filtered.length === 0 ? (
        <div className="text-sm text-slate-400 text-center py-6">Nothing recorded yet.</div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((entry) => (
            <div key={entry.id} className="text-xs leading-snug">
              {entry.name && !caseId && (entry.caseId ? <Link to={`/cases/${entry.caseId}`} className="block font-semibold text-slate-900 hover:underline">{entry.name}</Link> : <div className="font-semibold text-slate-900">{entry.name}</div>)}
              <div className="text-slate-700">{entry.text}</div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                {entry.who} · {formatDistanceToNow(parseISO(entry.at), { addSuffix: true })}
              </div>
            </div>
          ))}
        </div>
      )}
      {canSeeFullLog && (
        <Link to="/admin" className="inline-block mt-3 text-xs font-medium text-[#3b4a35] hover:underline">
          View full Audit Log →
        </Link>
      )}
    </Card>
  )
}
