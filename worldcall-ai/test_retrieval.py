"""Regression tests for the WorldCall AI retrieval fallback."""
import unittest

from api import KNOWLEDGE, retrieve_answer, answer_messages


class RetrievalTests(unittest.TestCase):
    def test_known_question_returns_reviewed_answer(self):
        answer, score = retrieve_answer("What is a neural network?", [], KNOWLEDGE)
        self.assertIn("machine-learning model", answer)
        self.assertGreater(score, 0)

    def test_paraphrased_question_matches(self):
        answer, _ = retrieve_answer("Explain what a GPU does", [], KNOWLEDGE)
        self.assertIn("graphics processing unit", answer)

    def test_short_follow_up_uses_previous_user_topic(self):
        history = [{"role": "user", "content": "What is Python programming?"}]
        answer, _ = retrieve_answer("explain more", history, KNOWLEDGE)
        self.assertIn("programming language", answer)

    def test_retrieval_fallback_answers_supported_question(self):
        answer = answer_messages(
            [{"role": "user", "content": "What is a neural network?"}],
            KNOWLEDGE,
            model_instance=None,
        )
        self.assertIn("machine-learning model", answer)

    def test_prompt_builder_adds_relevant_reference(self):
        from api import build_prompt_messages
        prompts = build_prompt_messages(
            [{"role": "user", "content": "What is a neural network?"}],
            KNOWLEDGE,
        )
        self.assertIn("Relevant reviewed reference", prompts[0]["content"])

    def test_prompt_builder_keeps_conversation_context(self):
        from api import build_prompt_messages
        prompts = build_prompt_messages([
            {"role": "user", "content": "What is Python?"},
            {"role": "assistant", "content": "Python is a programming language."},
            {"role": "user", "content": "Give me one example."},
        ], KNOWLEDGE)
        self.assertEqual(prompts[-1]["role"], "user")
        self.assertIn("Give me one example", prompts[-1]["content"])


if __name__ == "__main__":
    unittest.main()
