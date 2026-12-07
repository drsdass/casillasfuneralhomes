import { NavLink, Outlet, useNavigate, useLocation } from 'react-router-dom'
import {
  Phone,
  LayoutDashboard, FolderKanban, CalendarDays, Receipt,
  Settings, Building2, ChevronDown, Truck, LogOut, BarChart3, Tv, Mail, Users, MessageCircle,
  Music2, Volume2, VolumeX, X, FileText, Users2, MapPin, Menu, Smartphone, Sparkles, LayoutGrid, Bell, BookHeart, CalendarPlus,
} from 'lucide-react'
import { useSession } from '@/context/SessionContext'
import { brandFor } from '@/lib/company'
import { useState, useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { visibleNavKeys, canViewAllLocations } from '@/lib/permissions'
import { useWorkflowFor } from '@/lib/useWorkflow'
import { isCaseDone, isPreNeed } from '@/lib/caseDone'
import { ROLE_LABELS } from '@/types'
import { playMessageChime, isMessageSoundEnabled, setMessageSoundEnabled } from '@/lib/notificationSound'
import { HelpButton } from './HelpButton'
import { LanguageToggle } from '@/components/layout/LanguageToggle'
import { useLanguage } from '@/i18n/LanguageContext'
import { useEasyView } from '@/context/EasyViewContext'
import { VoiceNoteButton } from '@/components/ui/VoiceNote'
import { PresenceHeartbeat, WhoIsOnline } from '@/components/presence/Presence'
import { NotificationSettingsModal, useNotificationPrefs } from '@/components/presence/NotificationSettings'
import { isPushOn } from '@/lib/push'
import { NewEmailAlerts } from '@/components/layout/NewEmailAlerts'

// New-email pop-ups poll the database every 30 s per person. Switched off to keep the system fast; mail still lands in the Inbox.
const EMAIL_POPUPS_ON = false
import { BrandLogo } from '@/components/ui/BrandLogo'

const allNavItems = [
  { key: 'dashboard', to: '/', label: 'nav.dashboard', icon: LayoutDashboard, end: true },
  { key: 'cases', to: '/cases', label: 'nav.cases', icon: FolderKanban, end: false },
  { key: 'quotes', to: '/quotes', label: 'nav.quotes', icon: FileText, end: false },
  { key: 'families', to: '/families', label: 'nav.families', icon: Users2, end: false },
  { key: 'custody', to: '/custody', label: 'nav.custody', icon: Truck, end: false },
  { key: 'driver', to: '/driver', label: 'nav.driver', icon: Smartphone, end: false },
  { key: 'calendar', to: '/calendar', label: 'nav.calendar', icon: CalendarDays, end: false },
  { key: 'staff-schedule', to: '/staff-schedule', label: 'nav.staffSchedule', icon: Users, end: false },
  { key: 'music', to: '/music', label: 'nav.music', icon: Music2, end: false },
  { key: 'messages', to: '/messages', label: 'nav.messages', icon: MessageCircle, end: false },
  { key: 'inbox', to: '/inbox', label: 'nav.inbox', icon: Mail, end: false },
  { key: 'obituaries', to: '/obituary-manager', label: 'nav.obituaries', icon: BookHeart, end: false },
  { key: 'site-events', to: '/site-events', label: 'nav.siteEvents', icon: CalendarPlus, end: false },
  { key: 'financials', to: '/financials', label: 'nav.financials', icon: Receipt, end: false },
  { key: 'reports', to: '/reports', label: 'nav.reports', icon: BarChart3, end: false },
  { key: 'board', to: '/board', label: 'nav.board', icon: Tv, end: false },
  { key: 'admin', to: '/admin', label: 'nav.admin', icon: Settings, end: false },
  { key: 'invoices', to: '/invoices', label: 'nav.invoices', icon: Receipt, end: false },
]

const NAV_GROUP: Record<string, string> = {
  cases: 'Cases', quotes: 'Cases', families: 'Cases', custody: 'Cases', driver: 'Cases',
  obituaries: 'Cases', 'site-events': 'Cases',
  calendar: 'Schedule', music: 'Schedule', 'staff-schedule': 'Schedule', messages: 'Schedule', inbox: 'Schedule',
  financials: 'Business', reports: 'Business', board: 'Business', invoices: 'Business', admin: 'Business',
}
const EASY_NAV = ['dashboard', 'cases', 'quotes', 'families', 'custody', 'driver', 'calendar', 'music', 'messages', 'invoices']

export default function AppShell() {
  const { easy, toggle: toggleEasy } = useEasyView()
  const { currentUser, activeLocationId, setActiveLocationId, accessibleLocations, logout, organizations, activeOrg, switchOrg } = useSession()
  const { t, language } = useLanguage()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const onFirstCall = pathname.endsWith('/first-call')
  const queryClient = useQueryClient()
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false) // phone: the sidebar is a slide-over drawer
  useEffect(() => { setMenuOpen(false) }, [pathname])
  const [soundOn, setSoundOn] = useState(isMessageSoundEnabled())
  const [toast, setToast] = useState<{ senderName: string; body: string } | null>(null)
  const [notifOpen, setNotifOpen] = useState(false)
  const { prefs: notifPrefs } = useNotificationPrefs()
  const messagesQuiet = !notifPrefs.onDuty || !notifPrefs.notifyMessage // off duty: no pop-ups or sounds

  const { data: conversations = [] } = useQuery({
    queryKey: ['conversations', currentUser?.id],
    queryFn: () => api.getConversations(currentUser!.id),
    enabled: !!currentUser,
  })
  const { data: allStaff = [] } = useQuery({ queryKey: ['staff'], queryFn: api.getStaff, enabled: !!currentUser })
  // Red count on "Cases": how many open cases still have something missing (flashes when any is urgent).
  const workflowFor = useWorkflowFor()
  const seesAll = !!currentUser // every location of the company is shown to everyone
  const { data: navCases = [] } = useQuery({ queryKey: ['cases', seesAll ? 'all' : activeLocationId], queryFn: () => api.getCases(seesAll ? undefined : activeLocationId), enabled: !!currentUser })
  const needing = navCases.filter((c) => !isCaseDone(c) && !isPreNeed(c) && !c.caseNumber.startsWith('PRACTICE-')).map(workflowFor).filter((w) => !w.allDone)
  const needCount = needing.length
  const needUrgent = needing.some((w) => w.urgentCount > 0)
  const unreadCount = conversations.reduce((sum, c) => sum + c.unreadCount, 0)

  // Ask once for OS-level notification permission — this is what lets a
  // message reach someone even when they're in a different browser tab or
  // app entirely, not just this one. The in-app toast below works
  // regardless of whether permission is ever granted.
  useEffect(() => {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission()
    }
  }, [])

  // Keeps the sidebar badge live even when the user isn't on the Messages
  // page, and is also where the pop-up + chime + OS notification actually
  // fire from — this runs everywhere in the app, not just on /messages.
  useEffect(() => {
    if (!currentUser) return
    const unsubscribe = api.subscribeToMessages(currentUser.id, (newMessage) => {
      queryClient.invalidateQueries({ queryKey: ['conversations', currentUser.id] })
      queryClient.invalidateQueries({ queryKey: ['conversation-messages'] })

      // Only notify for a conversation I'm actually part of, and not for
      // my own outgoing messages echoing back through the subscription
      // (it has no server-side filter — see subscribeToMessages).
      if (!newMessage || newMessage.senderId === currentUser.id) return
      const inMyConversation = conversations.some((c) => c.id === newMessage.conversationId)
      if (!inMyConversation) return

      const sender = allStaff.find((s) => s.id === newMessage.senderId)
      const senderName = sender?.name ?? t('common.someone')

      if (messagesQuiet) return
      playMessageChime() // no-ops internally if the user has muted it

      // Always show the in-app toast — this is the "pop up should always
      // do something" part, regardless of OS notification permission.
      setToast({ senderName, body: newMessage.body })
      setTimeout(() => setToast(null), 6000)

      // Layer an OS-level notification on top when we can — reaches
      // someone even if this tab isn't the one they're looking at.
      if (!isPushOn() && 'Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
        new Notification(t('common.newMessageFrom', { name: senderName }), { body: newMessage.body, icon: '/casillas-logo.png' })
      }
    })
    return unsubscribe
  }, [currentUser, queryClient, allStaff, conversations, messagesQuiet])

  if (!currentUser) return null // RequireAuth guarantees this won't render, but keeps TS happy

  const navItems = allNavItems
    .filter((item) => visibleNavKeys(currentUser).includes(item.key))
    .filter((item) => !easy || EASY_NAV.includes(item.key))
  const activeLocation = accessibleLocations.find((l) => l.id === activeLocationId)

  function handleLogout() {
    logout()
    navigate('/login', { replace: true })
  }

  return (
    <div className="flex h-[100dvh] bg-slate-50 text-slate-900">
      {/* Phone: dim the page behind the open menu */}
      {menuOpen && <div className="fixed inset-0 bg-black/40 z-30 lg:hidden" onClick={() => setMenuOpen(false)} />}
      {/* Sidebar — always visible on a computer; a slide-over drawer on a phone */}
      <aside className={`app-side fixed inset-y-0 left-0 z-40 w-64 shrink-0 bg-[#3b4a35] text-slate-100 flex flex-col transition-transform lg:static lg:translate-x-0 ${menuOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="px-5 py-5 border-b border-white/10 flex items-center gap-3">
          {!activeOrg || brandFor(activeOrg.name).key === 'casillas' ? (
            <>
              <BrandLogo on={/^sanders/i.test(activeOrg?.name ?? '') ? 'white' : 'dark'} name={activeOrg?.name} className="h-10 w-auto shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-lg font-display font-semibold tracking-tight">Casillas OS</div>
                <div className="text-xs text-slate-300">{activeOrg?.name ?? 'Casillas Funeral Home'}</div>
              </div>
            </>
          ) : (
            <div className="flex-1 min-w-0">
              <BrandLogo on={/^sanders/i.test(activeOrg?.name ?? '') ? 'white' : 'dark'} name={activeOrg.name} className="h-14 w-auto max-w-full" />
            </div>
          )}
          <button onClick={() => setMenuOpen(false)} className="lg:hidden text-slate-300 hover:text-white" aria-label="Close menu"><X size={20} /></button>
        </div>

        {/* Company switcher — only for admins who may work in more than one company */}
        {organizations.length > 1 && (
          <div className="px-3 pt-3">
            <div className="px-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-300/70">Company</div>
            <div className="flex rounded-md bg-white/5 p-0.5">
              {organizations.map((o) => (
                <button
                  key={o.id}
                  onClick={() => { if (o.id !== activeOrg?.id) switchOrg(o.id) }}
                  className={`flex-1 truncate rounded px-2 py-1.5 text-sm transition ${o.id === activeOrg?.id ? 'bg-[#b3925a] text-[#2b3327] font-semibold' : 'text-slate-200 hover:bg-white/10'}`}
                  title={o.name}
                >
                  {o.name.replace(/\s*Funeral Home$/i, '')}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Location switcher */}
        {accessibleLocations.length > 0 && (
          <div className="relative px-3 py-3 border-b border-white/10">
            <button
              onClick={() => setSwitcherOpen((s) => !s)}
              className="w-full flex items-center justify-between gap-2 rounded-md bg-white/5 hover:bg-white/10 px-3 py-2 text-sm transition"
            >
              <span className="flex items-center gap-2 truncate">
                <Building2 size={16} className="shrink-0 text-slate-300" />
                <span className="truncate">{activeLocation?.name ?? 'Select location'}</span>
              </span>
              <ChevronDown size={14} className="shrink-0 text-slate-300" />
            </button>
            {switcherOpen && (
              <div className="absolute left-3 right-3 mt-1 rounded-md bg-white text-slate-800 shadow-lg overflow-hidden z-20">
                {accessibleLocations.map((loc) => (
                  <button
                    key={loc.id}
                    onClick={() => { setActiveLocationId(loc.id); setSwitcherOpen(false) }}
                    className={`w-full text-left px-3 py-2 text-sm hover:bg-slate-100 ${loc.id === activeLocationId ? 'bg-slate-100 font-medium' : ''}`}
                  >
                    {loc.name}
                    <div className="text-xs text-slate-300">{loc.city}, {loc.state}</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Nav */}
        <nav className="flex-1 min-h-0 overflow-y-auto px-3 py-4 space-y-1">
          {navItems.map(({ key, to, label, icon: Icon, end }, i) => (
            <div key={key}>
            {!easy && NAV_GROUP[key] && NAV_GROUP[key] !== NAV_GROUP[navItems[i - 1]?.key] && (
              <div className="px-3 pt-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-300/70">{NAV_GROUP[key]}</div>
            )}
            <NavLink
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex items-center gap-3 rounded-md px-3 py-3 lg:py-1.5 text-sm transition ${
                  isActive ? 'bg-[#b3925a] text-[#2b3327] font-medium' : 'text-slate-200 hover:bg-white/10'
                }`
              }
            >
              <Icon size={17} />
              <span className="flex-1">{easy && key === 'dashboard' ? (language === 'es' ? 'Hoy' : 'Today') : t(label)}</span>
              {key === 'cases' && needCount > 0 && (
                <span title={`${needCount} open case${needCount === 1 ? '' : 's'} with something missing`} className={`text-[10px] font-semibold bg-red-500 text-white rounded-full h-4 min-w-[16px] px-1 flex items-center justify-center ${needUrgent ? 'wf-flash wf-blink' : ''}`}>
                  {needCount}
                </span>
              )}
              {key === 'messages' && unreadCount > 0 && (
                <span className="text-[10px] font-semibold bg-red-500 text-white rounded-full h-4 min-w-[16px] px-1 flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </NavLink>
            </div>
          ))}
        </nav>

        {/* User */}
        <div className="px-3 py-4 border-t border-white/10">
          <div className="flex items-center gap-3 mb-3">
            <div
              className="h-8 w-8 rounded-full flex items-center justify-center text-xs font-semibold text-white shrink-0"
              style={{ backgroundColor: currentUser.avatarColor ?? '#5a6f88' }}
            >
              {currentUser.name.split(' ').map((n) => n[0]).join('')}
            </div>
            <div className="min-w-0">
              <div className="text-sm font-medium truncate">{currentUser.name}</div>
              <div className="text-xs text-slate-300 truncate">{ROLE_LABELS[currentUser.role]}</div>
            </div>
          </div>
          <button
            onClick={() => { setNotifOpen(true); setMenuOpen(false) }}
            className="w-full flex items-center gap-2 text-xs text-slate-300 hover:text-white hover:bg-white/10 rounded-md px-2 py-1.5 transition mb-0.5"
          >
            <Bell size={13} /> My notifications
            <span className={`ml-auto h-2 w-2 rounded-full ${notifPrefs.onDuty ? 'bg-blue-400' : 'border border-slate-400'}`} />
          </button>
          <button
            onClick={handleLogout}
            className="w-full flex items-center gap-2 text-xs text-slate-300 hover:text-white hover:bg-white/10 rounded-md px-2 py-1.5 transition"
          >
            <LogOut size={13} /> {t('nav.logout')}
          </button>
        </div>
      </aside>

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 shrink-0 border-b border-slate-200 bg-white flex items-center px-3 sm:px-6 justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <button onClick={() => setMenuOpen(true)} className="lg:hidden h-10 w-10 -ml-1 flex items-center justify-center rounded-md text-slate-600 hover:bg-slate-100" aria-label="Menu">
              <Menu size={22} />
            </button>
            {organizations.length > 1 && activeOrg && (
              <span className="shrink-0 rounded-full bg-[#3b4a35] px-3 py-1 text-xs font-semibold text-white" title="The company you are working in"><span className="sm:hidden">{activeOrg.name.replace(/\s*Funeral Home$/i, '')}</span><span className="hidden sm:inline">{activeOrg.name}</span></span>
            )}
            <div className="hidden md:block text-sm text-slate-500 truncate">
              {new Date().toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 sm:gap-4">
            <WhoIsOnline />
            <HelpButton />
            {visibleNavKeys(currentUser).includes('cases') && <VoiceNoteButton />}
            <button
              onClick={toggleEasy}
              title={easy ? 'Go back to the full screens' : 'Bigger text, fewer menus, simple home'}
              aria-label={easy ? 'Full view' : 'Easy view'}
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm font-medium px-2.5 sm:px-3 h-10 sm:h-9 rounded-md border transition ${easy ? 'border-[#b3925a] bg-[#b3925a]/15 text-[#5b4524]' : 'border-slate-300 text-slate-600 hover:bg-slate-50'}`}
            >
              {easy ? <LayoutGrid size={15} /> : <Sparkles size={15} />}
              <span className="hidden sm:inline">{easy ? (language === 'es' ? 'Vista completa' : 'Full view') : (language === 'es' ? 'Vista fácil' : 'Easy view')}</span>
            </button>
            {!onFirstCall && (
              <button
                onClick={() => navigate('/cases/first-call')}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap bg-[#3b4a35] text-white text-sm font-medium px-3 h-10 sm:h-auto sm:py-1.5 rounded-md hover:bg-[#4d5f45] transition"
              >
                <Phone size={15} /> <span className="hidden sm:inline">First Call</span><span className="sm:hidden">Call</span>
              </button>
            )}
            <a
              href="https://www.icloud.com/find"
              target="_blank"
              rel="noopener noreferrer"
              title="Track vehicles (opens Apple Find My — logs in with whatever Apple ID this browser is already signed into, same as any bookmark)"
              className="hidden sm:block text-slate-400 hover:text-slate-600 transition"
            >
              <MapPin size={16} />
            </a>
            <button
              onClick={() => { const next = !soundOn; setSoundOn(next); setMessageSoundEnabled(next) }}
              title={soundOn ? 'Message sound on — click to mute' : 'Message sound muted — click to unmute'}
              className="hidden sm:block text-slate-400 hover:text-slate-600 transition"
            >
              {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
            </button>
            <LanguageToggle variant="dark" />
            {accessibleLocations.length > 0 && (
              <div className="hidden 2xl:block text-sm text-slate-500">
                {accessibleLocations.length} {t('nav.locationsAccessible')}
              </div>
            )}
          </div>
        </header>
        <main className="flex-1 overflow-y-auto p-3 sm:p-6">
          <Outlet />
        </main>
      </div>

      <PresenceHeartbeat />
      {notifOpen && <NotificationSettingsModal onClose={() => setNotifOpen(false)} />}
      {EMAIL_POPUPS_ON && visibleNavKeys(currentUser).includes('inbox') && <NewEmailAlerts userId={currentUser.id} orgs={organizations.map((o) => ({ id: o.id, name: o.name }))} activeOrgId={activeOrg?.id} onSwitchOrg={switchOrg} />}

      {toast && (
        <button
          onClick={() => { navigate('/messages'); setToast(null) }}
          className="fixed bottom-5 right-5 z-50 w-80 bg-white border border-slate-200 shadow-lg rounded-lg px-4 py-3 flex items-start gap-3 text-left hover:shadow-xl transition"
        >
          <div className="h-8 w-8 rounded-full bg-[#3b4a35]/10 text-[#3b4a35] flex items-center justify-center shrink-0">
            <MessageCircle size={15} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-slate-800">{toast.senderName}</div>
            <div className="text-sm text-slate-500 truncate">{toast.body}</div>
          </div>
          <span
            onClick={(e) => { e.stopPropagation(); setToast(null) }}
            className="text-slate-300 hover:text-slate-500 shrink-0"
          >
            <X size={14} />
          </span>
        </button>
      )}
    </div>
  )
}
