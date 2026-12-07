import { USE_MOCK, supabase, supabaseUrl, supabaseAnonKey } from './supabase'
import { mockStore } from '@/data/mockStore'
import { TASK_STATUS_LABELS, CUSTODY_STAGE_LABELS } from '@/types'
import type {
  FuneralCase, Location, StaffMember, CaseTask, CaseNote, CaseDocument,
  GplItem, GplCategory, Contract, CalendarEvent, CustodyLogEntry, CustodyStage, UserRole,
  Vehicle, SchedulingConflict, Payment, PaymentMethod, AuditLogEntry, ServiceOrder, OrderStatus, TaskStatus,
  InboundEmail, SignatureRequest, ExtractedCaseData, StaffTimeOff, ChatMessage, ChatConversation,
  Family, FamilyInteraction, FamilyInteractionType, Vendor, VitalSheetInfo, TaskTemplate,
} from '@/types'
import { locations as mockLocations } from '@/data/mockData'
import { getCompanyName } from '@/lib/company'
import { DEFAULT_PREFS, type NotificationPrefs, type PresenceDevice, type PresenceRow } from '@/lib/presence'
import {
  caseToRow, rowToCase, contactToRow, rowToStaff, documentToRow, rowToDocument,
  eventToRow, rowToEvent, rowToGplItem, rowToContract, rowToVehicle,
  rowToCustodyLogEntry, rowToServiceOrder, rowToEmail, rowToSignatureRequest,
  rowToAuditLogEntry, rowToTask, rowToNote, rowToTimeOff, rowToChatMessage,
  rowToFamily, familyToRow, rowToFamilyInteraction, rowToVendor, vendorToRow,
  rowToTaskTemplate, taskTemplateToRow,
} from './supabaseMappers'

// -----------------------------------------------------------------------
// This layer is intentionally thin: every function checks USE_MOCK and
// either reads/writes the in-memory mock store (local dev, no backend
// configured) or queries Supabase directly. Swap in real query logic
// under the `else` branches as you wire up production tables — the
// page components never need to change.
//
// The app's TypeScript types use camelCase (and, for a few tables, nested
// objects/arrays); the real Postgres schema uses snake_case flat columns
// and separate join tables. Every real-mode branch below goes through
// `supabaseMappers.ts` to translate between the two — never pass a raw
// camelCase object straight to `.insert()`/`.update()`, it will either
// silently drop fields or 400 on a NOT NULL column that never got set.
//
// Every mutation takes a `changedBy: StaffMember` argument so the mock
// store can append an audit log entry. When wiring Supabase, the
// equivalent is usually `auth.uid()` captured server-side (e.g. via a
// trigger, like the role-change trigger in schema.sql) rather than trusted
// from the client — don't just insert `changedBy.id` as-is from the browser.
// -----------------------------------------------------------------------

function delay<T>(value: T, ms = 150): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms))
}

/**
 * Writes one row to the real audit_log table. This was missing entirely
 * from every real-mode mutation for a long time — the mock store logged
 * everything (via its own logAudit()), which made the Admin → Audit Log
 * tab look fully functional in the demo, but nothing was ever actually
 * being recorded against the live Supabase database. Every real-mode
 * write below now calls this. Never let a logging failure block the
 * actual action that triggered it — hence the swallowed catch.
 */
/** Best-guess task category from an order's item name — a grouping hint, not a hard rule. */
function suggestTaskCategory(itemName: string): CaseTask['category'] {
  const n = itemName.toLowerCase()
  if (/flower|casket|urn|dove|bird/.test(n)) return 'merchandise'
  if (/escort|carriage|limo|vehicle/.test(n)) return 'transport'
  return 'other'
}

let ssnEncryptionKnownReady = false
/**
 * True once the database's SSN encryption (src/db/ssn_encryption.sql) is
 * installed. Without it a write would land as plain text, so SSN saves
 * refuse to run rather than quietly store one unencrypted. A "Not allowed"
 * reply from the probe means the function exists and correctly refused the
 * made-up case id — only a *missing* function means it isn't installed.
 */
async function ssnEncryptionReady(): Promise<boolean> {
  if (ssnEncryptionKnownReady) return true
  const { error } = await supabase!.rpc('get_decedent_ssn', { p_case_id: '00000000-0000-0000-0000-000000000000' })
  const missing = !!error && /could not find the function|does not exist/i.test(error.message)
  ssnEncryptionKnownReady = !missing
  return ssnEncryptionKnownReady
}

function formatMoneyPlain(n: number) { return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` }

/** "iPhone · Safari", "Windows · Chrome" ... a plain description of the device making the change. */
function deviceLabel(): string {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'Chromebook' : /Linux/.test(ua) ? 'Linux' : 'Unknown'
  const browser = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /(Chrome|CriOS)\//.test(ua) ? 'Chrome' : /(Firefox|FxiOS)\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser'
  return `${os} · ${browser}`
}

async function logAuditReal(entry: {
  entityType: AuditLogEntry['entityType']
  entityId: string
  caseId?: string
  action: AuditLogEntry['action']
  summary: string
  changedBy: string
}): Promise<void> {
  try {
    const row = {
      entity_type: entry.entityType, entity_id: entry.entityId, case_id: entry.caseId ?? null,
      action: entry.action, summary: entry.summary, changed_by: entry.changedBy,
    }
    const { error } = await supabase!.from('audit_log').insert({ ...row, device: deviceLabel() })
    // If the "device" column isn't in the database yet, still record the change without it.
    if (error) await supabase!.from('audit_log').insert(row)
  } catch (err) {
    console.error('Failed to write audit log entry:', err)
  }
}

/** Recomputes and saves a contract's subtotal/total from its current line items. */
async function recalculateContractTotal(contractId: string): Promise<void> {
  const { data: contract } = await supabase!.from('contracts').select('discount, tax_total').eq('id', contractId).single()
  const { data: items } = await supabase!.from('contract_line_items').select('quantity, unit_price, adjustment_amount').eq('contract_id', contractId)
  const subtotal = (items ?? []).reduce((sum, i) => sum + Number(i.quantity) * (Number(i.unit_price) + Number(i.adjustment_amount ?? 0)), 0)
  const discount = Number(contract?.discount ?? 0)
  const taxTotal = Number(contract?.tax_total ?? 0)
  await supabase!.from('contracts').update({ subtotal, total: subtotal - discount + taxTotal }).eq('id', contractId)
}

/** Finds the case's contract, creating a draft one if it doesn't have one yet. Shared by the Orders sync and the Quote builder below. */
async function findOrCreateContract(caseId: string, locationId: string): Promise<{ id: string }> {
  const { data: existing } = await supabase!.from('contracts').select('id').eq('case_id', caseId).order('created_at', { ascending: true }).limit(1).maybeSingle()
  if (existing) return existing
  const { data: created, error } = await supabase!
    .from('contracts')
    .insert({ case_id: caseId, location_id: locationId, status: 'draft' })
    .select('id')
    .single()
  if (error) throw error
  return created
}

/**
 * Keeps the case's invoice in sync with a priced Order — this is what
 * makes "family removes an item from the quote" actually show up on the
 * real invoice, not just the Orders tab. Finds the case's contract (or
 * creates a draft one if this is the first priced order on a case that's
 * never had an invoice started), then upserts a line item tied to this
 * specific order via service_order_id. Line items a staff member added by
 * hand from the GPL are untouched — only order-linked lines are managed
 * here.
 */
async function syncOrderPriceToContract(caseId: string, locationId: string, orderId: string, itemName: string, price: number | undefined): Promise<void> {
  if (price === undefined) {
    // Only look up an existing contract when clearing a price — no point
    // creating one just to immediately have nothing to put in it.
    const { data: existing } = await supabase!.from('contracts').select('id').eq('case_id', caseId).order('created_at', { ascending: true }).limit(1).maybeSingle()
    if (!existing) return
    const { data: existingLine } = await supabase!.from('contract_line_items').select('id').eq('contract_id', existing.id).eq('service_order_id', orderId).maybeSingle()
    if (existingLine) {
      await supabase!.from('contract_line_items').delete().eq('id', existingLine.id)
      await recalculateContractTotal(existing.id)
    }
    return
  }

  const contract = await findOrCreateContract(caseId, locationId)
  const { data: existingLine } = await supabase!
    .from('contract_line_items')
    .select('id')
    .eq('contract_id', contract.id)
    .eq('service_order_id', orderId)
    .maybeSingle()

  if (existingLine) {
    await supabase!.from('contract_line_items').update({ name: itemName, unit_price: price }).eq('id', existingLine.id)
  } else {
    await supabase!.from('contract_line_items').insert({
      contract_id: contract.id, service_order_id: orderId, name: itemName, quantity: 1, unit_price: price,
    })
  }
  await recalculateContractTotal(contract.id)
}

/** Removes an order's line item from the invoice entirely, e.g. when the order itself is deleted (not just re-priced to zero). */
async function removeOrderFromContract(orderId: string): Promise<void> {
  const { data: line } = await supabase!.from('contract_line_items').select('id, contract_id').eq('service_order_id', orderId).maybeSingle()
  if (!line) return
  await supabase!.from('contract_line_items').delete().eq('id', line.id)
  await recalculateContractTotal(line.contract_id)
}

/**
 * Keeps a case's Visitation/Service date in sync with a matching calendar
 * event, so setting a date on the case is enough — staff don't also have
 * to separately go create a calendar entry for it to show up. One event
 * per case per type (visitation/service): updated in place if it already
 * exists, created if it doesn't, deleted if the date gets cleared.
 *
 * Default durations (2h visitation, 1h service) are a starting point —
 * edit the individual calendar event afterward if a specific case runs
 * longer or shorter.
 */
async function syncCaseCalendarEvent(
  caseId: string,
  orgId: string,
  locationId: string,
  type: 'visitation' | 'service',
  dateIso: string | undefined,
  eventLocation: string | undefined,
  decedentName: string,
  endIso?: string
): Promise<void> {
  const { data: existing } = await supabase!
    .from('calendar_events')
    .select('*')
    .eq('case_id', caseId)
    .eq('type', type)
    .or('source.is.null,source.eq.case') // only the case's main one — extra visitations/services are managed on their own
    .order('start_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (!dateIso) {
    if (existing) {
      await supabase!.from('event_participants').delete().eq('event_id', existing.id)
      await supabase!.from('calendar_events').delete().eq('id', existing.id)
    }
    return
  }

  const durationMs = type === 'visitation' ? 2 * 60 * 60 * 1000 : 60 * 60 * 1000
  const startAt = dateIso
  const endAt = endIso && new Date(endIso) > new Date(dateIso) ? endIso : new Date(new Date(dateIso).getTime() + durationMs).toISOString()
  const title = `${decedentName} — ${type === 'visitation' ? 'Visitation' : 'Service'}`

  if (existing) {
    await supabase!.from('calendar_events').update({
      start_at: startAt, end_at: endAt, location_text: eventLocation ?? null, title,
      // a different church / place is not confirmed yet
      ...(existing.place_confirmed && (existing.location_text ?? null) !== (eventLocation ?? null) ? { place_confirmed: false } : {}),
    }).eq('id', existing.id)
  } else {
    await supabase!.from('calendar_events').insert({
      org_id: orgId, location_id: locationId, case_id: caseId, title, type,
      start_at: startAt, end_at: endAt, location_text: eventLocation ?? null, source: 'case',
    })
  }
}

/** Calls the public signing function and turns its error message into a readable one. */
async function esignCall(body: Record<string, unknown>) {
  const { data, error } = await supabase!.functions.invoke('esign', { body })
  if (error) {
    const context = (error as { context?: Response }).context
    let msg: string | undefined
    if (context) { try { msg = (await context.clone().json())?.error } catch { /* not JSON */ } }
    throw msg ? new Error(msg) : error
  }
  return data
}

export interface HelpReport { id: string; created_at: string; staff_id: string | null; staff_name: string; page: string; message: string; details: string; status: 'new' | 'looking' | 'fixed'; note: string }
export const api = {
  // -------------------------------------------------------------------
  // Locations / staff / roles / access
  // -------------------------------------------------------------------

  async getLocations(): Promise<Location[]> {
    if (USE_MOCK) return delay(mockLocations)
    const { data, error } = await supabase!.from('locations').select('*')
    if (error) throw error
    return (data ?? []).map((row: any) => ({
      id: row.id, orgId: row.org_id, name: row.name, address: row.address,
      city: row.city, state: row.state, zip: row.zip, phone: row.phone,
      timezone: row.timezone, licenseNumber: row.license_number ?? undefined, active: row.active,
    }))
  },

  async getStaff(): Promise<StaffMember[]> {
    if (USE_MOCK) return delay(mockStore.getStaff())
    const { data, error } = await supabase!.from('staff_members').select('*, staff_locations(location_id)')
    if (error) throw error
    return (data ?? []).map(rowToStaff).filter((s) => s.active !== false) // people who were switched off stay out of every list
  },

  // "Who is online" — see src/db/presence.sql.
  async touchPresence(userId: string, device: PresenceDevice): Promise<void> {
    if (USE_MOCK) { mockStore.presenceTouch(userId, device); return }
    await supabase!.rpc('touch_presence', { p_device: device })
  },
  async clearPresence(userId: string): Promise<void> {
    if (USE_MOCK) { mockStore.presenceClear(userId); return }
    await supabase!.rpc('clear_presence')
  },
  async getPresence(): Promise<PresenceRow[]> {
    if (USE_MOCK) return delay(mockStore.getPresence())
    const { data, error } = await supabase!.rpc('presence_list')
    if (error) throw error
    return (data ?? []).map((r: { staff_id: string; device: PresenceDevice; online: boolean; last_seen: string }) => ({ staffId: r.staff_id, device: r.device, online: r.online, lastSeen: r.last_seen }))
  },

  // Notifications: On duty switch, what each person wants to hear about, and which phones/computers are signed up (src/db/push.sql).
  async getNotificationPrefs(userId: string): Promise<NotificationPrefs> {
    if (USE_MOCK) {
      try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(`casillas_notif_prefs_${userId}`) ?? '{}') } } catch { return DEFAULT_PREFS }
    }
    const { data } = await supabase!.from('staff_notification_prefs').select('*').eq('staff_id', userId).maybeSingle()
    return data ? { onDuty: data.on_duty, notifyEmail: data.notify_email, notifyMessage: data.notify_message, notifyCase: data.notify_case, notifyDriver: data.notify_driver } : DEFAULT_PREFS
  },
  async saveNotificationPrefs(userId: string, p: NotificationPrefs): Promise<void> {
    if (USE_MOCK) { try { localStorage.setItem(`casillas_notif_prefs_${userId}`, JSON.stringify(p)) } catch { /* ignore */ } return }
    const { error } = await supabase!.from('staff_notification_prefs').upsert({
      staff_id: userId, on_duty: p.onDuty, notify_email: p.notifyEmail, notify_message: p.notifyMessage,
      notify_case: p.notifyCase, notify_driver: p.notifyDriver, updated_at: new Date().toISOString(),
    })
    if (error) throw error
  },
  /** Super admin only: switch someone else On or Off duty. The person can still change it themselves. */
  async setStaffDuty(staffId: string, onDuty: boolean, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.setStaffDuty(staffId, onDuty, changedBy); return }
    const { error } = await supabase!.rpc('set_staff_duty', { p_staff: staffId, p_on: onDuty })
    if (error) throw error
  },
  /** Staff ids who are off duty (their light shows as off). */
  async getOffDuty(): Promise<string[]> {
    if (USE_MOCK) return delay(mockStore.getOffDuty())
    const { data, error } = await supabase!.rpc('off_duty_list')
    if (error) throw error
    return (data ?? []).map((r: { staff_id: string }) => r.staff_id)
  },
  async savePushSubscription(userId: string, sub: PushSubscriptionJSON, device: PresenceDevice): Promise<void> {
    if (USE_MOCK) return
    const { error } = await supabase!.from('push_subscriptions').upsert(
      { staff_id: userId, endpoint: sub.endpoint, p256dh: sub.keys?.p256dh, auth: sub.keys?.auth, device }, { onConflict: 'endpoint' })
    if (error) throw error
  },
  async removePushSubscription(endpoint: string): Promise<void> {
    if (USE_MOCK) return
    await supabase!.from('push_subscriptions').delete().eq('endpoint', endpoint)
  },
  /** "Forgot password?": asks the server to email a reset link. Always looks successful so nobody can probe for staff addresses. */
  async requestPasswordReset(email: string): Promise<void> {
    if (USE_MOCK) { await delay(null, 400); return }
    await supabase!.functions.invoke('password-reset', { body: { email } }).catch(() => undefined)
  },
  /** Sets a new password for the person who opened the emailed link. */
  async setNewPassword(password: string): Promise<void> {
    if (USE_MOCK) { await delay(null, 300); return }
    const { error } = await supabase!.auth.updateUser({ password })
    if (error) throw error
  },
  /** Sends a test notification to my own phones/computers. */
  async sendTestPush(): Promise<{ sent: number; offDuty?: boolean; noDevice?: boolean }> {
    if (USE_MOCK) return { sent: 0, noDevice: true }
    const { data, error } = await supabase!.functions.invoke('send-push', { body: { type: 'test' } })
    if (error) throw error
    return data
  },
  /** Tells the server something happened that staff's phones should hear about. The server decides who. Never blocks the action. */
  firePush(payload: { type: 'message'; conversationId: string } | { type: 'case'; caseId: string; event: 'created' | 'pickup' }): void {
    if (USE_MOCK) return
    supabase!.functions.invoke('send-push', { body: payload }).catch(() => undefined)
  },

  /** Only callable by super_admin in the UI — enforced there and by a DB trigger (see schema.sql). */
  /** super_admin only — fix a staff member's name, title or phone. Their login (email) is untouched. */
  async updateStaffProfile(staffId: string, input: { name: string; title?: string; phone?: string }, changedBy: StaffMember): Promise<StaffMember[]> {
    const name = input.name.trim()
    if (!name) throw new Error('The name can\'t be empty.')
    if (USE_MOCK) return delay(mockStore.updateStaffProfile(staffId, { ...input, name }, changedBy))
    const { error } = await supabase!.from('staff_members').update({ name, title: input.title?.trim() || null, phone: input.phone?.trim() || null }).eq('id', staffId)
    if (error) throw error
    logAuditReal({ entityType: 'staff', entityId: staffId, action: 'update', summary: `Updated ${name}'s details`, changedBy: changedBy.id })
    return this.getStaff()
  },

  async updateStaffRole(staffId: string, role: UserRole, changedBy: StaffMember): Promise<StaffMember[]> {
    if (USE_MOCK) return delay(mockStore.updateStaffRole(staffId, role, changedBy))
    const { error } = await supabase!.from('staff_members').update({ role }).eq('id', staffId)
    if (error) throw error
    const target = await this.getStaff()
    logAuditReal({
      entityType: 'staff', entityId: staffId, action: 'update',
      summary: `Changed ${target.find((s) => s.id === staffId)?.name ?? staffId}'s role to ${role}`,
      changedBy: changedBy.id,
    })
    return target
  },

  /** super_admin only — which locations a staff member can access. */
  async updateStaffLocations(staffId: string, locationIds: string[], changedBy: StaffMember): Promise<StaffMember[]> {
    if (USE_MOCK) return delay(mockStore.updateStaffLocations(staffId, locationIds, changedBy))
    const { error } = await supabase!.from('staff_locations').delete().eq('staff_id', staffId)
    if (error) throw error
    if (locationIds.length) {
      const { error: insertErr } = await supabase!.from('staff_locations').insert(
        locationIds.map((locationId) => ({ staff_id: staffId, location_id: locationId }))
      )
      if (insertErr) throw insertErr
    }
    const updated = await this.getStaff()
    logAuditReal({
      entityType: 'staff', entityId: staffId, action: 'update',
      summary: `Updated ${updated.find((s) => s.id === staffId)?.name ?? staffId}'s location access`,
      changedBy: changedBy.id,
    })
    return updated
  },

  /** super_admin only — lets an admin switch between companies (e.g. Casillas and Sanders). */
  async updateStaffAllCompanies(staffId: string, allCompanies: boolean, changedBy: StaffMember): Promise<StaffMember[]> {
    if (USE_MOCK) return delay(mockStore.updateStaffAllCompanies(staffId, allCompanies, changedBy))
    const { error } = await supabase!.from('staff_members').update({ all_companies: allCompanies }).eq('id', staffId)
    if (error) throw error
    const updated = await this.getStaff()
    logAuditReal({
      entityType: 'staff', entityId: staffId, action: 'update',
      summary: `${allCompanies ? 'Allowed' : 'Stopped'} ${updated.find((s) => s.id === staffId)?.name ?? staffId} ${allCompanies ? 'to switch between companies' : 'from switching between companies'}`,
      changedBy: changedBy.id,
    })
    return updated
  },

  /** super_admin only — features explicitly disabled for this user, overriding their role default. */
  async updateStaffFeatures(staffId: string, disabledFeatures: string[], changedBy: StaffMember): Promise<StaffMember[]> {
    if (USE_MOCK) return delay(mockStore.updateStaffFeatures(staffId, disabledFeatures, changedBy))
    const { error } = await supabase!.from('staff_members').update({ disabled_features: disabledFeatures }).eq('id', staffId)
    if (error) throw error
    const updated = await this.getStaff()
    logAuditReal({
      entityType: 'staff', entityId: staffId, action: 'update',
      summary: `Updated ${updated.find((s) => s.id === staffId)?.name ?? staffId}'s feature access`,
      changedBy: changedBy.id,
    })
    return updated
  },

  /** Super Admin only — creates a real login account + staff record + location access in one call, via a dedicated Edge Function (needs the service_role key, which the browser never holds). */
  async createStaffMember(input: {
    name: string; email: string; role: UserRole; title?: string; department?: string; phone?: string; locationIds: string[]
  }, changedBy: StaffMember): Promise<{ tempPassword: string }> {
    if (USE_MOCK) return delay(mockStore.createStaffMember(input, changedBy))
    const { data, error } = await supabase!.functions.invoke('create-staff-member', { body: { ...input, orgId: changedBy.orgId } })
    if (error) {
      const context = (error as { context?: Response }).context
      let reason: string | undefined
      if (context) {
        try { reason = (await context.clone().json())?.error } catch { /* no readable reason */ }
      }
      throw new Error(reason ?? error.message) // show the real reason from the server, not just "non-2xx
    }
    logAuditReal({
      entityType: 'staff', entityId: data.id, action: 'create',
      summary: `Added new staff member: ${input.name} (${input.role.replace('_', ' ')})`, changedBy: changedBy.id,
    })
    return { tempPassword: data.tempPassword }
  },

  /** Super Admin only. Someone with no history is deleted; someone with history is switched off (hidden, sign-in blocked) so nothing they did is lost. */
  async deleteStaffMember(staffId: string, changedBy: StaffMember): Promise<{ mode: 'deleted' | 'deactivated'; name: string }> {
    if (USE_MOCK) return delay(mockStore.deleteStaffMember(staffId, changedBy))
    const { data, error } = await supabase!.functions.invoke('delete-staff-member', { body: { staffId } })
    if (error) {
      let reason: string | undefined
      try { reason = (await (error as { context?: Response }).context?.clone().json())?.error } catch { /* no readable reason */ }
      throw new Error(reason ?? error.message)
    }
    logAuditReal({ entityType: 'staff', entityId: staffId, action: 'delete', summary: `${data.mode === 'deleted' ? 'Deleted' : 'Switched off'} staff member ${data.name}`, changedBy: changedBy.id })
    return data
  },

  // -------------------------------------------------------------------
  // Cases
  // -------------------------------------------------------------------

  async getCases(locationId?: string): Promise<FuneralCase[]> {
    if (USE_MOCK) {
      const rows = mockStore.getCases()
      return delay(locationId ? rows.filter((c) => c.locationId === locationId) : rows)
    }
    let query = supabase!.from('cases').select('*, case_contacts(*)')
    if (locationId) query = query.eq('location_id', locationId)
    const { data, error } = await query
    if (error) throw error
    return (data ?? []).map(rowToCase)
  },

  /**
   * Social Security numbers never ride along on the normal case row. They're
   * encrypted by a database trigger on write, and read back only through an
   * access-checked, audit-logged database function (src/db/ssn_encryption.sql).
   * Returns null if none is on file, or if that migration hasn't been run yet.
   */
  async getDecedentSsn(caseId: string): Promise<string | null> {
    if (USE_MOCK) return (await mockStore.getCase(caseId))?.decedent.ssn ?? null
    const { data, error } = await supabase!.rpc('get_decedent_ssn', { p_case_id: caseId })
    if (error) throw error
    return (data as string | null) ?? null
  },

  /** Writes plain text on purpose — the database trigger encrypts it. An empty value clears it. */
  async setDecedentSsn(caseId: string, ssn: string, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) {
      const c = await mockStore.getCase(caseId)
      if (c) mockStore.updateCase(caseId, { decedent: { ...c.decedent, ssn: ssn || undefined } }, changedBy)
      return
    }
    if (!(await ssnEncryptionReady())) {
      throw new Error("Social Security numbers can't be saved yet — the one-time encryption setup (src/db/ssn_encryption.sql) hasn't been run in Supabase.")
    }
    const { error } = await supabase!.from('cases').update({ decedent_ssn_encrypted: ssn.trim() || null }).eq('id', caseId)
    if (error) throw error
    logAuditReal({ entityType: 'case', entityId: caseId, caseId, action: 'update', summary: ssn.trim() ? 'Updated the Social Security number' : 'Cleared the Social Security number', changedBy: changedBy.id })
  },

  async getCase(caseId: string): Promise<FuneralCase | undefined> {
    if (USE_MOCK) return delay(mockStore.getCase(caseId))
    const { data, error } = await supabase!.from('cases').select('*, case_contacts(*)').eq('id', caseId).single()
    if (error) throw error
    return data ? rowToCase(data) : undefined
  },

  async createCase(input: Omit<FuneralCase, 'id' | 'createdAt' | 'updatedAt'>, changedBy: StaffMember): Promise<FuneralCase> {
    if (USE_MOCK) return delay(mockStore.createCase(input, changedBy))
    let { data: caseRow, error } = await supabase!.from('cases').insert(caseToRow(input)).select().single()
    // Until visitation-end.sql has been run, the end-time column doesn't exist — save everything else rather than block the case.
    if (error && /visitation_end/.test(error.message)) {
      const { visitation_end: _skip, ...rest } = caseToRow(input) as Record<string, unknown>
      void _skip
      ;({ data: caseRow, error } = await supabase!.from('cases').insert(rest).select().single())
    }
    if (error) throw error
    if (input.contacts?.length) {
      const { error: contactErr } = await supabase!
        .from('case_contacts')
        .insert(input.contacts.map((c) => contactToRow(c, caseRow.id)))
      if (contactErr) throw contactErr
    }
    const decedentName = `${input.decedent.firstName} ${input.decedent.lastName}`
    if ('visitationDate' in input) await syncCaseCalendarEvent(caseRow.id, input.orgId, input.locationId, 'visitation', input.visitationDate, input.visitationLocation, decedentName, input.visitationEnd)
    if ('serviceDate' in input) await syncCaseCalendarEvent(caseRow.id, input.orgId, input.locationId, 'service', input.serviceDate, input.serviceLocation, decedentName)
    await this.seedTasksFromTemplates(caseRow.id, input.orgId)
    this.firePush({ type: 'case', caseId: caseRow.id, event: 'created' })
    this.notifySlack(`🆕 New case created: *${decedentName}* (${input.caseNumber}) — by ${changedBy.name}`)
    logAuditReal({
      entityType: 'case', entityId: caseRow.id, caseId: caseRow.id, action: 'create',
      summary: `Created case for ${decedentName}`, changedBy: changedBy.id,
    })
    return this.getCase(caseRow.id) as Promise<FuneralCase>
  },

  /**
   * Permanently removes a case and everything on it (notes, documents, tasks, contract, statements). Admin only — the database enforces this too.
   * The audit log records who removed which case, with its name and number, before it goes.
   */
  async deleteCase(id: string, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.deleteCase(id); return }
    const { data } = await supabase!.from('cases').select('case_number, decedent_first_name, decedent_last_name').eq('id', id).single()
    await logAuditReal({
      entityType: 'case', entityId: id, caseId: undefined, action: 'delete',
      summary: `Deleted case ${data?.case_number ?? id} (${data?.decedent_first_name ?? ''} ${data?.decedent_last_name ?? ''})`.trim(), changedBy: changedBy.id,
    })
    await supabase!.from('calendar_events').delete().eq('case_id', id)
    const { error } = await supabase!.from('cases').delete().eq('id', id)
    if (error) throw error
  },

  /** Practice cases (case number starts with PRACTICE-) can be removed by anyone with access to the location — real cases cannot. */
  async deletePracticeCase(id: string): Promise<void> {
    if (USE_MOCK) throw new Error('Practice cases can only be removed on the live site.')
    const { data } = await supabase!.from('cases').select('case_number').eq('id', id).single()
    if (!data || !String(data.case_number).startsWith('PRACTICE-')) throw new Error('Only practice cases can be removed here.')
    const { error } = await supabase!.from('cases').delete().eq('id', id)
    if (error) throw error
  },

  async updateCase(id: string, patch: Partial<FuneralCase>, changedBy: StaffMember): Promise<FuneralCase | undefined> {
    if (USE_MOCK) return delay(mockStore.updateCase(id, patch, changedBy))
    let { error } = await supabase!.from('cases').update(caseToRow(patch)).eq('id', id)
    if (error && /visitation_end/.test(error.message)) {
      const { visitation_end: _skip, ...rest } = caseToRow(patch) as Record<string, unknown>
      void _skip
      ;({ error } = await supabase!.from('cases').update(rest).eq('id', id))
    }
    if (error) throw error
    if (patch.contacts) {
      // Update existing rows in place rather than deleting and
      // re-inserting — a contact can be referenced elsewhere (a family
      // portal link's contact_id, for instance), and deleting it out
      // from under that reference violates the foreign key even when
      // the "same" contact is about to be re-inserted right after.
      const { data: existingRows } = await supabase!.from('case_contacts').select('id').eq('case_id', id)
      const existingIds = new Set((existingRows ?? []).map((r) => r.id))
      const keepIds = new Set<string>()

      for (const contact of patch.contacts) {
        if (existingIds.has(contact.id)) {
          keepIds.add(contact.id)
          const { error: updateErr } = await supabase!.from('case_contacts').update(contactToRow(contact, id)).eq('id', contact.id)
          if (updateErr) throw updateErr
        } else {
          const { error: insertErr } = await supabase!.from('case_contacts').insert(contactToRow(contact, id))
          if (insertErr) throw insertErr
        }
      }

      const toRemove = [...existingIds].filter((existingId) => !keepIds.has(existingId))
      if (toRemove.length) {
        const { error: deleteErr } = await supabase!.from('case_contacts').delete().in('id', toRemove)
        if (deleteErr) throw deleteErr
      }
    }
    // Only touch the calendar when a date field was actually part of this
    // save — cheap presence checks so unrelated case edits (e.g. a task
    // toggle elsewhere) never risk wiping out a calendar event by accident.
    if ('visitationDate' in patch || 'serviceDate' in patch) {
      const current = await this.getCase(id)
      if (current) {
        const decedentName = `${current.decedent.firstName} ${current.decedent.lastName}`
        if ('visitationDate' in patch) await syncCaseCalendarEvent(id, current.orgId, current.locationId, 'visitation', patch.visitationDate, patch.visitationLocation, decedentName, patch.visitationEnd ?? current.visitationEnd)
        if ('serviceDate' in patch) await syncCaseCalendarEvent(id, current.orgId, current.locationId, 'service', patch.serviceDate, patch.serviceLocation, decedentName)
      }
    }
    const result = await this.getCase(id)
    logAuditReal({
      entityType: 'case', entityId: id, caseId: id, action: 'update',
      summary: `Updated case ${result?.caseNumber ?? id}`, changedBy: changedBy.id,
    })
    return result
  },

  /** A pre-need person has passed away: the plan becomes a live case and the First Call starts. */
  async markPassedAway(caseId: string, changedBy: StaffMember): Promise<void> {
    const current = await this.getCase(caseId)
    if (!current) return
    const today = new Date().toISOString().slice(0, 10)
    await this.updateCase(caseId, {
      type: 'at_need', status: 'first_call', custodyStage: 'scene_first_call',
      decedent: { ...current.decedent, dateOfDeath: current.decedent.dateOfDeath ?? today },
    }, changedBy)
    await this.addNote(caseId, changedBy, 'Passed away — the pre-need plan is now an active case. First call started.')
    if (!USE_MOCK) this.firePush({ type: 'case', caseId, event: 'pickup' })
  },

  // -------------------------------------------------------------------
  // Tasks
  // -------------------------------------------------------------------

  /** Every task on every case — what the Cases list and Today screen use to show what is missing. */
  async getAllCaseTasks(): Promise<CaseTask[]> {
    if (USE_MOCK) return delay(mockStore.getAllTasks())
    const { data, error } = await supabase!.from('case_tasks').select('*')
    if (error) throw error
    return (data ?? []).map(rowToTask)
  },

  async getAllCaseDocuments(): Promise<CaseDocument[]> {
    if (USE_MOCK) return delay(mockStore.getAllDocuments())
    const { data, error } = await supabase!.from('case_documents').select('*')
    if (error) throw error
    return (data ?? []).map(rowToDocument)
  },

  async getCaseTasks(caseId: string): Promise<CaseTask[]> {
    if (USE_MOCK) return delay(mockStore.getCaseTasks(caseId))
    const { data, error } = await supabase!.from('case_tasks').select('*').eq('case_id', caseId)
    if (error) throw error
    return (data ?? []).map(rowToTask)
  },

  /** Every incomplete task whose due date has passed, across every active case — what the Dashboard's pending-tasks alert is built from. */
  async getOverdueTasks(): Promise<Array<CaseTask & { decedentName: string; caseNumber: string }>> {
    if (USE_MOCK) return delay(mockStore.getOverdueTasks())
    const today = new Date().toISOString().slice(0, 10)
    const { data, error } = await supabase!
      .from('case_tasks')
      .select('*, cases(case_number, decedent_first_name, decedent_last_name, status)')
      .neq('status', 'confirmed')
      .lt('due_date', today)
    if (error) throw error
    return (data ?? [])
      .filter((row: any) => row.cases && row.cases.status !== 'completed')
      .map((row: any) => ({
        ...rowToTask(row),
        decedentName: `${row.cases.decedent_first_name} ${row.cases.decedent_last_name}`,
        caseNumber: row.cases.case_number,
      }))
  },

  async updateTaskStatus(taskId: string, status: TaskStatus, changedBy: StaffMember): Promise<CaseTask[]> {
    if (USE_MOCK) return delay(mockStore.updateTaskStatus(taskId, status, changedBy))
    const { data: current, error: fetchErr } = await supabase!.from('case_tasks').select('label, case_id, linked_order_id').eq('id', taskId).single()
    if (fetchErr) throw fetchErr
    const { error } = await supabase!.from('case_tasks').update({ status }).eq('id', taskId)
    if (error) throw error
    // A task linked to an order stays in sync in that direction too —
    // completing it from the Tasks tab should also move the order along,
    // not just the reverse.
    if (current.linked_order_id) {
      await supabase!.from('service_orders').update({ status }).eq('id', current.linked_order_id)
    }
    logAuditReal({
      entityType: 'task', entityId: taskId, caseId: current.case_id, action: 'status_change',
      summary: `Marked task "${current.label}" as ${TASK_STATUS_LABELS[status]}`, changedBy: changedBy.id,
    })
    return []
  },

  async addTask(caseId: string, label: string, category: CaseTask['category'], changedBy: StaffMember): Promise<CaseTask> {
    if (USE_MOCK) return delay(mockStore.addTask(caseId, label, category, changedBy))
    const { data, error } = await supabase!.from('case_tasks').insert({ case_id: caseId, label, category }).select().single()
    if (error) throw error
    logAuditReal({
      entityType: 'task', entityId: data.id, caseId, action: 'create',
      summary: `Added task "${label}"`, changedBy: changedBy.id,
    })
    return rowToTask(data)
  },

  // -------------------------------------------------------------------
  // Task templates — the standard checklist new cases start with
  // -------------------------------------------------------------------

  async getTaskTemplates(): Promise<TaskTemplate[]> {
    if (USE_MOCK) return delay(mockStore.getTaskTemplates())
    const { data, error } = await supabase!.from('task_templates').select('*').order('sort_order')
    if (error) throw error
    return (data ?? []).map(rowToTaskTemplate)
  },

  async createTaskTemplate(input: Omit<TaskTemplate, 'id'>, changedBy: StaffMember): Promise<TaskTemplate> {
    if (USE_MOCK) return delay(mockStore.createTaskTemplate(input, changedBy))
    const { data, error } = await supabase!.from('task_templates').insert(taskTemplateToRow(input)).select().single()
    if (error) throw error
    logAuditReal({ entityType: 'task', entityId: data.id, action: 'create', summary: `Added task template "${input.label}"`, changedBy: changedBy.id })
    return rowToTaskTemplate(data)
  },

  async updateTaskTemplate(id: string, patch: Partial<TaskTemplate>, changedBy: StaffMember): Promise<TaskTemplate> {
    if (USE_MOCK) return delay(mockStore.updateTaskTemplate(id, patch, changedBy))
    const { data, error } = await supabase!.from('task_templates').update(taskTemplateToRow(patch)).eq('id', id).select().single()
    if (error) throw error
    logAuditReal({ entityType: 'task', entityId: id, action: 'update', summary: `Updated task template "${data.label}"`, changedBy: changedBy.id })
    return rowToTaskTemplate(data)
  },

  async deleteTaskTemplate(id: string, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.deleteTaskTemplate(id, changedBy); return }
    const { data: t } = await supabase!.from('task_templates').select('label').eq('id', id).single()
    const { error } = await supabase!.from('task_templates').delete().eq('id', id)
    if (error) throw error
    if (t) logAuditReal({ entityType: 'task', entityId: id, action: 'delete', summary: `Removed task template "${t.label}"`, changedBy: changedBy.id })
  },

  /** Copies every active template into a brand-new case's task list — a one-time snapshot, not a live link, so editing templates later never changes existing cases. */
  async seedTasksFromTemplates(caseId: string, orgId: string): Promise<void> {
    if (USE_MOCK) { mockStore.seedTasksFromTemplates(caseId); return }
    const { data: templates } = await supabase!.from('task_templates').select('*').eq('org_id', orgId).eq('active', true).order('sort_order')
    if (!templates?.length) return
    const now = new Date()
    const rows = templates.map((t) => ({
      case_id: caseId, label: t.label, category: t.category,
      due_date: t.days_until_due != null ? new Date(now.getTime() + t.days_until_due * 86_400_000).toISOString().slice(0, 10) : null,
    }))
    await supabase!.from('case_tasks').insert(rows)
  },

  // -------------------------------------------------------------------
  // Notes
  // -------------------------------------------------------------------

  /** What staff filled in on the Statement of Funeral Goods and Services tabs, per tab. */
  async getCaseStatements(caseId: string): Promise<Record<string, Record<string, string | number>>> {
    if (USE_MOCK) return delay(mockStore.getStatements(caseId))
    const { data, error } = await supabase!.from('case_statements').select('sheet, data').eq('case_id', caseId)
    if (error) throw error
    return Object.fromEntries((data ?? []).map((r) => [r.sheet as string, (r.data ?? {}) as Record<string, string | number>]))
  },

  /** Every case's second-person checks, keyed by case — for the Cases list, Today screen and sidebar counts. */
  async getAllSignoffs(): Promise<Record<string, Record<string, string | number>>> {
    if (USE_MOCK) return delay(mockStore.getAllSignoffs())
    const { data, error } = await supabase!.from('case_statements').select('case_id, data').eq('sheet', '_signoffs')
    if (error) throw error
    return Object.fromEntries((data ?? []).map((r) => [r.case_id as string, (r.data ?? {}) as Record<string, string | number>]))
  },

  /** "I looked at this and it is right." Remembers who and when, plus a fingerprint so a later change asks for a new check. */
  async signOffCheck(caseId: string, key: string, fp: string, label: string, changedBy: StaffMember): Promise<void> {
    const all = await this.getCaseStatements(caseId)
    const cur = all['_signoffs'] ?? {}
    await this.saveCaseStatement(caseId, '_signoffs', { ...cur, [key]: [fp, changedBy.name, new Date().toISOString()].join('§') }, changedBy)
    const summary = `Second check: ${changedBy.name} checked "${label.replace(/^Changed since it was checked — check again: /, '')}"`
    if (USE_MOCK) mockStore.logSignoff(caseId, summary, changedBy)
    else logAuditReal({ entityType: 'case', entityId: caseId, caseId, action: 'update', summary, changedBy: changedBy.id })
  },

  async saveCaseStatement(caseId: string, sheet: string, data: Record<string, string | number>, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.saveStatement(caseId, sheet, data); return }
    const { error } = await supabase!.from('case_statements').upsert({ case_id: caseId, sheet, data, updated_by: changedBy.id, updated_at: new Date().toISOString() }, { onConflict: 'case_id,sheet' })
    if (error) throw error
  },

  async getCaseNotes(caseId: string): Promise<CaseNote[]> {
    if (USE_MOCK) return delay(mockStore.getCaseNotes(caseId))
    const { data, error } = await supabase!.from('case_notes').select('*, staff_members(name)').eq('case_id', caseId)
    if (error) throw error
    return (data ?? []).map(rowToNote)
  },

  /** Special-request notes for many cases in ONE request (the Board used to ask once per case). */
  async getSpecialNotesForCases(caseIds: string[]): Promise<CaseNote[]> {
    if (!caseIds.length) return []
    if (USE_MOCK) return (await Promise.all(caseIds.map((id) => delay(mockStore.getCaseNotes(id))))).flat().filter((n) => n.isSpecialRequest)
    const { data, error } = await supabase!.from('case_notes').select('*').in('case_id', caseIds).eq('is_special_request', true)
    if (error) throw error
    return (data ?? []).map(rowToNote)
  },

  async addNote(caseId: string, author: StaffMember, body: string, isSpecialRequest = false): Promise<CaseNote> {
    if (USE_MOCK) return delay(mockStore.addNote(caseId, author, body, isSpecialRequest))
    const { data, error } = await supabase!
      .from('case_notes')
      .insert({ case_id: caseId, author_id: author.id, body, is_special_request: isSpecialRequest })
      .select('*, staff_members(name)')
      .single()
    if (error) throw error
    logAuditReal({
      entityType: 'note', entityId: data.id, caseId, action: 'create',
      summary: isSpecialRequest ? 'Added a special request note (visible on TV Board)' : 'Added a note', changedBy: author.id,
    })
    return rowToNote(data)
  },

  /** Edit a note's words, and/or flip whether it is a Special Request (shows on the TV Board). */
  async updateNote(id: string, patch: { body?: string; isSpecialRequest?: boolean }, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.updateNote(id, patch, changedBy); return }
    const row: Record<string, unknown> = {}
    if (patch.body !== undefined) row.body = patch.body
    if (patch.isSpecialRequest !== undefined) row.is_special_request = patch.isSpecialRequest
    const { data, error } = await supabase!.from('case_notes').update(row).eq('id', id).select('case_id').single()
    if (error) throw error
    logAuditReal({
      entityType: 'note', entityId: id, caseId: data?.case_id, action: 'update',
      summary: patch.body !== undefined ? 'Edited a note' : patch.isSpecialRequest ? 'Marked a note as a special request (TV Board)' : 'Removed special request from a note',
      changedBy: changedBy.id,
    })
  },

  // -------------------------------------------------------------------
  // Documents
  // -------------------------------------------------------------------

  async getCaseDocuments(caseId: string): Promise<CaseDocument[]> {
    if (USE_MOCK) return delay(mockStore.getCaseDocuments(caseId))
    const { data, error } = await supabase!.from('case_documents').select('*').eq('case_id', caseId)
    if (error) throw error
    return (data ?? []).map(rowToDocument)
  },

  /** Actually uploads a file to Storage and returns the storage path — what was missing before; addDocument alone just inserts a row, it never touched Storage. */
  async uploadCaseFile(caseId: string, file: File | Blob, filename: string): Promise<string> {
    if (USE_MOCK) return `mock/${caseId}/${filename}` // no real Storage in mock mode; fine since nothing tries to fetch it back
    const path = `case-files/${caseId}/${Date.now()}-${filename.replace(/[^a-z0-9.]/gi, '-')}`
    const { error } = await supabase!.storage.from('case-documents').upload(path, file, {
      contentType: file instanceof File ? file.type : 'application/pdf',
    })
    if (error) throw error
    return path
  },

  /** Gives a saved document a clear, recognisable name (and type) so everyone can find it. */
  async labelCaseDocument(docId: string, caseId: string, name: string, category: CaseDocument['category'], changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.labelDocument(docId, name, category); return }
    const { error } = await supabase!.from('case_documents').update({ name, category }).eq('id', docId)
    if (error) throw error
    logAuditReal({ entityType: 'document', entityId: docId, caseId, action: 'update', summary: `Labelled a saved document "${name}"`, changedBy: changedBy.id })
  },

  async addDocument(doc: Omit<CaseDocument, 'id' | 'uploadedAt'>, changedBy: StaffMember): Promise<CaseDocument> {
    if (USE_MOCK) return delay(mockStore.addDocument(doc, changedBy))
    const { data, error } = await supabase!.from('case_documents').insert(documentToRow(doc)).select().single()
    if (error) throw error
    logAuditReal({
      entityType: 'document', entityId: data.id, caseId: doc.caseId, action: 'create',
      summary: `Added document "${doc.name}"`, changedBy: changedBy.id,
    })
    return rowToDocument(data)
  },

  async deleteDocument(id: string, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) return delay(mockStore.deleteDocument(id, changedBy))
    const { data: doc } = await supabase!.from('case_documents').select('name, case_id').eq('id', id).single()
    const { error } = await supabase!.from('case_documents').delete().eq('id', id)
    if (error) throw error
    if (doc) {
      logAuditReal({
        entityType: 'document', entityId: id, caseId: doc.case_id, action: 'delete',
        summary: `Deleted document "${doc.name}"`, changedBy: changedBy.id,
      })
    }
  },

  // -------------------------------------------------------------------
  // GPL / Financials / Invoices
  // -------------------------------------------------------------------

  async getGplItems(locationId?: string): Promise<GplItem[]> {
    if (USE_MOCK) {
      const rows = mockStore.getGplItems()
      return delay(locationId ? rows.filter((g) => g.locationId === locationId) : rows)
    }
    let query = supabase!.from('gpl_items').select('*')
    if (locationId) query = query.eq('location_id', locationId)
    const { data, error } = await query
    if (error) throw error
    return (data ?? []).map(rowToGplItem)
  },

  /** Price-list editing (super admin). New items get the location's company automatically. */
  async createGplItem(input: { locationId: string; sku?: string; name: string; category: GplCategory; price: number; taxable: boolean }, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.createGplItem(input, changedBy); return }
    const { data: loc, error: locErr } = await supabase!.from('locations').select('org_id').eq('id', input.locationId).single()
    if (locErr) throw locErr
    const { data, error } = await supabase!.from('gpl_items').insert({
      org_id: loc.org_id, location_id: input.locationId, sku: input.sku || null, name: input.name,
      category: input.category, price: input.price, taxable: input.taxable, active: true,
    }).select('id').single()
    if (error) throw error
    logAuditReal({ entityType: 'contract', entityId: data.id, action: 'create', summary: `Added "${input.name}" to the price list at ${formatMoneyPlain(input.price)}`, changedBy: changedBy.id })
  },

  async updateGplItem(id: string, before: GplItem, patch: { sku?: string; name?: string; category?: GplCategory; price?: number; taxable?: boolean; active?: boolean }, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.updateGplItem(id, patch, changedBy); return }
    const row: Record<string, unknown> = {}
    if (patch.sku !== undefined) row.sku = patch.sku || null
    if (patch.name !== undefined) row.name = patch.name
    if (patch.category !== undefined) row.category = patch.category
    if (patch.price !== undefined) row.price = patch.price
    if (patch.taxable !== undefined) row.taxable = patch.taxable
    if (patch.active !== undefined) row.active = patch.active
    const { error } = await supabase!.from('gpl_items').update(row).eq('id', id)
    if (error) throw error
    const bits: string[] = []
    if (patch.price !== undefined && patch.price !== before.price) bits.push(`price ${formatMoneyPlain(before.price)} \u2192 ${formatMoneyPlain(patch.price)}`)
    if (patch.name !== undefined && patch.name !== before.name) bits.push(`name "${before.name}" \u2192 "${patch.name}"`)
    if (patch.active !== undefined && patch.active !== before.active) bits.push(patch.active ? 'shown again' : 'hidden')
    logAuditReal({ entityType: 'contract', entityId: id, action: 'update', summary: `Price list "${before.name}": ${bits.join(', ') || 'details updated'}`, changedBy: changedBy.id })
  },

  async getContracts(): Promise<Contract[]> {
    if (USE_MOCK) return delay(mockStore.getContracts())
    const { data, error } = await supabase!.from('contracts').select('*, contract_line_items(*)')
    if (error) throw error
    return (data ?? []).map(rowToContract)
  },

  /** Manual paid/unpaid toggle — the action the staff_member (lowest tier) role is permitted to take. */
  /**
   * Makes the case's invoice match the ticked lines of one Statement tab: replaces every invoice line that came from a
   * statement (and only those), sets the sales tax and credits, and recomputes the total and paid flag. Payments are untouched.
   */
  async syncStatementInvoice(input: {
    caseId: string; locationId: string; sheetName: string
    lines: { name: string; amount: number }[]; tax: number; credit: number
  }, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.syncStatementInvoice(input, changedBy); return }
    const contract = await findOrCreateContract(input.caseId, input.locationId)
    const { error: delErr } = await supabase!.from('contract_line_items').delete().eq('contract_id', contract.id).eq('source', 'statement')
    if (delErr) throw delErr
    if (input.lines.length) {
      const { error } = await supabase!.from('contract_line_items').insert(
        input.lines.map((l) => ({ contract_id: contract.id, name: l.name || 'Other charge', quantity: 1, unit_price: l.amount, source: 'statement' }))
      )
      if (error) throw error
    }
    const { error: upErr } = await supabase!.from('contracts').update({ tax_total: input.tax, discount: input.credit }).eq('id', contract.id)
    if (upErr) throw upErr
    await recalculateContractTotal(contract.id)
    const { data: c } = await supabase!.from('contracts').select('total, amount_paid').eq('id', contract.id).single()
    if (c) await supabase!.from('contracts').update({ paid: Number(c.total) > 0 && Number(c.amount_paid) >= Number(c.total) }).eq('id', contract.id)
    const total = input.lines.reduce((s, l) => s + l.amount, 0) + input.tax - input.credit
    logAuditReal({
      entityType: 'contract', entityId: contract.id, caseId: input.caseId, action: 'update',
      summary: `Invoice updated from the "${input.sheetName.trim()}" statement — ${input.lines.length} item${input.lines.length === 1 ? '' : 's'} ordered, total $${total.toFixed(2)}`, changedBy: changedBy.id,
    })
  },

  /** Marks a contract as signed — called after a signature is captured, whether via SignRequest or the in-person pad. */
  async markContractSigned(contractId: string, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.markContractSigned(contractId); return }
    const { error } = await supabase!.from('contracts').update({ status: 'signed', signed_at: new Date().toISOString() }).eq('id', contractId)
    if (error) throw error
    logAuditReal({ entityType: 'contract', entityId: contractId, action: 'status_change', summary: 'Quote signed', changedBy: changedBy.id })
  },

  async toggleContractPaid(contractId: string, changedBy: StaffMember): Promise<Contract[]> {
    if (USE_MOCK) return delay(mockStore.toggleContractPaid(contractId, changedBy))
    const { data: current, error: fetchErr } = await supabase!.from('contracts').select('paid').eq('id', contractId).single()
    if (fetchErr) throw fetchErr
    const { error } = await supabase!.from('contracts').update({ paid: !current.paid }).eq('id', contractId)
    if (error) throw error
    logAuditReal({
      entityType: 'contract', entityId: contractId, action: 'status_change',
      summary: 'Toggled invoice paid/unpaid status', changedBy: changedBy.id,
    })
    return this.getContracts()
  },

  // -------------------------------------------------------------------
  // Quote builder — adds real General Price List items to a case's
  // invoice (creating the invoice as a draft if one doesn't exist yet),
  // with a per-line discount/increase on top of list price. This is the
  // same underlying contract/contract_line_items data as the Orders-tab
  // sync above — a "quote" is just a draft invoice.
  // -------------------------------------------------------------------

  /** Adds one GPL item as a new line on the case's quote/invoice. */
  async addGplItemToQuote(caseId: string, locationId: string, gplItem: { id: string; name: string; price: number }, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.addGplItemToQuote(caseId, locationId, gplItem, changedBy); return }
    const contract = await findOrCreateContract(caseId, locationId)
    const { error } = await supabase!.from('contract_line_items').insert({
      contract_id: contract.id, gpl_item_id: gplItem.id, name: gplItem.name, quantity: 1, unit_price: gplItem.price,
    })
    if (error) throw error
    await recalculateContractTotal(contract.id)
    logAuditReal({
      entityType: 'contract', entityId: contract.id, caseId, action: 'create',
      summary: `Added "${gplItem.name}" to the quote`, changedBy: changedBy.id,
    })
  },

  /** Sets a line item's discount (negative) or increase (positive) — the "family starts taking things off" adjustment. */
  async updateLineItemAdjustment(lineItemId: string, contractId: string, adjustmentAmount: number, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.updateLineItemAdjustment(lineItemId, contractId, adjustmentAmount, changedBy); return }
    const { error } = await supabase!.from('contract_line_items').update({ adjustment_amount: adjustmentAmount }).eq('id', lineItemId)
    if (error) throw error
    await recalculateContractTotal(contractId)
    logAuditReal({
      entityType: 'contract', entityId: contractId, action: 'update',
      summary: adjustmentAmount < 0 ? `Applied a $${Math.abs(adjustmentAmount).toFixed(2)} discount to a quote line` : adjustmentAmount > 0 ? `Applied a $${adjustmentAmount.toFixed(2)} increase to a quote line` : 'Cleared a quote line adjustment',
      changedBy: changedBy.id,
    })
  },

  /** Removes a GPL-sourced line item from the quote. For order-sourced lines, delete the order itself on the Orders tab instead — that keeps the two in sync. */
  async removeQuoteLineItem(lineItemId: string, contractId: string, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.removeQuoteLineItem(lineItemId, contractId, changedBy); return }
    const { error } = await supabase!.from('contract_line_items').delete().eq('id', lineItemId)
    if (error) throw error
    await recalculateContractTotal(contractId)
    logAuditReal({
      entityType: 'contract', entityId: contractId, action: 'delete',
      summary: 'Removed a line item from the quote', changedBy: changedBy.id,
    })
  },

  /**
   * Family-portal checkout scaffold. This is a UI-only simulation — it is
   * NOT wired to a real payment processor. Before accepting real payments,
   * replace this with Stripe Elements/Payment Element on the frontend and
   * a server-side (Supabase Edge Function) endpoint that creates a
   * PaymentIntent with your Stripe secret key. Never put a Stripe secret
   * key in frontend code.
   */
  async recordOnlinePayment(contractId: string): Promise<{ contracts: Contract[]; payment?: Payment }> {
    if (USE_MOCK) return delay(mockStore.recordOnlinePayment(contractId))
    throw new Error('Online payments require a Stripe backend integration — see api.ts comment.')
  },

  async getPayments(caseId?: string): Promise<Payment[]> {
    if (USE_MOCK) return delay(mockStore.getPayments(caseId))
    let query = supabase!.from('payments').select('*')
    if (caseId) query = query.eq('case_id', caseId)
    const { data, error } = await query
    if (error) throw error
    return (data ?? []).map((row: any) => ({
      id: row.id, contractId: row.contract_id, caseId: row.case_id, amount: Number(row.amount),
      method: row.method, reference: row.reference ?? undefined, receivedAt: row.received_at, recordedBy: row.recorded_by,
    }))
  },

  /**
   * Records one real payment — the "$2k now, rest in two days" case.
   * Unlike recordOnlinePayment (a Stripe-dependent full-payment stub),
   * this takes any amount and method, and can be called as many times as
   * needed against the same contract. amount_paid and the paid flag on
   * the contract are recomputed from the sum of every payment on it —
   * never set directly — so partial payments always add up correctly no
   * matter how many separate payments come in.
   */
  async recordPayment(input: {
    contractId: string; caseId: string; amount: number; method: PaymentMethod; reference?: string; receivedAt?: string
  }, changedBy: StaffMember): Promise<Payment> {
    if (USE_MOCK) return delay(mockStore.recordPayment(input, changedBy))
    const { data, error } = await supabase!.from('payments').insert({
      contract_id: input.contractId, case_id: input.caseId, amount: input.amount,
      method: input.method, reference: input.reference || null, recorded_by: changedBy.id,
      ...(input.receivedAt ? { received_at: input.receivedAt } : {}),
    }).select().single()
    if (error) throw error

    const { data: allPayments } = await supabase!.from('payments').select('amount').eq('contract_id', input.contractId)
    const totalPaid = (allPayments ?? []).reduce((sum, p) => sum + Number(p.amount), 0)
    const { data: contract } = await supabase!.from('contracts').select('total').eq('id', input.contractId).single()
    await supabase!.from('contracts').update({
      amount_paid: totalPaid, paid: contract ? totalPaid >= Number(contract.total) : false,
    }).eq('id', input.contractId)

    logAuditReal({
      entityType: 'payment', entityId: data.id, caseId: input.caseId, action: 'create',
      summary: `Recorded a $${input.amount.toFixed(2)} payment (${input.method.replace('_', ' ')})`, changedBy: changedBy.id,
    })

    return {
      id: data.id, contractId: data.contract_id, caseId: data.case_id, amount: Number(data.amount),
      method: data.method, reference: data.reference ?? undefined, receivedAt: data.received_at, recordedBy: data.recorded_by,
    }
  },

  // -------------------------------------------------------------------
  // Chain of Custody
  // -------------------------------------------------------------------

  async getCustodyLog(caseId?: string): Promise<CustodyLogEntry[]> {
    if (USE_MOCK) return delay(mockStore.getCustodyLog(caseId))
    let query = supabase!.from('custody_log').select('*, staff_members(name), cases(case_number, decedent_first_name, decedent_last_name)').order('timestamp', { ascending: true })
    if (caseId) query = query.eq('case_id', caseId)
    const { data, error } = await query
    if (error) throw error
    return (data ?? []).map(rowToCustodyLogEntry)
  },

  /** Records a chain-of-custody transition. This should be an append-only, auditable action in production. */
  async moveCustody(
    caseId: string,
    toStage: CustodyStage,
    movedBy: StaffMember,
    note?: string,
    /** When it really happened (ISO). Leave out for "just now". A time in the past is added to the history without changing where the case is now, unless it is the latest move. */
    at?: string
  ): Promise<{ cases: FuneralCase[]; log: CustodyLogEntry[] }> {
    if (USE_MOCK) return delay(mockStore.moveCustody(caseId, toStage, movedBy, note, at))
    const current = await this.getCase(caseId)
    const live = !at || Math.abs(Date.now() - new Date(at).getTime()) < 10 * 60 * 1000
    let applyStage = true
    if (!live) {
      const { data: last } = await supabase!.from('custody_log').select('timestamp').eq('case_id', caseId).order('timestamp', { ascending: false }).limit(1).maybeSingle()
      if (last && new Date(at!) < new Date(last.timestamp)) applyStage = false
    }
    if (applyStage) {
      const { error: caseErr } = await supabase!.from('cases').update({ custody_stage: toStage }).eq('id', caseId)
      if (caseErr) throw caseErr
    }
    const { error: logErr } = await supabase!.from('custody_log').insert({
      case_id: caseId, from_stage: current?.custodyStage, to_stage: toStage,
      moved_by: movedBy.id, note, ...(at ? { timestamp: at } : {}),
    })
    if (logErr) throw logErr
    if (!live || !applyStage) {
      const nm = current ? `${current.decedent.firstName} ${current.decedent.lastName}` : caseId
      logAuditReal({ entityType: 'custody', entityId: caseId, caseId, action: 'status_change', summary: `Recorded ${nm}: ${CUSTODY_STAGE_LABELS[toStage] ?? toStage} at ${at}`, changedBy: movedBy.id })
      const [cases, log] = await Promise.all([this.getCases(), this.getCustodyLog()])
      return { cases, log }
    }
    if (toStage === 'scene_first_call') this.firePush({ type: 'case', caseId, event: 'pickup' })
    const decedentName = current ? `${current.decedent.firstName} ${current.decedent.lastName}` : caseId
    this.notifySlack(`📦 ${decedentName} moved to *${toStage.replace(/_/g, ' ')}* — by ${movedBy.name}`)
    logAuditReal({
      entityType: 'custody', entityId: caseId, caseId, action: 'status_change',
      summary: `Moved ${decedentName} to ${CUSTODY_STAGE_LABELS[toStage] ?? toStage.replace(/_/g, ' ')}`, changedBy: movedBy.id,
    })
    // One specific, meaningful moment gets a family text — not every stage
    // change, which would feel clinical rather than reassuring.
    if (toStage === 'funeral_home' && current) {
      const contactPhone = current.contacts.find((ct) => ct.isPrimary)?.phone ?? current.contacts[0]?.phone
      if (contactPhone) {
        this.notifyFamilySms(
          contactPhone,
          `This is ${getCompanyName()}. We want you to know that ${current.decedent.firstName} has arrived safely at our care facility and is being treated with the utmost care and respect. We are here for you and your family every step of the way.`
        )
      }
    }
    const [cases, log] = await Promise.all([this.getCases(), this.getCustodyLog()])
    return { cases, log }
  },

  /** Fixes the time, place or note of an entry in a case's custody history. The row is stamped as edited and the change goes in the Activity log. */
  async updateCustodyEntry(id: string, patch: { timestamp?: string; toStage?: CustodyStage; note?: string }, by: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.updateCustodyEntry(id, patch, by); return }
    const { data: before, error: e0 } = await supabase!.from('custody_log').select('*').eq('id', id).single()
    if (e0 || !before) throw e0 ?? new Error('That entry was not found.')
    const row: Record<string, unknown> = { edited_at: new Date().toISOString(), edited_by_name: by.name }
    if (patch.timestamp) row.timestamp = patch.timestamp
    if (patch.toStage) row.to_stage = patch.toStage
    if ('note' in patch) row.note = patch.note?.trim() || null
    const { error } = await supabase!.from('custody_log').update(row).eq('id', id)
    if (error) throw error
    await this.followLatestCustody(before.case_id)
    logAuditReal({ entityType: 'custody', entityId: before.case_id, caseId: before.case_id, action: 'update', summary: `Corrected a custody entry: was ${before.to_stage} at ${before.timestamp}${before.note ? ` (“${before.note}”)` : ''}; now ${patch.toStage ?? before.to_stage} at ${patch.timestamp ?? before.timestamp}`, changedBy: by.id })
  },

  async deleteCustodyEntry(id: string, by: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.deleteCustodyEntry(id, by); return }
    const { data: before } = await supabase!.from('custody_log').select('*').eq('id', id).maybeSingle()
    const { error } = await supabase!.from('custody_log').delete().eq('id', id)
    if (error) throw error
    if (before) {
      await this.followLatestCustody(before.case_id)
      logAuditReal({ entityType: 'custody', entityId: before.case_id, caseId: before.case_id, action: 'delete', summary: `Removed a custody entry: ${before.to_stage} at ${before.timestamp}${before.note ? ` (“${before.note}”)` : ''}`, changedBy: by.id })
    }
  },

  /** After a history entry is fixed or removed, the case's current location is whatever its latest entry says. */
  async followLatestCustody(caseId: string): Promise<void> {
    const { data: last } = await supabase!.from('custody_log').select('to_stage').eq('case_id', caseId).order('timestamp', { ascending: false }).limit(1).maybeSingle()
    if (last) await supabase!.from('cases').update({ custody_stage: last.to_stage }).eq('id', caseId)
  },

  // -------------------------------------------------------------------
  // Scheduling
  // -------------------------------------------------------------------

  async getVehicles(locationId?: string): Promise<Vehicle[]> {
    if (USE_MOCK) {
      const rows = mockStore.getVehicles()
      return delay(locationId ? rows.filter((v) => v.locationId === locationId) : rows)
    }
    let query = supabase!.from('vehicles').select('*')
    if (locationId) query = query.eq('location_id', locationId)
    const { data, error } = await query
    if (error) throw error
    return (data ?? []).map(rowToVehicle)
  },

  async getCalendarEvents(locationId?: string): Promise<CalendarEvent[]> {
    if (USE_MOCK) {
      const rows = mockStore.getEvents()
      return delay(locationId ? rows.filter((e) => e.locationId === locationId) : rows)
    }
    let query = supabase!.from('calendar_events').select('*, event_participants(staff_id)')
    if (locationId) query = query.eq('location_id', locationId)
    const { data, error } = await query
    if (error) throw error
    return (data ?? []).map(rowToEvent)
  },

  /** Checks for staff/vehicle double-booking before a create/edit is saved. */
  async findSchedulingConflicts(
    start: string,
    end: string,
    participantIds: string[],
    vehicleId: string | undefined,
    excludeEventId?: string
  ): Promise<SchedulingConflict[]> {
    if (USE_MOCK) return delay(mockStore.findConflicts(start, end, participantIds, vehicleId, excludeEventId))

    // Overlapping-range check done client-side against everything in a
    // generous window around the requested time, rather than a tight SQL
    // overlap query — simpler to keep correct, and event volume here is
    // small enough that this is fine. A real high-volume system would want
    // this as a Postgres function for atomicity instead.
    const windowStart = new Date(new Date(start).getTime() - 24 * 60 * 60 * 1000).toISOString()
    const windowEnd = new Date(new Date(end).getTime() + 24 * 60 * 60 * 1000).toISOString()
    const { data, error } = await supabase!
      .from('calendar_events')
      .select('*, event_participants(staff_id)')
      .gte('start_at', windowStart)
      .lte('start_at', windowEnd)
    if (error) throw error

    const events = (data ?? []).map(rowToEvent).filter((e) => e.id !== excludeEventId)
    const overlaps = (aStart: string, aEnd: string, bStart: string, bEnd: string) => aStart < bEnd && bStart < aEnd
    const [staffRows, vehicleRows] = await Promise.all([this.getStaff(), this.getVehicles()])

    const conflicts: SchedulingConflict[] = []
    for (const e of events) {
      if (!overlaps(start, end, e.start, e.end)) continue
      for (const pid of participantIds) {
        if (e.participantIds.includes(pid)) {
          const person = staffRows.find((s) => s.id === pid)
          conflicts.push({ kind: 'staff', resourceId: pid, resourceName: person?.name ?? pid, conflictingEvent: e })
        }
      }
      if (vehicleId && e.vehicleId === vehicleId) {
        const vehicle = vehicleRows.find((v) => v.id === vehicleId)
        conflicts.push({ kind: 'vehicle', resourceId: vehicleId, resourceName: vehicle?.name ?? vehicleId, conflictingEvent: e })
      }
    }
    return conflicts
  },

  async createEvent(input: Omit<CalendarEvent, 'id'>, changedBy: StaffMember): Promise<CalendarEvent> {
    if (USE_MOCK) return delay(mockStore.createEvent(input, changedBy))
    const { data: eventRow, error } = await supabase!.from('calendar_events').insert(eventToRow(input)).select().single()
    if (error) throw error
    if (input.participantIds?.length) {
      const { error: partErr } = await supabase!
        .from('event_participants')
        .insert(input.participantIds.map((staffId) => ({ event_id: eventRow.id, staff_id: staffId })))
      if (partErr) throw partErr
    }
    const { data: full, error: fetchErr } = await supabase!
      .from('calendar_events').select('*, event_participants(staff_id)').eq('id', eventRow.id).single()
    if (fetchErr) throw fetchErr
    logAuditReal({
      entityType: 'event', entityId: eventRow.id, caseId: input.caseId, action: 'create',
      summary: `Scheduled "${input.title}"`, changedBy: changedBy.id,
    })
    return rowToEvent(full)
  },

  async deleteEvent(id: string, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.deleteEvent(id, changedBy); return }
    const { data: ev } = await supabase!.from('calendar_events').select('title, case_id').eq('id', id).maybeSingle()
    await supabase!.from('event_participants').delete().eq('event_id', id)
    const { error } = await supabase!.from('calendar_events').delete().eq('id', id)
    if (error) throw error
    logAuditReal({ entityType: 'event', entityId: id, caseId: ev?.case_id ?? undefined, action: 'delete', summary: `Removed "${ev?.title ?? 'event'}"`, changedBy: changedBy.id })
  },

  /** Puts the Vital Sheet's rosary / graveside (and any other extra) on the Calendar and TV Board, one event each. Matches earlier ones by label so assigned attendants are kept. */
  async syncVitalEvents(c: FuneralCase, items: import('@/lib/vitalToCase').VitalEventItem[], changedBy: StaffMember): Promise<void> {
    const name = `${c.decedent.firstName} ${c.decedent.lastName}`
    if (USE_MOCK) { mockStore.syncVitalEvents(c, items, changedBy); return }
    const { data: existing, error } = await supabase!.from('calendar_events').select('*').eq('case_id', c.id).eq('source', 'vital')
    if (error) throw error
    const left = new Map((existing ?? []).map((e: { id: string; label: string | null }) => [e.label ?? '', e.id]))
    const was = new Map((existing ?? []).map((e: { id: string; location_text: string | null; place_confirmed?: boolean }) => [e.id, e]))
    for (const it of items) {
      const row = { title: `${name} — ${it.label}`, type: it.type, start_at: it.start, end_at: it.end, location_text: it.place ?? null, label: it.label }
      const id = left.get(it.label)
      if (id) {
        const old = was.get(id)
        await supabase!.from('calendar_events').update({ ...row, ...(old?.place_confirmed && (old.location_text ?? null) !== (it.place ?? null) ? { place_confirmed: false } : {}) }).eq('id', id); left.delete(it.label)
      }
      else await supabase!.from('calendar_events').insert({ ...row, org_id: c.orgId, location_id: c.locationId, case_id: c.id, source: 'vital' })
    }
    for (const id of left.values()) { await supabase!.from('event_participants').delete().eq('event_id', id); await supabase!.from('calendar_events').delete().eq('id', id) }
  },

  async updateEvent(id: string, patch: Partial<CalendarEvent>, changedBy: StaffMember): Promise<CalendarEvent | undefined> {
    if (USE_MOCK) return delay(mockStore.updateEvent(id, patch, changedBy))
    const row = eventToRow(patch)
    if (Object.keys(row).length > 0) {
      const { error } = await supabase!.from('calendar_events').update(row).eq('id', id)
      if (error) throw error
    }
    if (patch.participantIds) {
      const { error: deleteErr } = await supabase!.from('event_participants').delete().eq('event_id', id)
      if (deleteErr) throw deleteErr
      if (patch.participantIds.length) {
        const { error: insertErr } = await supabase!
          .from('event_participants')
          .insert(patch.participantIds.map((staffId) => ({ event_id: id, staff_id: staffId })))
        if (insertErr) throw insertErr
      }
    }
    const { data: full, error: fetchErr } = await supabase!
      .from('calendar_events').select('*, event_participants(staff_id)').eq('id', id).single()
    if (fetchErr) throw fetchErr
    logAuditReal({
      entityType: 'event', entityId: id, caseId: full.case_id ?? undefined, action: 'update',
      summary: `Updated "${full.title}"`, changedBy: changedBy.id,
    })
    return rowToEvent(full)
  },

  // -------------------------------------------------------------------
  // Vendor / item order confirmation tracking
  // -------------------------------------------------------------------

  async getOrders(caseId: string): Promise<ServiceOrder[]> {
    if (USE_MOCK) return delay(mockStore.getOrders(caseId))
    const { data, error } = await supabase!.from('service_orders').select('*').eq('case_id', caseId)
    if (error) throw error
    return (data ?? []).map(rowToServiceOrder)
  },

  /** Service orders for many cases in ONE request. */
  async getOrdersForCases(caseIds: string[]): Promise<ServiceOrder[]> {
    if (!caseIds.length) return []
    if (USE_MOCK) return (await Promise.all(caseIds.map((id) => delay(mockStore.getOrders(id))))).flat()
    const { data, error } = await supabase!.from('service_orders').select('*').in('case_id', caseIds)
    if (error) throw error
    return (data ?? []).map(rowToServiceOrder)
  },

  async addOrder(caseId: string, item: string, changedBy: StaffMember): Promise<ServiceOrder> {
    if (USE_MOCK) return delay(mockStore.addOrder(caseId, item, changedBy))
    const { data, error } = await supabase!.from('service_orders').insert({ case_id: caseId, item, status: 'pending' }).select().single()
    if (error) throw error
    logAuditReal({
      entityType: 'order', entityId: data.id, caseId, action: 'create',
      summary: `Added order: ${item}`, changedBy: changedBy.id,
    })
    // Every order becomes a task too — same status lifecycle, kept in
    // sync automatically from here on.
    await supabase!.from('case_tasks').insert({
      case_id: caseId, label: item, category: suggestTaskCategory(item), status: 'pending', linked_order_id: data.id,
    })
    return rowToServiceOrder(data)
  },

  async updateOrderStatus(orderId: string, status: OrderStatus, changedBy: StaffMember): Promise<ServiceOrder[]> {
    if (USE_MOCK) return delay(mockStore.updateOrderStatus(orderId, status, changedBy))
    const patch: Record<string, unknown> = { status }
    const now = new Date().toISOString()
    if (status === 'ordered') { patch.ordered_by = changedBy.id; patch.ordered_at = now }
    if (status === 'confirmed') { patch.confirmed_by = changedBy.id; patch.confirmed_at = now }
    const { data: order, error } = await supabase!.from('service_orders').update(patch).eq('id', orderId).select('item, case_id').single()
    if (error) throw error
    await supabase!.from('case_tasks').update({ status }).eq('linked_order_id', orderId)
    logAuditReal({
      entityType: 'order', entityId: orderId, caseId: order?.case_id, action: 'status_change',
      summary: `Order "${order?.item}" marked ${TASK_STATUS_LABELS[status]}`, changedBy: changedBy.id,
    })
    return []
  },

  /** Sets or clears the price shown in the Orders tab's running quote total. Pass undefined to clear it. */
  async updateOrderPrice(orderId: string, price: number | undefined, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.updateOrderPrice(orderId, price, changedBy); return }
    const { data: order, error } = await supabase!.from('service_orders').update({ price: price ?? null }).eq('id', orderId).select('item, case_id, cases(location_id)').single()
    if (error) throw error
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const locationId = (order as any)?.cases?.location_id
    if (order && locationId) {
      await syncOrderPriceToContract(order.case_id, locationId, orderId, order.item, price)
    }
    logAuditReal({
      entityType: 'order', entityId: orderId, caseId: order?.case_id, action: 'update',
      summary: `Updated price for order "${order?.item}"`, changedBy: changedBy.id,
    })
  },

  /** Removes an order entirely — for when a family decides against an item after seeing the quote total. */
  async deleteOrder(orderId: string, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.deleteOrder(orderId, changedBy); return }
    const { data: order } = await supabase!.from('service_orders').select('item, case_id').eq('id', orderId).single()
    await removeOrderFromContract(orderId)
    const { error } = await supabase!.from('service_orders').delete().eq('id', orderId)
    if (error) throw error
    if (order) {
      logAuditReal({
        entityType: 'order', entityId: orderId, caseId: order.case_id, action: 'delete',
        summary: `Removed order "${order.item}"`, changedBy: changedBy.id,
      })
    }
  },

  // -------------------------------------------------------------------
  // Inbound email → case matching
  //
  // The actual inbox polling (Microsoft Graph against
  // info@casillasfuneralhome.com) runs server-side in a Supabase Edge
  // Function — see supabase/functions/sync-inbox/. It writes matched rows
  // into an `inbound_emails` table; these functions just read/update that
  // table. Nothing here talks to Microsoft directly, and nothing here
  // should ever hold a Graph token client-side.
  // -------------------------------------------------------------------

  async getEmails(filter?: { caseId?: string; needsReview?: boolean }): Promise<InboundEmail[]> {
    if (USE_MOCK) return delay(mockStore.getEmails(filter))
    let query = supabase!.from('inbound_emails').select('*').order('received_at', { ascending: false })
    if (filter?.caseId) query = query.eq('case_id', filter.caseId)
    if (filter?.needsReview) query = query.in('match_status', ['suggested', 'unmatched']).eq('direction', 'in')
    if (!filter?.caseId) query = query.limit(400) // newest 400 is plenty for the Inbox
    const { data, error } = await query
    if (error) throw error
    return (data ?? []).map(rowToEmail)
  },

  /** Light check used by the new-email pop-up: received mail newer than a timestamp (no bodies), for one company. */
  async getNewInbound(since: string, orgId?: string): Promise<InboundEmail[]> {
    if (USE_MOCK) return delay(mockStore.getEmails().filter((e) => e.direction === 'in' && e.receivedAt > since && mockStore.emailOrgId(e) === (orgId ?? mockStore.emailOrgId(e))))
    let q = supabase!.from('inbound_emails')
      .select('id, graph_message_id, from_address, from_name, subject, preview, received_at, case_id, match_status, direction, junk')
      .eq('direction', 'in').neq('match_status', 'ignored').gt('received_at', since)
      .order('received_at', { ascending: true }).limit(10)
    if (orgId) q = q.setHeader('x-org-id', orgId)
    const { data, error } = await q
    if (error) throw error
    return (data ?? []).map(rowToEmail)
  },

  /** Current state of a few emails, so pop-ups can update when someone else files or ignores them. */
  async getEmailStatuses(ids: string[], orgId?: string): Promise<InboundEmail[]> {
    if (ids.length === 0) return []
    if (USE_MOCK) return delay(mockStore.getEmails().filter((e) => ids.includes(e.id)))
    let q = supabase!.from('inbound_emails')
      .select('id, graph_message_id, from_address, from_name, subject, preview, received_at, case_id, match_status, direction, confirmed_by, confirmed_at')
      .in('id', ids)
    if (orgId) q = q.setHeader('x-org-id', orgId)
    const { data, error } = await q
    if (error) throw error
    return (data ?? []).map(rowToEmail)
  },

  /** Just the decedent's name for a case, looked up inside a given company (pop-ups). */
  async getCaseName(caseId: string, orgId?: string): Promise<string | undefined> {
    if (USE_MOCK) {
      const c = mockStore.getCase(caseId)
      return c ? `${c.decedent.firstName} ${c.decedent.lastName}` : undefined
    }
    let q = supabase!.from('cases').select('decedent_first_name, decedent_last_name').eq('id', caseId)
    if (orgId) q = q.setHeader('x-org-id', orgId)
    const { data } = await q.maybeSingle()
    return data ? `${data.decedent_first_name} ${data.decedent_last_name}` : undefined
  },

  /** Sends an email from the shared mailbox. The server records who sent it. */
  async sendEmail(
    params: { to: string; subject: string; body: string; caseId?: string; replyToEmailId?: string; attachments?: { name: string; contentType: string; base64: string }[] },
    sentBy: StaffMember
  ): Promise<InboundEmail> {
    if (USE_MOCK) return delay(mockStore.sendEmail({ to: params.to, subject: params.subject, body: params.body, caseId: params.caseId, replyToEmailId: params.replyToEmailId }, sentBy))
    const { data, error } = await supabase!.functions.invoke('email-send', { body: { ...params, orgId: sentBy.orgId } })
    if (error) {
      const context = (error as { context?: Response }).context
      if (context) {
        try {
          const errBody = await context.clone().json()
          throw new Error(errBody?.error ?? error.message)
        } catch (e) {
          if (e instanceof Error && e.message !== error.message && !(e instanceof SyntaxError)) throw e
        }
      }
      throw error
    }
    if (data?.error) throw new Error(data.error)
    const email = rowToEmail(data.email)
    logAuditReal({
      entityType: 'email', entityId: email.id, caseId: params.caseId ?? email.caseId, action: 'create',
      summary: `Emailed ${params.to} \u2014 "${params.subject}"${params.attachments?.length ? ' (PDF attached)' : ''}`, changedBy: sentBy.id,
    })
    return email
  },

  async confirmEmailMatch(emailId: string, caseId: string, changedBy: StaffMember): Promise<InboundEmail[]> {
    if (USE_MOCK) return delay(mockStore.confirmEmailMatch(emailId, caseId, changedBy))
    const { error } = await supabase!.from('inbound_emails').update({
      case_id: caseId, match_status: 'confirmed', confirmed_by: changedBy.id, confirmed_at: new Date().toISOString(),
    }).eq('id', emailId)
    if (error) throw error
    logAuditReal({
      entityType: 'email', entityId: emailId, caseId, action: 'update',
      summary: 'Confirmed email match to case', changedBy: changedBy.id,
    })
    return this.getEmails()
  },

  /** Moves an email to (or back from) Junk & Marketing. Nothing is deleted; the original stays in the mailbox. */
  async setEmailJunk(emailId: string, junk: boolean, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.setEmailJunk(emailId, junk, changedBy); return }
    const { error } = await supabase!.from('inbound_emails').update({ junk }).eq('id', emailId)
    if (error) throw error
    logAuditReal({ entityType: 'email', entityId: emailId, action: 'update', summary: junk ? 'Moved an email to Junk & Marketing' : 'Moved an email back out of Junk', changedBy: changedBy.id })
  },

  async ignoreEmail(emailId: string, changedBy: StaffMember): Promise<InboundEmail[]> {
    if (USE_MOCK) return delay(mockStore.ignoreEmail(emailId, changedBy))
    const { error } = await supabase!.from('inbound_emails').update({ match_status: 'ignored' }).eq('id', emailId)
    if (error) throw error
    logAuditReal({
      entityType: 'email', entityId: emailId, action: 'update',
      summary: 'Marked email as not case-relevant', changedBy: changedBy.id,
    })
    return this.getEmails()
  },

  /**
   * Runs one of the two per-attachment actions a staff member can take on
   * a matched email: "extract" reads it with Claude and returns fields to
   * review (nothing saved automatically); "save" just stores the file on
   * the case. Attachment content is only ever fetched at this moment, for
   * this one attachment — never in bulk.
   */
  async actOnEmailAttachment(params: {
    graphMessageId: string
    attachmentId: string
    filename: string
    contentType: string
    action: 'extract' | 'save'
    caseId: string
    changedBy: StaffMember
  }): Promise<{ action: 'extract'; extracted: ExtractedCaseData } | { action: 'save'; document: CaseDocument }> {
    if (USE_MOCK) {
      if (params.action === 'save') {
        return delay({
          action: 'save',
          document: await mockStore.addDocument(
            { caseId: params.caseId, name: params.filename, category: 'other', url: '', uploadedBy: params.changedBy.id },
            params.changedBy
          ),
        })
      }
      return delay({
        action: 'extract',
        extracted: {
          decedentFirstName: 'Sample', decedentLastName: 'FromAttachment',
          confidence: 'medium',
          notes: 'Placeholder — mock mode doesn\u2019t call the real extraction service.',
        },
      })
    }

    const { data, error } = await supabase!.functions.invoke('email-attachment-action', {
      body: { ...params, changedBy: params.changedBy.id },
    })
    if (error) {
      const context = (error as { context?: Response }).context
      if (context) {
        try {
          const errBody = await context.clone().json()
          throw new Error(errBody?.error ?? error.message)
        } catch {
          // fall through
        }
      }
      throw error
    }
    if (data.action === 'save') {
      logAuditReal({
        entityType: 'document', entityId: data.document.id, caseId: params.caseId, action: 'create',
        summary: `Saved email attachment "${params.filename}" to case`, changedBy: params.changedBy.id,
      })
    } else {
      logAuditReal({
        entityType: 'case', entityId: params.caseId, caseId: params.caseId, action: 'update',
        summary: `Extracted info from email attachment "${params.filename}" for review`, changedBy: params.changedBy.id,
      })
    }
    return data
  },

  // -------------------------------------------------------------------
  // E-signature requests (SignRequest API)
  //
  // Sending a document for signature requires a SignRequest API key,
  // which — like Stripe — must never live in frontend code. The real
  // implementation calls a Supabase Edge Function (see
  // supabase/functions/send-signature-request/) that holds the key
  // server-side and calls SignRequest's REST API. A second function
  // (supabase/functions/signrequest-webhook/) receives SignRequest's
  // "document signed" callback and updates the request status — the
  // frontend never polls SignRequest directly.
  // -------------------------------------------------------------------

  async getSignatureRequests(caseId?: string): Promise<SignatureRequest[]> {
    if (USE_MOCK) return delay(mockStore.getSignatureRequests(caseId))
    let query = supabase!.from('signature_requests').select('*')
    if (caseId) query = query.eq('case_id', caseId)
    const { data, error } = await query
    if (error) throw error
    return (data ?? []).map(rowToSignatureRequest)
  },

  /**
   * `pdfBlob` is required in real mode — the caller (CaseDetail) generates
   * it from the on-screen form via `pdfFromElement()` before calling this.
   * Ignored in mock mode, which just simulates the whole flow.
   */
  async createSignatureRequest(
    input: Omit<SignatureRequest, 'id' | 'status' | 'sentAt'>,
    changedBy: StaffMember,
    pdfBlob?: Blob
  ): Promise<SignatureRequest> {
    if (USE_MOCK) return delay(mockStore.createSignatureRequest(input, changedBy))

    if (!pdfBlob) throw new Error('A generated PDF is required to send for signature.')

    const path = `pending-signature/${input.caseId}/${Date.now()}-${input.documentName.replace(/[^a-z0-9]/gi, '-')}.pdf`
    const { error: uploadErr } = await supabase!.storage.from('case-documents').upload(path, pdfBlob, {
      contentType: 'application/pdf',
    })
    if (uploadErr) throw uploadErr

    const { data, error } = await supabase!.functions.invoke('esign', {
      body: { ...input, action: 'create', documentStoragePath: path },
    })
    if (error) {
      // supabase-js's default error for a non-2xx Edge Function response is
      // a generic "Edge Function returned a non-2xx status code" with none
      // of the actual detail our function put in its JSON body. The real
      // reason is sitting in `error.context`, the raw Response object —
      // read it out so the UI shows something actually diagnosable instead
      // of sending you back to the Supabase logs every time.
      const context = (error as { context?: Response }).context
      if (context) {
        try {
          const body = await context.clone().json()
          throw new Error(body?.error ?? error.message)
        } catch {
          // context wasn't JSON — fall through to the generic message
        }
      }
      throw error
    }
    logAuditReal({
      entityType: 'signature_request', entityId: data.id, caseId: input.caseId, action: 'create',
      summary: `Sent "${input.documentName}" to ${input.signerName} for signature`, changedBy: changedBy.id,
    })
    return rowToSignatureRequest(data)
  },

  /** The signing page a family member sees — no login; the secret in their link is the key. */
  esignPublic: {
    async get(token: string): Promise<{ documentName: string; signerName: string; status: string; orgName: string; pdfUrl?: string; signedUrl?: string; signedAt?: string; fields?: import('./esignFields').SignField[] }> {
      if (USE_MOCK) {
        const r = mockStore.getSignatureRequests().find((x) => x.token === token)
        if (!r) throw new Error('This signing link is not valid.')
        return { documentName: r.documentName, signerName: r.signerName, status: r.status === 'sent' ? 'viewed' : r.status, orgName: 'Casillas Funeral Home', signedAt: r.signedAt, fields: r.fields }
      }
      return esignCall({ action: 'get', token })
    },
    async sign(token: string, name: string, signature: string | null, values?: Record<string, string>): Promise<{ signedUrl?: string }> {
      if (USE_MOCK) { const r = mockStore.getSignatureRequests().find((x) => x.token === token); if (r) mockStore.simulateSignatureComplete(r.id); return {} }
      return esignCall({ action: 'sign', token, name, signature, values, consent: true })
    },
    async decline(token: string): Promise<void> {
      if (USE_MOCK) return
      await esignCall({ action: 'decline', token })
    },
  },

  /** A short-lived link to open the signed copy (or any saved signature file). Older rows hold a full web address already. */
  async getSignedCopyUrl(pathOrUrl: string): Promise<string> {
    if (/^https?:/i.test(pathOrUrl)) return pathOrUrl
    return this.getDocumentSignedUrl(pathOrUrl)
  },

  /** Mock-only helper for demoing the flow without a real SignRequest webhook. */
  async simulateSignatureComplete(requestId: string): Promise<SignatureRequest[]> {
    if (USE_MOCK) return delay(mockStore.simulateSignatureComplete(requestId))
    return this.getSignatureRequests()
  },

  // -------------------------------------------------------------------
  // Document → case extraction
  //
  // Reads an uploaded document (intake form, hospital paperwork, an
  // existing invoice, etc.) via Claude and returns structured fields to
  // pre-fill a New Case form with. This never creates a case directly —
  // the frontend always routes the result through the normal case form
  // for a staff member to review and confirm first.
  // -------------------------------------------------------------------

  async extractCaseFromDocument(file: File): Promise<ExtractedCaseData> {
    if (USE_MOCK) {
      return delay({
        decedentFirstName: 'Sample', decedentLastName: 'Extraction',
        dateOfDeath: new Date().toISOString().slice(0, 10),
        placeOfDeath: 'Example Hospital',
        disposition: 'undetermined', type: 'at_need',
        contactName: 'Jane Sample', contactRelationship: 'Daughter',
        confidence: 'medium',
        notes: 'This is placeholder data — mock mode doesn\u2019t call the real extraction service. Connect Supabase to test with a real document.',
      }, 400)
    }

    const fileBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        const result = reader.result as string
        resolve(result.split(',')[1] ?? '') // strip the "data:...;base64," prefix
      }
      reader.onerror = () => reject(new Error('Could not read the uploaded file.'))
      reader.readAsDataURL(file)
    })

    const { data, error } = await supabase!.functions.invoke('extract-case-data', {
      body: { fileBase64, mediaType: file.type },
    })
    if (error) {
      const context = (error as { context?: Response }).context
      if (context) {
        try {
          const body = await context.clone().json()
          throw new Error(body?.error ?? error.message)
        } catch {
          // fall through to generic error below
        }
      }
      throw error
    }
    return data as ExtractedCaseData
  },

  // -------------------------------------------------------------------
  // Audit log
  // -------------------------------------------------------------------

  // -------------------------------------------------------------------
  // Staff time off
  // -------------------------------------------------------------------

  async getTimeOff(): Promise<StaffTimeOff[]> {
    if (USE_MOCK) return delay(mockStore.getTimeOff())
    const { data, error } = await supabase!.from('staff_time_off').select('*')
    if (error) throw error
    return (data ?? []).map(rowToTimeOff)
  },

  /** Manager+ only, enforced by RLS and by the caller checking canAssignStaff before showing the UI. */
  async addTimeOff(entry: Omit<StaffTimeOff, 'id'>, changedBy: StaffMember): Promise<StaffTimeOff> {
    if (USE_MOCK) return delay(mockStore.addTimeOff(entry, changedBy))
    const { data, error } = await supabase!.from('staff_time_off').insert({
      staff_id: entry.staffId, start_date: entry.startDate, end_date: entry.endDate,
      type: entry.type, notes: entry.notes ?? null, created_by: changedBy.id,
    }).select().single()
    if (error) throw error
    const staffList = await this.getStaff()
    const person = staffList.find((s) => s.id === entry.staffId)
    const typeLabel = entry.type === 'other_off' ? 'off' : entry.type
    this.notifySlack(`📅 ${person?.name ?? 'Someone'} marked as *${typeLabel}* ${entry.startDate} – ${entry.endDate}`)
    logAuditReal({
      entityType: 'staff', entityId: entry.staffId, action: 'create',
      summary: `Marked ${person?.name ?? entry.staffId} as ${typeLabel} from ${entry.startDate} to ${entry.endDate}`,
      changedBy: changedBy.id,
    })
    return rowToTimeOff(data)
  },

  async deleteTimeOff(id: string, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.deleteTimeOff(id, changedBy); return }
    const { data: entry } = await supabase!.from('staff_time_off').select('staff_id, type').eq('id', id).single()
    const { error } = await supabase!.from('staff_time_off').delete().eq('id', id)
    if (error) throw error
    if (entry) {
      logAuditReal({
        entityType: 'staff', entityId: entry.staff_id, action: 'delete',
        summary: `Removed a ${entry.type === 'other_off' ? 'off' : entry.type} entry`, changedBy: changedBy.id,
      })
    }
  },

  // -------------------------------------------------------------------
  // Internal staff chat — 1:1 and group conversations
  // -------------------------------------------------------------------

  /**
   * Every conversation the current user is part of, with the last message
   * and unread count already computed — what the sidebar list needs
   * directly, no further joins required by the caller.
   */
  async getConversations(currentUserId: string): Promise<ChatConversation[]> {
    if (USE_MOCK) return delay(mockStore.getConversations(currentUserId))

    const { data: myRows, error: myErr } = await supabase!
      .from('chat_participants')
      .select('conversation_id, last_read_at')
      .eq('staff_id', currentUserId)
    if (myErr) throw myErr
    if (!myRows?.length) return []

    const convIds = myRows.map((r) => r.conversation_id)
    const lastReadByConv = new Map(myRows.map((r) => [r.conversation_id, r.last_read_at]))

    const [{ data: convRows, error: convErr }, { data: allParticipants }, staffList] = await Promise.all([
      supabase!.from('chat_conversations').select('*').in('id', convIds),
      supabase!.from('chat_participants').select('conversation_id, staff_id').in('conversation_id', convIds),
      this.getStaff(),
    ])
    if (convErr) throw convErr

    const { data: allMessages } = await supabase!
      .from('chat_messages')
      .select('*')
      .in('conversation_id', convIds)
      .order('created_at', { ascending: false })

    const staffNameById = new Map(staffList.map((s) => [s.id, s.name]))

    return (convRows ?? []).map((conv) => {
      const participantIds = (allParticipants ?? []).filter((p) => p.conversation_id === conv.id).map((p) => p.staff_id)
      const messagesForConv = (allMessages ?? []).filter((m) => m.conversation_id === conv.id)
      const lastReadAt = lastReadByConv.get(conv.id)
      const unreadCount = messagesForConv.filter((m) => m.sender_id !== currentUserId && (!lastReadAt || m.created_at > lastReadAt)).length

      return {
        id: conv.id,
        name: conv.name ?? undefined,
        isGroup: conv.is_group,
        participantIds,
        participantNames: participantIds.map((id) => staffNameById.get(id) ?? 'Unknown'),
        createdBy: conv.created_by,
        createdAt: conv.created_at,
        lastMessage: messagesForConv[0]
          ? { body: messagesForConv[0].body, senderId: messagesForConv[0].sender_id, createdAt: messagesForConv[0].created_at }
          : undefined,
        unreadCount,
      }
    }).sort((a, b) => (b.lastMessage?.createdAt ?? b.createdAt).localeCompare(a.lastMessage?.createdAt ?? a.createdAt))
  },

  /** Full message history for one conversation. */
  async getConversationMessages(conversationId: string): Promise<ChatMessage[]> {
    if (USE_MOCK) return delay(mockStore.getConversationMessages(conversationId))
    const { data, error } = await supabase!
      .from('chat_messages')
      .select('*')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true })
    if (error) throw error
    return (data ?? []).map(rowToChatMessage)
  },

  /**
   * Starts a new conversation — pass one other person for a 1:1, or
   * several for a group (with an optional name; auto-generated from
   * participant names if left blank). Returns the new conversation's id.
   */
  async createConversation(participantIds: string[], name: string | undefined, currentUser: StaffMember): Promise<string> {
    const allParticipantIds = Array.from(new Set([...participantIds, currentUser.id]))
    if (USE_MOCK) return delay(mockStore.createConversation(allParticipantIds, name, currentUser))

    const isGroup = allParticipantIds.length > 2
    const { data: conv, error } = await supabase!
      .from('chat_conversations')
      .insert({ name: name || null, is_group: isGroup, created_by: currentUser.id })
      .select()
      .single()
    if (error) throw error

    const { error: partErr } = await supabase!
      .from('chat_participants')
      .insert(allParticipantIds.map((staffId) => ({ conversation_id: conv.id, staff_id: staffId })))
    if (partErr) throw partErr

    return conv.id
  },

  async sendMessage(conversationId: string, body: string, sender: StaffMember): Promise<ChatMessage> {
    if (USE_MOCK) return delay(mockStore.sendMessage(conversationId, body, sender))
    const { data, error } = await supabase!
      .from('chat_messages')
      .insert({ conversation_id: conversationId, sender_id: sender.id, body })
      .select()
      .single()
    if (error) throw error
    this.firePush({ type: 'message', conversationId })
    return rowToChatMessage(data)
  },

  /** Marks a conversation as read up to now, for the current user only. */
  async markConversationRead(conversationId: string, currentUserId: string): Promise<void> {
    if (USE_MOCK) { mockStore.markConversationRead(conversationId, currentUserId); return }
    const { error } = await supabase!
      .from('chat_participants')
      .update({ last_read_at: new Date().toISOString() })
      .eq('conversation_id', conversationId)
      .eq('staff_id', currentUserId)
    if (error) throw error
  },

  /**
   * Live updates for the current user's messages — new/changed rows call
   * `onChange` immediately, no refresh needed. Returns an unsubscribe
   * function; call it when the component unmounts. Mock mode has no
   * realtime equivalent, so this is a no-op there.
   *
   * Subscribes to every chat_messages insert rather than filtering
   * server-side by conversation — Realtime's column filters can't express
   * "conversation_id is one of these several IDs" cleanly, and chat
   * volume for a single funeral home is small enough that filtering
   * client-side (the caller checks the message's conversationId against
   * its own known conversation list) is simpler and reliable, including
   * for a conversation someone was just added to seconds ago.
   */
  subscribeToMessages(currentUserId: string, onChange: (newMessage: ChatMessage | null) => void): () => void {
    if (USE_MOCK) return () => {}
    const uniqueSuffix = Math.random().toString(36).slice(2)
    const handlePayload = (payload: { new: unknown }) => onChange(payload.new ? rowToChatMessage(payload.new) : null)
    const channel = supabase!
      .channel(`chat-${currentUserId}-${uniqueSuffix}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_messages' }, handlePayload)
      .subscribe()
    return () => { supabase!.removeChannel(channel) }
  },

  // -------------------------------------------------------------------
  // Family Portal
  //
  // Two very different access patterns on purpose: creating a link is a
  // normal staff-authenticated write (RLS-protected, same as everything
  // else). Reading portal data as the family is NOT — it goes through
  // family-portal-data, a dedicated Edge Function that validates the
  // token itself rather than relying on a login that a family member
  // will never have. See that function's file for the full reasoning.
  // -------------------------------------------------------------------

  /** Manager+ / anyone with case-edit access — creates a fresh, hard-to-guess link for a family to use. */
  /** Reopens "Your Information" on the family portal after the family already saved it once and it auto-locked. The only way it becomes visible to them again. */
  async reopenFamilyIntake(caseId: string, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.updateCase(caseId, { intakeOpenForFamily: true }, changedBy); return }
    const { error } = await supabase!.from('cases').update({ intake_open_for_family: true }).eq('id', caseId)
    if (error) throw error
    logAuditReal({ entityType: 'case', entityId: caseId, caseId, action: 'update', summary: 'Reopened "Your Information" for the family', changedBy: changedBy.id })
  },

  async createFamilyPortalLink(caseId: string, contactId: string | undefined, expiresInDays: number | undefined, changedBy?: StaffMember): Promise<{ token: string; url: string }> {
    // Long random token — two concatenated UUIDs with dashes stripped, 64
    // hex characters. Not guessable, and not derived from the case ID.
    const token = crypto.randomUUID().replace(/-/g, '') + crypto.randomUUID().replace(/-/g, '')
    if (USE_MOCK) {
      return delay({ token, url: `${window.location.origin}/portal/${token}` })
    }
    const expiresAt = expiresInDays ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString() : null
    const { error } = await supabase!.from('family_portal_links').insert({
      case_id: caseId, contact_id: contactId ?? null, token, expires_at: expiresAt,
    })
    if (error) throw error
    if (changedBy) {
      logAuditReal({
        entityType: 'case', entityId: caseId, caseId, action: 'create',
        summary: 'Generated a Family Portal link', changedBy: changedBy.id,
      })
    }
    return { token, url: `${window.location.origin}/portal/${token}` }
  },

  /** Public — no auth. This is what the family's browser actually calls. */
  async getFamilyPortalData(token: string): Promise<{
    case: FuneralCase; location: Location; gplItems: GplItem[]; contracts: Contract[]; mediaFiles: CaseDocument[]; statusMessage: string | null; obituaryBody?: string
  }> {
    if (USE_MOCK) {
      // Mock mode: treat the "token" as a case ID directly, so the demo
      // experience still works without needing a real link generated first.
      const c = await mockStore.getCase(token)
      if (!c) throw new Error('This link is invalid.')
      return {
        case: c,
        location: mockLocations.find((l) => l.id === c.locationId)!,
        gplItems: mockStore.getGplItems(),
        contracts: mockStore.getContracts().filter((ct) => ct.caseId === c.id),
        mediaFiles: [],
        statusMessage: 'Your loved one is in our care.',
      }
    }
    const { data, error } = await supabase!.functions.invoke('family-portal-data', { body: { token } })
    if (error) {
      const context = (error as { context?: Response }).context
      if (context) {
        try {
          const body = await context.clone().json()
          throw new Error(body?.error ?? error.message)
        } catch {
          // fall through
        }
      }
      throw error
    }
    return {
      case: rowToCase(data.case),
      location: data.location,
      gplItems: (data.gplItems ?? []).map(rowToGplItem),
      contracts: (data.contracts ?? []).map(rowToContract),
      mediaFiles: (data.mediaFiles ?? []).map(rowToDocument),
      statusMessage: data.statusMessage,
      obituaryBody: data.obituary?.body ?? undefined,
    }
  },

  /** Public — no auth. Lets a family member complete missing First Call/Vital Sheet fields through their portal link. Only the narrow field set the Edge Function allows — see its comments for exactly what's excluded and why, and how shared-field discrepancies (DOB, veteran) are handled instead of silently overwritten. */
  async updateFamilyPortalInfo(token: string, updates: {
    dateOfBirth?: string; ssn?: string; veteran?: boolean
    contactName?: string; contactPhone?: string; contactRelationship?: string
    doctorName?: string; doctorPhone?: string; hospiceName?: string; hospicePhone?: string
    vitalSheet?: Partial<VitalSheetInfo>
  }): Promise<{ hasDiscrepancy: boolean }> {
    if (USE_MOCK) return { hasDiscrepancy: false } // no-op in demo mode
    const { data, error } = await supabase!.functions.invoke('family-portal-update', { body: { token, ...updates } })
    if (error) {
      const context = (error as { context?: Response }).context
      if (context) {
        try {
          const body = await context.clone().json()
          throw new Error(body?.error ?? error.message)
        } catch {
          // fall through
        }
      }
      throw error
    }
    return { hasDiscrepancy: !!data?.hasDiscrepancy }
  },

  /** Public — no auth. Lets a family member add/remove a real price-list item on their case's quote through their portal link — same underlying quote the staff Quote Builder uses. */
  async toggleFamilyPortalQuoteItem(token: string, action: 'add' | 'remove', gplItem: { id: string; name: string; price: number }): Promise<void> {
    if (USE_MOCK) return // no-op in demo mode
    const { error } = await supabase!.functions.invoke('family-portal-quote', {
      body: { token, action, gplItemId: gplItem.id, name: gplItem.name, price: gplItem.price },
    })
    if (error) {
      const context = (error as { context?: Response }).context
      if (context) {
        try {
          const body = await context.clone().json()
          throw new Error(body?.error ?? error.message)
        } catch {
          // fall through
        }
      }
      throw error
    }
  },

  /** Staff: what the family has written in their portal (obituary draft, messages). */
  async getFamilyActivity(caseId: string): Promise<{ obituary?: { body: string; updatedAt: string }; messages: { id: string; body: string; createdAt: string }[] }> {
    if (USE_MOCK) return { messages: [] }
    const [{ data: ob }, { data: msgs }] = await Promise.all([
      supabase!.from('obituary_drafts').select('body, updated_at').eq('case_id', caseId).maybeSingle(),
      supabase!.from('family_messages').select('id, body, created_at').eq('case_id', caseId).order('created_at', { ascending: false }),
    ])
    return {
      obituary: ob?.body ? { body: ob.body, updatedAt: ob.updated_at } : undefined,
      messages: (msgs ?? []).map((m) => ({ id: m.id, body: m.body, createdAt: m.created_at })),
    }
  },

  async markFamilySeen(caseId: string, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.updateCase(caseId, { familyUnseen: false }, changedBy); return }
    const { error } = await supabase!.from('cases').update({ family_unseen: false }).eq('id', caseId)
    if (error) throw error
  },

  /** Public — no auth. The family saves their obituary draft or sends a message to the funeral home. */
  async sendFamilyPortalNote(token: string, action: 'obituary' | 'message', text: string): Promise<void> {
    if (USE_MOCK) return
    const { data, error } = await supabase!.functions.invoke('family-portal-note', { body: { token, action, text } })
    if (error) {
      const context = (error as { context?: Response }).context
      if (context) { try { const b = await context.clone().json(); if (b?.error) throw new Error(b.error) } catch (e) { if (e instanceof Error && e.message !== error.message) throw e } }
      throw error
    }
    if (data?.error) throw new Error(data.error)
  },

  /** Public — no auth. Lets a family member upload a photo or song for the memorial slideshow through their portal link. Uses a direct fetch() rather than supabase.functions.invoke() — checks the real HTTP status/body itself instead of trusting the SDK wrapper to detect failures, since that wasn't reliably surfacing errors for this specific request. */
  async uploadFamilyPortalFile(token: string, file: File, kind: 'photo' | 'music'): Promise<void> {
    if (USE_MOCK) return // no-op in demo mode
    const base64Data: string = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve((reader.result as string).split(',')[1])
      reader.onerror = () => reject(new Error('Could not read the file'))
      reader.readAsDataURL(file)
    })
    const response = await fetch(`${supabaseUrl}/functions/v1/family-portal-upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${supabaseAnonKey}`,
        apikey: supabaseAnonKey!,
      },
      body: JSON.stringify({ token, filename: file.name, contentType: file.type, base64Data, kind }),
    })
    let responseBody: { error?: string; ok?: boolean } = {}
    try {
      responseBody = await response.json()
    } catch {
      // Non-JSON response — fall through to the generic message below.
    }
    if (!response.ok) {
      throw new Error(responseBody?.error ?? `Upload failed (${response.status}). Please try again or use a smaller photo.`)
    }
  },

  /**
   * Public — no auth. Lets a family member upload a full pre-made video
   * (a finished tribute video, not the auto-slideshow) through their
   * portal link. Video files can easily run into the hundreds of MB, so
   * unlike photos/music this never sends the file through the Edge
   * Function's own body — it gets a signed Storage upload URL first and
   * uploads directly to Storage, then a second tiny call just registers
   * it as a document.
   */
  async uploadFamilyPortalVideo(token: string, file: File, onProgress?: (pct: number) => void): Promise<void> {
    if (USE_MOCK) return // no-op in demo mode
    const urlRes = await fetch(`${supabaseUrl}/functions/v1/family-portal-upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${supabaseAnonKey}`, apikey: supabaseAnonKey! },
      body: JSON.stringify({ token, action: 'get-upload-url', filename: file.name, kind: 'video' }),
    })
    const urlBody = await urlRes.json()
    if (!urlRes.ok) throw new Error(urlBody?.error ?? `Could not start the upload (${urlRes.status}).`)
    const { path, signedUrl } = urlBody

    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('PUT', signedUrl)
      xhr.setRequestHeader('Content-Type', file.type || 'video/mp4')
      xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100)) }
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status}). The file may be too large — try a shorter or lower-resolution video.`)))
      xhr.onerror = () => reject(new Error('Upload failed — check your connection and try again.'))
      xhr.send(file)
    })

    const registerRes = await fetch(`${supabaseUrl}/functions/v1/family-portal-upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${supabaseAnonKey}`, apikey: supabaseAnonKey! },
      body: JSON.stringify({ token, action: 'register', filename: file.name, kind: 'video', path }),
    })
    const registerBody = await registerRes.json()
    if (!registerRes.ok) throw new Error(registerBody?.error ?? 'Uploaded, but could not save it to the case. Please try again.')
  },

  // -------------------------------------------------------------------
  // Slack notifications
  //
  // Fire-and-forget — a failed or unconfigured Slack integration should
  // never block or fail the actual action that triggered it. Every call
  // site below wraps this in its own try/catch for exactly that reason.
  // -------------------------------------------------------------------

  // ---- Help button: "something isn't working" reports ----
  async submitHelpReport(input: { message: string; page: string; details: string }, by: StaffMember): Promise<void> {
    if (USE_MOCK) { try { const all = JSON.parse(localStorage.getItem('cos.helpReports') || '[]'); all.unshift({ id: crypto.randomUUID(), created_at: new Date().toISOString(), staff_id: by.id, staff_name: by.name, status: 'new', note: '', ...{ page: input.page, message: input.message, details: input.details } }); localStorage.setItem('cos.helpReports', JSON.stringify(all)) } catch { /* ignore */ } return }
    const { data, error } = await supabase!.from('help_reports').insert({ staff_id: by.id, staff_name: by.name, page: input.page, message: input.message, details: input.details }).select('id').single()
    if (error) throw error
    // Phone notification + email to the owner. Best effort: the report is already saved either way.
    void supabase!.functions.invoke('help-alert', { body: { reportId: data.id } }).catch(() => undefined)
    void this.notifySlack(`🆘 *Help report* from ${by.name} on ${input.page}: ${input.message.slice(0, 300)}`)
  },
  async getHelpReports(): Promise<HelpReport[]> {
    if (USE_MOCK) { try { return JSON.parse(localStorage.getItem('cos.helpReports') || '[]') } catch { return [] } }
    const { data, error } = await supabase!.from('help_reports').select('*').order('created_at', { ascending: false }).limit(200)
    if (error) throw error
    return (data ?? []) as HelpReport[]
  },
  async setHelpReportStatus(id: string, status: HelpReport['status'], note?: string): Promise<void> {
    if (USE_MOCK) { try { const all = JSON.parse(localStorage.getItem('cos.helpReports') || '[]').map((r: HelpReport) => (r.id === id ? { ...r, status, note: note ?? r.note } : r)); localStorage.setItem('cos.helpReports', JSON.stringify(all)) } catch { /* ignore */ } return }
    const { error } = await supabase!.from('help_reports').update({ status, ...(note !== undefined ? { note } : {}) }).eq('id', id)
    if (error) throw error
  },

  async notifySlack(text: string): Promise<void> {
    if (USE_MOCK) return // no-op in demo mode
    try {
      await supabase!.functions.invoke('notify-slack', { body: { text } })
    } catch {
      // Deliberately swallowed — see comment above.
    }
  },

  /** Fire-and-forget, same reasoning as notifySlack — a failed text should never block or fail the case action that triggered it. */
  async sendFamilyPortalText(toPhone: string, message: string): Promise<void> {
    if (USE_MOCK) return
    const { data, error } = await supabase!.functions.invoke('notify-family-sms', { body: { toPhone, message } })
    if (error) throw new Error(error.message || 'The text could not be sent.')
    if (data?.skipped) throw new Error('Texting is not set up yet (Twilio details are missing in Supabase).')
    if (data?.sent === false) throw new Error(String(data.error ?? 'The text could not be sent.').slice(0, 200))
  },

  async notifyFamilySms(toPhone: string, message: string): Promise<void> {
    if (USE_MOCK) return // no-op in demo mode
    try {
      await supabase!.functions.invoke('notify-family-sms', { body: { toPhone, message } })
    } catch {
      // Deliberately swallowed.
    }
  },

  // -------------------------------------------------------------------
  // Audit log
  // -------------------------------------------------------------------

  // -------------------------------------------------------------------
  // Family CRM
  // -------------------------------------------------------------------

  async getFamilies(): Promise<Family[]> {
    if (USE_MOCK) return delay(mockStore.getFamilies())
    const { data, error } = await supabase!.from('families').select('*').order('name')
    if (error) throw error
    return (data ?? []).map(rowToFamily)
  },

  async getFamily(id: string): Promise<Family | undefined> {
    if (USE_MOCK) return delay(mockStore.getFamily(id))
    const { data, error } = await supabase!.from('families').select('*').eq('id', id).single()
    if (error) throw error
    return data ? rowToFamily(data) : undefined
  },

  /** Every case ever linked to this family, most recent first — the actual "lifetime relationship" view. */
  async getFamilyCases(familyId: string): Promise<FuneralCase[]> {
    if (USE_MOCK) {
      const all = mockStore.getCases()
      return delay(all.filter((c) => c.familyId === familyId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
    }
    const { data, error } = await supabase!.from('cases').select('*, case_contacts(*)').eq('family_id', familyId)
    if (error) throw error
    return (data ?? []).map(rowToCase).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  },

  async createFamily(input: Omit<Family, 'id' | 'createdAt'>, changedBy?: StaffMember): Promise<Family> {
    if (USE_MOCK) return delay(mockStore.createFamily(input))
    const { data, error } = await supabase!.from('families').insert(familyToRow(input)).select().single()
    if (error) throw error
    if (changedBy) {
      logAuditReal({
        entityType: 'family', entityId: data.id, action: 'create',
        summary: `Created family "${input.name}"`, changedBy: changedBy.id,
      })
    }
    return rowToFamily(data)
  },

  async updateFamily(id: string, patch: Partial<Family>, changedBy?: StaffMember): Promise<Family | undefined> {
    if (USE_MOCK) return delay(mockStore.updateFamily(id, patch))
    const { data, error } = await supabase!.from('families').update(familyToRow(patch)).eq('id', id).select().single()
    if (error) throw error
    if (changedBy) {
      logAuditReal({
        entityType: 'family', entityId: id, action: 'update',
        summary: `Updated family "${data.name}"`, changedBy: changedBy.id,
      })
    }
    return rowToFamily(data)
  },

  async getFamilyInteractions(familyId: string): Promise<FamilyInteraction[]> {
    if (USE_MOCK) return delay(mockStore.getFamilyInteractions(familyId))
    const { data, error } = await supabase!
      .from('family_interactions')
      .select('*, staff_members(name)')
      .eq('family_id', familyId)
      .order('created_at', { ascending: false })
    if (error) throw error
    return (data ?? []).map(rowToFamilyInteraction)
  },

  async addFamilyInteraction(familyId: string, type: FamilyInteractionType, notes: string, changedBy: StaffMember): Promise<FamilyInteraction> {
    if (USE_MOCK) return delay(mockStore.addFamilyInteraction(familyId, type, notes, changedBy))
    const { data, error } = await supabase!
      .from('family_interactions')
      .insert({ family_id: familyId, type, notes, created_by: changedBy.id })
      .select('*, staff_members(name)')
      .single()
    if (error) throw error
    logAuditReal({
      entityType: 'family', entityId: familyId, action: 'create',
      summary: `Logged interaction: ${type.replace(/_/g, ' ')}`, changedBy: changedBy.id,
    })
    return rowToFamilyInteraction(data)
  },

  /** Simple name/phone search for linking a case to an existing family during case creation. */
  async searchFamilies(query: string): Promise<Family[]> {
    const all = await this.getFamilies()
    const q = query.trim().toLowerCase()
    if (!q) return []
    return all.filter((f) =>
      f.name.toLowerCase().includes(q) ||
      f.primaryContactName?.toLowerCase().includes(q) ||
      f.primaryContactPhone?.includes(q)
    )
  },

  // -------------------------------------------------------------------
  // Vendor directory
  // -------------------------------------------------------------------

  async getVendors(): Promise<Vendor[]> {
    if (USE_MOCK) return delay(mockStore.getVendors())
    const { data, error } = await supabase!.from('vendors').select('*').order('name')
    if (error) throw error
    return (data ?? []).map(rowToVendor)
  },

  async createVendor(input: Omit<Vendor, 'id' | 'createdAt'>, changedBy: StaffMember): Promise<Vendor> {
    if (USE_MOCK) return delay(mockStore.createVendor(input, changedBy))
    const { data, error } = await supabase!.from('vendors').insert(vendorToRow(input)).select().single()
    if (error) throw error
    logAuditReal({ entityType: 'vendor', entityId: data.id, action: 'create', summary: `Added vendor "${input.name}"`, changedBy: changedBy.id })
    return rowToVendor(data)
  },

  async deleteVendor(id: string, changedBy: StaffMember): Promise<void> {
    if (USE_MOCK) { mockStore.deleteVendor(id, changedBy); return }
    const { data: v } = await supabase!.from('vendors').select('name').eq('id', id).single()
    const { error } = await supabase!.from('vendors').delete().eq('id', id)
    if (error) throw error
    if (v) logAuditReal({ entityType: 'vendor', entityId: id, action: 'delete', summary: `Removed vendor "${v.name}"`, changedBy: changedBy.id })
  },

  /**
   * A short-lived link to a document already saved in Storage — this is
   * how "send this to a vendor" actually works. Browsers can't attach a
   * file to a mailto: link, so instead this opens an email with a real
   * working link the vendor clicks to get the document themselves.
   */
  async getDocumentSignedUrl(storagePath: string): Promise<string> {
    if (USE_MOCK) return `https://example.com/mock-document/${storagePath}`
    const { data, error } = await supabase!.storage.from('case-documents').createSignedUrl(storagePath, 60 * 60 * 24 * 7) // 7 days
    if (error) throw error
    return data.signedUrl
  },

  // -------------------------------------------------------------------
  // Audit log
  // -------------------------------------------------------------------

  async getAuditLog(filters?: { caseId?: string; entityType?: AuditLogEntry['entityType'] }): Promise<AuditLogEntry[]> {
    if (USE_MOCK) return delay(mockStore.getAuditLog(filters))
    // The database hands back at most 1,000 rows per request, so page through to get the whole trail.
    const all: any[] = []
    for (let from = 0; from < 10000; from += 1000) {
      let query = supabase!.from('audit_log').select('*, staff_members(name)').order('timestamp', { ascending: false }).range(from, from + 999)
      if (filters?.caseId) query = query.eq('case_id', filters.caseId)
      if (filters?.entityType) query = query.eq('entity_type', filters.entityType)
      const { data, error } = await query
      if (error) throw error
      all.push(...(data ?? []))
      if ((data ?? []).length < 1000) break
    }
    const caseIds = [...new Set(all.map((r) => r.case_id).filter(Boolean))] as string[]
    const names = new Map<string, { name: string; num: string }>()
    for (let i = 0; i < caseIds.length; i += 150) {
      const { data: cs } = await supabase!.from('cases').select('id,case_number,decedent_first_name,decedent_last_name').in('id', caseIds.slice(i, i + 150))
      for (const c of cs ?? []) names.set((c as any).id, { name: [(c as any).decedent_first_name, (c as any).decedent_last_name].filter(Boolean).join(' '), num: (c as any).case_number })
    }
    return all.map((r) => { const e = rowToAuditLogEntry(r); const n = r.case_id ? names.get(r.case_id) : undefined; if (n) { e.caseName = n.name; e.caseNumber = n.num } return e })
  },

  /** Recent changes to decedents' cases (decedent name, who, what), for the activity panels and pop-up alerts. Supervisor and up. */
  async getCaseActivity(opts?: { limit?: number; caseId?: string; quiet?: boolean }): Promise<FeedEntry[]> {
    if (USE_MOCK) return []
    const { data, error } = await supabase!.rpc('case_activity', { p_limit: opts?.limit ?? 40, p_case: opts?.caseId ?? null, p_since: null, p_quiet: opts?.quiet ?? true })
    if (error) throw error
    return (data ?? []).map((r: any) => ({
      id: String(r.id), at: r.at, table: r.table_name, action: r.action, caseId: r.case_id,
      caseName: r.case_name ?? '', caseNumber: r.case_number ?? '', who: r.who, whoId: r.changed_by ?? undefined,
      label: r.label ?? '', changes: r.changes ?? {},
    }))
  },

  /** Field-by-field change history (who changed what, old → new). Admin-only by database rule. */
  async getChangeLog(filters?: { caseId?: string; limit?: number }): Promise<ChangeLogEntry[]> {
    if (USE_MOCK) return []
    const limit = filters?.limit ?? 1500
    let q = supabase!.from('change_log').select('*').order('at', { ascending: false }).limit(limit)
    if (filters?.caseId) q = q.eq('case_id', filters.caseId)
    const { data, error } = await q
    if (error) throw error
    const rows = data ?? []
    const ids = [...new Set(rows.map((r: any) => r.changed_by).filter(Boolean))] as string[]
    const caseIds = [...new Set(rows.map((r: any) => r.case_id).filter(Boolean))] as string[]
    const names = new Map<string, string>()
    const cases = new Map<string, string>()
    if (ids.length) {
      const { data: s } = await supabase!.from('staff_members').select('id,name').in('id', ids)
      for (const x of s ?? []) names.set((x as any).id, (x as any).name)
    }
    if (caseIds.length) {
      for (let i = 0; i < caseIds.length; i += 150) {
        const { data: c } = await supabase!.from('cases').select('id,case_number,decedent_first_name,decedent_last_name').in('id', caseIds.slice(i, i + 150))
        for (const x of c ?? []) cases.set((x as any).id, `${[(x as any).decedent_first_name, (x as any).decedent_last_name].filter(Boolean).join(' ')} (${(x as any).case_number})`)
      }
    }
    return rows.map((r: any) => ({
      id: String(r.id), at: r.at, table: r.table_name, recordId: r.record_id ?? '', caseId: r.case_id ?? undefined,
      caseName: r.case_id ? cases.get(r.case_id) : undefined,
      action: r.action, who: r.changed_by ? (names.get(r.changed_by) ?? 'Unknown') : 'Automatic / family portal',
      label: r.label ?? '', changes: r.changes ?? {},
    }))
  },
}

import type { FeedEntry } from './activityText'
export interface ChangeLogEntry {
  id: string; at: string; table: string; recordId: string; caseId?: string; caseName?: string
  action: 'insert' | 'update' | 'delete'; who: string; label: string
  changes: Record<string, { old: unknown; new: unknown } | number>
}
