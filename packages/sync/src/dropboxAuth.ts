import { randomBytes, utf8ToBytes } from '@notecatcher/crypto';
import { defaultHttpFetcher, type HttpFetcher } from './http.ts';

const DROPBOX_AUTH_URL = 'https://www.dropbox.com/oauth2/authorize';
const DROPBOX_TOKEN_URL = 'https://api.dropbox.com/oauth2/token';

/** Public OAuth 2.0 PKCE App Key for NoteCatcher (no client_secret is used). */
export const DEFAULT_DROPBOX_APP_KEY = 'wzonyxyj7wn3twm';

export interface DropboxTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // epoch ms
  accountId?: string;
}

export interface DropboxPkceSession {
  codeVerifier: string;
  codeChallenge: string;
  authUrl: string;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Generates a PKCE pair and a Joplin-style Dropbox authorization URL (without redirect_uri).
 * Dropbox displays the authorization code directly in the user's browser on Linux, Windows, Android, Chrome, and Firefox.
 */
export async function startDropboxPkceAuth(appKey: string): Promise<DropboxPkceSession> {
  const trimmed = appKey.trim();
  if (!trimmed) {
    throw new Error('Dropbox App Key is not configured');
  }
  const codeVerifier = base64UrlEncode(randomBytes(48));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', utf8ToBytes(codeVerifier));
  const codeChallenge = base64UrlEncode(new Uint8Array(digest));

  const url = new URL(DROPBOX_AUTH_URL);
  url.searchParams.set('client_id', trimmed);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('token_access_type', 'offline');
  url.searchParams.set('scope', 'files.metadata.read files.content.read files.content.write');
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');

  return {
    codeVerifier,
    codeChallenge,
    authUrl: url.toString(),
  };
}

interface RawDropboxTokenResp {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  account_id?: string;
  error?: string;
  error_description?: string;
}

export async function exchangeDropboxAuthCode(params: {
  appKey: string;
  code: string;
  codeVerifier: string;
  fetcher?: HttpFetcher;
}): Promise<DropboxTokens> {
  const fetcher = params.fetcher ?? defaultHttpFetcher;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code.trim(),
    client_id: params.appKey.trim(),
    code_verifier: params.codeVerifier,
  });

  const res = await fetcher({
    method: 'POST',
    url: DROPBOX_TOKEN_URL,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const json = res.json<RawDropboxTokenResp>();
  if (!res.ok || !json.access_token || !json.refresh_token) {
    throw new Error(
      json.error_description || json.error || `Dropbox token exchange failed (${res.status})`,
    );
  }

  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt: Date.now() + ((json.expires_in ?? 14400) - 120) * 1000,
    accountId: json.account_id,
  };
}

export async function refreshDropboxAccessToken(params: {
  appKey: string;
  refreshToken: string;
  fetcher?: HttpFetcher;
}): Promise<DropboxTokens> {
  const fetcher = params.fetcher ?? defaultHttpFetcher;
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: params.refreshToken,
    client_id: params.appKey.trim(),
  });

  const res = await fetcher({
    method: 'POST',
    url: DROPBOX_TOKEN_URL,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const json = res.json<RawDropboxTokenResp>();
  if (!res.ok || !json.access_token) {
    throw new Error(
      json.error_description || json.error || `Dropbox token refresh failed (${res.status})`,
    );
  }

  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? params.refreshToken,
    expiresAt: Date.now() + ((json.expires_in ?? 14400) - 120) * 1000,
    accountId: json.account_id,
  };
}
