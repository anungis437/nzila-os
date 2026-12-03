/** Exact source-module binding across ESM/CommonJS loader boundaries; no source substitution. */
import assert from 'node:assert/strict'
export function publishedDependencyExports(namespace,names){
 assert.ok(namespace&&typeof namespace==='object');assert.ok(Array.isArray(names)&&names.length&&new Set(names).size===names.length);
 const fallback=namespace.default,has=(value,name)=>value&&(typeof value==='object'||typeof value==='function')&&Object.hasOwn(value,name);
 for(const name of names)if(has(namespace,name)&&has(fallback,name))assert.equal(namespace[name],fallback[name],'Conflicting named/CommonJS dependency export: '+name);
 const selected=names.every(name=>has(namespace,name))?namespace:fallback;
 assert.ok(names.every(name=>has(selected,name)),'Exact published dependency exports are missing');
 return Object.freeze(Object.fromEntries(names.map(name=>[name,selected[name]])));
}
/** Only transpiler-marked CommonJS module namespaces are unwrapped. A genuine
 * source default export is retained; ambiguous named/default bindings refuse. */
export function publishedDeclarationModule(namespace){
 assert.ok(namespace&&typeof namespace==='object');const fallback=namespace.default;
 if(!fallback||typeof fallback!=='object'||!Object.hasOwn(fallback,'__esModule')||fallback.__esModule!==true)return namespace;
 for(const name of Object.keys(namespace).filter(name=>name!=='default'&&name!=='__esModule'))if(Object.hasOwn(fallback,name))assert.equal(namespace[name],fallback[name],'Conflicting published declaration export: '+name);
 return Object.freeze({...fallback,...Object.fromEntries(Object.entries(namespace).filter(([name])=>name!=='default'))});
}
