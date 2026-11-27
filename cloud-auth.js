/* Cognito hosted UI authentication for Project Control Room. */
(function () {
  'use strict';

  var FLOW_MAX_AGE_MS = 10 * 60 * 1000;
  var CLOCK_SKEW_MS = 30 * 1000;
  var STORAGE_PREFIX = 'project-control-room.cloud-auth.';

  function readableError(message) {
    return new Error(message);
  }

  function ensureSecureBrowser() {
    if (window.isSecureContext !== true) {
      throw readableError('Cloud sign-in requires a secure page. Open this site over HTTPS or from localhost.');
    }
    if (!window.crypto || !window.crypto.getRandomValues || !window.crypto.subtle || !window.TextEncoder) {
      throw readableError('This browser does not support the secure cryptography required for cloud sign-in.');
    }
  }

  function getSessionStorage() {
    var storage;
    var probe = STORAGE_PREFIX + 'probe-' + Date.now() + '-' + Math.random();
    try {
      storage = window.sessionStorage;
      storage.setItem(probe, '1');
      storage.removeItem(probe);
      return storage;
    } catch (error) {
      throw readableError('Cloud sign-in needs tab storage, but session storage is blocked. Allow site storage and try again.');
    }
  }

  function requireString(value, name) {
    if (typeof value !== 'string' || !value.trim()) {
      throw readableError('Cloud sign-in is not configured: ' + name + ' is missing.');
    }
    return value;
  }

  function isLoopback(hostname) {
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  }

  function parseApplicationUrl(value, name) {
    var url;
    try {
      url = new URL(requireString(value, name));
    } catch (error) {
      if (error instanceof Error && error.message.indexOf('Cloud sign-in is not configured:') === 0) throw error;
      throw readableError('Cloud sign-in is not configured: ' + name + ' must be a valid absolute URL.');
    }
    if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname)))) {
      throw readableError('Cloud sign-in is not configured: ' + name + ' must use HTTPS (or localhost for development).');
    }
    return url.href;
  }

  function parseCognitoOrigin(value) {
    var url;
    try {
      url = new URL(requireString(value, 'cognitoDomain'));
    } catch (error) {
      if (error instanceof Error && error.message.indexOf('Cloud sign-in is not configured:') === 0) throw error;
      throw readableError('Cloud sign-in is not configured: cognitoDomain must be a valid HTTPS origin.');
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw readableError('Cloud sign-in is not configured: cognitoDomain must be an HTTPS origin without a path, query, or hash.');
    }
    return url.origin;
  }

  function storageGet(storage, key) {
    try {
      return storage.getItem(key);
    } catch (error) {
      throw readableError('Cloud sign-in cannot read tab storage. Allow site storage and try again.');
    }
  }

  function storageSet(storage, key, value) {
    try {
      storage.setItem(key, value);
    } catch (error) {
      throw readableError('Cloud sign-in cannot save its temporary session. Allow site storage and try again.');
    }
  }

  function storageRemove(storage, key) {
    try {
      storage.removeItem(key);
    } catch (error) {
      throw readableError('Cloud sign-in cannot clear tab storage. Allow site storage and try again.');
    }
  }

  function base64Url(bytes) {
    var binary = '';
    for (var i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return window.btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function randomValue(byteLength) {
    var bytes = new Uint8Array(byteLength);
    window.crypto.getRandomValues(bytes);
    return base64Url(bytes);
  }

  async function pkceChallenge(verifier) {
    var bytes = new window.TextEncoder().encode(verifier);
    var digest = await window.crypto.subtle.digest('SHA-256', bytes);
    return base64Url(new Uint8Array(digest));
  }

  function parseStoredJson(storage, key) {
    var raw = storageGet(storage, key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (error) {
      storageRemove(storage, key);
      return null;
    }
  }

  function cleanCallbackUrl() {
    var clean = new URL(window.location.href);
    ['code', 'state', 'error', 'error_description', 'error_uri', 'error_reason', 'session_state'].forEach(function (name) {
      clean.searchParams.delete(name);
    });
    try {
      window.history.replaceState(window.history.state, document.title, clean.pathname + clean.search + clean.hash);
    } catch (error) {
      throw readableError('Cloud sign-in could not remove sensitive callback details from browser history. Please reload and try again.');
    }
  }

  function safeProviderMessage(value) {
    return String(value || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 240);
  }

  function create(config) {
    ensureSecureBrowser();
    if (!config || typeof config !== 'object') {
      throw readableError('Cloud sign-in is not configured.');
    }

    // apiUrl is validated here so an incomplete cloud configuration fails as one unit.
    parseApplicationUrl(config.apiUrl, 'apiUrl');
    var cognitoOrigin = parseCognitoOrigin(config.cognitoDomain);
    var clientId = requireString(config.clientId, 'clientId');
    var scope = requireString(config.scope, 'scope');
    var redirectUri = parseApplicationUrl(config.redirectUri, 'redirectUri');
    var signedOutUri = parseApplicationUrl(config.signedOutUri || config.redirectUri, 'signedOutUri');
    var storage = getSessionStorage();
    var namespace = encodeURIComponent(cognitoOrigin + '|' + clientId);
    var flowKey = STORAGE_PREFIX + namespace + '.flow';
    var tokenKey = STORAGE_PREFIX + namespace + '.token';

    function clearSession() {
      storageRemove(storage, tokenKey);
      storageRemove(storage, flowKey);
    }

    function getAccessToken() {
      var saved = parseStoredJson(storage, tokenKey);
      if (!saved || typeof saved.accessToken !== 'string' || !saved.accessToken || !Number.isFinite(saved.expiresAt)) {
        if (saved) storageRemove(storage, tokenKey);
        return null;
      }
      if (saved.expiresAt <= Date.now() + CLOCK_SKEW_MS) {
        storageRemove(storage, tokenKey);
        return null;
      }
      return saved.accessToken;
    }

    async function signIn() {
      ensureSecureBrowser();
      var state = randomValue(32);
      var verifier = randomValue(64);
      var challenge = await pkceChallenge(verifier);
      var transaction = {
        state: state,
        verifier: verifier,
        redirectUri: redirectUri,
        createdAt: Date.now()
      };

      storageRemove(storage, tokenKey);
      storageSet(storage, flowKey, JSON.stringify(transaction));

      var authorizeUrl = new URL('/oauth2/authorize', cognitoOrigin);
      authorizeUrl.searchParams.set('response_type', 'code');
      authorizeUrl.searchParams.set('client_id', clientId);
      authorizeUrl.searchParams.set('redirect_uri', redirectUri);
      authorizeUrl.searchParams.set('scope', scope);
      authorizeUrl.searchParams.set('state', state);
      authorizeUrl.searchParams.set('code_challenge_method', 'S256');
      authorizeUrl.searchParams.set('code_challenge', challenge);
      window.location.assign(authorizeUrl.href);
    }

    function signOut() {
      clearSession();
      var logoutUrl = new URL('/logout', cognitoOrigin);
      logoutUrl.searchParams.set('client_id', clientId);
      logoutUrl.searchParams.set('logout_uri', signedOutUri);
      window.location.assign(logoutUrl.href);
    }

    async function handleCallback() {
      ensureSecureBrowser();
      var callbackUrl = new URL(window.location.href);
      var params = callbackUrl.searchParams;
      var hasCode = params.has('code');
      var hasError = params.has('error');
      if (!hasCode && !hasError) return false;

      var code = params.get('code');
      var returnedState = params.get('state');
      var providerError = params.get('error');
      var providerDescription = params.get('error_description');

      // Remove authorization codes and provider errors before validation or network work.
      cleanCallbackUrl();

      var transaction = parseStoredJson(storage, flowKey);
      if (!transaction || typeof transaction !== 'object') {
        throw readableError('The sign-in session was not found or has expired. Please start sign-in again.');
      }

      var age = Date.now() - Number(transaction.createdAt);
      if (!Number.isFinite(age) || age < -CLOCK_SKEW_MS || age > FLOW_MAX_AGE_MS) {
        storageRemove(storage, flowKey);
        throw readableError('The sign-in request expired. Please start sign-in again.');
      }
      if (!returnedState || typeof transaction.state !== 'string' || returnedState !== transaction.state) {
        storageRemove(storage, flowKey);
        throw readableError('The sign-in response did not match this browser tab. Please start sign-in again.');
      }
      if (transaction.redirectUri !== redirectUri || typeof transaction.verifier !== 'string') {
        storageRemove(storage, flowKey);
        throw readableError('The sign-in configuration changed during authentication. Please start sign-in again.');
      }

      // A transaction is single-use, including provider-declined callbacks.
      storageRemove(storage, flowKey);

      if (hasError) {
        var detail = safeProviderMessage(providerDescription || providerError);
        if (providerError === 'access_denied') {
          throw readableError('Sign-in was cancelled or denied.');
        }
        throw readableError(detail ? 'Sign-in failed: ' + detail : 'Sign-in failed. Please try again.');
      }
      if (!code) {
        throw readableError('The sign-in response did not include an authorization code. Please try again.');
      }

      var tokenUrl = new URL('/oauth2/token', cognitoOrigin);
      var body = new URLSearchParams();
      body.set('grant_type', 'authorization_code');
      body.set('client_id', clientId);
      body.set('code', code);
      body.set('redirect_uri', redirectUri);
      body.set('code_verifier', transaction.verifier);

      var response;
      try {
        response = await window.fetch(tokenUrl.href, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error'
        });
      } catch (error) {
        throw readableError('Could not contact the sign-in service. Check your connection and try signing in again.');
      }

      var payload;
      try {
        payload = await response.json();
      } catch (error) {
        payload = null;
      }
      if (!response.ok) {
        var exchangeDetail = payload && safeProviderMessage(payload.error_description || payload.error);
        throw readableError(exchangeDetail ? 'Sign-in could not be completed: ' + exchangeDetail : 'Sign-in could not be completed. Please try again.');
      }

      var expiresIn = payload && Number(payload.expires_in);
      var expiresAt = Date.now() + expiresIn * 1000;
      if (!payload || typeof payload.access_token !== 'string' || !payload.access_token || !Number.isFinite(expiresIn) || expiresIn <= 0 || !Number.isFinite(expiresAt)) {
        throw readableError('The sign-in service returned an invalid access token. Please try again.');
      }

      storageSet(storage, tokenKey, JSON.stringify({
        accessToken: payload.access_token,
        expiresAt: expiresAt
      }));
      return true;
    }

    return Object.freeze({
      getAccessToken: getAccessToken,
      handleCallback: handleCallback,
      signIn: signIn,
      signOut: signOut,
      clearSession: clearSession
    });
  }

  window.cloudAuth = Object.freeze({ create: create });
}());
