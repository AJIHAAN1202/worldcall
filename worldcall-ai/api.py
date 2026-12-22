#!/usr/bin/env python3
"""Lightweight, grounded WorldCall AI knowledge API.

This service intentionally uses retrieval rather than pretending a tiny random
language model can reason. It returns reviewed answers for supported topics and
clearly says when the knowledge base does not contain an answer.
"""
import hmac
import json
import math
import os
import re
import time
import uuid
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
KNOWLEDGE_PATH = Path(os.environ.get("WORLDCALL_KNOWLEDGE_PATH", ROOT / "knowledge.json"))
MODEL_ID = os.environ.get("WORLDCALL_AI_MODEL", "worldcall-small")
API_KEY = os.environ.get("WORLDCALL_AI_API_KEY", "")
MAX_BODY = 32_000
MAX_ANSWER_CHARS = 4_000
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
    # Short follow-ups such as "explain more" need the preceding user topic.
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
        # Prefer answers that match several distinct query terms.
        coverage = matched / max(1, len(query_counts))
        score *= (0.55 + 0.9 * coverage)
        if query.strip().lower() == entry["question"].lower():
            score += 5.0
        ranked.append((score, coverage, entry))
    ranked.sort(key=lambda item: item[0], reverse=True)
    if not ranked:
        return None, 0.0
    score, coverage, best = ranked[0]
    # Require multiple meaningful matches, or a very strong exact-ish match.
    if score < 1.45 or (len(query_counts) >= 3 and coverage < 0.34):
        return None, score
    return best["answer"][:MAX_ANSWER_CHARS], score

def answer_messages(messages, entries):
    recent = [m for m in messages[-12:] if isinstance(m, dict)]
    user_messages = [m for m in recent if m.get("role") == "user"]
    if not user_messages:
        return "Please send a question so I can look for a relevant answer."
    query = user_messages[-1].get("content", "")
    if isinstance(query, list):
        query = " ".join(str(x.get("text", "")) for x in query if isinstance(x, dict))
    if not isinstance(query, str):
        query = str(query)
    history = user_messages[:-1]
    normalized = query.strip().lower()
    is_greeting = any(word in normalized for word in ("hello", "hi", "hey", "good morning", "good afternoon"))
    wants_intro = any(phrase in normalized for phrase in ("introduce", "who are you", "what can you do"))
    if is_greeting and wants_intro:
        for entry in entries:
            if entry["question"].lower() == "what can worldcall ai do?":
                return "Hello! " + entry["answer"]
    if normalized.strip("!. ") in ("hi", "hello", "hey", "good morning", "good afternoon"):
        return "Hello! I'm WorldCall AI, an early knowledge assistant. Ask me about WorldCall, computers, programming, AI basics, or study skills."
    if wants_intro:
        for entry in entries:
            if entry["question"].lower() == "what can worldcall ai do?":
                return entry["answer"]
    answer, _score = retrieve_answer(query[:8000], history, entries)
    if answer:
        return answer
    return (
        "I don't have a reliable answer for that topic in my current knowledge base yet. "
        "I'm improving WorldCall AI step by step, and I don't want to make something up. "
        "Try asking about WorldCall basics, computers, programming, AI concepts, or study skills."
    )

class Handler(BaseHTTPRequestHandler):
    server_version = "WorldCallAI/1.0"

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
                "ok": True, "service": "worldcall-ai",
                "model_loaded": KNOWLEDGE is not None,
                "model": MODEL_ID, "engine": "grounded-retrieval",
                "knowledge_entries": len(KNOWLEDGE)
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
            content = answer_messages(messages, KNOWLEDGE)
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
            print("WorldCall AI request error:", str(exc), flush=True)
            self.send_json(503, {"error": {"message": "WorldCall AI is temporarily unavailable", "type": "server_error"}})

KNOWLEDGE = load_knowledge()

def main():
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8000"))
    print(
        f"WorldCall AI {MODEL_ID} loaded {len(KNOWLEDGE)} grounded knowledge entries; "
        f"listening on {host}:{port}", flush=True
    )
    ThreadingHTTPServer((host, port), Handler).serve_forever()

if __name__ == "__main__":
    main()
