# WorldCall AI

A self-hosted AI assistant for WorldCall, using a small local generative model plus reviewed knowledge retrieval.

## Current engine

- Qwen3-0.6B-Instruct, quantized to Q2_K GGUF.
- Runs locally inside the separate WorldCall AI service through llama.cpp.
- CPU-only; does not use the user's laptop GPU or storage.
- Prompts are not forwarded to an external AI inference API.
- Relevant reviewed WorldCall notes are supplied as context.
- Can generate original answers outside the starter FAQ, but is much smaller and less reliable than large assistants.

The Qwen3 model is pretrained open-weight software under Apache 2.0. WorldCall owns the application code and serving setup; this is not a model trained from scratch by WorldCall. The image build downloads model weights from https://huggingface.co/unsloth/Qwen3-0.6B-GGUF and verifies their SHA-256 checksum.

## Run locally

Install the CPU runtime:

```bash
python -m pip install -r worldcall-ai/requirements.txt
```

Download the documented GGUF file to `/app/models/qwen3-0.6b-q2.gguf` or set `WORLDCALL_LLM_MODEL_PATH` to its location, then run:

```bash
cd worldcall-ai
python api.py
```

## Test

Run retrieval tests:

```bash
python -m unittest discover -s worldcall-ai -p "test_retrieval.py" -v
```

With the model weights present, also run:

```bash
python -m unittest discover -s worldcall-ai -p "test_llm_runtime.py" -v
```

## Expand WorldCall knowledge

Add reviewed entries to `knowledge.json` with a question, keywords, and answer. The language model can answer beyond those entries; retrieved material is only supporting context. Never add passwords, private messages, personal data, or confidential conversations.

## Limitations

A 0.6B model can generate its own answers but will still make mistakes, especially in complex reasoning, current events, and detailed coding. It has no live web access. Larger, more capable models require substantially more RAM/compute than a free 512 MB Render instance can provide.
