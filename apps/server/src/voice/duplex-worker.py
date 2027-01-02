import base64
import json
import os
import sys

import numpy as np


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def pcm16(audio: np.ndarray) -> str:
    samples = np.clip(np.asarray(audio, dtype=np.float32), -1.0, 1.0)
    return base64.b64encode((samples * 32767.0).astype("<i2").tobytes()).decode("ascii")


def main() -> int:
    if len(sys.argv) < 3:
        emit({"error": True, "message": "duplex-worker needs the weights and source folders"})
        return 2
    weights_dir, source_dir = sys.argv[1], sys.argv[2]
    sys.path.insert(0, source_dir)
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    try:
        import torch
        from haru.models.loaders import load_model
        from haru.session import DuplexConfig, DuplexSession

        device = "cuda" if torch.cuda.is_available() else "cpu"
        model = load_model(weights_dir, device=device)
    except Exception as error:
        emit({"error": True, "message": f"load failed: {error}"})
        return 3
    emit({"ready": True})

    session = None
    frame_samples = None
    config = DuplexConfig()
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except ValueError:
            continue
        request_id = request.get("id")
        kind = request.get("type")
        try:
            if kind == "start":
                card = str(request.get("card") or "")[:4000]
                session = DuplexSession(model, system_prompt=card, config=config)
                frame_samples = session.frame_samples
                frame = session.start()
                emit({"id": request_id, "audio": pcm16(frame.audio), "text": frame.text, "done": bool(frame.done)})
            elif kind == "frame":
                if session is None:
                    raise RuntimeError("the session has not started")
                raw = base64.b64decode(str(request.get("audio") or ""))
                audio = np.frombuffer(raw, dtype="<f4").astype(np.float32)
                if audio.shape[0] != frame_samples:
                    raise RuntimeError(f"a frame is {frame_samples} samples, got {audio.shape[0]}")
                frame = session.step(audio)
                emit({"id": request_id, "audio": pcm16(frame.audio), "text": frame.text, "done": bool(frame.done)})
            elif kind == "stop":
                emit({"id": request_id, "ok": True})
                return 0
            else:
                emit({"id": request_id, "error": "unknown request"})
        except Exception as error:
            emit({"id": request_id, "error": str(error)[:200]})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
