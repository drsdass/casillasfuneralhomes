/** Plain-words wording for the change history: used by the activity panels and the pop-up alerts. */
export const TABLES: Record<string, string> = {
  cases: 'Case', case_contacts: 'Contact', case_documents: 'Document', case_notes: 'Note', case_quotes: 'Quote',
  case_statements: 'Statement form', case_tasks: 'Task', calendar_events: 'Visitation / service', contracts: 'Contract',
  contract_line_items: 'Contract item', custody_log: 'Custody move', families: 'Family', gpl_items: 'Price list item',
  obituaries: 'Obituary', payments: 'Payment', quick_quotes: 'Quick quote', service_orders: 'Order',
  staff_members: 'Staff member', task_templates: 'Task template', vendors: 'Vendor',
}
export const VERB = { insert: 'Added', update: 'Changed', delete: 'Deleted' } as const

export const nice = (k: string) => k.split('.').map((p) => p.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2')).join(' › ').replace(/^./, (c) => c.toUpperCase())
export function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return '(blank)'
  if (typeof v === 'boolean') return v ? 'Yes' : 'No'
  if (typeof v === 'object') return JSON.stringify(v)
  const s = String(v)
  return /^\d{4}-\d\d-\d\dT/.test(s) ? new Date(s).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : s
}

export interface FeedEntry {
  id: string; at: string; table: string; action: 'insert' | 'update' | 'delete'; caseId: string
  caseName: string; caseNumber: string; who: string; whoId?: string; label: string
  changes: Record<string, { old: unknown; new: unknown } | number>
}

const HIDDEN = new Set(['id', 'case_id', 'contract_id', 'uploaded_by', 'uploaded_at', 'storage_path', 'org_id', 'location_id', 'created_at', 'moved_by', 'recorded_by', 'ordered_by', 'author_id'])

/** "Changed Visitation / service "X — Visitation": Place confirmed: No → Yes" — the one-line version of an entry. */
export function describe(e: FeedEntry): string {
  const type = TABLES[e.table] ?? e.table
  const what = e.label ? `${type} “${e.label}”` : type
  if (e.action !== 'update') return `${VERB[e.action]} ${what}`
  const fields = Object.entries(e.changes).filter(([k]) => k !== '_more' && !HIDDEN.has(k)) as [string, { old: unknown; new: unknown }][]
  if (e.table === 'case_notes' && fields.some(([k]) => k === 'is_special_request')) return `Marked a note as a special request`
  const bits = fields.slice(0, 2).map(([k, v]) => `${nice(k)}: ${show(v.old)} → ${show(v.new)}`)
  const more = fields.length - bits.length
  return `Changed ${what}${bits.length ? ' — ' + bits.join('; ') : ''}${more > 0 ? ` (+${more} more)` : ''}`
}
