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
const DUPLEX_DIR = "duplex";
export const DUPLEX_RUNTIME_DIR = "duplex-runtime";
export const DUPLEX_SOURCE_DIR = `${DUPLEX_DIR}/src`;
export const DUPLEX_WEIGHTS_DIR = `${DUPLEX_DIR}/weights`;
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

const HARU_COMMIT = "91b2450779f1afdf1a877d7e3ff08c519ab50995";
const HARU_REPO = `https://raw.githubusercontent.com/higurashi-ai/haru/${HARU_COMMIT}`;
const HARU_WEIGHTS_REVISION = "8d6e83bcd3701a76fc27a764965665da1df7da78";
const HARU_WEIGHTS = `https://huggingface.co/higurashi-ai/Haru-4B/resolve/${HARU_WEIGHTS_REVISION}`;

function haruSource(path: string, bytes: number, hex: string, to = `${DUPLEX_SOURCE_DIR}/haru/${path}`): Pinned {
  return {
    name: path,
    url: `${HARU_REPO}/haru/haru/${path}`,
    bytes,
    digest: sha256(hex),
    to,
    license: "Apache-2.0",
  };
}

function haruWeight(name: string, bytes: number, hex: string): Pinned {
  return {
    name,
    url: `${HARU_WEIGHTS}/${name}`,
    bytes,
    digest: sha256(hex),
    to: `${DUPLEX_WEIGHTS_DIR}/${name}`,
    license: "Apache-2.0",
  };
}

const DUPLEX_FILES: readonly Pinned[] = [
  haruSource("__init__.py", 323, "8252ec0b5c16faa7e05c6cbbcba2dfca5913738e4847a6a1793911a3cbe125cd"),
  haruSource("audio.py", 3_177, "cde6acd2be2b24dfdc32ef80d707f2bcd6699312d6d5215ec9639c7aa29aa76b"),
  haruSource("config.py", 3_155, "7c9988bf4564751d5fdac5dae7e2c9b814a143ea4f843fb03da83a1bd0bc2354"),
  haruSource("prompt.py", 5_605, "574c072e435fc846b1d00665130c8b1ec29a0ed134e4f925878b6dad53f519f3"),
  haruSource("sampling.py", 4_269, "655063aff189f3d1f48b53656cffabc5334077fcfb8c8a155fb2aacbb30313d7"),
  haruSource("session.py", 7_380, "18a6239e43c11de6af00c0634ecbee92e748765a185e91e65d8e51ece5f2c0c4"),
  haruSource("models/__init__.py", 337, "cb73662f85893e93c47742c1a02f37a88db24ebc0171c6270db78a98995fe2e8"),
  haruSource("models/haru.py", 5_897, "2f80eefebdabfa79c52484fe294bb459b8d830179fab5328984a1aba6733d5b9"),
  haruSource("models/loaders.py", 4_752, "3b465c3c105982d475bb533d12e5092c4ef4b814b45ea13086ce124e56851e52"),
  haruSource("models/meanflow_head.py", 5_177, "21d5075055d269f38611bf9063125ff63c0fc58500253b94059d9fcce1c7c236"),
  haruSource("models/router.py", 1_340, "85faff490f0aded8b21f2f0b59be3f69a4487097e29457c0544de7ab858f52b1"),
  haruSource("models/vibevoice_codec.py", 11_228, "51a4fcb6ac8850d8b2801949dad10df7ff4fce5c5dc3267da6bd583c21e834f5"),
  {
    name: "LICENSE",
    url: `${HARU_REPO}/LICENSE`,
    bytes: 11_357,
    digest: sha256("c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4"),
    to: `${DUPLEX_DIR}/LICENSE`,
    license: "Apache-2.0",
  },
  {
    name: "THIRD_PARTY_NOTICES.md",
    url: `${HARU_REPO}/THIRD_PARTY_NOTICES.md`,
    bytes: 9_124,
    digest: sha256("b70c6044817fe04b6205cbf7e84ebd82fa3ae6027845f7ee104c02293385d106"),
    to: `${DUPLEX_DIR}/THIRD_PARTY_NOTICES.md`,
    license: "Apache-2.0",
  },
  haruWeight("config.json", 2_735, "ff29b2dab25780d33fe1ea8efc3d1364d31e7bef95b0b08514b935305ba2f427"),
  haruWeight("tokenizer.json", 19_989_325, "06b9509352d2af50381ab2247e083b80d32d5c0aba91c272ca9ff729b6a0e523"),
  haruWeight("model.safetensors", 10_540_113_510, "ad2c3534ef6bd88525e22e5da3ac4fb739368406bf3b1c852cbafbade647c0fa"),
  {
    name: "uv.tar.gz",
    url: UV_RELEASE,
    bytes: 17_687_260,
    digest: sha256("7102a7a85acbd33cd847451ead0b1e955ce28029e17ddb6bcc2bbc35f8fa2595"),
    to: `${DUPLEX_RUNTIME_DIR}/uv`,
    license: "MIT OR Apache-2.0",
    unpack: { strip: 1, members: ["uv-x86_64-unknown-linux-gnu/uv"] },
  },
];

export function duplexPinnedFor(platform: NodeJS.Platform, arch: string): readonly Pinned[] | null {
  return platform === "linux" && arch === "x64" ? DUPLEX_FILES : null;
}
