#!/usr/bin/env python3
"""OpenAI-compatible chat API for the original tencent/Hy-MT3-7B weights.

This backend is optional. The default backend is llama.cpp with the official
GGUF build. Use this one when you specifically want the safetensors model from
https://huggingface.co/tencent/Hy-MT3-7B

Requires: transformers>=5.6.0, accelerate, torch
"""

import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

MODEL_ID = os.environ.get("HYMT_MODEL_ID", "tencent/Hy-MT3-7B")
PORT = int(os.environ.get("HYMT_TF_PORT", "9932"))

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

# On Apple Silicon, prefer PyTorch MPS when device_map is left at "auto".
DEVICE_MAP_REQUEST = os.environ.get("HYMT_DEVICE_MAP", "auto")
if DEVICE_MAP_REQUEST == "auto" and torch.backends.mps.is_available():
    DEVICE_MAP = "mps"
else:
    DEVICE_MAP = DEVICE_MAP_REQUEST
DTYPE_NAME = os.environ.get("HYMT_DTYPE", "bfloat16")
DTYPE = getattr(torch, DTYPE_NAME, torch.bfloat16)

print("Backend: device_map=%s dtype=%s" % (DEVICE_MAP, DTYPE_NAME), flush=True)

tokenizer = AutoTokenizer.from_pretrained(MODEL_ID, trust_remote_code=True)
model = AutoModelForCausalLM.from_pretrained(
    MODEL_ID,
    dtype=DTYPE,
    device_map=DEVICE_MAP,
    trust_remote_code=True,
)
model.eval()

# One model instance: serialize generations to avoid KV-cache interleaving.
generate_lock = threading.Lock()


def num(value, default):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def generate(body):
    messages = body.get("messages") or []
    if not messages:
        raise ValueError("messages must not be empty")

    inputs = tokenizer.apply_chat_template(
        messages,
        add_generation_prompt=True,
        return_tensors="pt",
    ).to(model.device)

    kwargs = dict(
        max_new_tokens=int(num(body.get("max_tokens"), 1024)),
        do_sample=True,
        temperature=num(body.get("temperature"), 0.7),
        top_p=num(body.get("top_p"), 0.6),
        top_k=int(num(body.get("top_k"), 20)),
        repetition_penalty=num(body.get("repeat_penalty"), 1.05),
    )

    with torch.inference_mode():
        outputs = model.generate(**inputs, **kwargs)

    prompt_len = inputs["input_ids"].shape[-1]
    return tokenizer.decode(
        outputs[0][prompt_len:],
        skip_special_tokens=True,
    ).strip()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print("%s - %s" % (self.address_string(), fmt % args), flush=True)

    def send_json(self, status, payload):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.split("?", 1)[0] in ("/health", "/v1/health"):
            self.send_json(200, {"status": "ok", "model": MODEL_ID})
        else:
            self.send_json(404, {"error": {"message": "not found"}})

    def do_POST(self):
        if self.path.split("?", 1)[0] not in ("/v1/chat/completions", "/chat/completions"):
            self.send_json(404, {"error": {"message": "not found"}})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
            with generate_lock:
                text = generate(body)
            self.send_json(200, {
                "id": "hy-mt3-%d" % int(time.time() * 1000),
                "object": "chat.completion",
                "created": int(time.time()),
                "model": body.get("model", MODEL_ID),
                "choices": [{
                    "index": 0,
                    "message": {"role": "assistant", "content": text},
                    "finish_reason": "stop",
                }],
            })
        except Exception as exc:
            self.send_json(500, {"error": {"message": str(exc)}})


if __name__ == "__main__":
    print("Loading %s ..." % MODEL_ID, flush=True)
    print("OpenAI-compatible endpoint: http://127.0.0.1:%d/v1/chat/completions" % PORT, flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
