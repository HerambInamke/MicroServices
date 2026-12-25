package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/codenotary/immudb/pkg/api/schema"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/emptypb"
)

type fakeStore struct {
	pieces map[string]Piece
	events map[string][]Event
	outbox map[string]Outgoing // store key -> event
	lease  lease
}

func (f *fakeStore) HoldLease(_ context.Context, owner string, ttl time.Duration) (bool, error) {
	if f.lease.Owner != owner && time.Now().Before(f.lease.Until) {
		return false, nil
	}
	f.lease = lease{Owner: owner, Until: time.Now().Add(ttl)}
	return true, nil
}

func newFakeStore() *fakeStore {
	return &fakeStore{pieces: map[string]Piece{}, events: map[string][]Event{}, outbox: map[string]Outgoing{}}
}

func (f *fakeStore) Create(_ context.Context, p Piece, first Event, out Outgoing) error {
	if _, ok := f.pieces[p.ID]; ok {
		return errors.New("exists")
	}
	f.pieces[p.ID] = p
	f.events[p.ID] = []Event{first}
	f.outbox[string(outboxKey(p.ID, first.Index))] = out
	return nil
}

func (f *fakeStore) Pending(_ context.Context, limit int) ([]Pending, error) {
	keys := make([]string, 0, len(f.outbox))
	for k := range f.outbox {
		keys = append(keys, k)
	}
	sort.Strings(keys) // immudb scans in key order too
	var out []Pending
	for _, k := range keys {
		if len(out) == limit {
			break
		}
		out = append(out, Pending{StoreKey: []byte(k), Outgoing: f.outbox[k]})
	}
	return out, nil
}

func (f *fakeStore) Sent(_ context.Context, storeKey []byte) error {
	delete(f.outbox, string(storeKey))
	return nil
}

// published lists the outbox as {topic, eventType, key}, in relay order.
func (f *fakeStore) published() []published {
	pending, _ := f.Pending(context.Background(), len(f.outbox))
	var out []published
	for _, p := range pending {
		var env struct{ EventType string }
		json.Unmarshal(p.Value, &env)
		out = append(out, published{p.Topic, env.EventType, p.Key})
	}
	return out
}

func (f *fakeStore) Get(_ context.Context, id string) (Piece, error) {
	p, ok := f.pieces[id]
	if !ok {
		return Piece{}, ErrNotFound
	}
	return p, nil
}

func (f *fakeStore) Update(_ context.Context, pp *Piece, e *Event, out *Outgoing) error {
	p := *pp
	cur, ok := f.pieces[p.ID]
	if !ok {
		return ErrNotFound
	}
	if cur.Rev != p.Rev {
		return ErrConflict
	}
	if e == nil && out != nil {
		f.outbox[string(offerKey(p))] = *out
	}
	if e != nil {
		if e.Index != len(f.events[p.ID]) {
			return errors.New("event index already written")
		}
		f.events[p.ID] = append(f.events[p.ID], *e)
		f.outbox[string(outboxKey(p.ID, e.Index))] = *out
	}
	p.Rev++
	pp.Rev = p.Rev
	f.pieces[p.ID] = p
	return nil
}

func (f *fakeStore) Mine(_ context.Context, userID string) (owned, incoming []Piece, err error) {
	for _, p := range f.pieces {
		if p.OwnerID == userID {
			owned = append(owned, p)
		}
		if p.Pending != nil && p.Pending.ToUserID == userID {
			incoming = append(incoming, p)
		}
	}
	return owned, incoming, nil
}

func (f *fakeStore) Accepting(_ context.Context) ([]Piece, error) {
	var out []Piece
	for _, p := range f.pieces {
		if p.Pending != nil && p.Pending.Claim != nil {
			out = append(out, p)
		}
	}
	return out, nil
}

type fakeUsers map[string]User

func (f fakeUsers) Get(_ context.Context, _, _, userID string) (User, error) {
	u, ok := f[userID]
	if !ok {
		return User{}, ErrNotFound
	}
	return u, nil
}

func (f *fakeStore) History(_ context.Context, id string) ([]Event, error) {
	return f.events[id], nil
}

type fakeChain struct {
	recorded map[[32]byte]string
	pieces   map[[32]byte][]ChainEvent
	fail     bool
	lost     bool // records, but the caller never hears back
}

func (f *fakeChain) Record(_ context.Context, pieceID [32]byte, role string, dataHash [32]byte, sig []byte) (string, error) {
	if f.fail {
		return "", errors.New("rpc down")
	}
	if tx, ok := f.recorded[dataHash]; ok {
		return tx, nil
	}
	actor, _, err := recoverSigner(dataHash, hexutil.Encode(sig))
	if err != nil {
		return "", err
	}
	tx := "0xtx" + strconv.Itoa(len(f.recorded)+1)
	f.recorded[dataHash] = tx
	f.pieces[pieceID] = append(f.pieces[pieceID], ChainEvent{Actor: actor, Role: role, DataHash: dataHash})
	if f.lost {
		return "", errUnconfirmed
	}
	return tx, nil
}

func (f *fakeChain) History(_ context.Context, pieceID [32]byte) ([]ChainEvent, error) {
	if f.fail {
		return nil, errors.New("rpc down")
	}
	return f.pieces[pieceID], nil
}

type published struct{ topic, eventType, key string }

func newTestServer() (*Server, *fakeStore) {
	st := newFakeStore()
	chain := &fakeChain{recorded: map[[32]byte]string{}, pieces: map[[32]byte][]ChainEvent{}}
	return &Server{store: st, users: fakeUsers{}, chain: chain}, st
}

func do(t *testing.T, s *Server, method, path, userID, role, body string) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest(method, path, bytes.NewBufferString(body))
	if userID != "" {
		req.Header.Set("X-User-Id", userID)
		req.Header.Set("X-User-Role", role)
	}
	rec := httptest.NewRecorder()
	s.routes().ServeHTTP(rec, req)
	var env map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("response is not JSON: %s", rec.Body.String())
	}
	return rec.Code, env
}

func TestRegisterPiece(t *testing.T) {
	s, st := newTestServer()
	code, env := do(t, s, "POST", "/pieces", "w1", "weaver", `{"productId":42,"description":"Banarasi silk"}`)
	if code != http.StatusCreated {
		t.Fatalf("want 201, got %d: %v", code, env)
	}
	data := env["data"].(map[string]any)
	id := data["id"].(string)
	if data["currentOwnerId"] != "w1" || data["currentOwnerRole"] != "weaver" || data["weaverId"] != "w1" || data["productId"] != float64(42) {
		t.Fatalf("unexpected piece: %v", data)
	}
	if evs := st.events[id]; len(evs) != 1 || evs[0].Type != "registered" || evs[0].UserID != "w1" {
		t.Fatalf("registration event not stored: %v", evs)
	}
	if sent := st.published(); len(sent) != 1 || sent[0] != (published{"piece.registered", "PieceRegistered", id}) {
		t.Fatalf("unexpected events: %v", sent)
	}
}

func TestRegisterRequiresWeaver(t *testing.T) {
	s, st := newTestServer()
	if code, _ := do(t, s, "POST", "/pieces", "", "", `{}`); code != http.StatusUnauthorized {
		t.Fatalf("no identity: want 401, got %d", code)
	}
	if code, _ := do(t, s, "POST", "/pieces", "r1", "retailer", `{}`); code != http.StatusForbidden {
		t.Fatalf("retailer: want 403, got %d", code)
	}
	if sent := st.published(); len(sent) != 0 {
		t.Fatalf("no event expected, got %v", sent)
	}
}

func TestRegisterValidatesBody(t *testing.T) {
	s, _ := newTestServer()
	if code, _ := do(t, s, "POST", "/pieces", "w1", "weaver", `not json`); code != http.StatusBadRequest {
		t.Fatalf("bad JSON: want 400, got %d", code)
	}
	if code, _ := do(t, s, "POST", "/pieces", "w1", "weaver", `{"productId":"p1"}`); code != http.StatusBadRequest {
		t.Fatalf("string productId: want 400, got %d", code)
	}
	if code, _ := do(t, s, "POST", "/pieces", "w1", "weaver", `{"productId":-1}`); code != http.StatusBadRequest {
		t.Fatalf("negative productId: want 400, got %d", code)
	}
	long := `{"description":"` + string(bytes.Repeat([]byte("x"), 1001)) + `"}`
	if code, _ := do(t, s, "POST", "/pieces", "w1", "weaver", long); code != http.StatusBadRequest {
		t.Fatalf("long description: want 400, got %d", code)
	}
	hindi := `{"description":"` + strings.Repeat("स", 1000) + `"}` // 3 bytes each
	if code, _ := do(t, s, "POST", "/pieces", "w1", "weaver", hindi); code != http.StatusCreated {
		t.Fatalf("1000 non-ASCII characters: want 201, got %d", code)
	}
}

func TestGetPieceIsPublic(t *testing.T) {
	s, _ := newTestServer()
	_, env := do(t, s, "POST", "/pieces", "w1", "weaver", `{}`)
	id := env["data"].(map[string]any)["id"].(string)

	code, env := do(t, s, "GET", "/pieces/"+id, "", "", "")
	if code != http.StatusOK || env["data"].(map[string]any)["id"] != id {
		t.Fatalf("want 200 with the piece, got %d: %v", code, env)
	}
	if code, _ := do(t, s, "GET", "/pieces/nope", "", "", ""); code != http.StatusNotFound {
		t.Fatalf("unknown piece: want 404, got %d", code)
	}
}

// Runs against a real immudb when TEST_IMMUDB_HOST is set (e.g. localhost with the compose stack up).
func TestImmuStore(t *testing.T) {
	host := os.Getenv("TEST_IMMUDB_HOST")
	if host == "" {
		t.Skip("TEST_IMMUDB_HOST not set")
	}
	ctx := context.Background()
	st, err := newImmuStore(ctx, host, "immudb", "immudb", "defaultdb")
	if err != nil {
		t.Fatal(err)
	}
	p := Piece{ID: uuid.NewString(), WeaverID: "w1", OwnerID: "w1", OwnerRole: "weaver", EventCount: 1, CreatedAt: time.Now().UTC()}
	registered := newOutgoing("piece.registered", "PieceRegistered", p.ID, map[string]any{"pieceId": p.ID})
	if err := st.Create(ctx, p, Event{Type: "registered", Role: "weaver", UserID: "w1"}, registered); err != nil {
		t.Fatal(err)
	}
	if err := st.Create(ctx, p, Event{}, registered); err == nil {
		t.Fatal("creating the same piece twice must fail")
	}
	got, err := st.Get(ctx, p.ID)
	if err != nil || got.ID != p.ID || got.OwnerID != "w1" {
		t.Fatalf("get: %v %v", got, err)
	}
	p.OwnerID, p.Rev = "d1", got.Rev
	handoff := newOutgoing("piece.handoff.signed", "PieceHandoffSigned", p.ID, map[string]any{"pieceId": p.ID})
	if err := st.Update(ctx, &p, &Event{Index: 1, Type: "handoff", UserID: "d1"}, &handoff); err != nil {
		t.Fatal(err)
	}
	if err := st.Update(ctx, &p, &Event{Index: 1, Type: "handoff", UserID: "x"}, &handoff); err == nil {
		t.Fatal("an event index must not be written twice")
	}
	// The outbox holds this piece's two events in history order (other runs may have left their own).
	mine := func() []Pending {
		all, err := st.Pending(ctx, 1000)
		if err != nil {
			t.Fatal(err)
		}
		var out []Pending
		for _, e := range all {
			if strings.HasPrefix(string(e.StoreKey), "outbox:"+p.ID+":") {
				out = append(out, e)
			}
		}
		return out
	}
	if pending := mine(); len(pending) != 2 || string(pending[0].Value) != string(registered.Value) || string(pending[1].Value) != string(handoff.Value) {
		t.Fatalf("outbox: %+v", pending)
	}
	if err := st.Sent(ctx, outboxKey(p.ID, 0)); err != nil {
		t.Fatal(err)
	}
	if pending := mine(); len(pending) != 1 || pending[0].Topic != "piece.handoff.signed" {
		t.Fatalf("sent entry still pending: %+v", pending)
	}
	if err := st.Sent(ctx, outboxKey(p.ID, 1)); err != nil {
		t.Fatal(err)
	}
	if got, _ := st.Get(ctx, p.ID); got.OwnerID != "d1" {
		t.Fatalf("update not applied: %+v", got)
	}
	if evs, err := st.History(ctx, p.ID); err != nil || len(evs) != 2 || evs[0].Type != "registered" || evs[1].UserID != "d1" {
		t.Fatalf("history: %+v (%v)", evs, err)
	}
	// A third event and a page of 2 make History read a full page, a short page, and stitch them in order.
	defer func(n uint64) { historyPage = n }(historyPage)
	historyPage = 2
	p.OwnerID = "r1"
	if err := st.Update(ctx, &p, &Event{Index: 2, Type: "handoff", UserID: "r1"}, &handoff); err != nil {
		t.Fatal(err)
	}
	if err := st.Sent(ctx, outboxKey(p.ID, 2)); err != nil {
		t.Fatal(err)
	}
	if evs, err := st.History(ctx, p.ID); err != nil || len(evs) != 3 || evs[0].Type != "registered" || evs[1].UserID != "d1" || evs[2].UserID != "r1" {
		t.Fatalf("paged history: %+v (%v)", evs, err)
	}
	historyPage = 1 // pages of one, ending on an empty page
	if evs, err := st.History(ctx, p.ID); err != nil || len(evs) != 3 || evs[2].UserID != "r1" {
		t.Fatalf("paged history (1): %+v (%v)", evs, err)
	}
	if err := st.Update(ctx, &Piece{ID: uuid.NewString()}, nil, nil); err == nil {
		t.Fatal("updating a missing piece must fail")
	}
	if _, err := st.Get(ctx, uuid.NewString()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing piece: want ErrNotFound, got %v", err)
	}
}

// barrierStore holds every Get until both requests have read the piece, so both act on the same state.
type barrierStore struct {
	Store
	read *sync.WaitGroup
}

func (b barrierStore) Get(ctx context.Context, id string) (Piece, error) {
	p, err := b.Store.Get(ctx, id)
	b.read.Done()
	b.read.Wait()
	return p, err
}

// hookChain runs before ahead of every Record, i.e. after accept has claimed the offer.
type hookChain struct {
	Chain
	before func()
}

func (h hookChain) Record(ctx context.Context, pieceID [32]byte, role string, dataHash [32]byte, sig []byte) (string, error) {
	h.before()
	return h.Chain.Record(ctx, pieceID, role, dataHash, sig)
}

// immuHandoff is a piece registered by w1 in a real immudb (TEST_IMMUDB_HOST), with a Server on top of it.
type immuHandoff struct {
	st      *immuStore
	s       *Server
	pieceID string
	dyeKey  *ecdsa.PrivateKey
}

func newImmuHandoff(t *testing.T) *immuHandoff {
	t.Helper()
	host := os.Getenv("TEST_IMMUDB_HOST")
	if host == "" {
		t.Skip("TEST_IMMUDB_HOST not set")
	}
	ctx := context.Background()
	st, err := newImmuStore(ctx, host, "immudb", "immudb", "defaultdb")
	if err != nil {
		t.Fatal(err)
	}
	p := Piece{ID: uuid.NewString(), WeaverID: "w1", OwnerID: "w1", OwnerRole: "weaver", EventCount: 1, CreatedAt: time.Now().UTC()}
	if err := st.Create(ctx, p, Event{Type: "registered", Role: "weaver", UserID: "w1"}, newOutgoing("piece.registered", "PieceRegistered", p.ID, map[string]any{})); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		pending, _ := st.Pending(ctx, 1000)
		for _, e := range pending {
			if e.Key == p.ID {
				st.Sent(ctx, e.StoreKey)
			}
		}
	})
	key, _ := crypto.GenerateKey()
	users := fakeUsers{
		"w1": {ID: "w1", Role: "weaver"},
		"d1": {ID: "d1", Role: "dye-house", WalletAddress: crypto.PubkeyToAddress(key.PublicKey).Hex()},
		"h1": {ID: "h1", Role: "wholesaler"},
	}
	chain := &fakeChain{recorded: map[[32]byte]string{}, pieces: map[[32]byte][]ChainEvent{}}
	return &immuHandoff{st: st, s: &Server{store: st, users: users, chain: chain}, pieceID: p.ID, dyeKey: key}
}

// race sends both requests through their own Server (one per replica, sharing immudb) once both have read the piece,
// and returns the status codes sorted.
func (f *immuHandoff) race(reqs ...*http.Request) []int {
	read := &sync.WaitGroup{}
	read.Add(len(reqs))
	var wg sync.WaitGroup
	codes := make([]int, len(reqs))
	for i, req := range reqs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			s := &Server{store: barrierStore{f.st, read}, users: f.s.users, chain: f.s.chain}
			rec := httptest.NewRecorder()
			s.routes().ServeHTTP(rec, req)
			codes[i] = rec.Code
		}()
	}
	wg.Wait()
	sort.Ints(codes)
	return codes
}

func authedReq(path, userID, role, body string) *http.Request {
	req := httptest.NewRequest("POST", path, strings.NewReader(body))
	req.Header.Set("X-User-Id", userID)
	req.Header.Set("X-User-Role", role)
	return req
}

// Two replicas offering the same piece at once: exactly one commits, the other gets 409.
func TestConcurrentHandoffsOneWins(t *testing.T) {
	f := newImmuHandoff(t)
	path := "/pieces/" + f.pieceID + "/handoffs"
	codes := f.race(authedReq(path, "w1", "weaver", `{"toUserId":"d1"}`), authedReq(path, "w1", "weaver", `{"toUserId":"h1"}`))
	if codes[0] != http.StatusCreated || codes[1] != http.StatusConflict {
		t.Fatalf("want one 201 and one 409, got %v", codes)
	}
	if got, err := f.st.Get(context.Background(), f.pieceID); err != nil || got.Pending == nil {
		t.Fatalf("the winning offer was not stored: %+v (%v)", got, err)
	}
}

func (f *immuHandoff) offer(t *testing.T, to string) string {
	t.Helper()
	code, env := do(t, f.s, "POST", "/pieces/"+f.pieceID+"/handoffs", "w1", "weaver", `{"toUserId":"`+to+`"}`)
	if code != http.StatusCreated {
		t.Fatalf("offer: want 201, got %d: %v", code, env)
	}
	return env["data"].(map[string]any)["pendingHandoff"].(map[string]any)["dataHash"].(string)
}

// Two replicas accepting the same offer at once: one claims it and mirrors the handoff, the other gets 409.
func TestConcurrentAcceptsOneWins(t *testing.T) {
	f := newImmuHandoff(t)
	body := `{"signature":"` + personalSign(t, f.dyeKey, f.offer(t, "d1")) + `"}`
	path := "/pieces/" + f.pieceID + "/handoffs/accept"
	codes := f.race(authedReq(path, "d1", "dye-house", body), authedReq(path, "d1", "dye-house", body))
	if codes[0] != http.StatusOK || codes[1] != http.StatusConflict {
		t.Fatalf("want one 200 and one 409, got %v", codes)
	}
	if evs, err := f.st.History(context.Background(), f.pieceID); err != nil || len(evs) != 2 {
		t.Fatalf("want the handoff mirrored once: %+v (%v)", evs, err)
	}
}

// Once accept has claimed the offer, the owner cannot redirect it while the tx is mined.
func TestRedirectDuringAcceptConflicts(t *testing.T) {
	f := newImmuHandoff(t)
	body := `{"signature":"` + personalSign(t, f.dyeKey, f.offer(t, "d1")) + `"}`
	redirect := 0
	f.s.chain = hookChain{Chain: f.s.chain, before: func() {
		redirect, _ = do(t, f.s, "POST", "/pieces/"+f.pieceID+"/handoffs", "w1", "weaver", `{"toUserId":"h1"}`)
	}}
	if code, env := do(t, f.s, "POST", "/pieces/"+f.pieceID+"/handoffs/accept", "d1", "dye-house", body); code != http.StatusOK {
		t.Fatalf("accept: want 200, got %d: %v", code, env)
	}
	if redirect != http.StatusConflict {
		t.Fatalf("redirect during accept: want 409, got %d", redirect)
	}
	if got, err := f.st.Get(context.Background(), f.pieceID); err != nil || got.OwnerID != "d1" || got.Pending != nil {
		t.Fatalf("handoff not mirrored: %+v (%v)", got, err)
	}
}

// indexEntries lists the live index keys that point at a piece.
func indexEntries(t *testing.T, st *immuStore, pieceID string) []string {
	t.Helper()
	var keys []string
	for _, prefix := range []string{"owned:", "offered:", "accepting:"} {
		list, err := st.c.Scan(context.Background(), &schema.ScanRequest{Prefix: []byte(prefix), Limit: 1000})
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range list.Entries {
			if string(e.Value) == pieceID {
				keys = append(keys, string(e.Key))
			}
		}
	}
	return keys
}

func ids(pieces []Piece) string {
	out := []string{}
	for _, p := range pieces {
		out = append(out, p.ID)
	}
	return strings.Join(out, ",")
}

// The index follows a piece through offer, redirect, withdrawal and handoff, leaving no old entries behind.
func TestImmuMine(t *testing.T) {
	f := newImmuHandoff(t)
	ctx := context.Background()
	expect := func(step string, want ...string) {
		t.Helper()
		got := indexEntries(t, f.st, f.pieceID)
		ok := len(got) == len(want)
		for i := 0; ok && i < len(want); i++ {
			ok = strings.HasPrefix(got[i], want[i])
		}
		if !ok {
			t.Fatalf("%s: want index %v, got %v", step, want, got)
		}
	}
	expect("registered", "owned:w1:")
	f.offer(t, "h1")
	expect("offered", "owned:w1:", "offered:h1:")
	f.offer(t, "d1")
	expect("redirected", "owned:w1:", "offered:d1:")
	if code, env := do(t, f.s, "DELETE", "/pieces/"+f.pieceID+"/handoffs", "w1", "weaver", ""); code != http.StatusOK {
		t.Fatalf("withdraw: %d %v", code, env)
	}
	expect("withdrawn", "owned:w1:")
	hash := f.offer(t, "d1")
	if _, incoming, err := f.st.Mine(ctx, "d1"); err != nil || !strings.Contains(ids(incoming), f.pieceID) {
		t.Fatalf("offer missing from the recipient's list: %v (%v)", ids(incoming), err)
	}
	f.s.chain = hookChain{Chain: f.s.chain, before: func() {
		expect("accepting", "owned:w1:", "offered:d1:", "accepting:")
		if claimed, err := f.st.Accepting(ctx); err != nil || !strings.Contains(ids(claimed), f.pieceID) {
			t.Errorf("claimed piece not listed: %v (%v)", ids(claimed), err)
		}
	}}
	if code, env := do(t, f.s, "POST", "/pieces/"+f.pieceID+"/handoffs/accept", "d1", "dye-house", `{"signature":"`+personalSign(t, f.dyeKey, hash)+`"}`); code != http.StatusOK {
		t.Fatalf("accept: %d %v", code, env)
	}
	expect("handed off", "owned:d1:")

	// Offer events: one per offer, in order, between the registration's and the handoff's.
	pending, err := f.st.Pending(ctx, 1000)
	if err != nil {
		t.Fatal(err)
	}
	var topics []string
	for _, e := range pending {
		if e.Key == f.pieceID {
			topics = append(topics, e.Topic+" "+toUser(t, e.Outgoing))
		}
	}
	if got := strings.Join(topics, ", "); got != "piece.registered , piece.handoff.offered h1, piece.handoff.offered d1, piece.handoff.offered d1, piece.handoff.signed d1" {
		t.Fatalf("outbox order: %s", got)
	}

	// A history entry is not a piece.
	if _, err := f.st.Get(ctx, f.pieceID+":event:000000"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("history entry read as a piece: %v", err)
	}
}

func toUser(t *testing.T, o Outgoing) string {
	t.Helper()
	var env struct{ Payload struct{ ToUserID string } }
	if err := json.Unmarshal(o.Value, &env); err != nil {
		t.Fatal(err)
	}
	return env.Payload.ToUserID
}

// Pieces written before the index existed get it on startup, newest first, and a second run writes nothing.
func TestImmuBackfillIndex(t *testing.T) {
	f := newImmuHandoff(t)
	ctx := context.Background()
	owner, to := uuid.NewString(), uuid.NewString()
	now := time.Now().UTC()
	older := Piece{ID: uuid.NewString(), OwnerID: owner, OwnerRole: "weaver", EventCount: 1, CreatedAt: now.Add(-time.Hour)}
	newer := Piece{ID: uuid.NewString(), OwnerID: owner, OwnerRole: "weaver", EventCount: 1, CreatedAt: now, Pending: &Offer{FromUserID: owner, ToUserID: to, OfferedAt: now}}
	for _, p := range []Piece{newer, older} {
		pb, _ := json.Marshal(p)
		eb, _ := json.Marshal(Event{Type: "registered"})
		if _, err := f.st.c.SetAll(ctx, &schema.SetRequest{KVs: []*schema.KeyValue{{Key: pieceKey(p.ID), Value: pb}, {Key: eventKey(p.ID, 0), Value: eb}}}); err != nil {
			t.Fatal(err)
		}
	}
	defer func(n uint64) { historyPage = n }(historyPage)
	historyPage = 2 // force several pages
	if err := f.st.backfillIndex(ctx); err != nil {
		t.Fatal(err)
	}
	if owned, _, err := f.st.Mine(ctx, owner); err != nil || ids(owned) != newer.ID+","+older.ID {
		t.Fatalf("owned: %v (%v)", ids(owned), err)
	}
	if owned, incoming, err := f.st.Mine(ctx, to); err != nil || len(owned) != 0 || ids(incoming) != newer.ID {
		t.Fatalf("incoming: %v (%v)", ids(incoming), err)
	}
	before, err := f.st.c.CurrentState(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.st.backfillIndex(ctx); err != nil {
		t.Fatal(err)
	}
	if after, err := f.st.c.CurrentState(ctx); err != nil || after.TxId != before.TxId {
		t.Fatalf("second backfill wrote to immudb: tx %d -> %v (%v)", before.TxId, after, err)
	}
}

// Closing the session on the server is what an immudb restart does to us.
func TestImmuSessionLost(t *testing.T) {
	f := newImmuHandoff(t)
	other, err := newImmuStore(context.Background(), os.Getenv("TEST_IMMUDB_HOST"), "immudb", "immudb", "defaultdb")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.Pending(context.Background(), 1); sessionLost(err) || err != nil {
		t.Fatalf("live session: %v", err)
	}
	if _, err := other.c.GetServiceClient().CloseSession(context.Background(), &emptypb.Empty{}); err != nil {
		t.Fatal(err)
	}
	if _, err := other.Pending(context.Background(), 1); !sessionLost(err) {
		t.Fatalf("lost session not recognised: %v", err)
	}
	if _, err := f.st.Get(context.Background(), uuid.NewString()); sessionLost(err) {
		t.Fatal("a missing key is not a lost session")
	}
}

// Runs against a real immudb when TEST_IMMUDB_HOST is set.
func TestImmuLease(t *testing.T) {
	host := os.Getenv("TEST_IMMUDB_HOST")
	if host == "" {
		t.Skip("TEST_IMMUDB_HOST not set")
	}
	ctx := context.Background()
	st, err := newImmuStore(ctx, host, "immudb", "immudb", "defaultdb")
	if err != nil {
		t.Fatal(err)
	}
	a, b := uuid.NewString(), uuid.NewString()
	hold := func(owner string, ttl time.Duration, want bool) {
		t.Helper()
		if got, err := st.HoldLease(ctx, owner, ttl); err != nil || got != want {
			t.Fatalf("HoldLease(%s): got %v (%v), want %v", owner[:8], got, err, want)
		}
	}
	hold(a, 300*time.Millisecond, true)
	hold(b, time.Second, false)         // a's lease is live
	hold(a, 300*time.Millisecond, true) // renew
	time.Sleep(400 * time.Millisecond)
	hold(b, time.Second, true) // a's lease lapsed
	hold(a, time.Second, false)
	hold(b, time.Millisecond, true) // release for other runs
	time.Sleep(5 * time.Millisecond)

	// Two replicas racing for a free lease: exactly one wins.
	var wins int32
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if ok, err := st.HoldLease(ctx, uuid.NewString(), 500*time.Millisecond); err == nil && ok {
				atomic.AddInt32(&wins, 1)
			}
		}()
	}
	wg.Wait()
	if wins != 1 {
		t.Fatalf("%d replicas took the same lease", wins)
	}
	time.Sleep(600 * time.Millisecond) // let it lapse for other runs
}
