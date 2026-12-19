import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
import {chatConfig, chatInstruction} from '../../app-server.mjs';

const mode = process.argv[2];
const send = o => process.stdout.write(JSON.stringify(o) + '\n');
let initialized = false, ready = false, current, challenge, n = 0;
for await (const line of createInterface({input: process.stdin})) {
  const msg = JSON.parse(line);
  const {method, params: p, id} = msg;
  assert(!('jsonrpc' in msg));
  const ok = result => send({id, result});
  if (!initialized) {
    assert.equal(method, 'initialize');
    assert(p.clientInfo.name);
    initialized = true;
    if (mode === 'hang') continue;
    if (mode === 'broken') { process.stdout.write('invalid\n'); continue; }
    ok({userAgent: 'test'});
  } else if (!ready) {
    assert.equal(method, 'initialized');
    assert.equal(id, undefined);
    ready = true;
  } else if (method === 'getAuthStatus') {
    assert.deepEqual(p,{includeToken:false,refreshToken:false});
    if (mode === 'profile-only') send({id,error:{code:-32601,message:'unknown method'}});
    else if (mode === 'auth-error') send({id,error:{code:-32603,message:'private data'}});
    else ok({authMethod:mode === 'signed-out' ? null : 'chatgpt',authToken:null});
  } else if (method === 'account/rateLimits/read') {
    assert.deepEqual(p,{excludeResetCreditDetails:true});
    if (mode !== 'slow-limits') ok({rateLimits:{limitId:'codex',secondary:{usedPercent:9,windowDurationMins:10080}}});
  } else if (method === 'account/read') {
    assert.notEqual(mode,'status-only');
    assert.equal(p.refreshToken, false);
    if (mode === 'exit') process.exit(1);
    if (mode === 'reorder') challenge = id;
    else ok({account: {type: 'chatgpt', email: 'private@example.org'}});
  } else if (method === 'model/list') {
    const model = {model: 'test-model', displayName: 'Test', supportedReasoningEfforts: [{reasoningEffort: 'medium'}], defaultReasoningEffort: 'medium'};
    if (mode.startsWith('astra-')) {
      assert.equal(p.includeHidden, true);
      const previous = {...model,model:'gpt-6.2-astra',isDefault:true};
      const astra = {...model,model:'gpt-6.3-astra',hidden:mode === 'astra-hidden',isDefault:false};
      if (!p.cursor) ok({data:[previous],nextCursor:'more'});
      else ok({data:mode === 'astra-legacy' ? [] : [astra]});
    } else ok({data: [model]});
    if (challenge) send({id: challenge, result: {account: {type: 'chatgpt'}}});
  } else if (method === 'thread/start' || method === 'thread/resume') {
    assert.equal(p.approvalPolicy, 'never');
    if (p.permissions) {
      assert.equal(p.permissions,'paw-public');
      assert.equal(p.sandbox,undefined);
      assert.deepEqual(p.runtimeWorkspaceRoots,[p.cwd]);
      const rules = p.config.permissions[p.permissions];
      assert.equal(p.config.features.network_proxy,true);
      assert.equal(rules.network.enabled,true);
      assert.equal(rules.network.allow_local_binding,false);
      assert.equal(rules.network.allow_upstream_proxy,!!process.env.PAW_CODEX_PROXY);
      assert.equal(rules.network.domains['*'],'allow');
      assert.equal(rules.filesystem[':minimal'],'read');
      assert.equal(rules.filesystem[':workspace_roots']['.'],'write');
      assert.equal(p.config.shell_environment_policy.inherit,'none');
    } else if (p.developerInstructions) {
      assert.equal(p.developerInstructions, chatInstruction);
      assert.deepEqual(p.config, chatConfig);
      assert.equal(p.sandbox, 'read-only');
    } else assert.equal(p.config, undefined);
    if (method === 'thread/resume') assert.equal(p.threadId, 'thread');
    ok({thread: {id: 'thread', cwd: p.cwd, status: {type: 'idle'}}, approvalPolicy:p.approvalPolicy,
      activePermissionProfile:mode === 'unmanaged' ? null : {id:p.permissions},
      runtimeWorkspaceRoots:mode === 'other-root' ? ['/'] : p.runtimeWorkspaceRoots, sandbox: {
      type: p.sandbox === 'workspace-write' || p.permissions ? 'workspaceWrite' : 'readOnly',
      networkAccess: mode === 'network' || (!!p.permissions && mode !== 'ignored')
    }});
  } else if (method === 'turn/start') {
    assert.equal(p.input[0].type, 'text');
    assert.equal(p.threadId, 'thread');
    if (mode === 'input-images') {
      assert.deepEqual(p.input.slice(1),[
        {type:'localImage',path:'input-1/照片.jpg'},
        {type:'localImage',path:'input-1/截图.png'}
      ]);
    }
    if (mode === 'astra-legacy') {
      assert.equal(p.model,'gpt-6.3-astra');
      assert.equal(p.effort,['ultra','persistent'][n]);
    }
    if (mode === 'lost') process.exit(1);
    const turnId = 'turn-' + ++n;
    const threadId = p.threadId;
    current = {turnId, threadId};
    if (mode === 'image') {
      send({method:'account/rateLimits/updated',params:{rateLimits:{secondary:{usedPercent:11,windowDurationMins:10080}}}});
      const item = {id:'image-1',type:'imageGeneration',status:'completed',result:'image'};
      send({method:'item/completed',params:{...current,turnId:'another',item:{...item,id:'wrong'}}});
      send({method:'item/completed',params:{...current,item}});
    }
    const usage = {method: 'thread/tokenUsage/updated', params: {...current, tokenUsage: {total: {totalTokens: n * 100}}}};
    send(usage);
    send({...usage, params: {...usage.params, turnId: 'other', tokenUsage:{total:{totalTokens: 1234567}}}});
    send({...usage, params: {...usage.params, tokenUsage:{total:{totalTokens: -5}}}});
    const delta = {method: 'item/agentMessage/delta', params: {...current, itemId: 'a', delta: '进度'}};
    send({...delta, params: {...delta.params, threadId: 'other'}});
    send({...delta, params: {...delta.params, turnId: 'other'}});
    const bytes = Buffer.from(JSON.stringify(delta) + '\n');
    const split = bytes.indexOf('进') + 1;
    process.stdout.write(bytes.subarray(0, split));
    process.stdout.write(bytes.subarray(split));
    ok({turn: {id: turnId, status: 'inProgress'}});
    if (mode === 'wait') continue;
    send({id: 1, method: 'item/commandExecution/requestApproval', params: {}});
  } else if (method === undefined) {
    assert.deepEqual(msg, {id: 1, result: {decision: 'decline'}});
    send({method: 'item/completed', params: {...current, item: {id: 'a', type: 'agentMessage', phase: 'commentary', text: '过程'}}});
    send({method: 'item/completed', params: {...current, item: {id: 'b', type: 'agentMessage', phase: 'final_answer', text: '完成'}}});
    const error = mode === 'fail' ? {message:'sensitive data',codexErrorInfo:{httpConnectionFailed:{httpStatusCode:403}}} : null;
    send({method: 'turn/completed', params: {threadId: current.threadId, turn: {id: current.turnId, status: error ? 'failed' : 'completed', error, items: []}}});
  } else if (method === 'turn/interrupt') {
    assert.deepEqual(p, current);
    ok({});
    send({method: 'turn/completed', params: {threadId: current.threadId, turn: {id: current.turnId, status: 'interrupted'}}});
  } else if (method === 'thread/read') {
    ok({thread: {id: p.threadId, status: {type: 'notLoaded'}}});
  } else if (method === 'thread/turns/list') {
    assert.equal(p.itemsView, 'full');
    ok({data: [{id: 'turn-1', status: 'completed', items: [{type: 'agentMessage', text: '已核对'}]}]});
  } else {
    send({id, error: {code: -32601, message: 'private data'}});
  }
}
