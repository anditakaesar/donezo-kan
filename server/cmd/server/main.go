package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"donezo-kanban/server/internal/api"
	"donezo-kanban/server/internal/attachments"
	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/config"
	"donezo-kanban/server/internal/db"
	"donezo-kanban/server/internal/gc"
	"donezo-kanban/server/internal/metrics"
	"donezo-kanban/server/internal/notifications"
	"donezo-kanban/server/internal/projects"
	"donezo-kanban/server/internal/realtime"
	"donezo-kanban/server/internal/sso"
	"donezo-kanban/server/internal/storage"
	"donezo-kanban/server/internal/sync"
	"donezo-kanban/server/internal/version"
	"donezo-kanban/server/internal/web"
)

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "version", "--version", "-version", "-v":
			fmt.Println(version.Current())
			return
		case "healthcheck":
			if err := runHealthcheckCLI(os.Getenv("LISTEN_ADDR"), os.Args[2:]); err != nil {
				fmt.Fprintf(os.Stderr, "healthcheck failed: %v\n", err)
				os.Exit(1)
			}
			return
		}
	}

	cfg, err := config.LoadFromEnv()
	if err != nil {
		slog.Error("failed to load configuration", "error", err)
		os.Exit(1)
	}

	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: cfg.LogLevel,
	}))
	slog.SetDefault(logger)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := db.NewPool(ctx, cfg.DatabaseURL)
	if err != nil {
		logger.Error("failed to connect to PostgreSQL", "error", err)
		os.Exit(1)
	}
	defer pool.Close()

	if err := db.MigrateUp(ctx, pool); err != nil {
		logger.Error("failed to run database migrations", "error", err)
		os.Exit(1)
	}
	logger.Info("database migrations up to date")

	authSvc := auth.NewService(pool, cfg.AppOrigin, cfg.AllowOpenSignup).WithSSOOptions(auth.SSOOptions{
		Enabled:              cfg.SSOEnabled,
		DisplayName:          cfg.SSODisplayName,
		AutoRegister:         cfg.SSOAutoRegister,
		AutoLinkByEmail:      cfg.SSOAutoLinkByEmail,
		RequireVerifiedEmail: cfg.SSORequireVerifiedEmail,
		DisableLocalLogin:    cfg.SSODisableLocalLogin,
		AllowedGroups:        cfg.SSOAllowedGroups,
		AdminGroup:           cfg.SSOAdminGroup,
	})
	ssoProvider := sso.NewProviderFromConfig(cfg)
	if ssoProvider != nil {
		logger.Info("OIDC SSO enabled",
			"displayName", cfg.SSODisplayName,
			"issuer", cfg.SSOIssuerURL,
			"disableLocalLogin", cfg.SSODisableLocalLogin,
		)
	}

	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "migrate":
			return
		case "bootstrap-admin":
			if err := runBootstrapAdminCLI(ctx, authSvc, os.Args[2:]); err != nil {
				logger.Error("bootstrap-admin failed", "error", err)
				os.Exit(1)
			}
			logger.Info("initial admin user created")
			return
		}
	}

	metricsReg := metrics.NewRegistry()
	blobStore, err := storage.NewFromConfig(cfg)
	if err != nil {
		logger.Error("failed to initialize attachment storage", "backend", cfg.StorageBackend, "error", err)
		os.Exit(1)
	}
	logger.Info("attachment storage initialized", "backend", blobStore.Backend())

	projectsSvc := projects.NewService(pool)
	syncSvc := sync.NewService(pool, metricsReg)
	var attachmentTempDir string
	if cfg.StorageBackend == storage.BackendLocal {
		attachmentTempDir = filepath.Join(cfg.StorageLocalDir, ".tmp")
		cleanupStaleUploadTempFiles(attachmentTempDir, logger)
	}
	attachmentsSvc := attachments.NewService(pool, blobStore, attachments.Config{
		MaxFileSizeBytes:      cfg.AttachmentMaxBytes,
		MaxAttachmentsPerCard: cfg.AttachmentMaxPerCard,
		S3PresignTTL:          cfg.S3PresignTTL,
		TempDir:               attachmentTempDir,
	}, logger)
	notifSvc := notifications.NewService(pool)

	hub := realtime.NewHub(logger, metricsReg)
	listener := realtime.NewListener(cfg.DatabaseURL, pool, hub, notifSvc, logger)
	go listener.Start(ctx)

	gcWorker := gc.NewWorker(pool, logger, metricsReg).WithBlobStore(blobStore)
	go gcWorker.Start(ctx)

	dueSoonScanner := notifications.NewDueSoonScanner(pool, logger)
	go dueSoonScanner.Start(ctx)

	wsHandler := realtime.NewWSHandler(hub, listener, pool, authSvc, cfg.AppOrigin, cfg.SecureCookies, logger)

	handler := api.NewRouter(api.RouterDeps{
		Config:               cfg,
		Pool:                 pool,
		AuthService:          authSvc,
		SSOProvider:          ssoProvider,
		ProjectsService:      projectsSvc,
		SyncService:          syncSvc,
		AttachmentsService:   attachmentsSvc,
		NotificationsService: notifSvc,
		WSHandler:            wsHandler,
		SPAHandler:           web.SPAHandler(),
		Logger:               logger,
		ReadyCheck: func(checkCtx context.Context) error {
			if err := pool.Ping(checkCtx); err != nil {
				return err
			}
			if !listener.Healthy() {
				return errors.New("postgres LISTEN dispatcher not connected")
			}
			return nil
		},
	})

	// Do not set server-wide ReadTimeout/WriteTimeout here because GET /ws serves
	// long-lived WebSocket connections; REST routes enforce per-request write deadlines.
	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}

	var metricsSrv *http.Server
	if cfg.MetricsAddr != "" {
		mMux := http.NewServeMux()
		mMux.Handle("GET /metrics", metricsReg.Handler())
		metricsSrv = &http.Server{
			Addr:              cfg.MetricsAddr,
			Handler:           mMux,
			ReadHeaderTimeout: 5 * time.Second,
			ReadTimeout:       10 * time.Second,
			WriteTimeout:      10 * time.Second,
		}
		go func() {
			logger.Info("metrics server listening", "addr", cfg.MetricsAddr)
			if err := metricsSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				logger.Error("metrics server error", "error", err)
			}
		}()
	}

	errCh := make(chan error, 1)
	go func() {
		logger.Info("server listening", "addr", cfg.ListenAddr, "appOrigin", cfg.AppOrigin, "version", version.Current())
		errCh <- srv.ListenAndServe()
	}()

	select {
	case <-ctx.Done():
		logger.Info("shutting down server")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if metricsSrv != nil {
			_ = metricsSrv.Shutdown(shutdownCtx)
		}
		if err := srv.Shutdown(shutdownCtx); err != nil {
			logger.Error("graceful shutdown failed", "error", err)
			os.Exit(1)
		}
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("server terminated unexpectedly", "error", err)
			os.Exit(1)
		}
	}
}

func runBootstrapAdminCLI(ctx context.Context, authSvc *auth.Service, args []string) error {
	fs := flag.NewFlagSet("bootstrap-admin", flag.ContinueOnError)
	email := fs.String("email", "", "Initial admin email address")
	name := fs.String("name", "", "Initial admin display name")
	password := fs.String("password", "", "Initial admin password (or set BOOTSTRAP_ADMIN_PASSWORD env)")
	if err := fs.Parse(args); err != nil {
		return err
	}

	pw := *password
	if pw == "" {
		pw = os.Getenv("BOOTSTRAP_ADMIN_PASSWORD")
	}
	if strings.TrimSpace(*email) == "" || strings.TrimSpace(*name) == "" || pw == "" {
		return fmt.Errorf("required: --email, --name, and --password (or BOOTSTRAP_ADMIN_PASSWORD)")
	}

	_, err := authSvc.BootstrapAdmin(ctx, *email, *name, pw, "cli", false)
	return err
}

func runHealthcheckCLI(listenAddr string, args []string) error {
	fs := flag.NewFlagSet("healthcheck", flag.ContinueOnError)
	path := fs.String("path", "/readyz", "Health endpoint path to probe")
	timeout := fs.Duration("timeout", 3*time.Second, "HTTP probe timeout")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *timeout <= 0 {
		*timeout = 3 * time.Second
	}
	targetURL := healthcheckURLFromListenAddr(listenAddr, *path)
	return runHealthcheck(targetURL, *timeout)
}

func healthcheckURLFromListenAddr(listenAddr, path string) string {
	addr := strings.TrimSpace(listenAddr)
	if addr == "" {
		addr = ":8080"
	}
	cleanPath := strings.TrimSpace(path)
	if cleanPath == "" {
		cleanPath = "/readyz"
	} else if !strings.HasPrefix(cleanPath, "/") {
		cleanPath = "/" + cleanPath
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil || strings.TrimSpace(port) == "" {
		return "http://127.0.0.1:8080" + cleanPath
	}
	switch strings.TrimSpace(host) {
	case "", "0.0.0.0", "::":
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, port) + cleanPath
}

func runHealthcheck(targetURL string, timeout time.Duration) error {
	client := &http.Client{Timeout: timeout}
	resp, err := client.Get(targetURL)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("GET %s returned status %d", targetURL, resp.StatusCode)
	}
	return nil
}

func cleanupStaleUploadTempFiles(dir string, logger *slog.Logger) {
	if err := os.MkdirAll(dir, 0o750); err != nil {
		logger.Warn("failed to initialize attachment staging dir", "dir", dir, "error", err)
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasPrefix(entry.Name(), "kanban-att-") {
			continue
		}
		_ = os.Remove(filepath.Join(dir, entry.Name()))
	}
}
