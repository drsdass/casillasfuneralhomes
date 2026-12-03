import { BOARD_DISP_OPTIONS } from '@/lib/boardDisp'
import { DateTime24, Time24 } from '../../components/ui/DateTime24'
import { CaseEventsPanel } from '../../components/cases/CaseEventsPanel'
import { useState, useEffect, type FormEvent } from 'react'
import { useNavigate, useParams, useLocation, Link } from 'react-router-dom'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useSession } from '@/context/SessionContext'
import { LocationPicker, useDefaultLocation } from '@/components/ui/LocationPicker'
import { api } from '@/lib/api'
import { quickQuotes } from '@/lib/quickQuotes'
import { quotes as caseQuotes } from '@/lib/quotes'
import { applyQuoteToCase } from '@/lib/quoteToCase'
import { getErrorMessage } from '@/lib/errors'
import { Card, SectionHeading } from '@/components/ui/Primitives'
import { ArrowLeft, Sparkles } from 'lucide-react'
import { DuplicateWarning, useDuplicates } from '@/components/cases/DuplicateWarning'
import { findVenueConflicts } from '@/lib/venue'
import { format, parseISO } from 'date-fns'
import type { CaseType, DispositionType, CaseStatus, ExtractedCaseData } from '@/types'

const typeOptions: { value: CaseType; label: string }[] = [
  { value: 'at_need', label: 'At Need' },
  { value: 'pre_need', label: 'Pre Need' },
  { value: 'transfer_only', label: 'Transfer Only' },
]
const dispositionOptions: { value: DispositionType; label: string }[] = [
  { value: 'undetermined', label: 'Undetermined' },
  { value: 'burial', label: 'Burial' },
  { value: 'cremation', label: 'Cremation' },
  { value: 'entombment', label: 'Entombment' },
  { value: 'donation', label: 'Donation' },
]
const statusOptions: { value: CaseStatus; label: string }[] = [
  { value: 'first_call', label: 'First Call' },
  { value: 'arrangement_pending', label: 'Arrangement Pending' },
  { value: 'arrangement_scheduled', label: 'Arrangement Scheduled' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'service_scheduled', label: 'Service Scheduled' },
  { value: 'completed', label: 'Completed' },
  { value: 'on_hold', label: 'On Hold' },
]

const inputClass = 'w-full border border-slate-200 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#b3925a]'
const labelClass = 'block text-xs font-medium text-slate-600 mb-1'

/** "2026-07-20T14:00:00.000Z" <-> "2026-07-20T14:00" for <input type="datetime-local"> */
function isoToLocalInput(iso: string | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
function localInputToIso(local: string): string | undefined {
  if (!local) return undefined
  return new Date(local).toISOString()
}

export default function CaseForm() {
  const { caseId } = useParams<{ caseId: string }>()
  const isEdit = !!caseId
  const navigate = useNavigate()
  const location = useLocation()
  const { activeLocationId, currentUser } = useSession()
  const queryClient = useQueryClient()
  const preNeedStart = !isEdit && new URLSearchParams(location.search).get('type') === 'pre_need'
  // A quote is a pre-need plan started before anyone has passed — the patient's name may not be known yet.
  const quoteStart = !isEdit && new URLSearchParams(location.search).get('quote') === '1'
  const extracted = (location.state as { extracted?: ExtractedCaseData } | null)?.extracted

  const { data: existing } = useQuery({
    queryKey: ['case', caseId],
    queryFn: () => api.getCase(caseId!),
    enabled: isEdit,
  })
  const { data: linkedFamily } = useQuery({
    queryKey: ['family', existing?.familyId],
    queryFn: () => api.getFamily(existing!.familyId!),
    enabled: !!existing?.familyId,
  })

  // "Make this a case" from a Quick Quote: start from its location and contact, and carry its prices over as the case's first quote.
  const fromQuoteId = !isEdit ? new URLSearchParams(location.search).get('fromQuote') : null
  const { data: fromQuote } = useQuery({ queryKey: ['quick-quote', fromQuoteId], queryFn: () => quickQuotes.get(fromQuoteId!), enabled: !!fromQuoteId })

  const defaultLoc = useDefaultLocation()
  const [chosenLocationId, setChosenLocationId] = useState(existing?.locationId ?? '')
  const locId = chosenLocationId || defaultLoc
  const [caseNumber, setCaseNumber] = useState(existing?.caseNumber ?? '')
  const [firstName, setFirstName] = useState(existing?.decedent.firstName ?? extracted?.decedentFirstName ?? '')
  const [middleName, setMiddleName] = useState(existing?.decedent.middleName ?? '')
  const [lastName, setLastName] = useState(existing?.decedent.lastName ?? extracted?.decedentLastName ?? '')
  const [dateOfDeath, setDateOfDeath] = useState(existing?.decedent.dateOfDeath ?? extracted?.dateOfDeath ?? '')
  const [placeOfDeath, setPlaceOfDeath] = useState(existing?.decedent.placeOfDeath ?? extracted?.placeOfDeath ?? '')
  const [type, setType] = useState<CaseType>(existing?.type ?? (preNeedStart ? 'pre_need' : extracted?.type) ?? 'at_need')
  const [status, setStatus] = useState<CaseStatus>(existing?.status ?? (preNeedStart ? 'arrangement_pending' : 'first_call'))
  const [disposition, setDisposition] = useState<DispositionType>(existing?.disposition ?? extracted?.disposition ?? 'undetermined')
  const [boardDisp, setBoardDisp] = useState<string>(existing?.boardDisp ?? '')
  const [familyId, setFamilyId] = useState<string | undefined>(existing?.familyId)
  const [familySearch, setFamilySearch] = useState('')
  const [familySearchResults, setFamilySearchResults] = useState<Awaited<ReturnType<typeof api.searchFamilies>>>([])
  const [selectedFamilyName, setSelectedFamilyName] = useState<string | null>(null)
  const [visitationDate, setVisitationDate] = useState(isoToLocalInput(existing?.visitationDate))
  const [visitationLocation, setVisitationLocation] = useState(existing?.visitationLocation ?? '')
  const [visitationEndTime, setVisitationEndTime] = useState(isoToLocalInput(existing?.visitationEnd).slice(11, 16))
  // All-night visitation: the end time is on the day after the start.
  const [visitationOvernight, setVisitationOvernight] = useState(() => { const s = isoToLocalInput(existing?.visitationDate).slice(0, 10), e = isoToLocalInput(existing?.visitationEnd).slice(0, 10); return !!s && !!e && e > s })
  const [serviceDate, setServiceDate] = useState(isoToLocalInput(existing?.serviceDate))
  const [serviceLocation, setServiceLocation] = useState(existing?.serviceLocation ?? '')
  const [contactName, setContactName] = useState(existing?.contacts[0]?.name ?? extracted?.contactName ?? '')
  const [contactRelationship, setContactRelationship] = useState(existing?.contacts[0]?.relationship ?? extracted?.contactRelationship ?? '')
  const [contactPhone, setContactPhone] = useState(existing?.contacts[0]?.phone ?? extracted?.contactPhone ?? '')
  const [contactEmail, setContactEmail] = useState(existing?.contacts[0]?.email ?? extracted?.contactEmail ?? '')

  useEffect(() => {
    if (linkedFamily) { setFamilyId(linkedFamily.id); setSelectedFamilyName(linkedFamily.name) }
  }, [linkedFamily])

  useEffect(() => {
    if (!familySearch.trim() || selectedFamilyName) { setFamilySearchResults([]); return }
    const t = setTimeout(() => {
      api.searchFamilies(familySearch).then(setFamilySearchResults)
    }, 250)
    return () => clearTimeout(t)
  }, [familySearch, selectedFamilyName])

  useEffect(() => {
    if (!fromQuote) return
    setChosenLocationId((v) => v || fromQuote.locationId)
    setContactName((v) => v || fromQuote.forName)
    setContactPhone((v) => v || fromQuote.contactPhone || '')
    setContactEmail((v) => v || fromQuote.contactEmail || '')
  }, [fromQuote])

  useEffect(() => {
    if (!existing) return
    setCaseNumber(existing.caseNumber)
    setChosenLocationId(existing.locationId)
    setFirstName(existing.decedent.firstName)
    setMiddleName(existing.decedent.middleName ?? '')
    setLastName(existing.decedent.lastName)
    setDateOfDeath(existing.decedent.dateOfDeath ?? '')
    setPlaceOfDeath(existing.decedent.placeOfDeath ?? '')
    setType(existing.type)
    setStatus(existing.status)
    setDisposition(existing.disposition)
    setBoardDisp(existing.boardDisp ?? '')
    setVisitationDate(isoToLocalInput(existing.visitationDate))
    setVisitationLocation(existing.visitationLocation ?? '')
    setVisitationEndTime(isoToLocalInput(existing.visitationEnd).slice(11, 16))
    { const s = isoToLocalInput(existing.visitationDate).slice(0, 10), e = isoToLocalInput(existing.visitationEnd).slice(0, 10); setVisitationOvernight(!!s && !!e && e > s) }
    setServiceDate(isoToLocalInput(existing.serviceDate))
    setServiceLocation(existing.serviceLocation ?? '')
    setContactName(existing.contacts[0]?.name ?? '')
    setContactRelationship(existing.contacts[0]?.relationship ?? '')
    setContactPhone(existing.contacts[0]?.phone ?? '')
    setContactEmail(existing.contacts[0]?.email ?? '')
  }, [existing])

  // The end time is a time on the same day as the visitation start.
  const nextDay = (ymd: string) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10) }
  // All-night with no end time typed: ends the next morning at 8:00 AM (never the 2-hour default).
  const effEndTime = visitationEndTime || (visitationOvernight ? '08:00' : '')
  const visitationEndIso = visitationDate && effEndTime ? localInputToIso(`${visitationOvernight ? nextDay(visitationDate.slice(0, 10)) : visitationDate.slice(0, 10)}T${effEndTime}`) : undefined

  const visChanged = !!existing && (visitationDate !== isoToLocalInput(existing.visitationDate) || visitationLocation !== (existing.visitationLocation ?? '') || effEndTime !== isoToLocalInput(existing.visitationEnd).slice(11, 16))
  const svcChanged = !!existing && (serviceDate !== isoToLocalInput(existing.serviceDate) || serviceLocation !== (existing.serviceLocation ?? ''))

  const saveMutation = useMutation({
    mutationFn: async () => {
      if (quoteStart && !firstName.trim() && !lastName.trim() && !contactName.trim()) throw new Error('Enter the name of the person asking for the quote (or the patient\'s name).')
      if (visitationEndIso && visitationDate && new Date(visitationEndIso) <= new Date(localInputToIso(visitationDate)!)) throw new Error('The visitation end time has to be after its start time. For an all-night visitation that ends the next day, tick "All-night visitation".')
      const colorPalette = ['#3d5a80', '#6b7c8f', '#6b88ad', '#8a97a6', '#2f5d7c']
      const contacts = contactName
        ? [{ id: existing?.contacts[0]?.id ?? `c-${Date.now()}`, name: contactName, relationship: contactRelationship, phone: contactPhone, email: contactEmail, isPrimary: true, isAuthorizingAgent: true }]
        : (existing?.contacts ?? [])

      if (isEdit && caseId) {
        return api.updateCase(caseId, {
          caseNumber: caseNumber.trim() || existing?.caseNumber,
          type, status, disposition, boardDisp, locationId: locId,
          decedent: { ...existing?.decedent, firstName, middleName: middleName || undefined, lastName, dateOfDeath: dateOfDeath || undefined, placeOfDeath: placeOfDeath || undefined },
          contacts,
          familyId,
          // Only send the visitation / service boxes if they were changed here; otherwise saving this page must not touch the dates and Calendar events set elsewhere.
          ...(visChanged ? { visitationDate: localInputToIso(visitationDate), visitationEnd: visitationEndIso, visitationLocation: visitationLocation || undefined } : {}),
          ...(svcChanged ? { serviceDate: localInputToIso(serviceDate), serviceLocation: serviceLocation || undefined } : {}),
        }, currentUser!)
      }
      return api.createCase({
        orgId: currentUser!.orgId,
        locationId: locId,
        caseNumber: `NEW-${Date.now().toString().slice(-6)}`,
        type, status, disposition, boardDisp: boardDisp || undefined,
        decedent: { firstName: firstName.trim() || (quoteStart ? 'Quote' : firstName), middleName: middleName || undefined, lastName: lastName.trim() || (quoteStart ? (contactName.trim() || 'Family') : lastName), dateOfDeath: dateOfDeath || undefined, placeOfDeath: placeOfDeath || undefined },
        contacts,
        familyId,
        visitationDate: localInputToIso(visitationDate),
        visitationEnd: visitationEndIso,
        visitationLocation: visitationLocation || undefined,
        serviceDate: localInputToIso(serviceDate),
        serviceLocation: serviceLocation || undefined,
        custodyStage: 'scene_first_call',
        color: colorPalette[Math.floor(Math.random() * colorPalette.length)],
      }, currentUser!)
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['cases'] })
      if (result && fromQuote && !isEdit && !fromQuote.convertedCaseId) {
        caseQuotes.create(result.id, { name: fromQuote.name || fromQuote.label, packages: fromQuote.packages, lines: fromQuote.lines, tax: fromQuote.tax, credit: fromQuote.credit, validUntil: fromQuote.validUntil, note: fromQuote.note, forms: fromQuote.forms, taxRate: fromQuote.taxRate }, currentUser!)
          .then(() => applyQuoteToCase(result.id, result.locationId, fromQuote, currentUser!).catch(() => {}))
          .then(() => quickQuotes.update(fromQuote.id, { convertedCaseId: result.id }))
          .then(() => { queryClient.invalidateQueries({ queryKey: ['quick-quotes'] }); queryClient.invalidateQueries({ queryKey: ['case-quotes', result.id] }); queryClient.invalidateQueries({ queryKey: ['case-statements', result.id] }); queryClient.invalidateQueries({ queryKey: ['contracts'] }) })
          .catch(() => {})
      }
      if (result) navigate(new URLSearchParams(location.search).get('flow') ? `/cases/${result.id}/guide` : `/cases/${result.id}`)
    },
  })

  const { data: allEvents = [] } = useQuery({ queryKey: ['events', 'venue-check'], queryFn: () => api.getCalendarEvents() })
  const [venueAck, setVenueAck] = useState(false)
  const visIso = localInputToIso(visitationDate)
  const svcIso = localInputToIso(serviceDate)
  const visEnd = visitationEndIso && visIso && visitationEndIso > visIso ? visitationEndIso : visIso ? new Date(new Date(visIso).getTime() + 2 * 3600e3).toISOString() : undefined
  const svcEnd = svcIso ? new Date(new Date(svcIso).getTime() + 3600e3).toISOString() : undefined
  const venueLoc = chosenLocationId || existing?.locationId
  const venueClashes = [
    ...findVenueConflicts(allEvents, { start: visIso, end: visEnd, venue: visitationLocation, locationId: venueLoc, caseId }).map((c) => ({ what: 'Visitation', ...c })),
    ...findVenueConflicts(allEvents, { start: svcIso, end: svcEnd, venue: serviceLocation, locationId: venueLoc, caseId }).map((c) => ({ what: 'Service', ...c })),
  ]
  const dupes = useDuplicates({ id: caseId, firstName, lastName, phone: contactPhone })
  const [dupAck, setDupAck] = useState(false)
  function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!currentUser) return
    if (venueClashes.length && !venueAck) return
    if (!isEdit && dupes.length && !dupAck) { window.scrollTo({ top: 0, behavior: 'smooth' }); return }
    saveMutation.mutate()
  }

  return (
    <div>
      <Link to={isEdit ? `/cases/${caseId}` : '/cases'} className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800 mb-4">
        <ArrowLeft size={15} /> {isEdit ? 'Back to case' : 'Back to cases'}
      </Link>

      <SectionHeading title={isEdit ? 'Edit Case' : quoteStart ? 'New Quote' : type === 'pre_need' ? 'New Pre-Need Plan' : 'New Case'} subtitle={isEdit ? existing?.caseNumber : quoteStart ? 'A family wants prices before a first call. Nothing is sent to the Chain of Custody, TV board or Driver screens. When the time comes, tap "Passed away — start First Call" on the quote and everything chosen stays on the file.' : type === 'pre_need' ? 'Planning ahead — the person has not passed away. There is no first call or pickup until they do.' : 'Enter decedent and case details'} />

      {extracted && (
        <Card className="max-w-2xl p-4 mb-5 border-[#b3925a]/40 bg-[#b3925a]/5">
          <div className="flex items-start gap-2">
            <Sparkles size={16} className="text-[#b3925a] shrink-0 mt-0.5" />
            <div>
              <div className="text-sm font-medium text-slate-800">
                Pre-filled from an uploaded document — {extracted.confidence} confidence
              </div>
              <div className="text-xs text-slate-500 mt-0.5">Double-check every field below before saving.</div>
              {extracted.notes && (
                <div className="text-xs text-amber-700 bg-amber-50 border border-amber-100 rounded-md px-2.5 py-1.5 mt-2">
                  {extracted.notes}
                </div>
              )}
            </div>
          </div>
        </Card>
      )}

      <form onSubmit={handleSubmit} className="max-w-2xl">
        <Card className="p-5 mb-5">
          <h3 className="text-sm font-medium text-slate-800 mb-3">{quoteStart ? 'Patient (leave blank if the family has not said yet)' : 'Decedent'}</h3>
          <div className="grid grid-cols-3 gap-4 mb-4">
            <div>
              <label className={labelClass}>First Name</label>
              <input required={!quoteStart} value={firstName} onChange={(e) => setFirstName(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Middle Name</label>
              <input value={middleName} onChange={(e) => setMiddleName(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Last Name</label>
              <input required={!quoteStart} value={lastName} onChange={(e) => setLastName(e.target.value)} className={inputClass} />
            </div>
          </div>
          {!isEdit && <DuplicateWarning hits={dupes} ack={dupAck} onAck={setDupAck} />}
          {type !== 'pre_need' && <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelClass}>Date of Death</label>
              <input type="date" value={dateOfDeath} onChange={(e) => setDateOfDeath(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Place of Death</label>
              <input value={placeOfDeath} onChange={(e) => setPlaceOfDeath(e.target.value)} className={inputClass} />
            </div>
          </div>}
        </Card>

        <Card className="p-5 mb-5">
          <h3 className="text-sm font-medium text-slate-800 mb-3">Case Details</h3>
          <div className="mb-4"><LocationPicker value={locId} onChange={setChosenLocationId} /></div>
          <div className="mb-4">
            <label className={labelClass}>Case Number</label>
            <input value={caseNumber} onChange={(e) => setCaseNumber(e.target.value)} className={inputClass + ' max-w-xs'} />
            <p className="text-xs text-slate-400 mt-1">Editable — some cases use the coroner's case number instead of the default one.</p>
          </div>
          <div className="grid grid-cols-3 gap-4">
            <div>
              <label className={labelClass}>Type</label>
              <select value={type} onChange={(e) => setType(e.target.value as CaseType)} className={inputClass}>
                {typeOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div>
              <label className={labelClass}>Status</label>
              <select value={status} onChange={(e) => setStatus(e.target.value as CaseStatus)} className={inputClass}>
                {statusOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div>
              <label className={labelClass}>Disposition</label>
              <select value={disposition} onChange={(e) => setDisposition(e.target.value as DispositionType)} className={inputClass}>
                {dispositionOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div>
              <label className={labelClass}>DISP (shown on the TV Board)</label>
              <select value={boardDisp} onChange={(e) => setBoardDisp(e.target.value)} className={inputClass}>
                <option value="">— not set —</option>
                {BOARD_DISP_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </div>
          </div>
        </Card>

        <Card className="p-5 mb-5">
          <h3 className="text-sm font-medium text-slate-800 mb-1">Family</h3>
          <p className="text-xs text-slate-400 mb-3">
            Link this case to a family so their full history — past cases, notes, preferences — stays together over the years.
          </p>
          {familyId && selectedFamilyName ? (
            <div className="flex items-center justify-between bg-slate-50 border border-slate-100 rounded-md px-3 py-2">
              <span className="text-sm text-slate-700">{selectedFamilyName}</span>
              <button
                type="button"
                onClick={() => { setFamilyId(undefined); setSelectedFamilyName(null); setFamilySearch('') }}
                className="text-xs text-slate-400 hover:text-slate-600"
              >
                Change
              </button>
            </div>
          ) : (
            <div className="relative">
              <input
                value={familySearch}
                onChange={(e) => setFamilySearch(e.target.value)}
                placeholder="Search by family name or phone…"
                className={inputClass}
              />
              {familySearchResults.length > 0 && (
                <div className="absolute left-0 right-0 mt-1 bg-white border border-slate-200 rounded-md shadow-lg z-10 overflow-hidden">
                  {familySearchResults.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => { setFamilyId(f.id); setSelectedFamilyName(f.name); setFamilySearchResults([]) }}
                      className="w-full text-left px-3 py-2 text-sm hover:bg-slate-50"
                    >
                      {f.name} {f.primaryContactPhone && <span className="text-slate-400">— {f.primaryContactPhone}</span>}
                    </button>
                  ))}
                </div>
              )}
              {familySearch.trim() && familySearchResults.length === 0 && (
                <button
                  type="button"
                  onClick={async () => {
                    const created = await api.createFamily({ orgId: currentUser!.orgId, name: familySearch.trim() }, currentUser!)
                    setFamilyId(created.id)
                    setSelectedFamilyName(created.name)
                  }}
                  className="mt-1.5 text-xs font-medium text-[#3b4a35] hover:underline"
                >
                  + Create new family "{familySearch.trim()}"
                </button>
              )}
            </div>
          )}
        </Card>

        <Card className="p-5 mb-5">
          <h3 className="text-sm font-medium text-slate-800 mb-1">Visitation &amp; Service</h3>
          {isEdit && existing && currentUser && <CaseEventsPanel caseObj={existing} canEdit currentUser={currentUser} />}
          <p className="text-xs text-slate-400 mb-3">{isEdit ? 'The list above is every visitation and service on the Calendar — add, change or remove them there. The boxes below are only the main visitation and service; leave them alone unless you are changing those.' : 'Setting a date here automatically adds (or updates) it on the Calendar — no separate step needed.'}</p>
          <div className="grid grid-cols-2 gap-4 mb-4">
            <div>
              <label className={labelClass}>Visitation Date &amp; Start Time (24-hour)</label>
              <DateTime24 label="Visitation start" value={visitationDate} onChange={setVisitationDate} inputClass={inputClass} />
              <div className="flex items-center gap-2 mt-2">
                <span className="text-xs font-medium text-slate-600">Visitation ends (24-hour)</span>
                <Time24 label="Visitation end" value={visitationEndTime} onChange={setVisitationEndTime} />
              </div>
              <label className="mt-2 flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input type="checkbox" checked={visitationOvernight} onChange={(e) => { setVisitationOvernight(e.target.checked); if (e.target.checked && !visitationEndTime) setVisitationEndTime('08:00') }} className="h-4 w-4 rounded border-slate-300" />
                All-night visitation — ends the next day{visitationOvernight && visitationDate && effEndTime ? ` (${new Date(nextDay(visitationDate.slice(0, 10)) + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })}, ${effEndTime})` : ''}
              </label>
            </div>
            <div>
              <label className={labelClass}>Visitation Location</label>
              <input value={visitationLocation} onChange={(e) => setVisitationLocation(e.target.value)} className={inputClass} placeholder="Main Chapel, etc." />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelClass}>Service Date &amp; Time (24-hour)</label>
              <DateTime24 label="Service" value={serviceDate} onChange={setServiceDate} inputClass={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Service Location</label>
              <input value={serviceLocation} onChange={(e) => setServiceLocation(e.target.value)} className={inputClass} placeholder="Main Chapel, cemetery, etc." />
            </div>
          </div>
          {venueClashes.length > 0 && (
            <div className="mt-4 rounded-md border-2 border-amber-300 bg-amber-50 p-3 text-sm">
              <div className="font-semibold text-amber-900">That place is already booked at this time</div>
              <ul className="mt-1 list-disc ml-5 text-amber-950">
                {venueClashes.map((c, i) => (
                  <li key={i}>{c.what}: “{c.event.title}” {format(parseISO(c.event.start), 'MMM d, HH:mm')}–{format(parseISO(c.event.end), 'HH:mm')}{c.event.location ? ` at ${c.event.location}` : ''}</li>
                ))}
              </ul>
              <label className="mt-2 flex items-center gap-2 text-amber-950"><input type="checkbox" checked={venueAck} onChange={(e) => setVenueAck(e.target.checked)} /> Book it anyway (a different room, or the family agreed)</label>
            </div>
          )}
        </Card>

        <Card className="p-5 mb-5">
          <h3 className="text-sm font-medium text-slate-800 mb-3">Primary Contact</h3>
          <div className="grid grid-cols-2 gap-4 mb-4">
            <div>
              <label className={labelClass}>Name</label>
              <input value={contactName} onChange={(e) => setContactName(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Relationship</label>
              <input value={contactRelationship} onChange={(e) => setContactRelationship(e.target.value)} className={inputClass} placeholder="Daughter, Spouse, etc." />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className={labelClass}>Phone</label>
              <input value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label className={labelClass}>Email</label>
              <input
                type="email"
                value={contactEmail}
                onChange={(e) => setContactEmail(e.target.value)}
                className={inputClass}
                placeholder="Required to send documents for signature"
              />
            </div>
          </div>
        </Card>

        {saveMutation.isError && (
          <div className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-md px-3 py-2 mb-3">
            Couldn't save this case: {getErrorMessage(saveMutation.error)}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <Link to={isEdit ? `/cases/${caseId}` : '/cases'} className="text-sm font-medium text-slate-600 border border-slate-200 rounded-md px-4 py-2 hover:bg-slate-50">
            Cancel
          </Link>
          <button
            type="submit"
            disabled={saveMutation.isPending || !locId || (!isEdit && dupes.length > 0 && !dupAck) || (venueClashes.length > 0 && !venueAck)}
            title={locId ? undefined : 'Please choose a location first'}
            className="text-sm font-medium bg-[#3b4a35] text-white rounded-md px-4 py-2 hover:bg-[#4d5f45] transition disabled:opacity-60"
          >
            {saveMutation.isPending ? 'Saving…' : isEdit ? 'Save Changes' : 'Create Case'}
          </button>
        </div>
      </form>
    </div>
  )
}
