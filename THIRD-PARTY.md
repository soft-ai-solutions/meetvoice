# Models and libraries

| Part | Used for | Licence |
| --- | --- | --- |
| [Whisper large-v3-turbo](https://huggingface.co/onnx-community/whisper-large-v3-turbo), [Whisper base](https://huggingface.co/onnx-community/whisper-base) by OpenAI, ONNX files by onnx-community | recognising speech | MIT, Apache-2.0 |
| [Supertonic 3](https://huggingface.co/open-world-group/Supertonic-3-ONNX) | the computer voice | OpenRAIL-M |
| [Bergamot](https://github.com/mozilla/translations) by the Bergamot project and Mozilla, version 0.6.0, commit `eea6e5a` | translating | MPL-2.0 |
| [Translation packs of Firefox](https://github.com/mozilla/translations) by Mozilla | translating | MPL-2.0 |
| [Transformers.js](https://github.com/huggingface/transformers.js) | running the models | Apache-2.0 |
| [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) | running the models | MIT |

The models and the translation packs are not part of this repository or of the package. Your browser downloads them when you press the button on the setup page: the models from Hugging Face, the packs from Mozilla, both at fixed versions.

`vendor/bergamot/` holds the engine as Mozilla ships it in Firefox, unchanged, with its licence. Its source code is in the [repository of Mozilla](https://github.com/mozilla/translations/tree/eea6e5a80aa4ddd86d9cc35ce9a65b79aa3ab96d/inference). MeetVoice is not made or endorsed by Mozilla.

Supertonic 3 may be used commercially, with limits on harmful use. In short: do not use the voice to deceive, to pretend to be another person, to harass or to break the law, and tell people that they hear a machine. The full list is in the licence on the model's page. By using the voice you accept it.
