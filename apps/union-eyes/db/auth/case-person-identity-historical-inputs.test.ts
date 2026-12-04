/** Independent historical source archive refusal and separation controls. */
import {expect,it} from 'vitest'
import archive from './case-person-identity-historical-inputs.json'
import {historicalCasePersonSourceInputs,historicalCasePersonSourceInputViolations} from './case-person-identity-historical-inputs'
import {compileFormalPersonIdentitySql} from './formal-person-identity'
it('binds the complete historical source input asset and refuses altered programmes, provenance, roles and partial inputs',()=>{
 expect(historicalCasePersonSourceInputViolations(archive)).toEqual([])
 for(const value of [undefined,{}, {...archive,version:'other'}, {...archive,sourceFiles:[]}, {...archive,inputs:{...archive.inputs,externalReadOwner:'union_eyes_runtime'}},
  {...archive,inputs:{...archive.inputs,programmes:archive.inputs.programmes.slice(1)}},
  {...archive,inputs:{...archive.inputs,programmes:archive.inputs.programmes.map((sql,i)=>i===2?sql.replace('REVOKE ALL','GRANT ALL'):sql)}},
  {...archive,inputs:{...archive.inputs,newGuards:''}}])expect(historicalCasePersonSourceInputViolations(value)).not.toEqual([])
})
it('freezes original inputs and keeps the current mirror purpose out of the immutable historical producer',()=>{
 const source=historicalCasePersonSourceInputs()
 expect(Object.isFrozen(source)).toBe(true);expect(Object.isFrozen(source.programmes)).toBe(true)
 expect(source.programmes[2]).not.toContain('ue_case_primary_mirror_authorized_v1')
 expect(compileFormalPersonIdentitySql()).toContain('ue_case_primary_mirror_authorized_v1')
 expect(source.programmes[2]).not.toBe(compileFormalPersonIdentitySql())
 expect(JSON.stringify(archive)).not.toMatch(/\/Users\/|nzila-private|password=|postgres:\/\//)
})
