"""
FastAPI Dependencies for Portfolio Management System

This module provides dependency injection for database and authentication management.
"""

import functools
import inspect
from contextlib import nullcontext
from typing import Any, Callable

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials

from portf_manager.database import Database
from portf_manager.auth import AuthManager, UserSession, AuthenticationError
from .auth_middleware import APIKeyManager, require_api_key, optional_api_key

# Security scheme for JWT tokens
security = HTTPBearer()


def get_database() -> Database:
    """
    Dependency to get database instance.
    This will be overridden by the main app with the actual database instance.
    """
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database not available"
    )


def reuses_connection(endpoint: Callable[..., Any]) -> Callable[..., Any]:
    """Run a plain-``def`` endpoint inside ``Database.reuse_connection()``.

    For read-heavy GET endpoints that make hundreds of small reads (an asset
    and a price per holding): one shared connection per request thread saves
    re-reading the schema on every read. The database is the first keyword
    argument with a ``reuse_connection`` method (``db`` or ``database``).
    The signature is kept (``functools.wraps``), so FastAPI resolves the same
    dependencies. Plain ``def`` only: the connection belongs to the thread
    FastAPI runs the endpoint in.

    Args:
        endpoint: the route function.

    Returns:
        The wrapped function.
    """
    if inspect.iscoroutinefunction(endpoint):
        raise TypeError("reuses_connection wraps plain def endpoints only")

    @functools.wraps(endpoint)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        db = next(
            (
                v
                for v in kwargs.values()
                if callable(getattr(v, "reuse_connection", None))
            ),
            None,
        )
        with db.reuse_connection() if db is not None else nullcontext():
            return endpoint(*args, **kwargs)

    return wrapper


def get_auth_manager() -> AuthManager:
    """
    Dependency to get authentication manager instance.
    This will be overridden by the main app with the actual auth manager instance.
    """
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Authentication manager not available",
    )


def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security),
    auth_manager: AuthManager = Depends(get_auth_manager),
) -> UserSession:
    """
    Dependency to get current authenticated user from token.

    Args:
        credentials: HTTP authorization credentials
        auth_manager: Authentication manager instance

    Returns:
        UserSession: Current user session

    Raises:
        HTTPException: If authentication fails
    """
    try:
        # For now, we'll use a simple token-based approach
        # In a production system, you'd want to use proper JWT validation
        token = credentials.credentials

        # Check if there's a current session with matching token
        current_session = auth_manager.current_session
        if not current_session or current_session.session_token != token:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid authentication token",
                headers={"WWW-Authenticate": "Bearer"},
            )

        # Check if session is expired
        if current_session.is_expired():
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Session expired",
                headers={"WWW-Authenticate": "Bearer"},
            )

        # Refresh session activity
        current_session.refresh()

        return current_session

    except AuthenticationError as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(e),
            headers={"WWW-Authenticate": "Bearer"},
        )
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Authentication error",
        )


def get_current_user_id(current_user: UserSession = Depends(get_current_user)) -> int:
    """
    Dependency to get current user ID.

    Args:
        current_user: Current user session

    Returns:
        int: User ID
    """
    return current_user.user_id


def get_api_key_manager() -> "APIKeyManager":
    """
    Dependency to get API key manager instance.
    This will be overridden by the main app with the actual API key manager instance.
    """
    raise HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="API key manager not available",
    )


def get_optional_current_user(
    auth_manager: AuthManager = Depends(get_auth_manager),
) -> UserSession:
    """
    Dependency to get current user without requiring authentication.
    Used for endpoints that work with or without authentication.

    Args:
        auth_manager: Authentication manager instance

    Returns:
        UserSession or None: Current user session if authenticated, None otherwise
    """
    try:
        current_user = auth_manager.get_current_user()
        return auth_manager.current_session if current_user else None
    except Exception:
        return None


async def require_api_key_dep(
    request: Request,
    api_key_manager: "APIKeyManager" = Depends(get_api_key_manager),
) -> dict:
    """Router-level API key authentication dependency.

    Applied via ``include_router(..., dependencies=[Depends(require_api_key_dep)])``
    so every endpoint in a data router is protected by default — no per-endpoint
    dependency to forget. Raises 401 when the ``X-API-Key`` header is missing or
    invalid.
    """
    return await require_api_key(api_key_manager)(request)


def get_api_key_auth(api_key_manager: "APIKeyManager" = Depends(get_api_key_manager)):
    """
    Dependency factory to create API key authentication dependency.

    Args:
        api_key_manager: API key manager instance

    Returns:
        API key authentication dependency
    """
    return require_api_key(api_key_manager)


def get_optional_api_key_auth(
    api_key_manager: "APIKeyManager" = Depends(get_api_key_manager),
):
    """
    Dependency factory to create optional API key authentication dependency.

    Args:
        api_key_manager: API key manager instance

    Returns:
        Optional API key authentication dependency
    """
    return optional_api_key(api_key_manager)
