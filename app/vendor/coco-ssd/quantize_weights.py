"""Shrink the COCO-SSD (SSDLite MobileNet v2) TF.js weights for the phone app.

The original float32 model (about 18 MB) is from
https://storage.googleapis.com/tfjs-models/savedmodel/ssdlite_mobilenet_v2/model.json
(TensorFlow Object Detection API, Apache-2.0). This script stores large float32
tensors as uint8 (affine, per tensor, the same scheme as the TF.js converter's
--quantize_uint8) or float16; TF.js turns them back into float32 when the model
loads, so the graph itself is unchanged. Small tensors and the SSD anchor boxes
stay float32. The weights in this folder were made with:

    python3 quantize_weights.py <dir with the original model.json + shards> lite_mobilenet_v2 --dtype uint8

Needs numpy only.
"""
from __future__ import annotations

import argparse
import json
import os

import numpy as np

KEEP_FLOAT32 = {"Postprocessor/ExpandDims"}  # SSD anchors: box positions depend on them
MIN_ELEMENTS = 1024  # smaller tensors are not worth quantizing
SHARD_BYTES = 4 * 1024 * 1024


def quantize_uint8(w: np.ndarray):
    """Affine uint8 with 0.0 exactly representable (as in tfjs-converter quantization.py)."""
    lo, hi = float(min(w.min(), 0.0)), float(max(w.max(), 0.0))
    if hi == lo:
        return np.zeros(w.shape, np.uint8), {"dtype": "uint8", "min": lo, "scale": 1.0}
    scale = (hi - lo) / 255.0
    zero = round(-lo / scale)  # nudge so 0.0 maps to an integer
    lo = -zero * scale
    q = np.clip(np.round((w.astype(np.float64) - lo) / scale), 0, 255).astype(np.uint8)
    return q, {"dtype": "uint8", "min": lo, "scale": scale}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src", help="folder with the original model.json and weight shards")
    ap.add_argument("dst", help="output folder")
    ap.add_argument("--dtype", choices=["uint8", "float16"], default="uint8")
    a = ap.parse_args()

    model = json.load(open(os.path.join(a.src, "model.json")))
    blob = b"".join(open(os.path.join(a.src, p), "rb").read()
                    for g in model["weightsManifest"] for p in g["paths"])
    specs, chunks, off = [], [], 0
    for g in model["weightsManifest"]:
        for s in g["weights"]:
            if "quantization" in s:
                raise SystemExit("source is already quantized")
            n = int(np.prod(s["shape"])) if s["shape"] else 1
            dt = {"float32": np.float32, "int32": np.int32}[s["dtype"]]
            w = np.frombuffer(blob, dt, n, off).reshape(s["shape"])
            off += n * 4
            s = dict(s)
            if s["dtype"] == "float32" and n >= MIN_ELEMENTS and s["name"] not in KEEP_FLOAT32:
                if a.dtype == "uint8":
                    q, s["quantization"] = quantize_uint8(w)
                else:
                    q, s["quantization"] = w.astype(np.float16), {"dtype": "float16"}
                s["quantization"]["original_dtype"] = "float32"
                chunks.append(q.tobytes())
            else:
                chunks.append(w.tobytes())
            specs.append(s)
    data = b"".join(chunks)
    os.makedirs(a.dst, exist_ok=True)
    n_shards = max(1, -(-len(data) // SHARD_BYTES))
    paths = [f"group1-shard{i + 1}of{n_shards}" for i in range(n_shards)]
    for i, p in enumerate(paths):
        open(os.path.join(a.dst, p), "wb").write(data[i * SHARD_BYTES:(i + 1) * SHARD_BYTES])
    model["weightsManifest"] = [{"paths": paths, "weights": specs}]
    json.dump(model, open(os.path.join(a.dst, "model.json"), "w"), separators=(",", ":"))
    print(f"{len(specs)} tensors, {len(blob) / 1e6:.1f} MB -> {len(data) / 1e6:.1f} MB in {n_shards} shard(s)")


if __name__ == "__main__":
    main()
