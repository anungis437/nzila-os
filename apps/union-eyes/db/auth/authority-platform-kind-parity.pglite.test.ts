/** SQL/TypeScript policy parity; this is source component proof, not institutional adoption or native acceptance. */
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ROLE_CAPACITIES, NON_CUSTOMER_AUTHORITY_ROLES, capacitiesForMembership } from '../../lib/authority/capacity'
import { ISSUANCE_DOMAINS, HOLDER_CAPACITIES, issuanceDomainApplies } from '../../lib/authority/issuance'
import { PLATFORM_ORGANIZATION_ID, PLATFORM_ORGANIZATION_ROLE_CAPACITIES } from '../../lib/authority/platform-organization'
import { AUTHORITY_ISSUER_BODY } from './authority-issuer-guards'
let pg:PGlite
const customer='11111111-1111-4111-8111-111111111111'
const issuer=AUTHORITY_ISSUER_BODY.match(/issuer_caps:=(.*?);holder_caps:=/s)?.[1]?.replaceAll('NEW.organization_id','organization_id')
const holder=AUTHORITY_ISSUER_BODY.match(/holder_caps:=(.*?);/s)?.[1]?.replaceAll('NEW.organization_id','organization_id')
const allowed=AUTHORITY_ISSUER_BODY.match(/holder_allowed:=(.*?);/s)?.[1]
const domain=AUTHORITY_ISSUER_BODY.match(/IF (\(dom='platform_staff'\) IS DISTINCT FROM \(NEW\.organization_id=.*?\)) THEN/s)?.[1]?.replaceAll('NEW.organization_id','organization_id')
beforeAll(()=>{if(!issuer||!holder||!allowed||!domain)throw new Error('Exact canonical issuer SQL expressions missing');pg=new PGlite()})
afterAll(()=>pg.close())
const roles=[...new Set([...Object.keys(ROLE_CAPACITIES),...Object.keys(PLATFORM_ORGANIZATION_ROLE_CAPACITIES),...NON_CUSTOMER_AUTHORITY_ROLES,'unknown_role'])]
describe('complete role and authority-kind SQL parity',()=>{
 it.each([customer,PLATFORM_ORGANIZATION_ID])('every current role has exactly canonical membership capacities in organization %s',async organizationId=>{
  for(const role of roles){
   const {rows}=await pg.query<{issuer:string[];holder:string[]}>(`SELECT ${issuer} AS issuer,${holder} AS holder FROM (VALUES($1::uuid,$2::text,$2::text)) fixture(organization_id,issuer_role,holder_role)`,[organizationId,role])
   expect(rows[0],`${organizationId}:${role}`).toEqual({issuer:[...capacitiesForMembership(role,organizationId)],holder:[...capacitiesForMembership(role,organizationId)]})
  }
 })
 it.each(ISSUANCE_DOMAINS)('kind %s has exactly canonical holder eligibility and organization-domain scope',async kind=>{
  for(const organizationId of [customer,PLATFORM_ORGANIZATION_ID]){
   const {rows}=await pg.query<{holders:string[];refused:boolean}>(`SELECT ${allowed} AS holders,${domain} AS refused FROM (VALUES($1::uuid,$2::text)) fixture(organization_id,dom)`,[organizationId,kind])
   expect(rows[0]).toEqual({holders:[...HOLDER_CAPACITIES[kind]],refused:!issuanceDomainApplies(kind,organizationId)})
  }
 })
 it('leaves unsupported kind and role defaults without holder capacity',async()=>{
  const {rows}=await pg.query<{holders:string[]}>(`SELECT ${allowed} AS holders FROM (VALUES('unregistered_kind'::text)) fixture(dom)`)
  expect(rows).toEqual([{holders:[]}])
 })
})
