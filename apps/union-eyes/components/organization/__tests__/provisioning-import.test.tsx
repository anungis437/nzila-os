// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { ProvisioningImport, organizationFileRows } from '../provisioning-import'

vi.mock('next-intl', () => ({ useLocale: () => 'fr-CA' }))
const csv = 'code,parentCode,name,slug,type,region\nNAT,,National,national-example,union,ON\n001,NAT,Branche,branch-example,local,QC'
const answer = (status: number, data: unknown) => new Response(JSON.stringify({ data }), { status, headers: { 'Content-Type': 'application/json' } })
const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => { vi.stubGlobal('fetch', fetchMock); fetchMock.mockReset() })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('administrator organization file workflow', () => {
  it('keeps stable identifiers, leading-zero codes and parent relationships across retries', () => {
    const rows = organizationFileRows(csv)
    expect(organizationFileRows(csv)).toEqual(rows)
    expect(rows[1]).toMatchObject({ externalCode: '001', parentId: rows[0].id, provinceTerritory: 'QC' })
    expect(rows[0].id).not.toBe(rows[1].id)
  })
  it('keeps namespace fields distinct when source codes contain separators', () => {
    const first = organizationFileRows(csv.replace('NAT', 'NAT:X').replace('001,NAT,', '001,NAT:X,'))
    const second = organizationFileRows(csv.replace('001', 'X:001'))
    expect(first[1].id).not.toBe(second[1].id)
  })
  it('refuses malformed files and multiple parents', () => {
    expect(() => organizationFileRows('code,name\na,Name')).toThrow('Required columns')
    expect(() => organizationFileRows(csv.replace('001,NAT,', '001,,'))).toThrow('one parent')
  })
  it('hides creation without platform authorization', async () => {
    fetchMock.mockResolvedValue(answer(403, {}))
    render(<ProvisioningImport onSuccess={vi.fn()} />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
  it('requires a successful preview, applies its exact digest, and reports persisted inactive results in French', async () => {
    const rows = organizationFileRows(csv)
    const result = { digest: 'a'.repeat(64), organizations: rows, toCreate: rows.map(row => row.id), alreadyPresent: [] }
    fetchMock.mockResolvedValueOnce(answer(200, { initialStatus: 'inactive' }))
      .mockResolvedValueOnce(answer(200, result)).mockResolvedValueOnce(answer(200, result))
    const onSuccess = vi.fn()
    render(<ProvisioningImport onSuccess={onSuccess} />)
    const fileInput = await screen.findByLabelText(/Fichier CSV/)
    const file = new File([csv], 'organizations.csv', { type: 'text/csv' })
    Object.defineProperty(file, 'text', { value: async () => csv })
    fireEvent.change(fileInput, { target: { files: [file] } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Examiner la structure' })).toBeEnabled())
    expect(screen.queryByRole('button', { name: 'Créer les organisations inactives' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Examiner la structure' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Créer les organisations inactives' }))
    await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce())
    expect(screen.getByRole('status')).toHaveTextContent('2 organisation(s) créée(s)')
    expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body))).toEqual({ mode: 'apply', organizations: rows, expectedDigest: result.digest })
  })
  it('retains a failed apply for safe retry and reports no false success', async () => {
    const rows = organizationFileRows(csv)
    fetchMock.mockResolvedValueOnce(answer(200, { initialStatus: 'inactive' }))
      .mockResolvedValueOnce(answer(200, { digest: 'a'.repeat(64), organizations: rows, toCreate: rows.map(row => row.id), alreadyPresent: [] }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Audit indisponible' }), { status: 500 }))
    const onSuccess = vi.fn(); render(<ProvisioningImport onSuccess={onSuccess} />)
    const file = new File([csv], 'organizations.csv', { type: 'text/csv' })
    Object.defineProperty(file, 'text', { value: async () => csv })
    fireEvent.change(await screen.findByLabelText(/Fichier CSV/), { target: { files: [file] } })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Examiner la structure' })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: 'Examiner la structure' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Créer les organisations inactives' }))
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(onSuccess).not.toHaveBeenCalled()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})
