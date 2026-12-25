package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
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
		Service: "media-upload",
	})
}

func requireEnv(name string) string {
	v := os.Getenv(name)
	if v == "" {
		log.Fatalf("%s is required", name)
	}
	return v
}

// retry runs fn until it succeeds, because Postgres and MinIO may still be starting.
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

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8085"
	}

	var meta *pgStore
	dbURL := requireEnv("DB_URL")
	retry("database", func() (err error) {
		meta, err = newPGStore(context.Background(), dbURL)
		return err
	})

	endpoint, err := url.Parse(requireEnv("MINIO_URL"))
	if err != nil {
		log.Fatalf("invalid MINIO_URL: %v", err)
	}
	client, err := minio.New(endpoint.Host, &minio.Options{
		Creds:  credentials.NewStaticV4(requireEnv("MINIO_ACCESS_KEY"), requireEnv("MINIO_SECRET_KEY"), ""),
		Secure: endpoint.Scheme == "https",
	})
	if err != nil {
		log.Fatalf("minio client: %v", err)
	}
	objects := &minioStore{client: client, bucket: requireEnv("MINIO_BUCKET")}
	retry("object storage", func() error { return objects.ensureBucket(context.Background()) })

	srv := &Server{meta: meta, objects: objects}

	log.Printf("Media/Upload Service starting on port %s", port)
	// Read and write limits leave room for 10 MiB on a slow phone connection.
	server := &http.Server{
		Addr:              ":" + port,
		Handler:           srv.routes(),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       5 * time.Minute,
		WriteTimeout:      5 * time.Minute,
		IdleTimeout:       2 * time.Minute,
	}
	go func() {
		if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("Server failed to start: %v", err)
		}
	}()

	// Finish running requests, inside the 10 seconds docker allows before it kills the container.
	stop, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()
	<-stop.Done()
	ctx, cancelShutdown := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancelShutdown()
	if err := server.Shutdown(ctx); err != nil {
		log.Printf("shutdown: %v", err)
	}
}
