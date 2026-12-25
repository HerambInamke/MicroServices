# business-profile

Node/Express · port **8082** · Mongo `business_profiles`.

One business profile per user: name, GSTIN (format-checked and upper-cased), business type, certifications and images.

- `businessType` is always the caller's verified role; a value in the body is ignored.
- `images` (max 20) and a certification's `documentUrl` must be `http(s)` addresses or `/api/v1/media/{id}/content`.
- GSTIN and certifications (max 50) are self-declared: nobody has verified them, so a UI must say so. A GSTIN is public
  information in India, which is why the profile shows it.

## Endpoints

| Method & path | Who |
|---|---|
| `POST /profiles` | caller creates their own (409 if one exists; `userId` always comes from the token) |
| `GET /profiles?businessType=&q=&page=&limit=` (`q` max 100 characters) | public |
| `GET /profiles/:userId` | public |
| `PATCH /profiles/:userId` | owner |
| `POST /profiles/:userId/certifications` `{name, issuer?, documentUrl?}` | owner |

## Configuration

`MONGO_URL`, `PORT`.

## Tests

```bash
MONGO_URL="mongodb://root:rootpassword@localhost:27017/bp_test?authSource=admin&directConnection=true" npm test   # throwaway database
```
