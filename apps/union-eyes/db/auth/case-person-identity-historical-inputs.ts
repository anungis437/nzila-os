/** Exact independently source-emitted117 inputs. This archive contains no expected
 * forward SQL. Current programmes have a separate source/inspection path. */
import {createHash} from 'node:crypto'
import archive from './case-person-identity-historical-inputs.json'
const sourceSha256='79573fbd31a7145091ea7dc6dc1f07fbff6f43010d9854fe3047e54949f0a456'
export function historicalCasePersonSourceInputViolations(value:unknown):string[]{
 try{if(createHash('sha256').update(JSON.stringify(value)).digest('hex')===sourceSha256)return []}catch{ /* Invalid/nonserializable input is never a source commitment. */ }
 return ['CASE_PERSON_IMMUTABLE_HISTORICAL_INPUT_SOURCE_DIFFERS']
}
export function historicalCasePersonSourceInputs(){
 if(historicalCasePersonSourceInputViolations(archive).length)throw Error('CASE_PERSON_IMMUTABLE_HISTORICAL_INPUT_SOURCE_DIFFERS')
 return Object.freeze({...archive.inputs,programmes:Object.freeze([...archive.inputs.programmes])})
}
