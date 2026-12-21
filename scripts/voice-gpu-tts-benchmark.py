#!/usr/bin/env python3
import argparse
import importlib.util
import json
import os
import subprocess
import time
from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parent.parent
WORKER_PATH = ROOT / "apps/server/src/voice/gpu-tts-worker.py"

SENTENCES = [
    ("ko-1", "ko", "안녕하세요, 오늘 날씨가 정말 좋네요."),
    ("ko-2", "ko", "회의는 오후 세 시에 시작합니다."),
    ("ko-3", "ko", "이 변경 사항을 검토한 뒤에 알려 주세요."),
    ("ko-4", "ko", "새로운 기능이 정상적으로 동작하는지 확인했습니다."),
    ("ko-5", "ko", "문제가 생기면 바로 다시 실행해 보시면 됩니다."),
    ("ko-6", "ko", "저는 내일 아침에 출발할 예정입니다."),
    ("ko-7", "ko", "도움을 주셔서 정말 감사합니다."),
    ("ko-8", "ko", "이 문장은 한국어 발음의 자연스러움을 확인하기 위한 것입니다."),
    ("en-1", "en", "Hello, the weather is really nice today."),
    ("en-2", "en", "The meeting starts at three in the afternoon."),
    ("en-3", "en", "Please let me know after you review this change."),
    ("en-4", "en", "I checked that the new feature works as expected."),
    ("en-5", "en", "If anything goes wrong, you can run it again right away."),
    ("en-6", "en", "I am planning to leave early tomorrow morning."),
    ("en-7", "en", "Thank you so much for your help."),
    ("en-8", "en", "This sentence checks the naturalness of English pronunciation."),
    ("mix-1", "mix", "오늘 PR 리뷰를 마치고 merge할 예정이에요."),
    ("mix-2", "mix", "Classify Server가 GPU에서 TTS를 실행합니다."),
    ("mix-3", "mix", "The deployment script failed at the health check 단계에서 멈췄어요."),
    ("mix-4", "mix", "새로운 API endpoint를 테스트해 주세요."),
    ("mix-5", "mix", "Let me know if the Korean voice sounds natural, 한국어 발음이 자연스러운지 알려 주세요."),
    ("mix-6", "mix", "Docker 이미지를 빌드한 후에 서비스를 다시 시작합니다."),
    ("num-1", "ko", "가격은 4,500원이고 수량은 12개입니다."),
    ("num-2", "ko", "3월 12일 오후 2시 30분에 만나요."),
    ("num-3", "en", "The total is 1,250 dollars for 3 months at 5 percent interest."),
    ("num-4", "en", "Version 2.4.1 was released on March 31, 2026."),
    ("tech-1", "mix", "TypeScript와 ONNX Runtime을 사용합니다."),
    ("tech-2", "en", "Run npm test and check the SHA-256 digest of the model file."),
    ("tech-3", "ko", "쿠버네티스 클러스터에서 nginx 설정을 수정했습니다."),
    ("tech-4", "mix", "SQLite 데이터베이스에 WebSocket 연결 정보를 저장합니다."),
]

MODEL_INFO = {
    "engine": "melo-tts",
    "license": "MIT",
    "korean": {"repo": "myshell-ai/MeloTTS-Korean", "revision": "0207e5adfc90129a51b6b03d89be6d84360ed323"},
    "english": {"repo": "myshell-ai/MeloTTS-English", "revision": "bb4fb7346d566d277ba8c8c7dbfdf6786139b8ef"},
}


def load_worker():
    spec = importlib.util.spec_from_file_location("gpu_tts_worker", WORKER_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def gpu_memory_mb(pid: int):
    try:
        output = subprocess.check_output(
            ["nvidia-smi", "--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"],
            text=True,
            timeout=5,
        )
    except Exception:
        return None
    for line in output.splitlines():
        parts = [part.strip() for part in line.split(",")]
        if len(parts) == 2 and parts[0] == str(pid):
            return int(float(parts[1]))
    return None


def percentile(values, fraction):
    if not values:
        return None
    ordered = sorted(values)
    position = (len(ordered) - 1) * fraction
    lower = int(position)
    upper = min(lower + 1, len(ordered) - 1)
    return round(ordered[lower] + (ordered[upper] - ordered[lower]) * (position - lower), 3)


def language_for(text: str) -> str:
    return "korean" if any("\uac00" <= char <= "\ud7a3" for char in text) else "english"


def main() -> int:
    parser = argparse.ArgumentParser(description="Benchmark the GPU text-to-speech worker on a fixed 30-sentence set.")
    parser.add_argument("--model-dir", required=True, help="directory with korean/ and english/ checkpoints")
    parser.add_argument("--runtime-dir", required=True, help="directory with melo-src/ and nltk_data/")
    parser.add_argument("--out-dir", help="optional directory for synthesized WAV files")
    parser.add_argument("--limit", type=int, default=len(SENTENCES))
    args = parser.parse_args()

    model_dir = Path(args.model_dir)
    runtime_dir = Path(args.runtime_dir)
    if args.out_dir:
        Path(args.out_dir).mkdir(parents=True, exist_ok=True)

    worker = load_worker()
    worker.install_stubs(str(runtime_dir))
    from melo.api import TTS
    from melo import utils

    started = time.perf_counter()
    korean = worker.load_model(TTS, "KR", str(model_dir / "korean" / "config.json"), str(model_dir / "korean" / "checkpoint.pth"))
    english = worker.load_model(TTS, "EN", str(model_dir / "english" / "config.json"), str(model_dir / "english" / "checkpoint.pth"))
    load_s = time.perf_counter() - started
    models = {"korean": korean, "english": english}
    print(
        json.dumps(
            {
                "event": "loaded",
                "load_s": round(load_s, 3),
                "vram_mb": gpu_memory_mb(os.getpid()),
                "torch_reserved_mb": round(torch.cuda.max_memory_reserved() / 1024**2),
                "model": MODEL_INFO,
            }
        ),
        flush=True,
    )

    for model in (korean, english):
        worker.synthesize(utils, model, "안녕하세요." if model is korean else "Hello.")

    rows = []
    for sentence_id, kind, text in SENTENCES[: args.limit]:
        language = language_for(text)
        model = models[language]
        sample_rate = int(model.hps.data.sampling_rate)
        started = time.perf_counter()
        try:
            audio = worker.synthesize(utils, model, text)
            elapsed = time.perf_counter() - started
            duration = len(audio) / sample_rate
            rms = float(np.sqrt(np.mean(audio**2))) if audio.size else 0.0
            if args.out_dir:
                import wave

                pcm = (np.clip(audio, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
                with wave.open(str(Path(args.out_dir) / f"{sentence_id}.wav"), "wb") as handle:
                    handle.setnchannels(1)
                    handle.setsampwidth(2)
                    handle.setframerate(sample_rate)
                    handle.writeframes(pcm)
            row = {
                "id": sentence_id,
                "lang": kind,
                "model": language,
                "chars": len(text),
                "first_chunk_ms": round(elapsed * 1000),
                "audio_s": round(duration, 3),
                "rtf": round(elapsed / duration, 3) if duration > 0 else None,
                "rms": round(rms, 4),
                "vram_mb": gpu_memory_mb(os.getpid()),
            }
        except Exception as error:
            row = {"id": sentence_id, "lang": kind, "model": language, "error": repr(error)}
        print(json.dumps({"event": "sentence", **row}), flush=True)
        rows.append(row)

    ok = [row for row in rows if "error" not in row]
    first_chunks = [row["first_chunk_ms"] for row in ok]
    rtfs = [row["rtf"] for row in ok if row["rtf"] is not None]
    vram = [row["vram_mb"] for row in ok if row["vram_mb"] is not None]
    summary = {
        "event": "summary",
        "model": MODEL_INFO,
        "sentences": len(rows),
        "ok": len(ok),
        "first_chunk_ms_p50": percentile(first_chunks, 0.5),
        "first_chunk_ms_p95": percentile(first_chunks, 0.95),
        "rtf_median": percentile(rtfs, 0.5),
        "rtf_p95": percentile(rtfs, 0.95),
        "rtf_max": max(rtfs) if rtfs else None,
        "vram_mb_max": max(vram) if vram else None,
        "torch_reserved_mb": round(torch.cuda.max_memory_reserved() / 1024**2),
        "torch_allocated_mb": round(torch.cuda.max_memory_allocated() / 1024**2),
    }
    print(json.dumps(summary, indent=2), flush=True)
    return 0 if len(ok) == len(rows) else 1


if __name__ == "__main__":
    raise SystemExit(main())
