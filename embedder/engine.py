"""Relay's local embedding engine for the tab search.

server/tab-search-engine.ts starts one engine as its child, with the Python of
a venv made from embedder/requirements.txt, and tells it which model to load:

    python -I embedder/engine.py --model Qwen/Qwen3-Embedding-0.6B \
        --revision <commit> --query-prompt query

The same arguments with --download fetch that model's weights once. Otherwise
the engine loads only weights already downloaded, never runs code that comes
with a model, and needs a CUDA GPU.

It talks with its parent only over standard input and output, one JSON object
per line, and exits when its input ends:

    parent -> engine  {"id": n, "query": text}
                      {"id": n, "page": {"title": text, "text": text}}
    engine -> parent  {"ready": {"device", "dimensions", "runtime", "memoryMB", "loadMs"}}
                          once, after loading and checking itself
                      {"failed": reason}, then it exits: it could not load
                      {"id": n, "vector": v}
                      {"id": n, "title": v or null, "chunks": [v], "truncated": bool}
                      {"id": n, "error": "out of memory" or an exception's type}:
                          that request failed; the engine goes on

Each v is a unit vector as base64 of little-endian float32. A query gets the
model's query prompt; a page gets none. A page is its title alone, and its text
in at most 12 chunks of about 384 tokens, each overlapping the one before by
64 tokens, starting at a sentence or paragraph where one is near, and carrying
the title; `truncated` says text was left out. One thread runs the GPU one
input at a time and always takes a waiting query before a page's next input,
so a query waits for at most one input of a page. No message holds page text
or a query, and the engine logs nothing.
"""

import argparse
import base64
import bisect
import collections
import io
import json
import os
import re
import sys
import threading
import time

CHUNK_TOKENS, OVERLAP_TOKENS, MAX_CHUNKS = 384, 64, 12
# Enough text for 12 chunks at four characters a token.
MAX_TEXT = 40_000
MAX_TITLE = 200
# A query or page input up to this many tokens runs as a CUDA graph of the
# smallest length that holds it. Under WSL each kernel launch is slow, so one
# graph launch instead of hundreds makes a query about ten times faster.
GRAPH_LENGTHS = (32, 64, 128, 256, 512)
_SENTENCE_END = re.compile(r"[.!?][\"'”’)]*\s+|[。．！？][」』）]*|\n")


def well_formed(text):
    """[text] with each half of a split character as "?": a page cut mid-emoji has one, and tokenizers refuse it."""
    return text.encode("utf-8", "replace").decode("utf-8")


def chunk(tokenizer, title, text):
    """A page's inputs: (its title or None, its text's chunks each headed by the title, whether text was left out)."""
    title = " ".join(well_formed(title).split())[:MAX_TITLE]
    text = re.sub(r"\n\s*\n\s*", "\n\n", re.sub(r"[ \t\r\f\v]+", " ", well_formed(text))).strip()
    cut = len(text) > MAX_TEXT
    text = text[:MAX_TEXT]
    offsets = tokenizer(text, add_special_tokens=False, return_offsets_mapping=True)["offset_mapping"]
    ends = [match.end() for match in _SENTENCE_END.finditer(text)]

    def ends_between(before, at):
        i = bisect.bisect_right(ends, before)
        return i < len(ends) and ends[i] <= at

    # Token indexes where a sentence or paragraph starts.
    starts = [i for i in range(1, len(offsets)) if ends_between(offsets[i - 1][0], offsets[i][0])]
    chunks, start, end = [], 0, 0
    while start < len(offsets) and len(chunks) < MAX_CHUNKS:
        end = min(start + CHUNK_TOKENS, len(offsets))
        if end < len(offsets):
            at = bisect.bisect_right(starts, end) - 1
            if at >= 0 and starts[at] > start + CHUNK_TOKENS // 2:
                end = starts[at]
        body = text[offsets[start][0] : offsets[end - 1][1]].strip()
        chunks.append(f"Title: {title}\n\n{body}" if title else body)
        if end >= len(offsets):
            break
        at = bisect.bisect_left(starts, end - OVERLAP_TOKENS)
        start = max(starts[at] if at < len(starts) and starts[at] < end else end - OVERLAP_TOKENS, start + 1)
    return title or None, chunks, cut or end < len(offsets)


class Engine:
    """One loaded Sentence Transformers model and its query prompt name."""

    def __init__(self, model, query_prompt):
        self.model, self.query_prompt = model, query_prompt
        self._graphs = {}

    def query(self, text):
        return self._embed([well_formed(text)], self.query_prompt)[0]

    def documents(self, texts):
        return self._embed(texts, None)

    def _embed(self, texts, prompt_name):
        if self._graphs and len(texts) == 1:
            vector = self._graph_embed(self.model.prompts[prompt_name] + texts[0] if prompt_name else texts[0])
            if vector is not None:
                return [vector]
        vectors = self.model.encode(texts, prompt_name=prompt_name, normalize_embeddings=True, convert_to_numpy=True)
        return [v.astype("float32") for v in vectors]

    def capture_graphs(self):
        """Records the forward pass at each graph length, then checks it against encode() or fails."""
        import torch

        inner = self.model[0].auto_model
        pad = self.model.tokenizer.pad_token_id or 0
        pool = torch.cuda.graph_pool_handle()
        with torch.inference_mode():
            for length in GRAPH_LENGTHS:
                ids = torch.full((1, length), pad, device="cuda", dtype=torch.long)
                mask = torch.zeros((1, length), device="cuda", dtype=torch.long)
                mask[0, :2] = 1
                stream = torch.cuda.Stream()
                stream.wait_stream(torch.cuda.current_stream())
                with torch.cuda.stream(stream):
                    for _ in range(2):
                        inner(input_ids=ids, attention_mask=mask)
                torch.cuda.current_stream().wait_stream(stream)
                graph = torch.cuda.CUDAGraph()
                with torch.cuda.graph(graph, pool=pool):
                    out = inner(input_ids=ids, attention_mask=mask).last_hidden_state
                self._graphs[length] = (graph, ids, mask, out)
        query = "How do strain wave gears reach high ratios?"
        page = "Title: Strain wave gearing\n\nA flexible spline meshes with a rigid ring at two points."
        expected = self.model.encode([query], prompt_name=self.query_prompt, normalize_embeddings=True)[0]
        expected_page = self.model.encode([page], normalize_embeddings=True)[0]
        for want, got in ((expected, self.query(query)), (expected_page, self.documents([page])[0])):
            if float(want.astype("float32") @ got) < 0.99:
                raise RuntimeError("The model's CUDA graph does not match its reference output.")

    def _graph_embed(self, text):
        import torch

        tokens = self.model.tokenizer(text, return_tensors="pt")["input_ids"][0]
        length = next((n for n in GRAPH_LENGTHS if n >= len(tokens)), None)
        if length is None:
            return None
        graph, ids, mask, out = self._graphs[length]
        with torch.inference_mode():
            ids.fill_(self.model.tokenizer.pad_token_id or 0)
            ids[0, : len(tokens)] = tokens.to("cuda")
            mask.zero_()
            mask[0, : len(tokens)] = 1
            graph.replay()
            # Padding sits after the text and is masked, so the text's own
            # states are those of the text alone; the model's pooling and
            # normalizing modules finish the vector as encode() would.
            features = {"token_embeddings": out[:, : len(tokens)].clone(), "attention_mask": mask[:, : len(tokens)].clone()}
            for module in list(self.model)[1:]:
                features = module(features)
        return features["sentence_embedding"][0].float().cpu().numpy()


def serve(engine, lines, write):
    """Answers the requests in [lines] with [write], queries before a page's next input, until the lines end."""
    queries, pages = collections.deque(), collections.deque()
    ready = threading.Condition()
    ended = False

    def read():
        nonlocal ended
        for line in lines:
            request = json.loads(line)
            with ready:
                (queries if "query" in request else pages).append(request)
                ready.notify()
        with ready:
            ended = True
            ready.notify()

    threading.Thread(target=read, daemon=True).start()
    page = None  # The page in progress: its request, its inputs, and the vectors so far.
    while True:
        with ready:
            while not queries and page is None and not pages and not ended:
                ready.wait()
            if queries:
                request = queries.popleft()
            elif page is None and pages:
                request = pages.popleft()
            elif page is None:
                return
            else:
                request = None
        if request is not None and "query" in request:
            _answer(write, request["id"], lambda: {"vector": encode(engine.query(request["query"]))})
            continue
        if request is not None:
            try:
                title, chunks, truncated = chunk(engine.model.tokenizer, request["page"]["title"], request["page"]["text"])
            except Exception as error:  # noqa: BLE001 - only its type is sent, never page text.
                write({"id": request["id"], "error": type(error).__name__})
                continue
            page = {"id": request["id"], "inputs": ([title] if title else []) + chunks, "vectors": []}
            page["reply"] = {"title": title is not None, "truncated": truncated}
        try:
            page["vectors"] += engine.documents([page["inputs"][len(page["vectors"])]]) if page["inputs"] else []
        except Exception as error:  # noqa: BLE001
            write({"id": page["id"], "error": _error_name(error)})
            page = None
            continue
        if len(page["vectors"]) == len(page["inputs"]):
            vectors = [encode(v) for v in page["vectors"]]
            with_title = page["reply"]["title"]
            write(
                {
                    "id": page["id"],
                    "title": vectors[0] if with_title else None,
                    "chunks": vectors[1:] if with_title else vectors,
                    "truncated": page["reply"]["truncated"],
                }
            )
            page = None


def _answer(write, request_id, work):
    try:
        write({"id": request_id, **work()})
    except Exception as error:  # noqa: BLE001 - only its type is sent, never the query.
        write({"id": request_id, "error": _error_name(error)})


def _error_name(error):
    if type(error).__name__ == "OutOfMemoryError":
        import torch

        torch.cuda.empty_cache()
        return "out of memory"
    return type(error).__name__


def encode(vector):
    return base64.b64encode(vector.astype("<f4").tobytes()).decode("ascii")


def main():
    # Anything a library prints goes to standard error; only replies use the
    # original standard output.
    protocol = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
    os.dup2(2, 1)
    sys.stdout = sys.stderr

    def write(message):
        protocol.write(json.dumps(message) + "\n")

    parser = argparse.ArgumentParser(description="Relay's local embedding engine for the tab search.")
    parser.add_argument("--model", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--query-prompt", required=True)
    parser.add_argument("--download", action="store_true", help="download the model's weights and exit")
    args = parser.parse_args()
    if args.download:
        from huggingface_hub import snapshot_download

        print(snapshot_download(args.model, revision=args.revision), file=sys.stderr)
        return 0
    os.environ["HF_HUB_OFFLINE"] = "1"
    started = time.perf_counter()
    try:
        import sentence_transformers
        import torch

        if not torch.cuda.is_available():
            raise RuntimeError("No CUDA GPU is available to the engine.")
        model = sentence_transformers.SentenceTransformer(
            args.model,
            revision=args.revision,
            device="cuda",
            local_files_only=True,
            trust_remote_code=False,
            model_kwargs={"dtype": torch.bfloat16},
        )
        if args.query_prompt not in model.prompts:
            raise RuntimeError(f"The model has no prompt named {args.query_prompt}.")
        engine = Engine(model, args.query_prompt)
        engine.capture_graphs()
    except Exception as error:  # noqa: BLE001 - the service shows why meaning search is off.
        message = "The GPU ran out of memory." if type(error).__name__ == "OutOfMemoryError" else str(error)
        write({"failed": message or type(error).__name__})
        return 1
    write(
        {
            "ready": {
                "device": f"cuda ({torch.cuda.get_device_name(0)})",
                "dimensions": model.get_embedding_dimension(),
                "runtime": f"sentence-transformers {sentence_transformers.__version__}, torch {torch.__version__}, bfloat16, CUDA graphs",
                "memoryMB": round(torch.cuda.memory_reserved() / 2**20),
                "loadMs": round((time.perf_counter() - started) * 1000),
            }
        }
    )
    serve(engine, io.TextIOWrapper(sys.stdin.buffer, encoding="utf-8"), write)
    return 0


if __name__ == "__main__":
    sys.exit(main())
