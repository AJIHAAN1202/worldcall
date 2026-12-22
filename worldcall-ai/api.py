#!/usr/bin/env python3
"""Small OpenAI-compatible HTTP API for the experimental WorldCall GPT."""
import hmac
import json
import os
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import torch

# Small CPU instances perform more predictably with one inference thread.
torch.set_num_threads(max(1, int(os.environ.get("WORLDCALL_TORCH_THREADS", "1"))))

from train import WorldCallGPT

ROOT = Path(__file__).resolve().parent
CHECKPOINT = Path(os.environ.get("WORLDCALL_MODEL_PATH", ROOT / "worldcall-small.pt"))
MODEL_ID = os.environ.get("WORLDCALL_AI_MODEL", "worldcall-small")
API_KEY = os.environ.get("WORLDCALL_AI_API_KEY", "")
MAX_BODY = 32_000
MAX_OUTPUT_TOKENS = 48
inference_lock = threading.Lock()
model = None
vocab = None
itos = None
context_size = None


def load_model():
    global model, vocab, itos, context_size
    if not CHECKPOINT.is_file():
        raise FileNotFoundError(f"Model checkpoint not found: {CHECKPOINT}")
    saved = torch.load(CHECKPOINT, map_location="cpu", weights_only=False)
    vocab = saved["vocab"]
    itos = saved["itos"]
    context_size = int(saved["context"])
    model = WorldCallGPT(len(vocab), context=context_size).cpu()
    model.load_state_dict(saved["model"])
    model.eval()


def answer_messages(messages, max_tokens=96, temperature=0.7):
    # The starter model is character-level and has a very small context window.
    # Keep only recent text and clearly mark the final user turn.
    parts = []
    for item in messages[-8:]:
        if not isinstance(item, dict):
            continue
        role = str(item.get("role", "user"))[:20]
        content = item.get("content", "")
        if isinstance(content, list):
            content = " ".join(str(x.get("text", "")) for x in content if isinstance(x, dict))
        if not isinstance(content, str):
            content = str(content)
        parts.append(("WorldCall" if role == "assistant" else "User") + ": " + content[:1800])
    prompt = "\n".join(parts) + "\nWorldCall:"
    prompt_ids = [vocab.get(ch, vocab.get(" ", 0)) for ch in prompt]
    prompt_ids = prompt_ids[-context_size:]
    ids = torch.tensor([prompt_ids], dtype=torch.long)
    count = max(1, min(int(max_tokens), MAX_OUTPUT_TOKENS))
    temp = max(0.2, min(float(temperature), 1.2))
    with inference_lock, torch.inference_mode():
        generated = model.generate(ids, count, temperature=temp)[0].tolist()
    continuation = "".join(itos[index] for index in generated[len(prompt_ids):])
    # Character-level generation often continues into the next training example.
    for marker in ("\nUser:", "\nWorldCall:"):
        if marker in continuation:
            continuation = continuation.split(marker, 1)[0]
    return continuation.strip() or "I am still an experimental model and could not form a useful reply."


class Handler(BaseHTTPRequestHandler):
    server_version = "WorldCallAI/0.1"

    def log_message(self, fmt, *args):
        print("%s - %s" % (self.address_string(), fmt % args), flush=True)

    def send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {
                "ok": True, "service": "worldcall-ai",
                "model_loaded": model is not None, "model": MODEL_ID
            })
        elif self.path == "/v1/models":
            self.send_json(200, {"object": "list", "data": [
                {"id": MODEL_ID, "object": "model", "owned_by": "worldcall"}
            ]})
        else:
            self.send_json(404, {"error": {"message": "Not found", "type": "not_found"}})

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            self.send_json(404, {"error": {"message": "Not found", "type": "not_found"}})
            return
        if API_KEY:
            supplied = self.headers.get("Authorization", "")
            expected = "Bearer " + API_KEY
            if not hmac.compare_digest(supplied, expected):
                self.send_json(401, {"error": {"message": "Invalid API key", "type": "authentication_error"}})
                return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 1 or length > MAX_BODY:
                self.send_json(413, {"error": {"message": "Request body is missing or too large", "type": "invalid_request_error"}})
                return
            payload = json.loads(self.rfile.read(length))
            messages = payload.get("messages")
            if not isinstance(messages, list) or not messages:
                self.send_json(400, {"error": {"message": "messages must be a non-empty array", "type": "invalid_request_error"}})
                return
            if payload.get("model") not in (None, MODEL_ID):
                self.send_json(404, {"error": {"message": "Unknown model", "type": "model_not_found"}})
                return
            started = time.time()
            print("WorldCall AI inference started", flush=True)
            content = answer_messages(
                messages,
                payload.get("max_tokens", 96),
                payload.get("temperature", 0.7)
            )
            print(f"WorldCall AI inference completed in {time.time() - started:.2f}s", flush=True)
            self.send_json(200, {
                "id": "chatcmpl-" + uuid.uuid4().hex[:24],
                "object": "chat.completion",
                "created": int(time.time()),
                "model": MODEL_ID,
                "choices": [{
                    "index": 0,
                    "message": {"role": "assistant", "content": content},
                    "finish_reason": "stop"
                }],
                "usage": {"prompt_tokens": 0, "completion_tokens": len(content), "total_tokens": len(content)},
                "x_worldcall_latency_seconds": round(time.time() - started, 3)
            })
        except (ValueError, TypeError, json.JSONDecodeError) as exc:
            self.send_json(400, {"error": {"message": "Invalid request: " + str(exc), "type": "invalid_request_error"}})
        except Exception as exc:
            print("Inference error:", str(exc), flush=True)
            self.send_json(503, {"error": {"message": "WorldCall AI is temporarily unavailable", "type": "server_error"}})


def main():
    global model
    load_model()
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8000"))
    print(f"WorldCall AI model {MODEL_ID} loaded on CPU; listening on {host}:{port}", flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()


if __name__ == "__main__":
    main()
