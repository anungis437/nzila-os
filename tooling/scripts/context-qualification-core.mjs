// Local execution receipts cannot attest independent host, institutional or release authority.
export const REQUIRED_CHECKS = Object.freeze(['skills','regression','assurance','structure','knowledge'])
export const REPO_CHECKS = Object.freeze(['lint','typecheck','test-fast','validate-docs','governance-audit'])
const oid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)
export function summarizeQualification({candidate, finalHead, initialClean, finalClean, checks, repoChecks = false}) {
  if (!oid(candidate) || !oid(finalHead) || typeof initialClean !== 'boolean' || typeof finalClean !== 'boolean' || typeof repoChecks !== 'boolean' || !Array.isArray(checks)) throw Error('Invalid qualification input')
  const required = [...REQUIRED_CHECKS, ...(repoChecks ? REPO_CHECKS : [])]
  const indexed = new Map()
  for (const check of checks) {
    if (!check || !required.includes(check.id) || indexed.has(check.id) || !['PASS','FAIL','NOT_RUN'].includes(check.status)) throw Error('Invalid or duplicate check')
    if (check.status === 'PASS' && (check.exitCode !== 0 || check.candidate !== candidate)) throw Error('Unbound passing check')
    indexed.set(check.id, check)
  }
  const missing = required.filter(id => !indexed.has(id) || indexed.get(id).status === 'NOT_RUN')
  const failed = required.filter(id => indexed.get(id)?.status === 'FAIL')
  const reasons = []
  if (!initialClean || !finalClean) reasons.push('WORKTREE_NOT_CLEAN')
  if (candidate !== finalHead) reasons.push('CANDIDATE_CHANGED')
  if (failed.length) reasons.push('CHECK_FAILED')
  if (missing.length) reasons.push('CHECK_NOT_RUN')
  const localExecution = reasons.length ? failed.length || !initialClean || !finalClean || candidate !== finalHead ? 'FAIL' : 'INCOMPLETE' : 'PASS'
  return {candidate, finalHead, initialClean, finalClean, localExecution, qualification:'NOT_PROVEN', authority:'discovery-only', executionAllowed:false, missing, failed, reasons,
    repoChecks:repoChecks?'REQUESTED':'NOT_RUN',
    outstanding:['INDEPENDENT_HOST_WALKS','OWNER_AND_INSTITUTIONAL_DISPOSITION','BASELINE_AGENT_MEASUREMENTS','HOSTED_AND_REQUIRED_REPOSITORY_GATES','GOVERNED_ACCEPTANCE'],
    note:'Passing local commands is not semantic, runtime, hosted or institutional qualification. No receipt grants permission to merge, release or execute.'}
}
