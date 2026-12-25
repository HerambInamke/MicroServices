# auth-identity

Go · port **8081** · Postgres `auth_db`.

Accounts, roles, JWTs and wallet linking. Roles: `weaver`, `dye-house`, `wholesaler`, `retailer`, `admin`.
Passwords are bcrypt-hashed. Access tokens are short-lived HS256 JWTs. Refresh tokens are tracked by id in
Postgres, revoked when used (rotation) or on logout, and deleted after they expire. Emails are stored in lowercase and
matched in any letter case; mixed-case accounts from before that keep working. A role change reaches the user's access
token at its next refresh, at most 15 minutes later; changing roles itself checks the caller's current role. An admin is seeded from `ADMIN_EMAIL` / `ADMIN_PASSWORD` on start.

## Endpoints

| Method & path | Who |
|---|---|
| `POST /auth/signup` `{email, password, role, phone?}` | public (role cannot be admin) |
| `POST /auth/login` → `{accessToken, refreshToken}` | public |
| `POST /auth/refresh`, `POST /auth/logout` | public / caller |
| `GET /auth/me` | caller |
| `POST /auth/wallet/challenge` `{address}` → `{message, expiresAt}` | caller |
| `POST /auth/wallet/link` `{address, message, signature}`, `DELETE /auth/wallet/unlink` | caller (the ledger checks handoff signatures against this wallet) |

Linking proves ownership: the wallet must `personal_sign` the challenge message (valid 5 minutes, bound to the
caller and the address by an HMAC from `JWT_SECRET`). Nothing is stored for a challenge; reusing one before it
expires only re-links the same wallet to the same user.
| `GET /users/:id` → `{id, role, walletAddress}` | other services only (chat, provenance-ledger), with the caller's identity; the gateway does not route it. No email or phone |
| `PATCH /users/:id/role` | admin |

## Configuration

`DB_URL` (Postgres), `JWT_SECRET` (must equal the gateway's; under 32 characters logs a warning), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `PORT`.
SQL migrations in `migrations/` run on start.

## Tests

```bash
go test ./...                                  # handlers with an in-memory store
TEST_DB_URL=postgres://... go test ./...       # plus the Postgres store and migrations
```
