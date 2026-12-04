/** Fixed source transport contract only; actual authority is covered separately by SQL/native tests. */
import {expect,it,vi} from 'vitest'
import {randomUUID} from 'node:crypto'
import {readFormalPersonIdentity} from '../store/formal-person-source'
const org=randomUUID(),id=randomUUID(),value={consistent:true,principalUserId:'actual-canonical',knownCanonicalUserId:'actual-canonical',basis:'explicit_canonical',currentCanonicalStanding:true,reason:null,identityLineageSha256:null}
it('uses only the fixed stored-case projection with bound actual tenant/case inputs',async()=>{
 const query=vi.fn().mockResolvedValue({rows:[{identity:value}]})
 expect(await readFormalPersonIdentity({query},org,id)).toEqual(value)
 expect(query).toHaveBeenCalledWith('SELECT public.ue_case_represented_identity_v1($1::uuid,$2::uuid) AS identity',[org,id])
})
it('maps only the defined SQL NULL admission refusal to denial, preserving missing/invalid transport as infrastructure failures',async()=>{
 await expect(readFormalPersonIdentity({query:vi.fn().mockResolvedValue({rows:[{identity:null}]})},org,id)).rejects.toMatchObject({code:'DENIED'})
 const acl=Object.assign(new Error('Actual missing reader ACL'),{code:'42501'})
 await expect(readFormalPersonIdentity({query:vi.fn().mockRejectedValue(acl)},org,id)).rejects.toBe(acl)
 for(const rows of [[],[{identity:undefined}],[{identity:{...value,identityLineageSha256:'invented'}}],[{identity:{...value,principalUserId:'forged',consistent:false}}],[{identity:value},{identity:value}]])
  await expect(readFormalPersonIdentity({query:vi.fn().mockResolvedValue({rows})},org,id)).rejects.not.toMatchObject({code:'DENIED'})
})
