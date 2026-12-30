import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Mail, Share2 } from 'lucide-react'
import { api } from '@/lib/api'
import { useSession } from '@/context/SessionContext'
import { FirstCallShareSheet } from '@/components/cases/FirstCallShareSheet'

/**
 * "Send First Call" — makes the finished First Call into a one-page PDF that looks like the screen it was filled in on, then either
 * emails it from the funeral home's mailbox to any address typed in, or opens the device's share menu (text, WhatsApp, etc.).
 */
export function ShareFirstCall({ caseId, className = '' }: { caseId: string; className?: string }) {
  const { currentUser } = useSession()
  const { data: c } = useQuery({ queryKey: ['case', caseId], queryFn: () => api.getCase(caseId), staleTime: 0 })
  const ref = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState<'' | 'share' | 'email'>('')
  const [msg, setMsg] = useState('')
  const [ok, setOk] = useState(false)
  const [ssn, setSsn] = useState('')
  const [width, setWidth] = useState(816)
  const [to, setTo] = useState('')
  const [phone, setPhone] = useState('')

  const nameOf = () => [c?.decedent?.lastName, c?.decedent?.firstName].filter(Boolean).join(', ') || 'case'

  /** Draws the sheet (with the SS# read through the audited function) and photographs it into a PDF. */
  const makePdf = async (): Promise<Blob> => {
    let s = ''
    try { s = (await api.getDecedentSsn(caseId)) ?? '' } catch { /* leave it blank */ }
    setSsn(s); setWidth(816)
    await new Promise((r) => setTimeout(r, 600))
    // The PDF page is letter-shaped. If the sheet is taller than that, draw it wider so it all fits on one page.
    const sheet = ref.current?.querySelector<HTMLElement>('[data-fc-sheet]')
    if (sheet && sheet.offsetHeight > 816 * (11 / 8.5) - 6) {
      setWidth(Math.min(1400, Math.ceil((sheet.offsetHeight + 6) * (8.5 / 11)) + 8))
      await new Promise((r) => setTimeout(r, 600))
    }
    const { pdfFromElement } = await import('@/lib/pdfGenerator')
    return pdfFromElement(ref.current!, { small: true })
  }

  const run = async (kind: 'share' | 'email') => {
    if (!c || !ref.current) return
    setBusy(kind); setMsg(''); setOk(false)
    try {
      const blob = await makePdf()
      const name = `First Call - ${nameOf()}.pdf`
      if (kind === 'email') {
        const base64: string = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] ?? ''); r.onerror = rej; r.readAsDataURL(blob) })
        const who = `${c.decedent.firstName} ${c.decedent.lastName}`.trim()
        await api.sendEmail({
          to: to.trim(), subject: `First Call - ${who}`, caseId,
          body: `First Call sheet for ${who} is attached.\n\nCasillas Funeral Home`,
          attachments: [{ name, contentType: 'application/pdf', base64 }],
        }, currentUser!)
        let text = ''
        const digits = phone.replace(/\D/g, '')
        if (digits.length >= 10) {
          const toPhone = digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits[0] === '1' ? `+${digits}` : `+${digits}`
          try {
            await api.sendFamilyPortalText(toPhone, `A new First Call has been emailed to you at ${to.trim()}. - Casillas Funeral Home`)
            text = ` and a text was sent to ${phone.trim()}`
          } catch (e) { text = `, but the text did not go through (${(e as Error).message})` }
        }
        setOk(true); setMsg(`Emailed to ${to.trim()}${text}.`); return
      }
      const file = new File([blob], name, { type: 'application/pdf' })
      const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
      if (nav.share && nav.canShare?.({ files: [file] })) {
        try { await nav.share({ files: [file], title: name }); return } catch (e) { if ((e as Error).name === 'AbortError') return }
      }
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url; a.download = name; a.click()
      setTimeout(() => URL.revokeObjectURL(url), 10000)
      setMsg('This device has no share menu, so the PDF was saved. Attach it to a text or email.')
    } catch (e) {
      setMsg(`Could not ${kind === 'email' ? 'send' : 'make'} it: ${(e as Error).message}`)
    } finally { setBusy('') }
  }

  const validTo = /^\S+@\S+\.\S+$/.test(to.trim())
  return (
    <div className={`rounded-md border border-slate-200 p-3 ${className}`}>
      <div className="mb-2 text-xs font-semibold text-slate-600">Send this First Call (one-page PDF)</div>
      <div className="flex gap-2">
        <input value={to} onChange={(e) => setTo(e.target.value)} type="email" inputMode="email" autoComplete="off" placeholder="Email address to send it to"
          className="min-w-0 flex-1 rounded-md border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#b3925a]" />
        <button type="button" onClick={() => run('email')} disabled={!c || !validTo || !!busy}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-[#3b4a35] px-3.5 py-2 text-sm font-medium text-white hover:bg-[#4d5f45] disabled:opacity-50">
          <Mail size={14} /> {busy === 'email' ? 'Sending…' : 'Email it'}
        </button>
      </div>
      <input value={phone} onChange={(e) => setPhone(e.target.value)} type="tel" inputMode="tel" autoComplete="off" placeholder="Phone to text a heads-up to (optional)"
        className="mt-2 w-full rounded-md border border-slate-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#b3925a]" />
      <p className="mt-1 text-[11px] text-slate-400">They get the PDF by email, and a text saying “A new First Call has been emailed to you at …”.</p>
      <button type="button" onClick={() => run('share')} disabled={!c || !!busy}
        className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-[#3b4a35] bg-white px-3.5 py-2 text-sm font-semibold text-[#3b4a35] hover:bg-slate-50 disabled:opacity-60">
        <Share2 size={14} /> {busy === 'share' ? 'Making the PDF…' : 'Text it / share from this device'}
      </button>
      {msg && <p className={`mt-1.5 text-xs ${ok ? 'text-emerald-700' : 'text-slate-500'}`}>{msg}</p>}
      {c && <div ref={ref} aria-hidden style={{ position: 'fixed', left: -20000, top: 0, background: '#fff' }}><FirstCallShareSheet c={c} ssn={ssn} width={width} /></div>}
    </div>
  )
}
