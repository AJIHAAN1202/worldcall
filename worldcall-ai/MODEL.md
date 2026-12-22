# Local language model

WorldCall AI uses **Qwen3-0.6B** in GGUF Q2_K format for self-hosted text generation.

- Upstream model/quantization repository: https://huggingface.co/unsloth/Qwen3-0.6B-GGUF
- File: `Qwen3-0.6B-Q2_K.gguf`
- Upstream file size: 296 MB
- SHA-256: `26d035ea15c4a2853e8d20ffc56a76f6164e17dbb6c9e532c5766700c404519d`
- Model license: Apache 2.0 (see the upstream repository)
- Runtime: llama.cpp through llama-cpp-python, CPU-only

The quantized weights are downloaded during the Docker build and included in the WorldCall AI container image. Prompts are processed locally by that running container; they are not sent to the model publisher or an external inference API.

This compact quantization makes an experimental deployment possible on a small host, at the cost of answer quality. The model is pretrained; WorldCall did not train these 0.6B parameters from scratch.
