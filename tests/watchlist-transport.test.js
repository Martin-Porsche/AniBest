import assert from 'node:assert/strict'
import test from 'node:test'
import { makeWatchlistTransport } from '../src/watchlist-transport.js'
const owner = '00000000-0000-4000-8000-000000000001'
const stranger = '00000000-0000-4000-8000-000000000002'
const instance = '00000000-0000-4000-8000-000000000003'
const revision = '00000000-0000-4000-8000-000000000004'
const revision2 = '00000000-0000-4000-8000-000000000005'
const key = '00000000-0000-4000-8000-000000000006'
const id = 'kitsu-600100'
const base = Object.freeze({user_id:owner, anime_id:id, status:'watching', rating:null, note:'',
  watched_episodes:3, entry_instance:instance, entry_revision:revision, anime:{id,title:'Šesté nebe',episodes:12}})
const operation = {instance, key, requestedAt:'2026-12-22T12:00:00.000Z',limit:12}
function setup(fetcher, user=owner) {
  return makeWatchlistTransport({endpoint:'https://fixture.invalid',apiKey:'fixture-public',
    getSession:async()=>({data:{session:{user:{id:user},access_token:'token-fixture'}}}), fetcher})
}
const answer = rows => Response.json(rows)
test('account CAS patches only dirty fields, re-reads on a race and merges newer metadata', async () => {
  const calls = []
  const saved = {...base,note:'From another tab',rating:9,watched_episodes:4,entry_revision:revision2}
  const sync = setup(async (url, init) => {
    calls.push(init.method)
    assert.equal(init.headers.Authorization,'Bearer token-fixture')
    assert.equal(url.searchParams.get('user_id'),'eq.'+owner)
    assert.equal(url.searchParams.get('anime_id'),'eq.'+id)
    if (calls.length===1) return answer([base])
    if (calls.length===3) return answer([{...saved,rating:null}])
    assert.equal(init.method,'PATCH')
    assert.deepEqual(JSON.parse(init.body),{rating:9})
    assert.equal(url.searchParams.get('entry_instance'),'eq.'+instance)
    assert.equal(url.searchParams.get('entry_revision'),'eq.'+(calls.length===2?revision:revision2))
    return answer(calls.length===2 ? [] : [saved])
  })
  const result = await sync.edit(owner,base,{...base,rating:9})
  assert.deepEqual(calls,['GET','PATCH','GET','PATCH'])
  assert.equal(result.entry.note, saved.note)
  assert.equal(result.entry.watched_episodes, 4)
})

test('account CAS distinguishes a deleted row, recreated row and convergent edit without a write', async () => {
  for (const [current,state] of [[null,'deleted'],[{...base,entry_instance:revision2},'replaced'],[{...base,rating:9},'saved']]) {
    const sync = setup(async(_,init)=>{assert.equal(init.method,'GET');return answer(current?[current]:[])})
    assert.equal((await sync.edit(owner,base,{...base,rating:9})).state,state)
  }
  const sync = setup(async()=>{assert.fail('wrong account made a request')}, stranger)
  await assert.rejects(sync.edit(owner,base,{...base,rating:9}),{code:'WATCHLIST_ACCOUNT_CHANGED'})
})

test('account creates without overwriting and fails closed on the unmigrated schema', async () => {
  let calls=0
  const sync = setup(async (url,init) => {
    calls++
    if (calls===1) {
      assert.equal(init.method,'POST')
      assert.equal(init.headers.Prefer,'resolution=ignore-duplicates,return=representation,missing=default')
      assert.equal(JSON.parse(init.body).entry_instance,undefined)
      return answer([])
    }
    assert.equal(init.method,'GET')
    return answer([base])
  })
  assert.equal((await sync.create(owner,base)).state,'exists')
  const old = setup(async()=>Response.json({code:'42703',message:'column entry_revision does not exist'},{status:400}))
  await assert.rejects(old.edit(owner,base,{...base,rating:9}),{code:'WATCHLIST_SCHEMA_REQUIRED'})
})

test('lost progress response reconciles receipt and latest count without replaying the POST', async () => {
  const methods=[]
  const sync = setup(async (url,init) => {
    methods.push(init.method)
    if (init.method==='POST') {
      assert.match(url.pathname,/increment_watch_progress_once$/)
      assert.equal(JSON.parse(init.body).p_operation_id,key)
      throw new TypeError('response lost after server committed')
    }
    if (url.pathname.endsWith('/watch_progress_receipts')) return answer([{user_id:owner,operation_id:key,anime_id:id,entry_instance:instance,episode_count:4}])
    return answer([{...base,watched_episodes:5}])
  })
  const result = await sync.increment(owner,id,operation)
  assert.deepEqual(methods,['POST','GET','GET'])
  assert.equal(result.count,4)
  assert.equal(result.current.watched_episodes,5)
})

test('missing receipt remains uncertain; retry uses the same operation and does not use a historical count', async () => {
  const requests=[]
  const sync = setup(async (url,init) => {
    if (init.method==='POST') {
      requests.push(JSON.parse(init.body))
      if (requests.length===1) throw new TypeError('bad connection')
      return answer({count:4,current:{...base,watched_episodes:5}})
    }
    return answer(url.pathname.endsWith('/watch_progress_receipts') ? [] : [base])
  })
  await assert.rejects(sync.increment(owner,id,operation), error=>error.code==='PROGRESS_UNCONFIRMED' && error.entry.watched_episodes===3)
  assert.equal((await sync.increment(owner,id,operation)).current.watched_episodes,5)
  assert.deepEqual(requests[0],requests[1])
})

test('quick completion waits for the required progress in the authoritative row', async () => {
  const opening = {...base,watched_episodes:12}
  const sync = setup(async (_,init)=>{
    assert.equal(init.method,'GET','do not finish after another tab corrected progress')
    return answer([{...opening,watched_episodes:11,entry_revision:revision2}])
  })
  const result = await sync.edit(owner,opening,{...opening,status:'completed'},undefined,{completeAt:12})
  assert.equal(result.state,'changed')
  assert.equal(result.current.watched_episodes,11)
})
