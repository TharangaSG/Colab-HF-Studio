#!/usr/bin/env python3
"""
Modal Sandbox bridge for Colab HF Studio.

Maintains a persistent Python kernel HTTP server inside each Modal GPU Sandbox
so loaded Hugging Face LLMs, diffusers pipelines, and background download/render
threads stay resident in GPU VRAM across API calls—matching Google Colab's
stateful kernel behavior while adding persistent Hugging Face Volume caching.

Commands (JSON output on stdout):
  status
  create --gpu <T4|L4|A10G|L40S|A100-40GB|A100-80GB|H100|H200|NONE> [--app <name>] [--volume <name>]
  terminate --sandbox-id <sb-xxx>
  exec --sandbox-id <sb-xxx> [--timeout <sec>]   (reads Python code from stdin)
"""

import argparse
import base64
import json
import os
import sys
import time

os.environ.setdefault("MODAL_IMAGE_BUILDER_VERSION", "2025.06")
import modal

DEFAULT_APP_NAME = os.environ.get("MODAL_APP_NAME", "colab-hf-studio")
DEFAULT_VOLUME_NAME = os.environ.get("MODAL_VOLUME_NAME", "colab-hf-studio-cache")

# Runs as the main process inside the Modal Sandbox container.
# Keeps _KERNEL_GLOBALS alive across requests so models remain loaded in GPU VRAM.
PERSISTENT_KERNEL_SERVER = r'''
import contextlib, io, json, os, threading, traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.makedirs("/content", exist_ok=True)
os.chdir("/content")

_KERNEL_GLOBALS = {"__name__": "__main__"}
_EXEC_LOCK = threading.Lock()

class KernelHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _send_json(self, status, payload):
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == "/health":
            self._send_json(200, {"ok": True})
            return
        self._send_json(404, {"ok": False})

    def do_POST(self):
        if self.path != "/exec":
            self._send_json(404, {"ok": False})
            return
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length).decode("utf-8")
        try:
            req = json.loads(body)
            code = req.get("code", "")
        except Exception as e:
            self._send_json(400, {"ok": False, "stdout": "", "stderr": str(e)})
            return

        stdout_buf = io.StringIO()
        stderr_buf = io.StringIO()
        ok = True
        with _EXEC_LOCK:
            try:
                compiled = compile(code, "<modal-studio-kernel>", "exec")
                with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
                    exec(compiled, _KERNEL_GLOBALS)
            except SystemExit as se:
                if se.code not in (None, 0):
                    ok = False
                    stderr_buf.write(f"SystemExit: {se.code}\n")
            except Exception:
                ok = False
                stderr_buf.write(traceback.format_exc())

        self._send_json(200, {
            "ok": ok,
            "stdout": stdout_buf.getvalue(),
            "stderr": stderr_buf.getvalue(),
        })

server = ThreadingHTTPServer(("127.0.0.1", 8787), KernelHandler)
print("MODAL_STUDIO_KERNEL_READY", flush=True)
server.serve_forever()
'''.strip()


def build_studio_image() -> modal.Image:
    # Cached permanently by Modal after first build (~1-2 min once, ~5s startup thereafter)
    return (
        modal.Image.from_registry(
            "nvidia/cuda:12.4.1-devel-ubuntu22.04",
            add_python="3.11",
        )
        .apt_install("git", "cmake", "ninja-build", "build-essential", "libgl1", "libglib2.0-0")
        .pip_install(
            "torch",
            "torchvision",
            "transformers>=4.51.0",
            "diffusers>=0.34.0",
            "accelerate>=0.34.0",
            "bitsandbytes>=0.44.0",
            "safetensors",
            "sentencepiece",
            "protobuf",
            "pillow",
            "huggingface_hub>=0.26.0",
            "hf_transfer",
        )
        .env({"HF_HUB_ENABLE_HF_TRANSFER": "1"})
    )


def emit(payload: dict, exit_code: int = 0):
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()
    sys.exit(exit_code)


def cmd_status(app_name: str):
    app = modal.App.lookup(app_name, create_if_missing=True)
    sandboxes = []
    for sb in modal.Sandbox.list(app_id=app.app_id):
        # Skip terminated sandboxes
        try:
            if sb.poll() is not None:
                continue
        except Exception:
            pass
        tags = {}
        try:
            tags = sb.get_tags() or {}
        except Exception:
            pass
        sandboxes.append({
            "id": sb.object_id,
            "gpu": tags.get("gpu", "GPU"),
            "specId": tags.get("spec_id", ""),
            "createdAt": tags.get("created_at", ""),
            "state": "ACTIVE",
        })

    emit({
        "ok": True,
        "appName": app_name,
        "appId": app.app_id,
        "sandboxes": sandboxes,
    })


def wait_for_kernel_ready(sb: modal.Sandbox, max_wait_sec: int = 60):
    deadline = time.time() + max_wait_sec
    probe = (
        "import urllib.request; "
        "r = urllib.request.urlopen('http://127.0.0.1:8787/health', timeout=3); "
        "print(r.status)"
    )
    while time.time() < deadline:
        try:
            proc = sb.exec("python3", "-c", probe, timeout=10)
            out = proc.stdout.read().strip()
            if out == "200":
                return True
        except Exception:
            pass
        time.sleep(1.5)
    return False


def cmd_create(app_name: str, volume_name: str, gpu: str, spec_id: str):
    app = modal.App.lookup(app_name, create_if_missing=True)
    vol = modal.Volume.from_name(volume_name, create_if_missing=True)
    image = build_studio_image()

    gpu_arg = None if gpu.upper() in ("NONE", "CPU", "") else gpu
    created_at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())

    sb = modal.Sandbox.create(
        "python3",
        "-c",
        PERSISTENT_KERNEL_SERVER,
        app=app,
        image=image,
        gpu=gpu_arg,
        cpu=4.0,
        memory=24576,       # 24 GB system RAM so 14B/FLUX/Chroma shards & nvcc never OOM
        volumes={"/root/.cache/huggingface": vol},
        timeout=7200,       # 2 hour max lifetime
        idle_timeout=1800,  # Auto-stop after 30 min idle to protect credits
        tags={
            "app": app_name,
            "gpu": "CPU" if gpu_arg is None else gpu_arg,
            "spec_id": spec_id or f"MODAL:{'CPU' if gpu_arg is None else gpu_arg}",
            "created_at": created_at,
        },
    )

    ready = wait_for_kernel_ready(sb, max_wait_sec=90)
    if not ready:
        emit({
            "ok": False,
            "error": "Modal Sandbox started, but the persistent Python kernel did not become ready in time.",
            "sandboxId": sb.object_id,
        }, exit_code=1)

    emit({
        "ok": True,
        "sandbox": {
            "id": sb.object_id,
            "gpu": "CPU" if gpu_arg is None else gpu_arg,
            "specId": spec_id or f"MODAL:{'CPU' if gpu_arg is None else gpu_arg}",
            "createdAt": created_at,
            "state": "ACTIVE",
        },
    })


def cmd_terminate(sandbox_id: str):
    sb = modal.Sandbox.from_id(sandbox_id)
    sb.terminate()
    emit({"ok": True, "deleted": True, "sandboxId": sandbox_id})


def cmd_exec(sandbox_id: str, timeout_sec: int):
    code = sys.stdin.read()
    sb = modal.Sandbox.from_id(sandbox_id)

    try:
        if sb.poll() is not None:
            emit({"ok": False, "error": f"Modal sandbox '{sandbox_id}' has terminated (not found)."}, exit_code=1)
    except Exception:
        pass

    payload_bytes = json.dumps({"code": code}).encode("utf-8")
    client_snippet = (
        "import sys, urllib.request\n"
        "data = sys.stdin.buffer.read()\n"
        "req = urllib.request.Request('http://127.0.0.1:8787/exec', data=data, headers={'Content-Type': 'application/json'}, method='POST')\n"
        f"with urllib.request.urlopen(req, timeout={max(15, int(timeout_sec))}) as resp:\n"
        "    print(resp.read().decode('utf-8'))\n"
    )

    proc = sb.exec("python3", "-c", client_snippet, timeout=max(20, int(timeout_sec) + 10))
    proc.stdin.write(payload_bytes)
    proc.stdin.write_eof()
    proc.stdin.drain()
    raw_out = proc.stdout.read().strip()
    raw_err = proc.stderr.read().strip()

    if not raw_out:
        emit({
            "ok": False,
            "error": raw_err or f"Modal sandbox '{sandbox_id}' returned no output (sandbox may have expired).",
        }, exit_code=1)

    try:
        parsed = json.loads(raw_out.splitlines()[-1])
    except Exception:
        emit({"ok": True, "stdout": raw_out, "stderr": raw_err})
        return

    emit({
        "ok": True,
        "kernelOk": parsed.get("ok", True),
        "stdout": parsed.get("stdout", ""),
        "stderr": parsed.get("stderr", "") or raw_err,
    })


def main():
    parser = argparse.ArgumentParser(description="Modal Sandbox bridge for Colab HF Studio")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_status = sub.add_parser("status")
    p_status.add_argument("--app", default=DEFAULT_APP_NAME)

    p_create = sub.add_parser("create")
    p_create.add_argument("--app", default=DEFAULT_APP_NAME)
    p_create.add_argument("--volume", default=DEFAULT_VOLUME_NAME)
    p_create.add_argument("--gpu", default="L4")
    p_create.add_argument("--spec-id", default="")

    p_term = sub.add_parser("terminate")
    p_term.add_argument("--sandbox-id", required=True)

    p_exec = sub.add_parser("exec")
    p_exec.add_argument("--sandbox-id", required=True)
    p_exec.add_argument("--timeout", type=int, default=120)

    args = parser.parse_args()

    try:
        if args.cmd == "status":
            cmd_status(args.app)
        elif args.cmd == "create":
            cmd_create(args.app, args.volume, args.gpu, args.spec_id)
        elif args.cmd == "terminate":
            cmd_terminate(args.sandbox_id)
        elif args.cmd == "exec":
            cmd_exec(args.sandbox_id, args.timeout)
    except Exception as exc:
        emit({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, exit_code=1)


if __name__ == "__main__":
    main()
