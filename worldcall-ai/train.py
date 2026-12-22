#!/usr/bin/env python3
"""Train a tiny character-level GPT from scratch. CPU-only by default."""
import argparse
import json
import math
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F

class CausalSelfAttention(nn.Module):
    def __init__(self, width, heads, dropout):
        super().__init__()
        self.heads = heads
        self.qkv = nn.Linear(width, 3 * width)
        self.proj = nn.Linear(width, width)
        self.dropout = nn.Dropout(dropout)

    def forward(self, x):
        batch, length, width = x.shape
        q, k, v = self.qkv(x).chunk(3, dim=-1)
        shape = (batch, length, self.heads, width // self.heads)
        q, k, v = [t.view(shape).transpose(1, 2) for t in (q, k, v)]
        mask = torch.tril(torch.ones(length, length, device=x.device, dtype=torch.bool))
        scores = (q @ k.transpose(-2, -1)) / math.sqrt(q.size(-1))
        scores = scores.masked_fill(~mask, float("-inf"))
        weights = self.dropout(F.softmax(scores, dim=-1))
        out = (weights @ v).transpose(1, 2).contiguous().view(batch, length, width)
        return self.dropout(self.proj(out))

class Block(nn.Module):
    def __init__(self, width, heads, dropout):
        super().__init__()
        self.ln1 = nn.LayerNorm(width)
        self.attn = CausalSelfAttention(width, heads, dropout)
        self.ln2 = nn.LayerNorm(width)
        self.ff = nn.Sequential(nn.Linear(width, 4 * width), nn.GELU(),
                                nn.Linear(4 * width, width), nn.Dropout(dropout))

    def forward(self, x):
        x = x + self.attn(self.ln1(x))
        return x + self.ff(self.ln2(x))

class WorldCallGPT(nn.Module):
    def __init__(self, vocab_size, context=128, width=128, layers=4, heads=4, dropout=0.1):
        super().__init__()
        self.context = context
        self.token = nn.Embedding(vocab_size, width)
        self.position = nn.Embedding(context, width)
        self.blocks = nn.Sequential(*[Block(width, heads, dropout) for _ in range(layers)])
        self.norm = nn.LayerNorm(width)
        self.head = nn.Linear(width, vocab_size, bias=False)
        self.head.weight = self.token.weight

    def forward(self, ids, targets=None):
        _, length = ids.shape
        positions = torch.arange(length, device=ids.device)
        x = self.token(ids) + self.position(positions)[None, :, :]
        logits = self.head(self.norm(self.blocks(x)))
        loss = F.cross_entropy(logits.reshape(-1, logits.size(-1)), targets.reshape(-1)) if targets is not None else None
        return logits, loss

    @torch.no_grad()
    def generate(self, ids, count, temperature=0.8):
        for _ in range(count):
            logits, _ = self(ids[:, -self.context:])
            probs = F.softmax(logits[:, -1, :] / max(temperature, 0.05), dim=-1)
            next_id = torch.multinomial(probs, num_samples=1)
            ids = torch.cat((ids, next_id), dim=1)
        return ids

def main():
    parser = argparse.ArgumentParser(description="Train or chat with WorldCall's experimental GPT.")
    parser.add_argument("--data", default="worldcall-ai/data.txt")
    parser.add_argument("--out", default="worldcall-ai/worldcall-small.pt")
    parser.add_argument("--steps", type=int, default=2000)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--context", type=int, default=128)
    parser.add_argument("--generate", default=None, help="Prompt to generate from using a saved checkpoint.")
    parser.add_argument("--tokens", type=int, default=300)
    parser.add_argument("--device", choices=["cpu"], default="cpu", help="CPU-only in this starter version.")
    args = parser.parse_args()
    torch.manual_seed(42)
    device = torch.device(args.device)
    data_path = Path(args.data)
    checkpoint_path = Path(args.out)

    if args.generate is not None:
        saved = torch.load(checkpoint_path, map_location=device, weights_only=False)
        vocab = saved["vocab"]
        model = WorldCallGPT(len(vocab), context=saved["context"]).to(device)
        model.load_state_dict(saved["model"])
        model.eval()
        ids = torch.tensor([[vocab.get(ch, vocab[" "]) for ch in args.generate]], device=device)
        result = model.generate(ids, args.tokens)
        print("".join(saved["itos"][i] for i in result[0].tolist()))
        return

    if not data_path.exists():
        raise SystemExit(f"Training text not found: {data_path}. Create it with your own permitted training examples.")
    text = data_path.read_text(encoding="utf-8")
    if len(text) < 1000:
        raise SystemExit("Add at least 1,000 characters of clean training text before training.")
    chars = sorted(set(text))
    vocab = {ch: i for i, ch in enumerate(chars)}
    encoded = torch.tensor([vocab[ch] for ch in text], dtype=torch.long)
    if len(encoded) <= args.context + 1:
        raise SystemExit("Training text must be longer than the context window.")
    split = int(0.9 * len(encoded))
    train_data, val_data = encoded[:split], encoded[split:]
    if len(val_data) <= args.context:
        val_data = train_data

    model = WorldCallGPT(len(vocab), context=args.context).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=3e-4)
    def batch(source):
        starts = torch.randint(0, len(source) - args.context - 1, (args.batch_size,))
        x = torch.stack([source[i:i + args.context] for i in starts]).to(device)
        y = torch.stack([source[i + 1:i + args.context + 1] for i in starts]).to(device)
        return x, y

    model.train()
    for step in range(1, args.steps + 1):
        x, y = batch(train_data)
        _, loss = model(x, y)
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()
        if step == 1 or step % 100 == 0:
            print(f"step {step}/{args.steps} - training loss {loss.item():.4f}")

    checkpoint_path.parent.mkdir(parents=True, exist_ok=True)
    torch.save({"model": model.state_dict(), "vocab": vocab,
                "itos": chars, "context": args.context}, checkpoint_path)
    print(f"Saved experimental model to {checkpoint_path}")
    print("This is a tiny character-level research model, not a capable assistant yet.")

if __name__ == "__main__":
    main()
