# WorldCall AI API service

This service wraps the experimental from-scratch WorldCall GPT in an OpenAI-compatible HTTP API. It runs inference on CPU and does not call an outside AI provider.

## Required model file

The service expects `worldcall-small.pt` beside `api.py`. The GitHub Actions training workflow creates this as an artifact named `worldcall-ai-first-checkpoint`. Download that artifact and place the checkpoint in this folder before starting the service.

## Run locally

```bash
python -m pip install -r requirements.txt
python api.py
```

The server listens on `PORT` (default 8000).

## Endpoints

- `GET /health` — readiness and model-loaded status
- `GET /v1/models` — lists the configured model ID
- `POST /v1/chat/completions` — OpenAI-compatible chat completion

Example request:

```bash
curl http://localhost:8000/v1/chat/completions \
  -H "Content-Type: application/json" \
  -d '{"model":"worldcall-small","messages":[{"role":"user","content":"What is a neural network?"}],"max_tokens":80}'
```

Set `WORLDCALL_AI_API_KEY` to require a bearer token. If enabled, set the same value as `WORLDCALL_AI_API_KEY` in the WorldCall app's server environment. Never put this key in browser code or commit it to Git.

## Deploying

The root `Dockerfile.worldcall-ai` builds this service as a separate container. Deploy it as a separate web service with that Dockerfile, then set the service's `PORT` (provided by most hosts), `WORLDCALL_AI_MODEL=worldcall-small`, and optionally `WORLDCALL_AI_API_KEY`. Add the deployed service's HTTPS base URL and matching model ID to the WorldCall app's server environment:

- `WORLDCALL_AI_BASE_URL=https://YOUR-AI-SERVICE-HOST`
- `WORLDCALL_AI_MODEL=worldcall-small`

The base URL should be the service origin, not the full `/v1/chat/completions` path. The WorldCall app appends that path automatically.

## Important limitations

This is a tiny character-level prototype trained on a very small starter corpus. It may produce incoherent or inaccurate text and is not production-ready. The API makes the model reachable; it does not make the model more capable. CPU inference may be slow, and free hosting may sleep, restart, or run out of memory. Keep it separate from the main WorldCall service until it has been tested.
