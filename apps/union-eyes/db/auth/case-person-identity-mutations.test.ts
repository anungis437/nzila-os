/** Source-only preservation/constructor tests. No final prefix, target catalogue
 * admission, native execution or migration registration is claimed here. */
import {expect,it} from 'vitest'
import {projectCurrentCompilerSecurity} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {compileCasePersonIdentityMutationSource} from './case-person-identity-mutations'
import {compileCasePersonIdentityReviewedSourceSql} from './case-person-identity-upgrade'
import prior from './case-person-identity-preimage.json'
const dynamic=(sql:string)=>[...sql.matchAll(/EXECUTE\s+'((?:''|[^'])*)'\s*;/g)].map(match=>match[1].replaceAll("''","'"))
it('retains exactly the previously reviewed source function bodies/headers and eleven preserving replacements without old179 metadata observations',async()=>{
 const [next,reference]=await Promise.all([compileCasePersonIdentityMutationSource({packetReceiptPresent:true}),compileCasePersonIdentityReviewedSourceSql()])
 const oldSql=dynamic(reference),newSql=dynamic(next.sql)
 expect(oldSql).toHaveLength(12);expect(newSql).toHaveLength(12)
 expect(newSql.slice(1)).toEqual(oldSql.slice(1))
 const [oldInstall,newInstall]=await Promise.all([projectCurrentCompilerSecurity([oldSql[0]]),projectCurrentCompilerSecurity([newSql[0]])])
 expect(newInstall).toEqual(oldInstall)
 expect(next.changedFunctionSignatures).toHaveLength(11)
 expect(next.preservedFunctionSignatures).toEqual(prior.functions.map(fn=>fn.signature))
 for(const obsolete of ['CASE_PERSON_COMPLETE_PRIOR_READER_POLICY_CONTEXT_DIFFERS','expected_columns','expected_policies','optional112 boolean'])expect(next.sql).not.toContain(obsolete)
 expect(next.sql).toContain('CASE_PERSON_EXISTING_FUNCTION_OID_CHANGED')
})
it('uses an explicit source-declared optional112 facet rather than inspecting target names or silently guessing its presence',async()=>{
 const next=await compileCasePersonIdentityMutationSource({packetReceiptPresent:false})
 expect(next.changedFunctionSignatures).toHaveLength(10)
 expect(next.changedFunctionSignatures).not.toContain(prior.optional112Signature)
 expect(next.preservedFunctionSignatures).not.toContain(prior.optional112Signature)
 expect(dynamic(next.sql)).toHaveLength(11)
 await expect(compileCasePersonIdentityMutationSource(undefined as never)).rejects.toThrow('CASE_PERSON_SOURCE_DECLARED_PACKET_PHASE_REQUIRED')
})
