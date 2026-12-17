#!/usr/bin/env python3
"""
auto_scorer.py
==============
Local real-time WebSocket auto-scoring server for the 24-category Semantic Fluency Task.

Listens on ws://localhost:5002 (100% local on Apple Silicon M3 — zero PHI leaves localhost).
Pipeline:
  16 kHz Int16 PCM over WebSocket
    -> silero-vad (CPU/ONNX, ~350 ms pause slicing)
    -> mlx-whisper (whisper-large-v3-turbo, Metal GPU)
    -> lemminflect + seen_lemmas deterministic filter (<1 ms)
    -> mlx-lm (Qwen2.5-7B-Instruct-4bit, KV-cached 1-token 0/1 judge)
    -> JSON score event back to browser + per-category JSON log in local_data/auto_scores/

Usage:
  ./start_auto_scorer.sh
  # or:
  ./venv_scorer/bin/python python_scripts/auto_scorer.py
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from http import HTTPStatus
from typing import Any, Dict, List, Optional

import numpy as np
import websockets
from websockets.datastructures import Headers
from websockets.http11 import Response

from semantic_fluency_scoring.scoring_engine import (
    DEFAULT_LLM_MODEL,
    DEFAULT_WHISPER_MODEL,
    SAMPLE_RATE,
    SemanticFluencyScorer,
    SemanticJudge,
    StreamingVADChunker,
    UtteranceRecord,
    WhisperASR,
)

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 5002
DATA_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "local_data", "auto_scores"))


def sanitize_filename(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", str(name or "unknown")).strip("_") or "unknown"


class AutoScorerServer:
    """Manages shared Metal GPU models and per-connection WebSocket sessions."""

    def __init__(
        self,
        whisper_model: str = DEFAULT_WHISPER_MODEL,
        llm_model: str = DEFAULT_LLM_MODEL,
        output_dir: str = DATA_DIR,
    ):
        self.whisper_model = whisper_model
        self.llm_model = llm_model
        self.output_dir = output_dir
        os.makedirs(self.output_dir, exist_ok=True)

        # Single worker thread guarantees serialized Metal GPU access (MLX is not thread-safe)
        self._gpu_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="mlx-gpu")
        self.asr = WhisperASR(model_name=whisper_model)
        self.judge = SemanticJudge(model_name=llm_model)

    def warmup(self) -> None:
        print("=" * 64)
        print("  Loading local MLX models on Apple Silicon Metal GPU...")
        print(f"    Whisper ASR : {self.whisper_model}")
        print(f"    LLM Judge   : {self.llm_model}")
        print("=" * 64)
        llm_ms = self.judge.load()
        print(f"  [ready] LLM loaded + KV prompt cache prefilled ({llm_ms / 1000:.2f}s)")
        asr_ms = self.asr.warmup()
        print(f"  [ready] Whisper warmed up ({asr_ms / 1000:.2f}s)")

    def _save_category_log(
        self,
        subject_id: str,
        category: str,
        block_number: int,
        trial_num: int,
        is_practice: bool,
        scorer: SemanticFluencyScorer,
        started_iso: str,
    ) -> str:
        subj_dir = os.path.join(self.output_dir, sanitize_filename(subject_id))
        os.makedirs(subj_dir, exist_ok=True)
        ts_ms = int(time.time() * 1000)
        cat_slug = sanitize_filename(category)
        prefix = "practice_" if is_practice else ""
        filename = f"{prefix}{sanitize_filename(subject_id)}-{cat_slug}-{ts_ms}.json"
        dest = os.path.join(subj_dir, filename)

        payload = {
            "subject_id": subject_id,
            "category": category,
            "block_number": block_number,
            "trial_num": trial_num,
            "is_practice": is_practice,
            "started_at": started_iso,
            "saved_at": datetime.now().isoformat(),
            "models": {
                "whisper": self.whisper_model,
                "llm": self.llm_model,
            },
            "valid_count": len(scorer.accepted_words),
            "accepted_words": list(scorer.accepted_words),
            "events": [e.to_dict() for e in scorer.events],
        }
        with open(dest, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
        print(f"[auto_scorer] saved category log ({len(scorer.accepted_words)} valid): {dest}")
        return dest

    def process_http_request(self, connection, request):
        """
        Handle non-WebSocket HTTP health checks (GET /ping) and CORS/PNA headers
        so browser PNA probes succeed cleanly.
        """
        if request.path == "/ping":
            body = json.dumps({
                "status": "running",
                "port": DEFAULT_PORT,
                "whisper_model": self.whisper_model,
                "llm_model": self.llm_model,
            }).encode("utf-8")
            headers = Headers([
                ("Content-Type", "application/json"),
                ("Access-Control-Allow-Origin", "*"),
                ("Access-Control-Allow-Private-Network", "true"),
                ("Content-Length", str(len(body))),
            ])
            return Response(HTTPStatus.OK, "OK", headers, body)
        return None

    async def handle_client(self, websocket) -> None:
        client_addr = websocket.remote_address
        print(f"[auto_scorer] client connected: {client_addr}")

        vad = StreamingVADChunker()
        scorer = SemanticFluencyScorer(judge=self.judge, asr=self.asr)
        active = False
        subject_id = "unknown"
        category = ""
        block_number = 1
        trial_num = 0
        is_practice = False
        started_iso = ""
        category_start_monotonic = 0.0
        category_generation = 0
        received_audio_frames = 0

        loop = asyncio.get_running_loop()
        chunk_queue: asyncio.Queue = asyncio.Queue()

        async def _send_json(obj: Dict[str, Any]) -> None:
            try:
                await websocket.send(json.dumps(obj))
            except Exception:
                pass

        async def _worker() -> None:
            while True:
                item = await chunk_queue.get()
                if item is None:
                    chunk_queue.task_done()
                    break
                audio_f32, ts_ms, gen = item
                # Drop stale chunks from a previous category
                if gen != category_generation:
                    chunk_queue.task_done()
                    continue
                try:
                    records: List[UtteranceRecord] = await loop.run_in_executor(
                        self._gpu_executor,
                        scorer.score_audio_chunk,
                        audio_f32,
                        ts_ms,
                    )
                    if gen != category_generation:
                        chunk_queue.task_done()
                        continue
                    for rec in records:
                        print(
                            f"[auto_scorer] {scorer.category} | '{rec.normalized or rec.text}' -> "
                            f"score={rec.score} ({rec.reason}) "
                            f"[asr={rec.asr_ms}ms judge={rec.judge_ms}ms]"
                        )
                        await _send_json({
                            "type": "score",
                            "word": rec.normalized or rec.text,
                            "raw_text": rec.text,
                            "lemma": rec.lemma,
                            "score": rec.score,
                            "reason": rec.reason,
                            "prob_valid": rec.prob_valid,
                            "timestamp_ms": rec.timestamp_ms,
                            "asr_ms": rec.asr_ms,
                            "judge_ms": rec.judge_ms,
                            "total_ms": rec.total_ms,
                            "category": scorer.category,
                            "category_score": len(scorer.accepted_words),
                        })
                except Exception as exc:
                    print(f"[auto_scorer] scoring error: {exc}")
                    await _send_json({"type": "error", "message": str(exc)})
                finally:
                    chunk_queue.task_done()

        worker_task = asyncio.create_task(_worker())

        try:
            await _send_json({
                "type": "ready",
                "whisper_model": self.whisper_model,
                "llm_model": self.llm_model,
                "sample_rate": SAMPLE_RATE,
            })

            async for message in websocket:
                if isinstance(message, (bytes, bytearray)):
                    if not active:
                        continue
                    pcm_i16 = np.frombuffer(message, dtype=np.int16)
                    if pcm_i16.size == 0:
                        continue
                    received_audio_frames += 1
                    if received_audio_frames == 1:
                        rms0 = float(np.sqrt(np.mean((pcm_i16.astype(np.float32) / 32768.0) ** 2)))
                        print(f"[auto_scorer] receiving 16 kHz PCM stream (first frame rms={rms0:.4f})")
                    pcm_f32 = pcm_i16.astype(np.float32) / 32768.0
                    for chunk, _start_ms, _end_ms in vad.feed(pcm_f32):
                        elapsed_ms = int((time.monotonic() - category_start_monotonic) * 1000)
                        await chunk_queue.put((chunk, elapsed_ms, category_generation))
                else:
                    try:
                        data = json.loads(message)
                    except json.JSONDecodeError:
                        continue

                    msg_type = data.get("type")

                    if msg_type == "ping":
                        await _send_json({"type": "pong", "ts": int(time.time() * 1000)})

                    elif msg_type == "start_category":
                        # If a previous category wasn't explicitly stopped, save it first
                        if active and category:
                            await chunk_queue.join()
                            self._save_category_log(
                                subject_id, category, block_number, trial_num,
                                is_practice, scorer, started_iso,
                            )

                        category_generation += 1
                        category = str(data.get("category", "")).strip().upper()
                        subject_id = str(data.get("subject_id", "unknown"))
                        block_number = int(data.get("block", 1) or 1)
                        trial_num = int(data.get("trial", 0) or 0)
                        is_practice = bool(data.get("is_practice", False))
                        started_iso = datetime.now().isoformat()
                        category_start_monotonic = time.monotonic()

                        vad.reset()
                        scorer.reset_category(category)
                        received_audio_frames = 0
                        active = True
                        print(
                            f"[auto_scorer] start_category: {category} "
                            f"(subject={subject_id}, block={block_number}, trial={trial_num}, practice={is_practice})"
                        )
                        await _send_json({
                            "type": "category_started",
                            "category": category,
                            "trial": trial_num,
                        })

                    elif msg_type == "stop_category":
                        if active:
                            tail = vad.flush()
                            if tail is not None:
                                chunk, _s, _e = tail
                                elapsed_ms = int((time.monotonic() - category_start_monotonic) * 1000)
                                await chunk_queue.put((chunk, elapsed_ms, category_generation))
                            await chunk_queue.join()
                            log_path = self._save_category_log(
                                subject_id, category, block_number, trial_num,
                                is_practice, scorer, started_iso,
                            )
                            active = False
                            await _send_json({
                                "type": "category_stopped",
                                "category": category,
                                "valid_count": len(scorer.accepted_words),
                                "accepted_words": list(scorer.accepted_words),
                                "log_path": log_path,
                            })
                        else:
                            await _send_json({"type": "category_stopped", "category": category})

                    elif msg_type == "score_text":
                        # Optional text-only endpoint for fast automated testing
                        if not active:
                            continue
                        raw_text = str(data.get("text", ""))
                        elapsed_ms = int((time.monotonic() - category_start_monotonic) * 1000)
                        records = await loop.run_in_executor(
                            self._gpu_executor,
                            scorer.score_transcript,
                            raw_text,
                            elapsed_ms,
                            0.0,
                        )
                        for rec in records:
                            await _send_json({
                                "type": "score",
                                "word": rec.normalized or rec.text,
                                "raw_text": rec.text,
                                "lemma": rec.lemma,
                                "score": rec.score,
                                "reason": rec.reason,
                                "prob_valid": rec.prob_valid,
                                "timestamp_ms": rec.timestamp_ms,
                                "asr_ms": rec.asr_ms,
                                "judge_ms": rec.judge_ms,
                                "total_ms": rec.total_ms,
                                "category": scorer.category,
                                "category_score": len(scorer.accepted_words),
                            })

        except websockets.exceptions.ConnectionClosed:
            pass
        finally:
            if active and category:
                try:
                    await chunk_queue.join()
                    self._save_category_log(
                        subject_id, category, block_number, trial_num,
                        is_practice, scorer, started_iso,
                    )
                except Exception as exc:
                    print(f"[auto_scorer] error saving log on disconnect: {exc}")
            await chunk_queue.put(None)
            await worker_task
            print(f"[auto_scorer] client disconnected: {client_addr}")


async def run_server(host: str, port: int, whisper_model: str, llm_model: str) -> None:
    server = AutoScorerServer(whisper_model=whisper_model, llm_model=llm_model)
    server.warmup()

    print("")
    print("=" * 64)
    print(f"  Local Auto-Scorer listening on ws://{host}:{port}")
    print(f"  Per-category JSON logs: {server.output_dir}")
    print("  Press Ctrl+C to stop.")
    print("=" * 64)

    async with websockets.serve(
        server.handle_client,
        host,
        port,
        max_size=2 * 1024 * 1024,
        ping_interval=20,
        ping_timeout=20,
        process_request=server.process_http_request,
    ):
        await asyncio.Future()  # run forever


def main() -> None:
    parser = argparse.ArgumentParser(description="Local real-time Semantic Fluency auto-scorer server.")
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--whisper-model", default=DEFAULT_WHISPER_MODEL)
    parser.add_argument("--llm-model", default=DEFAULT_LLM_MODEL)
    args = parser.parse_args()

    try:
        asyncio.run(run_server(args.host, args.port, args.whisper_model, args.llm_model))
    except KeyboardInterrupt:
        print("\n[auto_scorer] shutting down.")


if __name__ == "__main__":
    main()
