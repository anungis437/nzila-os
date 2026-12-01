import { describe, expect, it } from 'vitest'
import pg from 'pg'
import { sourceImmutableParentRefused, sourceForeignParentInsertRefused, syntheticParameter } from './runtime-security'
import { procedureParentMutationRefused } from './runtime-procedure-fixtures'
import { sourceFamilyRuntimeReportComplete } from './runtime-source-family-fixtures'

const databaseError=(message:string,code:string)=>{
  const error=new pg.DatabaseError(message,0,'error');error.code=code;return error
}

describe('source fixture refusal oracles (structural controls, not native evidence)',()=>{
  it('recognizes only the declared claim parent mutation and exact source refusal',()=>{
    const error=databaseError('CASE_DEADLINE_PARENT_IMMUTABLE','23514')
    expect(sourceImmutableParentRefused('claim_deadlines','claim_id',error)).toBe(true)
    expect(sourceImmutableParentRefused('claim_deadlines','organization_id',error)).toBe(true)
    expect(sourceImmutableParentRefused('claim_deadlines','due_date',error)).toBe(false)
    expect(sourceImmutableParentRefused('claim_deadlines','claim_id',databaseError(error.message,'23503'))).toBe(false)
    expect(sourceImmutableParentRefused('claim_deadlines','claim_id',databaseError('OTHER_PARENT_IMMUTABLE','23514'))).toBe(false)
  })
  it('keeps rule-set and calendar identity guards scoped to the declared organization field',()=>{
    for(const table of ['procedural_rule_sets','procedural_holiday_calendars']){
      const error=databaseError(`${table}: identity and authorship cannot change`,'23514')
      expect(sourceImmutableParentRefused(table,'organization_id',error)).toBe(true)
      expect(sourceImmutableParentRefused(table,'drafted_by',error)).toBe(false)
      expect(sourceImmutableParentRefused(table,'organization_id',databaseError(error.message,'42501'))).toBe(false)
      expect(sourceImmutableParentRefused('other_table','organization_id',error)).toBe(false)
    }
  })
  it('recognizes only the exact ingestion predecessor guard at its actual constraint',()=>{
    const error=databaseError('UE_INGESTION_PREDECESSOR_MISMATCH','23503')
    expect(sourceForeignParentInsertRefused('ue_ingestion_batch_manifests','ue_ingestion_batch_manifests_predecessor_fk',error)).toBe(true)
    expect(sourceForeignParentInsertRefused('ue_ingestion_batch_manifests','ue_ingestion_batch_manifests_source_fk',error)).toBe(false)
    expect(sourceForeignParentInsertRefused('other_table','ue_ingestion_batch_manifests_predecessor_fk',error)).toBe(false)
    expect(sourceForeignParentInsertRefused('ue_ingestion_batch_manifests','ue_ingestion_batch_manifests_predecessor_fk',databaseError(error.message,'23514'))).toBe(false)
  })
  it('keeps the source-manifest sibling exact without admitting arbitrary foreign-key errors',()=>{
    const error=databaseError('UE_INGESTION_SOURCE_MANIFEST_MISMATCH','23503')
    expect(sourceForeignParentInsertRefused('ue_ingestion_batch_manifests','ue_ingestion_batch_manifests_source_fk',error)).toBe(true)
    expect(sourceForeignParentInsertRefused('ue_ingestion_batch_manifests','ue_ingestion_batch_manifests_predecessor_fk',error)).toBe(false)
    expect(sourceForeignParentInsertRefused('ue_ingestion_batch_manifests','ue_ingestion_batch_manifests_source_fk',databaseError('foreign key violation','23503'))).toBe(false)
  })
  it('does not recognize an error-shaped object as a PostgreSQL source refusal',()=>{
    expect(sourceForeignParentInsertRefused('ue_ingestion_batch_manifests','ue_ingestion_batch_manifests_source_fk',
      {message:'UE_INGESTION_SOURCE_MANIFEST_MISMATCH',code:'23503'})).toBe(false)
  })
  it('serializes an actual empty scope object once and preserves SQL null',()=>{
    expect(syntheticParameter('jsonb',{})).toBe('{}')
    expect(syntheticParameter('jsonb',null)).toBeNull()
    expect(syntheticParameter('text','{}')).toBe('{}')
  })
  it('accepts only an attached exact immutable UPDATE guard for each procedure table',()=>{
    expect(procedureParentMutationRefused('grievance_procedural_exceptions',databaseError('grievance_procedural_exceptions: only the resolution may be recorded','23514'))).toBe(true)
    expect(procedureParentMutationRefused('grievance_procedural_exceptions',databaseError('grievance_procedural_exceptions: a resolved exception cannot change','23514'))).toBe(false)
    expect(procedureParentMutationRefused('grievance_procedural_facts',databaseError('grievance_procedural_facts: only the closing columns may be set','23514'))).toBe(true)
    expect(procedureParentMutationRefused('grievance_procedural_facts',databaseError('CASE_PROCEDURE_CLAIM_ORGANIZATION_MISMATCH','23514'))).toBe(false)
    expect(procedureParentMutationRefused('grievances',databaseError('grievances: rows are append-only','23514'))).toBe(false)
    expect(procedureParentMutationRefused('grievance_representation_records',databaseError('grievance_representation_records: rows are append-only','23514'))).toBe(true)
    expect(procedureParentMutationRefused('grievance_representation_records',databaseError('other: rows are append-only','23514'))).toBe(false)
  })
  it('does not qualify empty, failed, unknown or invented source reports',()=>{
    for(const table of ['member_history_events','alert_rules','workplace_incidents','grievances',
      'document_intakes','claim_deadlines','grievance_handoff_packets','arbitrations','unknown']){
      expect(sourceFamilyRuntimeReportComplete({table,status:'PASS',cases:[]})).toBe(false)
      expect(sourceFamilyRuntimeReportComplete({table,status:'FAIL',cases:['invented']})).toBe(false)
      expect(sourceFamilyRuntimeReportComplete({table,status:'PASS',cases:['invented']})).toBe(false)
    }
  })
})
