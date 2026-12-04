/** Real served H&S journeys on the separately admitted owned local factory.
 * Calling this function is explicit: importing it starts no browser, database or HTTP work.
 * The factory/build/current-source qualification remains a prerequisite owned by the caller.
 */
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import type {Browser,BrowserContext,BrowserType,Page} from '@playwright/test'
import type {Client} from 'pg'
import en from '../../messages/en-CA.json'
import fr from '../../messages/fr-CA.json'
import {envelopeData,envelopeRow,isRecord} from '../../lib/client/api-envelope'
import {assertOwnedLocalOrigin,governPrimaryAssignment,login} from './authenticated-casework-load'
import {browserTargetAllowed,browserFailureCode,browserFailureKind} from './browser-acceptance'
import type {seedNextHttpSmoke} from './next-http-smoke'
import {assertCurrentSourceCommitments,type V2Plan} from './source'
import {registeredSecurityCompanions} from '../../db/auth/security-companions'
import {compileHealthSafetyWorkflowCurrentInstallationSql} from '../../db/auth/health-safety-workflow-programme'

export const HEALTH_SAFETY_SERVED_PROFILES=[
 {id:'inline-en',locale:'en-CA',host:'case-inline',bound:false},
 {id:'inline-fr',locale:'fr-CA',host:'case-inline',bound:false},
 {id:'standalone-en',locale:'en-CA',host:'standalone',bound:true},
 {id:'standalone-fr',locale:'fr-CA',host:'standalone',bound:true},
] as const
export const HEALTH_SAFETY_SERVED_CHECKS=[
 'actual-locale-host-and-form','actual-form-submit-receipt','stored-enum-and-instant',
 'case-authority-and-receipt-read-boundary','discoverable-metadata-follow-through',
] as const
type Profile=(typeof HEALTH_SAFETY_SERVED_PROFILES)[number]
type Status='UNEXECUTED'|'PASS'|'FAIL'
type Check={name:(typeof HEALTH_SAFETY_SERVED_CHECKS)[number];status:Status;failureKind?:string;failureCode?:string}
export interface HealthSafetyServedResult{
 status:'PASS'|'FAIL';setup:Status;setupFailureKind?:string;setupFailureCode?:string
 profiles:Array<{id:string;locale:string;host:string;checks:Check[];status:Status}>
 externalRequestsBlocked:number;browserErrors:number;serverErrors:number
 cleanup:{contextsClosed:boolean;browserClosed:boolean;errors:string[]}
 limitations:string[]
}
export function healthSafetyServedPassed(result:HealthSafetyServedResult){
 return result.setup==='PASS'&&result.externalRequestsBlocked===0&&result.browserErrors===0&&result.serverErrors===0&&
  result.cleanup.contextsClosed&&result.cleanup.browserClosed&&result.cleanup.errors.length===0&&
  result.profiles.length===HEALTH_SAFETY_SERVED_PROFILES.length&&HEALTH_SAFETY_SERVED_PROFILES.every(profile=>{
   const rows=result.profiles.filter(row=>row.id===profile.id)
   return rows.length===1&&rows[0].locale===profile.locale&&rows[0].host===profile.host&&rows[0].status==='PASS'&&
    rows[0].checks.length===HEALTH_SAFETY_SERVED_CHECKS.length&&HEALTH_SAFETY_SERVED_CHECKS.every(name=>rows[0].checks.filter(check=>check.name===name&&check.status==='PASS').length===1)
  })
}
/** The consolidated fixture pins the installed Chrome bundle separately. No alternate channel or executable override is accepted here. */
export function launchHealthSafetyServedBrowser(chromium:Pick<BrowserType<Browser>,'launch'>,browserTemp:string){
 return chromium.launch({channel:'chrome',headless:true,env:{HOME:browserTemp,TMPDIR:browserTemp,TMP:browserTemp,TEMP:browserTemp,...(process.env.PATH?{PATH:process.env.PATH}:{})}})
}
const uuid=/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const record=(value:unknown)=>{assert.ok(isRecord(value),'SERVED_JSON_RECORD_REQUIRED');return value}
const text=(value:unknown)=>{assert.equal(typeof value,'string','SERVED_STRING_REQUIRED');return value as string}
/** Receipts may name the inserted record, but must never echo its protected content. */
export function assertHealthSafetySubmissionReceipt(value:unknown,bound:boolean){
 const data=envelopeData(value),receipt=record(data.receipt)
 assert.ok(Object.keys(data).every(key=>['receipt','scope'].includes(key)),'SUBMISSION_EXPOSED_UNDECLARED_FIELDS')
 assert.equal(data.scope,'submission_receipt','SUBMISSION_SCOPE_REQUIRED')
 assert.equal(receipt.submitted,true,'ACTUAL_SUBMISSION_REQUIRED')
 assert.equal(receipt.caseBound,bound,'CASE_BINDING_RECEIPT_MISMATCH')
 assert.equal(receipt.reportingMode,'attributed','ATTRIBUTED_REPORT_REQUIRED')
 assert.ok(uuid.test(text(receipt.id)),'ACTUAL_INCIDENT_ID_REQUIRED')
 assert.ok(text(receipt.incidentNumber).length>0,'ACTUAL_INCIDENT_NUMBER_REQUIRED')
 assert.ok(Object.keys(receipt).every(key=>['id','incidentNumber','submitted','caseBound','reportingMode','followup'].includes(key)),'RECEIPT_EXPOSED_UNDECLARED_FIELDS')
 if(bound)assert.equal(receipt.followup,undefined,'BOUND_REPORT_MUST_NOT_ENTER_UNBOUND_QUEUE')
 else{
  const followup=record(receipt.followup)
  assert.ok(uuid.test(text(followup.id)),'FOLLOW_THROUGH_RECEIPT_REQUIRED')
  assert.equal(followup.authorityState,'authority_pending','HANDLING_AUTHORITY_MUST_REMAIN_PENDING')
  assert.equal(followup.ownerAssigned,false,'INTAKE_MUST_NOT_INVENT_OWNER')
  assert.equal(followup.acknowledged,false,'INTAKE_MUST_NOT_INVENT_ACKNOWLEDGMENT')
  assert.ok(Object.keys(followup).every(key=>['id','authorityState','ownerAssigned','acknowledged'].includes(key)),'FOLLOW_THROUGH_EXPOSED_UNDECLARED_FIELDS')
 }
 return receipt
}

export async function runHealthSafetyServedAcceptance(input:{
 origin:string;seed:Client;fixture:Awaited<ReturnType<typeof seedNextHttpSmoke>>;runtimeUrl:string;authUrl:string;expectedPlanSha256:string
}):Promise<HealthSafetyServedResult>{
 const result:HealthSafetyServedResult={status:'FAIL',setup:'UNEXECUTED',profiles:[],externalRequestsBlocked:0,browserErrors:0,serverErrors:0,
  cleanup:{contextsClosed:false,browserClosed:false,errors:[]},limitations:[
   'Owned local production Next fixture only; independent current-source, complete117, policy/geometry admission and exact build provenance are mandatory caller prerequisites.',
   'Password, real TOTP and organization selection use the production HTTP login. Issued cookies are transferred into Chromium; this does not prove the login UI.',
   'Desktop Chromium English/French form and host journeys only; no mobile, other engines, full accessibility, provider delivery, legal deadline, institution adoption or staging qualification.',
   'No screenshots, traces, storage state, cookies, credentials, identifiers, report text or response bodies are included in this result.',
  ]}
 const origin=assertOwnedLocalOrigin(input.origin),contexts=new Set<BrowserContext>()
 let browser:Browser|undefined,browserTemp:string|undefined
 const request=async(cookie:string,pathname:string,method='GET',body?:unknown)=>{
  const response=await fetch(origin+pathname,{method,redirect:'manual',signal:AbortSignal.timeout(30000),headers:{cookie,'x-ue-expected-organization':input.fixture.organizations[0],...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})})
  assert.ok(response.url.startsWith(origin+'/'),'OWNED_RESPONSE_REQUIRED')
  const raw=await response.text();assert.ok(raw.length<1024*1024,'BOUNDED_RESPONSE_REQUIRED')
  return {status:response.status,body:raw?JSON.parse(raw) as unknown:null}
 }
 const open=async(profile:Profile,cookie:string)=>{
  assert.ok(browser,'BROWSER_REQUIRED')
  const context=await browser.newContext({baseURL:origin,locale:profile.locale,timezoneId:'America/Toronto',viewport:{width:1440,height:1000},serviceWorkers:'block',acceptDownloads:false})
  contexts.add(context)
  await context.route('**/*',async route=>{if(browserTargetAllowed(route.request().url(),origin))await route.continue();else{result.externalRequestsBlocked++;await route.abort('blockedbyclient')}})
  await context.routeWebSocket('**/*',socket=>{if(browserTargetAllowed(socket.url(),origin))socket.connectToServer();else{result.externalRequestsBlocked++;socket.close({code:1008,reason:'Owned local fixture only'})}})
  await context.addCookies(cookie.split(';').map(pair=>{const at=pair.indexOf('=');assert.ok(at>0,'ACTUAL_ISSUED_COOKIE_REQUIRED');return {name:pair.slice(0,at).trim(),value:pair.slice(at+1).trim(),url:origin}}))
  const page=await context.newPage();page.setDefaultTimeout(30000)
  page.on('pageerror',()=>{result.browserErrors++})
  page.on('response',response=>{if(response.status()>=500)result.serverErrors++})
  const privacy=(profile.locale==='fr-CA'?fr:en).experiencePrivacy
  await page.addLocatorHandler(page.getByRole('dialog',{name:privacy.text0,exact:true}),async dialog=>{await dialog.getByRole('button',{name:privacy.text3,exact:true}).click()})
  return {context,page}
 }
 const close=async(context:BrowserContext)=>{await context.close();contexts.delete(context)}
 try{
  assert.match(input.expectedPlanSha256,/^[\da-f]{64}$/,'REVIEWED_FINAL_PLAN_DIGEST_REQUIRED')
  const planBytes=readFileSync(new URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url))
  assert.equal(createHash('sha256').update(planBytes).digest('hex'),input.expectedPlanSha256,'REVIEWED_FINAL_SOURCE_PLAN_REQUIRED')
  const plan=JSON.parse(planBytes.toString('utf8')) as V2Plan;assertCurrentSourceCommitments(plan)
  const companion=registeredSecurityCompanions(plan.tables).find(entry=>entry.source==='apps/union-eyes/db/auth/health-safety-workflow-programme.ts')
  assert.ok(companion,'FINAL_CURRENT_HS_REGISTRATION_REQUIRED');assert.equal(companion.compile(),compileHealthSafetyWorkflowCurrentInstallationSql(),'FINAL_CURRENT_HS_PRODUCER_REQUIRED')
  const fixture=input.fixture.loadFixture;assert.ok(fixture,'EXISTING_GOVERNED_FIXTURE_REQUIRED')
  assert.equal(fixture.organizationId,input.fixture.organizations[0],'FIXTURE_TENANT_MISMATCH')
  for(const value of [input.runtimeUrl,input.authUrl]){const url=new URL(value);assert.equal(url.protocol,'postgresql:','OWNED_DATABASE_PROTOCOL_REQUIRED');assert.equal(url.hostname,'127.0.0.1','OWNED_LOOPBACK_DATABASE_REQUIRED');assert.ok(Number(url.port)>1024,'OWNED_DATABASE_PORT_REQUIRED')}
  for(const name of ['DEBUG','DEBUG_FILE','PWDEBUG','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy'])assert.ok(!process.env[name],'BROWSER_DEBUG_AND_EXTERNAL_PROXIES_MUST_BE_UNAVAILABLE')
  for(const name of ['RESEND_API_KEY','OPENAI_API_KEY','AZURE_OPENAI_API_KEY','AZURE_COMMUNICATION_CONNECTION_STRING'])assert.ok(!process.env[name],'EXTERNAL_PROVIDER_CREDENTIALS_MUST_BE_UNAVAILABLE')
  const cookies=new Map<string,string>()
  for(const [role,person] of Object.entries(fixture.people))cookies.set(role,await login(origin,person,input.fixture.password,input.fixture.mfaSecret,fixture.organizationId))
  const unrelatedCookie=await login(origin,{id:input.fixture.actor,email:`${input.fixture.actor}@example.invalid`},input.fixture.password,input.fixture.mfaSecret,fixture.organizationId)
  const memberCookie=cookies.get('member')!,handlerCookie=cookies.get('steward')!,presidentCookie=cookies.get('president')!
  // Explicit synthetic module-fixture eligibility, using the actual source-declared columns.
  // This does not create billing data or change any application entitlement decision.
  const entitlement=plan.tables.find(table=>table.name==='org_entitlements');assert.ok(entitlement,'SOURCE_ENTITLEMENT_DECLARATION_REQUIRED')
  const clocks=['created_at','updated_at'].filter(name=>entitlement.columns.some(column=>column.name===name))
  await input.seed.query(`INSERT INTO public.org_entitlements(id,organization_id,feature_key,status,granted_at,current_usage${clocks.length?','+clocks.join(','):''}) VALUES(gen_random_uuid(),$1,'grievance_case_suite','active',now(),0${clocks.map(()=>',now()').join('')}) ON CONFLICT(organization_id,feature_key) DO NOTHING`,[fixture.organizationId])
  const fresh=await request(memberCookie,'/api/cases/intake','POST',{memberId:fixture.people.member.id,caseType:'safety',priority:'medium',title:`Owned served H&S case ${randomUUID()}`,description:'Synthetic fresh safety case for actual served health and safety authority checks only.',incidentDate:new Date().toISOString(),location:'Owned disposable local fixture',isAnonymous:false})
  assert.equal(fresh.status,201,'ACTUAL_FRESH_CASE_INTAKE_REQUIRED')
  const caseId=text(record(fresh.body).claimId);assert.ok(uuid.test(caseId),'FRESH_CASE_ID_REQUIRED')
  const freshFixture={...fixture,memberCaseId:caseId,assignedCaseId:caseId}
  await governPrimaryAssignment({fixture:freshFixture,cookies,runtimeUrl:input.runtimeUrl,authUrl:input.authUrl})
  for(const [cookie,allowed] of [[memberCookie,false],[handlerCookie,true],[presidentCookie,false],[unrelatedCookie,false]] as const){
   const eligibility=await request(cookie,`/api/health-safety/incidents/case-options?caseKind=claim&caseId=${caseId}`)
   assert.equal(eligibility.status,200,'CURRENT_CASE_ELIGIBILITY_REQUIRED')
   const data=envelopeData(eligibility.body);assert.equal(data.scope,'current_restricted_case_handling_authority','ELIGIBILITY_SCOPE_REQUIRED');assert.equal(data.eligible,allowed,'CURRENT_CASE_AUTHORITY_MISMATCH')
  }
  const beforeDenied=await input.seed.query('SELECT count(*)::int AS n FROM public.workplace_incidents WHERE organization_id=$1',[fixture.organizationId])
  for(const denied of [memberCookie,presidentCookie,unrelatedCookie]){
   const refusal=await request(denied,'/api/health-safety/incidents','POST',{caseBinding:{kind:'claim',id:caseId},incidentType:'near_miss',severity:'minor',incidentDate:new Date().toISOString(),locationDescription:'Synthetic denied attempt',description:'Synthetic attributed case binding attempt which must be refused.',isAnonymous:false,reportedByName:'Synthetic reporter'})
   assert.equal(refusal.status,403,'TITLE_OR_UNRELATED_PRINCIPAL_MUST_NOT_BIND_INCIDENT')
  }
  assert.deepEqual((await input.seed.query('SELECT count(*)::int AS n FROM public.workplace_incidents WHERE organization_id=$1',[fixture.organizationId])).rows,beforeDenied.rows,'DENIED_BINDINGS_MUST_NOT_PERSIST_REPORTS')
  browserTemp=mkdtempSync(path.join(tmpdir(),'uehs-'))
  const playwright=createRequire(import.meta.url)('playwright') as Pick<typeof import('@playwright/test'),'chromium'>
  browser=await launchHealthSafetyServedBrowser(playwright.chromium,browserTemp)
  result.setup='PASS'
  for(const profile of HEALTH_SAFETY_SERVED_PROFILES){
   const row={id:profile.id,locale:profile.locale,host:profile.host,status:'UNEXECUTED' as Status,checks:HEALTH_SAFETY_SERVED_CHECKS.map(name=>({name,status:'UNEXECUTED' as Status}))};result.profiles.push(row)
   let active:Check=row.checks[0]
   const step=async(name:Check['name'],work:()=>Promise<void>)=>{active=row.checks.find(check=>check.name===name)!;await work();active.status='PASS'}
   const french=profile.locale==='fr-CA',cookie=profile.bound?handlerCookie:memberCookie
   let page:Page,context:BrowserContext,receipt:Record<string,unknown>,expectedInstant='',incidentNumber=''
   try{
    ({page,context}=await open(profile,cookie))
    await step('actual-locale-host-and-form',async()=>{
     const pathname=profile.host==='case-inline'?`/${profile.locale}/dashboard/claims/${caseId}`:`/${profile.locale}/dashboard/health-safety/incidents/new`
     const response=await page.goto(origin+pathname,{waitUntil:'domcontentloaded'});assert.ok(response?.ok(),'ACTUAL_HOST_ROUTE_REQUIRED')
     assert.equal(new URL(page.url()).pathname,pathname,'LOCALE_HOST_REDIRECTED')
     if(profile.host==='case-inline'){
      const panel=page.getByRole('region',{name:french?'Signaler un incident de santé et sécurité':'Report a health and safety incident',exact:true})
      await panel.getByRole('button',{name:french?'Rédiger un signalement':'Write a report',exact:true}).click()
      assert.equal(await panel.getByRole('checkbox',{name:french?'Lier explicitement ce nouveau signalement à ce dossier pour son traitement autorisé':'Explicitly link this new report to this case for authorized handling',exact:true}).count(),0,'MEMBER_MUST_NOT_GAIN_CASE_BINDING_CHOICE')
     }else{
      const select=page.getByLabel(french?'Lien au dossier (facultatif)':'Case handling link (optional)',{exact:true})
      await select.locator(`option[value="claim:${caseId}"]`).waitFor({state:'attached'})
      await select.selectOption(`claim:${caseId}`)
     }
     for(const [id,label] of [['incidentDate',french?'Date de l’incident *':'Incident Date *'],['incidentTime',french?'Heure de l’incident *':'Incident Time *'],['location',french?'Lieu *':'Location *'],['incidentType',french?'Type d’incident *':'Incident Type *'],['severity',french?'Gravité *':'Severity *']])assert.equal(await page.locator(`label[for="${id}"]`).textContent(),label,'LOCALE_FORM_LABEL_REQUIRED')
    })
    await step('actual-form-submit-receipt',async()=>{
     const date=await page.evaluate(()=>{const now=new Date();return {year:now.getFullYear(),month:now.getMonth(),day:15}})
     const calendarDay=`${date.year}-${String(date.month+1).padStart(2,'0')}-15`
     expectedInstant=await page.evaluate(({year,month,day})=>new Date(year,month,day,10,30,0,0).toISOString(),date)
     await page.locator('#incidentDate').click();await page.locator(`[data-day="${calendarDay}"] button`).click()
     await page.locator('#incidentTime').fill('10:30');await page.locator('#location').fill('Owned synthetic location')
     await page.locator('#incidentType').click();await page.getByRole('option',{name:french?'Défaillance d’équipement':'Equipment Failure',exact:true}).click()
     await page.locator('#severity').click();await page.getByRole('option',{name:french?'Majeure':'Major',exact:true}).click()
     await page.locator('#description').fill('Synthetic incident description used only for this owned local served acceptance journey.')
     await page.locator('#immediateCause').fill('Synthetic immediate cause for the owned local fixture.')
     await page.locator('#reportedBy').fill('Synthetic reporter');await page.locator('#reporterContact').fill('synthetic@example.invalid')
     let submissions=0
     const listener=(request:{url():string;method():string})=>{if(new URL(request.url()).pathname==='/api/health-safety/incidents'&&request.method()==='POST')submissions++}
     page.on('request',listener)
     try{
      const pending=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/health-safety/incidents'&&response.request().method()==='POST')
      void pending.catch(()=>undefined) // Observe an abandoned wait if the click itself fails.
      await page.getByRole('button',{name:french?'Envoyer le signalement':'Submit Report',exact:true}).click()
      const response=await pending;assert.equal(response.status(),200,'SERVED_FORM_MUST_PERSIST_ACTUALLY')
      receipt=assertHealthSafetySubmissionReceipt(await response.json(),profile.bound);incidentNumber=text(receipt.incidentNumber)
      await page.getByText(incidentNumber,{exact:false}).first().waitFor({state:'visible'})
      assert.equal(submissions,1,'FORM_MUST_SUBMIT_EXACTLY_ONCE')
     }finally{page.off('request',listener)}
    })
    await step('stored-enum-and-instant',async()=>{
     const stored=await input.seed.query('SELECT organization_id::text,incident_type,severity,incident_date FROM public.workplace_incidents WHERE id=$1',[receipt.id])
     assert.equal(stored.rowCount,1,'ACTUAL_SINGLE_STORED_REPORT_REQUIRED')
     assert.equal(stored.rows[0].organization_id,fixture.organizationId,'STORED_TENANT_MISMATCH');assert.equal(stored.rows[0].incident_type,'property_damage','STORED_ALIAS_ENUM_MISMATCH');assert.equal(stored.rows[0].severity,'serious','STORED_SEVERITY_MISMATCH');assert.equal(new Date(stored.rows[0].incident_date).toISOString(),expectedInstant,'STORED_INSTANT_MISMATCH')
     const links=await input.seed.query('SELECT claim_id::text,bound_by FROM public.ue_health_safety_incident_bindings WHERE incident_id=$1',[receipt.id])
     assert.equal(links.rowCount,profile.bound?1:0,'ACTUAL_BINDING_CARDINALITY_MISMATCH')
     if(profile.bound){assert.equal(links.rows[0].claim_id,caseId,'STORED_TYPED_CASE_MISMATCH');assert.equal(links.rows[0].bound_by,fixture.people.steward.id,'STORED_BINDER_MISMATCH')}
    })
    await step('case-authority-and-receipt-read-boundary',async()=>{
     const own=await request(cookie,`/api/health-safety/incidents/${receipt.id}`)
     assert.equal(own.status,profile.bound?200:404,'SUBMISSION_MUST_NOT_INVENT_READ_AUTHORITY')
     if(profile.bound){const actual=envelopeRow(own.body);assert.equal(actual.id,receipt.id,'AUTHORIZED_READBACK_MISMATCH');assert.equal(actual.incidentType,'property_damage','AUTHORIZED_ENUM_READBACK_MISMATCH');assert.equal(new Date(text(actual.incidentDate)).toISOString(),expectedInstant,'AUTHORIZED_INSTANT_READBACK_MISMATCH')}
     for(const denied of [memberCookie,presidentCookie,unrelatedCookie])assert.equal((await request(denied,`/api/health-safety/incidents/${receipt.id}`)).status,404,'TITLE_OR_UNRELATED_PRINCIPAL_MUST_NOT_READ_CLINICAL_CONTENT')
    })
    await step('discoverable-metadata-follow-through',async()=>{
     if(profile.bound){assert.equal(receipt.followup,undefined,'BOUND_INTAKE_MUST_NOT_FAKE_UNBOUND_FOLLOW_THROUGH');return}
     const operatorPage=await open(profile,presidentCookie)
     try{
      await operatorPage.page.goto(`${origin}/${profile.locale}/dashboard/profile`,{waitUntil:'domcontentloaded'})
      const entry=operatorPage.page.locator(`a[href="/${profile.locale}/dashboard/settings/health-safety-intake"]`)
      await entry.waitFor({state:'visible'});await entry.click()
      const card=operatorPage.page.getByRole('article').filter({has:operatorPage.page.getByRole('heading',{name:incidentNumber,exact:true})})
      await card.getByRole('button',{name:french?'Prendre la responsabilité opérationnelle':'Take operational ownership',exact:true}).click()
      await card.getByRole('button',{name:french?'Accuser réception':'Acknowledge receipt',exact:true}).click()
      await card.getByText(french?'Réception confirmée':'Receipt acknowledged',{exact:true}).waitFor({state:'visible'})
      const followupId=record(receipt.followup).id
      const metadata=await request(presidentCookie,'/api/health-safety/intake-followups');assert.equal(metadata.status,200,'ACTUAL_METADATA_QUEUE_REQUIRED')
      const projection=envelopeData(metadata.body)
      assert.equal(projection.scope,'operational_receipt_metadata_only','METADATA_SCOPE_REQUIRED');assert.equal(projection.contentAccess,false,'QUEUE_MUST_NOT_GRANT_CONTENT');assert.equal(projection.clinicalResolution,false,'QUEUE_MUST_NOT_CLAIM_CLINICAL_RESOLUTION');assert.ok(Array.isArray(projection.data),'METADATA_ROWS_REQUIRED')
      for(const value of projection.data){const item=record(value);assert.ok(Object.keys(item).every(key=>['id','organizationId','incidentId','incidentNumber','authorityState','ownerUserId','claimedAt','acknowledgedBy','acknowledgedAt','protocolVersion','version','createdAt','updatedAt'].includes(key)),'QUEUE_MUST_NOT_EXPOSE_REPORT_CONTENT')}
      assert.equal(projection.data.filter(value=>record(value).id===followupId).length,1,'ACTUAL_RECEIPT_MUST_BE_DISCOVERABLE')
      const stored=await input.seed.query('SELECT owner_user_id,acknowledged_by,authority_state,version FROM public.ue_hs_intake_followups WHERE id=$1',[followupId])
      assert.equal(stored.rowCount,1,'ACTUAL_FOLLOW_THROUGH_REQUIRED');assert.equal(stored.rows[0].owner_user_id,fixture.people.president.id,'ACTUAL_OPERATIONAL_OWNER_REQUIRED');assert.equal(stored.rows[0].acknowledged_by,fixture.people.president.id,'ACTUAL_ACKNOWLEDGMENT_REQUIRED');assert.equal(stored.rows[0].authority_state,'authority_pending','ACKNOWLEDGMENT_MUST_NOT_CLAIM_CLINICAL_AUTHORITY');assert.equal(stored.rows[0].version,3,'ACTUAL_TWO_TRANSITIONS_REQUIRED')
      assert.equal((await request(presidentCookie,`/api/health-safety/incidents/${receipt.id}`)).status,404,'QUEUE_OWNER_MUST_NOT_GAIN_CLINICAL_READ')
     }finally{await close(operatorPage.context)}
    })
    row.status='PASS';await close(context)
   }catch(error){active.status='FAIL';active.failureKind=browserFailureKind(error);active.failureCode=browserFailureCode(error);row.status='FAIL';break}
  }
 }catch(error){result.setup='FAIL';result.setupFailureKind=browserFailureKind(error);result.setupFailureCode=browserFailureCode(error)}
 finally{
  for(const context of contexts)try{await context.close();contexts.delete(context)}catch{result.cleanup.errors.push('CONTEXT_CLOSE_FAILED')}
  result.cleanup.contextsClosed=contexts.size===0
  try{await browser?.close();result.cleanup.browserClosed=Boolean(browser)}catch{result.cleanup.errors.push('BROWSER_CLOSE_FAILED')}
  if(browserTemp)try{rmSync(browserTemp,{recursive:true,force:true})}catch{result.cleanup.errors.push('OWNED_BROWSER_TEMP_REMOVE_FAILED')}
 }
 result.status=healthSafetyServedPassed(result)?'PASS':'FAIL';return result
}
