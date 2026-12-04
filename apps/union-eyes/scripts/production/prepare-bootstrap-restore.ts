/**
 * Prepares the qualified Canonical Bootstrap V2 export for restore into a managed PostgreSQL server.
 *
 *   tsx scripts/production/prepare-bootstrap-restore.ts <export-dir>
 *
 * Reads <export-dir>/schema.sql and receipt.sql (written by scripts/staging/export-v2-schema.ts) and
 * writes schema-restore.sql and receipt-restore.sql next to them. The transform is exactly what was
 * proven on the Azure staging restore (LF line endings are required; never rewrite these files with a
 * tool that converts to CRLF):
 *   - drops "CREATE EXTENSION vector" (the operator creates it; the platform owns that extension),
 *   - restores as the schema owner (SET ROLE ue_v2_owner),
 *   - grants CREATE on public and user_management to the four function-owner roles for the restore only
 *     and revokes it again before the dump ends,
 *   - gives ue_v2_owner a SET-only membership in the source-declared isolated function owners and that role CREATE on
 *     public for the restore only (PostgreSQL 16 requires both to hand it function ownership), then
 *     revokes both before the dump ends, exactly as the installer's external-read finalization does,
 *   - applies every ACL entry pg_dump lists as owned by that source-declared isolated role while SET to that role, as the
 *     installer does: the SET-only membership confers none of the owner's privileges, so the dump's
 *     REVOKE/GRANT run as ue_v2_owner would only warn and leave PUBLIC EXECUTE on SECURITY DEFINER code.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { EXTERNAL_READ_OWNER } from '../../lib/external-resource-read/source'
import { EXTERNAL_PACKET_OWNER } from '../../lib/representation-workflows/external-packet-owner'

export const FUNCTION_OWNER_ROLES = [
  'nzila_auth_org_authority_reader',
  'nzila_auth_provider_reader',
  'nzila_auth_risk_aggregate',
  'ue_framework_authority_reader',
] as const
const roles = FUNCTION_OWNER_ROLES.join(',')
export const ISOLATED_EXTERNAL_READ_OWNER = EXTERNAL_READ_OWNER
/** Closed SOURCE-owned public function families. A dump cannot add a role. */
export const ISOLATED_FUNCTION_OWNER_ROLES = [EXTERNAL_READ_OWNER, EXTERNAL_PACKET_OWNER] as const
const isolatedOwners: readonly string[] = ISOLATED_FUNCTION_OWNER_ROLES
const approvedFunctionOwners = new Set<string>(['ue_v2_owner', ...FUNCTION_OWNER_ROLES, ...isolatedOwners])
const ownerSetGrant = (owner: string) => `DO $ue_restore_external$ BEGIN IF current_setting('server_version_num')::integer>=160000 THEN EXECUTE 'GRANT ${owner} TO ue_v2_owner WITH ADMIN FALSE,INHERIT FALSE,SET TRUE'; ELSE GRANT ${owner} TO ue_v2_owner; END IF; END $ue_restore_external$;`
const EXTENSION_LINE = 'CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;'
const TOC_HEADER = /^-- Name: (.*); Type: ([A-Z ]+); Schema: ([^;]*); Owner: ([^;]*)$/
const roleName = (value: string) => /^"(?:[^"]|"")*"$/.test(value) ? value.slice(1,-1).replaceAll('""','"') : value

/** pg_dump metadata is meaningful only outside quoted SQL atoms. Retain every
 * original line verbatim, including fake TOC/owner text inside function bodies. */
function sourceDumpLines(dump: string) {
  let dollar: string | undefined, single = false, double = false, escapedSingle = false, block = 0
  const result: {line: string; topLevel: boolean}[] = []
  for (const line of dump.split('\n')) {
    result.push({line, topLevel: !dollar && !single && !double && !block})
    for (let i=0;i<line.length;i++) {
      const c=line[i],n=line[i+1]
      if(dollar){if(line.startsWith(dollar,i)){i+=dollar.length-1;dollar=undefined}continue}
      if(block){if(c==='/'&&n==='*'){block++;i++}else if(c==='*'&&n==='/'){block--;i++}continue}
      if(single){if(escapedSingle&&c==='\\'){i++}else if(c==="'"&&n==="'"){i++}else if(c==="'")single=false;continue}
      if(double){if(c==='"'&&n==='"'){i++}else if(c==='"')double=false;continue}
      if(c==='-'&&n==='-')break
      if(c==='/'&&n==='*'){block++;i++;continue}
      if(c==="'"){single=true;escapedSingle=i>0&&/[eE]/.test(line[i-1])&&(i<2||!/[a-zA-Z0-9_$]/.test(line[i-2]));continue}
      if(c==='"'){double=true;continue}
      if(c==='$'&&(i===0||!/[a-zA-Z0-9_$]/.test(line[i-1]))){const tag=/^\$(?:[a-zA-Z_][a-zA-Z0-9_]*)?\$/.exec(line.slice(i));if(tag){dollar=tag[0];i+=dollar.length-1}}
    }
  }
  if(dollar||single||double||block)throw new Error('UE_RESTORE_UNTERMINATED_SQL_ATOM')
  return result
}

export function transformSchemaDump(
  dump: string,
  options: { vectorExtensionExpected?: boolean } = {},
): string {
  if (dump.includes('\r'))
    throw new Error('UE_RESTORE_DUMP_HAS_CRLF: the dump must keep LF line endings')
  const lines=sourceDumpLines(dump), owned=new Map<string,string>(), ownerHeaders=new Map<string,string>(), acls=new Map<string,string>()
  // This is SOURCE pg_dump metadata, never a target catalogue or role discovery.
  for(const {line,topLevel} of lines){
    if(!topLevel)continue
    const header=TOC_HEADER.exec(line)
    if(header){
      const [,name,type,schema,rawOwner]=header,owner=roleName(rawOwner)
      if(type==='FUNCTION'||(type==='ACL'&&name.startsWith('FUNCTION '))){
        if(!approvedFunctionOwners.has(owner))throw new Error('UE_RESTORE_UNKNOWN_FUNCTION_OWNER')
        if(isolatedOwners.includes(owner)&&schema!=='public')throw new Error('UE_RESTORE_ISOLATED_OWNER_SCHEMA_REFUSED')
        const key=schema+'.'+(type==='ACL'?name.slice('FUNCTION '.length):name),map=type==='ACL'?acls:ownerHeaders
        if(map.has(key))throw new Error('UE_RESTORE_DUPLICATE_FUNCTION_OWNER_METADATA')
        map.set(key,owner)
      }
    }
    const assignment=/^ALTER FUNCTION (.+) OWNER TO ("(?:[^"]|"")*"|[a-z_][a-z_0-9]*);$/.exec(line)
    if(assignment){
      const [,key,rawOwner]=assignment,owner=roleName(rawOwner)
      if(!approvedFunctionOwners.has(owner))throw new Error('UE_RESTORE_UNKNOWN_FUNCTION_OWNER')
      if(isolatedOwners.includes(owner)&&!key.startsWith('public.'))throw new Error('UE_RESTORE_ISOLATED_OWNER_SCHEMA_REFUSED')
      if(owned.has(key))throw new Error('UE_RESTORE_DUPLICATE_FUNCTION_OWNER_METADATA')
      owned.set(key,owner)
    }
  }
  // FUNCTION TOC labels use types only; ALTER FUNCTION and ACL labels use
  // full identity arguments, including names. Compare those exact identities.
  for(const [key,owner]of owned)if(isolatedOwners.includes(owner)&&acls.get(key)!==owner)
    throw new Error('UE_RESTORE_EXTERNAL_OWNED_OBJECTS_WITHOUT_OWNER_ACLS')
  for(const [key,owner]of acls)if(isolatedOwners.includes(owner)&&owned.get(key)!==owner)
    throw new Error('UE_RESTORE_ISOLATED_OWNER_ACL_WITHOUT_OWNED_FUNCTION')
  // Preserve historical external-read bookends even in a minimal dump. A new
  // packet lease is required only when this SOURCE dump actually owns functions.
  const active=isolatedOwners.filter(owner=>owner===EXTERNAL_READ_OWNER||[...owned.values()].includes(owner))
  const out: string[] = []
  let extensionLines=0,restrictSeen=0,userManagementSeen=0,unrestrictSeen=0,guard: string | undefined,aclOwner: string | undefined
  for(const {line,topLevel}of lines){
    const header=topLevel?TOC_HEADER.exec(line):null
    if(aclOwner&&(header||(topLevel&&line.startsWith('\\unrestrict')))){out.push('SET ROLE ue_v2_owner;');aclOwner=undefined}
    if(topLevel&&line===EXTENSION_LINE){extensionLines++;continue}
    const closing=topLevel?/^\\unrestrict (\S+)$/.exec(line):null
    if(closing){
      unrestrictSeen++
      if(!guard||closing[1]!==guard)throw new Error('UE_RESTORE_EXPECTED_ONE_RESTRICT_MARKER_PAIR')
      out.push(`REVOKE CREATE ON SCHEMA public FROM ${[...FUNCTION_OWNER_ROLES,...active].join(',')};`)
      out.push(`REVOKE CREATE ON SCHEMA user_management FROM ${roles};`)
      out.push('RESET ROLE;')
      active.forEach(owner=>out.push(`REVOKE ${owner} FROM ue_v2_owner;`))
    }
    out.push(line)
    const opening=topLevel?/^\\restrict (\S+)$/.exec(line):null
    if(opening){
      restrictSeen++;guard=opening[1]
      active.forEach(owner=>out.push(ownerSetGrant(owner)))
      out.push('SET ROLE ue_v2_owner;')
      out.push(`GRANT CREATE ON SCHEMA public TO ${[...FUNCTION_OWNER_ROLES,...active].join(',')};`)
    }
    if(header&&header[2]==='ACL'&&isolatedOwners.includes(roleName(header[4]))){
      aclOwner=roleName(header[4]);out.push(`SET ROLE ${aclOwner};`)
    }
    if(topLevel&&line==='ALTER SCHEMA user_management OWNER TO ue_v2_owner;'){
      userManagementSeen++;out.push(`GRANT CREATE ON SCHEMA user_management TO ${roles};`)
    }
  }
  const expectedExtensionLines=options.vectorExtensionExpected===false?0:1
  if(extensionLines!==expectedExtensionLines)throw new Error(`UE_RESTORE_VECTOR_EXTENSION_COUNT (expected ${expectedExtensionLines}, found ${extensionLines})`)
  if(restrictSeen!==1||unrestrictSeen!==1)throw new Error('UE_RESTORE_EXPECTED_ONE_RESTRICT_MARKER_PAIR')
  if(userManagementSeen!==1)throw new Error('UE_RESTORE_EXPECTED_ONE_USER_MANAGEMENT_OWNER_LINE')
  if(aclOwner)throw new Error('UE_RESTORE_EXTERNAL_ACL_SECTION_UNTERMINATED')
  return out.join('\n')
}

export function transformReceiptDump(dump: string): string {
  if (dump.includes('\r'))
    throw new Error('UE_RESTORE_DUMP_HAS_CRLF: the dump must keep LF line endings')
  const out: string[] = []
  let restrictSeen = 0
  for (const line of dump.split('\n')) {
    out.push(line)
    if (line.startsWith('\\restrict')) {
      restrictSeen++
      out.push('SET ROLE ue_v2_owner;')
    }
  }
  if (restrictSeen !== 1) throw new Error('UE_RESTORE_EXPECTED_ONE_RESTRICT_MARKER')
  return out.join('\n')
}

function main() {
  const dir = process.argv[2]
  if (!dir) throw new Error('export directory required')
  const schema = transformSchemaDump(readFileSync(path.join(dir, 'schema.sql'), 'utf8'))
  const receipt = transformReceiptDump(readFileSync(path.join(dir, 'receipt.sql'), 'utf8'))
  writeFileSync(path.join(dir, 'schema-restore.sql'), schema)
  writeFileSync(path.join(dir, 'receipt-restore.sql'), receipt)
  process.stdout.write(
    `${JSON.stringify({ schemaRestoreBytes: schema.length, receiptRestoreBytes: receipt.length })}\n`,
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) main()
