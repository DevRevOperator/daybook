// OAuth returns to the repository root, which must match Supabase's redirect allowlist.
export function signInRedirect(href) {
  return new URL('./', href).href;
}

export function callbackError(href) {
  const url = new URL(href);
  const hash = new URLSearchParams(url.hash.slice(1));
  const read = key => url.searchParams.get(key) || hash.get(key);
  if (!read('error') && !read('error_code') && !read('error_description')) return null;
  return { code: read('error_code') || read('error'), message: read('error_description') || '' };
}

export function clearAuthCallback(href) {
  const url = new URL(href);
  for (const key of ['code', 'error', 'error_code', 'error_description', 'sb_flow_id']) url.searchParams.delete(key);
  if (/^#(?:.*&)?(?:error|error_code|error_description|access_token)=/.test(url.hash)) url.hash = '';
  return url.href;
}

export function signInError(error) {
  const code = error?.code || error?.details?.code || error?.details?.error;
  if (['signup_disabled', 'user_banned', 'email_not_confirmed'].includes(code)) {
    return 'This Google account isn’t approved for Daybook. Try again with your approved account.';
  }
  if (code === 'access_denied') return 'Google sign-in wasn’t completed. You can try again below.';
  if (['bad_code_verifier', 'flow_state_not_found', 'flow_state_expired'].includes(code)) {
    return 'This sign-in attempt expired. Start again below and finish in this browser.';
  }
  // Avoid rendering raw provider messages or URL parameters in the sign-in page.
  return 'We couldn’t finish signing in. Check your connection and try again with your approved Google account.';
}

export const authStorageKey = supabaseUrl => `daybook.auth.${new URL(supabaseUrl).hostname}`;

export function clearSavedSignIn(storage, key) {
  // Clear only this project's login. Capture drafts and planner data are unrelated.
  for (const suffix of ['', '-code-verifier', '-user']) storage.removeItem(key + suffix);
}

export function withDeadline(operation, timeoutMs = 15000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Daybook’s cloud service took too long to respond. Please try again.');
      error.code = 'daybook_timeout';
      reject(error);
    }, timeoutMs);
  });
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

export function createBoundedFetch(fetcher, timeoutMs = 12000) {
  return async (input, init = {}) => {
    const controller = new AbortController();
    const signal = init.signal || input?.signal;
    const abort = () => controller.abort(signal.reason);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetcher(input, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
  };
}

export function restoreCloudSession(auth, timeoutMs = 15000) {
  return withDeadline((async () => {
    const { error: initializationError } = await auth.initialize();
    const { data, error } = await auth.getSession();
    if (error) throw error;
    return { session: data.session, error: initializationError };
  })(), timeoutMs);
}

export function cloudStartupError(error) {
  if (error?.code === 'daybook_timeout') return 'Daybook’s cloud service took too long to respond. Please try again.';
  if (error?.status === 403) return 'This account doesn’t have access to Daybook. Sign in with your approved Google account.';
  return 'We couldn’t connect to your cloud planner. Try again, or sign in again if your saved session isn’t working.';
}
