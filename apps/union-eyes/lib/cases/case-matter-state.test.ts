import { describe,expect,it } from 'vitest'
import { caseMatterPhase,caseMatterResolvedAt,caseContinuationLabel,uniqueCaseMatters,verifiedContinuationId } from './case-matter-state'
import {computeKPIs,computeClosureTrends,type CaseRow}from '../dashboard-metrics'
const referral={id:'same-public-id',status:'resolved',resolutionOutcome:'escalated_to_grievance',formalGrievanceId:'same-public-id',formalGrievanceStatus:'filed',resolvedAt:new Date('2026-01-01'),formalResolvedAt:null}
const row=(value:Partial<CaseRow>={}):CaseRow=>({id:'same-public-id',status:'submitted',type:'other',priority:'medium',assignee:null,worksite:null,createdAt:new Date('2025-12-01'),resolvedAt:null,...value})
describe('governed continuation read state',()=>{
 it('does not call a referral resolved or assume an unavailable continuation is active',()=>{
  expect(caseMatterPhase(referral)).toBe('active')
  expect(caseMatterPhase({...referral,formalGrievanceId:null})).toBe('unknown')
  expect(caseMatterPhase({...referral,formalGrievanceStatus:null})).toBe('unknown')
  expect(caseMatterPhase({...referral,formalGrievanceStatus:'unrecognised'})).toBe('unknown')
  expect(verifiedContinuationId({...referral,resolutionOutcome:null})).toBeNull()
 })
 it('uses actual formal terminal state and date, never the primary referral timestamp',()=>{
  const terminal={...referral,formalGrievanceStatus:'settled'}
  expect(caseMatterPhase(terminal)).toBe('resolved')
  expect(caseMatterResolvedAt(terminal)).toBeNull()
  const actual=new Date('2026-03-23');expect(caseMatterResolvedAt({...terminal,formalResolvedAt:actual})).toEqual(actual)
  const trends=computeClosureTrends([row(terminal)],20,new Date('2026-03-28'))
  expect(trends.reduce((n,p)=>n+p.closedCount,0)).toBe(0)
  expect(computeClosureTrends([row({...terminal,formalResolvedAt:actual})],20,new Date('2026-03-28')).reduce((n,p)=>n+p.closedCount,0)).toBe(1)
 })
 it('deduplicates a coherent same-id primary/formal matter without collapsing unrelated same-UUID parents',()=>{
  const primary=row(referral),formal=row({caseKind:'grievance',status:'filed'})
  expect(uniqueCaseMatters([primary,formal])).toHaveLength(1)
  expect(computeKPIs([primary,formal]).totalOpen).toBe(1)
  expect(uniqueCaseMatters([row(),formal])).toHaveLength(2)
 })
 it('labels both languages truthfully and advertises no record from referral history alone',()=>{
  expect(caseContinuationLabel(referral,'en-CA')).toBe('Formal grievance · Filed')
  expect(caseContinuationLabel(referral,'fr-CA')).toBe('Grief formel · Déposé')
  expect(caseContinuationLabel({...referral,formalGrievanceId:null},'en-CA')).toContain('continuation unavailable')
  expect(caseContinuationLabel({...referral,formalGrievanceStatus:'closed'},'fr-CA')).toBe('Grief formel · Fermé')
 })
})
