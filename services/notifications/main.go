package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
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
		Service: "notifications",
	})
}

func requireEnv(name string) string {
	v := os.Getenv(name)
	if v == "" {
		log.Fatalf("%s is required", name)
	}
	return v
}

// retry runs fn until it succeeds, because Redis may still be starting.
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

// newHTTPServer bounds how long a slow or idle client can hold a connection. Upgraded WebSockets are exempt:
// net/http clears its deadlines when a connection is hijacked.
func newHTTPServer(addr string, h http.Handler) *http.Server {
	return &http.Server{Addr: addr, Handler: h, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 30 * time.Second, IdleTimeout: 2 * time.Minute}
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8092"
	}

	var store *redisStore
	redisURL := requireEnv("REDIS_URL")
	retry("redis", func() (err error) {
		store, err = newRedisStore(context.Background(), redisURL)
		return err
	})

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	reader := newEventReader(requireEnv("KAFKA_BROKERS"))
	consumed := make(chan struct{})
	go func() {
		defer close(consumed)
		consume(ctx, reader, store)
	}()

	srv := newHTTPServer(":"+port, (&Server{store: store}).routes())
	go func() {
		log.Printf("Notifications Service starting on port %s", port)
		if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("Server failed to start: %v", err)
		}
	}()

	<-ctx.Done()
	log.Print("shutting down")
	// Docker kills the container 10s after SIGTERM. Open WebSockets are not waited for; they close with the process.
	deadline, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	if err := srv.Shutdown(deadline); err != nil {
		log.Printf("shutdown: %v", err)
	}
	<-consumed
	reader.Close() // leaves the consumer group, so another replica takes over at once
}
