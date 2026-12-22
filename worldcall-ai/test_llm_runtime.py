"""Integration smoke tests for the self-hosted Qwen3 model."""
import os
import re
import unittest
from pathlib import Path

from api import KNOWLEDGE, answer_messages, load_llm

MODEL_PATH = Path(os.environ.get("WORLDCALL_LLM_MODEL_PATH", "/app/models/qwen3-0.6b-q2.gguf"))


@unittest.skipUnless(MODEL_PATH.is_file(), "model weights are not available in this test environment")
class LocalModelTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model = load_llm()

    def test_model_generates_an_original_answer(self):
        answer = answer_messages(
            [{"role": "user", "content": "What does a CPU do? Explain in one simple sentence."}],
            KNOWLEDGE,
            model_instance=self.model,
            max_tokens=96,
        )
        print("CPU MODEL ANSWER:", repr(answer))
        self.assertNotIn("<think>", answer.lower())
        self.assertGreater(len(answer), 8)
        self.assertRegex(answer.lower(), r"cpu|processor|instruction")

    def test_model_can_answer_outside_the_starter_faq(self):
        answer = answer_messages(
            [{"role": "user", "content": "Why do rainbows appear after rain? Explain simply."}],
            KNOWLEDGE,
            model_instance=self.model,
            max_tokens=120,
        )
        print("RAINBOW MODEL ANSWER:", repr(answer))
        self.assertNotIn("<think>", answer.lower())
        self.assertGreater(len(answer), 8)
        self.assertRegex(answer.lower(), r"rainbow|light|water|raindrop|colour|color")
        self.assertNotRegex(answer.lower(), r"i don't have a reliable answer")


if __name__ == "__main__":
    unittest.main()
