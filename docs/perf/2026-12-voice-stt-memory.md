# Speech-to-text memory, December 2026

Issue #1618. The built-in speech-to-text engine (Cohere Transcribe 2 Nano, ONNX int8, on onnxruntime-node 1.31.1) peaked at about 1.48 GB on Linux. This pass measured each runtime option from the issue on Linux x86_64 and kept one. macOS arm64 was not measured.

## Result

The worker now loads a copy of the graphs whose weights sit in external files that onnxruntime maps into memory, prepacked for the processor. Transcripts are byte-identical to the old worker on all 104 test clips.

| Real engine, 5 alternating runs each | Old worker | New worker |
| --- | --- | --- |
| Peak RSS, median (range) | 1473 MiB (1459 to 1476) | 1283 MiB (1267 to 1304) |
| Peak anonymous memory, median | 1375 MiB | 416 MiB |
| Cold start, first utterance of 1 s, median | 1235 ms | 797 ms |
| RTF | 0.018 | 0.018 |
| CER, 22 clips | 2.74% | 2.74% |

Peak RSS was still above the 1.2 GB goal after that pass. About 860 MiB of the new peak was clean file pages of the mapped weights. The kernel can drop those pages under memory pressure and read them again, so they do not push the machine into swap or the OOM killer. Anonymous memory, which the kernel cannot drop, fell by about 960 MiB. A follow-up pass below brought peak RSS to 1098 MiB.

The rest of the peak is the encoder working on a 35-second chunk. It adds about 400 MiB of anonymous memory for the length of that chunk and grows with chunk length. Shorter chunks lower the peak, but they changed transcripts, so the chunk length stays at 35 seconds. See [chunk length](#chunk-length-changes-accuracy).

The first start on a machine runs a separate prepare process. On this machine it took 1.7 s, peaked at 1.09 GiB, and wrote 1.2 GB to `voice/cohere-nano/mapped`. Later starts skip it.

## Follow-up: decoder eviction and glibc's mmap threshold

A second pass on the same machine and test set brought peak RSS below the 1.2 GB goal. Three runs of each worker, `main` against this change, on the same 104 clips:

| Real engine, median of 3 runs | `main` | This change |
| --- | --- | --- |
| Peak RSS (range) | 1287 MiB (1270 to 1290) | 1098 MiB (1088 to 1102) |
| Peak anonymous memory | 417 MiB | 358 MiB |
| Cold start, first utterance of 1 s | 814 ms | 875 ms |
| RTF | 0.0209 | 0.0192 |
| CER, 104 clips | 2.95% | 2.95% |
| CER, 4 long clips | 3.73% | 3.73% |

All 312 transcripts (3 runs of 104 clips) are byte-identical to `main`.

What changed:

- **Decoder eviction.** The decoder's 152 MB of weights are mapped, but once paged in they stay resident. The worker now releases the decoder before the encoder works on a chunk longer than 20 s and opens it again after the encoder, so its pages are not resident during the encoder's peak. Chunks of 20 s or less keep the decoder: their encoder peak is small, and keeping it avoids an 80 ms reopen on the next utterance.
- **glibc mmap threshold.** The worker starts with `MALLOC_MMAP_THRESHOLD_` fixed at 1 MiB. glibc otherwise raises the threshold as large blocks are freed, so onnxruntime's activation buffers stay in the heap. With a fixed threshold, allocations over 1 MiB use `mmap` and go back to the OS on free. This is Linux-only; macOS ignores it.

The 20 s cutoff comes from measuring a decoder-resident chunk of real speech at 5 s intervals: at 20 s it peaked at 984 MiB without the mmap threshold, below the goal. Longer chunks evict the decoder.

## Method

- **Machine.** One Linux x86_64 machine with an AMD Ryzen 9 9900X (12 cores), 58 GB of RAM, an ext4 NVMe disk, and Node 24.24. Load average about 3.5 from other jobs. Every run used 4 intra-op threads, as the worker does.
- **Test set.** The Korean test split of [FLEURS](https://huggingface.co/datasets/google/fleurs) (`ko_kr`), first 100 rows of `test.tsv`, plus 4 long clips. Each long clip joins 8 of the last 32 rows with 1 s of silence between them, 89 to 120 s each. The short clips are at most 24 s. In total 1675 s of audio.
- **CER.** Character edit distance over the reference and the transcript after NFC, lower case, and removing everything that is not a letter or a digit. Digits against spelled-out numbers count as errors on every side alike.
- **Memory.** `VmHWM` of the worker process for peak RSS. `RssAnon` and `RssFile` sampled every 5 ms for the split. The model files sat on the ext4 disk. On tmpfs, mapped pages count as shared memory and the split is wrong.
- **Option table.** A bench runner that repeats the worker's decode loop with one knob changed, one run per option on all 104 clips. Its numbers are for ranking. The table above comes from the real engine.
- **Real engine.** `scripts/voice-stt-measure.mjs` drives `cohereNano` from `apps/server/dist` the way Maru Server does. The old side ran the worker from `main`, compiled to JavaScript. Running the old worker as `.ts` through Node's type stripping adds about 200 MiB, so do not compare a `.ts` run with a `.js` run.

## Every option

One run each on 104 clips. Peak RSS is `VmHWM`. Load is the time to create the three sessions. "Same text" counts clips whose transcript is byte-identical to the baseline.

| Option | Peak RSS | Peak anon | Load | RTF | CER | Long-clip CER | Same text |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Baseline (the old worker) | 1481 MiB | 1382 MiB | 1.21 s | 0.018 | 2.95% | 3.73% | 104 |
| Session: prepacking off | 1207 MiB | 1132 MiB | 1.01 s | 0.124 | 2.99% | 3.80% | 101 |
| Session: basic optimization level | 1509 MiB | 1413 MiB | 2.11 s | 0.020 | 3.00% | 3.80% | 102 |
| Session: memory arena and pattern on | 1632 MiB | 1558 MiB | 1.19 s | 0.017 | 2.95% | 3.73% | 104 |
| Session: 2 threads | 1477 MiB | 1397 MiB | 1.22 s | 0.025 | 2.95% | 3.73% | 104 |
| Session: load the graphs one by one | 1480 MiB | 1405 MiB | 1.19 s | 0.018 | 2.95% | 3.73% | 104 |
| glibc `MALLOC_ARENA_MAX=1` | 1482 MiB | 1408 MiB | 1.20 s | 0.018 | 2.95% | 3.73% | 104 |
| Chunk 20 s | 1374 MiB | 1301 MiB | 1.21 s | 0.018 | 3.07% | 4.14% | 100 |
| Chunk 15 s | 1346 MiB | 1265 MiB | 1.20 s | 0.018 | 3.13% | 4.14% | 93 |
| Decoder KV cap, 128 tokens per chunk | 1477 MiB | 1388 MiB | 1.20 s | 0.018 | 2.95% | 3.73% | 104 |
| ORT format, loaded from the path | 1503 MiB | 1438 MiB | 1.25 s | 0.018 | 2.97% | 3.80% | 103 |
| ORT format, bytes used directly for initializers | 1727 MiB | 1631 MiB | 0.91 s | 0.018 | 2.97% | 3.80% | 103 |
| ORT format, memory-mapped (`session.use_memory_mapped_ort_model`) | 1852 MiB | 1066 MiB | 1.72 s | 0.020 | 3.00% | 3.80% | 102 |
| External data, mapped | 1311 MiB | 951 MiB | 0.88 s | 0.018 | 2.95% | 3.73% | 104 |
| External data, mapped, chunk 20 s | 1192 MiB | 829 MiB | 0.87 s | 0.018 | 3.07% | 4.14% | 100 |
| External data, mapped, prepacked (shipped) | 1289 MiB | 426 MiB | 0.75 s | 0.018 | 2.95% | 3.73% | 104 |
| External data, mapped, prepacked, chunk 20 s | 1179 MiB | 304 MiB | 0.74 s | 0.018 | 3.07% | 4.14% | 100 |
| sherpa-onnx `bac966d`, its own int8 export, one process per clip | 2252 MiB | not split | 1.08 s | 0.026 | 18.15% | 67.91% | not comparable |

What each row shows:

- **Prepacking off** saves about 310 MiB, because the packed copy of the `MatMulNBits` weights is gone. Decoding gets 6.9 times slower and 3 transcripts change.
- **Optimization level, arena, threads, load order, and the glibc arena** do not lower the peak.
- **KV cap.** The decoder cache is 16 KiB per token (2 × 4 layers × 4 heads × 128 × 4 bytes). A 35-second chunk needs at most about 450 tokens, about 7 MiB. No clip reached 128 tokens, so the cap changed nothing.
- **ORT format** keeps a full copy of the model bytes and the initializers at load. Mapping the ORT file kept the anonymous memory low after load, but the peak RSS rose.
- **External data, mapped** keeps the weights out of the protobuf that onnxruntime parses at load, so they are not copied into anonymous memory (inferred from the anonymous memory after load, 542 MiB against 1114 MiB). The prepacked variant also saves the packed weights to the mapped file, so almost no weights stay in anonymous memory.
- **sherpa-onnx** at master `bac966d` (with k2-fsa/sherpa-onnx#4481, no release yet) decodes each file in one pass. A 100-second clip peaks at 2.25 GB and loops on repeated sentences, which gives the long-clip CER. On the 100 short clips alone its CER is 2.74% against 2.71% for Maru, and its peak is 1428 MiB. Its int8 export is 955 MB on disk against 722 MB. Using it would also need a native module and Maru's own chunking. No memory gain, so it was not pursued.

## Chunk length changes accuracy

Twelve long clips (1230 s), external data mapped:

| Chunk | Peak RSS | Long-clip CER |
| --- | --- | --- |
| 35 s | 1360 MiB | 6.47% |
| 30 s | 1305 MiB | 7.35% |
| 25 s | 1227 MiB | 6.61% |

CER does not move in one direction with chunk length, and every shorter chunk changed transcripts. A shorter chunk needs its own accuracy study on more long audio before it can ship.

## Not measured

- **macOS arm64.** The Mac was offline. It is not known whether onnxruntime maps the external weights on macOS (16 KiB pages, 4 KiB-aligned offsets in the saved files) or whether the prepacked copy loads there. If either fails, the worker falls back to loading the pinned graphs, which is the old behaviour and the old memory.
- **A minimal custom onnxruntime build**, or a native runner on the onnxruntime C API. Weights and activations make up the peak. Node and the runtime libraries together are about 74 MiB of file pages in the baseline, so a smaller runtime binary would save little.

## Reproduce the real-engine numbers

1. Download `data/ko_kr/test.tsv` and `data/ko_kr/audio/test.tar.gz` from the FLEURS dataset into one folder. Unpack the archive there so the clips are in `test/`.
2. Run `npm run build:deps` and then `npm run build -w apps/server`.
3. Run `node scripts/voice-stt-measure.mjs --data <data folder with voice/> --set <FLEURS folder> --clips 20 --long 2`.
4. To measure another worker, add `--worker <path to a compiled nano-worker.js>`.
