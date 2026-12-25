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

	"golang.org/x/crypto/bcrypt"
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
		Service: "auth-identity",
	})
}

// connectStore retries because Postgres may still be starting when the container comes up.
func connectStore(url string) *pgStore {
	var err error
	for i := 0; i < 30; i++ {
		var s *pgStore
		if s, err = newPGStore(context.Background(), url); err == nil {
			return s
		}
		log.Printf("waiting for database: %v", err)
		time.Sleep(2 * time.Second)
	}
	log.Fatalf("database unavailable: %v", err)
	return nil
}

func requireEnv(name string) string {
	v := os.Getenv(name)
	if v == "" {
		log.Fatalf("%s is required", name)
	}
	return v
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8081"
	}
	secret := requireEnv("JWT_SECRET")
	if len(secret) < 32 {
		log.Print("WARNING: JWT_SECRET is shorter than 32 characters, which is too weak for production; generate one with: openssl rand -hex 32")
	}
	store := connectStore(requireEnv("DB_URL"))

	if email, pw := os.Getenv("ADMIN_EMAIL"), os.Getenv("ADMIN_PASSWORD"); email != "" && pw != "" {
		hash, err := bcrypt.GenerateFromPassword([]byte(pw), bcrypt.DefaultCost)
		if err != nil {
			log.Fatalf("hashing admin password: %v", err)
		}
		if err := store.seedAdmin(context.Background(), email, string(hash)); err != nil {
			log.Fatalf("seeding admin: %v", err)
		}
	}

	srv := &Server{store: store, secret: []byte(secret)}

	go func() {
		for ; ; time.Sleep(time.Hour) {
			if err := store.pruneRefresh(context.Background()); err != nil {
				log.Printf("pruning refresh tokens: %v", err)
			}
		}
	}()

	server := &http.Server{Addr: ":" + port, Handler: srv.routes(), ReadHeaderTimeout: 10 * time.Second}

	// On SIGTERM let requests in flight finish: a refresh cut short would log its user out.
	stop, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer cancel()
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		<-stop.Done()
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		server.Shutdown(ctx)
	}()

	log.Printf("Auth & Identity Service starting on port %s", port)
	if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("Server failed to start: %v", err)
	}
	<-drained
}
