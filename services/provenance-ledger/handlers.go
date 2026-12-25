package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/ethereum/go-ethereum/common"
	"github.com/google/uuid"
	"github.com/gorilla/mux"
)

// A piece only moves forward along this chain; stages may be skipped.
var roleRank = map[string]int{"weaver": 0, "dye-house": 1, "wholesaler": 2, "retailer": 3}

type Server struct {
	store Store // also holds the event outbox; runRelay sends it to Kafka
	users Users
	chain Chain
}

func (s *Server) routes() *mux.Router {
	r := mux.NewRouter()
	r.HandleFunc("/health", healthHandler).Methods("GET")
	r.HandleFunc("/pieces", s.authed(s.register)).Methods("POST")
	r.HandleFunc("/pieces/mine", s.authed(s.mine)).Methods("GET") // before /pieces/{id}, which would match it
	r.HandleFunc("/pieces/{id}", s.get).Methods("GET")
	r.HandleFunc("/pieces/{id}/history", s.history).Methods("GET")
	r.HandleFunc("/pieces/{id}/verify", s.verify).Methods("GET")
	r.HandleFunc("/pieces/{id}/handoffs", s.authed(s.offer)).Methods("POST")
	r.HandleFunc("/pieces/{id}/handoffs", s.authed(s.withdraw)).Methods("DELETE")
	r.HandleFunc("/pieces/{id}/handoffs/accept", s.authed(s.accept)).Methods("POST")
	return r
}

// respond writes the {data, error, meta} envelope from api-architecture.md.
func respond(w http.ResponseWriter, status int, data any, code, msg string) {
	var apiErr any
	if code != "" {
		apiErr = map[string]string{"code": code, "message": msg}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]any{"data": data, "error": apiErr, "meta": map[string]any{}})
}

func fail(w http.ResponseWriter, status int, code, msg string) { respond(w, status, nil, code, msg) }

func internal(w http.ResponseWriter, err error) {
	log.Printf("internal error: %v", err)
	fail(w, http.StatusInternalServerError, "INTERNAL", "something went wrong")
}

// authed requires the identity headers the gateway sets after verifying the JWT.
func (s *Server) authed(h func(http.ResponseWriter, *http.Request, string, string)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		userID := r.Header.Get("X-User-Id")
		if userID == "" {
			fail(w, http.StatusUnauthorized, "UNAUTHENTICATED", "authentication required")
			return
		}
		h(w, r, userID, r.Header.Get("X-User-Role"))
	}
}

func (s *Server) register(w http.ResponseWriter, r *http.Request, userID, role string) {
	if role != "weaver" {
		fail(w, http.StatusForbidden, "FORBIDDEN", "only weavers can register pieces")
		return
	}
	var req struct {
		ProductID   int64  `json:"productId"`
		Description string `json:"description"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&req); err != nil {
		fail(w, http.StatusBadRequest, "INVALID_BODY", "body must be JSON with an optional numeric productId and a description")
		return
	}
	if req.ProductID < 0 || utf8.RuneCountInString(req.Description) > 1000 {
		fail(w, http.StatusBadRequest, "VALIDATION", "productId must be positive and description at most 1000 characters")
		return
	}

	now := time.Now().UTC()
	p := Piece{
		ID: uuid.NewString(), ProductID: req.ProductID, Description: req.Description,
		WeaverID: userID, OwnerID: userID, OwnerRole: "weaver", EventCount: 1, CreatedAt: now,
	}
	// The registration is the first history entry; it is off-chain, handoffs are anchored on-chain.
	e := Event{Index: 0, Type: "registered", Role: "weaver", UserID: userID, Timestamp: now}
	out := newOutgoing("piece.registered", "PieceRegistered", p.ID, map[string]any{
		"pieceId": p.ID, "productId": p.ProductID, "weaverId": userID, "registeredAt": now,
	})
	if err := s.store.Create(r.Context(), p, e, out); err != nil {
		internal(w, err)
		return
	}
	respond(w, http.StatusCreated, p, "", "")
}

func (s *Server) get(w http.ResponseWriter, r *http.Request) {
	if p, ok := s.getPiece(w, r, mux.Vars(r)["id"]); ok {
		respond(w, http.StatusOK, view(p, r.Header.Get("X-User-Id")), "", "")
	}
}

// view is the piece as userID ("" when anonymous) may see it: who a piece is being offered to is only the two
// parties' business until the handoff is signed.
func view(p Piece, userID string) Piece {
	if p.Pending == nil {
		return p
	}
	if userID != p.OwnerID && userID != p.Pending.ToUserID {
		p.Pending = nil
		return p
	}
	o := *p.Pending
	o.Claim = nil
	p.Pending = &o
	return p
}

// mine lists what the caller owns and what is being offered to them.
func (s *Server) mine(w http.ResponseWriter, r *http.Request, userID, _ string) {
	owned, incoming, err := s.store.Mine(r.Context(), userID)
	if err != nil {
		internal(w, err)
		return
	}
	views := func(pieces []Piece) []Piece {
		out := make([]Piece, len(pieces)) // never nil, so an empty list is [] in JSON
		for i, p := range pieces {
			out[i] = view(p, userID)
		}
		return out
	}
	respond(w, http.StatusOK, map[string]any{"owned": views(owned), "incoming": views(incoming)}, "", "")
}

// getPiece loads a piece and answers 404/500 itself; ok is false when it already responded.
func (s *Server) getPiece(w http.ResponseWriter, r *http.Request, id string) (Piece, bool) {
	p, err := s.store.Get(r.Context(), id)
	if errors.Is(err, ErrNotFound) {
		fail(w, http.StatusNotFound, "NOT_FOUND", "piece not found")
		return p, false
	}
	if err != nil {
		internal(w, err)
		return p, false
	}
	return p, true
}

// history is the fast off-chain timeline from immudb.
func (s *Server) history(w http.ResponseWriter, r *http.Request) {
	p, ok := s.getPiece(w, r, mux.Vars(r)["id"])
	if !ok {
		return
	}
	events, err := s.store.History(r.Context(), p.ID)
	if err != nil {
		internal(w, err)
		return
	}
	respond(w, http.StatusOK, map[string]any{"piece": view(p, r.Header.Get("X-User-Id")), "events": events}, "", "")
}

// verify re-reads the contract and checks every mirrored handoff against it, in order. It answers verified: false
// only for a real mismatch; when it could not check, it fails with CHAIN_ERROR.
func (s *Server) verify(w http.ResponseWriter, r *http.Request) {
	p, ok := s.getPiece(w, r, mux.Vars(r)["id"])
	if !ok {
		return
	}
	events, err := s.store.History(r.Context(), p.ID)
	if err != nil {
		internal(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	onChain, err := s.chain.History(ctx, chainPieceID(p.ID))
	if err != nil {
		log.Printf("chain history for %s failed: %v", p.ID, err)
		fail(w, http.StatusBadGateway, "CHAIN_ERROR", "could not read the contract")
		return
	}
	var handoffs []Event // the registration entry is off-chain by design
	var registeredBy string
	for _, e := range events {
		if e.Type == "handoff" {
			handoffs = append(handoffs, e)
		} else {
			registeredBy = e.UserID
		}
	}
	// An accept is on-chain before it is mirrored here; until then the extra entry is that handoff, not tampering.
	if n := len(onChain); n == len(handoffs)+1 && p.Pending != nil && p.Pending.Accepting && common.Hash(onChain[n-1].DataHash) == common.HexToHash(p.Pending.DataHash) {
		onChain = onChain[:n-1]
	}
	m := firstMismatch(p.ID, registeredBy, handoffs, onChain)
	if m != nil {
		// A handoff that ran between the reads above looks like a mismatch too: check again if the piece moved.
		now, err := s.store.Get(r.Context(), p.ID)
		if err != nil {
			internal(w, err)
			return
		}
		if now.Rev != p.Rev {
			s.verify(w, r)
			return
		}
	}
	respond(w, http.StatusOK, map[string]any{
		"pieceId":       p.ID,
		"verified":      m == nil,
		"onChainCount":  len(onChain),
		"mirroredCount": len(handoffs),
		"mismatch":      m,
	}, "", "")
}

type mismatch struct {
	Index  int    `json:"index"` // history index; -1 when only the counts differ
	Reason string `json:"reason"`
}

func firstMismatch(pieceID, registeredBy string, handoffs []Event, onChain []ChainEvent) *mismatch {
	from, prev := registeredBy, common.Hash{}
	for i := 0; i < len(handoffs) && i < len(onChain); i++ {
		e, c := handoffs[i], onChain[i]
		// The hash covers who handed over and who received, so an edited userId no longer adds up to the signed hash.
		signed := common.Hash(handoffHash(chainPieceID(pieceID), prev, from, e.UserID, e.Role))
		from, prev = e.UserID, common.HexToHash(e.DataHash)
		switch {
		case common.HexToHash(e.DataHash) != common.Hash(c.DataHash):
			return &mismatch{e.Index, "dataHash differs from the contract"}
		case !strings.EqualFold(e.ActorAddress, c.Actor.Hex()):
			return &mismatch{e.Index, "actor differs from the contract"}
		case e.Role != c.Role:
			return &mismatch{e.Index, "role differs from the contract"}
		case signed != common.Hash(c.DataHash):
			return &mismatch{e.Index, "the people named here differ from what was signed"}
		}
	}
	if len(onChain) < len(handoffs) {
		return &mismatch{-1, "the contract does not hold all of this piece's handoffs"} // also a reset or lagging chain
	}
	if len(handoffs) != len(onChain) {
		return &mismatch{-1, "the contract and the mirror hold a different number of handoffs"}
	}
	return nil
}

// offer: the current owner proposes handing the piece to the next actor.
func (s *Server) offer(w http.ResponseWriter, r *http.Request, userID, role string) {
	var req struct {
		ToUserID string `json:"toUserId"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&req); err != nil {
		fail(w, http.StatusBadRequest, "INVALID_BODY", "body must be JSON")
		return
	}
	if req.ToUserID == "" || req.ToUserID == userID {
		fail(w, http.StatusBadRequest, "VALIDATION", "toUserId is required and must be another user")
		return
	}
	p, ok := s.getPiece(w, r, mux.Vars(r)["id"])
	if !ok {
		return
	}
	if p.OwnerID != userID {
		fail(w, http.StatusForbidden, "NOT_OWNER", "only the current owner can hand this piece off")
		return
	}
	if p.Pending != nil && p.Pending.Accepting {
		fail(w, http.StatusConflict, "HANDOFF_IN_PROGRESS", "the recipient is accepting the current offer")
		return
	}
	to, err := s.users.Get(r.Context(), userID, role, req.ToUserID)
	if errors.Is(err, ErrNotFound) {
		fail(w, http.StatusUnprocessableEntity, "UNKNOWN_RECIPIENT", "recipient does not exist")
		return
	}
	if err != nil {
		log.Printf("auth lookup failed: %v", err)
		fail(w, http.StatusBadGateway, "AUTH_UNAVAILABLE", "could not look up the recipient")
		return
	}
	if rank, ok := roleRank[to.Role]; !ok || rank <= roleRank[p.OwnerRole] {
		fail(w, http.StatusConflict, "ROLE_ORDER", "a piece only moves forward: weaver, dye-house, wholesaler, retailer")
		return
	}

	var prev common.Hash
	if p.LastHash != "" {
		prev = common.HexToHash(p.LastHash)
	}
	h := handoffHash(chainPieceID(p.ID), prev, userID, to.ID, to.Role)
	// A new offer replaces any earlier one, so the owner can redirect an unaccepted handoff.
	p.Pending = &Offer{FromUserID: userID, ToUserID: to.ID, Role: to.Role, DataHash: common.Hash(h).Hex(), OfferedAt: time.Now().UTC()}
	out := newOutgoing("piece.handoff.offered", "PieceHandoffOffered", p.ID, map[string]any{"pieceId": p.ID, "fromUserId": userID, "toUserId": to.ID})
	err = s.store.Update(r.Context(), &p, nil, &out)
	if errors.Is(err, ErrConflict) {
		fail(w, http.StatusConflict, "CONCURRENT_CHANGE", "the piece changed while handing it off; reload it and try again")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	respond(w, http.StatusCreated, p, "", "")
}

// withdraw: the current owner takes back an offer nobody has accepted yet.
func (s *Server) withdraw(w http.ResponseWriter, r *http.Request, userID, _ string) {
	p, ok := s.getPiece(w, r, mux.Vars(r)["id"])
	if !ok {
		return
	}
	if p.OwnerID != userID {
		fail(w, http.StatusForbidden, "NOT_OWNER", "only the current owner can withdraw the handoff")
		return
	}
	if p.Pending == nil {
		fail(w, http.StatusConflict, "NO_PENDING_HANDOFF", "this piece has no pending handoff")
		return
	}
	if p.Pending.Accepting {
		fail(w, http.StatusConflict, "HANDOFF_IN_PROGRESS", "the recipient is accepting the current offer")
		return
	}
	p.Pending = nil
	err := s.store.Update(r.Context(), &p, nil, nil)
	if errors.Is(err, ErrConflict) {
		fail(w, http.StatusConflict, "CONCURRENT_CHANGE", "the piece changed while withdrawing the handoff; reload it and try again")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	respond(w, http.StatusOK, p, "", "")
}

const (
	acceptTimeout = 2 * time.Minute
	// chainTimeout is the chain's share of it, so there is time left to mirror a tx mined at the last moment.
	chainTimeout = 100 * time.Second
	// resumeAfter is longer than an accept can run, so resumeAccepts leaves live ones alone.
	resumeAfter = 3 * time.Minute
)

// accept: the recipient confirms receipt by signing the offer's dataHash with their linked wallet.
func (s *Server) accept(w http.ResponseWriter, r *http.Request, userID, role string) {
	var req struct {
		Signature string `json:"signature"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<16)).Decode(&req); err != nil {
		fail(w, http.StatusBadRequest, "INVALID_BODY", "body must be JSON")
		return
	}
	p, ok := s.getPiece(w, r, mux.Vars(r)["id"])
	if !ok {
		return
	}
	offer := p.Pending
	if offer == nil {
		fail(w, http.StatusConflict, "NO_PENDING_HANDOFF", "this piece has no pending handoff")
		return
	}
	if offer.ToUserID != userID {
		fail(w, http.StatusForbidden, "NOT_RECIPIENT", "the pending handoff is for another user")
		return
	}
	if offer.Claim != nil {
		fail(w, http.StatusConflict, "HANDOFF_IN_PROGRESS", "you already signed this handoff and it is being recorded; reload the piece in a few minutes")
		return
	}
	if offer.Role != role {
		fail(w, http.StatusConflict, "ROLE_CHANGED", "your role no longer matches the offer; ask the owner to offer again")
		return
	}
	me, err := s.users.Get(r.Context(), userID, role, userID)
	if err != nil {
		log.Printf("auth lookup failed: %v", err)
		fail(w, http.StatusBadGateway, "AUTH_UNAVAILABLE", "could not look up your wallet")
		return
	}
	if me.WalletAddress == "" {
		fail(w, http.StatusConflict, "WALLET_NOT_LINKED", "link a wallet before accepting a handoff")
		return
	}
	dataHash := common.HexToHash(offer.DataHash)
	signer, _, err := recoverSigner(dataHash, req.Signature)
	if err != nil {
		fail(w, http.StatusBadRequest, "INVALID_SIGNATURE", err.Error())
		return
	}
	if !strings.EqualFold(signer.Hex(), me.WalletAddress) {
		fail(w, http.StatusForbidden, "WALLET_MISMATCH", "signature is not from your linked wallet")
		return
	}

	// Detached from the request: once a tx is sent it must be mirrored even if the client goes away.
	ctx, cancel := context.WithTimeout(context.Background(), acceptTimeout)
	defer cancel()
	// Claim the offer before going on-chain: a concurrent redirect or second accept then fails here, with nothing
	// sent. The claim holds the signature, so resumeAccepts can finish the handoff if we crash or lose the chain.
	fresh := !offer.Accepting // a claim stored without a signature (older versions) may already have a tx out
	offer.Accepting, offer.Claim = true, &Claim{Signature: req.Signature, At: time.Now().UTC()}
	err = s.store.Update(ctx, &p, nil, nil)
	if errors.Is(err, ErrConflict) {
		fail(w, http.StatusConflict, "CONCURRENT_CHANGE", "the piece changed while accepting; reload it")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	txHash, err := s.record(ctx, p)
	if err != nil {
		log.Printf("chain record for %s failed: %v", p.ID, err)
		// Giving the offer back while a tx may still be mined would let the owner hand the piece to someone else and
		// leave the two histories different for good.
		if !fresh || errors.Is(err, errUnconfirmed) {
			fail(w, http.StatusGatewayTimeout, "CHAIN_PENDING", "your signature is saved but the chain has not confirmed it yet; the handoff completes by itself, reload the piece in a few minutes")
			return
		}
		offer.Accepting, offer.Claim = false, nil // nothing was sent: let the owner redirect again
		if err := s.store.Update(ctx, &p, nil, nil); err != nil {
			log.Printf("clearing the accept claim on %s failed: %v", p.ID, err)
		}
		fail(w, http.StatusBadGateway, "CHAIN_ERROR", "could not record the handoff on-chain")
		return
	}
	e, err := s.mirror(ctx, p, txHash)
	if err != nil {
		log.Printf("handoff for %s is on-chain in %s but not mirrored: %v", p.ID, txHash, err)
		fail(w, http.StatusInternalServerError, "MIRROR_FAILED", "recorded on-chain in tx "+txHash+" but not saved yet; the handoff completes by itself, reload the piece in a few minutes")
		return
	}
	respond(w, http.StatusOK, e, "", "")
}

// record puts a claimed handoff on-chain and returns its tx hash.
func (s *Server) record(ctx context.Context, p Piece) (string, error) {
	dataHash := common.HexToHash(p.Pending.DataHash)
	_, sig, err := recoverSigner(dataHash, p.Pending.Claim.Signature)
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(ctx, chainTimeout)
	defer cancel()
	return s.chain.Record(ctx, chainPieceID(p.ID), p.Pending.Role, dataHash, sig)
}

// mirror appends a recorded handoff to the piece's history and moves the piece to its new owner.
func (s *Server) mirror(ctx context.Context, p Piece, txHash string) (Event, error) {
	offer := p.Pending
	signer, _, err := recoverSigner(common.HexToHash(offer.DataHash), offer.Claim.Signature)
	if err != nil {
		return Event{}, err
	}
	e := Event{
		Index: p.EventCount, Type: "handoff", Role: offer.Role, UserID: offer.ToUserID, ActorAddress: signer.Hex(),
		DataHash: offer.DataHash, TxHash: txHash, Timestamp: time.Now().UTC(),
	}
	p.OwnerID, p.OwnerRole, p.EventCount, p.LastHash, p.Pending = offer.ToUserID, offer.Role, p.EventCount+1, offer.DataHash, nil
	out := newOutgoing("piece.handoff.signed", "PieceHandoffSigned", p.ID, map[string]any{
		"pieceId": p.ID, "index": e.Index, "fromUserId": offer.FromUserID, "toUserId": offer.ToUserID, "role": e.Role,
		"actorAddress": e.ActorAddress, "dataHash": e.DataHash, "txHash": txHash, "signedAt": e.Timestamp,
	})
	return e, s.store.Update(ctx, &p, &e, &out)
}

// resumeAccepts finishes handoffs whose accept was cut off by a crash or an unconfirmed tx. Record finds the tx if it
// was mined after all, so repeating it is safe.
// shortcut: while the relayer's txs are stuck, each pass queues another tx, and all but one revert; remember the sent
// tx in the claim if gas prices make that matter.
func (s *Server) resumeAccepts(ctx context.Context) {
	pieces, err := s.store.Accepting(ctx)
	if err != nil {
		log.Printf("listing unfinished accepts: %v", err)
	}
	for _, p := range pieces {
		if time.Since(p.Pending.Claim.At) < resumeAfter {
			continue
		}
		ctx, cancel := context.WithTimeout(ctx, acceptTimeout)
		txHash, err := s.record(ctx, p)
		if err == nil {
			_, err = s.mirror(ctx, p, txHash)
		}
		cancel()
		if err != nil {
			log.Printf("resuming the accept of %s: %v", p.ID, err)
		}
	}
}
