import { beforeEach, expect, test, vi } from 'vitest';
import { verifyMessage, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { ApiError } from './api';
import { backupText, createKey, deviceKeys, explain, keyState, linkWallet, restoreKey, signHandoff, unlinkKey } from './signing';

const HASH = `0x${'5e'.repeat(32)}` as Hex;
const CHALLENGE = 'Provenance wallet link\nUser: ü';
let me: { id: string; walletAddress: string };
let loseLinkAnswer = false;
const server = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', async (original) => ({ ...(await original<object>()), api: server.api }));

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
  vi.stubGlobal('window', {});
  me = { id: 'u1', walletAddress: '' };
  loseLinkAnswer = false;
  server.api.mockReset().mockImplementation(async (_method: string, path: string, body: any) => {
    if (path === '/auth/me') return { ...me };
    if (path === '/auth/wallet/challenge') return { message: CHALLENGE };
    if (path === '/auth/wallet/unlink') return void (me.walletAddress = '');
    if (!(await verifyMessage({ address: body.address, message: body.message, signature: body.signature }))) throw new ApiError(400, 'INVALID_SIGNATURE', '');
    me.walletAddress = body.address.toLowerCase();
    if (loseLinkAnswer) throw new TypeError('Failed to fetch');
  });
});

test('a device key signs the raw bytes of the hash, not its text', async () => {
  await createKey('u1');
  const signature = (await signHandoff('u1', HASH)) as Hex;
  const address = me.walletAddress as Hex;
  expect(await verifyMessage({ address, message: { raw: HASH }, signature })).toBe(true);
  expect(await verifyMessage({ address, message: HASH, signature })).toBe(false);
});

test('two accounts on one device keep separate keys', async () => {
  await createKey('u1');
  const first = me.walletAddress;
  me = { id: 'u2', walletAddress: '' };
  await createKey('u2');
  expect(Object.keys(deviceKeys('u1'))).toEqual([first]);
  expect(Object.keys(deviceKeys('u2'))).toEqual([me.walletAddress]);
  await expect(signHandoff('u1', HASH)).rejects.toThrow('different account');
});

test('a key that is not the linked one is refused before anything is signed', async () => {
  await createKey('u1');
  me.walletAddress = privateKeyToAccount(generatePrivateKey()).address.toLowerCase();
  expect(await keyState('u1', me.walletAddress)).toBe('missing');
  const request = vi.fn(async (_: { method: string }) => ['0x' + '1'.repeat(40)]);
  vi.stubGlobal('window', { ethereum: { request } });
  await expect(signHandoff('u1', HASH)).rejects.toThrow('not the one linked');
  expect(request.mock.calls.map(([a]) => a.method)).toEqual(['eth_requestAccounts']);
});

test('a browser wallet is given the hash as hex, then the address', async () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const request = vi.fn(async ({ method, params }: { method: string; params?: any[] }) =>
    method === 'personal_sign' ? account.signMessage({ message: { raw: params![0] } }) : [account.address]);
  vi.stubGlobal('window', { ethereum: { request } });
  await linkWallet('u1'); // the server double verifies the challenge as text
  expect(await keyState('u1', me.walletAddress)).toBe('wallet');
  const signature = (await signHandoff('u1', HASH)) as Hex;
  expect(request).toHaveBeenLastCalledWith({ method: 'personal_sign', params: [HASH, me.walletAddress] });
  expect(await verifyMessage({ address: account.address, message: { raw: HASH }, signature })).toBe(true);
});

test('replacing keeps the old key, and a lost link answer is re-read', async () => {
  await createKey('u1');
  loseLinkAnswer = true;
  await createKey('u1');
  expect(Object.keys(deviceKeys('u1'))).toHaveLength(2);
  expect(await keyState('u1', me.walletAddress)).toBe('device');
});

test('a backup restores on another device, for its own account only', async () => {
  await createKey('u1');
  const backup = backupText('u1', me.walletAddress);
  localStorage.removeItem('signing-keys:u1');
  await restoreKey('u1', backup);
  expect(await keyState('u1', me.walletAddress)).toBe('device');
  me = { id: 'u2', walletAddress: '' };
  await expect(restoreKey('u2', backup)).rejects.toThrow('another account');
  await expect(restoreKey('u2', 'null')).rejects.toThrow('not a signing key backup');
});

test('unlinking removes the key from the device', async () => {
  await createKey('u1');
  await unlinkKey('u1');
  expect(me.walletAddress).toBe('');
  expect(deviceKeys('u1')).toEqual({});
});

test('errors are explained without service wording', () => {
  expect(explain(new ApiError(409, 'WALLET_NOT_LINKED', 'link a wallet'))).toBe('You need a signing key before you can accept.');
  expect(explain(new ApiError(504, 'UPSTREAM_TIMEOUT', 'x'))).toContain('Try again');
  expect(explain({ code: 4001, message: 'User rejected' })).toBe('You cancelled the signature.');
});
