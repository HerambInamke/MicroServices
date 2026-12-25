# provenance-ledger

Go · port **8086** · immudb + EVM chain (`ProvenanceRegistry` in `contracts/`).

Chain of custody for individual pieces. A handoff takes two steps:
1. The current owner offers the piece to the next user.
2. That user accepts by signing (`personal_sign`) the returned `pendingHandoff.dataHash` with the wallet linked
   to their account.

The service checks the signature, appends the event to immudb (tamper-evident, fast to read), and records the
hash on-chain through a relayer account. Records are idempotent, so a retry never double-records.

An accept is stored before the chain write. If the outcome is unknown (the chain is slow, the service restarts), the
offer stays `accepting: true` and the service finishes it by itself within a few minutes. Meanwhile accept answers 504
`CHAIN_PENDING` once, then 409 `HANDOFF_IN_PROGRESS`; clients should re-read the piece, also after a gateway 504. If
nothing was sent, accept answers 502 `CHAIN_ERROR`, the offer is open again and the same request can be repeated.

## Endpoints

| Method & path | Who |
|---|---|
| `POST /pieces` `{productId, description}` | weaver |
| `GET /pieces/mine` → `{owned, incoming}` | any user: pieces they own, and pieces offered to them (newest 500 of each) |
| `GET /pieces/:id`, `GET /pieces/:id/history` | public; `pendingHandoff` only for the owner and the offered recipient |
| `GET /pieces/:id/verify` | public: compares immudb history with the chain, including that the people named are the ones who signed. 502 `CHAIN_ERROR` means "could not check", not a mismatch; `onChainCount < mirroredCount` means "not confirmed on-chain" (a reset or lagging chain looks like this too) |
| `POST /pieces/:id/handoffs` `{toUserId}` | current owner; replaces an earlier offer |
| `DELETE /pieces/:id/handoffs` | current owner: withdraws the offer (409 once the recipient has signed) |
| `POST /pieces/:id/handoffs/accept` `{signature}` | the offered recipient |

## Events

Publishes `piece.registered`, `piece.handoff.offered` (`pieceId, fromUserId, toUserId`) and `piece.handoff.signed`
(`pieceId, fromUserId, toUserId, role, ...`).

Events go through an outbox in immudb: each one is written as `outbox:{pieceId}:{index}` in the same `SetAll` as
the history entry it describes, and a relay goroutine sends them to Kafka (per piece in history order) and logically
deletes each once acknowledged. An event is never lost to a Kafka outage; delivery is at least once with a stable `eventId`.
An offer is not a history entry: its event is `outbox:{pieceId}:{last index}:offer:{immudb tx it replaces}`, which sorts
between the last entry's event and the next one's.

## Lookup keys

`owned:{userId}:{createdAt}:{pieceId}`, `offered:{userId}:{offeredAt}:{pieceId}` and `accepting:{pieceId}` change in the
same transaction as the piece. Every start adds the ones missing for older pieces before serving. If immudb restarts, the
service exits so its restart policy brings it back with a new session.

## Configuration

`IMMUDB_HOST`, `IMMUDB_USER`, `IMMUDB_PASSWORD`, `IMMUDB_DB`, `CHAIN_RPC_URL`, `RELAYER_KEY`, `CONTRACT_ADDRESS`,
`CONTRACT_DEPLOY_BLOCK` (optional, default 0; the block chain-log lookups start from), `AUTH_URL` (looks up linked wallets), `KAFKA_BROKERS`, `PORT`. The contract ABI is embedded as `registry.abi.json`.

## Tests

```bash
go test ./...                                                                  # fakes only
TEST_IMMUDB_HOST=localhost TEST_CHAIN_RPC_URL=http://localhost:8545 go test ./...  # plus real immudb and Anvil with the registry deployed
```
