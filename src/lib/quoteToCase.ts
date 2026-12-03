import { api } from './api'
import type { QuickQuote } from './quickQuotes'
import type { CaseQuote } from './quotes'
import type { StaffMember } from '@/types'

type Src = Pick<QuickQuote | CaseQuote, 'packages' | 'lines' | 'tax' | 'credit' | 'forms'> & { taxRate?: number }

/**
 * Puts a quote into the case's real order: the quote's filled-in forms become the case's statement tabs (editable there),
 * the chosen packages are ticked, and the invoice lines/tax/credit are written so Orders and the TV board casket follow.
 */
export async function applyQuoteToCase(caseId: string, locationId: string, q: Src, by: StaffMember): Promise<void> {
  const forms = q.forms ?? {}
  const names = (q.packages ?? []).filter((n) => forms[n])
  for (const n of names) await api.saveCaseStatement(caseId, n, forms[n] as Record<string, string | number>, by)
  if (names.length === 0) return // an older quote with no forms can't be rebuilt as editable tabs
  await api.saveCaseStatement(caseId, '_invoice', { sources: names.join('|'), ...(q.taxRate !== undefined ? { taxRate: q.taxRate } : {}) }, by)
  await api.saveCaseStatement(caseId, '_chosen', { name: names[0] }, by)
  await api.syncStatementInvoice({
    caseId, locationId, sheetName: names.map((n) => n.trim()).join(' + '),
    lines: q.lines.map((l) => ({ name: (l.name || 'Other charge') + (names.length > 1 && l.pkg ? ` (${l.pkg.trim()})` : ''), amount: l.amount })), tax: q.tax, credit: q.credit,
  }, by)
}
