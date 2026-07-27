const { cp, mkdir, readFile, rm, writeFile } = require("node:fs/promises");
const { createRequire } = require("node:module");
const { dirname, join, resolve } = require("node:path");

const packageRequire = createRequire(join(__dirname, "..", "package.json"));
const buildRoot = resolve(__dirname, "..", "build", "bundled-codex");

const targets = {
  "darwin-arm64": ["@openai/codex-darwin-arm64", "aarch64-apple-darwin"],
  "darwin-x64": ["@openai/codex-darwin-x64", "x86_64-apple-darwin"],
  "linux-arm64": ["@openai/codex-linux-arm64", "aarch64-unknown-linux-musl"],
  "linux-x64": ["@openai/codex-linux-x64", "x86_64-unknown-linux-musl"],
  "win32-arm64": ["@openai/codex-win32-arm64", "aarch64-pc-windows-msvc"],
  "win32-x64": ["@openai/codex-win32-x64", "x86_64-pc-windows-msvc"]
};

const electronBuilderArchitectures = {
  0: "ia32",
  1: "x64",
  2: "armv7l",
  3: "arm64",
  4: "universal"
};

function buildTarget(context = {}) {
  const platform = context.electronPlatformName || process.env.PCT_CODEX_PLATFORM || process.platform;
  const contextArch = typeof context.arch === "number"
    ? electronBuilderArchitectures[context.arch]
    : context.arch;
  const arch = contextArch || process.env.PCT_CODEX_ARCH || process.arch;
  return { platform, arch };
}

async function stageBundledCodex(context = {}) {
  const { platform, arch } = buildTarget(context);
  const target = targets[`${platform}-${arch}`];
  if (!target) {
    throw new Error(`Bundled Codex does not support ${platform}-${arch}`);
  }

  const [packageName, targetTriple] = target;
  let packageJsonPath;
  try {
    packageJsonPath = packageRequire.resolve(`${packageName}/package.json`);
  } catch {
    throw new Error(
      `Missing ${packageName}. Reinstall desktop dependencies on the target platform before packaging.`
    );
  }

  const packageRoot = dirname(packageJsonPath);
  const source = join(packageRoot, "vendor", targetTriple);
  const destination = join(buildRoot, targetTriple);
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));

  await rm(buildRoot, { recursive: true, force: true });
  await mkdir(buildRoot, { recursive: true });
  await cp(source, destination, { recursive: true, force: true });
  await writeFile(
    join(buildRoot, "BUNDLED_CODEX.txt"),
    [
      `package=${packageName}`,
      `version=${packageJson.version || "unknown"}`,
      `license=${packageJson.license || "unknown"}`,
      "source=https://github.com/openai/codex",
      ""
    ].join("\n"),
    "utf8"
  );

  process.stdout.write(`Staged ${packageName}@${packageJson.version} for ${targetTriple}\n`);
}

module.exports = stageBundledCodex;

if (require.main === module) {
  stageBundledCodex().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
