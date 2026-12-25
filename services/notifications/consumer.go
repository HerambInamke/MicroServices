package main

import (
	"context"
	"encoding/json"
	"log"
	"strings"
	"time"

	"github.com/segmentio/kafka-go"
)

var topics = []string{"order.placed", "order.status.changed", "payment.completed", "piece.handoff.offered", "piece.handoff.signed", "chat.message.sent", "chat.offer.updated"}

// eventPayload is the union of the fields each topic's payload carries.
type eventPayload struct {
	OrderID      string `json:"orderId"`
	RetailerID   string `json:"retailerId"`
	WholesalerID string `json:"wholesalerId"`
	Status       string `json:"status"`
	Total        string `json:"total"`
	Currency     string `json:"currency"`
	PieceID      string `json:"pieceId"`
	FromUserID   string `json:"fromUserId"`
	ToUserID     string `json:"toUserId"`
	ThreadID     string `json:"threadId"`
	RecipientID  string `json:"recipientId"`
	Kind         string `json:"kind"`
	CancelledBy  string `json:"cancelledBy"` // retailer, wholesaler or system; only on cancellations
}

// notificationsFor maps an event to one notification per recipient; none for unknown topics.
func notificationsFor(topic string, p eventPayload) []Notification {
	switch topic {
	case "order.placed":
		return []Notification{{UserID: p.WholesalerID, Title: "New order", Body: "Order " + p.OrderID + " placed for " + p.Total + " " + p.Currency, RefType: "order", RefID: p.OrderID}}
	case "order.status.changed":
		n := Notification{UserID: p.RetailerID, Title: "Order " + p.Status, Body: "Order " + p.OrderID + " is now " + p.Status, RefType: "order", RefID: p.OrderID}
		if p.Status != "cancelled" {
			return []Notification{n}
		}
		// Whoever cancelled already knows; the other side has to hear about it.
		switch p.CancelledBy {
		case "retailer":
			n.UserID, n.Body = p.WholesalerID, "Order "+p.OrderID+" was cancelled by the buyer"
		case "system":
			n.Body = "Order " + p.OrderID + " was cancelled automatically"
			seller := n
			seller.UserID = p.WholesalerID
			return []Notification{n, seller}
		}
		return []Notification{n}
	case "payment.completed":
		n := Notification{UserID: p.WholesalerID, Title: "Payment received", Body: "Order " + p.OrderID + " was paid: " + p.Total + " " + p.Currency, RefType: "order", RefID: p.OrderID}
		buyer := n
		buyer.UserID, buyer.Title = p.RetailerID, "Payment successful"
		return []Notification{n, buyer}
	case "piece.handoff.offered":
		return []Notification{{UserID: p.ToUserID, Title: "Handoff offered", Body: "Piece " + p.PieceID + " was offered to you; accept it to become the owner", RefType: "piece", RefID: p.PieceID}}
	case "piece.handoff.signed":
		return []Notification{{UserID: p.FromUserID, Title: "Handoff accepted", Body: "Piece " + p.PieceID + " was accepted by the next owner", RefType: "piece", RefID: p.PieceID}}
	case "chat.message.sent":
		title := "New message"
		if p.Kind == "offer" {
			title = "New offer"
		}
		return []Notification{{UserID: p.RecipientID, Title: title, Body: title + " in your conversation", RefType: "thread", RefID: p.ThreadID}}
	case "chat.offer.updated":
		return []Notification{{UserID: p.RecipientID, Title: "Offer " + p.Status, Body: "Your offer was " + p.Status, RefType: "thread", RefID: p.ThreadID}}
	}
	return nil
}

// handleEvent stores the notifications for one envelope. Malformed messages are logged
// and skipped (nil) so they cannot block the partition.
func handleEvent(ctx context.Context, store Store, topic string, value []byte) error {
	var env struct {
		EventID   string       `json:"eventId"`
		Timestamp string       `json:"timestamp"`
		Payload   eventPayload `json:"payload"`
	}
	if err := json.Unmarshal(value, &env); err != nil || env.EventID == "" {
		log.Printf("skipping malformed %s message: %.200s", topic, value)
		return nil
	}
	created := env.Timestamp
	if created == "" {
		created = time.Now().UTC().Format(time.RFC3339)
	}
	for _, n := range notificationsFor(topic, env.Payload) {
		if n.UserID == "" || n.RefID == "" {
			log.Printf("skipping %s message without a recipient: %.200s", topic, value)
			continue
		}
		n.ID, n.Type, n.CreatedAt = newID(), topic, created
		// Deduplicated per recipient, so a retry after a partial failure reaches the ones that were missed.
		if _, err := store.Add(ctx, n, env.EventID+":"+n.UserID); err != nil {
			return err
		}
	}
	return nil
}

// eventReader is the part of *kafka.Reader that consume uses.
type eventReader interface {
	FetchMessage(context.Context) (kafka.Message, error)
	CommitMessages(context.Context, ...kafka.Message) error
}

func newEventReader(brokers string) *kafka.Reader {
	return kafka.NewReader(kafka.ReaderConfig{
		Brokers:     strings.Split(brokers, ","),
		GroupID:     "notifications",
		GroupTopics: topics,
		StartOffset: kafka.FirstOffset,
		// kafka-go assigns no partitions at all while any one topic is missing, and only looks again if it is watching.
		WatchPartitionChanges: true,
	})
}

// consume runs until ctx is cancelled. The offset is committed only after the notification is stored, so a
// crash or Redis outage replays the message instead of losing it (Add dedups on eventId).
func consume(ctx context.Context, r eventReader, store Store) {
	for {
		msg, err := r.FetchMessage(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			log.Printf("kafka fetch failed: %v", err)
			time.Sleep(2 * time.Second)
			continue
		}
		for err := handleEvent(ctx, store, msg.Topic, msg.Value); err != nil; err = handleEvent(ctx, store, msg.Topic, msg.Value) {
			log.Printf("could not store notification for %s at offset %d, retrying: %v", msg.Topic, msg.Offset, err)
			select {
			case <-ctx.Done():
				return // not committed, so it is replayed after the restart
			case <-time.After(2 * time.Second):
			}
		}
		if err := r.CommitMessages(ctx, msg); err != nil {
			log.Printf("kafka commit failed at offset %d: %v", msg.Offset, err)
		}
	}
}
