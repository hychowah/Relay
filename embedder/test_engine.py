"""Tests of the engine's chunking, prompts and order of work, with a fake model: no torch, GPU or weights.

Run with: python3 -I -m unittest discover embedder
"""

import base64
import json
import struct
import threading
import unittest

import engine


def tokenizer(text, add_special_tokens=False, return_offsets_mapping=True):
    """One token per character that is not a space, as a CJK text might tokenize."""
    text.encode("utf-8")  # Like a real tokenizer, refuses half of a split character.
    return {"offset_mapping": [(i, i + 1) for i, c in enumerate(text) if not c.isspace()]}


class Vector(list):
    def astype(self, _):
        return self

    def tobytes(self):
        return struct.pack(f"<{len(self)}f", *self)


class Model:
    """Records what it embeds, with which prompt; a text's vector is its length."""

    prompts = {"query": "Query: "}

    def __init__(self, embedded=None):
        self.tokenizer = tokenizer
        self.embedded = [] if embedded is None else embedded

    def encode(self, texts, prompt_name=None, **_):
        for text in texts:
            tokenizer(text)
        self.embedded += [(prompt_name, text) for text in texts]
        return [Vector([float(len(text)), 0.0]) for text in texts]


def decode(vector):
    return list(struct.unpack("<2f", base64.b64decode(vector)))


class ChunkTest(unittest.TestCase):
    def test_english_text_is_split_at_sentences_with_overlap_and_the_title(self):
        sentence = "The flexspline meshes with the circular spline at two points. "
        title, chunks, truncated = engine.chunk(tokenizer, " Harmonic  drive ", sentence * 20)
        self.assertEqual(title, "Harmonic drive")
        self.assertFalse(truncated)
        self.assertGreater(len(chunks), 1)
        for text in chunks:
            self.assertTrue(text.startswith("Title: Harmonic drive\n\nThe flexspline"))
            self.assertTrue(text.endswith("two points."))
            self.assertLessEqual(len(tokenizer(text.split("\n\n", 1)[1])["offset_mapping"]), engine.CHUNK_TOKENS)
        # Each chunk repeats the end of the one before.
        self.assertGreater(len("".join(c.split("\n\n", 1)[1] for c in chunks)), len((sentence * 20).strip()))

    def test_japanese_and_chinese_text_without_spaces_splits_at_their_full_stops(self):
        for sentence in ("波動歯車装置は薄く軽い構造で大きな減速比が得られます。", "齿轮侧隙是指一对齿轮啮合时非工作齿面之间留有的间隙。"):
            _, chunks, _ = engine.chunk(tokenizer, "", sentence * 40)
            self.assertGreater(len(chunks), 1)
            for text in chunks:
                self.assertTrue(text.endswith("。"))
                self.assertTrue(text.startswith(sentence[:4]))

    def test_a_long_page_keeps_twelve_chunks_and_says_text_was_left_out(self):
        _, chunks, truncated = engine.chunk(tokenizer, "Log", "word. " * 5000)
        self.assertEqual(len(chunks), engine.MAX_CHUNKS)
        self.assertTrue(truncated)
        _, _, cut = engine.chunk(tokenizer, "Log", "x" * (engine.MAX_TEXT + 1))
        self.assertTrue(cut)

    def test_a_blank_page_has_nothing_to_embed(self):
        self.assertEqual(engine.chunk(tokenizer, " ", " \n "), (None, [], False))
        self.assertEqual(engine.chunk(tokenizer, "Only a title", ""), ("Only a title", [], False))


class EngineTest(unittest.TestCase):
    def test_only_queries_get_the_query_prompt(self):
        model = Model()
        embedder = engine.Engine(model, "query")
        embedder.query("apple")
        embedder.documents(["Title: Apples\n\nFruit."])
        self.assertEqual(model.embedded, [("query", "apple"), (None, "Title: Apples\n\nFruit.")])

    def test_text_cut_inside_a_character_is_still_embedded(self):
        # A page's text is cut at 24,000 UTF-16 units, which can split an emoji.
        model = Model()
        embedder = engine.Engine(model, "query")
        embedder.query("smile \ud83d")
        title, chunks, _ = engine.chunk(tokenizer, "Party \ud83d", "Cake \ud83d")
        embedder.documents([title, *chunks])
        self.assertEqual(
            model.embedded,
            [("query", "smile ?"), (None, "Party ?"), (None, "Title: Party ?\n\nCake ?")],
        )


class ServeTest(unittest.TestCase):
    def test_a_query_runs_before_the_next_input_of_a_page_in_progress(self):
        embedded, replies = [], []
        title_started, query_sent = threading.Event(), threading.Event()

        class SlowModel(Model):
            def encode(self, texts, prompt_name=None, **kwargs):
                if texts == ["Lesson"]:
                    title_started.set()
                    query_sent.wait(5)
                return super().encode(texts, prompt_name, **kwargs)

        def lines():
            yield json.dumps({"id": 1, "page": {"title": "Lesson", "text": "Chords. " * 100}})
            title_started.wait(5)
            yield json.dumps({"id": 2, "query": "guitar"})
            yield json.dumps({"id": 3, "page": {"title": "", "text": ""}})
            query_sent.set()

        engine.serve(engine.Engine(SlowModel(embedded), "query"), lines(), replies.append)
        self.assertEqual([prompt for prompt, _ in embedded[:3]], [None, "query", None])
        self.assertEqual([reply["id"] for reply in replies], [2, 1, 3])
        self.assertEqual(decode(replies[0]["vector"]), [6.0, 0.0])
        self.assertEqual(decode(replies[1]["title"]), [6.0, 0.0])
        self.assertEqual(len(replies[1]["chunks"]), len(embedded) - 2)
        self.assertEqual(replies[2], {"id": 3, "title": None, "chunks": [], "truncated": False})

    def test_a_failed_request_answers_with_its_error_type_and_the_engine_goes_on(self):
        replies = []

        class BrokenModel(Model):
            def encode(self, texts, prompt_name=None, **kwargs):
                if prompt_name:
                    raise ValueError("would hold the query")
                return super().encode(texts, prompt_name, **kwargs)

        lines = [json.dumps({"id": 1, "query": "secret"}), json.dumps({"id": 2, "page": {"title": "A", "text": ""}})]
        engine.serve(engine.Engine(BrokenModel(), "query"), lines, replies.append)
        self.assertEqual(replies[0], {"id": 1, "error": "ValueError"})
        self.assertEqual(replies[1]["id"], 2)


if __name__ == "__main__":
    unittest.main()
