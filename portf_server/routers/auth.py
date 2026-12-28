"""
Authentication Router for Portfolio Management API

Handles user registration, login, logout, and user management.
"""

import logging
import os
import time
from collections import defaultdict, deque
from functools import lru_cache
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.security import HTTPBearer
from pydantic import BaseModel, Field

from portf_manager.auth import AuthManager, AuthenticationError
from portf_manager.database import Database

from ..dependencies import get_database, get_auth_manager, get_current_user
from ..settings import get_settings
from ..shared_login import (
    FLOW_SECONDS,
    TICKET_SECONDS,
    SharedLogin,
    SharedLoginError,
    from_settings,
)
from ..schemas.auth import (
    UserRegistrationRequest,
    UserLoginRequest,
    UserResponse,
    LoginResponse,
    ChangePasswordRequest,
    MessageResponse,
)

router = APIRouter()
security = HTTPBearer()
logger = logging.getLogger(__name__)

# Brute-force slowdown for credential endpoints. In-process (per worker), keyed
# by client IP + username: enough to throttle online guessing without external
# infrastructure. A full solution would centralise this in the DB/Redis.
_LOGIN_MAX_ATTEMPTS = 5
_LOGIN_WINDOW_SECONDS = 60.0
_login_attempts: dict[str, deque] = defaultdict(deque)


def _enforce_login_rate_limit(request: Request, username: str) -> None:
    """Raise 429 if too many recent attempts for this client/username."""
    client = request.client.host if request.client else "unknown"
    key = f"{client}:{username}"
    now = time.time()
    attempts = _login_attempts[key]
    while attempts and now - attempts[0] > _LOGIN_WINDOW_SECONDS:
        attempts.popleft()
    if len(attempts) >= _LOGIN_MAX_ATTEMPTS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many login attempts. Please wait a minute and try again.",
        )
    attempts.append(now)


class LoginKeyResponse(BaseModel):
    """Response for password login that returns the API key for data calls."""

    api_key: str
    username: str


@router.post("/login-key", response_model=LoginKeyResponse)
async def login_for_api_key(
    login_data: UserLoginRequest,
    request: Request,
    auth_manager: AuthManager = Depends(get_auth_manager),
):
    """Validate username/password and return the server API key.

    The web client uses ``X-API-Key`` for all data endpoints. This bridges a
    username/password login to that scheme: on valid credentials it returns the
    configured ``SERVER_API_KEY`` so the browser can use it for subsequent calls.
    """
    _enforce_login_rate_limit(request, login_data.username)
    try:
        auth_manager.login(login_data.username, login_data.password)
    except AuthenticationError as e:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(e))
    api_key = os.getenv("SERVER_API_KEY")
    if not api_key:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Server API key is not configured",
        )
    return LoginKeyResponse(api_key=api_key, username=login_data.username)


# --- Shared login (OpenID Connect), see shared_login.py ---------------------
_SSO_PATH = "/api/v1/auth/sso"
_SSO_FLOW_COOKIE = "pfm_signin"
_SSO_TICKET_COOKIE = "pfm_ticket"


@lru_cache(maxsize=1)
def get_shared_login() -> Optional[SharedLogin]:
    """The configured shared login, or None when it is off."""
    return from_settings(get_settings(), _SSO_PATH + "/callback")


def _require_shared_login() -> SharedLogin:
    login = get_shared_login()
    if login is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "The shared login is off")
    return login


def _sso_cookie(response: Response, name: str, value: str, seconds: int) -> None:
    response.set_cookie(
        name,
        value,
        max_age=seconds,
        path=_SSO_PATH,
        httponly=True,
        secure=True,
        samesite="lax",
    )


@router.get("/sso")
def shared_login_state() -> dict:
    """Whether the web client should offer the shared login."""
    return {"enabled": get_shared_login() is not None}


@router.get("/sso/login")
def shared_login_start(
    request: Request, login: SharedLogin = Depends(_require_shared_login)
) -> Response:
    """Send the browser to the login server."""
    if request.headers.get("host", "").lower() != login.host:
        # Opened on another address (the LAN one): the answer comes back to the
        # public address, so the cookie has to be set there.
        return RedirectResponse(f"https://{login.host}{_SSO_PATH}/login", 303)
    try:
        url, kept = login.start()
    except SharedLoginError as exc:
        logger.warning("Shared login not started: %s", exc)
        return RedirectResponse("/?sso=failed", 303)
    response = RedirectResponse(url, 303, {"cache-control": "no-store"})
    _sso_cookie(response, _SSO_FLOW_COOKIE, kept, FLOW_SECONDS)
    return response


@router.get("/sso/callback")
def shared_login_callback(
    request: Request,
    code: str = "",
    state: str = "",
    login: SharedLogin = Depends(_require_shared_login),
) -> Response:
    """Check the login server's answer and leave a one-time ticket for the key."""
    try:
        login.finish(code, state, request.cookies.get(_SSO_FLOW_COOKIE, ""))
        response = RedirectResponse("/?sso=done", 303, {"cache-control": "no-store"})
        _sso_cookie(response, _SSO_TICKET_COOKIE, login.new_ticket(), TICKET_SECONDS)
    except SharedLoginError as exc:
        logger.warning("Shared login refused: %s", exc)
        response = RedirectResponse("/?sso=failed", 303, {"cache-control": "no-store"})
    response.delete_cookie(_SSO_FLOW_COOKIE, path=_SSO_PATH)
    return response


@router.post("/sso/key")
def shared_login_key(
    request: Request, login: SharedLogin = Depends(_require_shared_login)
) -> Response:
    """Swap the one-time ticket for the API key, like ``/login-key`` does."""
    if not login.use_ticket(request.cookies.get(_SSO_TICKET_COOKIE, "")):
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED, "That sign-in has expired. Try again."
        )
    api_key = os.getenv("SERVER_API_KEY")
    if not api_key:
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR, "Server API key is not configured"
        )
    response = JSONResponse({"api_key": api_key}, headers={"cache-control": "no-store"})
    response.delete_cookie(_SSO_TICKET_COOKIE, path=_SSO_PATH)
    return response


class ChangePasswordKeyRequest(BaseModel):
    """Change-password for the API-key (web) auth model: the current password
    itself is the gate, so no Bearer session token is required."""

    username: str
    current_password: str
    new_password: str = Field(..., min_length=8, description="New password (min 8)")


@router.post("/change-password-key", response_model=MessageResponse)
async def change_password_with_key(
    data: ChangePasswordKeyRequest,
    request: Request,
    auth_manager: AuthManager = Depends(get_auth_manager),
):
    """Change a user's password from the web client.

    The web logs in via ``/login-key`` (shared API key), so the session-based
    ``/change-password`` doesn't apply. Here, knowing the current password is
    the authorisation: we verify it via ``login`` (which sets the session),
    then update to the new password.
    """
    _enforce_login_rate_limit(request, data.username)
    try:
        auth_manager.login(data.username, data.current_password)
        auth_manager.change_password(data.current_password, data.new_password)
    except AuthenticationError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    return MessageResponse(message="Password changed successfully")


@router.post(
    "/register", response_model=UserResponse, status_code=status.HTTP_201_CREATED
)
async def register_user(
    user_data: UserRegistrationRequest,
    auth_manager: AuthManager = Depends(get_auth_manager),
    db: Database = Depends(get_database),
):
    """
    Register a new user.

    Args:
        user_data: User registration data
        auth_manager: Authentication manager
        db: Database instance

    Returns:
        UserResponse: Created user information

    Raises:
        HTTPException: If registration is disabled or fails
    """
    # Self-service registration is gated: with it open, anyone could register
    # and then exchange those credentials for the shared API key via /login-key.
    if not get_settings().allow_registration:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Self-service registration is disabled.",
        )
    try:
        user_id = auth_manager.register_user(
            username=user_data.username,
            email=user_data.email,
            password=user_data.password,
            full_name=user_data.full_name,
        )

        # Get the created user
        user_dict = db.get_user(user_id)
        if not user_dict:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to retrieve created user",
            )

        return UserResponse(**user_dict)

    except AuthenticationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
        )
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Registration failed",
        )


@router.post("/login", response_model=LoginResponse)
async def login_user(
    login_data: UserLoginRequest,
    request: Request,
    auth_manager: AuthManager = Depends(get_auth_manager),
    db: Database = Depends(get_database),
):
    """
    Login user and create session.

    Args:
        login_data: Login credentials
        auth_manager: Authentication manager
        db: Database instance

    Returns:
        LoginResponse: Login response with token and user info

    Raises:
        HTTPException: If login fails
    """
    _enforce_login_rate_limit(request, login_data.username)
    try:
        session = auth_manager.login(login_data.username, login_data.password)

        # Get full user data
        user_dict = db.get_user(session.user_id)
        if not user_dict:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="Failed to retrieve user data",
            )

        return LoginResponse(
            access_token=session.session_token,
            token_type="bearer",
            user=UserResponse(**user_dict),
        )

    except AuthenticationError as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(e),
        )
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Login failed",
        )


@router.post("/logout", response_model=MessageResponse)
async def logout_user(
    auth_manager: AuthManager = Depends(get_auth_manager),
    current_user=Depends(get_current_user),
):
    """
    Logout current user and clear session.

    Args:
        auth_manager: Authentication manager
        current_user: Current authenticated user

    Returns:
        MessageResponse: Logout confirmation
    """
    try:
        auth_manager.logout()
        return MessageResponse(message="Successfully logged out")

    except Exception:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Logout failed",
        )


@router.get("/me", response_model=UserResponse)
async def get_current_user_info(
    current_user=Depends(get_current_user),
    db: Database = Depends(get_database),
):
    """
    Get current user information.

    Args:
        current_user: Current authenticated user
        db: Database instance

    Returns:
        UserResponse: Current user information
    """
    try:
        user_dict = db.get_user(current_user.user_id)
        if not user_dict:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="User not found",
            )

        return UserResponse(**user_dict)

    except Exception:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Failed to retrieve user information",
        )


@router.post("/change-password", response_model=MessageResponse)
async def change_password(
    password_data: ChangePasswordRequest,
    auth_manager: AuthManager = Depends(get_auth_manager),
    current_user=Depends(get_current_user),
):
    """
    Change user password.

    Args:
        password_data: Password change data
        auth_manager: Authentication manager
        current_user: Current authenticated user

    Returns:
        MessageResponse: Password change confirmation

    Raises:
        HTTPException: If password change fails
    """
    try:
        auth_manager.change_password(
            password_data.current_password,
            password_data.new_password,
        )

        return MessageResponse(message="Password changed successfully")

    except AuthenticationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(e),
        )
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Password change failed",
        )
