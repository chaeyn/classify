export interface Pinned {
  readonly name: string;
  readonly url: string;
  readonly bytes: number;
  readonly digest: { readonly algorithm: "sha256" | "sha512"; readonly hex: string };
  readonly to: string;
  readonly license?: string;
  readonly unpack?: { readonly strip: number; readonly members?: readonly string[]; readonly zip?: true };
}

export const NANO_DIR = "cohere-nano";
export const RUNTIME_DIR = "runtime";
export const CANORA_DIR = "canora-korean";
export const GPU_TTS_DIR = "gpu-tts";
export const GPU_RUNTIME_DIR = "gpu-runtime";
const NANO_FILES = ["preprocessor.onnx", "encoder.int8.onnx", "decoder.int8.onnx", "vocab.txt"] as const;

const NANO = "https://huggingface.co/AugmentedHearing/cohere-transcribe-2.0-nano-onnx/resolve/c0ae7fc1dd08f12e7bc4a381a08b271e0e9a7632";
const CANORA = "https://huggingface.co/empiriolabsai/canora-korean/resolve/ad11531a683672b83385582ac4321a30ebb4d182";

const sha256 = (hex: string) => ({ algorithm: "sha256", hex }) as const;
const sha512 = (hex: string) => ({ algorithm: "sha512", hex }) as const;

const nano = (name: (typeof NANO_FILES)[number], bytes: number, hex: string): Pinned => ({
  name,
  url: `${NANO}/${name}`,
  bytes,
  digest: sha256(hex),
  to: `${NANO_DIR}/${name}`,
});

const canora = (name: string, bytes: number, hex: string, to = name): Pinned => ({
  name,
  url: `${CANORA}/${name}`,
  bytes,
  digest: sha256(hex),
  to: `${CANORA_DIR}/${to}`,
});

const COMMON: readonly Pinned[] = [
  nano("preprocessor.onnx", 1_190_501, "af35125d4b94b6425f222d1d85c11fe839b66c709770177ad1c174ce347d548d"),
  nano("encoder.int8.onnx", 569_336_058, "b06b9cb352dad7695657fd8e37c3d11f4a156e87297aaf41b208bbe8d72b6b98"),
  nano("decoder.int8.onnx", 152_210_239, "ded4bc9fe0c527307fd2a14413a23a423ce09e5fc6e987dff6209898acca3ce6"),
  nano("vocab.txt", 207_432, "21ab6cd6f8e45f78021764f2e904e66434ff3a82508463a7f0a218eada320899"),
  {
    name: "onnxruntime-common",
    url: "https://registry.npmjs.org/onnxruntime-common/-/onnxruntime-common-1.31.1.tgz",
    bytes: 72_322,
    digest: sha512("17e9e760d890b66349f7957a47f8ac049aa2569740342aec30483539a17e0646e5dc602dcd62d1ecd835ecb77442d62d609ca8b4e1cf2733909f563a3cb663a6"),
    to: `${RUNTIME_DIR}/node_modules/onnxruntime-common`,
    unpack: { strip: 1 },
  },
  canora("onnx/model_quantized.onnx", 114_660_748, "720d1f79f733193e75262e3e97d716876a9ce1afe9714db4d7116cfe6606430e", "model_quantized.onnx"),
  canora("voices/seoyeon.bin", 522_240, "205bf19f91671760f651799c30e182fe35bff505465a31de884f823833c0cce1"),
  canora("voices/minjun.bin", 522_240, "7f446e38c4df967ed283dfad7aa6cfac8334f49304027a0f55e6ad091e22b334"),
];

const ORT_NODE = {
  name: "onnxruntime-node",
  url: "https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-1.31.1.tgz",
  bytes: 115_391_311,
  digest: sha512("8a39d28216c31d559a4369c33e655c70f9421c8f241f5331d5a2786bfab344fd7a6c1715b3813712a6502990a48569dba8dd6db905b16a08a616d0e96cf61843"),
  to: `${RUNTIME_DIR}/node_modules/onnxruntime-node`,
} as const;

const ortNode = (platform: string): Pinned => ({
  ...ORT_NODE,
  unpack: { strip: 1, members: ["package/package.json", "package/dist", `package/bin/napi-v6/${platform}`] },
});

const PLATFORMS: Readonly<Record<string, readonly Pinned[]>> = {
  "linux-x64": [...COMMON, ortNode("linux/x64")],
  "darwin-arm64": [...COMMON, ortNode("darwin/arm64")],
};

export function pinnedFor(platform: NodeJS.Platform, arch: string): readonly Pinned[] | null {
  return PLATFORMS[`${platform}-${arch}`] ?? null;
}

const MELOTTS_KOREAN = "https://huggingface.co/myshell-ai/MeloTTS-Korean/resolve/0207e5adfc90129a51b6b03d89be6d84360ed323";
const MELOTTS_ENGLISH = "https://huggingface.co/myshell-ai/MeloTTS-English/resolve/bb4fb7346d566d277ba8c8c7dbfdf6786139b8ef";
const MELOTTS_REPO = "https://github.com/myshell-ai/MeloTTS/archive/209145371cff8fc3bd60d7be902ea69cbdb7965a.tar.gz";
const UV_RELEASE = "https://github.com/astral-sh/uv/releases/download/0.13.14/uv-x86_64-unknown-linux-gnu.tar.gz";
const NLTK_DATA = "https://raw.githubusercontent.com/nltk/nltk_data/550b6625bcef1f2abff2ff770a5a0d272c9c6b2a/packages";

const GPU_FILES: readonly Pinned[] = [
  {
    name: "korean/config.json",
    url: `${MELOTTS_KOREAN}/config.json`,
    bytes: 3_405,
    digest: sha256("74543376976dfadde45ba34336fa79c7e95509f43a7c2e701b22c0f71fd7695c"),
    to: `${GPU_TTS_DIR}/korean/config.json`,
    license: "MIT",
  },
  {
    name: "korean/checkpoint.pth",
    url: `${MELOTTS_KOREAN}/checkpoint.pth`,
    bytes: 207_860_748,
    digest: sha256("48e3ff3fd0b5348e095f0468e60ae727507564100f58142ef3a922ead6e0a4d0"),
    to: `${GPU_TTS_DIR}/korean/checkpoint.pth`,
    license: "MIT",
  },
  {
    name: "english/config.json",
    url: `${MELOTTS_ENGLISH}/config.json`,
    bytes: 3_488,
    digest: sha256("039116c927c70eaa4458d315ea83aaaa99e1fca1c621b50c8ca56b4a5700eb77"),
    to: `${GPU_TTS_DIR}/english/config.json`,
    license: "MIT",
  },
  {
    name: "english/checkpoint.pth",
    url: `${MELOTTS_ENGLISH}/checkpoint.pth`,
    bytes: 207_860_748,
    digest: sha256("acd278040eaf9536908e2b965273df5a731c44d8f0da66cc5fed7972772ed23c"),
    to: `${GPU_TTS_DIR}/english/checkpoint.pth`,
    license: "MIT",
  },
  {
    name: "MeloTTS.tar.gz",
    url: MELOTTS_REPO,
    bytes: 5_873_911,
    digest: sha256("ceb9a1a636522fee6489c8496ef5b6b9b3b8c1e8441f402eea00d8a17fbe52b8"),
    to: `${GPU_RUNTIME_DIR}/melo-src`,
    license: "MIT",
    unpack: { strip: 1 },
  },
  {
    name: "uv.tar.gz",
    url: UV_RELEASE,
    bytes: 17_687_260,
    digest: sha256("7102a7a85acbd33cd847451ead0b1e955ce28029e17ddb6bcc2bbc35f8fa2595"),
    to: `${GPU_RUNTIME_DIR}/uv`,
    license: "MIT OR Apache-2.0",
    unpack: { strip: 1, members: ["uv-x86_64-unknown-linux-gnu/uv"] },
  },
  {
    name: "cmudict.zip",
    url: `${NLTK_DATA}/corpora/cmudict.zip`,
    bytes: 896_069,
    digest: sha256("d07cca47fd72ad32ea9d8ad1219f85301eeaf4568f8b6b73747506a71fb5afd6"),
    to: `${GPU_RUNTIME_DIR}/nltk_data/corpora/cmudict.zip`,
  },
  {
    name: "averaged_perceptron_tagger.zip",
    url: `${NLTK_DATA}/taggers/averaged_perceptron_tagger.zip`,
    bytes: 2_526_731,
    digest: sha256("e1f13cf2532daadfd6f3bc481a49859f0b8ea6432ccdcd83e6a49a5f19008de9"),
    to: `${GPU_RUNTIME_DIR}/nltk_data/taggers/averaged_perceptron_tagger.zip`,
  },
  {
    name: "averaged_perceptron_tagger_eng.zip",
    url: `${NLTK_DATA}/taggers/averaged_perceptron_tagger_eng.zip`,
    bytes: 1_539_115,
    digest: sha256("6025f530624335c67d6547d44757b357b4e79bae030a0383e9887a92c1718f0b"),
    to: `${GPU_RUNTIME_DIR}/nltk_data/taggers`,
    unpack: { strip: 0, zip: true },
  },
];

export function gpuPinnedFor(platform: NodeJS.Platform, arch: string): readonly Pinned[] | null {
  return platform === "linux" && arch === "x64" ? GPU_FILES : null;
}
