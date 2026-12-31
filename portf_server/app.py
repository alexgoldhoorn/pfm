"""
FastAPI Server for Portfolio Management System

This module provides the main FastAPI application with mounted routers for all domains:
- Assets: Asset management and price data
- Transactions: Transaction recording and retrieval
- Portfolios: Portfolio management and analysis
- Entities: Broker and platform management
- Sectors: Sector classification and analysis
- Auth: User authentication and authorization
- LLM: AI-powered transaction extraction
- Tax: Tax calculation and reporting
"""

import logging
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request, status
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from portf_manager.auth import AuthManager
from portf_manager.database_factory import get_database_adapter
from .auth_middleware import APIKeyManager
from .observability import setup_observability
from .schemas.bounds import json_safe
from .settings import get_settings

from .routers import (
    action_items,
    assets,
    dashboard,
    transactions,
    portfolios,
    entities,
    sectors,
    auth,
    llm,
    tax,
    imports,
    exports,
    bookings,
    spending,
    utilities,
    budgets,
    sync,
    rebalance,
    research,
    analytics,
    watchlist,
    goals,
    public,
    networth,
    allocate,
    retirement,
    wealth_scenarios,
    caps,
    decisions,
    saved_reports,
    scenarios,
    market,
    system,
    deposits,
    notifications,
    fund_profiles,
    reports,
)
from portf_manager.event_log import (
    configure_logging,
    install_db_log_handler,
    remove_db_log_handler,
)
from .dependencies import (
    get_database,
    get_auth_manager,
    get_api_key_manager,
    require_api_key_dep,
)

configure_logging()
logger = logging.getLogger(__name__)

# Global database, auth manager, and API key manager instances
database = None
auth_manager = None
api_key_manager = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    Application lifespan manager for startup and shutdown tasks.
    """
    global database, auth_manager, api_key_manager

    # Get settings
    settings = get_settings()

    if settings.is_production:
        weak_default = "your-secret-key-change-in-production"
        if settings.secret_key == weak_default or len(settings.secret_key) < 32:
            raise RuntimeError(
                "Refusing to start in production with a weak PORTF_SECRET_KEY"
            )

    # Configure logging based on settings ("trace" has no stdlib level)
    configure_logging(
        level="DEBUG" if settings.log_level == "trace" else settings.log_level
    )

    # Startup
    logger.info(
        f"Starting Portfolio Management API server (Environment: {settings.environment})..."
    )

    # Initialize database
    try:
        database = get_database_adapter(settings.database_url)
        logger.info(f"Database initialized successfully ({settings.database_url})")
        # Register the DB handle for the cross-worker FX cache (kv_cache layer).
        portfolios.set_shared_db(database)
        # Persist warnings/errors and LLM calls to app_logs (Diagnostics > Logs)
        install_db_log_handler(database)
    except Exception as e:
        logger.error(f"Failed to initialize database: {e}")
        raise

    # Initialize auth manager
    try:
        auth_manager = AuthManager(database)
        logger.info("Authentication manager initialized successfully")
    except Exception as e:
        logger.error(f"Failed to initialize auth manager: {e}")
        raise

    # Initialize API key manager
    try:
        api_key_manager = APIKeyManager(database)
        logger.info("API key manager initialized successfully")
    except Exception as e:
        logger.error(f"Failed to initialize API key manager: {e}")
        raise

    # Seed SERVER_API_KEY from env if set and not already registered
    import os as _os

    _env_key = _os.getenv("SERVER_API_KEY")
    if _env_key:
        try:
            existing = api_key_manager.validate_api_key(_env_key)
            if not existing:
                api_key_manager.create_api_key(
                    key_name="server-env-key",
                    description="Auto-seeded from SERVER_API_KEY env var",
                    raw_key=_env_key,
                )
                logger.info("SERVER_API_KEY seeded into api_keys table")
            else:
                logger.debug("SERVER_API_KEY already registered")
        except Exception as e:
            logger.warning(f"Could not seed SERVER_API_KEY: {e}")

    # Auto-generate VAPID keys if not already stored
    try:
        from pywebpush import Vapid
        from cryptography.hazmat.primitives.serialization import (
            Encoding,
            PublicFormat,
        )
        import base64 as _b64

        if not database.get_setting("vapid_private_key"):
            _vapid = Vapid()
            _vapid.generate_keys()
            # Encode the raw uncompressed public key point as URL-safe base64
            _pub_bytes = _vapid.public_key.public_bytes(
                encoding=Encoding.X962,
                format=PublicFormat.UncompressedPoint,
            )
            _pub_str = _b64.urlsafe_b64encode(_pub_bytes).rstrip(b"=").decode("utf-8")
            # Store PEM-encoded private key for webpush signing
            _priv_str = _vapid.private_pem().decode("utf-8")
            database.set_setting("vapid_private_key", _priv_str)
            database.set_setting("vapid_public_key", _pub_str)
            logger.info("VAPID keys generated and stored")
    except Exception as e:
        logger.warning(f"Could not generate VAPID keys: {e}")

    logger.info("Portfolio Management API server started successfully")

    yield

    # Shutdown
    logger.info("Shutting down Portfolio Management API server...")
    remove_db_log_handler()
    database = None
    auth_manager = None
    api_key_manager = None


# Get settings for app configuration
settings = get_settings()

# Create FastAPI application
app = FastAPI(
    title=settings.title,
    description=settings.description,
    version=settings.version,
    lifespan=lifespan,
    docs_url="/docs",
    redoc_url="/redoc",
    openapi_url="/openapi.json",
)

# Add CORS middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# FastAPI's default 422 body, made JSON-safe: a NaN sent in a number field
# is echoed back as "nan" instead of failing to encode (a 500).
@app.exception_handler(RequestValidationError)
async def validation_exception_handler(
    request: Request, exc: RequestValidationError
) -> JSONResponse:
    """422 with ``{"detail": [errors]}``, NaN/infinity inputs as strings."""
    return JSONResponse(
        status_code=422,
        content={"detail": jsonable_encoder(json_safe(exc.errors()))},
    )


# Global exception handler
@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    """
    Global exception handler for unhandled exceptions.
    """
    logger.error(f"Unhandled exception: {exc}", exc_info=True)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={
            "error": "Internal Server Error",
            "message": "An unexpected error occurred. Please try again later.",
        },
    )


# Health check endpoint
@app.get("/health", tags=["Health"])
async def health_check() -> dict:
    """
    Health check endpoint to verify the API is running.
    """
    return {
        "status": "healthy",
        "message": "Portfolio Management API is running",
        "version": settings.version,
        "environment": settings.environment,
    }


# Root endpoint
@app.get("/", tags=["Root"])
async def root() -> dict:
    """
    Root endpoint with API information.
    """
    return {
        "message": f"Welcome to {settings.title}",
        "version": settings.version,
        "environment": settings.environment,
        "documentation": "/docs",
        "openapi": "/openapi.json",
    }


# Mount all domain routers.
#
# Every data router is protected at the router level with a single shared API
# key dependency, so no individual endpoint can accidentally ship without auth
# (a router-level dep can't be forgotten the way a per-endpoint one can). The
# only exceptions are ``auth`` (the login/registration surface itself) and
# ``public`` (the %-only summary, separately gated by ``PORTF_PUBLIC_VIEW``).
# ``tests/unit/test_auth_coverage.py`` enforces this allowlist permanently.
_PROTECTED = [Depends(require_api_key_dep)]

# Auth + public are intentionally not behind the global API key dependency.
app.include_router(
    auth.router,
    prefix="/api/v1/auth",
    tags=["Authentication"],
)

app.include_router(
    public.router,
    prefix="/api/v1/public",
    tags=["Public"],
)

app.include_router(
    assets.router,
    prefix="/api/v1/assets",
    tags=["Assets"],
    dependencies=_PROTECTED,
)

app.include_router(
    transactions.router,
    prefix="/api/v1/transactions",
    tags=["Transactions"],
    dependencies=_PROTECTED,
)

app.include_router(
    portfolios.router,
    prefix="/api/v1/portfolios",
    tags=["Portfolios"],
    dependencies=_PROTECTED,
)

app.include_router(
    entities.router,
    prefix="/api/v1/entities",
    tags=["Entities"],
    dependencies=_PROTECTED,
)

app.include_router(
    sectors.router,
    prefix="/api/v1/sectors",
    tags=["Sectors"],
    dependencies=_PROTECTED,
)

app.include_router(
    llm.router,
    prefix="/api/v1/llm",
    tags=["LLM"],
    dependencies=_PROTECTED,
)

app.include_router(
    tax.router,
    prefix="/api/v1/tax",
    tags=["Tax"],
    dependencies=_PROTECTED,
)

app.include_router(
    imports.router,
    prefix="/api/v1/import",
    tags=["Import"],
    dependencies=_PROTECTED,
)

app.include_router(
    exports.router,
    prefix="/api/v1/export",
    tags=["Export"],
    dependencies=_PROTECTED,
)

app.include_router(
    bookings.router,
    prefix="/api/v1/bookings",
    tags=["Bookings"],
    dependencies=_PROTECTED,
)

app.include_router(
    spending.router,
    prefix="/api/v1/spending",
    tags=["Spending"],
    dependencies=_PROTECTED,
)

app.include_router(
    utilities.router,
    prefix="/api/v1/utilities",
    tags=["Utilities"],
    dependencies=_PROTECTED,
)

app.include_router(
    sync.router,
    prefix="/api/v1/sync",
    tags=["Sync"],
    dependencies=_PROTECTED,
)

app.include_router(
    rebalance.router,
    prefix="/api/v1/rebalance",
    tags=["Rebalance"],
    dependencies=_PROTECTED,
)

app.include_router(
    research.router,
    prefix="/api/v1/research",
    tags=["Research"],
    dependencies=_PROTECTED,
)

app.include_router(
    analytics.router,
    prefix="/api/v1/analytics",
    tags=["Analytics"],
    dependencies=_PROTECTED,
)

app.include_router(
    fund_profiles.router,
    prefix="/api/v1/fund-profiles",
    tags=["Fund Profiles"],
    dependencies=_PROTECTED,
)

app.include_router(
    reports.router,
    prefix="/api/v1/reports",
    tags=["Reports"],
    dependencies=_PROTECTED,
)

app.include_router(
    watchlist.router,
    prefix="/api/v1/watchlist",
    tags=["Watchlist"],
    dependencies=_PROTECTED,
)

app.include_router(
    goals.router,
    prefix="/api/v1/goals",
    tags=["Goals"],
    dependencies=_PROTECTED,
)

app.include_router(
    budgets.router,
    prefix="/api/v1/budgets",
    tags=["Budget"],
    dependencies=_PROTECTED,
)

app.include_router(
    networth.router,
    prefix="/api/v1/networth",
    tags=["Net Worth"],
    dependencies=_PROTECTED,
)

app.include_router(
    allocate.router,
    prefix="/api/v1/allocate",
    tags=["Allocate"],
    dependencies=_PROTECTED,
)

app.include_router(
    retirement.router,
    prefix="/api/v1/retirement",
    tags=["Retirement"],
    dependencies=_PROTECTED,
)

app.include_router(
    wealth_scenarios.router,
    prefix="/api/v1/wealth-scenarios",
    tags=["Wealth Scenarios"],
    dependencies=_PROTECTED,
)

app.include_router(
    caps.router,
    prefix="/api/v1/caps",
    tags=["Caps"],
    dependencies=_PROTECTED,
)

app.include_router(
    decisions.router,
    prefix="/api/v1/decisions",
    tags=["Decisions"],
    dependencies=_PROTECTED,
)

app.include_router(
    saved_reports.router,
    prefix="/api/v1/saved-reports",
    tags=["Saved reports"],
    dependencies=_PROTECTED,
)

app.include_router(
    scenarios.router,
    prefix="/api/v1/scenarios",
    tags=["Scenarios"],
    dependencies=_PROTECTED,
)

app.include_router(
    deposits.router,
    prefix="/api/v1/deposits",
    tags=["Deposits"],
    dependencies=_PROTECTED,
)

app.include_router(
    market.router,
    prefix="/api/v1/market",
    tags=["Market Data"],
    dependencies=_PROTECTED,
)

app.include_router(
    action_items.router,
    prefix="/api/v1/action-items",
    tags=["Action Items"],
    dependencies=_PROTECTED,
)

app.include_router(
    dashboard.router,
    prefix="/api/v1/dashboard",
    tags=["Dashboard"],
    dependencies=_PROTECTED,
)

app.include_router(
    system.router,
    dependencies=_PROTECTED,
)

# vapid-key is public (browsers need it before they have an API key);
# /subscribe and /unsubscribe carry per-endpoint _auth dependencies.
app.include_router(
    notifications.router,
    prefix="/api/v1/notifications",
    tags=["Notifications"],
)


# Metrics, error tracking and tracing — each off unless configured
setup_observability(app, settings)


# Dependency injection for database, auth manager, and API key manager
app.dependency_overrides[get_database] = lambda: database
app.dependency_overrides[get_auth_manager] = lambda: auth_manager
app.dependency_overrides[get_api_key_manager] = lambda: api_key_manager


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app:app",
        host="localhost",
        port=8000,
        reload=True,
        log_level="info",
    )
