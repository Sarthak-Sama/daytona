import type { AgentStep, BugReport, FixVerification } from '../types';
import type { LlmRuntime, Message, ToolCall } from './llm';
import { parseObject, validateReport } from './report';
import { DEFAULT_REPLAY, STATE_PROBE, checkDiff, checkInvariants, parseHttp, parseJson, replayCommand, type AppFacts, type DiscountRule, type Replay } from './verify';
const reportProperties={title:{type:'string'},observedError:{type:'string'},reproSteps:{type:'array',items:{type:'string'}},rootCause:{type:'string'},evidence:{type:'array',items:{type:'object',properties:{step:{type:'integer'},excerpt:{type:'string'}},required:['step','excerpt']}},suggestedFix:{type:'string'},confidence:{type:'number',minimum:0,maximum:1},uncertainty:{type:'string'}};
const tools=[{type:'function',function:{name:'run_shell',description:'Run a shell command in your private shop copy.',parameters:{type:'object',properties:{command:{type:'string'}},required:['command']}}},{type:'function',function:{name:'submit_report',description:'Finish with a report supported by real command output.',parameters:{type:'object',properties:reportProperties,required:Object.keys(reportProperties)}}}];
export type LoopOptions={llm:LlmRuntime;messages:Message[];steps:AgentStep[];exec:(command:string)=>Promise<{exitCode:number;output:string}>;changed:()=>void;redact?:(s:string)=>string;protocol?:'tools'|'json';totalMs?:number;turnMs?:number;
 /** Receives the protocol actually in use at the end (servers that ignore tools switch to json). */
 protocolUsed?:{value?:'tools'|'json'}};
const truncate=(s:string)=>s.length>4000?`${s.slice(0,1950)}\n… truncated …\n${s.slice(-2000)}`:s;
export async function runLoop(options:LoopOptions):Promise<BugReport>{
 const {llm,messages,steps,changed}=options;const deadline=Date.now()+(options.totalMs??240_000);let invalidReports=0;
 const clean=options.redact||((s:string)=>s);let protocol=llm.stub?'tools':options.protocol||'tools';
 const add=(step:Omit<AgentStep,'n'>)=>{const value={...step,n:steps.length+1};steps.push(value);changed();return value;};
 async function call(enabled:boolean){
  const remaining=deadline-Date.now();if(remaining<=0)throw new Error('Investigation reached its four-minute limit.');
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  const timeout=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error('Model turn timed out.'));},Math.min(options.turnMs??90_000,remaining));});
  try{return await Promise.race([llm.client.chat.completions.create({model:llm.model,messages,...(enabled&&protocol==='tools'?{tools,tool_choice:'auto'}:{})},{signal:controller.signal}),timeout]);}finally{if(timer)clearTimeout(timer);}
 }
 function accept(value:unknown):BugReport|undefined{
  const checked=validateReport(value,steps);if(!checked.errors.length&&checked.report)return checked.report;
  invalidReports++;const error=checked.errors.join(' ');
  add({kind:'thought',text:`Report validation rejected: ${clean(error)}`});
  if(invalidReports<2){messages.push({role:'user',content:`Report rejected: ${error} Correct the report. Every evidence excerpt must quote an actual command output.`});return;}
  if(checked.report)return {...checked.report,uncertainty:`${checked.report.uncertainty} Invalid evidence items were dropped after validation.`};
  return {title:'Investigation incomplete',observedError:'A valid report could not be produced.',reproSteps:[],rootCause:llm.stub?'stub run: no model was used':'Not confirmed.',evidence:[],suggestedFix:'Review the command transcript.',confidence:0,uncertainty:'The model returned an invalid report twice; no unsupported evidence is shown.'};
 }
 async function command(value:unknown,tool?:ToolCall){
  const command=typeof value==='object'&&value&&'command'in value&&typeof value.command==='string'?value.command:'';
  if(!command||command.length>8000){messages.push({role:tool?'tool':'user',...(tool?{tool_call_id:tool.id}:{}),content:'Invalid command: provide a nonempty command up to 8000 characters.'});return;}
  const remaining=deadline-Date.now();
  if(remaining<=0)throw new Error('Investigation reached its four-minute limit.');
  const start=Date.now();let result:{exitCode:number;output:string};let timer:ReturnType<typeof setTimeout>|undefined;
  try{result=await Promise.race([options.exec(command),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('Command budget expired.')),Math.min(20_000,remaining));})]);}catch{result={exitCode:1,output:'Command execution failed or timed out.'};}finally{if(timer)clearTimeout(timer);}
  const step=add({kind:'command',command:clean(command),exitCode:result.exitCode,output:truncate(clean(result.output)),ms:Date.now()-start});
  messages.push({role:tool?'tool':'user',...(tool?{tool_call_id:tool.id}:{}),content:JSON.stringify({n:step.n,command:step.command,exitCode:step.exitCode,output:step.output})});
 }
 for(let turn=0;turn<8;turn++){
  if(turn===5||turn===7)messages.push({role:'user',content:'You are almost out of turns. Call submit_report now with what the commands above already prove.'});
  const response=await call(true);const message=response.choices[0]?.message;if(!message)throw new Error('Model returned no message.');
  if(protocol==='tools'&&message.tool_calls?.length){
   messages.push(message);
   for(const tool of message.tool_calls){let args:unknown;try{args=JSON.parse(tool.function.arguments);}catch{messages.push({role:'tool',tool_call_id:tool.id,content:'Invalid tool JSON. Retry.'});continue;}
    if(tool.function.name==='run_shell')await command(args,tool);
    else if(tool.function.name==='submit_report'){
     messages.push({role:'tool',tool_call_id:tool.id,content:'Report received for evidence validation.'});const report=accept(args);if(report){add({kind:'report',text:'Report completed with validated evidence.'});if(options.protocolUsed)options.protocolUsed.value='tools';return report;}
    }else messages.push({role:'tool',tool_call_id:tool.id,content:'Unknown tool. Use run_shell or submit_report.'});
   }
  }else{
   const text=String(message.content||'');messages.push({role:'assistant',content:text});
   try{const action=parseObject(text) as {action?:string;command?:string;report?:unknown};if(action.action==='run_shell')await command(action);else if(action.action==='report'){const report=accept(action.report);if(report){if(options.protocolUsed)options.protocolUsed.value='json';return report;}}else throw new Error('Unknown action');}
   catch{messages.push({role:'user',content:'That was not valid JSON. Send one JSON object: {"action":"run_shell","command":"..."} or {"action":"report","report":{...}}.'});}
   // Servers that ignore tools can continue using the documented JSON fallback.
   if(protocol==='tools'){protocol='json';messages.push({role:'system',content:'Reply with exactly one JSON object: {"action":"run_shell","command":"..."} or {"action":"report","report":{...}}. No tools parameter is available.'});}
  }
 }
 add({kind:'thought',text:'Turn limit reached; requesting a forced final report.'});
 messages.push({role:'user',content:'No turns remain. Return only a BugReport JSON object from the commands already gathered. Do not run more commands. Use fields title, observedError, reproSteps, rootCause, evidence [{step,excerpt}], suggestedFix, confidence, uncertainty.'});
 for(let attempt=0;attempt<2;attempt++){const response=await call(false);let value:unknown;try{value=parseObject(String(response.choices[0]?.message.content||''));}catch{value=null;}const report=accept(value);if(report){add({kind:'report',text:'Forced final report completed.'});if(options.protocolUsed)options.protocolUsed.value=protocol as 'tools'|'json';return report;}}
 throw new Error('No valid final report was produced.');
}


// ---------------------------------------------------------------------------
// Patch & Prove: after the report, the model applies a minimal fix in its own copy.
// Liveshot (not the model) then audits the diff, restarts the copy's server with state intact,
// replays the request that failed in the recording and checks the result's invariants.
export const RESTART_PSEUDO_COMMAND='liveshot restart-app';
export function fixPrompt(o:{replay?:Replay;facts?:AppFacts}={}):string{
 const replay=o.replay||DEFAULT_REPLAY;const request=`${replay.method} ${replay.path.split('?')[0]}`;
 const guarded=[...(o.facts?.symbols||[]),...(o.facts?.refs||[])];
 return `Your report is saved. Now PATCH & PROVE in this disposable copy.
Fix the UNDERLYING DEFECT from your root cause and CONTRACT.md, not its symptom. The check
that fails (${request}) is correct: it caught wrong state. Bugs like this live where state
is derived or stored: a value computed once (for example when an earlier action happened) and
reused after its inputs changed, or a total built from a stale field. Make the app compute the
right value from the current state, at the place where that value is derived.
FORBIDDEN, and automatically rejected: weakening, bypassing, removing or loosening any
validation or assertion (validation functions, the values they compare, throw statements,
error responses, status codes), or editing the checking side so it accepts the buggy value.${guarded.length?`
Protected in this app (do not edit lines that use them): ${guarded.join(', ')}.`:''}
Budget: at most 6 shell commands and about 40 seconds, so chain steps with ';'.
- Edit only the app's own source (server.js, server/, src/). Never touch node_modules, data/,
  logs/ or dist/. Prefer one precise edit: perl -0pi -e 's/old/new/' FILE, or a short
  node -e script; avoid sed -i (GNU and BSD differ). Then check it: node --check FILE and
  show the changed lines with grep -n.
- Do NOT restart or kill the server, do NOT call the app's APIs and do NOT change the cart,
  coupon or debug state: the tester's state must stay intact for the proof.
- As soon as the edit is in place, call finish_fix. Liveshot then audits the diff, restarts
  this copy's server with its saved state, replays ${request} and checks that the result is
  internally consistent (e.g. total = subtotal − discount, discount follows the app's own rule).
- If you cannot fix it safely, call finish_fix with applied=false and say why.`;
}
/** @deprecated kept for callers that print the prompt; equals fixPrompt() with defaults. */
export const FIX_PROMPT=fixPrompt();
const fixTools=[tools[0],{type:'function',function:{name:'finish_fix',description:'Finish the fix phase. Liveshot audits the diff, restarts the server and replays the failing request to verify.',parameters:{type:'object',properties:{applied:{type:'boolean'},summary:{type:'string',description:'One sentence: what you changed and why.'}},required:['applied','summary']}}}];
export type FixPhaseOptions={llm:LlmRuntime;messages:Message[];steps:AgentStep[];exec:(command:string,timeoutSec?:number)=>Promise<{exitCode:number;output:string}>;changed:()=>void;redact?:(s:string)=>string;protocol?:'tools'|'json';
 /** Unified diff of the copy's source vs the pristine snapshot ('' when unchanged). */
 diff:()=>Promise<string>;
 /** Restart the app server keeping state.json; resolves false when this machine cannot restart. */
 restart:()=>Promise<boolean>;
 /** The request to replay (from the recording); defaults to POST /api/checkout '{}'. */
 replay?:Replay;
 /** Validation symbols/functions and the coupon rule, discovered from the pristine source. */
 facts?:AppFacts;
 /** Restore these files from the pristine snapshot (used once when the guard rejects a patch). */
 revert?:(files:string[])=>Promise<void>;
 /** Restore data/state.json to the pristine captured state before verifying the patch. */
 restoreState?:()=>Promise<void>;
 modelMs?:number;maxCommands?:number};
const DIFF_LIMIT=12_000;
const forbiddenProcess=/\b(pkill|killall|kill\s+-?\w|reboot|shutdown)\b|\bnode\s+server\.js|\bnpm\s+(run\s+)?(start|dev)\b|\brm\s+-[a-z]*r/;
const forbiddenApi=/\/api\/(checkout|debug\/reset|cart|coupon)/;
const forbidden={test:(c:string)=>forbiddenProcess.test(c)||(/\b(curl|wget|fetch)\b/.test(c)&&forbiddenApi.test(c))};
function closeToolCalls(messages:Message[]){
 const answered=new Set(messages.filter(m=>m.role==='tool').map(m=>m.tool_call_id));
 const last=[...messages].reverse().find(m=>m.role==='assistant'&&m.tool_calls?.length);
 for(const call of last?.tool_calls||[])if(!answered.has(call.id))messages.push({role:'tool',tool_call_id:call.id,content:'Skipped: the report was already accepted.'});
}
export function healthCommand(){return `for i in $(seq 1 30); do curl -fs -o /dev/null localhost:\${PORT:-3000}/health && echo healthy && exit 0; sleep 0.5; done; echo 'server did not become healthy'; tail -n 20 /tmp/shop.log 2>/dev/null; exit 1`;}
const STATE_BACKUP='data/state.json.liveshot-precheck',LOG_BACKUP='logs/app.log.liveshot-precheck';
export const BACKUP_COMMAND=`cp data/state.json ${STATE_BACKUP} && { cp logs/app.log ${LOG_BACKUP} 2>/dev/null; echo backed-up; }`;
export const RESTORE_COMMAND=`cp ${STATE_BACKUP} data/state.json && { [ -f ${LOG_BACKUP} ] && cp ${LOG_BACKUP} logs/app.log; rm -f ${STATE_BACKUP} ${LOG_BACKUP}; echo restored; }`;
export const VERIFY_COMMAND=replayCommand(DEFAULT_REPLAY);
/**
 * Interpret the replayed request. Verified needs ALL of: a 2xx status, and (when given the state
 * around it) totals that are internally consistent and follow the app's own pricing rules.
 */
export function judgeReplay(output:string,o:{replay?:Replay;pre?:string;post?:string;rule?:DiscountRule}={}):{ok:boolean;summary:string}{
 const replay=o.replay||DEFAULT_REPLAY;const label=`${replay.method} ${replay.path.split('?')[0]}`;
 const {status,body,error}=parseHttp(output);
 if(!status)return {ok:false,summary:'The verification request did not return an HTTP status (server unreachable after restart).'};
 if(status<200||status>=300)return {ok:false,summary:`${label} still returned ${status}${error?.message?`: ${error.message}`:''}${error?.ref?` (${error.ref})`:''} after the patch.`};
 return checkInvariants({replay,status,response:body,pre:o.pre?parseJson(o.pre):undefined,post:o.post?parseJson(o.post):undefined,rule:o.rule});
}
/** Back-compat: checkout-only, status plus whatever invariants the response alone supports. */
export function judgeCheckout(output:string){return judgeReplay(output);}
export async function runFixPhase(options:FixPhaseOptions):Promise<FixVerification>{
 const {llm,messages,steps,changed,facts}=options;const clean=options.redact||((s:string)=>s);const replay=options.replay||DEFAULT_REPLAY;
 let deadline=Date.now()+(options.modelMs??45_000);let maxCommands=options.maxCommands??6;let protocol=options.protocol||'tools';
 const add=(step:Omit<AgentStep,'n'>)=>{const value={...step,n:steps.length+1};steps.push(value);changed();return value;};
 const run=async(command:string,timeoutSec=15)=>{const start=Date.now();let result:{exitCode:number;output:string};try{result=await options.exec(command,timeoutSec);}catch{result={exitCode:1,output:'Command execution failed or timed out.'};}
  const step=add({kind:'command',command:clean(command),exitCode:result.exitCode,output:truncate(clean(result.output)),ms:Date.now()-start});return {step,raw:result.output};};
 const readDiff=async()=>{let diff='';try{diff=await options.diff();}catch{diff='';}if(diff.length>DIFF_LIMIT)diff=`${diff.slice(0,DIFF_LIMIT)}\n… diff truncated …\n`;return clean(diff);};
 let commands=0,summary='',declined=false,retried=false,rejected:{diff:string;reason:string}|undefined;
 add({kind:'thought',text:'Patch & Prove: applying a minimal fix in this private copy.'});
 closeToolCalls(messages);
 messages.push({role:'user',content:fixPrompt({replay,facts})+(protocol==='json'?'\nReply with one JSON object: {"action":"run_shell","command":"..."} or {"action":"finish_fix","applied":true,"summary":"..."}.':'')});
 /** The guard runs as soon as the model says it is done, so a bypass can be undone once and fixed properly. */
 async function finished(applied:unknown,text:unknown):Promise<string>{
  summary=String(text||'').slice(0,400)||'Fix applied.';
  if(applied===false){declined=true;return 'Fix phase finished.';}
  if(retried||!options.revert)return 'Fix phase finished.';
  const current=await readDiff();const verdict=checkDiff(current,facts);if(verdict.ok)return 'Fix phase finished.';
  retried=true;summary='';rejected={diff:current,reason:verdict.reason};
  try{await options.revert(verdict.files);}catch{/* the final guard still rejects it */}
  add({kind:'thought',text:clean(`${verdict.reason} Restored ${verdict.files.join(', ')||'the changed files'} to the original and gave the model one more try.`)});
  deadline=Math.max(deadline,Date.now()+35_000);maxCommands=commands+4;
  return `${verdict.reason}\nLiveshot restored ${verdict.files.join(', ')||'those files'} to the original. Fix the defect where the wrong value is derived or stored instead (re-read your root cause), then call finish_fix. Leave every validation untouched.`;
 }
 async function shell(value:unknown,tool?:ToolCall){
  const reply=(content:string)=>messages.push({role:tool?'tool':'user',...(tool?{tool_call_id:tool.id}:{}),content});
  const command=typeof value==='object'&&value&&'command'in value&&typeof value.command==='string'?value.command.trim():'';
  if(!command||command.length>8000)return reply('Invalid command.');
  if(commands>=maxCommands)return reply('Command budget used up. Call finish_fix now.');
  if(command===RESTART_PSEUDO_COMMAND){commands++;const start=Date.now();let ok=false;try{ok=await options.restart();}catch{ok=false;}
   const step=add({kind:'command',command:RESTART_PSEUDO_COMMAND,exitCode:ok?0:1,output:ok?'App server restarted with saved state.':'Restart is not available here.',ms:Date.now()-start});return reply(JSON.stringify({n:step.n,command:step.command,exitCode:step.exitCode,output:step.output}));}
  if(forbidden.test(command))return reply('Refused: do not restart the server, kill processes, delete trees or call the cart/checkout/debug APIs. Edit the source, then call finish_fix.');
  commands++;const {step}=await run(command);
  reply(JSON.stringify({n:step.n,command:step.command,exitCode:step.exitCode,output:step.output}));
 }
 try{
  for(let turn=0;turn<14&&!summary&&!declined;turn++){
   const remaining=deadline-Date.now();if(remaining<=2000)break;
   if(commands>=maxCommands-1)messages.push({role:'user',content:'Budget almost used. Call finish_fix now.'});
   const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
   const response=await Promise.race([llm.client.chat.completions.create({model:llm.model,messages,...(protocol==='tools'?{tools:fixTools,tool_choice:'auto'}:{})},{signal:controller.signal}),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error('Fix turn timed out.'));},Math.min(30_000,remaining));})]).finally(()=>{if(timer)clearTimeout(timer);});
   const message=response.choices[0]?.message;if(!message)break;
   if(protocol==='tools'&&message.tool_calls?.length){
    messages.push(message);
    for(const tool of message.tool_calls){let args:Record<string,unknown>;try{args=JSON.parse(tool.function.arguments);}catch{messages.push({role:'tool',tool_call_id:tool.id,content:'Invalid tool JSON.'});continue;}
     if(summary||declined){messages.push({role:'tool',tool_call_id:tool.id,content:'Ignored: fix phase finished.'});continue;}
     if(tool.function.name==='run_shell')await shell(args,tool);
     else if(tool.function.name==='finish_fix')messages.push({role:'tool',tool_call_id:tool.id,content:await finished(args.applied,args.summary)});
     else messages.push({role:'tool',tool_call_id:tool.id,content:'Unknown tool. Use run_shell or finish_fix.'});
    }
   }else{
    const text=String(message.content||'');messages.push({role:'assistant',content:text});
    try{const action=parseObject(text) as {action?:string;command?:string;applied?:boolean;summary?:string};
     if(action.action==='run_shell')await shell(action);
     else if(action.action==='finish_fix'){const reply=await finished(action.applied,action.summary);if(!summary&&!declined)messages.push({role:'user',content:reply});}
     else throw new Error('Unknown action');}
    catch{messages.push({role:'user',content:'Send one JSON object: {"action":"run_shell","command":"..."} or {"action":"finish_fix","applied":true,"summary":"..."}.'});}
    if(protocol==='tools')protocol='json';
   }
  }
 }catch(error){add({kind:'thought',text:`Fix phase model turn stopped: ${clean(error instanceof Error?error.message:'unknown error')}`});}
 if(summary)add({kind:'thought',text:clean(`${declined?'Fix declined':'Fix applied'}: ${summary}`)});
 // Whatever the model said, the diff audit, the replayed request and the invariants decide the verdict.
 const diff=await readDiff();
 if(!diff.trim()){
  if(rejected)return {status:'failed',diff:rejected.diff,checkSummary:`${rejected.reason} It was rolled back and no genuine fix followed.`};
  return {status:'skipped',diff:'',checkSummary:declined?`No patch applied: ${summary}`:'No source change was made in the copy, so there was nothing to verify.'};
 }
 const guard=checkDiff(diff,facts);
 if(!guard.ok){add({kind:'thought',text:clean(guard.reason)});return {status:'failed',diff,checkSummary:clean(guard.reason)};}
 // Undo any cart/state mutations made during diagnosis so verification and the live AI-Fixed copy
 // start from the exact state the tester captured.
 if(options.restoreState)await options.restoreState();
 let restarted=false;const start=Date.now();
 try{restarted=await options.restart();}catch(error){add({kind:'command',command:RESTART_PSEUDO_COMMAND,exitCode:1,output:clean(`Restart failed: ${error instanceof Error?error.message:'unknown error'}`),ms:Date.now()-start});return {status:'failed',diff,checkSummary:'The patched app server could not be restarted.'};}
 if(!restarted){add({kind:'thought',text:'This machine cannot restart its app server; the patch was not verified.'});return {status:'skipped',diff,checkSummary:'Patch applied, but this machine type cannot restart the app server, so it was not verified live.'};}
 add({kind:'command',command:RESTART_PSEUDO_COMMAND,exitCode:0,output:'App server restarted with the saved state (data/state.json).',ms:Date.now()-start});
 const health=await run(healthCommand(),25);
 if(health.step.exitCode!==0)return {status:'failed',diff,checkSummary:'The patched server did not come back healthy after restart (likely a syntax or runtime error in the patch).'};
 // The replay may complete a real order; back up the tester's state so the fixed copy can be handed
 // back with the original (buggy) cart and the patched code, ready for a human to click Pay.
 const backup=await run(BACKUP_COMMAND,10);
 const pre=await run(STATE_PROBE,10);
 const check=await run(replayCommand(replay),15);
 const post=await run(STATE_PROBE,10);
 const verdict=judgeReplay(check.raw||'',{replay,pre:pre.raw,post:post.raw,rule:facts?.discountRule});
 add({kind:'thought',text:clean(verdict.ok?`Fix verified: ${verdict.summary}`:`Fix not verified: ${verdict.summary}`)});
 let note='';
 if(backup.step.exitCode!==0)note=' Note: the pre-check state could not be backed up, so the copy keeps the post-check state.';
 else{
  try{const restored=await run(RESTORE_COMMAND,10);if(restored.step.exitCode!==0)throw new Error('restore failed');
   const again=Date.now();if(!await options.restart())throw new Error('restart unavailable');
   add({kind:'command',command:RESTART_PSEUDO_COMMAND,exitCode:0,output:'Restored the tester\'s cart state and restarted the patched server.',ms:Date.now()-again});
   if((await run(healthCommand(),25)).step.exitCode!==0)throw new Error('not healthy');}
  catch{note=' Note: restoring the original cart state after the check did not complete.';}
 }
 return {status:verdict.ok?'verified':'failed',diff,checkSummary:clean(verdict.summary+note)};
}
