"""Tests for WorldCall AI's grounded retrieval engine."""
import unittest

from api import KNOWLEDGE, answer_messages, retrieve_answer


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

    def test_unknown_question_does_not_make_up_answer(self):
        answer = answer_messages([{"role": "user", "content": "Who won a match yesterday?"}], KNOWLEDGE)
        self.assertIn("don't have a reliable answer", answer)

    def test_worldcall_ai_scope_is_clear(self):
        answer = answer_messages([{"role": "user", "content": "What can WorldCall AI do?"}], KNOWLEDGE)
        self.assertIn("do not yet generate open-ended answers", answer)

    def test_greeting_and_introduction_are_supported(self):
        answer = answer_messages([{"role": "user", "content": "Hello, introduce yourself"}], KNOWLEDGE)
        self.assertIn("early WorldCall AI knowledge assistant", answer)


if __name__ == "__main__":
    unittest.main()
