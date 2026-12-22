# WorldCall AI

WorldCall AI's current live engine is a CPU-friendly, grounded knowledge assistant. It retrieves reviewed answers from `knowledge.json` and declines unsupported questions instead of producing gibberish.

## Current design

- Python standard library only; no PyTorch runtime dependency.
- No external commercial AI API.
- Runs on the separate WorldCall AI service, not on the user's laptop GPU or storage.
- OpenAI-compatible `/v1/chat/completions` endpoint for the existing WorldCall server integration.
- Unknown questions receive an honest limitation message.
- GitHub Actions runs quick tests when AI files change.

## Run locally

```bash
cd worldcall-ai
python api.py
```

## Test

From the repository root:

```bash
python -m unittest discover -s worldcall-ai -p "test_retrieval.py" -v
```

## Expand its knowledge

Add reviewed entries to `knowledge.json`. Each entry has a question, keywords, and answer. Use accurate material that WorldCall has permission to use. Never add passwords, private messages, personal data, or confidential conversations.

## Important limitation

This is not yet a ChatGPT-level generative model. Retrieval can answer supported questions reliably, but it cannot freely reason or write about every topic. A strong open-ended model needs a capable pretrained open-weight model or substantial data and compute; free CPU hosting alone is not enough.
