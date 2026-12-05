// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { rightsPolicySchema } from '@/lib/membership/lifecycle/rights-policy'

vi.mock('next-intl', () => ({ useLocale: () => 'en-CA' }))
import { RightsPolicyEditor } from '../rights-policy-editor'

afterEach(cleanup)

const content = (container: HTMLElement) =>
  JSON.parse((container.querySelector('input[type="hidden"][name="content"]') as HTMLInputElement).value)
const right = (name: string) => within(screen.getByRole('group', { name }))

describe('member rights policy editor', () => {
  it('composes content the rights evaluator accepts, starting from the version in force', () => {
    const { container } = render(
      <RightsPolicyEditor initial={{ schema: 'ue.member-rights.v1', rights: { representation: { allOf: [{ kind: 'bargaining_unit_employment' }] } } }} />,
    )
    expect(right('representation').getByText('Employed in a bargaining unit in scope')).toBeInTheDocument()
    const vote = right('democratic vote')
    fireEvent.change(vote.getByLabelText('Fact'), { target: { value: 'membership_card' } })
    fireEvent.click(vote.getByLabelText('recorded'))
    fireEvent.click(vote.getByRole('button', { name: 'Add condition' }))
    const composed = content(container)
    expect(rightsPolicySchema.safeParse(composed).success).toBe(true)
    expect(composed.rights).toEqual({
      representation: { allOf: [{ kind: 'bargaining_unit_employment' }] },
      democratic_vote: { allOf: [{ kind: 'fact', facet: 'membership_card', anyOf: ['recorded'] }] },
    })
    expect(right('office candidacy').getByText(/nobody is presumed eligible/)).toBeInTheDocument()
  })

  it('shows the evaluator’s refusal when representation is made to depend on good standing', () => {
    render(<RightsPolicyEditor initial={undefined} />)
    const representation = right('representation')
    fireEvent.change(representation.getByLabelText('Fact'), { target: { value: 'standing' } })
    fireEvent.click(representation.getByLabelText('in standing'))
    fireEvent.click(representation.getByRole('button', { name: 'Add condition' }))
    expect(screen.getByRole('alert')).toHaveTextContent('representation may not depend on good standing')
  })
})
