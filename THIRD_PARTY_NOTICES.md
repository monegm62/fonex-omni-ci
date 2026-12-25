# Third-Party Notices

This repository includes or downloads third-party open-source models and components under their respective licences.

## Midad (Egyptian Arabic Speech-to-Text)

- **Model**: [ehabnegm/Midad](https://huggingface.co/ehabnegm/Midad) (`midad.q4.onnx`, `tokenizer.model`)
- **Pinned revision**: `fcb8c7eaa4fdc14e6f2d92accd30ad9738e52c3f`
- **Author**: Ehab Negm (`ehabnegm`)
- **Licence**: Creative Commons Attribution 4.0 International ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/))
- **Changes made**: None; the ONNX weights and SentencePiece tokenizer are downloaded verbatim from the pinned revision and verified by SHA-256 before loading.

## Cohere Transcribe 2 Nano (Multilingual Speech-to-Text)

- **Model**: [CohereLabs/cohere-transcribe-2.0-nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano) (GGUF conversion: [handy-computer/cohere-transcribe-2.0-nano-gguf](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf), `cohere-transcribe-2.0-nano-Q4_K_M.gguf`)
- **Pinned revision**: `e964315c3683c5c767418452ccce0819f455ac11`
- **Author**: Cohere Labs
- **Licence**: Apache License 2.0 ([Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0))
- **Changes made**: None; the quantized GGUF weights are downloaded verbatim from the pinned revision and verified by SHA-256 before loading.

## transcribe.cpp

- **Project**: [handy-computer/transcribe.cpp](https://github.com/handy-computer/transcribe.cpp) (`v0.6.0`, `transcribe-native-0.6.0-linux-x86_64-cpu-vulkan.tar.gz`)
- **Licence**: MIT License ([MIT](https://opensource.org/licenses/MIT))
- **Changes made**: None; the prebuilt native runtime is fetched at image build time and verified by SHA-256.
