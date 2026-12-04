/** Exact reviewed117 predicate epoch; current installation never learns a target's body. */
import {createHash} from 'node:crypto'
export const HS_WORKFLOW_PREDICATE_EPOCH_SHA256='172a708e26c21b335710ad5cb7c15f83d4d1327af573a6562118ed9b9502449c'
export const HS_WORKFLOW_SHARED_PROGRAMMES_SHA256='0f76c88b133331bbbfaa60c5d35312f7bbb222b1068cb349afcab924094d8ecf'
export const HS_WORKFLOW_EFFECTIVE_PROGRAMME_SHA256='75b7942d2a22d07eb59fd9744b53b012f9e0f9b15fca6137822d11da82a572ef'
export function assertHealthSafetyWorkflowSourceEpoch(sharedProgrammes:readonly string[],effectiveProgramme:string){
 const sha=(value:string)=>createHash('sha256').update(value).digest('hex')
 if(sharedProgrammes.length!==2||sha(JSON.stringify(sharedProgrammes))!==HS_WORKFLOW_SHARED_PROGRAMMES_SHA256||sha(effectiveProgramme)!==HS_WORKFLOW_EFFECTIVE_PROGRAMME_SHA256)throw Error('Exact reviewed117 predicate and effective H&S programme source epoch differs')
}
