import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { fixture } from './agents-fixture.ts';
import { cutoverAgents } from '../src/agents/cutover.ts';
import { readConfig } from '../src/config/index.ts';
import { bindActiveConfig } from '../src/agents/compat.ts';
import { activePage, writeActiveTeam } from '../src/agents/active-page.ts';
import { initializeTeam } from '../src/team/service.ts';
import { currentRoster } from '../src/team/context.ts';
import { defaultPolicy } from '../src/team/policy.ts';
import { pickTeam } from '../src/team/pick.ts';
import { transportName } from '../src/agents/aiw-table.ts';
import { readTeam } from '../src/agents/team.ts';
import { pickKey } from '../src/agents/catalog.ts';
function setup(t:any) {
 const f=fixture(t);
 f.config.seats={custom:{adapter:'codex',label:'Custom',model:'model',private:true,cost:'paid',canMain:true,canLead:true},other:{adapter:'codex',label:'Other',model:'other',private:true,cost:'paid',canMain:true,canLead:true}};
 f.config.agent!.seat='custom';f.config.agent!.fallbackSeat='other';
 f.aiw.seats=Object.fromEntries(['custom','other'].map(name=>[name,{kind:'cli',adapter:'codex',bin:'/example/custom',model:name==='custom'?'model':'other',argv_rw:['write'],argv_ro:['read']}]));
 writeFileSync(f.inputs.configPath,JSON.stringify(f.config));
 return {...f,activate(){cutoverAgents(f.store,f.inputs,{version:1,capabilities:['tool-templates-v1'],tools:{}});const c=readConfig(f.home);bindActiveConfig(f.store,c);initializeTeam(f.store,c,1);return c;}};
}
test('current main choice survives cutover',t=>{const f=setup(t);f.store.createAgentSession({logical:'main',kind:'codex',seat:'other',model:'other',cwd:f.home,agentName:'x',tokenHash:'a'.repeat(64)},1);const c=f.activate();assert.equal(c.agent!.model,'other');});
// the configured failure fallback becomes main's first backup, the seat it named.
test('configured failure fallback survives cutover',t=>{const f=setup(t),c=f.activate();const t2=readTeam(f.store,c.agents!);assert.equal(t2.mainBackups.length,1);assert.equal(c.seats![pickKey(t2.mainBackups[0]!)]!.model,'other');assert.equal(c.agent!.fallbackSeat,undefined);});
test('unchanged active page does not bump revision',t=>{const f=setup(t),c=f.activate(),p=activePage(f.store,c);assert.equal(writeActiveTeam(f.store,c,{rev:p.rev,main:p.team.main,lanes:p.team.hand}).rev,p.rev);});
test('readonly transport cannot become write when picked',t=>{const f=setup(t),c=f.activate(),p=activePage(f.store,c).team.main,ro=transportName(p,'ro');const r=pickTeam({kind:null,policy:defaultPolicy(),roster:currentRoster(f.store),named:{write:ro},dispatchOff:false});assert.notEqual(r.allow.write,transportName(p,'rw'));});
test('credential used only in a rule cannot be deleted',async t=>{const f=fixture(t);const {starterConfig}=await import('../src/setup/init.ts');const {initializeAgentChoices}=await import('../src/agents/initialize.ts');const {addAccount,removeAccount}=await import('../src/setup/account.ts');const raw=starterConfig({agent:'codex',home:f.home});writeFileSync(f.inputs.configPath,JSON.stringify(raw));initializeAgentChoices(f.home,raw);addAccount(f.home,{name:'second',kind:'chatgpt'});f.store.prepare("INSERT INTO team_rules(kind,lane,seats,origin,updatedAt) VALUES('code','write',?,'typed',1)").run(JSON.stringify(['codex/second:%40default']));assert.throws(()=>removeAccount(f.home,'second'),{code:'in-use'});});
test('legacy pause keys stop being authoritative after activation',async t=>{const f=setup(t);f.store.prepare("INSERT INTO pauses VALUES('seat:custom',1)").run();const c=f.activate();const {changePause}=await import('../src/team/service.ts');const {currentPausedSeats}=await import('../src/team/context.ts');changePause(f.store,currentRoster(f.store),{seat:c.agent!.seat},false,2);assert.equal(currentPausedSeats(f.store).has('custom'),false);});
test('adding credential avoids implicit local account collision',async t=>{const f=setup(t);f.activate();const {addAccount}=await import('../src/setup/account.ts');assert.doesNotThrow(()=>addAccount(f.home,{name:'chatgpt',kind:'chatgpt'}));});
test('obsolete disabled account flag stays ignored',async t=>{const f=setup(t);f.config.accounts!['example-chatgpt'].disabled=true;f.config.seats!.custom.account='example-chatgpt';writeFileSync(f.inputs.configPath,JSON.stringify(f.config));f.store.prepare(`INSERT INTO team_policy(id,fallback,migrated,updatedAt) VALUES(1,'{"write":[],"review":[],"draft":[]}',1,1)`).run();delete f.config.accounts!['example-chatgpt'].disabled;f.activate();const {accountsView}=await import('../src/setup/account.ts');assert.equal(accountsView(f.home).accounts.find(a=>a.name==='example-chatgpt')!.disabled,false);});
test('null historic effort inherits seat effort',t=>{const f=setup(t);f.config.seats!.custom.effort='high';const task=f.store.createAgentTask({title:'Old',cwd:f.home,kind:'codex',seat:'custom',model:'model',effort:null,outlet:'x'},()=> 'x');writeFileSync(f.inputs.configPath,JSON.stringify(f.config));f.activate();assert.ok(f.store.agentTask(task.id)!.lead?.endsWith('@high'));});

test('current main model override is retained in the catalog',t=>{const f=setup(t);f.store.createAgentSession({logical:'main',kind:'codex',seat:'other',model:'session-only',effort:'high',cwd:f.home,agentName:'x',tokenHash:'b'.repeat(64)},1);const c=f.activate();assert.equal(c.agent!.model,'session-only');assert.equal(c.agent!.effort,'high');});
