/** Pure packet encoding. Packet payloads retain the existing JavaScript JSON
 * contract; the separate external-purpose encoder keeps its integer restriction. */
import {EXTERNAL_PACKET_INSTITUTION_FUNCTIONS} from '../../lib/representation-workflows/external-packet-institution-program'
import {CASE_AUTHORITY_READER_ROLE} from './case-authority-reader-schema'
import {admissionQueries,currentFunctionViolations,currentFunctionExecutionViolations} from '../../lib/operations/catalog-admission-core.mjs'
import {projectCurrentCompilerSecurity} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import {projectFunctionExecutionAttributes} from '../../../../tooling/scripts/lib/union-eyes-function-execution-attributes'

/** ECMAScript's shortest round-tripping decimal, selected from the exact binary
 * value. Do not use float8out: its midpoint exclusion differs from JavaScript.
 * There are at most17 significant-digit attempts and1074 exact multiplications.
 * The function reads no relation and accepts no actor, tenant or authority. */
export const HANDOFF_PACKET_NUMBER_BODY=`
DECLARE number_value double precision;positive_value double precision;bytes bytea;exponent_bits integer;binary_exponent integer;
 significand bigint;exact_integer numeric;decimal_scale integer:=0;exact_digits text;precision_digits integer;suffix_exponent integer;
 lower_coefficient bigint;upper_coefficient bigint;chosen_coefficient bigint;lower_valid boolean;upper_valid boolean;
 discarded text;digits text;decimal_position integer;scientific_exponent integer;sign_prefix text;index_value integer;
BEGIN
 IF jsonb_typeof(value) IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'HANDOFF_PACKET_JSON_NUMBER_REQUIRED' USING ERRCODE='22023';END IF;
 BEGIN number_value:=(value::text)::double precision;
 EXCEPTION WHEN numeric_value_out_of_range THEN RAISE EXCEPTION 'HANDOFF_PACKET_FINITE_JSON_NUMBER_REQUIRED' USING ERRCODE='22023';END;
 IF number_value='Infinity'::double precision OR number_value='-Infinity'::double precision OR number_value='NaN'::double precision
  THEN RAISE EXCEPTION 'HANDOFF_PACKET_FINITE_JSON_NUMBER_REQUIRED' USING ERRCODE='22023';END IF;
 IF number_value=0 THEN RETURN '0';END IF;
 sign_prefix:=CASE WHEN number_value<0 THEN '-' ELSE '' END;positive_value:=abs(number_value);bytes:=float8send(positive_value);
 exponent_bits:=(get_byte(bytes,0)&127)*16+(get_byte(bytes,1)>>4);significand:=get_byte(bytes,1)&15;
 FOR index_value IN 2..7 LOOP significand:=significand*256+get_byte(bytes,index_value);END LOOP;
 IF exponent_bits=0 THEN binary_exponent:=-1074;
 ELSE significand:=significand+4503599627370496;binary_exponent:=exponent_bits-1075;END IF;
 exact_integer:=significand;
 IF binary_exponent>=0 THEN
  FOR index_value IN 1..binary_exponent LOOP exact_integer:=exact_integer*2;END LOOP;
 ELSE
  decimal_scale:=-binary_exponent;
  FOR index_value IN 1..decimal_scale LOOP exact_integer:=exact_integer*5;END LOOP;
 END IF;
 exact_digits:=exact_integer::text;
 FOR precision_digits IN 1..least(17,length(exact_digits)) LOOP
  suffix_exponent:=length(exact_digits)-decimal_scale-precision_digits;
  lower_coefficient:=left(exact_digits,precision_digits)::bigint;discarded:=substring(exact_digits FROM precision_digits+1);
  upper_coefficient:=lower_coefficient+CASE WHEN discarded~'[1-9]' THEN 1 ELSE 0 END;
  BEGIN lower_valid:=(lower_coefficient::text||'e'||suffix_exponent::text)::double precision=positive_value;
  EXCEPTION WHEN numeric_value_out_of_range THEN lower_valid:=false;END;
  BEGIN upper_valid:=(upper_coefficient::text||'e'||suffix_exponent::text)::double precision=positive_value;
  EXCEPTION WHEN numeric_value_out_of_range THEN upper_valid:=false;END;
  IF NOT lower_valid AND NOT upper_valid THEN CONTINUE;END IF;
  IF NOT lower_valid THEN chosen_coefficient:=upper_coefficient;
  ELSIF NOT upper_valid THEN chosen_coefficient:=lower_coefficient;
  ELSIF left(discarded,1)>'5' OR (left(discarded,1)='5' AND (substring(discarded FROM 2)~'[1-9]' OR mod(lower_coefficient,2)=1))
   THEN chosen_coefficient:=upper_coefficient;
  ELSE chosen_coefficient:=lower_coefficient;END IF;
  digits:=chosen_coefficient::text;decimal_position:=length(digits)+suffix_exponent;digits:=rtrim(digits,'0');
  IF decimal_position>21 OR decimal_position<=-6 THEN
   scientific_exponent:=decimal_position-1;
   RETURN sign_prefix||left(digits,1)||CASE WHEN length(digits)>1 THEN '.'||substring(digits FROM 2) ELSE '' END
    ||'e'||CASE WHEN scientific_exponent>=0 THEN '+' ELSE '' END||scientific_exponent::text;
  ELSIF decimal_position<=0 THEN RETURN sign_prefix||'0.'||repeat('0',-decimal_position)||digits;
  ELSIF decimal_position>=length(digits) THEN RETURN sign_prefix||digits||repeat('0',decimal_position-length(digits));
  ELSE RETURN sign_prefix||left(digits,decimal_position)||'.'||substring(digits FROM decimal_position+1);END IF;
 END LOOP;
 RAISE EXCEPTION 'HANDOFF_PACKET_JSON_NUMBER_ROUNDTRIP_REQUIRED' USING ERRCODE='22023';
END;`

const oldNumber=` IF kind='number' THEN
  number_value:=(value::text)::numeric;
  IF number_value<>trunc(number_value) OR abs(number_value)>9007199254740991
   THEN RAISE EXCEPTION 'EXTERNAL_PACKET_SAFE_INTEGER_SOURCE_REQUIRED' USING ERRCODE='22023';END IF;
  RETURN trunc(number_value)::text;
 END IF;`
const copies=['ue_external_packet_json_key_v1','ue_external_packet_compact_json_v1'].map(name=>{
 const source=EXTERNAL_PACKET_INSTITUTION_FUNCTIONS.find(spec=>spec.name===name)
 if(!source||source.securityDefiner||source.volatility!=='i')throw Error('PACKET_PURE_JSON_SOURCE_REQUIRED')
 let body=source.body.replaceAll('ue_external_packet_','ue_handoff_packet_')
 if(name==='ue_external_packet_compact_json_v1'){
  if(body.split(oldNumber).length!==2)throw Error('PACKET_EXACT_INTEGER_ENCODER_SEAM_CHANGED')
  body=body.replace(oldNumber," IF kind='number' THEN RETURN public.ue_handoff_packet_number_v1(value);END IF;")
 }
 return {name:name.replace('ue_external_packet_','ue_handoff_packet_'),args:source.args,returns:source.returns,body}
})
export const HANDOFF_PACKET_JSON_FUNCTIONS=[{name:'ue_handoff_packet_number_v1',args:'value jsonb',returns:'text',body:HANDOFF_PACKET_NUMBER_BODY},...copies]
export function compileHandoffPacketJsonSql(){
 return HANDOFF_PACKET_JSON_FUNCTIONS.map(spec=>{
  const signature=`public.${spec.name}(${spec.args})`
  return `CREATE FUNCTION ${signature} RETURNS ${spec.returns} LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER
   CALLED ON NULL INPUT PARALLEL UNSAFE COST 100 SET search_path=pg_catalog AS $handoff_packet_json$${spec.body}$handoff_packet_json$;
   ALTER FUNCTION ${signature} OWNER TO ue_v2_owner;
   REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,union_eyes_runtime,union_eyes_system,${CASE_AUTHORITY_READER_ROLE};
   GRANT EXECUTE ON FUNCTION ${signature} TO ${CASE_AUTHORITY_READER_ROLE};`
 }).join('\n')
}
const all=admissionQueries.find(query=>query.name==='currentFunctions')
if(!all)throw Error('PACKET_JSON_FULL_CATALOGUE_REQUIRED')
export const HANDOFF_PACKET_JSON_CATALOG_QUERY=`SELECT source.* FROM (${all.sql}) source WHERE source.schema='public'
 AND source.name IN (${HANDOFF_PACKET_JSON_FUNCTIONS.map(spec=>`'${spec.name}'`).join(',')})`
export async function handoffPacketJsonViolations(rows:Record<string,unknown>[]){
 const programme=compileHandoffPacketJsonSql(),expected=await projectCurrentCompilerSecurity([programme]),attributes=await projectFunctionExecutionAttributes([programme])
 return [...(rows.length===3?[]:['Packet pure JSON family absent, duplicated or overloaded']),
  ...currentFunctionViolations(expected.functions,rows),...currentFunctionExecutionViolations(expected.functions,attributes,rows)]
}
