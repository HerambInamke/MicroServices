package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/codenotary/immudb/pkg/api/schema"
	immu "github.com/codenotary/immudb/pkg/client"
)

var ErrNotFound = errors.New("not found")

// ErrConflict means the piece changed after it was read, so the update was not applied.
var ErrConflict = errors.New("conflict")

type Piece struct {
	ID          string    `json:"id"`
	ProductID   int64     `json:"productId,omitempty"` // catalog product id; 0 when not linked
	Description string    `json:"description,omitempty"`
	WeaverID    string    `json:"weaverId"`
	OwnerID     string    `json:"currentOwnerId"`
	OwnerRole   string    `json:"currentOwnerRole"`
	EventCount  int       `json:"eventCount"`
	LastHash    string    `json:"lastDataHash,omitempty"`
	Pending     *Offer    `json:"pendingHandoff,omitempty"`
	CreatedAt   time.Time `json:"createdAt"`
	Rev         uint64    `json:"-"` // immudb tx that wrote the state read; Update fails with ErrConflict if it moved on
}

// Offer is a handoff the current owner has proposed and the receiver has not yet signed.
type Offer struct {
	FromUserID string    `json:"fromUserId"`
	ToUserID   string    `json:"toUserId"`
	Role       string    `json:"role"`
	DataHash   string    `json:"dataHash"` // what the receiver must personal_sign
	OfferedAt  time.Time `json:"offeredAt"`
	Accepting  bool      `json:"accepting,omitempty"` // the receiver's signed accept is on its way on-chain
	Claim      *Claim    `json:"claim,omitempty"`     // set with Accepting; never sent to clients (see view)
}

// Claim is the receiver's signed accept, stored before the chain write so resumeAccepts can finish it.
type Claim struct {
	Signature string    `json:"signature"`
	At        time.Time `json:"at"`
}

type Event struct {
	Index        int       `json:"index"`
	Type         string    `json:"type"`
	Role         string    `json:"role"`
	UserID       string    `json:"userId"`
	ActorAddress string    `json:"actorAddress,omitempty"`
	DataHash     string    `json:"dataHash,omitempty"`
	TxHash       string    `json:"txHash,omitempty"`
	Timestamp    time.Time `json:"timestamp"`
}

// Pending is an outbox entry and the key it is stored under.
type Pending struct {
	StoreKey []byte
	Outgoing
}

type Store interface {
	// Create stores a new piece, its first history entry and that entry's event, in one transaction.
	Create(ctx context.Context, p Piece, first Event, out Outgoing) error
	Get(ctx context.Context, id string) (Piece, error)
	// Update replaces the piece state and, when set, appends history entry e and queues event out (required with e;
	// without it, out is an offer event) in the same transaction. It returns ErrConflict when the piece changed since
	// Get returned p, and on success moves p.Rev to the new transaction.
	Update(ctx context.Context, p *Piece, e *Event, out *Outgoing) error
	History(ctx context.Context, id string) ([]Event, error)
	// Mine lists the pieces userID owns and those with an open handoff offered to them, newest first, at most
	// mineLimit of each.
	Mine(ctx context.Context, userID string) (owned, incoming []Piece, err error)
	// Accepting lists pieces whose handoff has a stored Claim, i.e. is signed but not yet mirrored.
	Accepting(ctx context.Context) ([]Piece, error)
	// Pending lists unsent events, each piece's in history order. Sent removes one after Kafka acknowledged it.
	Pending(ctx context.Context, limit int) ([]Pending, error)
	Sent(ctx context.Context, storeKey []byte) error
	// HoldLease takes or renews the relay lease for owner until now+ttl. It returns false while another owner's
	// lease is still live, or when another owner took it concurrently.
	HoldLease(ctx context.Context, owner string, ttl time.Duration) (bool, error)
}

// immudb keys: piece:{id} holds the current piece state, piece:{id}:event:{n} each history entry, and
// outbox:{id}:{n} the Kafka event for entry n until the relay has sent it. indexKeys lists the lookup keys.
func pieceKey(id string) []byte { return []byte("piece:" + id) }

func eventKey(id string, n int) []byte { return []byte(fmt.Sprintf("piece:%s:event:%06d", id, n)) }

func outboxKey(id string, n int) []byte { return []byte(fmt.Sprintf("outbox:%s:%06d", id, n)) }

// offerKey holds an offer's event. It extends the last history entry's key, so it sorts after that entry's event and
// before the next one's. Rev is the state the offer replaces: only one update of it can commit, so keys are unique
// and successive offers sort in order.
func offerKey(p Piece) []byte {
	return []byte(fmt.Sprintf("%s:offer:%020d", outboxKey(p.ID, p.EventCount-1), p.Rev))
}

// mineLimit bounds each list Mine returns.
// shortcut: a user with more pieces sees only the newest; add a cursor to GET /pieces/mine when someone gets there.
const mineLimit = 500

// indexKeys are the lookup keys a piece in this state has; each holds the piece id. The time in them makes a
// descending scan newest first. Create and Update keep them in step with the piece.
func indexKeys(p Piece) []string {
	keys := []string{fmt.Sprintf("owned:%s:%020d:%s", p.OwnerID, p.CreatedAt.UnixNano(), p.ID)}
	if o := p.Pending; o != nil {
		keys = append(keys, fmt.Sprintf("offered:%s:%020d:%s", o.ToUserID, o.OfferedAt.UnixNano(), p.ID))
		if o.Claim != nil {
			keys = append(keys, "accepting:"+p.ID)
		}
	}
	return keys
}

type immuStore struct{ c immu.ImmuClient }

func newImmuStore(ctx context.Context, host, user, pass, db string) (*immuStore, error) {
	// The client keeps its verified-state file in Dir; it is what lets VerifiedGet detect tampering.
	c := immu.NewClient().WithOptions(immu.DefaultOptions().WithAddress(host).WithPort(3322).WithDir(os.TempDir()))
	if err := c.OpenSession(ctx, []byte(user), []byte(pass), db); err != nil {
		return nil, err
	}
	return &immuStore{c: c}, nil
}

func (s *immuStore) Create(ctx context.Context, p Piece, first Event, out Outgoing) error {
	pb, err := json.Marshal(p)
	if err != nil {
		return err
	}
	eb, err := json.Marshal(first)
	if err != nil {
		return err
	}
	ob, err := json.Marshal(out)
	if err != nil {
		return err
	}
	// One immudb transaction, so a piece never exists without its registration entry and its event.
	req := &schema.SetRequest{
		KVs: []*schema.KeyValue{
			{Key: pieceKey(p.ID), Value: pb}, {Key: eventKey(p.ID, first.Index), Value: eb}, {Key: outboxKey(p.ID, first.Index), Value: ob},
		},
		Preconditions: []*schema.Precondition{schema.PreconditionKeyMustNotExist(pieceKey(p.ID))},
	}
	for _, k := range indexKeys(p) {
		req.KVs = append(req.KVs, &schema.KeyValue{Key: []byte(k), Value: []byte(p.ID)})
	}
	_, err = s.c.SetAll(ctx, req)
	return err
}

func (s *immuStore) Update(ctx context.Context, p *Piece, e *Event, out *Outgoing) error {
	pb, err := json.Marshal(p)
	if err != nil {
		return err
	}
	// The state being replaced, to know which index keys go away. The precondition below keeps it current.
	entry, err := s.c.Get(ctx, pieceKey(p.ID))
	if err != nil {
		return err
	}
	if entry.Tx != p.Rev {
		return ErrConflict
	}
	var old Piece
	if err := json.Unmarshal(entry.Value, &old); err != nil {
		return err
	}
	req := &schema.SetRequest{
		KVs: []*schema.KeyValue{{Key: pieceKey(p.ID), Value: pb}},
		// Optimistic concurrency across replicas: of two writers that read the same state, only the first commits.
		Preconditions: []*schema.Precondition{
			schema.PreconditionKeyMustExist(pieceKey(p.ID)), schema.PreconditionKeyNotModifiedAfterTX(pieceKey(p.ID), p.Rev),
		},
	}
	had, has := indexKeys(old), indexKeys(*p)
	for _, k := range had {
		if !slices.Contains(has, k) {
			// The same logical delete Sent does, but inside this transaction.
			req.KVs = append(req.KVs, &schema.KeyValue{Key: []byte(k), Metadata: &schema.KVMetadata{Deleted: true}})
		}
	}
	for _, k := range has {
		if !slices.Contains(had, k) {
			req.KVs = append(req.KVs, &schema.KeyValue{Key: []byte(k), Value: []byte(p.ID)})
		}
	}
	outKey := offerKey(*p)
	if e != nil {
		eb, err := json.Marshal(e)
		if err != nil {
			return err
		}
		// History is append-only: an entry index is written once and never overwritten.
		req.KVs = append(req.KVs, &schema.KeyValue{Key: eventKey(p.ID, e.Index), Value: eb})
		req.Preconditions = append(req.Preconditions, schema.PreconditionKeyMustNotExist(eventKey(p.ID, e.Index)))
		outKey = outboxKey(p.ID, e.Index)
	}
	if out != nil {
		ob, err := json.Marshal(out)
		if err != nil {
			return err
		}
		req.KVs = append(req.KVs, &schema.KeyValue{Key: outKey, Value: ob})
	}
	hdr, err := s.c.SetAll(ctx, req)
	if err != nil && strings.Contains(err.Error(), "precondition failed") {
		return ErrConflict
	}
	if err != nil {
		return err
	}
	p.Rev = hdr.Id
	return nil
}

// indexed loads the pieces behind up to limit index entries under prefix, newest first. Callers re-check each piece:
// it may have moved on since the scan.
func (s *immuStore) indexed(ctx context.Context, prefix string, limit uint64) ([]Piece, error) {
	list, err := s.c.Scan(ctx, &schema.ScanRequest{Prefix: []byte(prefix), Desc: true, Limit: limit})
	if err != nil || len(list.Entries) == 0 {
		return nil, err
	}
	keys := make([][]byte, len(list.Entries))
	for i, entry := range list.Entries {
		keys[i] = pieceKey(string(entry.Value))
	}
	// Not a VerifiedGet per piece, which would be hundreds of round trips; GET /pieces/{id} verifies.
	found, err := s.c.GetAll(ctx, keys)
	if err != nil {
		return nil, err
	}
	pieces := make([]Piece, len(found.Entries))
	for i, entry := range found.Entries {
		if err := json.Unmarshal(entry.Value, &pieces[i]); err != nil {
			return nil, err
		}
		pieces[i].Rev = entry.Tx
	}
	return pieces, nil
}

func (s *immuStore) Mine(ctx context.Context, userID string) (owned, incoming []Piece, err error) {
	if owned, err = s.indexed(ctx, "owned:"+userID+":", mineLimit); err != nil {
		return nil, nil, err
	}
	if incoming, err = s.indexed(ctx, "offered:"+userID+":", mineLimit); err != nil {
		return nil, nil, err
	}
	owned = slices.DeleteFunc(owned, func(p Piece) bool { return p.OwnerID != userID })
	incoming = slices.DeleteFunc(incoming, func(p Piece) bool { return p.Pending == nil || p.Pending.ToUserID != userID })
	return owned, incoming, nil
}

func (s *immuStore) Accepting(ctx context.Context) ([]Piece, error) {
	pieces, err := s.indexed(ctx, "accepting:", 100)
	return slices.DeleteFunc(pieces, func(p Piece) bool { return p.Pending == nil || p.Pending.Claim == nil }), err
}

// backfillIndex writes the index keys missing for pieces stored before indexKeys existed. main runs it before
// serving; it writes nothing when there is nothing missing.
// shortcut: reads the whole ledger on every start; remember that it finished once that makes starts slow.
func (s *immuStore) backfillIndex(ctx context.Context) error {
	var seek []byte
	for {
		list, err := s.c.Scan(ctx, &schema.ScanRequest{Prefix: []byte("piece:"), SeekKey: seek, Limit: historyPage})
		if err != nil {
			return err
		}
		for _, entry := range list.Entries {
			if strings.Contains(string(entry.Key), ":event:") {
				continue
			}
			var p Piece
			if err := json.Unmarshal(entry.Value, &p); err != nil {
				return err
			}
			var keys [][]byte
			for _, k := range indexKeys(p) {
				keys = append(keys, []byte(k))
			}
			found, err := s.c.GetAll(ctx, keys)
			if err != nil {
				return err
			}
			if len(found.Entries) == len(keys) {
				continue
			}
			req := &schema.SetRequest{Preconditions: []*schema.Precondition{schema.PreconditionKeyNotModifiedAfterTX(pieceKey(p.ID), entry.Tx)}}
			for _, k := range keys {
				req.KVs = append(req.KVs, &schema.KeyValue{Key: k, Value: []byte(p.ID)})
			}
			// A failed precondition means another replica changed the piece meanwhile, and that wrote its keys.
			if _, err := s.c.SetAll(ctx, req); err != nil && !strings.Contains(err.Error(), "precondition failed") {
				return err
			}
		}
		if uint64(len(list.Entries)) < historyPage {
			return nil
		}
		seek = list.Entries[len(list.Entries)-1].Key
	}
}

// sessionLost reports that immudb restarted and forgot our session. The client never opens a new one by itself.
func sessionLost(err error) bool { return err != nil && strings.Contains(err.Error(), "session not found") }

func (s *immuStore) Pending(ctx context.Context, limit int) ([]Pending, error) {
	// Sent entries are deleted, and immudb scans skip deleted keys. Key order is per-piece history order.
	list, err := s.c.Scan(ctx, &schema.ScanRequest{Prefix: []byte("outbox:"), Limit: uint64(limit)})
	if err != nil {
		return nil, err
	}
	pending := make([]Pending, 0, len(list.Entries))
	for _, entry := range list.Entries {
		var o Outgoing
		if err := json.Unmarshal(entry.Value, &o); err != nil {
			return nil, err
		}
		pending = append(pending, Pending{StoreKey: entry.Key, Outgoing: o})
	}
	return pending, nil
}

func (s *immuStore) Sent(ctx context.Context, storeKey []byte) error {
	// A logical delete: the entry stays in immudb's verifiable history, but scans no longer return it.
	_, err := s.c.Delete(ctx, &schema.DeleteKeysRequest{Keys: [][]byte{storeKey}})
	return err
}

var leaseKey = []byte("relay:lease")

type lease struct {
	Owner string    `json:"owner"`
	Until time.Time `json:"until"`
}

func (s *immuStore) HoldLease(ctx context.Context, owner string, ttl time.Duration) (bool, error) {
	now := time.Now()
	cond := schema.PreconditionKeyMustNotExist(leaseKey)
	entry, err := s.c.Get(ctx, leaseKey)
	switch {
	case err == nil:
		var cur lease
		if err := json.Unmarshal(entry.Value, &cur); err != nil {
			return false, err
		}
		if cur.Owner != owner && now.Before(cur.Until) {
			return false, nil
		}
		cond = schema.PreconditionKeyNotModifiedAfterTX(leaseKey, entry.Tx)
	case !strings.Contains(err.Error(), "key not found"):
		return false, err
	}
	b, err := json.Marshal(lease{Owner: owner, Until: now.Add(ttl)})
	if err != nil {
		return false, err
	}
	// Compare-and-set: of two replicas that read the same lease, only the first write commits.
	_, err = s.c.SetAll(ctx, &schema.SetRequest{KVs: []*schema.KeyValue{{Key: leaseKey, Value: b}}, Preconditions: []*schema.Precondition{cond}})
	if err != nil && strings.Contains(err.Error(), "precondition failed") {
		return false, nil
	}
	return err == nil, err
}

// historyPage is how many entries one page of History or backfillIndex reads; a var so tests can force several pages.
var historyPage uint64 = 1000

func (s *immuStore) History(ctx context.Context, id string) ([]Event, error) {
	// Event keys are zero-padded, so the key-ordered scan is the history order.
	events := []Event{}
	var seek []byte
	for {
		list, err := s.c.Scan(ctx, &schema.ScanRequest{Prefix: []byte("piece:" + id + ":event:"), SeekKey: seek, Limit: historyPage})
		if err != nil {
			return nil, err
		}
		for _, entry := range list.Entries {
			var e Event
			if err := json.Unmarshal(entry.Value, &e); err != nil {
				return nil, err
			}
			events = append(events, e)
		}
		if uint64(len(list.Entries)) < historyPage {
			return events, nil
		}
		seek = list.Entries[len(list.Entries)-1].Key // the next page starts after it (InclusiveSeek is false)
	}
}

func (s *immuStore) Get(ctx context.Context, id string) (Piece, error) {
	entry, err := s.c.VerifiedGet(ctx, pieceKey(id))
	if err != nil {
		if strings.Contains(err.Error(), "key not found") {
			return Piece{}, ErrNotFound
		}
		return Piece{}, err
	}
	p := Piece{Rev: entry.Tx}
	if err := json.Unmarshal(entry.Value, &p); err != nil {
		return Piece{}, err
	}
	if p.ID != id {
		return Piece{}, ErrNotFound // the id reached some other record, e.g. a history entry
	}
	return p, nil
}
