// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { NextIntlClientProvider } from 'next-intl'
import en from '../../messages/en.json'
import enCA from '../../messages/en-CA.json'
import fr from '../../messages/fr.json'
import frCA from '../../messages/fr-CA.json'
import itCatalog from '../../messages/it.json'
import pt from '../../messages/pt.json'
import { ClaimListTable, type ClaimRow } from './claim-list-table'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
Element.prototype.scrollIntoView = Element.prototype.scrollIntoView ?? (() => {})
Element.prototype.hasPointerCapture = Element.prototype.hasPointerCapture ?? (() => false)
Element.prototype.releasePointerCapture = Element.prototype.releasePointerCapture ?? (() => {})
const catalogs = { en, 'en-CA': enCA, fr, 'fr-CA': frCA, it: itCatalog, pt }
const rows: ClaimRow[] = [
  { claimId: 'case-1', claimNumber: 'CASE-001', memberName: 'First Member', claimType: 'grievance_pay', status: 'resolved', priority: 'medium', incidentDate: null, createdAt: new Date('2026-11-29T12:00:00Z'), assigned: false, assignedToName: null, triageOnly: false, memberWithheld: false },
  { claimId: 'case-2', claimNumber: 'CASE-002', memberName: 'Second Member', claimType: 'grievance_discipline', status: 'under_review', priority: 'high', incidentDate: null, createdAt: new Date('2026-11-29T12:00:00Z'), assigned: true, assignedToName: 'Representative', triageOnly: false, memberWithheld: false },
]
function table(locale: keyof typeof catalogs = 'fr-CA', data = rows, onView = vi.fn()) {
  render(<NextIntlClientProvider locale={locale} messages={catalogs[locale]} timeZone="UTC"><ClaimListTable data={data} onView={onView} /></NextIntlClientProvider>)
  return onView
}
afterEach(() => { cleanup(); vi.restoreAllMocks() })
beforeEach(() => { URL.createObjectURL = vi.fn(() => 'blob:table-export'); URL.revokeObjectURL = vi.fn() })

describe('localized case table and shared controls', () => {
  it.each(['en', 'en-CA', 'fr', 'fr-CA', 'it', 'pt'] as const)('renders named controls and opens the actual case action in %s', async locale => {
    const view = table(locale)
    const messages = catalogs[locale]
    expect(screen.getByRole('textbox', { name: messages.claims.table.searchMembers })).toBeVisible()
    expect(screen.getByRole('combobox', { name: messages.common.dataTable.rowsPerPage })).toBeVisible()
    expect(screen.getByRole('columnheader', { name: messages.claims.table.claimNumber })).toBeVisible()
    await userEvent.click(screen.getAllByRole('button', { name: messages.claims.table.openMenu })[0])
    await userEvent.click(await screen.findByRole('menuitem', { name: messages.claims.table.viewDetails }))
    expect(view).toHaveBeenCalledWith(rows[0])
  })
  it('filters by localized status text, including unaccented French, without falsely emptying the table', async () => {
    table()
    await userEvent.click(screen.getByRole('button', { name: 'Filtres' }))
    const filter = await screen.findByRole('textbox', { name: 'Filtrer Statut...' })
    await userEvent.type(filter, 'resolu')
    await waitFor(() => expect(screen.queryByText('CASE-002')).not.toBeInTheDocument())
    expect(screen.getByText('CASE-001')).toBeVisible()
    await userEvent.clear(filter)
    await waitFor(() => expect(screen.getByText('CASE-002')).toBeVisible())
  })
  it('gives search and clear controls meaningful names and restores rows when cleared', async () => {
    table()
    await userEvent.type(screen.getByRole('textbox', { name: 'Rechercher par nom de membre...' }), 'First Member')
    await waitFor(() => expect(screen.queryByText('CASE-002')).not.toBeInTheDocument())
    await userEvent.click(screen.getByRole('button', { name: 'Effacer la recherche' }))
    await waitFor(() => expect(screen.getByText('CASE-002')).toBeVisible())
  })
  it('exports only data columns through escaped CSV and offers no unimplemented Excel action', async () => {
    table('fr-CA', [{ ...rows[0], memberName: '  =1+1' }])
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await userEvent.click(screen.getByRole('button', { name: 'Exporter' }))
    expect(screen.queryByRole('menuitem', { name: 'Exporter en Excel' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('menuitem', { name: 'Exporter en CSV' }))
    const blob = vi.mocked(URL.createObjectURL).mock.calls[0][0] as Blob
    const csv = await new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsText(blob) })
    expect(csv).toContain('Dossier nº,Membre,Type,Statut,Priorité')
    expect(csv).toContain("'  =1+1")
    expect(csv).not.toContain('select')
    expect(csv).not.toContain('actions')
  })
})
