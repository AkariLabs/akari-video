import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export function whisperToolsDir(homeDir = os.homedir(), env = process.env) {
  return path.join(env.AKARI_HOME || path.join(homeDir, ".akari"), "tools");
}

export function whisperModelsDir(homeDir = os.homedir(), env = process.env) {
  return path.join(whisperToolsDir(homeDir, env), "models");
}

export function whisperBinOverride(env) {
  return ["AKARI_WHISPER_BIN", "WHISPER_CPP_BIN"].find(key => env[key]);
}

function isExecutable(candidate) {
  try {
    accessSync(candidate, constants.R_OK | constants.X_OK);
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

export function findWhisperBin({ env = process.env, homeDir = os.homedir(), repoRoot, cwd = process.cwd(),
  platform = process.platform, arch = process.arch, spawn = spawnSync,
  appBin = "/Applications/AKARI Video.app/Contents/Resources/media-bin/whisper-cli" }) {
  const name = platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
  const pathDirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const fromPath = command => pathDirs.map(directory => path.resolve(cwd, directory, command));
  const overrideCandidates = value => {
    if (!value) return [];
    if (path.basename(value) !== value) return [path.resolve(cwd, value)];
    if (platform === "win32" && !path.extname(value)) return fromPath(`${value}.exe`);
    return fromPath(value);
  };
  const linux = platform === "linux";
  const passesHelp = bin => spawn(bin, ["--help"], { cwd, env, stdio: "ignore", timeout: 5000 }).status === 0;
  const override = whisperBinOverride(env);
  if (linux && override) {
    const bin = overrideCandidates(env[override]).find(isExecutable);
    return bin && passesHelp(bin) ? bin : null;
  }
  const binCandidates = [
    ...overrideCandidates(env.AKARI_WHISPER_BIN),
    ...overrideCandidates(env.WHISPER_CPP_BIN),
    appBin,
    path.join(repoRoot, "packages", "media-bin", "vendor", `${platform}-${arch}`, name),
    path.join(whisperToolsDir(homeDir, env), "bin", name),
    ...fromPath(name),
    path.join(repoRoot, "whisper.cpp", "build", "bin", name),
    path.join(repoRoot, "..", "whisper.cpp", "build", "bin", name),
  ];
  const absolutePaths = new Set(binCandidates.filter(Boolean).map(candidate => path.resolve(cwd, candidate)));
  for (const bin of absolutePaths) {
    if (isExecutable(bin) && (!linux || passesHelp(bin))) return bin;
  }
  return null;
}

/** Ordered search locations shared by the CLI and shell. The override is a file. */
export function whisperModelLocations({ env, homeDir, repoRoot, bin }) {
  const modelsDir = whisperModelsDir(homeDir, env);
  // The desktop installer still writes to the default location.
  const legacyModelsDir = whisperModelsDir(homeDir, {});
  const userDirs = modelsDir === legacyModelsDir ? [modelsDir] : [modelsDir, legacyModelsDir];
  return [
    { path: env.WHISPER_CPP_MODEL, recursive: false },
    ...userDirs.map(path => ({ path, recursive: true })),
    { path: path.join(repoRoot, "models"), recursive: true },
    { path: path.join(repoRoot, "whisper.cpp", "models"), recursive: true },
    { path: path.join(homeDir, ".cache", "whisper.cpp"), recursive: true },
    { path: path.join(homeDir, "Library", "Caches", "whisper.cpp"), recursive: true },
    { path: path.resolve(path.dirname(bin), "..", "share", "whisper-cpp"), recursive: true },
    { path: "/opt/homebrew/share/whisper-cpp", recursive: true },
    { path: "/usr/local/share/whisper-cpp", recursive: true },
    { path: path.join(homeDir, "Library", "Application Support", "com.prakashjoshipax.VoiceInk", "WhisperModels"), recursive: true },
  ].filter(location => Boolean(location.path));
}

export function isWhisperModelFilename(candidate) {
  return /^ggml-.*\.bin$/i.test(path.basename(candidate));
}

export function isWhisperModelExcluded(candidate, lang = "auto") {
  return path.basename(candidate).startsWith("for-tests-") || (lang !== "en" && path.basename(candidate).includes(".en."));
}

function findModels(root) {
  if (!existsSync(root)) return [];
  try {
    return readdirSync(root, { recursive: true })
      .map(entry => path.join(root, String(entry)))
      .filter(isWhisperModelFilename);
  } catch {
    return [];
  }
}

export function whisperModelCandidates(options) {
  return whisperModelLocations(options).flatMap(location => location.recursive ? findModels(location.path) : [location.path]);
}
