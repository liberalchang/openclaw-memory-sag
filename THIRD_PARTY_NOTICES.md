# Third-Party Notices

`openclaw-memory-sag` is licensed under the **MIT License**. It adapts architectural patterns and incorporates permissive open-source software as documented below.

---

## 1. OpenClaw `extensions/knowledge` & Control UI Design Kit (MIT)

The dual-worker isolation pattern (`Registry Worker` + `Storage Worker`), five-stage atomic Markdown Vault publication, ontology taxonomy, Control UI shell patterns, and static SVG glyph definitions (`src/control-ui/icons.ts`) are adapted from OpenClaw `extensions/knowledge` and OpenClaw UI guidelines.

- **Copyright:** Copyright (c) 2026 OpenClaw Foundation
- **License:** MIT License

Ontology taxonomy and composition semantics in `ontologies/memory-sag-default.yaml` and subject inference patterns trace back to `gbrain` (https://github.com/garrytan/gbrain).

- **Copyright:** Copyright (c) 2026 Garry Tan
- **License:** MIT License

---

## 2. Zleap-AI `SAG-Wiki` Retrieval & Multi-Hop Architecture (MIT)

The Chinese/English hybrid indexing pipeline, SAG2 V10 multi-hop retrieval loop (`src/retrieval/sag2.ts`), sentence-aware `TermScore` expansion, protected top-BM25 seed locking, and unified rerank / decision scoring architecture are adapted in TypeScript from Zleap-AI `SAG-Wiki` (https://github.com/zleap-ai/SAG-Wiki).

- **Copyright:** Copyright (c) Zleap-AI Contributors
- **License:** MIT License

---

## 3. Bundled & Runtime Open-Source Dependencies

All runtime and browser-bundled dependencies use permissive open-source licenses (`MIT`, `Apache-2.0`, `ISC`):

### Browser Control UI Bundle
- **`marked`** (`^18.4.0`, MIT) — Copyright (c) 2018+ MarkedJS; Copyright (c) 2011-2018 Christopher Jeffrey
- **`dompurify`** (`^3.5.1`, Apache-2.0 OR MPL-2.0; used under **Apache-2.0**) — Copyright (c) Dr.-Ing. Mario Heiderich, Cure53

### Backend & Document Processing
- **`jieba-wasm`** (`^2.4.0`, MIT) — Copyright (c) fengkx (WASM Chinese segmentation)
- **`unpdf`** (`^2.2.3`, MIT) — Copyright (c) Johann Schopplich
- **`fflate`** (`^0.8.3`, MIT) — Copyright (c) Arjun Barrett
- **`fast-xml-parser`** (`^5.12.1`, MIT) — Copyright (c) Amit Gupta
- **`ignore`** (`^7.0.17`, MIT) — Copyright (c) kael
- **`typebox`** (`^1.4.7`, MIT) — Copyright (c) sinclairzx81
- **`undici`** (`^7.30.3`, MIT) — Copyright (c) Matteo Collina and Undici Contributors
- **`yaml`** (`^2.9.1`, ISC) — Copyright (c) Eemeli Aro

---

### MIT License Text

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

### Apache License 2.0 Summary (DOMPurify)

Licensed under the Apache License, Version 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the Apache 2.0 license text included in `node_modules/dompurify/LICENSE` for full terms and conditions.
