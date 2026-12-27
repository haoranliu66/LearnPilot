"""Local, ungraded S01 checks. Build both binaries first (see LEARNPILOT.md)."""
from __future__ import annotations

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import subprocess
import threading
import time
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import httpx
import pytest

from deeptutor.api.routers import learnpilot as api
from deeptutor.services.session import SQLiteSessionStore

ROOT = Path(__file__).resolve().parents[2]
SUFFIX = ".exe" if os.name == "nt" else ""
GO = ROOT / f"services/learning-go/learning-go{SUFFIX}"
RUST = ROOT / f"services/compute-rs/target/debug/compute-rs{SUFFIX}"
V1 = {"X-Learning-Version": "1"}


@contextmanager
def child(binary, **settings):
    process = subprocess.Popen(
        [str(binary)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        env={"SystemRoot": os.environ.get("SystemRoot", ""), "LP_WATCH_STDIN": "1", **settings},
        cwd=binary.parent, text=True,
    )
    try:
        port = json.loads(process.stdout.readline())["port"]
        assert 0 < port < 65536
        yield process, str(port)
    finally:
        process.stdin.close()
        try:
            process.wait(timeout=4)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
            pytest.fail("service did not exit on EOF")
        for line in process.stderr:
            assert all(key not in line for key in ("Bearer", "operation_id", "session_id", "linear"))
            print(line.strip())


@pytest.fixture
def client(tmp_path, monkeypatch):
    db = SQLiteSessionStore(tmp_path / "session.sqlite3")
    monkeypatch.setattr(api, "get_session_store", lambda: db)
    app = FastAPI()
    app.include_router(api.router)
    with TestClient(app) as c:
        yield c


@contextmanager
def connect(monkeypatch, rust_port, key):
    token = secrets.token_hex(32)
    with child(GO, LEARNING_TOKEN=token, COMPUTE_TOKEN=key, COMPUTE_PORT=rust_port) as (go, port):
        monkeypatch.setenv("LEARNING_PORT", port)
        monkeypatch.setenv("LEARNING_TOKEN", token)
        yield go, port, token


def operation(c):
    return {"session_id": c.post("/session").json()["session_id"],
            "operation_id": uuid4().hex, "linear": {"k": -2, "b": 4, "xs": [0, 2]}}


def test_real_chain_replay_restart_and_read_only_fallback(client, monkeypatch):
    key = secrets.token_hex(32)
    op = operation(client)
    with child(RUST, COMPUTE_TOKEN=key) as (rust, port):
        with connect(monkeypatch, port, key) as (_, go_port, token):
            health = client.get("/health/ready")
            assert health.status_code == 200 and health.json()["capabilities"] == ["linear.sample"]
            def submit(data):
                return client.post("/guide/next", headers=V1, json=data)
            first = submit(op)
            assert first.status_code == 200, first.text
            event = first.json()["event"]
            assert event["type"] == "result"
            assert event["metadata"]["points"] == [{"x": 0, "y": 4}, {"x": 2, "y": 0}]
            assert submit(op).json()["event"]["metadata"] == event["metadata"]
            other = dict(op, linear={"k": 0.5, "b": -2, "xs": [-3, 0, 0.25]})
            assert submit(other).json()["error"]["code"] == "operation_conflict"
            other["operation_id"] = uuid4().hex
            assert [p["y"] for p in submit(other).json()["event"]["metadata"]["points"]] == [-3.5, -2, -1.875]
            with httpx.Client(trust_env=False) as local:
                for address, auth in ((port, key), (go_port, token)):
                    url = f"http://127.0.0.1:{address}/health/ready"
                    assert local.get(url, headers=V1).status_code == 401
                    resp = local.get(url, headers={"Authorization": "Bearer " + auth,
                        "X-Request-ID": uuid4().hex, "X-Learning-Version": "2"})
                    assert resp.status_code == 409 and resp.json()["error"]["code"] == "incompatible_version"
            rust.terminate()
            rust.wait(timeout=3)
            assert client.get("/health/ready").status_code == 503
            retry = dict(op, operation_id=uuid4().hex)
            assert submit(retry).status_code == 503
    assert client.get("/health/ready").status_code == 503
    with child(RUST, COMPUTE_TOKEN=key) as (_, port), connect(monkeypatch, port, key):
        assert submit(retry).json()["event"]["metadata"]["points"] == event["metadata"]["points"]


def test_session_version_and_input_validation(client, monkeypatch):
    op = operation(client)
    assert client.post("/guide/next", json=op).status_code == 409
    assert client.post("/guide/next", headers=V1, json=dict(op, session_id="other")).status_code == 404
    for linear in ({"k": 5, "b": 6, "xs": []}, {"k": 1e7, "b": 0, "xs": [0]},
                   {"k": True, "b": 0, "xs": [1]}, {"script": "private_marker"}):
        r = client.post("/guide/next", json=dict(op, linear=linear), headers=V1)
        assert r.status_code == 400 and "private_marker" not in r.text
    monkeypatch.delenv("LEARNING_TOKEN", raising=False)
    assert client.get("/health/ready").status_code == 503


@pytest.mark.parametrize(("case", "status", "code"), [
    ("slow", 504, "timeout"), ("wrong_version", 409, "incompatible_version"),
    ("wrong_id", 502, "invalid_response"),
])
def test_fault_injection_through_go(client, monkeypatch, case, status, code):
    reached = threading.Event()

    class FakeCompute(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            assert set(data) == {"k", "b", "xs"}
            reached.set()
            if case == "slow":
                time.sleep(1.5)
                return
            body = json.dumps({"version": "2" if case == "wrong_version" else "1",
                               "request_id": uuid4().hex if case == "wrong_id" else self.headers["X-Request-ID"]})
            self.send_response(200)
            self.end_headers()
            self.wfile.write(body.encode())

    monkeypatch.setattr(api, "TIMEOUT_MS", 600)
    with ThreadingHTTPServer(("127.0.0.1", 0), FakeCompute) as fake:
        threading.Thread(target=fake.serve_forever, daemon=True).start()
        try:
            with connect(monkeypatch, str(fake.server_port), secrets.token_hex(32)):
                op = operation(client)
                start = time.monotonic()
                r = client.post("/guide/next", headers=V1, json=op)
                assert reached.wait(1)
                assert time.monotonic() - start < 1.4
                assert r.status_code == status and r.json()["error"]["code"] == code
                assert "event" not in r.json()
        finally:
            fake.shutdown()


def test_original_pdf_is_text_not_a_screenshot():
    import pymupdf
    with pymupdf.open(ROOT / "web/public/learnpilot/linear.pdf") as doc:
        assert len(doc) == 2
        assert "从数表读变化" in doc[0].get_text()
        assert "从表格到坐标" in doc[1].get_text()


def test_contract_and_feature_switch(monkeypatch):
    from unittest.mock import Mock

    from jsonschema import Draft202012Validator
    from deeptutor.api.module_routes import mount_module_routes
    from deeptutor.api.routers.auth import require_auth

    contract = ROOT / "contracts/learning/v1"
    schema = json.loads((contract / "schema.json").read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema)
    example = json.loads((contract / "example.json").read_text(encoding="utf-8"))
    validator.validate(example)
    validator.validate(example["linear"])
    assert not validator.is_valid({**example, "script": "unknown"})
    for flag in ("0", "1"):
        monkeypatch.setenv("LEARNPILOT_ENABLED", flag)
        loader = Mock()
        mount_module_routes(FastAPI(), loader)
        routes = [call for call in loader.include.call_args_list
                  if call.args[0] == "deeptutor.api.routers.learnpilot:router"]
        assert len(routes) == int(flag)
        if flag == "1":
            assert routes[0].kwargs["dependencies"][0].dependency is require_auth
