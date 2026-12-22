import base64
import json
import os
import re
import sys
import types

import numpy as np
import torch


def distribute_phone(phone_count: int, word_count: int) -> list[int]:
    per_word = [0] * word_count
    for _ in range(phone_count):
        index = per_word.index(min(per_word))
        per_word[index] += 1
    return per_word


PUNCTUATION = {"!", "?", "…", ",", ".", "'", "-", "¿", "¡"}


class PlainTokenizer:
    def tokenize(self, text: str) -> list[str]:
        tokens: list[str] = []
        current = ""
        for char in text:
            if char.isalnum():
                current += char
                continue
            if current:
                tokens.append(current)
                current = ""
            if char.isspace():
                continue
            tokens.append(char if char in PUNCTUATION else "[UNK]")
        if current:
            tokens.append(current)
        return tokens


def install_stubs(runtime_dir: str) -> None:
    sys.path.insert(0, os.path.join(runtime_dir, "melo-src"))
    os.environ["NLTK_DATA"] = os.path.join(runtime_dir, "nltk_data")
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

    import nltk

    def no_download(*args, **kwargs):
        raise RuntimeError("nltk tried to download data while offline")

    nltk.download = no_download

    transformers = types.ModuleType("transformers")

    class AutoTokenizer:
        @staticmethod
        def from_pretrained(name, *args, **kwargs):
            if name in ("kykim/bert-kor-base", "bert-base-uncased"):
                return PlainTokenizer()
            raise RuntimeError(f"unexpected tokenizer {name}")

    transformers.AutoTokenizer = AutoTokenizer
    sys.modules["transformers"] = transformers

    cached_path_module = types.ModuleType("cached_path")

    def unavailable_cached_path(*args, **kwargs):
        raise RuntimeError("cached_path is not available offline")

    cached_path_module.cached_path = unavailable_cached_path
    sys.modules["cached_path"] = cached_path_module

    huggingface_hub = types.ModuleType("huggingface_hub")

    def unavailable_hf_hub_download(*args, **kwargs):
        raise RuntimeError("huggingface_hub is not available offline")

    huggingface_hub.hf_hub_download = unavailable_hf_hub_download
    sys.modules["huggingface_hub"] = huggingface_hub

    import melo.text as melo_text

    for name in ("chinese", "chinese_mix", "japanese", "french", "spanish"):
        stub = types.ModuleType(f"melo.text.{name}")
        stub.text_normalize = lambda text: text
        stub.g2p = lambda text: ([], [], [])
        stub.get_bert_feature = lambda *args, **kwargs: None
        stub.distribute_phone = distribute_phone
        sys.modules[f"melo.text.{name}"] = stub
        setattr(melo_text, name, stub)

    import torch

    if not hasattr(torch.jit, "script"):
        torch.jit.script = lambda value: value


def load_model(tts_class, language: str, config_path: str, checkpoint_path: str):
    model = tts_class(language=language, device="cuda", use_hf=False, config_path=config_path, ckpt_path=checkpoint_path)
    model.hps.data.disable_bert = True
    return model


def synthesize(utils, model, text: str) -> np.ndarray:
    device = model.device
    pieces = model.split_sentences_into_pieces(text, model.language, True)
    if not pieces:
        return np.zeros(0, dtype=np.float32)
    outputs: list[np.ndarray] = []
    for piece in pieces:
        if model.language in ("EN", "ZH_MIX_EN"):
            piece = re.sub(r"([a-z])([A-Z])", r"\1 \2", piece)
        bert, ja_bert, phones, tones, lang_ids = utils.get_text_for_tts_infer(piece, model.language, model.hps, device, model.symbol_to_id)
        with torch.no_grad():
            x = phones.to(device).unsqueeze(0)
            tone_tensor = tones.to(device).unsqueeze(0)
            language_ids = lang_ids.to(device).unsqueeze(0)
            bert = bert.to(device).unsqueeze(0)
            ja_bert = ja_bert.to(device).unsqueeze(0)
            lengths = torch.LongTensor([phones.size(0)]).to(device)
            speakers = torch.LongTensor([0]).to(device)
            audio = model.model.infer(
                x,
                lengths,
                speakers,
                tone_tensor,
                language_ids,
                bert,
                ja_bert,
                sdp_ratio=0.2,
                noise_scale=0.6,
                noise_scale_w=0.8,
            )[0][0, 0]
        outputs.append(audio.detach().cpu().float().numpy())
    return np.concatenate(outputs)


def send(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def main() -> int:
    if len(sys.argv) < 3:
        sys.stderr.write("usage: gpu-tts-worker.py <model-dir> <runtime-dir>\n")
        return 2
    model_dir = sys.argv[1]
    runtime_dir = sys.argv[2]
    install_stubs(runtime_dir)
    from melo.api import TTS
    from melo import utils

    korean = load_model(TTS, "KR", os.path.join(model_dir, "korean", "config.json"), os.path.join(model_dir, "korean", "checkpoint.pth"))
    english = load_model(TTS, "EN", os.path.join(model_dir, "english", "config.json"), os.path.join(model_dir, "english", "checkpoint.pth"))
    models = {"korean": korean, "english": english}

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
            model = models[request.get("language", "english")]
            text = request["text"]
            audio = synthesize(utils, model, text)
            sample_rate = int(model.hps.data.sampling_rate)
            if audio.size == 0:
                send({"id": request["id"], "done": True, "rate": sample_rate})
                continue
            pcm = (np.clip(audio, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
            send({"id": request["id"], "audio": base64.b64encode(pcm).decode("ascii"), "rate": sample_rate, "done": True})
        except Exception as error:
            request_id = None
            try:
                request_id = json.loads(line).get("id")
            except Exception:
                pass
            send({"id": request_id, "error": str(error)[:200]})
    return 0


if __name__ == "__main__":
    sys.exit(main())
