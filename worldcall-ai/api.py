#!/usr/bin/env python3
"""Self-hosted WorldCall AI: local Qwen3 generation + reviewed knowledge retrieval.

The model runs inside this service. Requests are not forwarded to an AI API.
"""
import hmac
import json
import math
import os
import re
import time
import uuid
from collections import Counter, OrderedDict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock

ROOT = Path(__file__).resolve().parent
KNOWLEDGE_PATH = Path(os.environ.get("WORLDCALL_KNOWLEDGE_PATH", ROOT / "knowledge.json"))
MODEL_PATH = Path(os.environ.get("WORLDCALL_LLM_MODEL_PATH", "/app/models/qwen3-0.6b-q2.gguf"))
MODEL_ID = os.environ.get("WORLDCALL_AI_MODEL", "worldcall-small")
API_KEY = os.environ.get("WORLDCALL_AI_API_KEY", "")
MAX_BODY = 32_000
MAX_OUTPUT_TOKENS = 128
MODEL_CONTEXT = max(512, min(int(os.environ.get("WORLDCALL_LLM_CONTEXT", "1024")), 2048))
MODEL_THREADS = max(1, min(int(os.environ.get("WORLDCALL_LLM_THREADS", "2")), 4))
inference_lock = Lock()
response_cache = OrderedDict()
RESPONSE_CACHE_LIMIT = 64
llm = None
model_load_error = None

STOP_WORDS = {
    "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
    "to", "of", "in", "on", "at", "for", "from", "with", "and", "or",
    "do", "does", "did", "what", "why", "how", "can", "could", "would",
    "should", "i", "me", "my", "you", "your", "it", "this", "that",
    "please", "tell", "explain", "about", "more", "give", "show"
}
SYNONYMS = {
    "pc": "computer", "laptop": "computer", "desktop": "computer",
    "programming": "coding", "programme": "program", "programmes": "program",
    "neural": "network", "networks": "network", "transformers": "transformer",
    "studying": "study", "revision": "study", "revise": "study",
    "passwords": "password", "login": "account", "log in": "account",
    "calls": "call", "calling": "call", "meetings": "meeting",
    "messages": "chat", "messaging": "chat", "chats": "chat",
}

def tokenize(value):
    words = re.findall(r"[a-z0-9]+", str(value).lower())
    result = []
    for word in words:
        word = SYNONYMS.get(word, word)
        if len(word) > 4 and word.endswith("s"):
            word = word[:-1]
        if word not in STOP_WORDS and len(word) > 1:
            result.append(word)
    return result

def load_knowledge():
    if not KNOWLEDGE_PATH.is_file():
        raise FileNotFoundError(f"Knowledge file not found: {KNOWLEDGE_PATH}")
    raw = json.loads(KNOWLEDGE_PATH.read_text(encoding="utf-8"))
    if not isinstance(raw, list) or not raw:
        raise ValueError("knowledge.json must contain a non-empty list")
    entries = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        question = str(item.get("question", "")).strip()
        answer = str(item.get("answer", "")).strip()
        keywords = item.get("keywords", [])
        if question and answer and isinstance(keywords, list):
            terms = tokenize(question + " " + " ".join(map(str, keywords)))
            entries.append({"question": question, "answer": answer, "terms": Counter(terms)})
    if not entries:
        raise ValueError("No valid knowledge entries were found")
    return entries

def retrieve_answer(query, history, entries):
    query_terms = tokenize(query)
    if len(query_terms) < 3 and history:
        previous = " ".join(
            str(item.get("content", "")) for item in history[-6:]
            if isinstance(item, dict) and item.get("role") == "user"
        )
        query_terms = tokenize(previous + " " + query)
    if not query_terms:
        return None, 0.0

    document_frequency = Counter()
    for entry in entries:
        document_frequency.update(set(entry["terms"]))
    total = len(entries)
    query_counts = Counter(query_terms)
    ranked = []
    for entry in entries:
        score = 0.0
        matched = 0
        for term, qcount in query_counts.items():
            frequency = entry["terms"].get(term, 0)
            if frequency:
                matched += 1
                inverse_frequency = math.log(1 + (total + 1) / (1 + document_frequency[term]))
                score += inverse_frequency * min(frequency, 1) * min(qcount, 2)
        coverage = matched / max(1, len(query_counts))
        score *= (0.55 + 0.9 * coverage)
        if query.strip().lower() == entry["question"].lower():
            score += 5.0
        ranked.append((score, coverage, entry))
    ranked.sort(key=lambda item: item[0], reverse=True)
    if not ranked:
        return None, 0.0
    score, coverage, best = ranked[0]
    if score < 1.45 or (len(query_counts) >= 3 and coverage < 0.34):
        return None, score
    return best["answer"], score

def message_text(value):
    if isinstance(value, list):
        return " ".join(
            str(item.get("text", "")) for item in value if isinstance(item, dict)
        )
    return value if isinstance(value, str) else str(value or "")

def build_prompt_messages(messages, entries):
    valid = [item for item in messages[-16:] if isinstance(item, dict)]
    user_turns = [item for item in valid if item.get("role") == "user"]
    if not user_turns:
        raise ValueError("A user message is required.")
    question = message_text(user_turns[-1].get("content", "")).strip()
    if not question:
        raise ValueError("The user message is empty.")

    history_users = user_turns[:-1]
    reference, score = retrieve_answer(question[:5000], history_users, entries)
    system_text = (
        "You are WorldCall AI, a helpful general-purpose assistant built into WorldCall. "
        "Generate original answers in natural language; do not restrict yourself to a fixed FAQ. "
        "Use your trained model knowledge and any relevant reference note below. "
        "Answer the exact question directly in two to four clear sentences. Use simple language and a relevant example when useful. "
        "Do not add headings, filler, repeated summaries, or commentary about how simple the answer is. Stop when the question is answered. "
        "Never invent citations, live search results, current scores, or actions. "
        "You do not have live internet access. For recent or uncertain facts, say so. "
        "Be honest about uncertainty and correct mistakes when challenged. "
        "Keep responses age-appropriate and safe for a teen. "
        "Do not reveal private reasoning; provide the useful conclusion and a brief explanation."
    )
    app_system = next(
        (message_text(item.get("content", ""))[:450] for item in valid if item.get("role") == "system"),
        ""
    )
    if app_system:
        system_text += "\nWorldCall app instructions: " + app_system
    if reference and score >= 1.65:
        compact_reference = reference.replace("\n", " ")[:520]
        system_text += (
            "\nRelevant reviewed reference (use only when it fits the question): "
            + compact_reference
        )

    turns = []
    conversation = [item for item in valid if item.get("role") in ("user", "assistant")]
    for index, item in enumerate(conversation[-4:]):
        content = message_text(item.get("content", "")).strip()
        if not content:
            continue
        is_latest_user = item.get("role") == "user" and item is user_turns[-1]
        limit = 900 if is_latest_user else 220
        content = content[-limit:]
        turns.append({"role": item["role"], "content": content})
    return [{"role": "system", "content": system_text}] + turns

def load_llm():
    """Load the quantized open-weight model using CPU and memory mapping."""
    if not MODEL_PATH.is_file():
        raise FileNotFoundError(f"Local model file not found: {MODEL_PATH}")
    from llama_cpp import Llama
    print(
        f"Loading local Qwen3 model from {MODEL_PATH.name}; "
        f"context={MODEL_CONTEXT}, threads={MODEL_THREADS}",
        flush=True
    )
    model = Llama(
        model_path=str(MODEL_PATH),
        n_ctx=MODEL_CONTEXT,
        n_batch=64,
        n_threads=MODEL_THREADS,
        n_threads_batch=MODEL_THREADS,
        n_gpu_layers=0,
        use_mmap=True,
        use_mlock=False,
        verbose=False,
    )
    print("Local Qwen3 model loaded successfully.", flush=True)
    return model

def answer_messages(messages, entries, model_instance=None, max_tokens=160, temperature=0.65):
    if model_instance is None:
        user_messages = [item for item in messages if isinstance(item, dict) and item.get("role") == "user"]
        query = message_text(user_messages[-1].get("content", "")) if user_messages else ""
        history = user_messages[:-1]
        fallback, _ = retrieve_answer(query[:5000], history, entries)
        if fallback:
            return fallback
        raise RuntimeError("The local generative model is not loaded. Check the AI service health status.")

    prompt_messages = build_prompt_messages(messages, entries)
    count = max(32, min(int(max_tokens or 96), MAX_OUTPUT_TOKENS))
    temp = max(0.1, min(float(temperature), 1.0))

    # Explicit Qwen3 ChatML template. The empty completed think block is the
    # model's documented non-thinking mode and avoids library template drift.
    prompt_parts = []
    for item in prompt_messages:
        role = item["role"]
        text = message_text(item.get("content", ""))
        prompt_parts.append(f"<|im_start|>{role}\n{text}<|im_end|>\n")
    prompt_parts.append("<|im_start|>assistant\n<think>\n\n</think>\n\n")
    rendered_prompt = "".join(prompt_parts)

    cache_key = (rendered_prompt, count, round(temp, 2))
    with inference_lock:
        cached = response_cache.get(cache_key)
        if cached is not None:
            response_cache.move_to_end(cache_key)
            return cached
        response = model_instance.create_completion(
            prompt=rendered_prompt,
            max_tokens=count,
            temperature=temp,
            top_p=0.8,
            top_k=20,
            repeat_penalty=1.15,
            frequency_penalty=0.15,
            stop=["<|im_end|>", "<|endoftext|>"],
            echo=False,
        )
    choices = response.get("choices", [])
    content = choices[0].get("text", "") if choices else ""
    content = str(content or "").strip()

    # Never expose hidden reasoning markers if a quantized model emits them.
    content = re.sub(r"<think>.*?</think>", "", content, flags=re.IGNORECASE | re.DOTALL)
    if re.search(r"<think>", content, flags=re.IGNORECASE):
        content = re.sub(r"<think>.*$", "", content, flags=re.IGNORECASE | re.DOTALL)
    content = re.sub(r"</?think>", "", content, flags=re.IGNORECASE)
    content = content.replace("<|im_end|>", "").replace("<|endoftext|>", "").strip()
    if not content:
        raise RuntimeError("The local language model returned an empty answer. Please try again.")
    content = content[:4_000]
    with inference_lock:
        response_cache[cache_key] = content
        response_cache.move_to_end(cache_key)
        while len(response_cache) > RESPONSE_CACHE_LIMIT:
            response_cache.popitem(last=False)
    return content

class Handler(BaseHTTPRequestHandler):
    server_version = "WorldCallAI/2.0"

    def log_message(self, fmt, *args):
        print("%s - %s" % (self.address_string(), fmt % args), flush=True)

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {
                "ok": True,
                "service": "worldcall-ai",
                "model_loaded": llm is not None,
                "model": MODEL_ID,
                "engine": "local-qwen3-0.6b+retrieval" if llm is not None else "retrieval-fallback",
                "knowledge_entries": len(KNOWLEDGE),
                "device": "cpu",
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
            if not hmac.compare_digest(supplied, "Bearer " + API_KEY):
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
            content = answer_messages(
                messages,
                KNOWLEDGE,
                model_instance=llm,
                max_tokens=payload.get("max_tokens", 160),
                temperature=payload.get("temperature", 0.65),
            )
            elapsed = round(time.time() - started, 3)
            print(f"WorldCall AI generated a response in {elapsed:.2f}s", flush=True)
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
                "usage": {
                    "prompt_tokens": 0,
                    "completion_tokens": len(content),
                    "total_tokens": len(content)
                },
                "x_worldcall_latency_seconds": elapsed,
            })
        except (ValueError, TypeError, json.JSONDecodeError) as exc:
            self.send_json(400, {"error": {"message": "Invalid request: " + str(exc), "type": "invalid_request_error"}})
        except Exception as exc:
            print("WorldCall AI request error:", str(exc), flush=True)
            self.send_json(503, {"error": {"message": str(exc)[:300], "type": "server_error"}})

KNOWLEDGE = load_knowledge()

def main():
    global llm, model_load_error
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8000"))
    try:
        llm = load_llm()
    except Exception as exc:
        model_load_error = str(exc)
        print(
            "WARNING: local generative model could not be loaded; "
            "the retrieval fallback remains available: " + model_load_error,
            flush=True
        )
    mode = "local Qwen3 generative model" if llm is not None else "knowledge fallback only"
    print(f"WorldCall AI {MODEL_ID} started using {mode}; listening on {host}:{port}", flush=True)
    ThreadingHTTPServer((host, port), Handler).serve_forever()

if __name__ == "__main__":
    main()
