import type { CSSProperties, ReactNode } from 'react'
import type { FuneralCase } from '@/types'

/**
 * The First Call as it looks on the screen where it is filled in (dark section bars, boxed fields) — filled with what was saved.
 * Every style is written on the element itself so the picture taken for the PDF never depends on the page's stylesheet.
 */
const FONT = 'Arial, Helvetica, sans-serif'
const card: CSSProperties = { border: '1px solid #cbd5e1', borderRadius: 6, marginBottom: 10, overflow: 'hidden', background: '#fff' }
const bar: CSSProperties = { background: '#1f2937', color: '#fff', fontSize: 12, fontWeight: 700, padding: '6px 12px', letterSpacing: 0.3 }
const body: CSSProperties = { padding: 10 }
const lab: CSSProperties = { fontSize: 11, color: '#475569', marginBottom: 3 }
const box: CSSProperties = { border: '1px solid #cbd5e1', borderRadius: 4, background: '#f8fafc', padding: '5px 9px', minHeight: 28, fontSize: 14, color: '#0f172a', boxSizing: 'border-box', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }
const row = (cols: string): CSSProperties => ({ display: 'grid', gridTemplateColumns: cols, gap: 12, marginBottom: 8 })

const mdy = (d?: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? ''); return m ? `${m[2]}/${m[3]}/${m[1]}` : d ?? '' }
const clock = (t?: string) => { const m = /^(\d{1,2}):(\d{2})/.exec(t ?? ''); if (!m) return t ?? ''; const h = +m[1]; return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}` }

function Field({ label, children }: { label?: string; children?: ReactNode }) {
  return <div>{label && <div style={lab}>{label}</div>}<div style={box}>{children}&nbsp;</div></div>
}
function Check({ on, children }: { on?: boolean; children: ReactNode }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14, color: '#334155' }}>
      <span style={{ display: 'inline-block', width: 14, height: 14, border: '1.5px solid #475569', borderRadius: 3, textAlign: 'center', lineHeight: '12px', fontSize: 12, fontWeight: 700, color: '#0f172a', background: '#fff' }}>{on ? '✓' : ''}</span>{children}
    </span>
  )
}
function Radio({ on, children }: { on?: boolean; children: ReactNode }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14, color: '#334155' }}>
      <span style={{ display: 'inline-block', width: 14, height: 14, border: '1.5px solid #475569', borderRadius: 7, background: '#fff', position: 'relative', boxSizing: 'border-box' }}>
        {on && <span style={{ position: 'absolute', left: 2.5, top: 2.5, width: 6, height: 6, borderRadius: 3, background: '#0f172a' }} />}
      </span>{children}
    </span>
  )
}

export function FirstCallShareSheet({ c, ssn, width = 816 }: { c: FuneralCase; ssn?: string; width?: number }) {
  const fc = c.firstCall ?? {}
  const nok = c.contacts?.find((x) => x.isPrimary) ?? c.contacts?.[0]
  const loc = fc.locationType ?? 'residence'
  return (
    <div data-fc-sheet style={{ width, boxSizing: 'border-box', padding: 24, background: '#fff', fontFamily: FONT, color: '#0f172a' }}>
      <div style={card}>
        <div style={bar}>DECEASED</div>
        <div style={body}>
          <div style={{ marginBottom: 8, maxWidth: 300 }}><Field label="Case Number">{c.caseNumber}</Field></div>
          <div style={row('1fr 1fr 1fr')}>
            <Field label="First Name">{c.decedent.firstName}</Field>
            <Field label="Middle Name">{c.decedent.middleName}</Field>
            <Field label="Last Name">{c.decedent.lastName}</Field>
          </div>
          <div style={row('1fr 1fr 1fr')}>
            <Field label="Date of Death">{mdy(c.decedent.dateOfDeath)}</Field>
            <Field label="Time">{clock(fc.timeOfDeath)}</Field>
            <Field label="Date of Birth">{mdy(c.decedent.dateOfBirth)}</Field>
          </div>
          <div style={{ ...row('1fr 1fr'), alignItems: 'end', marginBottom: 0 }}>
            <Field label="SS#">{ssn}</Field>
            <div style={{ paddingBottom: 8 }}><Check on={c.decedent.veteran}>Veteran</Check></div>
          </div>
        </div>
      </div>

      <div style={card}>
        <div style={bar}>LOCATION</div>
        <div style={body}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, marginBottom: 8 }}>
            {(['residence', 'jfk', 'drmc', 'emc', 'rcco', 'other'] as const).map((t) => <Radio key={t} on={loc === t}>{t === 'residence' ? 'RES' : t.toUpperCase()}</Radio>)}
          </div>
          <div style={{ marginBottom: 8 }}><Field label="Address">{fc.locationAddress}</Field></div>
          <div style={row('1fr 1fr')}>
            <Field label="Gate Code">{fc.gateCode}</Field>
            <Field label="Weight">{fc.weight}</Field>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'auto auto 1fr', gap: 24, alignItems: 'center', marginBottom: 8 }}>
            <Check on={fc.familyPresent}>Family Present</Check>
            <Check on={fc.contagious}>Contagious</Check>
            <Field label="Family ready?">{fc.familyReady}</Field>
          </div>
          <Field label="Special Instructions">{fc.specialInstructions}</Field>
        </div>
      </div>

      <div style={card}>
        <div style={bar}>NEXT OF KIN</div>
        <div style={body}>
          <div style={row('1fr 1fr')}>
            <Field label="Name">{nok?.name}</Field>
            <Field label="Phone">{nok?.phone}</Field>
          </div>
          <div style={{ maxWidth: 300 }}><Field label="Relationship">{nok?.relationship}</Field></div>
        </div>
      </div>

      <div style={card}>
        <div style={bar}>MEDICAL INFO</div>
        <div style={body}>
          <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: 16, alignItems: 'center', marginBottom: 8 }}>
            <Check on={fc.coronerCase}>Coroner's case</Check>
            <Field label="Case #">{fc.coronerCaseNumber}</Field>
          </div>
          <div style={row('1fr 1fr')}>
            <Field label="Doctor">{fc.doctorName}</Field>
            <Field label="Doctor phone">{fc.doctorPhone}</Field>
          </div>
          <div style={{ ...row('1fr 1fr'), marginBottom: 0 }}>
            <Field label="Hospice">{fc.hospiceName}</Field>
            <Field label="Hospice phone">{fc.hospicePhone}</Field>
          </div>
        </div>
      </div>

      <div style={{ ...card, marginBottom: 0 }}>
        <div style={bar}>PERSON CALLING</div>
        <div style={body}>
          <div style={{ marginBottom: 8 }}><Field label="Person calling">{fc.personCalling}</Field></div>
          <div style={row('1fr 1fr')}>
            <Field label="Call received at">{fc.callReceivedAt}</Field>
            <Field label="Time of removal">{fc.timeOfRemoval}</Field>
          </div>
          <Field label="Special instructions"></Field>
        </div>
      </div>
    </div>
  )
}
