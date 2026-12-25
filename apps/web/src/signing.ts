// Signing for custody receipts. The key is either in a browser wallet (window.ethereum) or was made on this device and
// kept in localStorage. It proves who received a piece and never holds money. viem is loaded only when needed.
import { useCallback, useEffect, useState } from 'react';
import type { Hex } from 'viem';
import { api, ApiError, type User } from './api';
import { useApi } from './hooks';

type Provider = { request(args: { method: string; params?: unknown[] }): Promise<any> };
declare global {
  interface Window { ethereum?: Provider }
}

export type Me = User & { walletAddress: string };
/** none: nothing linked. device / wallet: ready to sign here. missing: linked, but the key is not here. */
export type KeyState = 'none' | 'device' | 'wallet' | 'missing';
type Signer = { address: string; signText(text: string): Promise<string>; signHash(hash: string): Promise<string> };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const accounts = () => import('viem/accounts');
export const hasWallet = () => !!window.ethereum;

// One slot per user, so two accounts on one phone never share a key. It holds every key made here, by address: a new
// one is saved before it is linked, and the old one must survive if linking fails.
const slot = (userId: string) => `signing-keys:${userId}`;

export function deviceKeys(userId: string): Record<string, Hex> {
  try {
    return JSON.parse(localStorage.getItem(slot(userId)) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

async function saveKey(userId: string, key: Hex) {
  const address = (await accounts()).privateKeyToAccount(key).address.toLowerCase();
  try {
    localStorage.setItem(slot(userId), JSON.stringify({ ...deviceKeys(userId), [address]: key }));
  } catch {
    throw new Error('This browser cannot save a key. Turn off private browsing or free some space, then try again.');
  }
  return address;
}

async function deviceSigner(userId: string, address: string): Promise<Signer> {
  const account = (await accounts()).privateKeyToAccount(deviceKeys(userId)[address.toLowerCase()]);
  if (!same(account.address, address)) throw new Error('The key saved on this device is damaged. Restore your backup or create a new key.');
  return {
    address,
    signText: (message) => account.signMessage({ message }),
    signHash: (hash) => account.signMessage({ message: { raw: hash as Hex } }),
  };
}

const walletSigner = (address: string): Signer => {
  const sign = (data: string) => window.ethereum!.request({ method: 'personal_sign', params: [data, address] });
  return {
    address,
    signText: (text) => sign('0x' + Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, '0')).join('')),
    signHash: sign, // wallets sign the bytes behind a hex string, not its characters
  };
};

// ask opens the wallet's own prompt; without it only accounts already shared with this site are seen.
const walletAccounts = async (ask: boolean): Promise<string[]> =>
  (await window.ethereum?.request({ method: ask ? 'eth_requestAccounts' : 'eth_accounts' })) ?? [];

export async function keyState(userId: string, linked: string): Promise<KeyState> {
  if (!linked) return 'none';
  if (deviceKeys(userId)[linked.toLowerCase()]) return 'device';
  return (await walletAccounts(false).catch(() => [])).some((a) => same(a, linked)) ? 'wallet' : 'missing';
}

// The caller's own account, read fresh: another tab may have changed the login or the linked key.
async function readMe(userId: string) {
  const me = await api<Me>('GET', '/auth/me');
  if (me.id !== userId) throw new Error('You are now logged in to a different account. Reload the page.');
  return me;
}

/** Signs the 32 raw bytes of an offer's dataHash. Refuses before signing when the linked key is not here. */
export async function signHandoff(userId: string, dataHash: string): Promise<string> {
  if (!/^0x[0-9a-f]{64}$/i.test(dataHash)) throw new Error('This offer cannot be signed. Ask the sender to offer the piece again.');
  const { walletAddress } = await readMe(userId);
  if (!walletAddress) throw new Error('You need a signing key before you can accept.');
  if (deviceKeys(userId)[walletAddress.toLowerCase()]) return (await deviceSigner(userId, walletAddress)).signHash(dataHash);
  if (!(await walletAccounts(true)).some((a) => same(a, walletAddress))) {
    throw new Error('The key here is not the one linked to your account. Restore your backup or create a new key.');
  }
  return walletSigner(walletAddress).signHash(dataHash);
}

async function link(userId: string, signer: Signer) {
  await readMe(userId);
  const { address } = signer;
  const { message } = await api<{ message: string }>('POST', '/auth/wallet/challenge', { address });
  const signature = await signer.signText(message);
  try {
    await api('POST', '/auth/wallet/link', { address, message, signature });
  } catch (err) {
    // The answer may have been lost after the link was saved.
    const now = await readMe(userId).catch(() => null);
    if (!now || !same(now.walletAddress, address)) throw err;
  }
}

/** Makes a key on this device and links it, replacing any key linked before. */
export async function createKey(userId: string) {
  const { generatePrivateKey } = await accounts();
  await link(userId, await deviceSigner(userId, await saveKey(userId, generatePrivateKey())));
}

export async function linkWallet(userId: string) {
  const [address] = await walletAccounts(true);
  if (!address) throw new Error('Your wallet app did not share an account. Open it, choose an account and try again.');
  await link(userId, walletSigner(address));
}

/** Unlinks the key and removes this user's keys from this device. */
export async function unlinkKey(userId: string) {
  await readMe(userId);
  try {
    await api('DELETE', '/auth/wallet/unlink');
  } catch (err) {
    const now = await readMe(userId).catch(() => null);
    if (!now || now.walletAddress) throw err;
  }
  localStorage.removeItem(slot(userId));
}

export function backupText(userId: string, address: string) {
  return JSON.stringify({ about: 'Provenance signing key. Keep it private: whoever has it can sign for pieces as you.', userId, address, key: deviceKeys(userId)[address.toLowerCase()] }, null, 2);
}

/** Puts a backed-up key on this device, and links it when it is not the linked one. */
export async function restoreKey(userId: string, text: string) {
  let saved: { userId?: string; key?: string };
  try {
    saved = JSON.parse(text) ?? {};
  } catch {
    saved = {};
  }
  if (typeof saved.key !== 'string' || !/^0x[0-9a-f]{64}$/i.test(saved.key)) throw new Error('This file is not a signing key backup. Choose the file you downloaded from this page.');
  if (saved.userId !== userId) throw new Error('This backup belongs to another account. Log in to that account to restore it.');
  const { walletAddress } = await readMe(userId);
  const address = await saveKey(userId, saved.key as Hex); // the address comes from the key, not from the file
  if (!same(walletAddress, address)) await link(userId, await deviceSigner(userId, address));
}

/** The user's linked address and whether they can sign here. */
export function useSigningKey(userId: string) {
  const { data: me, status, error, reload: reloadMe } = useApi<Me>('/auth/me');
  const [found, setFound] = useState<KeyState>();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!me) return;
    let live = true;
    keyState(userId, me.walletAddress).then((s) => live && setFound(s));
    return () => {
      live = false;
    };
  }, [me, userId, tick]);
  const reload = useCallback(() => {
    reloadMe();
    setTick((t) => t + 1); // a restored key changes the state without changing the account
  }, [reloadMe]);
  return { address: me?.walletAddress ?? '', state: found, failed: error && !me ? loadProblem(status) : undefined, reload };
}

const PLAIN: Record<string, string> = {
  WALLET_IN_USE: 'This key is already linked to another account. Create a new key for this one.',
  INVALID_CHALLENGE: 'That took too long. Try again.',
  INVALID_SIGNATURE: 'The signature did not match. Try again.',
  WALLET_NOT_LINKED: 'You need a signing key before you can accept.',
  WALLET_MISMATCH: 'The key here is not the one linked to your account. Restore your backup or create a new key.',
  NO_PENDING_HANDOFF: 'This offer is no longer open. Ask the sender to offer the piece again.',
  NOT_RECIPIENT: 'This piece is now offered to someone else.',
  ROLE_CHANGED: 'Your kind of account has changed since the offer. Ask the sender to offer the piece again.',
  HANDOFF_IN_PROGRESS: 'The handoff is already signed and is being recorded. This takes a few minutes.',
  CONCURRENT_CHANGE: 'Something changed on this piece just now. Check it and try again.',
  CHAIN_ERROR: 'Your signature could not be recorded. Try again in a few minutes.',
  NOT_OWNER: 'You no longer hold this piece.',
  UNKNOWN_RECIPIENT: 'There is no account with this ID. Check it with the person you are sending to.',
  ROLE_ORDER: 'This business cannot receive the piece from you. Pieces move from weaver to dye house to wholesaler to retailer.',
  FILE_TOO_LARGE: 'This photo is larger than 10 MB. Choose a smaller one.',
  BODY_TOO_LARGE: 'This photo is larger than 10 MB. Choose a smaller one.',
  UNSUPPORTED_TYPE: 'This file is not a photo we can read. Use a JPEG, PNG or WebP photo.',
  INVALID_IMAGE: 'This photo could not be read. Take it again or choose another.',
  BUSY: 'Many photos are being checked right now. Try again in a minute.',
  RATE_LIMITED: 'Too many tries at once. Wait a minute, then try again.',
};

export const loadProblem = (status?: number) =>
  status ? 'This could not be loaded. Try again in a minute.' : 'No connection. Check your internet and try again.';

/** What went wrong and what to do next, in plain words. */
export function explain(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return 'You have been logged out. Log in and try again.';
    return PLAIN[err.code] ?? (err.status >= 500 ? 'This did not go through. Try again in a minute.' : 'This did not work. Reload the page and try again.');
  }
  if (err instanceof TypeError) return 'No connection. Check your internet and try again.'; // fetch, or a script that did not load
  if (err instanceof Error && !('code' in err)) return err.message;
  // Wallets reject with {code, message}; 4001 is the user saying no.
  return (err as { code?: number })?.code === 4001 ? 'You cancelled the signature.' : 'Your wallet app could not sign. Open it and try again.';
}

/** For useAction, which shows the error's message as it is. */
export const plainly = <T,>(work: Promise<T>) => work.catch((err) => Promise.reject(new Error(explain(err))));
