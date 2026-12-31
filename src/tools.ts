import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { constants, cp, mkdir, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { goRelay, publicGoProxy } from "./go-relay.js";

// What the tools that the user installed need, so that they also work in a sandbox that can write nothing
// in the home folder: a way to read the tools themselves, and a place of the run's own for what they download.

/** Where tools and their version managers live in a home folder. Folders on the PATH come on top. */
const knownFolders = [
  ...[".cargo", ".rustup", "go", ".goenv", "flutter"],
  ...[".nvm", ".fnm", ".volta", ".nodenv", ".bun", ".deno", ".yarn", ".cache/node/corepack", "Library/pnpm", "Library/Caches/node/corepack"],
  ...[".pyenv", ".local/share/uv", ".local/share/virtualenvs", ".local/share/pipx", ".local/pipx", ".cache/pypoetry", "Library/Caches/pypoetry"],
  ...[".rbenv", ".rvm", ".gem"],
  ...[".sdkman", ".jenv", ".jdks", ".m2", ".gradle", ".konan", "Library/Java", "Library/Android/sdk", "Android/Sdk"],
  ...[".asdf", ".local/share/mise", ".config/mise", ".local/share/aquaproj-aqua", ".tool-versions", ".nix-profile"],
  ...[".dotnet", ".nuget/packages", ".pub-cache", ".swiftpm", ".ghcup", ".cabal", ".stack", ".opam", ".elan", ".juliaup", ".mix", ".hex"],
  ...[".cache/ms-playwright", "Library/Caches/ms-playwright", ".cache/Cypress", "Library/Caches/Cypress", ".cache/puppeteer"],
];

/** Variables that say where a tool is, or a certificate that it needs for the network. */
const knownVariables = [
  ...["CARGO_HOME", "RUSTUP_HOME", "GOROOT", "GOPATH", "GOMODCACHE", "NVM_DIR", "PNPM_HOME", "PYENV_ROOT", "RBENV_ROOT", "ASDF_DATA_DIR", "MISE_DATA_DIR"],
  ...["JAVA_HOME", "ANDROID_HOME", "ANDROID_SDK_ROOT", "GRADLE_USER_HOME", "FLUTTER_ROOT", "DOTNET_ROOT", "PLAYWRIGHT_BROWSERS_PATH"],
  ...["SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "CARGO_HTTP_CAINFO", "PIP_CERT", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE", "GIT_SSL_CAINFO"],
];

/** Logins and keys that tools keep beside themselves. */
export const toolSecrets = () => [
  "~/.cargo/credentials",
  "~/.cargo/credentials.toml",
  "~/.m2/settings.xml",
  "~/.m2/settings-security.xml",
  "~/.gradle/gradle.properties",
  "~/.gem/credentials",
  "~/.local/share/uv/credentials",
  "~/.hex/hex.config",
  ...(process.env.CARGO_HOME ? ["credentials", "credentials.toml"].map((file) => join(process.env.CARGO_HOME!, file)) : []),
  ...(process.env.GRADLE_USER_HOME ? [join(process.env.GRADLE_USER_HOME, "gradle.properties")] : []),
];

const fromHome = (path: string) => resolve(homedir(), path.replace(/^~(?=\/|$)/, "."));
const isIn = (path: string, folder: string) => !relative(folder, path).startsWith("..") && !isAbsolute(relative(folder, path));

/**
 * The folders in the user's home folder that commands may read, so that the tools in them can start.
 * @param more What the user allows on top.
 * @param closed What stays closed. Opening a folder in one of these, or the folder itself, would open it again.
 */
export async function toolFolders(more: readonly string[], closed: readonly string[]): Promise<string[]> {
  const home = homedir();
  const secrets = closed.map(fromHome);
  const isClosed = (path: string) => secrets.some((secret) => isIn(path, secret));
  const onPath = (process.env.PATH ?? "").split(delimiter).filter((folder) => isAbsolute(folder) && folder !== home && isIn(folder, home));
  const named = knownVariables.flatMap((name) => (process.env[name] ?? "").split(delimiter)).filter((path) => isAbsolute(path) && path !== home && isIn(path, home));
  const folders = [
    ...knownFolders.map(fromHome),
    ...named,
    ...onPath.map((folder) => {
      // A tool's own files are beside its bin folder. Only not when that is a folder the user keeps other things in.
      const parent = dirname(folder);
      const isShared = parent === home || (dirname(parent) === home && !/^\.(?!local$|config$|cache$)/.test(basename(parent)));
      return /^(s?bin|shims)$/.test(basename(folder)) && !isShared && !isClosed(parent) ? parent : folder;
    }),
    ...more.map(fromHome),
  ].filter((folder) => existsSync(folder) && !isClosed(folder));
  // The sandbox looks at where a link leads.
  const real = await Promise.all(folders.map((folder) => realpath(folder)));
  const realSecrets = await Promise.all(secrets.map((secret) => realpath(secret).catch(() => secret)));
  return [...new Set([...folders, ...real.filter((folder) => !realSecrets.some((secret) => isIn(folder, secret)))])];
}

const mavenSettings = () => fromHome(".m2/settings.xml");

/** Points tools at caches in the run's own folder. What the user has downloaded before is used from where it is. */
export async function toolEnv(cache: string): Promise<Record<string, string>> {
  const maven = [process.env.MAVEN_ARGS, ...(existsSync(mavenSettings()) ? [`-s ${join(cache, "maven-settings.xml")}`] : []), `-Dmaven.repo.local=${join(cache, "maven")}`, `-Dmaven.repo.local.tail=${fromHome(".m2/repository")}`, "-Dmaven.repo.local.tail.ignoreAvailability=true"];
  const gradle = process.env.GRADLE_USER_HOME ?? fromHome(".gradle");
  return {
    ...(await goEnv(cache)),
    CARGO_HOME: join(cache, "cargo"),
    npm_config_cache: join(cache, "npm"),
    YARN_CACHE_FOLDER: join(cache, "yarn"),
    YARN_GLOBAL_FOLDER: join(cache, "yarn-global"),
    // Older versions of pnpm keep their store in the first, and pnpm 11 has a setting. All of them also put other versions of themselves there.
    PNPM_HOME: join(cache, "pnpm"),
    pnpm_config_store_dir: join(cache, "pnpm", "store"),
    PIP_CACHE_DIR: join(cache, "pip"),
    UV_CACHE_DIR: join(cache, "uv"),
    SCCACHE_DIR: join(cache, "sccache"),
    BUNDLE_USER_CACHE: join(cache, "bundle"),
    COMPOSER_CACHE_DIR: join(cache, "composer"),
    // Maven would take a space for the end of the setting.
    ...(!/\s/.test(cache + homedir()) && { MAVEN_ARGS: maven.filter(Boolean).join(" ") }),
    GRADLE_USER_HOME: join(cache, "gradle"),
    ...(existsSync(join(gradle, "caches", "modules-2")) && { GRADLE_RO_DEP_CACHE: join(gradle, "caches") }),
  };
}

async function goEnv(cache: string): Promise<Record<string, string>> {
  const names = ["GOMODCACHE", "GOPROXY", "GOFLAGS", "GONOPROXY"] as const;
  // Not in the project, where Go could want to download another version of itself first.
  const found = await promisify(execFile)("go", ["env", "-json", ...names], { cwd: homedir() }).then(({ stdout }) => JSON.parse(stdout) as Record<(typeof names)[number], string>, () => undefined);
  if (!found) return { GOCACHE: join(cache, "go") };
  const downloads = pathToFileURL(join(found.GOMODCACHE, "cache", "download")).href;
  const usesRelay = process.platform === "darwin" && !found.GONOPROXY && found.GOPROXY.split(/[,|]/).includes(publicGoProxy);
  const proxy = usesRelay ? found.GOPROXY.replace(publicGoProxy, await goRelay()) : found.GOPROXY;
  return {
    GOCACHE: join(cache, "go"),
    GOPATH: join(cache, "go-path"),
    GOMODCACHE: join(cache, "go-path", "pkg", "mod"),
    // Go makes its downloads read-only, and then the run's folder could not be deleted.
    GOFLAGS: `${found.GOFLAGS} -modcacherw`.trim(),
    // Private modules can only come from what is there already, and nobody else should be asked for their names.
    ...(found.GONOPROXY ? { GOPROXY: `${downloads},off`, GONOPROXY: "none" } : { GOPROXY: `${downloads},${proxy}` }),
  };
}

/**
 * Lets Cargo, Go, and Gradle use what the user has downloaded or installed before, where they have no setting for it. Only for a time
 * when no agent works: they may write here, so what they left is removed first and never followed.
 */
export async function fillCaches(cache: string): Promise<void> {
  const cargo = { from: process.env.CARGO_HOME ?? fromHome(".cargo"), to: join(cache, "cargo") };
  const gradle = { from: process.env.GRADLE_USER_HOME ?? fromHome(".gradle"), to: join(cache, "gradle") };
  const go = { from: process.env.GOPATH?.split(delimiter)[0] || fromHome("go"), to: join(cache, "go-path") };
  for (const { to } of [cargo, gradle, go]) {
    await rm(to, { recursive: true, force: true });
    await mkdir(to, { recursive: true });
  }
  // Maven does not start without its settings, and they can hold passwords.
  const settings = await readFile(mavenSettings(), "utf8").catch(() => "");
  const copy = join(cache, "maven-settings.xml");
  await rm(copy, { recursive: true, force: true });
  if (settings) await writeFile(copy, settings.replace(/<!--[\s\S]*?-->|<(servers|proxies)>[\s\S]*?<\/\1>|<([\w.-]*(?:password|passphrase|token|secret)[\w.-]*)>[\s\S]*?<\/\2>/gi, ""), { flag: "wx" });
  // Cargo also looks for its settings in every folder above the project, and would take these twice.
  const isAbove = basename(cargo.from) === ".cargo" && isIn(cache, dirname(cargo.from));
  await Promise.all([
    ...(isAbove ? [] : ["config.toml", "config"].map((file) => link(join(cargo.from, file), join(cargo.to, file)))),
    linkAll(join(cargo.from, "registry", "cache"), join(cargo.to, "registry", "cache"), 1),
    linkAll(join(cargo.from, "git", "db"), join(cargo.to, "git", "db"), 0),
    copyIndexes(join(cargo.from, "registry", "index"), join(cargo.to, "registry", "index")),
    // Scripts often start a tool as $(go env GOPATH)/bin/name.
    linkAll(join(go.from, "bin"), join(go.to, "bin"), 0),
    linkAll(join(gradle.from, "wrapper", "dists"), join(gradle.to, "wrapper", "dists"), 2),
  ]);
}

const link = async (from: string, to: string) => void (existsSync(from) && (await symlink(from, to)));

/** Makes folders of its own down to a depth, with links to everything in them, so that new things can go beside the old ones. */
async function linkAll(from: string, to: string, depth: number): Promise<void> {
  const entries = await readdir(from, { withFileTypes: true }).catch(() => []);
  if (entries.length === 0) return;
  await mkdir(to, { recursive: true });
  await Promise.all(
    entries.map((entry) => (depth > 0 && entry.isDirectory() ? linkAll(join(from, entry.name), join(to, entry.name), depth - 1) : symlink(join(from, entry.name), join(to, entry.name)))),
  );
}

/** Cargo changes its lists of packages in place. Those in the old form are huge, and it can do without them. */
async function copyIndexes(from: string, to: string): Promise<void> {
  const names = await readdir(from).catch(() => []);
  const wanted = names.filter((name) => !existsSync(join(from, name, ".git")) && !name.startsWith("github.com-"));
  await Promise.all(wanted.map((name) => cp(join(from, name), join(to, name), { recursive: true, mode: constants.COPYFILE_FICLONE })));
}

/**
 * pnpm refuses to add a package when the ones that are there came from another store than the one it uses now. What the setup command
 * installed came from the user's, and agents have one of the run's own. The packages stay as they are, so only the note about it changes.
 * @param folder Where the project is.
 * @param to Whose store pnpm is to use from now on.
 * @param stores The run's own store, and a file out of the agents' reach that says where the user's is.
 */
export async function movePnpmStore(folder: string, to: "user" | "run", stores: { own: string; noted: string }): Promise<void> {
  const file = join(folder, "node_modules", ".modules.yaml");
  // An agent could have put a link there.
  const real = await realpath(file).catch(() => undefined);
  if (real === undefined || real !== join(await realpath(folder), "node_modules", ".modules.yaml")) return;
  const text = await readFile(file, "utf8");
  const [line, start, value, end] = /^(\s*"?storeDir"?:\s*)(\S.*?)(,?)$/m.exec(text) ?? [];
  if (!line || !value) return;
  // pnpm writes it as YAML or as JSON, which agree on a plain path.
  const now = value.replace(/^(["'])(.*)\1$/, "$2");
  if (isIn(now, stores.own) === (to === "run")) return;
  if (to === "run") await writeFile(stores.noted, dirname(now));
  const store = to === "run" ? stores.own : await readFile(stores.noted, "utf8").catch(() => undefined);
  if (!store) return;
  // Each version of the store has a folder of its own in it.
  const changed = text.replace(line, () => `${start}${JSON.stringify(join(store, basename(now)))}${end}`);
  // A new file, because the old one could have a second name somewhere else.
  await rm(file);
  await writeFile(file, changed, { flag: "wx" });
}
