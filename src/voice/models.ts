export type VoiceModelId = "parakeet" | "tinyasr";

export interface ModelFile {
  path: string;
  url: string;
  size: number;
  sha256: string;
  /** The file is a .gz: this is what is kept of it. */
  unpacked?: { path: string; size: number };
}

export interface VoiceModel {
  id: VoiceModelId;
  revision: string;
  entry: string;
  helper: string;
  files: ModelFile[];
}

const PARAKEET_REVISION = "5c4bcfaca501587beaedfd23b72a678bf7194de1";
const TINYASR_REVISION = "7a22af6ecb5b28aab96afb92be6b528b079a4d7d";

/** [path, size, sha256]; the folder keeps the name FluidAudio asks for. */
const PARAKEET_FILES: [string, number, string][] = [
  ["parakeet-tdt-0.6b-v3/Decoder.mlmodelc/analytics/coremldata.bin", 243, "ef437b47e4de9fe7cc94a1cd69e4ed64f2c180c9fd8e74d29c29a9fe6ba62f07"],
  ["parakeet-tdt-0.6b-v3/Decoder.mlmodelc/coremldata.bin", 755, "15e9fc0ce358739a0f59896745752e6090673653514e633f5b52454336f696ce"],
  ["parakeet-tdt-0.6b-v3/Decoder.mlmodelc/metadata.json", 3674, "7763bbd58503fb4de12e9459bfdb0545336e7c39de019deefc522f8db534ecab"],
  ["parakeet-tdt-0.6b-v3/Decoder.mlmodelc/model.mil", 13381, "71bf0c63a5e5c64391781c36fc7dd59534436a24abff6d1e7ae437d4c03f9c03"],
  ["parakeet-tdt-0.6b-v3/Decoder.mlmodelc/weights/weight.bin", 23604992, "f33c43cc8480c7753c49d7450d55cedf7145b2c88f2e8f7ba2fbdc7a3d022519"],
  ["parakeet-tdt-0.6b-v3/Encoder.mlmodelc/analytics/coremldata.bin", 243, "31e8cef7e3e81c5f6764dcd08bade923c938631132d3cf5556a9ced87d3493ad"],
  ["parakeet-tdt-0.6b-v3/Encoder.mlmodelc/coremldata.bin", 733, "13f6d695f78f812b65d8f518062c394e3631f5b170aa2a16a35a5f5ad41e2378"],
  ["parakeet-tdt-0.6b-v3/Encoder.mlmodelc/metadata.json", 3327, "c78faede993e31c8da5f33cba3c56a9db13a4aebbfc6d7613216cc20bdf7c3cc"],
  ["parakeet-tdt-0.6b-v3/Encoder.mlmodelc/model.mil", 806658, "eb39ed53106bc3b1940bc103a7efc2a49965098b8e7275afa7c29eceee9de822"],
  ["parakeet-tdt-0.6b-v3/Encoder.mlmodelc/weights/weight.bin", 594214208, "7684cfd285a6fbba6f6575f1875e4c003f1ad59f6cf6e3721027718646da7066"],
  ["parakeet-tdt-0.6b-v3/JointDecisionv3.mlmodelc/analytics/coremldata.bin", 243, "bf52a20dc5f328ab0536cf9f9feb41ee263ed92fbd99c5a4346214243c862bed"],
  ["parakeet-tdt-0.6b-v3/JointDecisionv3.mlmodelc/coremldata.bin", 791, "e64611305eb22b5f6d41ab8dc7702e53c9fa45a5471ffbcf1b4cca43f37922b3"],
  ["parakeet-tdt-0.6b-v3/JointDecisionv3.mlmodelc/metadata.json", 3822, "be676f1210bda170d17346951080f7d23dba51b69a3418e255fe3ef945a66926"],
  ["parakeet-tdt-0.6b-v3/JointDecisionv3.mlmodelc/model.mil", 11192, "044e49edd76ba6e73f5d137111c65db53e0339411ecdc1b6e5ca538c441af808"],
  ["parakeet-tdt-0.6b-v3/JointDecisionv3.mlmodelc/weights/weight.bin", 12642764, "6ef632e2acf3e579e720955fa71e7fad311b0be28000fd305e03acfa07865224"],
  ["parakeet-tdt-0.6b-v3/Preprocessor.mlmodelc/analytics/coremldata.bin", 243, "c9beeb989c8d66f8be11df59bc6df277ec76cee404f6865b46243835ef562f6d"],
  ["parakeet-tdt-0.6b-v3/Preprocessor.mlmodelc/coremldata.bin", 486, "dbde3f2300842c1fd51ef3ff948a0bcffe65ffd2dca10707f2509f32c1d65b1d"],
  ["parakeet-tdt-0.6b-v3/Preprocessor.mlmodelc/metadata.json", 2841, "2a98699e22d279dd37fa1d238aeb1c6db1df0d6fad687775324157689d8f3acf"],
  ["parakeet-tdt-0.6b-v3/Preprocessor.mlmodelc/model.mil", 28181, "4b8518a956450fec57f06c2a21bdffc26973f7f1fa6842fb38fe917f896b6b93"],
  ["parakeet-tdt-0.6b-v3/Preprocessor.mlmodelc/weights/weight.bin", 491072, "129b76e3aeafa8afa3ea76d995b964b145fe83700d579f6ff42c4c38fa0968ea"],
  ["parakeet-tdt-0.6b-v3/config.json", 361, "85a3238c9845a2bb33c3a071255c572d882ef3b44a7d3a241bb2f3645878e6ec"],
  ["parakeet-tdt-0.6b-v3/parakeet_vocab.json", 151122, "7ec60e05f1b24480736ec0eed40900f4626bce1fa9a60fd700ec7e2a59198735"],
];

/** [path, size of the .gz, its sha256, size unpacked] */
const TINYASR_FILES: [string, number, string, number][] = [
  ["en-ru-uk.tzf", 33400935, "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53", 38257705],
  ["silero_vad.onnx", 1936861, "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13", 2204103],
];

export const VOICE_MODELS: Record<VoiceModelId, VoiceModel> = {
  parakeet: {
    id: "parakeet",
    revision: PARAKEET_REVISION,
    entry: "parakeet-tdt-0.6b-v3",
    helper: "consilium-parakeet",
    files: PARAKEET_FILES.map(([path, size, sha256]) => ({ path, size, sha256, url: `https://huggingface.co/ihnatov-yuri/parakeet-tdt-0.6b-v3-uk/resolve/${PARAKEET_REVISION}/coreml/int8/${path}` })),
  },
  tinyasr: {
    id: "tinyasr",
    revision: TINYASR_REVISION,
    entry: ".",
    helper: "consilium-tinyasr",
    files: TINYASR_FILES.map(([path, size, sha256, unpacked]) => ({ path: `${path}.gz`, size, sha256, unpacked: { path, size: unpacked }, url: `https://huggingface.co/TelegramMessenger/TinyASR/resolve/${TINYASR_REVISION}/models/${path}.gz` })),
  },
};

/** What a model leaves in its folder. */
export const keptFiles = (model: VoiceModel): { path: string; size: number }[] => model.files.map((f) => f.unpacked ?? f);

export const modelSize = (model: VoiceModel): number => model.files.reduce((sum, f) => sum + f.size, 0);

export type Unavailable = "macos" | "chip";

export function unavailable(id: VoiceModelId, mac: { version: string; arch: string }): Unavailable | null {
  if (mac.arch !== "arm64") return "chip";
  return id === "parakeet" && Number.parseInt(mac.version, 10) < 14 ? "macos" : null;
}
