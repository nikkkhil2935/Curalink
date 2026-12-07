import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {resolveWorkspaceOwner, ownerFilter, createOwnerGuard} from '../src/lib/sessionOwner.js';
const one='111111111111111111111111', two='222222222222222222222222';
const token1='a'.repeat(32), token2='b'.repeat(32);
const hash=t=>createHash('sha256').update(t).digest('hex');
const registry=JSON.stringify({[one]:hash(token1),[two]:hash(token2)});
test('production requires an unambiguous individual token registry',()=>{
  assert.deepEqual(resolveWorkspaceOwner('Bearer '+token1,registry,true),{status:200,ownerId:one});
  assert.deepEqual(resolveWorkspaceOwner('Bearer '+token2,registry,true),{status:200,ownerId:two});
  assert.equal(resolveWorkspaceOwner('Bearer '+token1,undefined,true).status,503);
  assert.equal(resolveWorkspaceOwner('Bearer '+token1,JSON.stringify({[one]:hash(token1),[two]:hash(token1)}),true).status,503);
  assert.equal(resolveWorkspaceOwner('Bearer '+'z'.repeat(32),registry,true).status,401);
  assert.deepEqual(ownerFilter(one),{userId:one});
});
test('session route guard denies another owner and unassigned legacy records',async()=>{
  const id='333333333333333333333333';
  const guard=createOwnerGuard(value=>value===id,async filter=>filter._id===id&&filter.userId===one);
  for(const [owner,expected] of [[one,200],[two,404],[null,404]]) {
    let status=200,called=false;
    const res={status(n){status=n;return this;},json(){return this;}};
    await guard({params:{id},workspaceOwnerId:owner},res,()=>{called=true;});
    assert.equal(status,expected);
    assert.equal(called,expected===200);
  }
});
