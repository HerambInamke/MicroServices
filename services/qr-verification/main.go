package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

type HealthResponse struct {
	Status  string `json:"status"`
	Service string `json:"service"`
}

func healthHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	json.NewEncoder(w).Encode(HealthResponse{
		Status:  "ok",
		Service: "qr-verification",
	})
}

func requireEnv(name string) string {
	v := os.Getenv(name)
	if v == "" {
		log.Fatalf("%s is required", name)
	}
	return v
}

// retry runs fn until it succeeds, because Postgres may still be starting.
func retry(what string, fn func() error) {
	var err error
	for i := 0; i < 30; i++ {
		if err = fn(); err == nil {
			return
		}
		log.Printf("waiting for %s: %v", what, err)
		time.Sleep(2 * time.Second)
	}
	log.Fatalf("%s unavailable: %v", what, err)
}

// serve runs h until SIGTERM or SIGINT, then lets requests in flight finish. Docker kills the container after 10s.
func serve(addr string, h http.Handler) error {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	srv := &http.Server{Addr: addr, Handler: h, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 2 * time.Minute}
	failed := make(chan error, 1)
	go func() { failed <- srv.ListenAndServe() }()
	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
	}
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil && !errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return nil
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8087"
	}

	var store *pgStore
	dbURL := requireEnv("DB_URL")
	retry("database", func() (err error) {
		store, err = newPGStore(context.Background(), dbURL)
		return err
	})

	go consume(context.Background(), newHandoffReader(requireEnv("KAFKA_BROKERS")), store)

	go func() {
		for ; ; time.Sleep(24 * time.Hour) {
			if err := store.PruneScans(context.Background()); err != nil {
				log.Printf("pruning old scans: %v", err)
			}
		}
	}()

	srv := &Server{
		store:   store,
		ledger:  newLedgerClient(requireEnv("LEDGER_URL")),
		baseURL: strings.TrimRight(requireEnv("PUBLIC_BASE_URL"), "/"),
	}

	log.Printf("QR/Scan Verification Service starting on port %s", port)
	if err := serve(":"+port, srv.routes()); err != nil {
		log.Fatalf("Server failed to start: %v", err)
	}
}
