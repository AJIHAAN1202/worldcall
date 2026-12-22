# WorldCall AI API service

WorldCall AI currently uses a small, reviewed knowledge base with transparent retrieval. It runs on the separate WorldCall AI service, uses Python's standard library only, and does not call an external AI provider or use your laptop's GPU/storage.

## How it works

- The service loads `knowledge.json` at startup.
- It matches a question against reviewed questions and keywords using a lightweight relevance score.
- It returns the matching reviewed answer when confidence is sufficient.
- If no entry matches, it clearly says it does not know instead of generating random text.

This is a useful CPU-friendly first milestone, not a ChatGPT-equivalent generative model. Add and review knowledge entries to expand its coverage.

## Run locally

```bash
python api.py
```

No third-party Python packages are required. The server listens on `PORT` (default 8000).

## Endpoints

- `GET /health` — readiness, engine type, and knowledge-entry count
- `GET /v1/models` — lists the configured model ID
- `POST /v1/chat/completions` — OpenAI-compatible chat completion

Example:

```bash
curl http://localhost:8000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"worldcall-small","messages":[{"role":"user","content":"What is a neural network?"}]}'
```

Set `WORLDCALL_AI_API_KEY` to require a bearer token. If enabled, set the same value in the main WorldCall server environment. Never put this key in browser code or commit it to Git.

## Deploying

Deploy the separate service using the root `Dockerfile.worldcall-ai`. Set:

- `WORLDCALL_AI_MODEL=worldcall-small`
- Optional `WORLDCALL_AI_API_KEY`

In the main WorldCall web service, set:

- `WORLDCALL_AI_BASE_URL=https://YOUR-AI-SERVICE-HOST` (origin only; no endpoint path)
- `WORLDCALL_AI_MODEL=worldcall-small`
- Optional matching `WORLDCALL_AI_API_KEY`

The main app appends `/v1/chat/completions` automatically. No environment variable changes should be needed if the existing values are correct.

## Limitations

This version is retrieval-based, not a generative language model. It only answers topics represented in its reviewed knowledge base. It is fast and small enough for modest CPU hosting, but it will say when it cannot find a supported answer. A capable open-ended model would require a suitable pretrained model or substantial training data and compute.
