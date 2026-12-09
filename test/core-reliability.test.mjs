import test from 'node:test';
import assert from 'node:assert/strict';
import { requireDeviceAccess } from '../src/core/access.mjs';
import { mergeDeviceChanges, updateDeviceSafely } from '../src/core/device-write.mjs';
import credentials from '../src/core/credential-policy.js';
import recovery from '../src/core/ingestion-recovery.js';
import measurement from '../src/core/measurement-contract.js';
import state from '../src/core/device-state.js';
import auth from '../src/core/device-auth.js';
import { buildCoreHistoryRows, mergeCoreAndLegacyHistory } from '../smart-dashboard/src/app/api/sts/device/[id]/history/history-core.mjs';

test('service token never accepts legacy device token; disabling legacy works outside staging', () => {
  const p=credentials.credentialPolicy({API_TOKEN:'device',STS_SERVICE_API_TOKEN:'service',STS_ALLOW_LEGACY_DEVICE_API_TOKEN:'false'});
  assert.equal(p.allowLegacy,false);
  assert.equal(credentials.authorizeService(p,'device'),false);
  assert.equal(credentials.authorizeService(p,'Bearer service'),true);
  assert.equal(credentials.authorizeService(credentials.credentialPolicy({API_TOKEN:'device'}),'device'),false);
  assert.throws(()=>credentials.credentialPolicy({API_TOKEN:'same',STS_SERVICE_API_TOKEN:'same'}));
});
test('individual-only device rejects global fallback, usage-metric failure does not reject a valid credential', async () => {
  const legacy=auth.createDeviceAuthenticator({findCredential:async()=>null,allowLegacy:true,legacyToken:'old',allowLegacyDevice:async()=>false});
  assert.equal((await legacy({deviceId:'A',authorization:'old'})).authorized,false);
  let reported=false;
  const individual=auth.createDeviceAuthenticator({findCredential:async()=>({id:'a',active:true}),markCredentialUsed:async()=>{throw Error('db');},onUsageError:()=>{reported=true;}});
  assert.equal((await individual({deviceId:'A',authorization:'unique'})).authorized,true);
  assert.equal(reported,true);
});
function accessClient({active=true,permissions={can_view:true,can_edit:false},rpcError=null}={}) {
  return {auth:{getUser:async()=>({data:{user:{id:'u'}}})},from:()=>({select:()=>({eq:()=>({maybeSingle:async()=>({data:{id:'u',is_active:active,role:'member'}})})})}),rpc:async()=>({data:permissions,error:rpcError})};
}
test('membership-only access uses authoritative RPC; inactivation and RPC failure fail closed', async()=>{
  assert.equal((await requireDeviceAccess(accessClient(),'A')).ok,true);
  assert.equal((await requireDeviceAccess(accessClient(),'A',{requireEdit:true})).status,403);
  assert.equal((await requireDeviceAccess(accessClient({active:false}),'A')).status,403);
  assert.equal((await requireDeviceAccess(accessClient({rpcError:{code:'PGRST202'}}),'A')).status,503);
});
test('concurrent diagnostics merge preserves user settings but same-setting conflict is rejected',()=>{
  const before={temp:20,diagnostics:{rssi:-50}};
  assert.deepEqual(mergeDeviceChanges(before,{...before,diagnostics:{rssi:-60}},{...before,temp:22}),{temp:22,diagnostics:{rssi:-60}});
  assert.throws(()=>mergeDeviceChanges(before,{...before,temp:21},{...before,temp:22}),{status:409});
});
test('CAS retries after another writer wins without restoring old settings',async()=>{
  let row={device_id:'A',updated_at:'1',config:{temp:20,diag:0}};
  const base=structuredClone(row); let writes=0;
  const client={from:()=>{
    let patch,version;
    const q={update:p=>{patch=p;return q;},select:()=>q,eq:(key,v)=>{if(key==='updated_at')version=v;return q;},maybeSingle:async()=>{
      if(!patch)return {data:structuredClone(row)};
      writes++;
      if(writes===1)row={...row,updated_at:'2',config:{temp:25,diag:0}};
      if(version!==row.updated_at)return {data:null};
      row={...row,...patch,updated_at:'3'};return {data:row};
    }};return q;
  }};
  const updated=await updateDeviceSafely(client,base,{config:{temp:20,diag:1}});
  assert.deepEqual(updated.config,{temp:25,diag:1});assert.equal(writes,2);
});
test('missing, empty, boolean and object values never fabricate zero',()=>{
  for(const value of [null,undefined,'','  ',false,[],{}])assert.equal(measurement.numericOrNull(value),null);
  assert.equal(measurement.numericOrNull(0),0);assert.equal(measurement.numericOrNull('0'),0);
});
test('retry fingerprint ignores delivery metadata but detects captured-value changes',()=>{
  const p={temperature:20,humidity:40,telemetry_seq:1,sensor_semantics_version:2};
  assert.equal(recovery.measurementFingerprint(p),recovery.measurementFingerprint({...p,delivery_attempts:9,hardware_diagnostics:{ok:false}}));
  assert.notEqual(recovery.measurementFingerprint(p),recovery.measurementFingerprint({...p,temperature:21}));
  assert.notEqual(recovery.measurementFingerprint(p),recovery.measurementFingerprint({...p,sensor_semantics_version:1}));
});
test('durable enqueue failure is not accepted and identity conflicts are explicit',async()=>{
  const input={deviceRow:{id:'uuid',device_id:'A'},payload:{telemetry_seq:1},recordedAt:'2026-01-01',componentHealth:null,legacyPayload:{idempotency_key:'key'}};
  await assert.rejects(recovery.enqueueIngestion({rpc:async()=>({error:{code:'23505',message:'conflict'}})},input),{status:409});
  await assert.rejects(recovery.enqueueIngestion({rpc:async()=>({error:{code:'XX',message:'down'}})},input),{status:503});
});
test('failed dual write remains pending; successful persistence closes job; completion-store failure propagates',async()=>{
  let patch;
  const client={from:()=>({update:p=>{patch=p;return {eq:()=>({eq:async()=>({error:null})})};}})};
  await recovery.finishIngestion(client,{id:'j',attempts:0},{stored:false,reason:'unavailable'});
  assert.equal(patch.state,'pending');assert.equal(patch.completed_at,null);
  await recovery.finishIngestion(client,{id:'j',attempts:1},{stored:true});
  assert.equal(patch.state,'pending');
  await recovery.finishIngestion(client,{id:'j',attempts:1},{legacy:{stored:true},normalized:{stored:true}});
  assert.equal(patch.state,'complete');
  const broken={from:()=>({update:()=>({eq:()=>({eq:async()=>({error:new Error('down')})})})})};
  await assert.rejects(recovery.finishIngestion(broken,{id:'j',attempts:0},{stored:true}),/down/);
});
test('primary history respects v1 interior and v2 ambient without losing simultaneous batches',()=>{
  const time='2026-10-19T10:00:00Z';
  const rows=buildCoreHistoryRows([
    {ingestion_batch_id:'a',recorded_at:time,sensor_key:'interior_temperature',is_primary:true,sensor_semantics_version:1,value_numeric:5,quality:'valid'},
    {ingestion_batch_id:'a',recorded_at:time,sensor_key:'ambient_temperature',is_primary:false,sensor_semantics_version:1,value_numeric:30,quality:'valid'},
    {ingestion_batch_id:'b',recorded_at:time,sensor_key:'ambient_temperature',is_primary:true,sensor_semantics_version:2,value_numeric:6,quality:'valid'},
  ]);
  const history=mergeCoreAndLegacyHistory(rows,[{created_at:time,temperature:5}]);
  assert.equal(history.length,2);assert.deepEqual(history.map(r=>r.temperature),[5,6]);
});
test('ACK alone is unknown and failed authenticated delivery is degraded',()=>{
  assert.equal(state.deriveOperationalState('ACK'),'UNKNOWN');
  assert.equal(state.deriveOperationalState('ALARM_ACK'),'CRITICAL');
  for(const code of [401,403,429,500])assert.equal(state.deriveCommunicationState({online:true,last_http_status:code}),'DEGRADED');
});
