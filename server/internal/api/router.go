package api

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"donezo-kanban/server/internal/attachments"
	"donezo-kanban/server/internal/auth"
	"donezo-kanban/server/internal/config"
	"donezo-kanban/server/internal/notifications"
	"donezo-kanban/server/internal/projects"
	"donezo-kanban/server/internal/sso"
	"donezo-kanban/server/internal/sync"
)

// RouterDeps groups dependencies for constructing the HTTP router.
type RouterDeps struct {
	Config               config.Config
	Pool                 *pgxpool.Pool
	AuthService          *auth.Service
	SSOProvider          *sso.Provider
	ProjectsService      *projects.Service
	SyncService          *sync.Service
	AttachmentsService   *attachments.Service
	NotificationsService *notifications.Service
	WSHandler            http.Handler
	SPAHandler           http.Handler
	Logger               *slog.Logger
	ReadyCheck           func(ctx context.Context) error
}

// NewRouter builds the complete HTTP handler with security headers, logging,
// optional session auth, CSRF protection, and body size limits.
func NewRouter(deps RouterDeps) http.Handler {
	logger := deps.Logger
	if logger == nil {
		logger = slog.Default()
	}

	ah := &authHandlers{
		authSvc:           deps.AuthService,
		ssoProvider:       deps.SSOProvider,
		logger:            logger,
		secureCookies:     deps.Config.SecureCookies,
		trustProxy:        deps.Config.TrustProxyHeaders,
		trustedProxyCIDRs: deps.Config.TrustedProxyCIDRs,
		authIPLimiter:     NewAuthIPLimiter(),
		ssoIPLimiter:      NewSSOIPRateLimiter(deps.Config.SSORateLimitPerMin),
		authEmailLimit:    NewAuthEmailLimiter(),
	}

	mux := http.NewServeMux()

	// Health & readiness probes (no auth or CSRF required).
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		WriteJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		pingCtx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if deps.ReadyCheck != nil {
			if err := deps.ReadyCheck(pingCtx); err != nil {
				logger.Warn("readiness check failed", "error", err)
				WriteJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "not_ready"})
				return
			}
		} else if deps.Pool != nil {
			if err := deps.Pool.Ping(pingCtx); err != nil {
				logger.Warn("readiness check failed", "error", err)
				WriteJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "not_ready"})
				return
			}
		}
		WriteJSON(w, http.StatusOK, map[string]string{"status": "ready"})
	})

	// API sub-mux guarded by optional auth, layered CSRF, and default 64 KB body limit.
	apiMux := http.NewServeMux()

	// Public & auth endpoints
	apiMux.HandleFunc("GET /api/auth/status", ah.handleAuthStatus)
	apiMux.HandleFunc("POST /api/auth/setup", ah.handleSetup)
	apiMux.HandleFunc("POST /api/auth/login", ah.handleLogin)
	apiMux.HandleFunc("POST /api/auth/logout", ah.handleLogout)
	apiMux.HandleFunc("POST /api/auth/register", ah.handleRegister)
	apiMux.HandleFunc("POST /api/auth/password-reset/confirm", ah.handleConfirmPasswordReset)
	if deps.SSOProvider != nil {
		apiMux.HandleFunc("GET /api/auth/sso/login", ah.handleSSOLogin)
		apiMux.HandleFunc("GET /api/auth/sso/callback", ah.handleSSOCallback)
	}

	// Authenticated user profile, security, sessions & preferences
	apiMux.Handle("GET /api/me", auth.RequireAuth(http.HandlerFunc(ah.handleGetMe)))
	apiMux.Handle("PATCH /api/me", auth.RequireAuth(http.HandlerFunc(ah.handleUpdateMe)))
	apiMux.Handle("POST /api/me/password", auth.RequireAuth(http.HandlerFunc(ah.handleChangeMyPassword)))
	apiMux.Handle("PATCH /api/me/preferences", auth.RequireAuth(http.HandlerFunc(ah.handleUpdateMyPreferences)))
	apiMux.Handle("GET /api/me/sessions", auth.RequireAuth(http.HandlerFunc(ah.handleListMySessions)))
	apiMux.Handle("POST /api/me/sessions/revoke-others", auth.RequireAuth(http.HandlerFunc(ah.handleRevokeOtherSessions)))
	apiMux.Handle("DELETE /api/me/sessions/{sessionId}", auth.RequireAuth(http.HandlerFunc(ah.handleRevokeMySession)))

	// Instance admin provisioning endpoints (users.is_admin = true)
	apiMux.Handle("GET /api/admin/users", auth.RequireAdmin(http.HandlerFunc(ah.handleListUsers)))
	apiMux.Handle("POST /api/admin/invites", auth.RequireAdmin(http.HandlerFunc(ah.handleCreateInvite)))
	apiMux.Handle("POST /api/admin/users/{userId}/reset-link", auth.RequireAdmin(http.HandlerFunc(ah.handleCreatePasswordResetLink)))
	apiMux.Handle("PATCH /api/admin/users/{userId}", auth.RequireAdmin(http.HandlerFunc(ah.handleUpdateUser)))

	// Projects, boards & hierarchical RBAC management
	if deps.ProjectsService != nil {
		ph := &projectHandlers{
			svc:                 deps.ProjectsService,
			memberInviteLimiter: NewMemberInviteLimiter(),
		}
		apiMux.Handle("GET /api/projects", auth.RequireAuth(http.HandlerFunc(ph.handleListProjects)))
		apiMux.Handle("POST /api/projects", auth.RequireAuth(http.HandlerFunc(ph.handleCreateProject)))
		apiMux.Handle("PUT /api/projects/order", auth.RequireAuth(http.HandlerFunc(ph.handleReorderProjects)))
		apiMux.Handle("PATCH /api/projects/{projectId}", auth.RequireAuth(http.HandlerFunc(ph.handleUpdateProject)))
		apiMux.Handle("PUT /api/projects/{projectId}/pin", auth.RequireAuth(http.HandlerFunc(ph.handleSetProjectPinned)))
		apiMux.Handle("DELETE /api/projects/{projectId}", auth.RequireAuth(http.HandlerFunc(ph.handleDeleteProject)))

		apiMux.Handle("GET /api/projects/{projectId}/members", auth.RequireAuth(http.HandlerFunc(ph.handleListProjectMembers)))
		apiMux.Handle("POST /api/projects/{projectId}/members", auth.RequireAuth(http.HandlerFunc(ph.handleAddProjectMember)))
		apiMux.Handle("PATCH /api/projects/{projectId}/members/{userId}", auth.RequireAuth(http.HandlerFunc(ph.handleUpdateProjectMember)))
		apiMux.Handle("DELETE /api/projects/{projectId}/members/{userId}", auth.RequireAuth(http.HandlerFunc(ph.handleRemoveProjectMember)))

		apiMux.Handle("GET /api/projects/{projectId}/boards", auth.RequireAuth(http.HandlerFunc(ph.handleListBoards)))
		apiMux.Handle("POST /api/projects/{projectId}/boards", auth.RequireAuth(http.HandlerFunc(ph.handleCreateBoard)))
		apiMux.Handle("PATCH /api/boards/{boardId}", auth.RequireAuth(http.HandlerFunc(ph.handleUpdateBoard)))
		apiMux.Handle("DELETE /api/boards/{boardId}", auth.RequireAuth(http.HandlerFunc(ph.handleDeleteBoard)))

		apiMux.Handle("GET /api/boards/{boardId}/members", auth.RequireAuth(http.HandlerFunc(ph.handleListBoardMembers)))
		apiMux.Handle("POST /api/boards/{boardId}/members", auth.RequireAuth(http.HandlerFunc(ph.handleAddBoardMember)))
		apiMux.Handle("PATCH /api/boards/{boardId}/members/{userId}", auth.RequireAuth(http.HandlerFunc(ph.handleUpdateBoardMember)))
		apiMux.Handle("DELETE /api/boards/{boardId}/members/{userId}", auth.RequireAuth(http.HandlerFunc(ph.handleRemoveBoardMember)))
	}

	// Offline-first board sync endpoints (/snapshot, /ops, /events)
	if deps.SyncService != nil {
		sh := &syncHandlers{
			svc:        deps.SyncService,
			opsLimiter: NewOpsLimiter(),
		}
		apiMux.Handle("GET /api/boards/{boardId}/snapshot", auth.RequireAuth(http.HandlerFunc(sh.handleGetSnapshot)))
		apiMux.Handle("POST /api/boards/{boardId}/ops", auth.RequireAuth(http.HandlerFunc(sh.handleApplyOp)))
		apiMux.Handle("GET /api/boards/{boardId}/events", auth.RequireAuth(http.HandlerFunc(sh.handleGetEvents)))
		apiMux.Handle("GET /api/boards/{boardId}/archived-cards", auth.RequireAuth(http.HandlerFunc(sh.handleListArchivedCards)))
		apiMux.Handle("GET /api/boards/{boardId}/archived-cards/{cardId}", auth.RequireAuth(http.HandlerFunc(sh.handleGetArchivedCardDetail)))
		apiMux.Handle("GET /api/boards/{boardId}/cards/{cardId}/activities", auth.RequireAuth(http.HandlerFunc(sh.handleListCardActivities)))
	}

	// Online-only card file attachments (Local Volume or S3-compatible)
	var attachmentUploadLimit int64
	var extraImgOrigins []string
	if deps.AttachmentsService != nil {
		attH := &attachmentHandlers{
			svc:           deps.AttachmentsService,
			uploadLimiter: NewAttachmentUploadLimiter(),
			logger:        logger,
		}
		attachmentUploadLimit = deps.AttachmentsService.MaxFileSizeBytes() + AttachmentMultipartOverhead
		if origin := deps.AttachmentsService.PublicOrigin(); origin != "" {
			extraImgOrigins = append(extraImgOrigins, origin)
		}
		apiMux.Handle("GET /api/boards/{boardId}/cards/{cardId}/attachments", auth.RequireAuth(http.HandlerFunc(attH.handleListCardAttachments)))
		apiMux.Handle("POST /api/boards/{boardId}/cards/{cardId}/attachments", auth.RequireAuth(http.HandlerFunc(attH.handleUploadCardAttachment)))
		apiMux.Handle("GET /api/boards/{boardId}/cards/{cardId}/attachments/{attachmentId}/download", auth.RequireAuth(http.HandlerFunc(attH.handleDownloadCardAttachment)))
		apiMux.Handle("DELETE /api/boards/{boardId}/cards/{cardId}/attachments/{attachmentId}", auth.RequireAuth(http.HandlerFunc(attH.handleDeleteCardAttachment)))
	}

	// Notifications inbox REST endpoints
	if deps.NotificationsService != nil {
		nh := &notificationHandlers{svc: deps.NotificationsService}
		apiMux.Handle("GET /api/notifications", auth.RequireAuth(http.HandlerFunc(nh.handleListNotifications)))
		apiMux.Handle("POST /api/notifications/mark-read", auth.RequireAuth(http.HandlerFunc(nh.handleMarkRead)))
	}

	var apiHandler http.Handler = apiMux
	apiHandler = routeAwareBodyLimitMiddleware(DefaultMaxBodyBytes, OpsMaxBodyBytes, attachmentUploadLimit)(apiHandler)
	apiHandler = WriteDeadlineMiddleware(30 * time.Second)(apiHandler)
	apiHandler = auth.CSRFMiddleware(deps.Config.AppOrigin)(apiHandler)

	mux.Handle("/api/", apiHandler)

	if deps.WSHandler != nil {
		wsUpgradeLimiter := NewWSUpgradeLimiter()
		mux.Handle("GET /ws", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ip := ClientIP(r, deps.Config.TrustProxyHeaders, deps.Config.TrustedProxyCIDRs)
			if !wsUpgradeLimiter.Allow(ip) {
				WriteError(w, http.StatusTooManyRequests, "RATE_LIMITED", "Too many WebSocket connection attempts; please retry shortly")
				return
			}
			deps.WSHandler.ServeHTTP(w, r)
		}))
	}
	if deps.SPAHandler != nil {
		mux.Handle("/", deps.SPAHandler)
	}

	var root http.Handler = mux
	root = RequestLoggingMiddleware(logger)(root)
	root = auth.OptionalAuthMiddleware(deps.AuthService, deps.Config.SecureCookies)(root)
	root = SecurityHeadersMiddleware(deps.Config.SecureCookies, extraImgOrigins...)(root)
	return root
}
