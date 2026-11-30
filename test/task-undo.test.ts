import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store/index.ts';
import { taskPrompt } from '../src/agent/tasks.ts';
import { taskUndoPlan, undoTask, undoOffer, forkClaudeSession } from '../src/agent/task-undo.ts';
import { taskTimeline, TASK_ROUTES } from '../src/channels/app/tasks.ts';
import { rememberSecret } from '../src/security/redact.ts';
import { AgentSessionManager } from '../src/agent/session.ts';
import type { StartClaudeOptions } from '../src/agent/herdr.ts';

function fixture(t: import('node:test').TestContext, first = false) {
 const home = mkdtempSync(join(tmpdir(), 'heya-undo-')), previous = process.env.HEYA_HOME;
 process.env.HEYA_HOME = home;
 const store = new Store(join(home,'heya.db'));
 t.after(() => { store.close(); rmSync(home,{recursive:true,force:true}); if (previous === undefined) delete process.env.HEYA_HOME; else process.env.HEYA_HOME = previous; });
 const task = store.createAgentTask({title:'Undo fixture',cwd:home,kind:'claude',model:null,effort:null,outlet:'app'}, id => taskPrompt(id,'initial'), 100);
 const logical = `task:${task.id}`;
 const session = store.createAgentSession({logical,kind:'claude',agentName:'undo-fixture',cwd:home,tokenHash:'a'.repeat(64)},101);
 const original = `${logical}:1`;
 store.prepare("UPDATE agent_requests SET status='answered',originalText='initial',sessionRow=?,promptId='first' WHERE requestId=?").run(session.id,original);
 let request = original;
 if (!first) {
  request = 'app:undo-owner';
  store.enqueueAgentRequest({requestId:request,logical,destination:'app',replyTo:logical,content:'edit this sentence',originalText:'edit this sentence',provenance:{kind:'owner'}},200);
  store.prepare("UPDATE agent_requests SET status='sent',sessionRow=?,promptId='last' WHERE requestId=?").run(session.id,request);
 }
 const before = '11111111-1111-1111-1111-111111111111', user = '22222222-2222-2222-2222-222222222222';
 const entries: object[] = first ? [] : [{type:'assistant',uuid:before,message:{content:[{type:'text',text:'previous reply'}]}}];
 entries.push({type:'user',uuid:user,parentUuid:first ? null : before,promptId:first?'first':'last',message:{content:'owner words'}});
 const path = join(home,'transcript.jsonl');
 const write = () => writeFileSync(path, entries.map(e=>JSON.stringify(e)).join('\n')+'\n');
 write();store.updateAgentSessionIds(session.id,{sessionId:'source-session'});store.setAgentTranscript(session.id,path);store.setAgentSessionStatus(session.id,'active',201);
 let closes = 0;
 const sessions = {end: async () => { closes++; store.setAgentSessionStatus(session.id,'ended',300); }};
 return {store,task,session,logical,request,before,entries,write,path,sessions,closes:()=>closes};
}

async function startTask(f: ReturnType<typeof fixture>) {
 const starts: StartClaudeOptions[] = [];
 const manager = new AgentSessionManager({
  home: f.task.cwd, store: f.store, repoRoot: f.task.cwd, approvalTtlMs: 1000,
  config: {kind:'claude',herdrSession:'heya',runtime:'hc',hcBin:'/fake/hc',guard:{rules:[]},rotate:{contextRatio:0.6,windowTokens:200_000,idleHours:6},transcripts:{keepDays:365,maxMiB:1024}},
  userSettingsPath: join(f.task.cwd,'absent-settings.json'),
  task: () => f.task, context: () => ({handoff:'task system context'}),
  now: () => 400, log: () => {}, ingest: () => {}, notice: () => {},
  herdr: {
   createWorkspace: async () => ({paneId:'pane',workspaceId:'workspace',terminalId:'terminal'}),
   paneTerminal: async () => undefined, closeWorkspace: async () => {},
   getAgent: async () => undefined, readAgent: async () => '',
   startClaude: async options => { starts.push(options); return {status:'ready',agent:{agent_status:'idle'}}; },
  },
 });
 assert.equal((await manager.ensure(f.logical)).state,'starting');
 assert.equal(starts.length,1);
 const row=f.store.currentAgentSession(f.logical)!;
 assert.match(readFileSync(join(f.task.cwd,'agent','context',`${row.tokenHash}.md`),'utf8'),/task system context/);
 const settings=JSON.parse(readFileSync(starts[0].settingsPath,'utf8'));
 assert.ok(settings.hooks.SessionStart);
 return starts[0];
}

test('undo closes running Claude before fork, retains audit, hides turn and persists fork across reopen', async t => {
 const f=fixture(t), plan=taskUndoPlan(f.store,f.task.id);
 assert.equal(TASK_ROUTES.get('POST undo'),'task-undo');
 assert.equal(plan.supported,true);assert.equal(plan.at,'22222222-2222-2222-2222-222222222222');
 const result=await undoTask(f.store,f.sessions,f.task.id,f.request,plan.revision!,false,()=>300);
 assert.deepEqual(result,{status:'idle',text:'edit this sentence',attachments:[]});assert.equal(f.closes(),1);
 const next=f.store.currentAgentSession(f.logical)!;
 assert.notEqual(next.id,f.session.id);assert.match(next.sessionId!,/^[0-9a-f-]{36}$/);
 assert.equal(readFileSync(next.transcriptPath!,'utf8'),JSON.stringify(f.entries[0])+'\n');
 assert.equal(readFileSync(f.path,'utf8'),f.entries.map(e=>JSON.stringify(e)).join('\n')+'\n');
 assert.equal(f.store.agentRequest(f.request)?.originalText,'edit this sentence');
 assert.equal(f.store.taskTimelineRequests(f.task.id,-1).some(r=>r.requestId===f.request),false);
 assert.equal(f.store.taskTimelineRequests(f.task.id,-1,true).some(r=>r.requestId===f.request),true);
 assert.equal(taskTimeline(f.store,f.task.id,true).some(e=>e.text==='edit this sentence'),false);
 assert.equal(f.store.reportAgentTask('late-stop',[f.request],f.task.id,'late reply'),false);
 assert.equal(f.store.agentSessionByTokenHash('a'.repeat(64)),undefined);
 assert.equal((await startTask(f)).resumeSessionId,next.sessionId);

});

test('tool confirmation is required, stale revisions refuse, arguments never reach the offer',async t=>{
 const f=fixture(t), secret='fake-undo-secret-12000000';rememberSecret(secret);
 f.entries.push({type:'assistant',message:{content:[{type:'tool_use',name:'Bash',input:{command:`git push ${secret}`}}]}});f.write();
 const plan=undoOffer(f.store,f.task.id);assert.deepEqual(plan.tools,['Bash']);assert.equal(JSON.stringify(plan).includes(secret),false);
 assert.equal((await undoTask(f.store,f.sessions,f.task.id,f.request,plan.revision!,false,()=>300)).error,'undo-state');assert.equal(f.closes(),0);
 f.entries.push({type:'assistant',message:{content:[{type:'tool_use',name:'SendMessage',input:{}}]}});f.write();
 assert.equal((await undoTask(f.store,f.sessions,f.task.id,f.request,plan.revision!,true,()=>300)).error,'undo-state');assert.equal(f.closes(),0);
 const fresh=undoOffer(f.store,f.task.id);
 assert.equal((await undoTask(f.store,f.sessions,f.task.id,f.request,fresh.revision!,true,()=>300)).status,'idle');
});

for (const metadata of [false,true]) test(`first prompt starts fresh without a fork or resume (metadata=${metadata})`,async t=>{
 const f=fixture(t,true);
 if (metadata) { f.entries.unshift({type:'file-history-snapshot',snapshot:{}});f.write(); }
 const source=readFileSync(f.path,'utf8'), files=readdirSync(f.task.cwd),p=taskUndoPlan(f.store,f.task.id);
 assert.equal(p.supported,true);assert.equal(p.at,'22222222-2222-2222-2222-222222222222');
 assert.deepEqual(await undoTask(f.store,f.sessions,f.task.id,f.request,p.revision!,false,()=>300),{status:'idle',text:'initial',attachments:[]});
 const next=f.store.currentAgentSession(f.logical)!;
 assert.notEqual(next.id,f.session.id);assert.equal(next.sessionId,null);assert.equal(next.transcriptPath,null);
 assert.deepEqual(readdirSync(f.task.cwd),files);
 assert.equal(readFileSync(f.path,'utf8'),source);
 assert.equal(f.store.taskTimelineRequests(f.task.id,-1).some(r=>r.requestId===f.request),false);
 assert.equal(f.store.taskTimelineRequests(f.task.id,-1,true).some(r=>r.requestId===f.request),true);
 const start=await startTask(f);
 assert.equal(Object.hasOwn(start,'resumeSessionId'),false);
 assert.equal(readFileSync(f.path,'utf8'),source);
 assert.deepEqual(readdirSync(f.task.cwd).filter(name=>name.endsWith('.jsonl')),['transcript.jsonl']);
});

test('unsupported or queued tasks cannot rewind',t=>{
 const g=fixture(t);g.store.prepare("UPDATE agent_sessions SET kind='codex' WHERE id=?").run(g.session.id);
 assert.equal(taskUndoPlan(g.store,g.task.id).supported,false);
 g.store.prepare("UPDATE agent_sessions SET kind='claude' WHERE id=?").run(g.session.id);
 g.store.enqueueAgentRequest({requestId:'app:queued',logical:g.logical,destination:'app',replyTo:g.logical,content:'queued',provenance:{kind:'owner'}},250);
 assert.equal(taskUndoPlan(g.store,g.task.id).supported,false);
});

test('a repeated tool call changes revision and a missing owner prompt refuses rewind', async t => {
 const f=fixture(t);
 f.entries.push({type:'assistant',message:{content:[{type:'tool_use',id:'one',name:'Bash',input:{command:'git push'}}]}});f.write();
 const first=undoOffer(f.store,f.task.id);
 f.entries.push({type:'assistant',message:{content:[{type:'tool_use',id:'two',name:'Bash',input:{command:'git push'}}]}});f.write();
 const second=undoOffer(f.store,f.task.id);
 assert.notEqual(first.revision,second.revision);
 assert.equal((await undoTask(f.store,f.sessions,f.task.id,f.request,first.revision!,true,()=>300)).error,'undo-state');
 const user=f.entries[1] as {message:{content:unknown}};user.message.content=[{type:'text',text:'tool result'}];f.write();
 assert.equal(undoOffer(f.store,f.task.id).supported,false);
});


test('fork truncates at the last matching string user prompt, rewrites only sessionId and leaves source intact', t => {
 const f=fixture(t);
 const kept = ' { "sessionId" : "old", "type":"user", "promptId":"last", "message":{"content":"earlier", "sessionId":"nested"} }\r\n'
   + '{"type":"user","promptId":"last","sessionId":"old","message":{"content":[{"type":"text","text":"tool result"}]}}\n'
   + '{"type":"assistant","sessionId":"old","message":{"content":"first reply"}}\n';
 const dropped = JSON.stringify({type:'user',promptId:'last',sessionId:'old',message:{content:'owner words'}})+'\n'
   + '{"type":"assistant","sessionId":"old","message":{"content":"forgotten"}}\n';
 writeFileSync(f.path,kept+dropped);
 const fork=forkClaudeSession(f.path,'last');
 assert.ok(fork);
 assert.equal(fork.path,join(f.store.agentTask(f.task.id)!.cwd,`${fork.sessionId}.jsonl`));
 assert.equal(readFileSync(fork.path,'utf8'),kept.replaceAll('"old"',JSON.stringify(fork.sessionId)));
 assert.equal(readFileSync(f.path,'utf8'),kept+dropped);
 const files=readdirSync(f.store.agentTask(f.task.id)!.cwd);
 assert.equal(files.some(name=>name.endsWith('.tmp')),false);
 assert.throws(()=>forkClaudeSession(f.path,'absent'),/owner prompt missing/);
 assert.deepEqual(readdirSync(f.store.agentTask(f.task.id)!.cwd),files);
 assert.equal(readFileSync(f.path,'utf8'),kept+dropped);
});

for (const multiline of [false, true]) for (const originalText of [null, 'edit this sentence']) test(`step refills owner words and keeps earlier steps (multiline=${multiline}, originalText=${originalText})`, async t => {
 const f = fixture(t);
 f.store.prepare('UPDATE agent_requests SET originalText=?,content=? WHERE requestId=?').run(originalText, originalText === null ? 'edit this sentence' : 'wrapped owner message', f.request);
 const assistant = (id: string, at: number, tool: string, isSidechain = false) => ({type:'assistant',uuid:`${id}-${at}`,timestamp:new Date(at).toISOString(),isSidechain,message:{id,content:[{type:'tool_use',id:`call-${at}`,name:tool,input:{}}]}});
 f.entries.push(assistant('earlier',210,'Read'));
 f.entries.push({type:'user',timestamp:new Date(220).toISOString(),message:{content:[{type:'tool_result',tool_use_id:'call-210',content:'kept'}]}});
 const kept = f.entries.length;
 f.entries.push(assistant('last',250,'Bash'));
 if (multiline) f.entries.push(assistant('last',260,'Write'));
 f.entries.push({type:'user',timestamp:new Date(270).toISOString(),message:{content:[{type:'tool_result',content:'removed'}]}});
 f.entries.push(assistant('child',280,'ChildTool',true));f.write();
 const source = readFileSync(f.path,'utf8'), p=taskUndoPlan(f.store,f.task.id,'step');
 assert.equal(p.cut,kept);assert.equal(p.firstAt,250);
 assert.deepEqual(p.tools,multiline ? ['Bash','Write'] : ['Bash']);
 f.store.prepare("INSERT INTO conversation_events (id,key,outlet,kind,text,data,createdAt) VALUES (1001,'undo-kept','app','out','earlier notice',?,240)").run(JSON.stringify({type:'order-approval-reuse',task:f.task.id}));
 f.store.prepare("INSERT INTO conversation_events (id,key,outlet,kind,text,data,createdAt) VALUES (1002,'undo-hidden','app','out','last notice',?,260)").run(JSON.stringify({type:'order-approval-reuse',task:f.task.id}));
 assert.deepEqual(await undoTask(f.store,f.sessions,f.task.id,f.request,p.revision!,true,()=>300,'step'),{status:'idle',text:'edit this sentence',attachments:[]});
 const next=f.store.currentAgentSession(f.logical)!;
 assert.equal(readFileSync(next.transcriptPath!,'utf8'),f.entries.slice(0,kept).map(e=>JSON.stringify(e)).join('\n')+'\n');
 assert.equal(readFileSync(f.path,'utf8'),source);
 const timeline=taskTimeline(f.store,f.task.id,true);
 if (originalText !== null) assert.ok(timeline.some(e=>e.text==='edit this sentence'));
 assert.ok(f.store.taskTimelineRequests(f.task.id,-1).some(r=>r.requestId===f.request));
 assert.ok(timeline.some(e=>e.text==='earlier notice'));
 assert.equal(timeline.some(e=>e.text==='last notice'),false);
 assert.equal(f.store.prepare("SELECT 1 FROM conversation_events WHERE id=1002").get() !== undefined,true);
 const again=taskUndoPlan(f.store,f.task.id,'step');
 assert.equal(again.wholeTurn,true);
 assert.deepEqual(await undoTask(f.store,f.sessions,f.task.id,f.request,again.revision!,true,()=>400,'step'),{status:'idle',text:'edit this sentence',attachments:[]});
});

test('first assistant step equals undo turn, including all rows with its message.id',async t=>{
 const f=fixture(t,true);
 f.entries.push({type:'assistant',message:{id:'one',content:'thinking'}});
 f.entries.push({type:'assistant',message:{id:'one',content:'answer'}});
 f.entries.push({type:'assistant',isSidechain:true,message:{id:'child',content:'child'}});f.write();
 const p=taskUndoPlan(f.store,f.task.id,'step');assert.equal(p.wholeTurn,true);
 assert.deepEqual(await undoTask(f.store,f.sessions,f.task.id,f.request,p.revision!,false,()=>300,'step'),{status:'idle',text:'initial',attachments:[]});
 assert.equal(f.store.currentAgentSession(f.logical)!.transcriptPath,null);
});

test('step requires a timestamp for partial visibility and refuses a changed step while closing', async t => {
 const f=fixture(t);
 f.entries.push({type:'assistant',message:{id:'earlier',content:'kept'}});
 f.entries.push({type:'assistant',message:{id:'last',content:'removed'}});f.write();
 assert.equal(taskUndoPlan(f.store,f.task.id,'step').supported,false);
 Object.assign(f.entries.at(-1)!,{timestamp:new Date(250).toISOString()});f.write();
 const p=taskUndoPlan(f.store,f.task.id,'step');assert.equal(p.supported,true);
 const sessions={end:async()=>{await f.sessions.end();f.entries.push({type:'assistant',timestamp:new Date(260).toISOString(),message:{id:'new',content:'new reply'}});f.write();}};
 assert.equal((await undoTask(f.store,sessions,f.task.id,f.request,p.revision!,true,()=>300,'step')).error,'undo-state');
 assert.equal(f.store.currentAgentSession(f.logical)!.id,f.session.id);
 assert.equal(readdirSync(f.task.cwd).filter(n=>n.endsWith('.jsonl')).length,1);
});

// Two offline stores, synchronous peer routes and the real Claude undo implementation.
for (const mode of ['step', 'turn'] as const) test(`remote ${mode}: live offers, revision refusal, visibility and late report suppression`, async t => {
 const f = fixture(t), { ComputerUndo, remoteReportHidden, applyUndoEnvelope } = await import('../src/computers/task-undo.ts');
 const { handoffTables } = await import('../src/computers/handoff-tables.ts');
 const origin = new Store(join(f.task.cwd, 'origin.db'));t.after(()=>origin.close());
 handoffTables(origin);handoffTables(f.store);
 const task = origin.createAgentTask({title:'remote',cwd:f.task.cwd,kind:'claude',model:null,effort:null,outlet:'app'},()=> 'initial',100);
 origin.prepare("UPDATE agent_tasks SET machine='peer:host' WHERE id=?").run(task.id);
 origin.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(`task:${task.id}`);
 origin.prepare("INSERT INTO computer_away(task,peer,epoch,at) VALUES (?,'host',7,100)").run(task.id);
 origin.enqueueAgentRequest({requestId:'origin-owner',logical:`task:${task.id}`,destination:'app',replyTo:`task:${task.id}`,content:'edit this sentence',originalText:'edit this sentence',provenance:{kind:'owner'}},200);
 origin.prepare("UPDATE agent_requests SET status='answered' WHERE requestId='origin-owner'").run();
 f.store.prepare("INSERT INTO computer_hosted(task,origin,originTask,epoch,at) VALUES (?,'origin',?,7,100)").run(f.task.id,task.id);
 f.entries.push({type:'assistant',timestamp:new Date(220).toISOString(),message:{id:'earlier',content:'kept'}});
 f.entries.push({type:'assistant',timestamp:new Date(250).toISOString(),message:{id:'last',content:[{type:'tool_use',name:'Bash',id:'tool',input:{}}]}});f.write();
 const host = new ComputerUndo(f.store,async()=>{throw Error('unused');},(id,b)=>undoTask(f.store,f.sessions,id,b.request,b.revision,b.confirmed,()=>300,b.mode),()=>300);
 const calls: string[] = [];
 const remote = new ComputerUndo(origin,async(peer,path,body)=>{assert.equal(peer,'host');calls.push(path);return host.handle('origin',body,path.endsWith('/undo'));},async()=>{throw Error('unused');},()=>310);
 f.store.prepare('INSERT INTO computer_undo_refs VALUES (?,?,?)').run(f.task.id,f.request,'origin-owner');
 const offers = await remote.offers(task.id);assert.equal(offers[mode].supported,true);assert.deepEqual(offers[mode].tools,['Bash']);
 const input={request:offers[mode].request!,revision:'stale',confirmed:true,mode};
 assert.equal((await remote.execute(task.id,input)).error,'undo-state');assert.equal(f.closes(),0);
 origin.reportAgentTask('old-remote-report',[],task.id,'removed report','answered',270);
 assert.equal(remoteReportHidden(origin,task.id,'old-remote-report',270),false);
 const attach=(store: Store,id: string,usedBy: string,kind: string|null)=>store.prepare("INSERT INTO app_attachments(id,direction,deviceId,path,mime,size,sha256,createdAt,usedBy,usedAt,name,kind) VALUES (?,'in','d','/none','image/png',3,'x',1,?,1,?,?)").run(id,usedBy,kind?'a.txt':null,kind);
 attach(origin,'origin-image','origin-owner',null);attach(origin,'origin-file','origin-owner','file');attach(f.store,'host-copy',f.request,null);
 const undone=await remote.execute(task.id,{...input,revision:offers[mode].revision!});
 // The App gets back what it uploaded here, never the other computer's copies; a step leaves the message and its images.
 assert.deepEqual(undone,mode==='turn'?{status:'idle',text:'edit this sentence',attachments:['origin-image'],files:[{id:'origin-file',name:'a.txt',size:3}]}:{status:'idle',text:'edit this sentence',attachments:[]});
 assert.equal(origin.requestAttachmentIds('origin-owner').length,mode==='turn'?0:2);
 assert.equal(f.closes(),1);assert.equal(taskTimeline(origin,task.id,true).some(e=>e.text==='removed report'),false);
 assert.equal(origin.taskTimelineRequests(task.id,-1).some(r=>r.requestId==='origin-owner'),mode==='step');
 assert.equal(remoteReportHidden(origin,task.id,'late-remote-report',280),true);
 assert.equal(remoteReportHidden(origin,task.id,'future-report',400),false);
 const { due } = await import('../src/computers/outbox.ts');
 const durable = due(f.store.db,'origin').find(e=>e.kind==='undo')!;assert.ok(durable);
 applyUndoEnvelope(origin,durable,320);
 assert.equal(taskTimeline(origin,task.id,true).some(e=>e.text==='removed report'),false);
 assert.deepEqual(calls,['/api/computer/undo-offer','/api/computer/undo','/api/computer/undo']);
 assert.equal((await host.handle('stranger',{task:task.id,epoch:7})).status,409);
 assert.equal((await host.handle('origin',{task:task.id,epoch:6})).status,409);
});

test('remote offers bound connection establishment and return an unavailable reason on timeout or offline',async t=>{
 const f=fixture(t),{ComputerUndo}=await import('../src/computers/task-undo.ts'),{handoffTables}=await import('../src/computers/handoff-tables.ts');
 handoffTables(f.store);
 f.store.prepare("UPDATE agent_tasks SET machine='peer:host' WHERE id=?").run(f.task.id);
 f.store.prepare("INSERT INTO computer_away(task,peer,epoch,at) VALUES (?,'host',0,100)").run(f.task.id);
 const remote=new ComputerUndo(f.store,()=>new Promise(()=>{}),async()=>({status:'idle'}),()=>300);
 const start=Date.now(), offer=await remote.offers(f.task.id);
 assert.equal(offer.supported,false);assert.equal('reason' in offer && offer.reason,'undo-timeout');assert.ok(Date.now()-start<4000);
 const offline=new ComputerUndo(f.store,async()=>{throw Error('offline');},async()=>({status:'idle'}),()=>300);
 assert.equal((await offline.offers(f.task.id)).step.reason,'remote-unreachable');
 const old=new ComputerUndo(f.store,async()=>({status:404,body:{}}),async()=>({status:'idle'}),()=>300);
 assert.equal((await old.offers(f.task.id)).reason,'undo-unavailable');
 f.store.enqueueAgentRequest({requestId:'remote-queued',logical:f.logical,destination:'app',replyTo:f.logical,content:'queued'},260);
 assert.equal(offline.cachedOffers(f.task.id,()=>{}).reason,'running-queued');
});

test('remote offer cache expires after 30 seconds and never crosses a task epoch', async t => {
 const f = fixture(t), { ComputerUndo } = await import('../src/computers/task-undo.ts');
 const { handoffTables } = await import('../src/computers/handoff-tables.ts');
 handoffTables(f.store);
 f.store.prepare("UPDATE agent_tasks SET machine='peer:host' WHERE id=?").run(f.task.id);
 f.store.prepare("UPDATE agent_requests SET status='answered' WHERE logical=?").run(f.logical);
 f.store.prepare("INSERT INTO computer_away(task,peer,epoch,at) VALUES (?,'host',0,100)").run(f.task.id);
 let now = 300, notifications = 0, calls = 0;
 const offer = { supported:true, request:'owner', revision:'revision', tools:[] };
 const replies: ((reply: {status:number;body:unknown}) => void)[] = [];
 const remote = new ComputerUndo(f.store, () => { calls++; return new Promise(resolve => replies.push(resolve)); }, async () => ({status:'idle'}), () => now);
 const read = () => remote.cachedOffers(f.task.id, () => { notifications++; });
 const finish = async () => { replies.shift()!({status:200,body:{...offer,step:offer,turn:offer}}); await new Promise<void>(resolve => setImmediate(resolve)); };
 assert.equal(read().reason, 'undo-checking'); assert.equal(read().reason, 'undo-checking'); assert.equal(calls, 1);
 now += 2000; await finish(); assert.equal(notifications, 1);
 now += 30_000; assert.equal(read().supported, true, 'age starts at query completion');
 now++; assert.equal(read().reason, 'undo-checking'); assert.equal(calls, 2);
 await finish(); assert.equal(notifications, 2); assert.equal(read().supported, true);
 f.store.prepare('UPDATE computer_away SET epoch=1 WHERE task=?').run(f.task.id);
 await finish(); assert.equal(notifications, 2, 'discard a response from an old epoch');
 assert.equal(read().reason, 'undo-checking'); await finish();
 assert.equal(notifications, 3);
});

for (const mode of ['turn','step'] as const) test(`automatic wakeups continue owner turn: ${mode}`, async t => {
 const f=fixture(t);
 f.entries.push({type:'assistant',timestamp:new Date(210).toISOString(),message:{id:'owner-answer',content:[{type:'tool_use',name:'Read',input:{}}]}});
 for (let n=0;n<2;n++) {
  f.store.enqueueAgentRequest({requestId:`wake-request-${n}`,logical:f.logical,destination:'app',replyTo:f.logical,content:'automatic wakeup',provenance:{kind:'later',id:n+1}},220+n*20);
  f.store.prepare("UPDATE agent_requests SET status='answered',promptId=? WHERE requestId=?").run(`wake-${n}`,`wake-request-${n}`);
  f.entries.push({type:'user',promptId:`wake-${n}`,timestamp:new Date(220+n*20).toISOString(),message:{content:'<task-notification>finished</task-notification>'}});
  f.entries.push({type:'assistant',timestamp:new Date(230+n*20).toISOString(),message:{id:`wake-answer-${n}`,content:[{type:'tool_use',name:n?'Bash':'Write',input:{}}]}});
 }
 f.write();
 const p=taskUndoPlan(f.store,f.task.id,mode);
 assert.equal(p.supported,true);
 assert.equal(p.cut,mode==='turn'?1:6);
 assert.equal(p.autoWakeups,mode==='turn'?2:1);
 assert.deepEqual(p.tools,mode==='turn'?['Bash','Read','Write']:['Bash']);
 assert.equal(undoOffer(f.store,f.task.id,mode).autoWakeups,p.autoWakeups);
 assert.deepEqual(await undoTask(f.store,f.sessions,f.task.id,f.request,p.revision!,true,()=>300,mode),{status:'idle',text:'edit this sentence',attachments:[]});
 assert.equal(readFileSync(f.store.currentAgentSession(f.logical)!.transcriptPath!,'utf8'),f.entries.slice(0,p.cut).map(e=>JSON.stringify(e)).join('\n')+'\n');
 if(mode==='turn') {
  assert.equal(f.store.taskTimelineRequests(f.task.id,-1).some(r=>r.requestId.startsWith('wake-request-')),false);
  assert.equal(f.store.taskTimelineRequests(f.task.id,-1,true).filter(r=>r.requestId.startsWith('wake-request-')).length,2);
  const cut=f.store.prepare('SELECT firstAt,lastAt FROM task_undo_cuts WHERE task=?').get(f.task.id)!;
  assert.equal(cut.firstAt,200);assert.equal(cut.lastAt,300);
 }
});

test('a newer owner message takes precedence over prior automatic wakeups', t => {
 const f=fixture(t);
 f.entries.push({type:'user',promptId:'wake',message:{content:'<task-notification>finished</task-notification>'}});
 f.entries.push({type:'assistant',message:{id:'wake-answer',content:[{type:'tool_use',name:'OldTool',input:{}}]}});
 const request='app:new-owner';
 f.store.enqueueAgentRequest({requestId:request,logical:f.logical,destination:'app',replyTo:f.logical,content:'new words',provenance:{kind:'owner'}},260);
 f.store.prepare("UPDATE agent_requests SET status='sent',promptId='new-owner',sessionRow=? WHERE requestId=?").run(f.session.id,request);
 f.entries.push({type:'user',promptId:'new-owner',message:{content:'new words'}});
 f.entries.push({type:'assistant',message:{id:'new-answer',content:'answer'}});f.write();
 const p=taskUndoPlan(f.store,f.task.id);
 assert.equal(p.request,request);assert.equal(p.cut,4);assert.equal(p.autoWakeups,0);assert.deepEqual(p.tools,[]);
});

const unavailableCases: [string, (f:ReturnType<typeof fixture>)=>void, ('step'|'turn')?][] = [
 ['task-missing',f=>{ f.task.id=99999; }],
 ['remote-unreachable',f=>{ f.store.prepare("UPDATE agent_tasks SET machine='other' WHERE id=?").run(f.task.id); }],
 ['task-inactive',f=>{ f.store.setAgentTaskStatus(f.task.id,'stopped',250); }],
 ['session-missing',f=>{ f.store.setAgentSessionStatus(f.session.id,'ended',250); }],
 ['not-claude',f=>{ f.store.prepare("UPDATE agent_sessions SET kind='codex' WHERE id=?").run(f.session.id); }],
 ['session-changing',f=>{ f.store.prepare("UPDATE agent_sessions SET pendingAction='restart' WHERE id=?").run(f.session.id); }],
 ['session-id-missing',f=>{ f.store.prepare('UPDATE agent_sessions SET sessionId=NULL WHERE id=?').run(f.session.id); }],
 ['running-queued',f=>{ f.store.enqueueAgentRequest({requestId:'queued',logical:f.logical,destination:'app',replyTo:f.logical,content:'queued'},250); }],
 ['no-owner-message',f=>{ f.store.prepare(`UPDATE agent_requests SET provenance='{"kind":"handoff"}',originalText=NULL,origin='heya' WHERE logical=?`).run(f.logical); }],
 ['owner-prompt-missing',f=>{ f.store.prepare('UPDATE agent_requests SET promptId=NULL WHERE requestId=?').run(f.request); }],
 ['transcript-missing',f=>{ rmSync(f.path); }],
 ['merged-requests',f=>{ f.store.prepare("UPDATE agent_requests SET batchId='merged' WHERE logical=?").run(f.logical); }],
 ['owner-not-in-transcript',f=>{ f.entries.splice(1,1);f.write(); }],
 ['no-assistant-step',()=>{},'step'],
 ['step-time-missing',f=>{ f.entries.push({type:'assistant',message:{id:'one',content:'one'}},{type:'assistant',message:{id:'two',content:'two'}});f.write(); },'step'],
];
for (const [reason,change,mode] of unavailableCases) test(`undo unavailable reason: ${reason}`,t=>{
 const f=fixture(t);change(f);
 const offer=undoOffer(f.store,f.task.id,mode);
 assert.equal(offer.supported,false);assert.equal(offer.reason,reason);
});

test('wakeups require confirmation even without tools, change revisions, and exclude metadata or sidechains',async t=>{
 const f=fixture(t);
 const before=undoOffer(f.store,f.task.id);
 f.entries.push({type:'user',promptId:'meta',isMeta:true,message:{content:'metadata'}},
  {type:'user',promptId:'child',isSidechain:true,message:{content:'child input'}},
  {type:'user',promptId:'wake',message:{content:'scheduled wakeup'}});f.write();
 const offer=undoOffer(f.store,f.task.id);
 assert.equal(offer.autoWakeups,1);assert.notEqual(offer.revision,before.revision);
 assert.equal((await undoTask(f.store,f.sessions,f.task.id,f.request,offer.revision!,false,()=>300)).error,'undo-state');
 assert.equal(f.closes(),0);
 assert.equal((await undoTask(f.store,f.sessions,f.task.id,f.request,offer.revision!,true,()=>300)).text,'edit this sentence');
});

test('undoing a whole turn gives the owner message images and files back and frees them; a step keeps them', async t => {
 for (const mode of ['turn','step'] as const) {
  const f=fixture(t);
  f.entries.push({type:'assistant',timestamp:new Date(250).toISOString(),message:{id:'reply',content:'reply'}});
  f.entries.push({type:'assistant',timestamp:new Date(260).toISOString(),message:{id:'more',content:'more'}});f.write();
  const attach=(id: string,kind: string|null)=>f.store.prepare("INSERT INTO app_attachments(id,direction,deviceId,path,mime,size,sha256,createdAt,usedBy,usedAt,name,kind) VALUES (?,'in','d','/none','image/png',5,'x',1,?,2,?,?)").run(id,f.request,kind?'notes.pdf':null,kind);
  attach('img-1',null);attach('doc-1','file');
  const p=taskUndoPlan(f.store,f.task.id,mode);assert.equal(p.wholeTurn,mode==='turn');
  const result=await undoTask(f.store,f.sessions,f.task.id,f.request,p.revision!,false,()=>300,mode);
  if (mode==='turn') {
   assert.deepEqual(result,{status:'idle',text:'edit this sentence',attachments:['img-1'],files:[{id:'doc-1',name:'notes.pdf',size:5}]});
   assert.deepEqual(f.store.requestAttachmentIds(f.request),[]);
   assert.equal(f.store.prepare('SELECT usedAt FROM app_attachments WHERE id=?').get('img-1')!.usedAt,300);
  } else {
   assert.deepEqual(result,{status:'idle',text:'edit this sentence',attachments:[]});
   assert.deepEqual(f.store.requestAttachmentIds(f.request),['img-1','doc-1']);
  }
 }
});

test('an undone turn days old keeps its images a day from the undo, survives cleanup, and goes to the device it went back to', async t => {
 const { handAttachmentsTo } = await import('../src/store/task-undo.ts');
 const f=fixture(t), day=86_400_000, path=join(f.task.cwd,'kept.png');
 writeFileSync(path,'png');
 // Sent from the iPhone long before the undo at 300 (the fixture's clock); usedAt 2 is the send.
 f.store.prepare("INSERT INTO app_attachments(id,direction,deviceId,path,mime,size,sha256,createdAt,usedBy,usedAt,name,kind) VALUES ('old-img','in','iphone',?,'image/png',3,'x',1,?,2,NULL,NULL)").run(path,f.request);
 const p=taskUndoPlan(f.store,f.task.id);
 const result=await undoTask(f.store,f.sessions,f.task.id,f.request,p.revision!,false,()=>300);
 assert.deepEqual(result.attachments,['old-img']);
 assert.equal(f.store.prepare('SELECT usedAt FROM app_attachments WHERE id=?').get('old-img')!.usedAt,300);
 f.store.cleanup(300+day-1,'1970-01-02');
 assert.ok(f.store.appAttachment('old-img'),'cleanup counts the day from the undo, not the upload');
 handAttachmentsTo(f.store,'mac',result);
 assert.equal(f.store.checkAppAttachments(['old-img'],'mac','app:resend',300+day-1).length,1);
 assert.throws(()=>f.store.checkAppAttachments(['old-img'],'iphone','app:resend',300+day-1));
 assert.throws(()=>f.store.checkAppAttachments(['old-img'],'mac','app:resend',300+day+1));
 // A used attachment is never handed over.
 f.store.prepare("UPDATE app_attachments SET usedBy='other' WHERE id='old-img'").run();
 handAttachmentsTo(f.store,'iphone',result);
 assert.equal(f.store.appAttachment('old-img')!.deviceId,'mac');
 f.store.prepare("UPDATE app_attachments SET usedBy=NULL WHERE id='old-img'").run();
 f.store.cleanup(300+day+1,'1970-01-02');
 assert.equal(f.store.appAttachment('old-img'),undefined);
});
