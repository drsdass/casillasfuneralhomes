import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Share2 } from 'lucide-react'
import { api } from '@/lib/api'
import { FirstCallShareSheet } from '@/components/cases/FirstCallShareSheet'

/**
 * "Send First Call" — turns the finished First Call sheet into a PDF that looks exactly like the printed sheet, then opens the phone's
 * (or computer's) share menu so it can go out by text, email or any app to a driver or a transport company.
 * Where the device has no share menu the PDF is downloaded instead, ready to attach.
 */
export function ShareFirstCall({ caseId, className = '' }: { caseId: string; className?: string }) {
  const { data: c } = useQuery({ queryKey: ['case', caseId], queryFn: () => api.getCase(caseId), staleTime: 0 })
  const ref = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [ssn, setSsn] = useState('')

  const go = async () => {
    if (!c || !ref.current) return
    setBusy(true); setMsg('')
    try {
      // The social security number is read only now, through the audited function, and only sits on this one PDF.
      let s = ''
      try { s = (await api.getDecedentSsn(caseId)) ?? '' } catch { /* leave it blank */ }
      setSsn(s)
      await new Promise((r) => setTimeout(r, 600)) // let the sheet finish drawing
      const { pdfFromElement } = await import('@/lib/pdfGenerator')
      const blob = await pdfFromElement(ref.current, { small: true })
      const name = `First Call - ${[c.decedent?.lastName, c.decedent?.firstName].filter(Boolean).join(', ') || 'case'}.pdf`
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
      setMsg(`Could not make the PDF: ${(e as Error).message}`)
    } finally { setBusy(false) }
  }

  return (
    <div className={className}>
      <button type="button" onClick={go} disabled={!c || busy}
        className="inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-[#3b4a35] bg-white px-3.5 py-2.5 text-sm font-semibold text-[#3b4a35] hover:bg-slate-50 disabled:opacity-60">
        <Share2 size={15} /> {busy ? 'Making the PDF…' : 'Send First Call (text / email)'}
      </button>
      {msg && <p className="mt-1.5 text-xs text-slate-500">{msg}</p>}
      {c && <div ref={ref} aria-hidden style={{ position: 'fixed', left: -10000, top: 0, width: 816, background: '#fff' }}><FirstCallShareSheet c={c} ssn={ssn} /></div>}
    </div>
  )
}
