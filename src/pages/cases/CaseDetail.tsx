import { SignaturesCard } from '@/components/signatures/SignaturesCard'
import { SignDialog } from '@/components/signatures/SignDialog'
import { deriveServicePatch, deriveVitalEvents } from '@/lib/vitalToCase'
import { CustodyTimeline } from '@/components/cases/CustodyTimeline'
import { CaseEventsPanel } from '@/components/cases/CaseEventsPanel'
import { BOARD_DISP_OPTIONS, BOARD_EXTRA_OPTIONS } from '@/lib/boardDisp'
import { useParams, Link, useSearchParams, useNavigate } from 'react-router-dom'
import { DictateButton } from '@/components/ui/DictateButton'
import { appendChunk } from '@/lib/dictation'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { obituaries } from '@/lib/obituaries'
import { TASK_STATUS_LABELS } from '@/types'
import { getErrorMessage } from '@/lib/errors'
import { VITAL_FIELDS, VITAL_SECTION_LABELS, VITAL_SECTION_ORDER } from '@/lib/vitalFields'
import { useSession } from '@/context/SessionContext'
import { Card, CaseStatusBadge, CustodyChip, formatCurrency } from '@/components/ui/Primitives'
import { ArrowLeft, CheckSquare, Square, Pin, Link2, FileText, Pencil, Upload, Printer, Trash2, Truck, Clock, CheckCircle2, Plus, FileSignature, Mail, Paperclip, Copy, Check as CheckIcon, Users2, Send, X, AlertTriangle } from 'lucide-react'
import { format, parseISO } from 'date-fns'
import { useState, useRef, useEffect } from 'react'
import { canEditCases, canDeleteCases, canEditCustodyHistory, canViewAuditLog } from '@/lib/permissions'
import { ChangeHistory } from '@/components/activity/ChangeHistory'
import { DeleteCaseDialog } from '@/components/cases/DeleteCaseDialog'
import { ReleaseAuthorizationForm, EmbalmingAuthorizationForm, PreneedDisclosureForm, FirstCallForm, VitalSheetForm } from '@/components/documents/FormTemplates'
import { ActivityPanel } from '@/components/activity/ActivityPanel'
import { CaseEmailRow } from '@/components/inbox/CaseEmailRow'
import { FamilyActivityCard } from '@/components/family/FamilyActivityCard'
import { QuoteBuilder } from '@/components/quote/QuoteBuilder'
import { PreNeedPlanner } from '@/components/quote/PreNeedPlanner'
import { WorkflowTrack } from '@/components/workflow/WorkflowTrack'
import { computeWorkflow } from '@/lib/workflow'
import { PaymentsPanel } from '@/components/statement/PaymentsPanel'
import { PrintCenter } from '@/components/documents/PrintCenter'
import { FamilyMedia } from '@/components/media/FamilyMedia'
import { noteCaseOpened } from '@/lib/caseShortcuts'
import { StatementWorkspace, ORDERS_VIEW } from '@/components/statement/StatementTabs'
import { CaseQuotes } from '@/components/quote/CaseQuotes'
import { quotes as quotesApi } from '@/lib/quotes'
import type { CaseDocument, OrderStatus, Vendor, VendorCategory, CaseTask, TaskStatus } from '@/types'

import { nextStep } from '@/lib/nextStep'
import { useLanguage } from '@/i18n/LanguageContext'
import { ComposeEmail } from '@/components/ui/ComposeEmail'
import { getCompanyName } from '@/lib/company'
const tabs = ['Overview', 'Tasks', 'Orders', 'Contracts', 'Quotes', 'Notes', 'Documents', 'Media', 'Emails', 'Financials'] as const
type Tab = typeof tabs[number]

const orderStatusStyles: Record<OrderStatus, string> = {
  pending: 'bg-slate-100 text-slate-600',
  ordered: 'bg-amber-100 text-amber-800',
  delivered: 'bg-blue-100 text-blue-800',
  confirmed: 'bg-emerald-100 text-emerald-800',
}
const taskCategoryLabels: Record<CaseTask['category'], string> = {
  permits: 'Permits', merchandise: 'Merchandise', service_prep: 'Service Prep',
  family: 'Family', documents: 'Documents', transport: 'Transport', other: 'Other',
}
const commonOrderItems = ['Flowers', 'Doves / Birds', 'Horse & Carriage', 'Motorcycle Escort', 'Easels', 'Memorial Video']

type DocTemplate = 'release' | 'embalming' | 'preneed' | 'first_call' | 'vital_sheet'

const templateLabels: Record<DocTemplate, string> = {
  release: 'Authorization for Release of Human Remains',
  embalming: 'Authorization to Accept or Decline Embalming',
  preneed: 'Disclosure of Preneed Funeral Agreement',
  first_call: 'First Call Sheet',
  vital_sheet: 'Vital Sheet',
}

/** Best-guess vendor category from a document's name — just a sort/highlight hint in the picker, staff can always pick a different one. */
function suggestVendorCategory(docName: string | undefined): VendorCategory | undefined {
  if (!docName) return undefined
  const n = docName.toLowerCase()
  if (n.includes('first call')) return 'removal_company'
  if (n.includes('cremat')) return 'crematory'
  if (n.includes('cemetery') || n.includes('burial')) return 'cemetery'
  if (n.includes('flower')) return 'florist'
  return undefined
}

const docCategoryLabels: Record<CaseDocument['category'], string> = {
  permit: 'Permit', contract: 'Contract', authorization: 'Authorization',
  photo: 'Photo', obituary: 'Obituary', music: 'Music', video: 'Video', other: 'Other',
}

export default function CaseDetail() {
  const { caseId } = useParams<{ caseId: string }>()
  const navigate = useNavigate()
  const { currentUser } = useSession()
  const [searchParams] = useSearchParams()
  const wantedTab = searchParams.get('tab')
  const [tab, setTab] = useState<Tab>((tabs as readonly string[]).includes(wantedTab ?? '') ? (wantedTab as Tab) : 'Overview')
  const [noteText, setNoteText] = useState('')
  const [uploadCategory, setUploadCategory] = useState<CaseDocument['category']>('other')
  const [previewTemplate, setPreviewTemplate] = useState<DocTemplate | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const formPreviewRef = useRef<HTMLDivElement>(null)
  const queryClient = useQueryClient()
  const { language } = useLanguage()
  const [composeOpen, setComposeOpen] = useState<{ to?: string; subject?: string; replyTo?: import('@/types').InboundEmail } | null>(null)
  const obitPageMutation = useMutation({
    mutationFn: () => obituaries.startFromCase(c!, currentUser!.name),
    onSuccess: (o) => navigate('/obituary-manager', { state: { open: o } }),
  })
  const setDispositionMutation = useMutation({
    mutationFn: (disposition: import('@/types').DispositionType) => api.updateCase(caseId!, { disposition }, currentUser!),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['case', caseId] }); queryClient.invalidateQueries({ queryKey: ['cases'] }) },
  })
  const copyServiceMutation = useMutation({
    mutationFn: async ({ patch, extras }: { patch: import('@/lib/vitalToCase').ServicePatch; extras: boolean }) => {
      if (Object.keys(patch).length > 0) await api.updateCase(caseId!, patch, currentUser!)
      if (extras && c?.vitalSheet) await api.syncVitalEvents(c, deriveVitalEvents(c.vitalSheet), currentUser!)
    },
    onSuccess: () => { for (const k of ['case', 'cases', 'events', 'board-data']) queryClient.invalidateQueries({ queryKey: [k] }) },
  })
  const { data: caseEvents } = useQuery({ queryKey: ['events'], queryFn: () => api.getCalendarEvents() })
  const setBoardDispMutation = useMutation({
    mutationFn: (boardDisp: string) => api.updateCase(caseId!, { boardDisp }, currentUser!),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['case', caseId] }); queryClient.invalidateQueries({ queryKey: ['cases'] }); queryClient.invalidateQueries({ queryKey: ['board-data'] }) },
  })
  const setBoardPlaceMutation = useMutation({
    mutationFn: (boardPlace: string) => api.updateCase(caseId!, { boardPlace }, currentUser!),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['case', caseId] }); queryClient.invalidateQueries({ queryKey: ['cases'] }); queryClient.invalidateQueries({ queryKey: ['board-data'] }) },
  })
  const setBoardExtraMutation = useMutation({
    mutationFn: (patch: { boardFlowers?: string; boardBirds?: string; boardEscort?: string; boardCasket?: string }) => api.updateCase(caseId!, patch, currentUser!),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['case', caseId] }); queryClient.invalidateQueries({ queryKey: ['cases'] }); queryClient.invalidateQueries({ queryKey: ['board-data'] }) },
  })
  const canEdit = currentUser ? canEditCases(currentUser.role) : false

  const { data: c } = useQuery({ queryKey: ['case', caseId], queryFn: () => api.getCase(caseId!), enabled: !!caseId })
  useEffect(() => { if (c && currentUser) noteCaseOpened(currentUser.id, c.id) }, [c?.id, currentUser?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const { data: linkedFamily } = useQuery({ queryKey: ['family', c?.familyId], queryFn: () => api.getFamily(c!.familyId!), enabled: !!c?.familyId })
  const { data: tasks = [] } = useQuery({ queryKey: ['case-tasks', caseId], queryFn: () => api.getCaseTasks(caseId!), enabled: !!caseId })
  const { data: notes = [] } = useQuery({ queryKey: ['case-notes', caseId], queryFn: () => api.getCaseNotes(caseId!), enabled: !!caseId })
  // Fetched only while the Vital Sheet preview is open (each fetch is audit-logged); a failure just leaves the box blank.
  const { data: vitalSsn } = useQuery({
    queryKey: ['decedent-ssn', caseId],
    queryFn: () => api.getDecedentSsn(caseId!).catch(() => null),
    enabled: previewTemplate === 'vital_sheet' && !!caseId,
    staleTime: Infinity,
  })
  const { data: documents = [] } = useQuery({ queryKey: ['case-documents', caseId], queryFn: () => api.getCaseDocuments(caseId!), enabled: !!caseId })
  const { data: vendors = [] } = useQuery({ queryKey: ['vendors'], queryFn: api.getVendors })
  const [sendingDocId, setSendingDocId] = useState<string | null>(null)
  const { data: orders = [] } = useQuery({ queryKey: ['case-orders', caseId], queryFn: () => api.getOrders(caseId!), enabled: !!caseId })
  const { data: contracts = [] } = useQuery({ queryKey: ['contracts'], queryFn: api.getContracts })
  const { data: gplItems = [] } = useQuery({ queryKey: ['gpl', c?.locationId], queryFn: () => api.getGplItems(c?.locationId), enabled: !!c })
  const { data: caseQuotes = [] } = useQuery({ queryKey: ['case-quotes', caseId], queryFn: () => quotesApi.list(caseId!), enabled: !!caseId })
  const { data: caseEmails = [] } = useQuery({ queryKey: ['case-emails', caseId], queryFn: () => api.getEmails({ caseId: caseId! }), enabled: !!caseId })
  const { data: signatureRequests = [] } = useQuery({ queryKey: ['signature-requests', caseId], queryFn: () => api.getSignatureRequests(caseId!), enabled: !!caseId })
  const { data: allStaff = [] } = useQuery({ queryKey: ['staff'], queryFn: api.getStaff })
  const { data: allLocations = [] } = useQuery({ queryKey: ['locations'], queryFn: api.getLocations })

  const updateTaskStatusMutation = useMutation({
    mutationFn: ({ taskId, status }: { taskId: string; status: TaskStatus }) => api.updateTaskStatus(taskId, status, currentUser!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['case-tasks', caseId] })
      queryClient.invalidateQueries({ queryKey: ['case-orders', caseId] })
    },
  })

  const { data: caseStatements } = useQuery({ queryKey: ['case-statements', caseId], queryFn: () => api.getCaseStatements(caseId!), enabled: !!caseId })
  const signoffMutation = useMutation({
    mutationFn: (v: { key: string; fp: string; label: string }) => api.signOffCheck(caseId!, v.key, v.fp, v.label, currentUser!),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['case-statements', caseId] }); queryClient.invalidateQueries({ queryKey: ['all-signoffs'] }) },
  })
  const statusMutation = useMutation({
    mutationFn: (status: import('@/types').CaseStatus) => api.updateCase(caseId!, { status }, currentUser!),
    onSuccess: () => { for (const k of ['case', 'cases', 'board-data']) queryClient.invalidateQueries({ queryKey: [k] }) },
  })
  const [ordersView, setOrdersView] = useState<string>('MXLI DIRECT')
  const chosenContract = typeof caseStatements?.['_chosen']?.name === 'string' ? String(caseStatements['_chosen'].name) : ''
  // Going back to Orders opens the chosen contract, not the first tab, so the wrong form is not edited by mistake.
  const openedChosen = useRef('')
  useEffect(() => { if (chosenContract && openedChosen.current !== `${caseId}:${chosenContract}`) { openedChosen.current = `${caseId}:${chosenContract}`; setOrdersView(chosenContract) } }, [chosenContract, caseId])
  const [confirmPassed, setConfirmPassed] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [choosingDisp, setChoosingDisp] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [payTick, setPayTick] = useState(0)
  const closeMutation = useMutation({
    mutationFn: () => api.updateCase(caseId!, { status: 'completed' }, currentUser!),
    onSuccess: () => { setConfirmClose(false); queryClient.invalidateQueries({ queryKey: ['case', caseId] }); queryClient.invalidateQueries({ queryKey: ['cases'] }) },
  })
  const [qFirst, setQFirst] = useState('')
  const [qLast, setQLast] = useState('')
  const passedMutation = useMutation({
    mutationFn: async () => {
      // A quote started without the patient's name gets the real name now.
      if (c?.decedent.firstName === 'Quote' && qFirst.trim() && qLast.trim()) await api.updateCase(caseId!, { decedent: { ...c.decedent, firstName: qFirst.trim(), lastName: qLast.trim() } }, currentUser!)
      await api.markPassedAway(caseId!, currentUser!)
    },
    onSuccess: () => { setConfirmPassed(false); navigate(`/cases/${caseId}/first-call`) },
  })
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null)
  const [editingNoteText, setEditingNoteText] = useState('')
  const updateNoteMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: { body?: string; isSpecialRequest?: boolean } }) => api.updateNote(id, patch, currentUser!),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['case-notes', caseId] }); setEditingNoteId(null) },
  })
  const [noteIsSpecialRequest, setNoteIsSpecialRequest] = useState(false)
  const addNoteMutation = useMutation({
    mutationFn: (body: string) => api.addNote(caseId!, currentUser!, body, noteIsSpecialRequest),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['case-notes', caseId] })
      setNoteText('')
      setNoteIsSpecialRequest(false)
    },
  })

  const addDocumentMutation = useMutation({
    mutationFn: (doc: Omit<CaseDocument, 'id' | 'uploadedAt'>) => api.addDocument(doc, currentUser!),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['case-documents', caseId] }),
  })

  const deleteDocumentMutation = useMutation({
    mutationFn: (id: string) => api.deleteDocument(id, currentUser!),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['case-documents', caseId] }),
  })

  const resolveDiscrepancyMutation = useMutation({
    mutationFn: async ({ field, useValue }: { field: string; useValue: string | null }) => {
      const remaining = (c?.fieldDiscrepancies ?? []).filter((d) => d.field !== field)
      const patch: Record<string, unknown> = { fieldDiscrepancies: remaining }
      if (useValue !== null) {
        if (field === 'dateOfBirth') patch.decedent = { ...c!.decedent, dateOfBirth: useValue }
        if (field === 'veteran') patch.decedent = { ...c!.decedent, veteran: useValue === 'Yes' }
      }
      await api.updateCase(caseId!, patch, currentUser!)
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['case', caseId] }),
  })

  const obituaryMutation = useMutation({
    mutationFn: (done: boolean) => api.updateCase(caseId!, { obituaryCompleted: done }, currentUser!),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['case', caseId] }); queryClient.invalidateQueries({ queryKey: ['cases'] }) },
  })

  const [newTaskLabel, setNewTaskLabel] = useState('')
  const [newTaskCategory, setNewTaskCategory] = useState<CaseTask['category']>('other')
  const addTaskMutation = useMutation({
    mutationFn: () => api.addTask(caseId!, newTaskLabel.trim(), newTaskCategory, currentUser!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['case-tasks', caseId] })
      setNewTaskLabel('')
    },
  })

  const addOrderMutation = useMutation({
    mutationFn: (item: string) => api.addOrder(caseId!, item, currentUser!),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['case-orders', caseId] }),
  })

  const updateOrderMutation = useMutation({
    mutationFn: ({ orderId, status }: { orderId: string; status: OrderStatus }) => api.updateOrderStatus(orderId, status, currentUser!),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['case-orders', caseId] }),
  })

  const updateOrderPriceMutation = useMutation({
    mutationFn: ({ orderId, price }: { orderId: string; price: number | undefined }) => api.updateOrderPrice(orderId, price, currentUser!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['case-orders', caseId] })
      queryClient.invalidateQueries({ queryKey: ['contracts'] })
    },
  })

  const deleteOrderMutation = useMutation({
    mutationFn: (orderId: string) => api.deleteOrder(orderId, currentUser!),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['case-orders', caseId] })
      queryClient.invalidateQueries({ queryKey: ['contracts'] })
    },
  })

  const addGplToQuoteMutation = useMutation({
    mutationFn: (item: { id: string; name: string; price: number }) => api.addGplItemToQuote(caseId!, c!.locationId, item, currentUser!),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['contracts'] }),
  })

  const adjustLineMutation = useMutation({
    mutationFn: ({ lineItemId, contractId, amount }: { lineItemId: string; contractId: string; amount: number }) =>
      api.updateLineItemAdjustment(lineItemId, contractId, amount, currentUser!),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['contracts'] }),
  })

  const removeLineMutation = useMutation({
    mutationFn: ({ lineItemId, contractId }: { lineItemId: string; contractId: string }) =>
      api.removeQuoteLineItem(lineItemId, contractId, currentUser!),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['contracts'] }),
  })

  const [generatedLink, setGeneratedLink] = useState<string | null>(null)
  const [linkCopied, setLinkCopied] = useState(false)
  const generateLinkMutation = useMutation({
    mutationFn: () => api.createFamilyPortalLink(caseId!, c?.contacts[0]?.id, 90, currentUser!),
    onSuccess: ({ url }) => {
      setGeneratedLink(url)
      setLinkCopied(false)
    },
  })

  const [textMsg, setTextMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const textLinkMutation = useMutation({
    mutationFn: async (phone: string) => {
      const link = generatedLink ?? (await api.createFamilyPortalLink(caseId!, c?.contacts[0]?.id, 90, currentUser!)).url
      setGeneratedLink(link)
      await api.sendFamilyPortalText(phone, `${getCompanyName()}: here is your private link to review and share information about your loved one: ${link}`)
    },
    onSuccess: () => setTextMsg({ ok: true, text: 'Text sent.' }),
    onError: (e) => setTextMsg({ ok: false, text: `Text not sent: ${getErrorMessage(e)}` }),
  })

  const reopenIntakeMutation = useMutation({
    mutationFn: () => api.reopenFamilyIntake(caseId!, currentUser!),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['case', caseId] }),
  })

  const [signing, setSigning] = useState<string | null>(null)
  const [signingDoc, setSigningDoc] = useState<CaseDocument | null>(null)

  if (!c) return <div className="text-slate-400 text-sm">Loading case…</div>

  const director = allStaff.find((s) => s.id === c.assignedDirectorId)
  const embalmer = allStaff.find((s) => s.id === c.assignedEmbalmerId)
  const location = allLocations.find((l) => l.id === c.locationId)
  const caseContract = contracts.find((ct) => ct.caseId === c.id)
  const doneCount = tasks.filter((t) => t.status === 'confirmed').length

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file || !currentUser || !caseId) return
    if (fileInputRef.current) fileInputRef.current.value = ''
    const path = await api.uploadCaseFile(caseId, file, file.name)
    addDocumentMutation.mutate({
      caseId, name: file.name, category: uploadCategory, url: path, uploadedBy: currentUser.id,
    })
  }

  async function handleSaveGenerated(kind: DocTemplate) {
    if (!currentUser || !caseId) return
    let path = ''
    if (formPreviewRef.current) {
      const { pdfFromElement } = await import('@/lib/pdfGenerator')
      const pdfBlob = await pdfFromElement(formPreviewRef.current)
      path = await api.uploadCaseFile(caseId, pdfBlob, `${templateLabels[kind]}.pdf`)
    }
    addDocumentMutation.mutate({
      caseId, name: templateLabels[kind], category: 'authorization', url: path, uploadedBy: currentUser.id,
    })
    setPreviewTemplate(null)
  }

  /** Same save as above, but skips returning to the documents list — goes straight to picking a vendor, since that's the whole point of generating this from a form that's about to go out (First Call → removal company, etc). */
  async function handleSendGeneratedToVendor(kind: DocTemplate) {
    if (!currentUser || !caseId || !formPreviewRef.current) return
    const { pdfFromElement } = await import('@/lib/pdfGenerator')
    const pdfBlob = await pdfFromElement(formPreviewRef.current)
    const path = await api.uploadCaseFile(caseId, pdfBlob, `${templateLabels[kind]}.pdf`)
    const saved = await api.addDocument({
      caseId, name: templateLabels[kind], category: 'authorization', url: path, uploadedBy: currentUser.id,
    }, currentUser)
    queryClient.invalidateQueries({ queryKey: ['case-documents', caseId] })
    setPreviewTemplate(null)
    setSendingDocId(saved.id)
  }

  return (
    <>
    <div className="grid grid-cols-1 2xl:grid-cols-[minmax(0,1fr)_240px] gap-6 items-start">
    <div>
      <Link to="/cases" className="no-print inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800 mb-4">
        <ArrowLeft size={15} /> Back to cases
      </Link>

      <div className="no-print flex flex-wrap items-start justify-between gap-3 mb-1">
        <div className="min-w-[14rem]">
          <h1 className="text-2xl font-display font-semibold text-slate-900">
            {c.decedent.firstName} {c.decedent.middleName ? c.decedent.middleName + ' ' : ''}{c.decedent.lastName}
          </h1>
          <div className="text-sm text-slate-500 mt-1">
            {c.caseNumber} · {c.type.replace('_', '-')} · {c.disposition}
          </div>
          {canEdit && (
            <label className="mt-2 inline-flex items-center gap-2 text-xs text-slate-500">
              DISP (TV Board)
              <select value={c.boardDisp ?? ''} onChange={(e) => setBoardDispMutation.mutate(e.target.value)} className="border border-slate-200 rounded-md px-2 py-1 text-sm text-slate-800 bg-white">
                <option value="">— not set —</option>
                {BOARD_DISP_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </label>
          )}
          {canEdit && (
            <label className="mt-2 inline-flex items-center gap-2 text-xs text-slate-500">
              Position (TV Board)
              <select value={c.boardPlace ?? ''} onChange={(e) => setBoardPlaceMutation.mutate(e.target.value)} className="border border-slate-200 rounded-md px-2 py-1 text-sm text-slate-800 bg-white">
                <option value="">Automatic</option>
                <option value="bottom">Move to bottom (services done, waiting on items)</option>
                <option value="top">Keep at top</option>
              </select>
            </label>
          )}
          {canEdit && (
            <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-500">
              {([['Flowers', 'boardFlowers'], ['Birds', 'boardBirds'], ['Escort', 'boardEscort']] as const).map(([label, key]) => (
                <label key={key} className="inline-flex items-center gap-1.5">
                  {label}
                  <select value={c[key] ?? ''} onChange={(e) => setBoardExtraMutation.mutate({ [key]: e.target.value })} className="border border-slate-200 rounded-md px-2 py-1 text-sm text-slate-800 bg-white">
                    <option value="">Auto (from Orders)</option>
                    {BOARD_EXTRA_OPTIONS.map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
                  </select>
                </label>
              ))}
              <label className="inline-flex items-center gap-1.5 text-slate-700" title="Tick when the casket is in stock or the order has been placed">
                <input type="checkbox" checked={c.boardCasket === 'confirmed'} onChange={(e) => setBoardExtraMutation.mutate({ boardCasket: e.target.checked ? 'confirmed' : '' })} />
                Casket confirmed (in stock / ordered)
              </label>
              <span className="text-[11px] text-slate-400">shown on the TV Board</span>
            </div>
          )}
          <div className="mt-2"><span className="inline-flex flex-wrap items-center gap-1.5">{canEdit && (
            <select value={c.status} onChange={(e) => statusMutation.mutate(e.target.value as import('@/types').CaseStatus)} aria-label="Change case status" title="Change the status of this case" className="rounded-full border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700">
              {([['first_call', 'First Call'], ['arrangement_pending', 'Arrangement Pending'], ['arrangement_scheduled', 'Arrangement Scheduled'], ['in_progress', 'In Progress'], ['service_scheduled', 'Service Scheduled'], ['completed', 'Completed'], ['on_hold', 'On Hold']] as const).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          )}{!canEdit && <CaseStatusBadge status={c.status} />}<CustodyChip stage={c.custodyStage} preNeed={c.type === 'pre_need'} /></span></div>
          {linkedFamily && (
            <Link to={`/families/${linkedFamily.id}`} className="inline-flex items-center gap-1 text-xs text-[#3b4a35] hover:underline mt-1">
              <Users2 size={11} /> {linkedFamily.name}
            </Link>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className={`inline-flex items-center gap-1.5 text-xs font-medium border rounded-md px-2.5 py-1.5 ${canEdit ? 'cursor-pointer' : ''} ${c.obituaryCompleted ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-slate-200 text-slate-600'}`}>
            <input type="checkbox" checked={!!c.obituaryCompleted} disabled={!canEdit || obituaryMutation.isPending} onChange={(e) => obituaryMutation.mutate(e.target.checked)} />
            Obituary done
          </label>
          {canEdit && <button type="button" disabled={obitPageMutation.isPending} onClick={() => obitPageMutation.mutate()} className="inline-flex items-center gap-1.5 text-xs font-medium border border-slate-200 rounded-md px-2.5 py-1.5 text-slate-600 hover:bg-slate-50 disabled:opacity-50">{obitPageMutation.isPending ? 'Opening…' : 'Obituary page'}</button>}
          {canEdit && (
            <>
              {c.type !== 'pre_need' && <Link
                to={`/cases/${c.id}/first-call`}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-md px-2.5 py-1.5 hover:bg-slate-50"
              >
                First Call
              </Link>}
              <Link
                to={`/cases/${c.id}/vital-sheet`}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-md px-2.5 py-1.5 hover:bg-slate-50"
              >
                Vital Sheet
              </Link>
              <Link
                to={`/cases/${c.id}/edrs`}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-md px-2.5 py-1.5 hover:bg-slate-50"
              >
                EDRS Entry
              </Link>
              <Link
                to={`/cases/${c.id}/slideshow`}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-md px-2.5 py-1.5 hover:bg-slate-50"
              >
                Slideshow
              </Link>
              <Link
                to={`/cases/${c.id}/service`}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-md px-2.5 py-1.5 hover:bg-slate-50"
              >
                Service Room
              </Link>
              <Link
                to={`/cases/${c.id}/edit`}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-md px-2.5 py-1.5 hover:bg-slate-50"
              >
                <Pencil size={12} /> Edit
              </Link>
              {currentUser && canDeleteCases(currentUser.role) && (
                <button type="button" onClick={() => setDeleting(true)} className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 border border-red-200 rounded-md px-2.5 py-1.5 hover:bg-red-50">
                  <Trash2 size={12} /> Delete
                </button>
              )}
              {deleting && <DeleteCaseDialog c={c} onClose={() => setDeleting(false)} onDeleted={() => navigate('/cases')} />}
            </>
          )}
        </div>
      </div>

      {c.fieldDiscrepancies && c.fieldDiscrepancies.length > 0 && (
        <Card className="no-print p-4 mb-5 border-red-300 bg-red-50">
          <div className="flex items-start gap-2 mb-2">
            <AlertTriangle size={16} className="text-red-600 shrink-0 mt-0.5" />
            <div className="text-sm font-medium text-red-800">Does not match — the family submitted different information than what's on file</div>
          </div>
          <div className="space-y-2 ml-6">
            {c.fieldDiscrepancies.map((d, i) => (
              <div key={i} className="text-sm text-red-900 flex items-center justify-between gap-3 bg-white rounded-md px-3 py-2 border border-red-100">
                <div>
                  <span className="font-medium">{d.fieldLabel}:</span> on file "{d.existingValue}" — family says "{d.submittedValue}"
                </div>
                {canEdit && (
                  <div className="flex gap-1.5 shrink-0">
                    <button
                      onClick={() => resolveDiscrepancyMutation.mutate({ field: d.field, useValue: d.submittedValue })}
                      className="text-xs font-medium text-emerald-700 border border-emerald-200 rounded-md px-2 py-1 hover:bg-emerald-50"
                    >
                      Use family's answer
                    </button>
                    <button
                      onClick={() => resolveDiscrepancyMutation.mutate({ field: d.field, useValue: null })}
                      className="text-xs font-medium text-slate-600 border border-slate-200 rounded-md px-2 py-1 hover:bg-slate-50"
                    >
                      Keep existing
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      {c.type === 'pre_need' && (
        <div className="no-print mt-4 rounded-lg border-2 border-violet-300 bg-violet-50 px-4 py-3">
          <div className="text-sm font-semibold text-violet-900">{c.decedent.firstName === 'Quote' ? `Quote for the ${c.decedent.lastName} family — nobody has passed away` : `Pre-Need plan — ${c.decedent.firstName} has not passed away`}</div>
          <p className="text-sm text-violet-900/80 mt-0.5">This plan stays off the Chain of Custody, TV board and Driver screens. When the family calls to say they have passed, tap the button to start the First Call — everything already planned stays on the file.</p>
          {canEdit && (confirmPassed ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {c.decedent.firstName === 'Quote' ? (
                <>
                  <span className="text-sm font-medium text-slate-800">Who passed away?</span>
                  <input value={qFirst} onChange={(e) => setQFirst(e.target.value)} placeholder="First name" className="border border-slate-300 rounded-md px-2.5 py-1.5 text-sm w-36" />
                  <input value={qLast} onChange={(e) => setQLast(e.target.value)} placeholder="Last name" className="border border-slate-300 rounded-md px-2.5 py-1.5 text-sm w-36" />
                </>
              ) : <span className="text-sm font-medium text-slate-800">Start the First Call for {c.decedent.firstName} now?</span>}
              <button type="button" disabled={passedMutation.isPending || (c.decedent.firstName === 'Quote' && !(qFirst.trim() && qLast.trim()))} onClick={() => passedMutation.mutate()} className="text-sm rounded-md bg-[#3b4a35] text-white px-3 py-1.5 disabled:opacity-50">{passedMutation.isPending ? 'Starting…' : 'Yes, start First Call'}</button>
              <button type="button" onClick={() => setConfirmPassed(false)} className="text-sm rounded-md border border-slate-300 bg-white px-3 py-1.5 text-slate-600">Not yet</button>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirmPassed(true)} className="mt-2 text-sm font-medium rounded-md bg-violet-700 text-white px-3.5 py-2 hover:bg-violet-800">Passed away — start First Call</button>
          ))}
        </div>
      )}

      {/* Next step — one plain sentence and one button, so nobody has to know the whole process */}
      {(() => {
        const step = nextStep(c, { contract: caseContract, tasks }, language)
        return (
          <div className={`no-print mt-4 flex items-center gap-3 rounded-lg border px-4 py-3 ${step.done ? 'border-emerald-200 bg-emerald-50' : 'border-[#b3925a]/40 bg-[#b3925a]/10'}`}>
            <div className="flex-1">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{step.done ? (language === 'es' ? 'Estado' : 'Status') : (language === 'es' ? 'Siguiente paso' : 'Next step')}</div>
              <div className="text-base font-medium text-slate-900">{step.text}</div>
            </div>
            {step.choices && canEdit && (
              <div className="flex shrink-0 flex-wrap gap-2">
                {step.choices.map((ch) => (
                  <button key={ch.value} disabled={setDispositionMutation.isPending} onClick={() => setDispositionMutation.mutate(ch.value)} className="rounded-md bg-[#3b4a35] text-white text-sm font-medium px-4 py-2 hover:bg-[#4d5f45] disabled:opacity-50">{ch.label}</button>
                ))}
              </div>
            )}
            {!step.done && <Link to={`/cases/${c.id}/guide`} className="shrink-0 rounded-md border border-[#3b4a35] bg-white text-[#3b4a35] text-sm font-medium px-4 py-2 hover:bg-[#3b4a35]/10">{language === 'es' ? 'Guíame' : 'Guide me'}</Link>}
            {step.button && canEdit && (
              step.to
                ? <Link to={step.to} className="shrink-0 rounded-md bg-[#3b4a35] text-white text-sm font-medium px-4 py-2 hover:bg-[#4d5f45]">{step.button}</Link>
                : <button onClick={() => { setTab(step.tab!); setPreviewTemplate(null) }} className="shrink-0 rounded-md bg-[#3b4a35] text-white text-sm font-medium px-4 py-2 hover:bg-[#4d5f45]">{step.button}</button>
            )}
          </div>
        )
      })()}

      {confirmClose && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" onClick={() => setConfirmClose(false)}>
          <div className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="font-semibold text-slate-900">{language === 'es' ? '¿Marcar este caso como completo?' : 'Mark this case complete?'}</div>
            <p className="text-sm text-slate-600 mt-2">{language === 'es' ? 'Úselo cuando todo esté terminado y cobrado.' : 'Use this when everything is finished and paid.'}</p>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setConfirmClose(false)} className="text-sm rounded-md border border-slate-300 px-3.5 py-2">{language === 'es' ? 'Cancelar' : 'Cancel'}</button>
              <button disabled={closeMutation.isPending} onClick={() => closeMutation.mutate()} className="text-sm rounded-md bg-[#3b4a35] text-white px-3.5 py-2">{language === 'es' ? 'Sí, completo' : 'Yes, complete'}</button>
            </div>
          </div>
        </div>
      )}

      {choosingDisp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" onClick={() => setChoosingDisp(false)}>
          <div className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="font-semibold text-slate-900">{language === 'es' ? '¿Entierro o cremación?' : 'Burial or cremation?'}</div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {([['burial', 'Burial', 'Entierro'], ['cremation', 'Cremation', 'Cremación'], ['entombment', 'Entombment', 'Mausoleo'], ['donation', 'Donation', 'Donación']] as const).map(([v, en, es]) => (
                <button key={v} disabled={setDispositionMutation.isPending} onClick={() => setDispositionMutation.mutate(v, { onSuccess: () => setChoosingDisp(false) })} className="rounded-md border border-slate-300 py-3 text-sm font-medium hover:bg-[#3b4a35] hover:text-white">{language === 'es' ? es : en}</button>
              ))}
            </div>
            <button onClick={() => setChoosingDisp(false)} className="mt-3 text-sm text-slate-500 w-full">{language === 'es' ? 'Cancelar' : 'Cancel'}</button>
          </div>
        </div>
      )}

      <WorkflowTrack
        wf={computeWorkflow(c, { contract: caseContract, tasks, docs: documents, signoffs: caseStatements?.['_signoffs'] }, language)}
        onTab={(t, key) => { if (key === 'disp') { setChoosingDisp(true); return } if (key === 'closed') { setConfirmClose(true); return } if (key === 'paid' || key === 'dep' || key === 'bal') setPayTick((n) => n + 1); setTab(t); setPreviewTemplate(null); setTimeout(() => document.getElementById('case-tabs')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80) }} canEdit={canEdit} lang={language}
        signoff={{
          lang: language, busy: signoffMutation.isPending,
          blocked: c.assignedDirectorId && c.assignedDirectorId === currentUser!.id ? (language === 'es' ? 'Otra persona debe hacer esta revisión (usted es el director de este caso).' : 'Someone else has to do this check — you are the director on this case.') : undefined,
          onSign: (it) => signoffMutation.mutate({ key: it.signoff!.key, fp: it.signoff!.fp, label: it.label }),
        }} />

      <div className="mt-4"><FamilyActivityCard c={c} currentUser={currentUser!} /></div>

      {/* Tabs */}
      <div id="case-tabs" className="no-print flex gap-1 border-b border-slate-200 mt-5 mb-5 scroll-mt-16">
        {tabs.map((t) => (
          <button
            key={t}
            onClick={() => { setTab(t); setPreviewTemplate(null) }}
            className={`px-3.5 py-2 text-sm font-medium border-b-2 -mb-px transition ${
              tab === t ? 'border-[#b3925a] text-slate-900' : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            {t}{t === 'Quotes' && caseQuotes.length > 0 && <span className="ml-1.5 rounded-full bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">{caseQuotes.length}</span>}
          </button>
        ))}
      </div>

      {tab === 'Overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Card className="lg:col-span-2 p-5">
            <h3 className="text-sm font-medium text-slate-800 mb-3">Decedent Information</h3>
            <dl className="grid grid-cols-2 gap-y-3 text-sm">
              <Field label="Date of Birth" value={c.decedent.dateOfBirth ? format(parseISO(c.decedent.dateOfBirth), 'MMM d, yyyy') : '—'} />
              <Field label="Date of Death" value={c.decedent.dateOfDeath ? format(parseISO(c.decedent.dateOfDeath), 'MMM d, yyyy') : '—'} />
              <Field label="Place of Death" value={c.decedent.placeOfDeath ?? '—'} />
              <Field label="Sex" value={c.decedent.sex ?? '—'} />
              <Field label="Marital Status" value={c.decedent.maritalStatus ?? '—'} />
              <Field label="Veteran" value={c.decedent.veteran ? 'Yes' : 'No'} />
            </dl>

            <h3 className="text-sm font-medium text-slate-800 mt-6 mb-3">Assigned Staff</h3>
            <div className="flex gap-6 text-sm">
              <Field label="Funeral Director" value={director?.name ?? 'Unassigned'} />
              <Field label="Embalmer" value={embalmer?.name ?? 'Unassigned'} />
            </div>

            {c.visitationDate && (
              <>
                <h3 className="text-sm font-medium text-slate-800 mt-6 mb-3">Visitation</h3>
                <div className="flex gap-6 text-sm">
                  <Field label="Date & Time" value={format(parseISO(c.visitationDate), 'MMM d, yyyy · HH:mm') + (c.visitationEnd ? '–' + format(parseISO(c.visitationEnd), 'HH:mm') : '')} />
                  <Field label="Location" value={c.visitationLocation ?? '—'} />
                </div>
              </>
            )}

            {c.serviceDate && (
              <>
                <h3 className="text-sm font-medium text-slate-800 mt-6 mb-3">Service</h3>
                <div className="flex gap-6 text-sm">
                  <Field label="Date & Time" value={format(parseISO(c.serviceDate), 'MMM d, yyyy · HH:mm')} />
                  <Field label="Location" value={c.serviceLocation ?? '—'} />
                </div>
              </>
            )}
          </Card>

          <Card className="p-5">
            <h3 className="text-sm font-medium text-slate-800 mb-3">Family Contacts</h3>
            <div className="space-y-3">
              {c.contacts.map((ct) => (
                <div key={ct.id} className="text-sm border-b border-slate-50 last:border-0 pb-3 last:pb-0">
                  <div className="font-medium text-slate-900">{ct.name}</div>
                  <div className="text-slate-500">{ct.relationship}{ct.isAuthorizingAgent && ' · Authorizing Agent'}</div>
                  {ct.phone && <div className="text-slate-500">{ct.phone}</div>}
                  {ct.email && <div className="text-slate-500">{ct.email}</div>}
                </div>
              ))}
              {c.contacts.length === 0 && <div className="text-sm text-slate-400">No contacts on file.</div>}
            </div>
            <button
              onClick={() => generateLinkMutation.mutate()}
              disabled={generateLinkMutation.isPending}
              className="mt-4 w-full inline-flex items-center justify-center gap-1.5 text-sm font-medium text-[#3b4a35] border border-slate-200 rounded-md py-2 hover:bg-slate-50 transition disabled:opacity-60"
            >
              <Link2 size={14} /> {generateLinkMutation.isPending ? 'Generating…' : 'Generate Family Portal Link'}
            </button>
            {c.intakeOpenForFamily === false && canEdit && (
              <button
                onClick={() => reopenIntakeMutation.mutate()}
                disabled={reopenIntakeMutation.isPending}
                className="mt-2 w-full inline-flex items-center justify-center gap-1.5 text-xs font-medium text-amber-700 border border-amber-200 bg-amber-50 rounded-md py-2 hover:bg-amber-100 transition disabled:opacity-60"
              >
                {reopenIntakeMutation.isPending ? 'Reopening…' : "\"Your Information\" is locked — Reopen for Family"}
              </button>
            )}
            {generatedLink && (
              <div className="mt-3 flex items-center gap-1.5 bg-slate-50 border border-slate-100 rounded-md px-2.5 py-2">
                <input readOnly value={generatedLink} className="flex-1 min-w-0 bg-transparent text-xs text-slate-600 focus:outline-none" />
                <button
                  onClick={() => { navigator.clipboard.writeText(generatedLink); setLinkCopied(true); setTimeout(() => setLinkCopied(false), 2000) }}
                  className="shrink-0 text-slate-500 hover:text-slate-700"
                  title="Copy link"
                >
                  {linkCopied ? <CheckIcon size={14} className="text-emerald-600" /> : <Copy size={14} />}
                </button>
              </div>
            )}
            {(() => {
              const phone = c.contacts.find((x) => x.phone)?.phone
              const who = c.contacts.find((x) => x.phone)?.name
              return phone ? (
                <button
                  onClick={() => { setTextMsg(null); textLinkMutation.mutate(phone) }}
                  disabled={textLinkMutation.isPending}
                  className="mt-2 w-full inline-flex items-center justify-center gap-1.5 text-sm font-medium text-white bg-[#3b4a35] rounded-md py-2 hover:bg-[#4d5f45] transition disabled:opacity-60"
                >
                  {textLinkMutation.isPending ? 'Sending…' : `Text link to ${who ?? 'family'} (${phone})`}
                </button>
              ) : <div className="mt-2 text-xs text-slate-400">Add a phone number to a family contact to text them the link.</div>
            })()}
            {textMsg && <div className={`mt-2 text-xs ${textMsg.ok ? 'text-emerald-700' : 'text-red-600'}`}>{textMsg.text}</div>}
            {generateLinkMutation.isError && (
              <div className="mt-2 text-xs text-red-600">
                Couldn't generate a link: {getErrorMessage(generateLinkMutation.error)}
              </div>
            )}
          </Card>

          <Card className="lg:col-span-3 p-5"><CustodyTimeline caseObj={c} canEdit={canEdit} canFix={canEditCustodyHistory(currentUser!.role)} currentUser={currentUser!} /></Card>

          <Card className="lg:col-span-3 p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-medium text-slate-800">Vital Sheet</h3>
              <Link
                to={`/cases/${c.id}/vital-sheet`}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#3b4a35] border border-slate-200 rounded-md px-2.5 py-1.5 hover:bg-slate-50"
              >
                {c.vitalSheet ? 'Edit Vital Sheet' : 'Fill Out Vital Sheet'} →
              </Link>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-x-6 gap-y-6 text-sm">
              {VITAL_SECTION_ORDER.map((section) => (
                <div key={section}>
                  <div className="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-2">{VITAL_SECTION_LABELS[section]}</div>
                  <dl className="space-y-2">
                    {VITAL_FIELDS.filter((f) => f.section === section).map((f) => (
                      <div key={f.id}>
                        <dt className="text-xs text-slate-400">
                          {f.number && <span className="font-bold text-[#b3925a] mr-1">{f.number}.</span>}
                          {f.label}{f.hint && <span> — {f.hint}</span>}
                        </dt>
                        <dd className="text-slate-800">
                          {f.sensitive ? <span className="text-slate-400">Protected — open EDRS Entry to view</span> : f.get(c) || '—'}
                        </dd>
                      </div>
                    ))}
                  </dl>
                </div>
              ))}
              <div>
                <div className="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-2">Services</div>
                {(() => {
                  const d0 = c.vitalSheet ? deriveServicePatch(c, c.vitalSheet, true) : null
                  const have = (caseEvents ?? []).filter((e) => e.caseId === c.id && e.source === 'vital')
                  const wantExtra = c.vitalSheet ? deriveVitalEvents(c.vitalSheet).filter((it) => !have.some((e) => e.label === it.label && new Date(e.start).getTime() === new Date(it.start).getTime())) : []
                  const d = d0 && { ...d0, summary: [...d0.summary, ...wantExtra.map((it) => `${it.label} ${format(parseISO(it.start), 'MM/dd h:mm a')}${it.place ? ` · ${it.place}` : ''}`)] }
                  if (!d || (d.summary.length === 0 && !d.needsVisitationDate)) return null
                  return (
                    <div className="no-print mb-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
                      {d.summary.length > 0 && (
                        <>
                          <div className="font-semibold">These are on the Vital Sheet but not on the Calendar and TV Board yet:</div>
                          <ul className="mt-1 list-disc pl-4">{d.summary.map((x) => <li key={x}>{x}</li>)}</ul>
                          {canEdit && <button onClick={() => copyServiceMutation.mutate({ patch: d.patch, extras: wantExtra.length > 0 })} disabled={copyServiceMutation.isPending} className="mt-2 rounded-md bg-[#3b4a35] px-3 py-1.5 font-semibold text-white hover:bg-[#4d5f45] disabled:opacity-50">{copyServiceMutation.isPending ? 'Adding…' : 'Add them to the Calendar and TV Board'}</button>}
                        </>
                      )}
                      {d.needsVisitationDate && <div className={d.summary.length ? 'mt-2' : ''}>Visitation hours are on the Vital Sheet but there is no visitation date, so it cannot go on the Calendar yet. Add the date in <Link to={`/cases/${c.id}/vital-sheet`} className="underline font-medium">Edit Vital Sheet</Link>.</div>}
                    </div>
                  )
                })()}
                <CaseEventsPanel caseObj={c} canEdit={canEdit} currentUser={currentUser!} />
                <dl className="space-y-2">
                  <Field label="Visitation" value={[c.visitationDate && format(parseISO(c.visitationDate), 'MM/dd/yyyy'), c.vitalSheet?.visitationHours, c.visitationLocation].filter(Boolean).join(' · ') || '—'} />
                  <Field label="Rosary / Service" value={[c.vitalSheet?.rosaryDate && format(parseISO(c.vitalSheet.rosaryDate), 'MM/dd/yyyy'), c.vitalSheet?.rosaryTime, c.vitalSheet?.rosaryLanguage && (c.vitalSheet.rosaryLanguage === 'spanish' ? 'SPAN' : 'ENG'), c.vitalSheet?.rosaryPlace, c.vitalSheet?.rosaryBy && `by ${c.vitalSheet.rosaryBy}`].filter(Boolean).join(' · ') || '—'} />
                  <Field label="Mass / Funeral Service" value={[c.vitalSheet?.massDate && format(parseISO(c.vitalSheet.massDate), 'MM/dd/yyyy'), c.vitalSheet?.massTime, c.vitalSheet?.massLanguage && (c.vitalSheet.massLanguage === 'spanish' ? 'SPAN' : 'ENG'), c.vitalSheet?.massPlace, c.vitalSheet?.massBy && `by ${c.vitalSheet.massBy}`].filter(Boolean).join(' · ') || '—'} />
                  <Field label="Graveside Service" value={[c.vitalSheet?.gravesideDate && format(parseISO(c.vitalSheet.gravesideDate), 'MM/dd/yyyy'), c.vitalSheet?.gravesideTime, c.vitalSheet?.gravesidePlace, c.vitalSheet?.gravesideBy && `by ${c.vitalSheet.gravesideBy}`].filter(Boolean).join(' · ') || '—'} />
                </dl>
              </div>
              <div>
                <div className="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-2">Survived By</div>
                <dl className="space-y-2">
                  <Field label="Sons" value={c.vitalSheet?.sons || '—'} />
                  <Field label="Daughters" value={c.vitalSheet?.daughters || '—'} />
                  <Field label="Sisters" value={c.vitalSheet?.sisters || '—'} />
                  <Field label="Brothers" value={c.vitalSheet?.brothers || '—'} />
                </dl>
              </div>
              <div>
                <div className="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-2">Church, Flowers & Extras</div>
                <dl className="space-y-2">
                  <Field label="Church" value={[c.vitalSheet?.churchName, c.vitalSheet?.pastorName && `Pastor ${c.vitalSheet.pastorName}`, c.vitalSheet?.churchAddress, c.vitalSheet?.pastorPhone].filter(Boolean).join(' · ') || '—'} />
                  <Field label="Flowers" value={c.vitalSheet?.flowersNotes || '—'} />
                  <Field label="Name on Cards / Mem Folders" value={c.vitalSheet?.cardsNameOn || '—'} />
                  <Field label="Prayer Cards" value={c.vitalSheet?.prayerCardsNotes || '—'} />
                  <Field label="Mem. Folders" value={c.vitalSheet?.memorialFoldersNotes || '—'} />
                  <Field label="Book" value={c.vitalSheet?.memorialBook || '—'} />
                  <Field label="Make-up & Hair" value={c.vitalSheet?.makeupHair || '—'} />
                  <Field label="Doctor" value={[c.firstCall?.doctorName, c.vitalSheet?.doctorAddress, c.firstCall?.doctorPhone, c.vitalSheet?.doctorFax && `Fax ${c.vitalSheet.doctorFax}`].filter(Boolean).join(' · ') || '—'} />
                  <Field label="Receiving Funeral Director" value={[c.vitalSheet?.receivingFuneralDirector, c.vitalSheet?.receivingFuneralDirectorAddress, c.vitalSheet?.receivingFuneralDirectorPhone, c.vitalSheet?.receivingFuneralDirectorCharges && `$${c.vitalSheet.receivingFuneralDirectorCharges}`].filter(Boolean).join(' · ') || '—'} />
                  <Field label="Medallions / Charms" value={[c.vitalSheet?.medallions, c.vitalSheet?.charms].filter(Boolean).join(' / ') || '—'} />
                </dl>
              </div>
            </div>
          </Card>
        </div>
      )}

      {tab === 'Tasks' && (
        <Card className="p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-medium text-slate-800">Checklist</h3>
            <span className="text-xs text-slate-500">{doneCount} of {tasks.length} complete</span>
          </div>
          {canEdit && (
            <div className="flex gap-2 mb-4">
              <input
                value={newTaskLabel}
                onChange={(e) => setNewTaskLabel(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && newTaskLabel.trim() && addTaskMutation.mutate()}
                placeholder="Add a task…"
                className="flex-1 border border-slate-200 rounded-md px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#b3925a]"
              />
              <select
                value={newTaskCategory}
                onChange={(e) => setNewTaskCategory(e.target.value as CaseTask['category'])}
                className="border border-slate-200 rounded-md px-2 py-2 text-sm"
              >
                {(Object.keys(taskCategoryLabels) as CaseTask['category'][]).map((cat) => (
                  <option key={cat} value={cat}>{taskCategoryLabels[cat]}</option>
                ))}
              </select>
              <button
                onClick={() => newTaskLabel.trim() && addTaskMutation.mutate()}
                disabled={!newTaskLabel.trim() || addTaskMutation.isPending}
                className="shrink-0 bg-[#3b4a35] text-white text-sm font-medium px-4 py-2 rounded-md hover:bg-[#4d5f45] disabled:opacity-50"
              >
                <Plus size={15} />
              </button>
            </div>
          )}
          {tasks.length === 0 ? (
            <div className="text-sm text-slate-400 text-center py-6">No tasks yet.</div>
          ) : (
            <div className="space-y-5">
              {(Object.keys(taskCategoryLabels) as CaseTask['category'][]).map((cat) => {
                const catTasks = tasks.filter((t) => t.category === cat)
                if (catTasks.length === 0) return null
                return (
                  <div key={cat}>
                    <div className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">{taskCategoryLabels[cat]}</div>
                    <div className="space-y-1">
                      {catTasks.map((t) => {
                        const isOverdue = t.status !== 'confirmed' && t.dueDate && t.dueDate < new Date().toISOString().slice(0, 10)
                        return (
                          <div key={t.id} className={`flex items-center gap-3 px-2 py-2 rounded-md text-sm ${isOverdue ? 'bg-red-50' : 'hover:bg-slate-50'}`}>
                            <div className="min-w-0 flex-1">
                              <span className={t.status === 'confirmed' ? 'text-slate-400 line-through' : isOverdue ? 'text-red-800 font-medium' : 'text-slate-800'}>
                                {t.label}
                              </span>
                              {t.linkedOrderId && <span className="text-[10px] text-slate-400 ml-1.5">(from Orders)</span>}
                              {t.dueDate && (
                                <span className={`text-xs ml-2 ${isOverdue ? 'text-red-600 font-medium' : 'text-slate-400'}`}>
                                  {isOverdue ? 'Overdue — ' : ''}{format(parseISO(t.dueDate), 'MMM d')}
                                </span>
                              )}
                            </div>
                            {canEdit ? (
                              <div className="flex gap-1 shrink-0">
                                {(['pending', 'ordered', 'delivered', 'confirmed'] as TaskStatus[]).map((s) => (
                                  <button
                                    key={s}
                                    onClick={() => updateTaskStatusMutation.mutate({ taskId: t.id, status: s })}
                                    className={`text-[10px] font-medium px-2 py-1 rounded-full transition ${
                                      t.status === s ? orderStatusStyles[s] : 'bg-slate-50 text-slate-400 hover:bg-slate-100'
                                    }`}
                                  >
                                    {TASK_STATUS_LABELS[s]}
                                  </button>
                                ))}
                              </div>
                            ) : (
                              <span className={`text-[10px] font-medium px-2 py-1 rounded-full shrink-0 ${orderStatusStyles[t.status]}`}>
                                {TASK_STATUS_LABELS[t.status]}
                              </span>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </Card>
      )}

      {tab === 'Orders' && (
        <div className="space-y-4">
          <StatementWorkspace caseObj={c} view={ordersView} onView={setOrdersView} canEdit={canEdit} currentUser={currentUser!} onQuoteSaved={() => { setTab('Quotes'); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />
        </div>
      )}

      {tab === 'Contracts' && (
        <div className="space-y-4">
          {chosenContract
            ? <StatementWorkspace caseObj={c} lockTo={chosenContract} view={chosenContract} onView={() => {}} canEdit={canEdit} currentUser={currentUser!} onQuoteSaved={() => { setTab('Quotes'); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />
            : <Card className="p-8 text-center text-sm text-slate-500">No contract has been chosen yet. Open the Orders tab, pick the form the family agreed to and press <b>Make this the chosen contract</b>. It will then appear here and open first on Orders.<div><button type="button" onClick={() => setTab('Orders')} className="mt-3 rounded-md bg-[#3b4a35] px-4 py-2 text-sm font-semibold text-white">Go to Orders</button></div></Card>}
        </div>
      )}

      {tab === 'Orders' && ordersView === ORDERS_VIEW && (
        <div className="space-y-5 mt-4">
          {canEdit && (
            <Card className="p-4">
              <h3 className="text-sm font-medium text-slate-800 mb-3">Add an Order</h3>
              <div className="flex flex-wrap gap-2">
                {commonOrderItems.map((item) => (
                  <button
                    key={item}
                    onClick={() => addOrderMutation.mutate(item)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 border border-slate-200 rounded-md px-2.5 py-1.5 hover:bg-slate-50"
                  >
                    <Plus size={12} /> {item}
                  </button>
                ))}
              </div>
            </Card>
          )}

          <Card className="p-5">
            {orders.length === 0 ? (
              <div className="text-sm text-slate-400 text-center py-10 flex flex-col items-center gap-2">
                <Truck size={22} className="text-slate-300" />
                No orders tracked yet — flowers, doves, carriage, escorts, etc.
              </div>
            ) : (
              <>
                <div className="space-y-1">
                  {orders.map((o) => (
                    <div key={o.id} className="flex items-center gap-3 px-2 py-2.5 rounded-md hover:bg-slate-50 text-sm">
                      <div className="min-w-0 flex-1">
                        <div className="text-slate-800">{o.item}</div>
                        {o.confirmedAt && (
                          <div className="text-xs text-slate-400">Confirmed {format(parseISO(o.confirmedAt), 'MMM d, HH:mm')}</div>
                        )}
                        {o.orderedAt && !o.confirmedAt && (
                          <div className="text-xs text-slate-400">Ordered {format(parseISO(o.orderedAt), 'MMM d, HH:mm')}</div>
                        )}
                      </div>
                      {canEdit ? (
                        <div className="relative shrink-0">
                          <span className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 text-xs">$</span>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            defaultValue={o.price ?? ''}
                            placeholder="0.00"
                            onBlur={(e) => {
                              const val = e.target.value.trim()
                              const price = val ? Number(val) : undefined
                              if (price !== o.price) updateOrderPriceMutation.mutate({ orderId: o.id, price })
                            }}
                            className="w-24 pl-5 pr-2 py-1 border border-slate-200 rounded-md text-xs focus:outline-none focus:ring-2 focus:ring-[#b3925a]"
                          />
                        </div>
                      ) : (
                        o.price !== undefined && <span className="text-xs text-slate-500 shrink-0">{formatCurrency(o.price)}</span>
                      )}
                      <span className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full capitalize shrink-0 ${orderStatusStyles[o.status]}`}>
                        {o.status === 'pending' && <Clock size={11} />}
                        {o.status === 'confirmed' && <CheckCircle2 size={11} />}
                        {o.status}
                      </span>
                      {canEdit && (
                        <div className="flex gap-1.5 shrink-0">
                          {o.status !== 'confirmed' && o.status === 'pending' && (
                            <button
                              onClick={() => updateOrderMutation.mutate({ orderId: o.id, status: 'ordered' })}
                              className="text-xs font-medium text-amber-700 border border-amber-200 rounded-md px-2 py-1 hover:bg-amber-50"
                            >
                              Mark Ordered
                            </button>
                          )}
                          {o.status !== 'confirmed' && (
                            <button
                              onClick={() => updateOrderMutation.mutate({ orderId: o.id, status: 'confirmed' })}
                              className="text-xs font-medium text-emerald-700 border border-emerald-200 rounded-md px-2 py-1 hover:bg-emerald-50"
                            >
                              Mark Confirmed
                            </button>
                          )}
                          <button
                            onClick={() => { if (confirm(`Remove "${o.item}" from this case's orders?`)) deleteOrderMutation.mutate(o.id) }}
                            title="Remove this order — for when the family decides against it"
                            className="text-slate-400 hover:text-red-600 border border-slate-200 hover:border-red-200 rounded-md px-2 py-1"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {orders.some((o) => o.price !== undefined) && (
                  <div className="border-t border-slate-100 mt-3 pt-3 px-2">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium text-slate-700">Quote Total</span>
                      <span className="text-base font-semibold text-slate-900">
                        {formatCurrency(orders.reduce((sum, o) => sum + (o.price ?? 0), 0))}
                      </span>
                    </div>
                    <div className="text-xs text-slate-400 mt-1">Priced orders are kept in sync with the Quote below automatically.</div>
                  </div>
                )}
              </>
            )}
          </Card>

          {c.type === 'pre_need' && (
            <PreNeedPlanner
              contract={caseContract}
              gplItems={gplItems}
              canEdit={canEdit}
              disposition={c.disposition}
              onToggle={(item, lineId) => lineId
                ? caseContract && removeLineMutation.mutate({ lineItemId: lineId, contractId: caseContract.id })
                : addGplToQuoteMutation.mutate({ id: item.id, name: item.name, price: item.price })}
              onAddMany={async (items) => {
                for (const it of items) await api.addGplItemToQuote(caseId!, c.locationId, { id: it.id, name: it.name, price: it.price }, currentUser!)
                queryClient.invalidateQueries({ queryKey: ['contracts'] })
              }}
              onSetDisposition={(d) => setDispositionMutation.mutate(d)}
            />
          )}

          <QuoteBuilder
            caseObj={c}
            contract={caseContract}
            gplItems={gplItems}
            canEdit={canEdit}
            currentUser={currentUser!}
            onAddGplItem={(item) => addGplToQuoteMutation.mutate(item)}
            onAdjustLine={(lineItemId, amount) => caseContract && adjustLineMutation.mutate({ lineItemId, contractId: caseContract.id, amount })}
            onRemoveLine={(lineItemId) => caseContract && removeLineMutation.mutate({ lineItemId, contractId: caseContract.id })}
          />
        </div>
      )}

      {tab === 'Notes' && (
        <Card className="p-5">
          {canEdit && (
            <div className="mb-5 pb-5 border-b border-slate-100">
              <textarea
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                rows={3}
                placeholder="Add a note about this case…"
                className="w-full border border-slate-200 rounded-md p-3 text-sm focus:outline-none focus:ring-2 focus:ring-[#b3925a] resize-none"
              />
              <div className="flex flex-wrap items-center justify-between gap-2 mt-2">
                <DictateButton onText={(t) => setNoteText((prev) => appendChunk(prev, t))} />
                <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                  <input type="checkbox" checked={noteIsSpecialRequest} onChange={(e) => setNoteIsSpecialRequest(e.target.checked)} className="accent-[#3b4a35]" />
                  <AlertTriangle size={12} className="text-amber-500" /> Special Request — also show on TV Board
                </label>
                <button
                  onClick={() => noteText.trim() && addNoteMutation.mutate(noteText.trim())}
                  disabled={!noteText.trim() || addNoteMutation.isPending}
                  className="text-sm font-medium bg-[#3b4a35] text-white rounded-md px-4 py-1.5 hover:bg-[#4d5f45] transition disabled:opacity-50"
                >
                  Add Note
                </button>
              </div>
            </div>
          )}
          <div className="space-y-4">
            {notes.slice().sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)).map((n) => (
              <div key={n.id} className={`border-b border-slate-50 last:border-0 pb-4 last:pb-0 ${n.isSpecialRequest ? 'bg-amber-50 -mx-2 px-2 pt-2 rounded-md' : ''}`}>
                <div className="flex items-center gap-2 text-xs text-slate-500 mb-1">
                  {n.pinned && <Pin size={12} className="text-amber-500" />}
                  {n.isSpecialRequest && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-medium text-amber-700 bg-amber-100 rounded-full px-2 py-0.5">
                      <AlertTriangle size={10} /> Special Request
                    </span>
                  )}
                  <span className="font-medium text-slate-700">{n.authorName}</span>
                  <span>· {format(parseISO(n.createdAt), 'MMM d, HH:mm')}</span>
                </div>
                {editingNoteId === n.id ? (
                  <div className="space-y-2">
                    <textarea value={editingNoteText} onChange={(e) => setEditingNoteText(e.target.value)} rows={3}
                      className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm" />
                    <div className="flex gap-2">
                      <button type="button" disabled={!editingNoteText.trim() || updateNoteMutation.isPending}
                        onClick={() => updateNoteMutation.mutate({ id: n.id, patch: { body: editingNoteText.trim() } })}
                        className="text-sm rounded-md bg-[#3b4a35] text-white px-3 py-1.5 disabled:opacity-50">Save</button>
                      <button type="button" onClick={() => setEditingNoteId(null)} className="text-sm rounded-md border border-slate-300 px-3 py-1.5 text-slate-600">Cancel</button>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-slate-800">{n.body}</p>
                )}
                {canEdit && editingNoteId !== n.id && (
                  <div className="flex items-center gap-4 mt-1.5 text-xs">
                    <button type="button" onClick={() => { setEditingNoteId(n.id); setEditingNoteText(n.body) }}
                      className="inline-flex items-center gap-1 text-slate-500 hover:text-slate-800"><Pencil size={12} /> Edit</button>
                    <button type="button" disabled={updateNoteMutation.isPending}
                      onClick={() => updateNoteMutation.mutate({ id: n.id, patch: { isSpecialRequest: !n.isSpecialRequest } })}
                      className={`inline-flex items-center gap-1 ${n.isSpecialRequest ? 'text-slate-500 hover:text-slate-800' : 'text-amber-700 hover:text-amber-900 font-medium'}`}>
                      <AlertTriangle size={12} /> {n.isSpecialRequest ? 'Remove Special Request' : 'Make this a Special Request (show on TV Board)'}
                    </button>
                  </div>
                )}
              </div>
            ))}
            {notes.length === 0 && <div className="text-sm text-slate-400 text-center py-6">No notes yet.</div>}
          </div>
        </Card>
      )}

      {tab === 'Documents' && !previewTemplate && (
        <div className="space-y-5">
          <Card className="p-5">
            <PrintCenter caseObj={c} canEdit={canEdit} currentUser={currentUser!} onOpenForm={(k) => setPreviewTemplate(k)} onGoTo={(t) => { setTab(t); window.scrollTo({ top: 0, behavior: 'smooth' }) }} />
          </Card>
          {canEdit && (
            <Card className="p-4">
              <h3 className="text-sm font-medium text-slate-800 mb-3">Add a Document</h3>
              <div className="flex flex-wrap items-center gap-3 mb-4">
                <select
                  value={uploadCategory}
                  onChange={(e) => setUploadCategory(e.target.value as CaseDocument['category'])}
                  className="border border-slate-200 rounded-md px-2.5 py-1.5 text-sm"
                >
                  {Object.entries(docCategoryLabels).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                </select>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 border border-slate-200 rounded-md px-3 py-1.5 hover:bg-slate-50"
                >
                  <Upload size={13} /> Upload File
                </button>
                <input ref={fileInputRef} type="file" className="hidden" onChange={handleFileSelected} />
                <span className="text-xs text-slate-400">Stored in-session only until Supabase Storage is connected</span>
              </div>
              <p className="text-[11px] text-slate-400">
                To send a form for signature, open it from the Print center above — "Send for Signature" appears in the preview. Signed copies are filed here automatically.
              </p>
            </Card>
          )}

          <SignaturesCard caseObj={c} canEdit={canEdit} currentUser={currentUser!} />
          {signingDoc && currentUser && (
            <SignDialog caseObj={c} documentName={signingDoc.name.replace(/\.pdf$/i, '')} currentUser={currentUser} onClose={() => setSigningDoc(null)}
              getPdf={async () => { const r = await fetch(await api.getDocumentSignedUrl(signingDoc.url)); if (!r.ok) throw new Error('Could not open that file.'); return r.blob() }} />
          )}

          <Card className="p-5">
            {documents.length === 0 ? (
              <div className="text-sm text-slate-400 text-center py-10 flex flex-col items-center gap-2">
                <FileText size={22} className="text-slate-300" />
                No documents yet.
              </div>
            ) : (
              <div className="space-y-1">
                {documents.map((d) => (
                  <div key={d.id} className="flex items-center gap-3 px-2 py-2.5 rounded-md hover:bg-slate-50 text-sm">
                    <FileText size={16} className="text-slate-400 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="text-slate-800 truncate">{d.name}</div>
                      <div className="text-xs text-slate-400">{docCategoryLabels[d.category]} · {format(parseISO(d.uploadedAt), 'MMM d, yyyy HH:mm')}</div>
                    </div>
                    {d.url && (
                      <button
                        onClick={async () => window.open(await api.getDocumentSignedUrl(d.url), '_blank')}
                        className="text-xs font-medium text-[#3b4a35] hover:underline px-2"
                      >
                        View
                      </button>
                    )}
                    {canEdit && d.url && /\.pdf$/i.test(d.url) && (
                      <button onClick={() => setSigningDoc(d)} title="Send for signature" className="text-slate-400 hover:text-[#3b4a35] p-1"><FileSignature size={14} /></button>
                    )}
                    {canEdit && vendors.length > 0 && (
                      <button
                        onClick={() => setSendingDocId(d.id)}
                        title="Send to Vendor"
                        className="text-slate-400 hover:text-[#3b4a35] p-1"
                      >
                        <Send size={14} />
                      </button>
                    )}
                    {canEdit && (
                      <button onClick={() => deleteDocumentMutation.mutate(d.id)} className="text-slate-300 hover:text-red-500 p-1">
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      )}

      {tab === 'Documents' && previewTemplate && !location && (
        <Card className="p-5 border-amber-300 bg-amber-50">
          <div className="text-sm text-amber-800 font-medium mb-2">Couldn't load this case's location details.</div>
          <div className="text-xs text-amber-700 font-mono space-y-1">
            <div>Case's locationId: {c.locationId || '(empty)'}</div>
            <div>Locations loaded: {allLocations.length}</div>
            <div>Available location IDs: {allLocations.map((l) => l.id).join(', ') || '(none)'}</div>
          </div>
          <button onClick={() => setPreviewTemplate(null)} className="mt-3 text-sm text-amber-700 underline">
            ← Back to documents
          </button>
        </Card>
      )}

      {tab === 'Documents' && previewTemplate && location && (
        <div>
          <div className="no-print flex items-center justify-between mb-4">
            <button onClick={() => setPreviewTemplate(null)} className="text-sm text-slate-500 hover:text-slate-800">
              ← Back to documents
            </button>
            <div className="flex gap-2">
              <button onClick={() => window.print()} className="inline-flex items-center gap-1.5 bg-[#3b4a35] text-white text-sm font-medium px-3.5 py-2 rounded-md hover:bg-[#4d5f45] transition">
                <Printer size={15} /> Print
              </button>
              <button onClick={() => handleSaveGenerated(previewTemplate)} className="text-sm font-medium text-slate-600 border border-slate-200 rounded-md px-3.5 py-2 hover:bg-slate-50">
                Save to Documents
              </button>
              {vendors.length > 0 && (
                <button
                  onClick={() => handleSendGeneratedToVendor(previewTemplate)}
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 border border-slate-200 rounded-md px-3.5 py-2 hover:bg-slate-50"
                >
                  <Send size={15} /> Send to Vendor
                </button>
              )}
              {canEdit && (
                <button
                  onClick={() => setSigning(templateLabels[previewTemplate])}
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-[#3b4a35] border border-[#3b4a35]/30 rounded-md px-3.5 py-2 hover:bg-[#3b4a35]/5"
                >
                  <FileSignature size={15} /> Send for Signature
                </button>
              )}
            </div>
          </div>
          {signing && currentUser && (
            <SignDialog caseObj={c} documentName={signing} currentUser={currentUser} onClose={() => setSigning(null)}
              getPdf={async () => { const { pdfFromElement } = await import('@/lib/pdfGenerator'); if (!formPreviewRef.current) throw new Error('Open the form first.'); return pdfFromElement(formPreviewRef.current) }} />
          )}
          <div className="print-target doc-fit" ref={formPreviewRef}>
            <Card className="p-8 max-w-2xl print:max-w-none print:border-0 print:shadow-none print:p-0 print:rounded-none">
              {previewTemplate === 'release' && <ReleaseAuthorizationForm c={c} />}
              {previewTemplate === 'embalming' && <EmbalmingAuthorizationForm c={c} />}
              {previewTemplate === 'preneed' && <PreneedDisclosureForm c={c} locationLicense={location.licenseNumber ?? ''} />}
              {previewTemplate === 'first_call' && <FirstCallForm c={c} />}
              {previewTemplate === 'vital_sheet' && <VitalSheetForm c={c} ssn={vitalSsn} />}
            </Card>
          </div>
        </div>
      )}

      {tab === 'Media' && (
        <Card className="p-5"><FamilyMedia caseId={c.id} canEdit={canEdit} currentUser={currentUser!} /></Card>
      )}

      {tab === 'Quotes' && (
        <Card className="p-5"><CaseQuotes caseObj={c} canEdit={canEdit} currentUser={currentUser!} onGoToOrders={() => setTab('Orders')} /></Card>
      )}

      {tab === 'Emails' && (
        <Card className="p-5">
          {composeOpen && <ComposeEmail {...composeOpen} caseId={caseId} onClose={() => setComposeOpen(null)} />}
          {canEdit && (
            <div className="mb-3 flex justify-end">
              <button
                onClick={() => setComposeOpen({ to: c.contacts.find((ct) => ct.isPrimary)?.email ?? c.contacts[0]?.email ?? '', subject: `${c.decedent.firstName} ${c.decedent.lastName}` })}
                className="inline-flex items-center gap-2 rounded-lg bg-[#3b4a35] px-4 py-2 text-sm font-semibold text-white hover:bg-[#4d5f45]"
              >
                <Mail size={15} /> {language === 'es' ? 'Escribir a la familia' : 'Email the family'}
              </button>
            </div>
          )}
          {caseEmails.length === 0 ? (
            <div className="text-sm text-slate-400 text-center py-10 flex flex-col items-center gap-2">
              <Mail size={22} className="text-slate-300" />
              No emails matched to this case yet.
            </div>
          ) : (
            <div className="space-y-1">
              {caseEmails.map((email) => (
                <CaseEmailRow key={email.id} email={email} caseId={caseId!} canEdit={canEdit} currentUser={currentUser!} />
              ))}
            </div>
          )}
          <p className="text-[11px] text-slate-400 mt-4 pt-3 border-t border-slate-100">
            Synced from the funeral home's shared email (Outlook). Unmatched or uncertain emails are held for review in the Email Inbox screen rather than filed here automatically.
          </p>
        </Card>
      )}

      {tab === 'Financials' && (
        <Card className="p-5">
          {caseContract ? (
            <div>
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-sm font-medium text-slate-800">Contract</h3>
                <span className="text-xs text-slate-500 capitalize">{caseContract.status}</span>
              </div>
              <table className="w-full text-sm mb-4">
                <tbody>
                  {caseContract.lineItems.map((li) => (
                    <tr key={li.id} className="border-b border-slate-50 last:border-0">
                      <td className="py-2 text-slate-700">{li.name}{li.source === 'statement' && <span className="ml-2 text-[10px] text-slate-400">from statement</span>}</td>
                      <td className="py-2 text-slate-500 text-right w-16">×{li.quantity}</td>
                      <td className="py-2 text-slate-900 text-right w-28">{formatCurrency(li.unitPrice * li.quantity)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex justify-end text-sm space-y-1 flex-col items-end">
                <div className="text-slate-500">Subtotal: {formatCurrency(caseContract.subtotal)}</div>
                <div className="text-slate-500">Tax: {formatCurrency(caseContract.taxTotal)}</div>
                <div className="font-semibold text-slate-900 text-base">Total: {formatCurrency(caseContract.total)}</div>
                <div className="text-emerald-600">Paid: {formatCurrency(caseContract.amountPaid)}</div>
                <div className="text-red-500">Balance: {formatCurrency(caseContract.total - caseContract.amountPaid)}</div>
              </div>
              <div className="border-t border-slate-100 mt-5 pt-4">
                <h4 className="text-sm font-medium text-slate-800 mb-2">Payments</h4>
                <PaymentsPanel caseObj={c} contract={caseContract} canEdit={canEdit} currentUser={currentUser!} autoOpen={payTick} />
              </div>
            </div>
          ) : (
            <div className="text-sm text-slate-500 text-center py-10">No contract yet — it is created when items are chosen on the Orders tab.<div><button type="button" onClick={() => setTab('Orders')} className="mt-3 text-sm font-medium bg-[#3b4a35] text-white rounded-md px-4 py-2">Go to Orders and choose items</button></div></div>
          )}
        </Card>
      )}
    </div>
    <div className="no-print">
      <ActivityPanel caseId={caseId} title="Case Activity" />
      {currentUser && canViewAuditLog(currentUser.role) && (
        <details className="mt-3 rounded-md border border-slate-200 bg-white p-3">
          <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-slate-500">Detailed change history</summary>
          <div className="mt-3"><ChangeHistory caseId={caseId} compact /></div>
        </details>
      )}
    </div>
    </div>

    {sendingDocId && (
      <SendToVendorModal
        docName={documents.find((d) => d.id === sendingDocId)?.name ?? ''}
        docPath={documents.find((d) => d.id === sendingDocId)?.url ?? ''}
        vendors={vendors}
        suggestedCategory={suggestVendorCategory(documents.find((d) => d.id === sendingDocId)?.name)}
        onCancel={() => setSendingDocId(null)}
      />
    )}
    </>
  )
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-slate-400 capitalize">{label}</dt>
      <dd className="text-slate-800 capitalize">{value}</dd>
    </div>
  )
}

function SendToVendorModal({
  docName, docPath, vendors, suggestedCategory, onCancel,
}: {
  docName: string
  docPath: string
  vendors: Vendor[]
  suggestedCategory?: VendorCategory
  onCancel: () => void
}) {
  const [vendorId, setVendorId] = useState<string | null>(null)
  const [method, setMethod] = useState<'email' | 'text'>('email')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sortedVendors = suggestedCategory
    ? [...vendors].sort((a, b) => (a.category === suggestedCategory ? -1 : 0) - (b.category === suggestedCategory ? -1 : 0))
    : vendors
  const vendor = vendors.find((v) => v.id === vendorId)
  const canSend = vendor && (method === 'email' ? !!vendor.email : !!vendor.phone)

  async function handleSend() {
    if (!vendor) return
    setSending(true)
    setError(null)
    try {
      const link = await api.getDocumentSignedUrl(docPath)
      if (method === 'email') {
        const subject = `${docName} — from ${getCompanyName()}`
        const body = `Hello,\n\nPlease find the document "${docName}" here (link expires in 7 days):\n${link}\n\nThank you,\n${getCompanyName()}`
        window.location.href = `mailto:${vendor.email ?? ''}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
      } else {
        await api.notifyFamilySms(vendor.phone!, `This is ${getCompanyName()}. Please see "${docName}" here: ${link}`)
      }
      onCancel()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate a link for this document.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50 p-4">
      <Card className="p-5 w-full max-w-sm">
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-sm font-semibold text-slate-800">Send to Vendor</h3>
          <button onClick={onCancel} className="text-slate-400 hover:text-slate-600"><X size={16} /></button>
        </div>
        <p className="text-xs text-slate-400 mb-3">
          {docName} — a working link to this document (7-day access), not an attachment; the vendor clicks it to get the file.
        </p>
        <div className="flex gap-2 mb-3">
          <button
            onClick={() => setMethod('email')}
            className={`flex-1 text-xs font-medium px-2.5 py-1.5 rounded-md border ${method === 'email' ? 'bg-[#3b4a35] text-white border-[#3b4a35]' : 'text-slate-600 border-slate-200 hover:bg-slate-50'}`}
          >
            Email
          </button>
          <button
            onClick={() => setMethod('text')}
            className={`flex-1 text-xs font-medium px-2.5 py-1.5 rounded-md border ${method === 'text' ? 'bg-[#3b4a35] text-white border-[#3b4a35]' : 'text-slate-600 border-slate-200 hover:bg-slate-50'}`}
          >
            Text
          </button>
        </div>
        <div className="space-y-1 max-h-56 overflow-y-auto border border-slate-100 rounded-md mb-4">
          {sortedVendors.map((v) => (
            <button
              key={v.id}
              onClick={() => setVendorId(v.id)}
              className={`w-full text-left px-3 py-2 text-sm flex items-center justify-between ${vendorId === v.id ? 'bg-[#3b4a35]/10' : 'hover:bg-slate-50'}`}
            >
              <span>
                <span className="text-slate-800">{v.name}</span>
                <span className="text-slate-400 ml-2 text-xs capitalize">{v.category.replace('_', ' ')}</span>
                {v.category === suggestedCategory && (
                  <span className="ml-2 text-[10px] font-medium text-[#3b4a35] bg-[#3b4a35]/10 rounded-full px-1.5 py-0.5">Suggested</span>
                )}
              </span>
              {method === 'email' && !v.email && <span className="text-[10px] text-amber-600">no email on file</span>}
              {method === 'text' && !v.phone && <span className="text-[10px] text-amber-600">no phone on file</span>}
            </button>
          ))}
        </div>
        {error && <div className="text-xs text-red-600 bg-red-50 border border-red-100 rounded-md px-3 py-2 mb-3">{error}</div>}
        <div className="flex justify-end gap-2">
          <button onClick={onCancel} className="text-sm font-medium text-slate-600 border border-slate-200 rounded-md px-3.5 py-2 hover:bg-slate-50">Cancel</button>
          <button
            onClick={handleSend}
            disabled={!canSend || sending}
            className="text-sm font-medium bg-[#3b4a35] text-white rounded-md px-3.5 py-2 hover:bg-[#4d5f45] disabled:opacity-50"
          >
            {sending ? 'Sending…' : method === 'email' ? 'Open Email' : 'Send Text'}
          </button>
        </div>
      </Card>
    </div>
  )
}
