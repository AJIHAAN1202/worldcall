# WorldCall AI Lab

This folder is an isolated, from-scratch research starter for WorldCall AI. It does not connect to an external AI provider, send prompts over the network, change the live WorldCall app, or use a GPU.

## What is included

- A small decoder-only Transformer (causal self-attention + feed-forward blocks).
- Character-level tokenisation built from the supplied training text.
- A CPU-only training script and a local text-generation mode.
- A checkpoint saved locally after training.

## Requirements

- Python 3.10+
- PyTorch installed in your Python environment.
- An original starter training text file (`worldcall-ai/data.txt`).

The script deliberately supports CPU only in this starter version. It does not download a model or dataset. Your laptop's GPU is not used.

## Run the CPU smoke tests

From the repository root:

\`\`\`bash
python -m unittest discover -s worldcall-ai -p "test_*.py"
\`\`\`

These tests check tensor shapes, finite loss calculation, and token generation. They do not claim that the model is already useful as a conversational assistant.

## Prepare training text

The included `worldcall-ai/data.txt` contains about 6,600 characters of original starter examples. It is only for a first experiment and is far too small to create a capable assistant. You can expand it with original or properly licensed text. Never add passwords, private messages, personal data, or confidential conversations.

## Train

From the repository root:

```bash
python worldcall-ai/train.py --steps 2000
```

The default checkpoint path is `worldcall-ai/worldcall-small.pt`. This file is created on the machine where training runs and is not automatically uploaded to GitHub.

## Generate text

```bash
python worldcall-ai/train.py --generate "Hello WorldCall" --tokens 200
```

## Important limitations

This is a tiny educational GPT trained from scratch. Character-level training and a small user-supplied corpus will produce weak, often incoherent text. It is not comparable to modern large language models, and it is not connected to the WorldCall chat interface. Building a useful assistant requires a much larger, carefully licensed dataset, extensive evaluation, safety testing, and substantial compute. Do not advertise this prototype as a strong or production-ready AI.
