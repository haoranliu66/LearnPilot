"""Authenticated translation between a DeepTutor session and the local v1 service."""

import asyncio
from contextlib import suppress
import hashlib
import hmac
import json
import os
import sys
from time import monotonic_ns, time_ns
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from deeptutor.core.stream import StreamEvent, StreamEventType
from deeptutor.multi_user.learning_access import assert_learning_surface
from deeptutor.services.session import get_session_store

VERSION = "1"
CAPABILITY = "linear.sample"
TIMEOUT_MS = 2500
Number = Annotated[float, Field(ge=-1e6, le=1e6, allow_inf_nan=False)]


async def reading_access() -> None:
    assert_learning_surface("reading")


router = APIRouter(dependencies=[Depends(reading_access)])


class Linear(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    k: Number
    b: Number
    xs: list[Number] = Field(min_length=1, max_length=64)


class Operation(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    session_id: str = Field(min_length=1, max_length=128, pattern=r"^[a-zA-Z0-9_-]+$")
    operation_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    linear: Linear


class Point(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    x: Number
    y: float = Field(ge=-1.000001e12, le=1.000001e12, allow_inf_nan=False)


def failure(rid: str, status: int, code: str) -> JSONResponse:
    return JSONResponse({
        "version": VERSION, "request_id": rid,
        "error": {"code": code, "retryable": status >= 500 or status == 499},
    }, status_code=status)


async def exchange(request: Request, rid: str, task: Operation | None) -> JSONResponse:
    token = os.getenv("LEARNING_TOKEN", "")
    port = os.getenv("LEARNING_PORT", "")
    if len(token) < 32 or not port.isdecimal() or not 0 < int(port) <= 65535:
        return failure(rid, 503, "unavailable")
    headers = {
        "Authorization": f"Bearer {token}", "X-Request-ID": rid,
        "X-Learning-Version": VERSION,
        "X-Deadline-Ms": str(time_ns() // 1_000_000 + TIMEOUT_MS),
    }
    url = f"http://127.0.0.1:{port}"
    payload = None
    if task:
        payload = task.model_dump()
        # Only an ephemeral scoped handle travels to Go. Rust sees no session at all.
        payload["session_id"] = hmac.new(
            token.encode(), task.session_id.encode(), hashlib.sha256
        ).hexdigest()[:32]
    path = "/v1/guide/next" if task else "/health/ready"
    async with httpx.AsyncClient(trust_env=False, timeout=TIMEOUT_MS / 1000) as client:
        call = asyncio.create_task(client.request(
            "POST" if task else "GET", url + path, headers=headers, json=payload
        ))
        try:
            while not call.done():
                await asyncio.wait({call}, timeout=0.05)
                if not call.done() and await request.is_disconnected():
                    return failure(rid, 499, "cancelled")
            response = call.result()
        finally:
            if not call.done():
                call.cancel()
                with suppress(asyncio.CancelledError, httpx.HTTPError):
                    await call
    data = response.json()
    if not isinstance(data, dict) or data.get("request_id") != rid:
        return failure(rid, 502, "invalid_response")
    if data.get("version") != VERSION:
        return failure(rid, 409, "incompatible_version")
    if response.status_code != 200:
        # Never forward diagnostics, user input or a service credential.
        error = data.get("error")
        code = error.get("code") if isinstance(error, dict) else None
        allowed = {
            "incompatible_version": 409, "operation_conflict": 409,
            "invalid_request": 400, "timeout": 504, "cancelled": 499,
            "unavailable": 503, "invalid_response": 502,
        }
        if isinstance(code, str) and allowed.get(code) == response.status_code:
            return failure(rid, response.status_code, code)
        return failure(rid, 503, "unavailable")
    envelope = {"version": VERSION, "request_id": rid}
    if not task:
        if data.get("capabilities") != [CAPABILITY]:
            return failure(rid, 409, "incompatible_version")
        return JSONResponse({**envelope, "capabilities": [CAPABILITY]})
    if not isinstance(data.get("points"), list) or len(data["points"]) != len(task.linear.xs):
        return failure(rid, 502, "invalid_response")
    points = [Point.model_validate(row) for row in data["points"]]
    if [p.x for p in points] != task.linear.xs:
        return failure(rid, 502, "invalid_response")
    event = StreamEvent(
        type=StreamEventType.RESULT, source="learnpilot", stage=CAPABILITY,
        session_id=task.session_id,
        metadata={"operation_id": task.operation_id, "points": [p.model_dump() for p in points]},
    )
    return JSONResponse({**envelope, "event": event.to_dict()})


async def relay(request: Request, rid: str, task: Operation | None = None) -> JSONResponse:
    start = monotonic_ns()
    try:
        async with asyncio.timeout(TIMEOUT_MS / 1000):
            result = await exchange(request, rid, task)
    except (TimeoutError, httpx.TimeoutException):
        result = failure(rid, 504, "timeout")
    except httpx.HTTPError:
        result = failure(rid, 503, "unavailable")
    except (ValidationError, ValueError):
        result = failure(rid, 502, "invalid_response")
    if task:
        print(json.dumps({
            "service": "deeptutor", "request_id": rid, "status": result.status_code,
            "elapsed_us": (monotonic_ns() - start) // 1000,
        }), file=sys.stderr, flush=True)
    return result


@router.get("/health/ready")
async def ready(request: Request) -> JSONResponse:
    return await relay(request, uuid4().hex)


@router.post("/session")
async def session() -> dict[str, str]:
    row = await get_session_store().create_session(title="LearnPilot · 一次函数")
    return {"session_id": row["id"], "version": VERSION}


@router.post("/guide/next")
async def guide(request: Request) -> JSONResponse:
    rid = uuid4().hex
    if request.headers.get("X-Learning-Version") != VERSION:
        return failure(rid, 409, "incompatible_version")
    # Read a bounded JSON envelope. FastAPI's default 422 would echo raw inputs.
    buf = bytearray()
    async for chunk in request.stream():
        if len(buf) + len(chunk) > 8192:
            return failure(rid, 413, "invalid_request")
        buf.extend(chunk)
    try:
        task = Operation.model_validate_json(buf)
    except ValidationError:
        return failure(rid, 400, "invalid_request")
    if not await get_session_store().get_session(task.session_id):
        return failure(rid, 404, "unknown_session")
    return await relay(request, rid, task)
