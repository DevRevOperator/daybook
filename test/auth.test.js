import test from 'node:test';
import assert from 'node:assert/strict';
import { signInRedirect, callbackError, clearAuthCallback, signInError, authStorageKey, clearSavedSignIn, createBoundedFetch, restoreCloudSession, cloudStartupError } from '../public/auth.js';

test('OAuth redirect stays at the Pages repository root without untrusted parameters', () => {
  assert.equal(signInRedirect('https://owner.github.io/daybook/?capture=1&next=https://elsewhere.example/#error=test'), 'https://owner.github.io/daybook/');
  assert.equal(signInRedirect('https://owner.github.io/daybook/index.html'), 'https://owner.github.io/daybook/');
});

test('OAuth denial works in query and fragment and offers the right retry', () => {
  for (const separator of ['?', '#']) {
    const error = callbackError(`https://owner.github.io/daybook/${separator}error=access_denied&error_code=signup_disabled&error_description=Private+message`);
    assert.equal(error.code, 'signup_disabled');
    assert.match(signInError(error), /isn’t approved/);
    assert.doesNotMatch(signInError(error), /Private message/);
  }
  assert.equal(callbackError('https://owner.github.io/daybook/?capture=1'), null);
  assert.match(signInError({ code: 'flow_state_expired' }), /expired/);
  assert.match(signInError({ code: 'access_denied' }), /wasn’t completed/);
});

test('callback cleanup removes credentials and errors while retaining quick capture', () => {
  assert.equal(clearAuthCallback('https://owner.github.io/daybook/?capture=1&code=one-time-code&error_code=bad&sb_flow_id=flow#unrelated'), 'https://owner.github.io/daybook/?capture=1#unrelated');
  assert.equal(clearAuthCallback('https://owner.github.io/daybook/#error=access_denied&error_description=private'), 'https://owner.github.io/daybook/');
  assert.equal(clearAuthCallback('https://owner.github.io/daybook/#access_token=secret&refresh_token=secret'), 'https://owner.github.io/daybook/');
});

test('session recovery waits for the OAuth exchange before reading the session', async () => {
  let initialized = false;
  const session = { user: { id: 'test-user' } };
  const result = await restoreCloudSession({
    async initialize() { await Promise.resolve(); initialized = true; return { error: null }; },
    async getSession() { assert.equal(initialized, true); return { data: { session }, error: null }; }
  });
  assert.deepEqual(result, { session, error: null });
});

test('stalled initialization and stalled session refresh both offer recovery', async () => {
  const stalled = () => new Promise(() => {});
  for (const auth of [
    { initialize: stalled, getSession: () => assert.fail('Cannot read before initialization') },
    { initialize: async () => ({ error: null }), getSession: stalled }
  ]) {
    await assert.rejects(restoreCloudSession(auth, 15), { code: 'daybook_timeout' });
  }
});

test('signed-out and denied OAuth sessions return to sign-in; network failures are not hidden', async () => {
  const callback = { code: 'signup_disabled' };
  assert.deepEqual(await restoreCloudSession({
    initialize: async () => ({ error: callback }),
    getSession: async () => ({ data: { session: null }, error: null })
  }), { session: null, error: callback });
  const failure = new TypeError('Failed to fetch');
  await assert.rejects(restoreCloudSession({
    initialize: async () => ({ error: null }),
    getSession: async () => ({ data: { session: null }, error: failure })
  }), failure);
});

test('sign-in recovery removes only the current project login and keeps drafts', () => {
  const key = authStorageKey('https://example.supabase.co');
  const values = new Map([
    [key, 'session'], [key + '-code-verifier', 'verifier'], [key + '-user', 'user'],
    ['daybook.captureDraft.test-user', 'unsaved draft'],
    ['daybook.auth.other.supabase.co', 'other session'], ['planner', 'saved state']
  ]);
  clearSavedSignIn({ removeItem: name => values.delete(name) }, key);
  assert.deepEqual([...values], [
    ['daybook.captureDraft.test-user', 'unsaved draft'],
    ['daybook.auth.other.supabase.co', 'other session'], ['planner', 'saved state']
  ]);
});

test('hung cloud requests are aborted, while caller cancellation and request options are preserved', async () => {
  let request;
  const bounded = createBoundedFetch((input, init) => {
    request = { input, init };
    return new Promise((_, reject) => {
      if (init.signal.aborted) reject(init.signal.reason);
      else init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
    });
  }, 15);
  await assert.rejects(bounded('https://example.invalid', { method: 'POST', body: 'test-body', headers: { apikey: 'public-test-key' } }), { name: 'AbortError' });
  assert.equal(request.init.signal.aborted, true);
  assert.equal(request.init.method, 'POST');
  assert.equal(request.init.body, 'test-body');
  assert.equal(request.init.headers.apikey, 'public-test-key');
  const caller = new AbortController();
  const cancellation = new Error('Caller cancelled');
  const pending = bounded('https://example.invalid', { signal: caller.signal });
  caller.abort(cancellation);
  await assert.rejects(pending, cancellation);
  await assert.rejects(bounded(new Request('https://example.invalid', { signal: caller.signal })), cancellation);
});

test('successful cloud requests do not get aborted later and startup errors never echo provider details', async () => {
  let signal;
  const response = new Response('{}');
  const bounded = createBoundedFetch(async (_, init) => { signal = init.signal; return response; }, 15);
  assert.equal(await bounded('https://example.invalid'), response);
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(signal.aborted, false);
  assert.match(cloudStartupError({ code: 'daybook_timeout' }), /too long/);
  assert.match(cloudStartupError({ status: 403 }), /approved Google account/);
  assert.doesNotMatch(cloudStartupError({ message: 'private-provider-response' }), /private-provider-response/);
});
