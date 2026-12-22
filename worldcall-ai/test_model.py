"""Small CPU smoke tests for the WorldCall GPT prototype.

Run from the repository root:
    python -m unittest discover -s worldcall-ai -p "test_*.py"
"""
import unittest

import torch

from train import WorldCallGPT


class WorldCallGPTTests(unittest.TestCase):
    def setUp(self):
        torch.manual_seed(7)
        self.model = WorldCallGPT(
            vocab_size=24, context=16, width=32, layers=2, heads=4, dropout=0.0
        )
        self.model.eval()

    def test_forward_shape_without_targets(self):
        tokens = torch.randint(0, 24, (2, 10))
        logits, loss = self.model(tokens)
        self.assertEqual(tuple(logits.shape), (2, 10, 24))
        self.assertIsNone(loss)

    def test_forward_returns_finite_training_loss(self):
        tokens = torch.randint(0, 24, (2, 10))
        targets = torch.randint(0, 24, (2, 10))
        _, loss = self.model(tokens, targets)
        self.assertTrue(torch.isfinite(loss).item())

    def test_generation_appends_requested_number_of_tokens(self):
        prompt = torch.tensor([[1, 2, 3]])
        result = self.model.generate(prompt, count=5)
        self.assertEqual(tuple(result.shape), (1, 8))
        self.assertTrue(torch.all((result >= 0) & (result < 24)).item())


if __name__ == "__main__":
    unittest.main()
