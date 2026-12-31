# consilium-tinyasr

`consilium-tinyasr` turns speech into text for Consilium. It is a separate program: Consilium starts it as its own process and talks to it through standard input and output. The rest of Consilium is under the MIT license and is not part of this program.

This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. The full text is in the file `LICENSE` next to this one.

## Source code

Every release of Consilium at https://github.com/Nuclominus/consilium-app/releases carries `consilium-tinyasr-source.tar.gz`: the complete source of the program in that release, with the script that builds it. The same files are in `native/tinyasr` and `scripts` of that repository.

To build it on a Mac with an Apple chip, Xcode's command line tools and Rust 1.87 or later, run in `native/tinyasr`:

    MACOSX_DEPLOYMENT_TARGET=13.0 cargo build --release --locked

To use your own build, put it in place of `Contents/Resources/voice/consilium-tinyasr` in the app and sign the app again.

## What it is made of

- `src/main.rs`: the program itself, GPL-3.0-or-later.
- `vendor/tinyasr`: the TinyASR library, https://github.com/dkaraush/tinyasr, commit `39021c5372df3d311c9968583c60331e03ab097b`, GPL-3.0-or-later, unchanged. The model files and the web demo of that repository are left out.

## The model

The model is not part of the app. When a person asks for it, Consilium downloads it from https://huggingface.co/TelegramMessenger/TinyASR:

- `en-ru-uk.tzf`: GPL-3.0-or-later. Trained mainly on YODAS v3 (ESPnet, CC BY 3.0).
- `silero_vad.onnx`: Silero VAD, https://github.com/snakers4/silero-vad, MIT license:

> MIT License
>
> Copyright (c) 2020-present Silero Team
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
