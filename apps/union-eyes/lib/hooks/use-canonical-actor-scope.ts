'use client'
import {useCallback,useEffect,useRef} from 'react'
import {useAuth} from '@nzila/platform-auth/entra/client'
import {useOrganization,useOrganizationId} from './use-organization'
import {canonicalHandoffActorId} from '@/lib/representation-workflows/client/handoff-archive'

/** Provider subject is an invalidation epoch only. Canonical identity comes from current tenant memberships. */
export function useCanonicalActorScope(organizationId?:string|null){
 const {userId:providerSubject}=useAuth(),liveOrganizationId=useOrganizationId(),{userMemberships}=useOrganization()
 const target=organizationId===undefined?liveOrganizationId:organizationId
 const actorId=providerSubject&&target&&target===liveOrganizationId?canonicalHandoffActorId(userMemberships,target):null
 return {actorId,organizationId:target,key:JSON.stringify([target,providerSubject??null,actorId])}
}

/** A keyed workspace owns this transport; its old continuations cannot start another request after unmount. */
export function useWorkspaceFetch(){
 const lifetime=useRef(new AbortController())
 useEffect(()=>{if(lifetime.current.signal.aborted)lifetime.current=new AbortController();return()=>lifetime.current.abort()},[])
 const request=useCallback(async(url:string,init:RequestInit={})=>{
  lifetime.current.signal.throwIfAborted()
  const signal=init.signal?AbortSignal.any([init.signal,lifetime.current.signal]):lifetime.current.signal
  signal.throwIfAborted()
  const response=await fetch(url,{...init,signal})
  signal.throwIfAborted()
  return response
 },[])
 const assertCurrent=useCallback(()=>lifetime.current.signal.throwIfAborted(),[])
 return {request,assertCurrent}
}
