import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const documents = [
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "public/notices.txt",
  "CHANGELOG.md",
  "docs/release/blog-distribution-guide.md",
];

export async function verifyReleaseFiles(directory) {
  const read = (path) => readFile(join(directory, path), "utf8");
  const { version } = JSON.parse(await read("package.json"));
  const tauri = JSON.parse(await read("src-tauri/tauri.conf.json"));
  const cargo = await read("src-tauri/Cargo.toml");
  const section = cargo.split(/(?=^\[)/m).find((part) => /^\[package\]\s*(?:#.*)?$/m.test(part));
  const nativeVersion = section?.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  if (
    typeof version !== "string" ||
    !version.trim() ||
    version !== tauri.version ||
    version !== nativeVersion
  ) {
    throw new Error(
      `버전 불일치 (package.json ${version}, Cargo.toml ${nativeVersion}, tauri.conf.json ${tauri.version})`,
    );
  }
  const content = new Map();
  for (const path of documents) {
    const bytes = await readFile(join(directory, path));
    if (!bytes.toString("utf8").trim()) throw new Error(`빈 배포 문서: ${path}`);
    content.set(path, bytes);
  }
  if (!content.get("THIRD_PARTY_NOTICES.md").equals(content.get("public/notices.txt"))) {
    throw new Error("오프라인 고지 파일이 원본과 다릅니다.");
  }
  return version;
}

export function checkBinary(bytes) {
  // Search single-byte and both UTF-16LE alignments without printing the matched account or URL.
  const extra = (process.env.RELEASE_CHECK_FORBIDDEN ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => entry.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = [`c:[\\\\/]+users[\\\\/]`, `d:[\\\\/]+local-build`, ...extra].join("|");
  const localPath = new RegExp(pattern, "i");
  for (const text of [
    bytes.toString("latin1"),
    bytes.toString("utf16le"),
    bytes.subarray(1).toString("utf16le"),
  ]) {
    if (localPath.test(text))
      throw new Error("실행 파일에서 개발 환경 경로 또는 비공개 호스트가 발견되었습니다.");
  }
}

export async function installerBlock(path, version) {
  const bytes = await readFile(path);
  if (!bytes.length) throw new Error("빈 설치 파일입니다.");
  let signature = "확인하지 않음 (Windows 전용)";
  if (process.platform === "win32") {
    const command =
      "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $ErrorActionPreference='Stop'; $sig=Get-AuthenticodeSignature -LiteralPath $env:ARCHIMAKER_VERIFY_INSTALLER; @{status=$sig.Status.ToString(); publisher=$sig.SignerCertificate.Subject} | ConvertTo-Json -Compress";
    const { PSModulePath: _psModulePath, ...childEnv } = process.env;
    const result = JSON.parse(
      execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], {
        windowsHide: true,
        encoding: "utf8",
        env: { ...childEnv, ARCHIMAKER_VERIFY_INSTALLER: resolve(path) },
      }),
    );
    signature = result.publisher ? `${result.status} (${result.publisher})` : result.status;
  }
  return [
    `ArchiMaker ${version} 다운로드 검증 정보`,
    `- 설치 파일: ${basename(path)}`,
    `- 크기: ${bytes.length}바이트`,
    `- SHA-256: ${createHash("sha256").update(bytes).digest("hex").toUpperCase()}`,
    `- Authenticode 서명: ${signature}`,
  ].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({
      options: { binary: { type: "string" }, installer: { type: "string" } },
    });
    const version = await verifyReleaseFiles(root);
    if (values.binary !== undefined) {
      const bytes = await readFile(values.binary);
      if (!bytes.length) throw new Error("빈 실행 파일입니다.");
      checkBinary(bytes);
      console.log("실행 파일의 개발 경로 검사 통과");
    }
    console.log(`ArchiMaker ${version} 버전 및 배포 문서 검사 통과`);
    if (values.installer !== undefined)
      console.log(await installerBlock(values.installer, version));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
