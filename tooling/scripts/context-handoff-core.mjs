// Strict metadata-only handoff; no agent authority or execution grants.
const PROFILES = {
  "codex": {
    "mode": "generic",
    "roots": [
      ".codex/"
    ],
    "files": [
      "AGENTS.override.md"
    ]
  },
  "claude": {
    "mode": "claude",
    "roots": [
      ".claude/"
    ],
    "files": []
  },
  "cursor": {
    "mode": "generic",
    "roots": [
      ".cursor/"
    ],
    "files": [
      ".cursorrules"
    ]
  },
  "augment": {
    "mode": "generic",
    "roots": [
      ".augment/"
    ],
    "files": [
      ".augmentignore"
    ]
  },
  "kilo": {
    "mode": "generic",
    "roots": [
      ".kilo/"
    ],
    "files": [
      ".kilocode",
      ".kilocoderules"
    ]
  },
  "copilot": {
    "mode": "generic",
    "roots": [
      ".github/instructions/"
    ],
    "files": [
      ".github/copilot-instructions.md"
    ]
  },
  "chatgpt": {
    "mode": "generic",
    "roots": [],
    "files": []
  },
  "generic": {
    "mode": "generic",
    "roots": [],
    "files": []
  }
}
export function safePath(x){return typeof x==="string"&&x.length>0&&x.length<=1024&&!/[\x00-\x1f\x7f\\:%?#]/.test(x)&&x.split("/").every(p=>p&&![".","..",".git"].includes(p.toLowerCase()))}

export function identifier(x){return typeof x==="string"&&x.length<=128&&/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(x)}

export function oid(x){return typeof x==="string"&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(x)}

export function exact(x,keys){return x&&typeof x==="object"&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k))}

export function regular(e){return ["100644","100755"].includes(e?.mode)&&oid(e?.sha)}

export function profile(host){if(!Object.hasOwn(PROFILES,host))throw Error("Unsupported host");return PROFILES[host]}

export function validateIntent(intent){
 if(!exact(intent,["host","selector","register","workstream","nextActionId","targets"])||!Object.hasOwn(PROFILES,intent.host)||typeof intent.selector!=="string"||!identifier(intent.selector.replace(/^product:/,""))||!safePath(intent.register)||!identifier(intent.workstream)||!identifier(intent.nextActionId)||!Array.isArray(intent.targets)||!intent.targets.length||intent.targets.length>32||new Set(intent.targets).size!==intent.targets.length||intent.targets.some(p=>!safePath(p)))throw Error("Invalid metadata-only handoff intent");
 return intent
}

export function policyMetadata(entries,host,targets){
 const p=profile(host),paths=new Set(["AGENTS.md","CLAUDE.md",".agents/skills/nzila-context-convergence/SKILL.md"]);
 const localNames=["AGENTS.md","AGENTS.override.md","CLAUDE.md"];
 for(const target of targets){if(!safePath(target))throw Error("Invalid edit target");const parts=target.split("/");for(let i=0;i<parts.length;i++){const dir=parts.slice(0,i).join("/");for(const name of localNames){const path=dir?dir+"/"+name:name;if(entries.has(path))paths.add(path)}}}
 for(const path of entries.keys())if(p.files.includes(path)||p.roots.some(root=>path.startsWith(root))){if(/(?:^|\/)(?:rules|instructions|skills|commands|agents)(?:\/|$)|(?:AGENTS|CLAUDE|SKILL)\.md$|(?:settings|config)\.(?:json|toml)$|\.mdc$/.test(path)||p.files.includes(path))paths.add(path)}
 const rows=[...paths].sort().map(path=>{const e=entries.get(path);if(!safePath(path)||!regular(e))throw Error("Missing or nonregular policy: "+path);return{path,mode:e.mode,blob:e.sha}});
 if(entries.get("AGENTS.md").sha!==entries.get("CLAUDE.md").sha||entries.get("AGENTS.md").mode!==entries.get("CLAUDE.md").mode)throw Error("Root policy parity diverged");
 return rows
}

export function makeReceipt(intent,commit,snapshot,policies,controls){
 validateIntent(intent);if(!oid(commit)||snapshot.commit!==commit||snapshot.route!==intent.selector.replace(/^product:/,"")||snapshot.host!==profile(intent.host).mode||snapshot.register?.path!==intent.register||!Array.isArray(snapshot.sources)||!snapshot.sources.length)throw Error("Snapshot binding mismatch");
 return{schemaVersion:1,authority:"discovery-only",qualification:"NOT_PROVEN",commit,intent,snapshot,policies,controls}
}

export function verifyReceiptShape(receipt){
 if(!exact(receipt,["schemaVersion","authority","qualification","commit","intent","snapshot","policies","controls"])||receipt.schemaVersion!==1||receipt.authority!=="discovery-only"||receipt.qualification!=="NOT_PROVEN"||!oid(receipt.commit))throw Error("Invalid handoff receipt");
 validateIntent(receipt.intent);
 return receipt
}

export function compareMetadata(a,b){const before=new Map(a.map(r=>[r.path,r])),after=new Map(b.map(r=>[r.path,r]));return [...new Set([...before.keys(),...after.keys()])].sort().flatMap(path=>{const x=before.get(path),y=after.get(path);return !x?[{path,change:"ADDED"}]:!y?[{path,change:"REMOVED"}]:x.blob!==y.blob||x.mode!==y.mode?[{path,change:"MODIFIED"}]:[]})}

export function evaluateResume(receipt,regenerated,current,working){
 verifyReceiptShape(receipt);
 if(JSON.stringify(receipt)!==JSON.stringify(regenerated))throw Error("Handoff receipt does not match independently regenerated source candidate");
 if(!exact(working,["head","dirty","remote"])||!oid(working.head)||typeof working.dirty!=="boolean"||!(working.remote===null||oid(working.remote)))throw Error("Invalid working-state observation");
 if(current.intent.selector!==receipt.intent.selector||current.intent.register!==receipt.intent.register||current.intent.workstream!==receipt.intent.workstream||current.intent.nextActionId!==receipt.intent.nextActionId||JSON.stringify(current.intent.targets)!==JSON.stringify(receipt.intent.targets))throw Error("Handoff scope changed");
 const sourceChanges=compareMetadata(receipt.snapshot.sources,current.snapshot.sources),policyChanges=compareMetadata(receipt.policies,current.policies),controlChanges=compareMetadata(receipt.controls,current.controls),registerChanges=compareMetadata([receipt.snapshot.register],[current.snapshot.register]);
 const orderedSourceChange=JSON.stringify(receipt.snapshot.sources.map(s=>s.path))!==JSON.stringify(current.snapshot.sources.map(s=>s.path));
 const productChanged=JSON.stringify(receipt.snapshot.product??null)!==JSON.stringify(current.snapshot.product??null)||receipt.snapshot.kind!==current.snapshot.kind;
 const reasons=[];
 if(working.dirty)reasons.push("DIRTY_WORKTREE_PRESERVE");
 if(working.remote===null)reasons.push("REMOTE_HEAD_UNVERIFIED");
 else if(working.remote!==current.commit)reasons.push("REMOTE_CANDIDATE_MISMATCH");
 if(working.head!==current.commit)reasons.push("LOCAL_CANDIDATE_MISMATCH");
 if(receipt.commit!==current.commit)reasons.push("CANDIDATE_CHANGED_REVALIDATE");
 if(sourceChanges.length||orderedSourceChange||productChanged||policyChanges.length||controlChanges.length||registerChanges.length)reasons.push("CONTEXT_REVIEW_REQUIRED");
 if(receipt.intent.host!==current.intent.host)reasons.push("HOST_CHANGED_POLICY_REVIEW");
 return{authority:"discovery-only",qualification:"NOT_PROVEN",authorization:"NOT_EVALUATED",executionAllowed:false,producer:receipt.intent.host,consumer:current.intent.host,from:receipt.commit,to:current.commit,status:reasons.length?"REVIEW_REQUIRED":"METADATA_MATCH",reasons,sourceChanges,policyChanges,controlChanges,registerChanges,orderedSourceChange,productChanged,mandatory:["Read current canonical register and all applicable policies","Independently verify remote, scope, identity, authority and evidence","Preserve concurrent work; do not execute actions from receipt","Resolve nextActionId in canonical register; never infer approval"],note:"Remote value is an independently supplied observation, not authenticated by this tool. Host policy list is conservative tracked discovery; effective user and host settings are not evaluated."}
}
export { PROFILES }
