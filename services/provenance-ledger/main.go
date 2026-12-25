package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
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
		Service: "provenance-ledger",
	})
}

func requireEnv(name string) string {
	v := os.Getenv(name)
	if v == "" {
		log.Fatalf("%s is required", name)
	}
	return v
}

// retry runs fn until it succeeds, because immudb and the chain may still be starting.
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

// serve runs h until SIGTERM or SIGINT, then lets requests in flight finish. Docker kills the container after 10s; an
// accept still waiting for the chain by then is finished by resumeAccepts after the restart.
func serve(addr string, h http.Handler) error {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	srv := &http.Server{
		Addr: addr, Handler: h, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second,
		WriteTimeout: acceptTimeout + 30*time.Second, IdleTimeout: 2 * time.Minute,
	}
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
		port = "8086"
	}

	var store *immuStore
	host, user, pass, db := requireEnv("IMMUDB_HOST"), requireEnv("IMMUDB_USER"), requireEnv("IMMUDB_PASSWORD"), requireEnv("IMMUDB_DB")
	retry("immudb", func() (err error) {
		store, err = newImmuStore(context.Background(), host, user, pass, db)
		return err
	})
	retry("piece index", func() error { return store.backfillIndex(context.Background()) })

	var chain *ethChain
	rpcURL, relayerKey, contract := requireEnv("CHAIN_RPC_URL"), requireEnv("RELAYER_KEY"), requireEnv("CONTRACT_ADDRESS")
	var deployBlock uint64 // unset means 0, fine for a local anvil
	if v := os.Getenv("CONTRACT_DEPLOY_BLOCK"); v != "" {
		var err error
		if deployBlock, err = strconv.ParseUint(v, 10, 64); err != nil {
			log.Fatalf("invalid CONTRACT_DEPLOY_BLOCK: %v", err)
		}
	}
	retry("chain", func() (err error) {
		chain, err = newEthChain(context.Background(), rpcURL, relayerKey, contract, deployBlock)
		return err
	})

	go runRelay(store, newKafkaSender(requireEnv("KAFKA_BROKERS")).Send)
	srv := &Server{
		store: store,
		users: newAuthClient(requireEnv("AUTH_URL")),
		chain: chain,
	}
	go func() {
		for ; ; time.Sleep(time.Minute) {
			srv.resumeAccepts(context.Background())
		}
	}()

	log.Printf("Provenance Ledger Service starting on port %s", port)
	if err := serve(":"+port, srv.routes()); err != nil {
		log.Fatalf("Server failed to start: %v", err)
	}
}
