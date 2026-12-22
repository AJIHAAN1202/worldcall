# WorldCall AI

WorldCall AI now combines a locally hosted generative model with the reviewed WorldCall knowledge base.

## What runs

- **Generative model:** Qwen3-0.6B-Instruct, Q2_K GGUF quantization.
- **Runtime:** llama.cpp through llama-cpp-python, CPU-only.
- **Grounding:** the existing `knowledge.json` is retrieved and supplied as supporting context when relevant.
- **API:** OpenAI-compatible `POST /v1/chat/completions`, so the main WorldCall app keeps its existing integration.
- **Fallback:** if the model cannot load, reviewed FAQ answers remain available and `/health` reports that the generative model is not loaded.

This is a small model intended for modest hosting. It can compose original answers beyond the FAQ, but it can still misunderstand questions, make factual mistakes, and respond slowly. It is not equivalent to a large cloud assistant.

## Privacy and hosting

The model runs inside the separate WorldCall AI Render service. Prompts are processed by that service and are not sent to a third-party AI inference API. During Docker image building, the model weights are downloaded from the public Hugging Face model repository and included in the image; inference does not need to contact Hugging Face.

The model is a pretrained open-weight model, not a model trained from scratch by WorldCall. This is the practical way to add generative answers within a small free CPU budget. The Qwen3 model is published under Apache 2.0; see the model repository for its license and provenance:
https://huggingface.co/unsloth/Qwen3-0.6B-GGUF

The app does not use the user's laptop GPU or local storage for server inference.

## Deploy

The AI service uses the root `Dockerfile.worldcall-ai`. Keep the existing Render service connected to the repository and deploy from the latest commit. No main-app environment changes are intended:

- `WORLDCALL_AI_BASE_URL`: existing WorldCall AI service root URL
- `WORLDCALL_AI_MODEL=worldcall-small`
- `WORLDCALL_AI_API_KEY`: optional; if configured, use the same value in both services

The service downloads and verifies the model during the Docker build. The SHA-256 check prevents a partially downloaded or unexpected model file from being used.

## Health check

`GET /health` should return `model_loaded: true` and `engine: local-qwen3-0.6b+retrieval`.

If it reports `retrieval-fallback`, inspect the Render deploy logs for the model-load error. The service intentionally remains available for supported FAQ answers if model loading fails.

## Performance controls

- `WORLDCALL_LLM_CONTEXT` defaults to 1024 to limit memory.
- `WORLDCALL_LLM_THREADS` defaults to 1 for small CPU instances.
- Output is capped at 192 tokens to help keep response times bounded.

A Render Free web service has 512 MB RAM, so this model is deliberately very small and quantized. If the service restarts or reports an out-of-memory error, reduce the context to 768; a larger model requires more RAM and compute.

## Tests

The GitHub Actions workflow:
1. Runs retrieval and prompt-building tests.
2. Downloads the same model weights.
3. Verifies the file checksum.
4. Loads the local model and tests real generated answers, including a question outside the FAQ.
