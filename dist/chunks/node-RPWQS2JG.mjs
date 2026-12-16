#!/usr/bin/env node
import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
import {
  APIError,
  AnthropicError,
  AsyncQueue,
  ConflictError,
  DEFAULT_MEMORY_SYNC_INTERVAL_MS,
  MIN_MEMORY_SYNC_INTERVAL_MS,
  ToolError,
  __classPrivateFieldGet,
  __classPrivateFieldSet,
  castToError,
  checkJSON,
  checkMemorySyncInterval,
  encodeUTF8,
  is4xx,
  isStatus,
  iterBody,
  linkAbort,
  loggerFor,
  promiseWithResolvers,
  readEnv,
  settledOrAborted,
  sleep,
  withDeadline
} from "./chunk-AEMU7U56.mjs";
import {
  buffer,
  child_process,
  crypto,
  events,
  fs,
  os,
  path,
  readline,
  stream,
  worker_threads
} from "./chunk-74ENMFIK.mjs";
import "./chunk-STAD5K65.mjs";

// node_modules/@anthropic-ai/sdk/helpers/beta/json-schema.mjs
function betaTool(options) {
  const { name, inputSchema, description, run, ...extraProps } = options;
  if (inputSchema.type !== "object") {
    throw new Error(`JSON schema for tool "${name}" must be an object, but got ${inputSchema.type}`);
  }
  return {
    ...extraProps,
    type: "custom",
    name,
    input_schema: inputSchema,
    description,
    run,
    parse: (content) => content
  };
}

// node_modules/@anthropic-ai/sdk/tools/agent-toolset/fs-util.mjs
var DIR_CREATE_MODE = 448;
var FILE_CREATE_MODE = 384;
function isWithin(root, p) {
  const from = path.resolve(root);
  const to = path.resolve(p);
  return to === from || to.startsWith(from.endsWith(path.sep) ? from : from + path.sep);
}
function isWithinAnyCase(root, p) {
  const rel = path.relative(root, p);
  return rel === "" || !rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel);
}
function isWithinFolded(root, p) {
  const names = (dir) => path.resolve(dir).split(path.sep).map(fold).filter((name) => name !== "" && name !== ".");
  const [outer, inner] = [names(root), names(p)];
  return isWithin(root, p) || [...outer, ...inner].includes("..") || outer.every((name, i) => name === inner[i]);
}
var IGNORED_BY_HFS = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g;
function fold(name) {
  return name.replace(IGNORED_BY_HFS, "").toLowerCase().toUpperCase().normalize("NFC");
}
async function isInside(root, p, configuredRoot = root) {
  if (isWithinAnyCase(root, p))
    return true;
  try {
    for (let folder = p; ; folder = path.dirname(folder)) {
      if (await isSameFile(folder, root))
        return true;
      if (folder === path.dirname(folder))
        return false;
    }
  } catch (e) {
    throw new ToolError(fsErrorMessage(e, `cannot check ${configuredRoot}`));
  }
}
async function isSameFile(a, b) {
  const [idA, idB] = [await fileID(a), await fileID(b)];
  if (idA === "unknown" || idB === "unknown" || idA === "missing" && idB === "missing") {
    return fold(a) === fold(b);
  }
  if (idA === idB)
    return true;
  if (idA === "missing" || idB === "missing" || fold(a) !== fold(b))
    return false;
  for (; a !== path.dirname(a); a = path.dirname(a), b = path.dirname(b)) {
    const [nameA, nameB] = [path.basename(a), path.basename(b)];
    if (nameA === nameB)
      continue;
    const listed = await fs.promises.readdir(path.dirname(a));
    if (listed.includes(nameA) && listed.includes(nameB))
      return false;
  }
  return true;
}
async function fileID(p) {
  try {
    const { dev, ino } = await fs.promises.lstat(p, { bigint: true });
    return ino === 0n || BigInt.asIntN(64, ino) === -1n ? "unknown" : `${dev}:${ino}`;
  } catch (e) {
    if (["ENOENT", "ENOTDIR"].includes(errnoCode(e) ?? ""))
      return "missing";
    throw e;
  }
}
async function containingRoot(roots, target, contains = isWithin) {
  for (const root of roots) {
    if (await contains(await canonicalize(path.resolve(root)), target, root))
      return root;
  }
  return void 0;
}
var MAX_SYMLINK_HOPS = 40;
function errnoCode(err) {
  const code = err?.code;
  return typeof code === "string" ? code : void 0;
}
async function canonicalize(abs) {
  const tail = [];
  let prefix = abs;
  let hops = 0;
  for (; ; ) {
    let real;
    try {
      real = await fs.promises.realpath(prefix);
    } catch (realpathErr) {
      let isLink;
      try {
        isLink = (await fs.promises.lstat(prefix)).isSymbolicLink();
      } catch (lstatErr) {
        const code = errnoCode(lstatErr);
        if (code !== "ENOENT" && code !== "ENOTDIR")
          throw lstatErr;
        const parent2 = path.dirname(prefix);
        if (parent2 === prefix)
          throw lstatErr;
        tail.push(path.basename(prefix));
        prefix = parent2;
        continue;
      }
      if (!isLink)
        throw realpathErr;
      if (++hops > MAX_SYMLINK_HOPS) {
        throw Object.assign(new Error("too many levels of symbolic links"), { code: "ELOOP" });
      }
      const parent = await fs.promises.realpath(path.dirname(prefix));
      prefix = path.resolve(parent, await fs.promises.readlink(prefix), ...tail.splice(0).reverse());
      continue;
    }
    return tail.length ? path.join(real, ...tail.reverse()) : real;
  }
}
async function confineToRoot(root, p, opts) {
  const allowedRoots = opts?.allowedRoots ?? [];
  const realRoot = await canonicalize(path.resolve(root));
  let real;
  try {
    real = await canonicalize(path.resolve(realRoot, p));
  } catch (err) {
    throw new ToolError(fsErrorMessage(err, `path ${JSON.stringify(p)}`));
  }
  if (isWithin(realRoot, real) || await containingRoot(allowedRoots, real) !== void 0) {
    return real;
  }
  const permitted = allowedRoots.length ? "the session's working directory and its other permitted directories" : "the session's working directory";
  throw new ToolError(`path ${JSON.stringify(p)} is outside ${permitted}`);
}
async function atomicWriteFile(targetPath, content) {
  const dir = path.dirname(targetPath);
  const tempPath = path.join(dir, `.tmp-${process.pid}-${crypto.randomUUID()}`);
  const existingMode = await fs.promises.stat(targetPath).then((st) => st.mode & 511, () => void 0);
  let handle;
  try {
    handle = await fs.promises.open(tempPath, "wx", FILE_CREATE_MODE);
    if (existingMode !== void 0)
      await handle.chmod(existingMode);
    await handle.writeFile(content, "utf-8");
    await handle.sync();
    await handle.close();
    handle = void 0;
    await fs.promises.rename(tempPath, targetPath);
  } catch (err) {
    if (handle)
      await handle.close().catch(() => {
      });
    await fs.promises.unlink(tempPath).catch(() => {
    });
    throw err;
  }
}
function fsErrorMessage(err, file) {
  const code = errnoCode(err);
  switch (code) {
    case "ENOENT":
      return `${file}: no such file or directory`;
    case "EACCES":
    case "EPERM":
      return `${file}: permission denied`;
    case "ENOTDIR":
      return `${file}: not a directory`;
    case "EISDIR":
      return `${file}: is a directory`;
    case "ELOOP":
      return `${file}: too many levels of symbolic links`;
    case "ENAMETOOLONG":
      return `${file}: file name too long`;
    case "ENOSPC":
      return `${file}: no space left on device`;
    case "EMFILE":
    case "ENFILE":
      return `${file}: too many open files`;
    default:
      return `${file}: ${code !== void 0 ? `i/o error (${code})` : "i/o error"}`;
  }
}
async function findExecutable(name, notInside = [], searchPath = readEnv("PATH") ?? "") {
  for (const dir of absolutePathEntries(searchPath)) {
    const candidate = path.join(dir, name);
    try {
      await fs.promises.access(candidate, fs.constants.X_OK);
      if (!(await fs.promises.stat(candidate)).isFile())
        continue;
      if (notInside.length === 0)
        return candidate;
      const real = await fs.promises.realpath(candidate);
      if (await containingRoot(notInside, real, isWithinFolded) === void 0)
        return real;
    } catch {
    }
  }
  return null;
}
async function searchPathOutside(notInside, helpers) {
  const resolve = (p) => fs.promises.realpath(p).catch(() => void 0);
  const isInside2 = async (real, contains = isWithinFolded) => await containingRoot(notInside, real, contains) !== void 0;
  let outside = null;
  nextEntry: for (const dir of absolutePathEntries(readEnv("PATH") ?? "")) {
    const real = await resolve(dir);
    if (await isInside2(real ?? await canonicalize(dir).catch(() => dir), isWithin))
      continue;
    outside ?? (outside = []);
    if (real === void 0 || real.includes(path.delimiter) || await isInside2(real))
      continue;
    for (const name of helpers) {
      const helper = await resolve(path.join(real, name));
      if (helper !== void 0 && await isInside2(helper))
        continue nextEntry;
    }
    outside.push(real);
  }
  return outside && outside.join(path.delimiter);
}
function absolutePathEntries(searchPath) {
  return searchPath.split(path.delimiter).filter((dir) => path.isAbsolute(dir) && path.resolve(dir) === path.join(dir, "."));
}
function scrubbedShellEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.toUpperCase().startsWith("ANTHROPIC_"))
      continue;
    env[key] = value;
  }
  return env;
}

// node_modules/@anthropic-ai/sdk/tools/agent-toolset/skills.mjs
var fs2 = fs.promises;
async function setupSkills(ctx, signal) {
  const { client, sessionId } = ctx;
  if (!client)
    return async () => {
    };
  const log = loggerFor(client);
  let session = ctx.session;
  if (!session) {
    if (sessionId === void 0)
      return async () => {
      };
    log.warn("AgentToolContext.sessionId is deprecated and costs an extra session fetch; fetch the session once and set `session` instead", { component: "agent-tool-context" });
    session = await client.beta.sessions.retrieve(sessionId);
  }
  const skillsRoot = path.resolve(ctx.workdir, "skills");
  const created = [];
  for (const skill of skillsWithSubagents(session.agent)) {
    try {
      const params = { skill_id: skill.skill_id };
      const version = await client.beta.skills.versions.retrieve(skill.version, params, { signal });
      let dirname = path.basename(version.name.trim());
      if (dirname === "" || dirname === "." || dirname === "..")
        dirname = skill.skill_id;
      const dest = path.resolve(skillsRoot, dirname);
      if (dest !== skillsRoot && !dest.startsWith(skillsRoot + path.sep)) {
        log.warn("skill name escapes the skills dir; skipping", {
          component: "agent-tool-context",
          name: version.name
        });
        continue;
      }
      if (await isAmong(dest, created)) {
        log.warn(`an earlier skill has the name ${JSON.stringify(version.name)}; skipping`, {
          component: "agent-tool-context",
          skill_id: skill.skill_id
        });
        continue;
      }
      const resp = await client.beta.skills.versions.download(version.id, params, { signal });
      await extractAndReplace(resp, dest, [ctx.workdir, ...ctx.allowedRoots ?? []]);
      created.push(dest);
      log.info("downloaded skill", {
        component: "agent-tool-context",
        skill_id: skill.skill_id,
        version: version.id,
        dest
      });
    } catch (e) {
      if (signal?.aborted)
        break;
      log.warn("failed to download skill", {
        component: "agent-tool-context",
        skill_id: skill.skill_id,
        error: String(e)
      });
    }
  }
  return async () => {
    for (const dest of created) {
      await fs2.rm(dest, { recursive: true, force: true }).catch((e) => {
        log.warn("failed to clean up skill", { component: "agent-tool-context", dest, error: String(e) });
      });
    }
  };
}
function skillsWithSubagents({ skills, multiagent }) {
  const subagents = multiagent?.type === "coordinator" ? multiagent.agents : multiagent?.type === "multiagent_20261001" ? [multiagent.subagents, multiagent.workflows].flatMap((member) => member.type === "enabled" ? member.predefined_agents : []) : [];
  const all = [...skills, ...subagents.flatMap((agent) => agent.type === "agent" ? agent.skills : [])];
  return all.filter((skill, i) => all.findIndex(({ skill_id }) => skill_id === skill.skill_id) === i);
}
async function isAmong(file, others) {
  for (const other of others) {
    try {
      const [a, b] = [await fs2.lstat(file, { bigint: true }), await fs2.lstat(other, { bigint: true })];
      if (a.dev === b.dev && a.ino === b.ino)
        return true;
    } catch (e) {
      if (errnoCode(e) !== "ENOENT")
        throw e;
    }
  }
  return false;
}
async function extractAndReplace(resp, dest, toolsNotInside) {
  await fs2.mkdir(path.dirname(dest), { recursive: true, mode: DIR_CREATE_MODE });
  const work = await fs2.mkdtemp(path.join(path.dirname(dest), ".skill-"));
  try {
    const stage = path.join(work, "stage");
    await fs2.mkdir(stage, { mode: DIR_CREATE_MODE });
    await extractArchive(resp, stage, toolsNotInside);
    await fs2.rename(dest, path.join(work, "replaced")).catch(async (e) => {
      if (errnoCode(e) === "EXDEV")
        await fs2.rm(dest, { recursive: true, force: true });
      else if (errnoCode(e) !== "ENOENT")
        throw e;
    });
    await fs2.rename(stage, dest);
  } finally {
    await fs2.rm(work, { recursive: true, force: true });
  }
}
function assertSafeMemberNames(names) {
  for (const raw of names) {
    const entry = raw.trim();
    if (!entry)
      continue;
    if (path.isAbsolute(entry) || entry.split(/[\\/]/).includes("..")) {
      throw new AnthropicError(`refusing to extract unsafe archive member: ${entry}`);
    }
  }
}
var INCONSISTENT_LISTING = "skill archive listing is inconsistent; refusing to extract";
var PLAIN_TYPE_CHARS = { unzip: /* @__PURE__ */ new Set(["-", "d", "?"]), tar: /* @__PURE__ */ new Set(["-", "d", "C"]) };
function listingLines(listing) {
  const lines = listing.split("\n");
  if (lines[lines.length - 1] === "")
    lines.pop();
  return lines;
}
function canExcludeVerbatim(cmd, name) {
  return /^[\x20-\x7E]+$/.test(name) && !/[\\^#]/.test(name) && !(cmd === "unzip" && name.startsWith("-"));
}
function classifyArchiveListing(cmd, names, typed) {
  const nameLines = listingLines(names);
  const typedLines = listingLines(typed);
  if (nameLines.length !== typedLines.length)
    throw new AnthropicError(INCONSISTENT_LISTING);
  const plain = [];
  const special = [];
  nameLines.forEach((name, i) => {
    if (PLAIN_TYPE_CHARS[cmd].has(typedLines[i].charAt(0))) {
      plain.push(name);
      return;
    }
    if (!canExcludeVerbatim(cmd, name)) {
      throw new AnthropicError(`refusing to extract archive: cannot safely exclude member ${JSON.stringify(name)}`);
    }
    special.push(name);
  });
  return { plain, special };
}
async function assertOnlyPlainEntries(dir) {
  for (const entry of await fs2.readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory())
      await assertOnlyPlainEntries(path.join(dir, entry.name));
    else if (!entry.isFile())
      throw new AnthropicError(INCONSISTENT_LISTING);
  }
}
async function normalizeEntryModes(dir) {
  await fs2.chmod(dir, DIR_CREATE_MODE);
  for (const entry of await fs2.readdir(dir, { withFileTypes: true })) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await normalizeEntryModes(entryPath);
    } else if (entry.isFile()) {
      const { mode, nlink } = await fs2.lstat(entryPath);
      if (nlink > 1)
        throw new AnthropicError(INCONSISTENT_LISTING);
      await fs2.chmod(entryPath, mode & 73 ? 493 : 420);
    }
  }
}
var ARCHIVE_TOOL_OUTPUT_LIMIT = 1024 * 1024;
var ARCHIVE_TOOL_HELPERS = [
  "bzip2",
  "compress",
  "grzip",
  "gzip",
  "lrzip",
  "lz4",
  "lzip",
  "lzma",
  "lzop",
  "xz",
  "zstd"
];
async function runArchiveTool(cmd, args, notInside) {
  const onWindows = process.platform === "win32";
  const name = onWindows ? `${cmd}.exe` : cmd;
  const helpers = ARCHIVE_TOOL_HELPERS.flatMap((helper) => onWindows ? [helper, `${helper}.exe`] : [helper]);
  const searchPath = notInside.length > 0 ? await searchPathOutside(notInside, helpers) : null;
  const file = searchPath === null ? await findExecutable(name) : await findExecutable(name, notInside, searchPath);
  if (!file) {
    throw new AnthropicError(`skill extraction requires the \`${cmd}\` command, but it was not found on PATH` + (searchPath === null ? "" : " outside `workdir` and `allowedRoots`"));
  }
  const env = scrubbedShellEnv();
  if (searchPath !== null)
    env["PATH"] = searchPath;
  return new Promise((resolve, reject) => {
    const proc = child_process.spawn(file, args, {
      // A link called `tar` may lead to a program that goes by the name it was started under.
      argv0: cmd,
      // Windows looks in the current directory first, for a program and for a helper it starts.
      cwd: path.dirname(file),
      env
    });
    proc.on("error", reject);
    if (proc.pid === void 0)
      return;
    const output = { stdout: "", stderr: "" };
    let overLimit = false;
    for (const pipe of ["stdout", "stderr"]) {
      proc[pipe].setEncoding("utf8").on("data", (chunk) => {
        output[pipe] += chunk;
        if (output[pipe].length <= ARCHIVE_TOOL_OUTPUT_LIMIT)
          return;
        overLimit = true;
        proc.kill();
      });
    }
    proc.on("close", (code, signal) => {
      if (overLimit) {
        reject(new AnthropicError(`skill archive lists too many members: \`${cmd}\` printed more than ${ARCHIVE_TOOL_OUTPUT_LIMIT} characters`));
      } else if (code !== 0) {
        reject(new AnthropicError(`\`${cmd}\` failed (${signal ?? `exit ${code}`}): ${output.stderr.trim()}`));
      } else {
        resolve(output.stdout);
      }
    });
  });
}
function archiveTopDir(names) {
  let top;
  let nested = false;
  for (const raw of names) {
    const parts = raw.trim().split("/").filter((p) => p !== "" && p !== ".");
    if (parts.length === 0)
      continue;
    const first = parts[0];
    if (top === void 0)
      top = first;
    else if (first !== top)
      return "";
    if (parts.length > 1)
      nested = true;
  }
  return top !== void 0 && nested ? top : "";
}
async function extractSkillArchive(resp, dest) {
  await extractArchive(resp, dest, []);
}
async function extractArchive(resp, dest, toolsNotInside) {
  dest = path.resolve(dest);
  if (!resp.body) {
    throw new AnthropicError("skill download response had no body");
  }
  const work = await fs2.mkdtemp(path.join(path.dirname(dest), ".skill-stage-"));
  try {
    const tmp = path.join(work, "archive");
    const stage = path.join(work, "stage");
    await stream.promises.pipeline(iterBody(resp.body), fs.createWriteStream(tmp, { flags: "wx", mode: FILE_CREATE_MODE }));
    const head = await readHead(tmp, 4);
    const isZip = head.length >= 4 && head[0] === 80 && head[1] === 75 && head[2] === 3 && head[3] === 4;
    const archiveCmd = isZip ? "unzip" : "tar";
    const names = await runArchiveTool(archiveCmd, isZip ? ["-Z1", tmp] : ["-tf", tmp], toolsNotInside);
    const typed = await runArchiveTool(archiveCmd, isZip ? ["-Z", "--h", "--t", tmp] : ["-tvf", tmp], toolsNotInside);
    const { plain, special } = classifyArchiveListing(archiveCmd, names, typed);
    assertSafeMemberNames([...plain, ...special]);
    const top = archiveTopDir(plain);
    await fs2.mkdir(stage, { mode: DIR_CREATE_MODE });
    if (plain.length > 0) {
      await runArchiveTool(archiveCmd, await extractArgs(archiveCmd, tmp, stage, special, path.join(work, "exclude")), toolsNotInside);
    }
    await assertOnlyPlainEntries(stage);
    await normalizeEntryModes(stage);
    const srcRoot = top ? path.join(stage, top) : stage;
    const entries = await fs2.readdir(srcRoot).catch((e) => {
      throw errnoCode(e) === "ENOENT" ? new AnthropicError(INCONSISTENT_LISTING) : e;
    });
    for (const entry of entries) {
      await fs2.rename(path.join(srcRoot, entry), path.join(dest, entry));
    }
  } finally {
    await fs2.rm(work, { recursive: true, force: true });
  }
}
async function extractArgs(cmd, archive, stage, special, excludeFile) {
  const patterns = special.map((name) => name.replace(/[*?[\\]/g, "\\$&"));
  if (cmd === "unzip") {
    return ["-oq", archive, "-d", stage, ...patterns.length > 0 ? ["-x", ...patterns] : []];
  }
  const args = ["-xf", archive, "-C", stage, "--no-same-owner", "--no-same-permissions"];
  if (patterns.length === 0)
    return args;
  await fs2.writeFile(excludeFile, patterns.join("\n") + "\n", { flag: "wx", mode: 384 });
  return [...args, "-X", excludeFile];
}
async function readHead(file, n) {
  const handle = await fs2.open(file, "r");
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await handle.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

// node_modules/@anthropic-ai/sdk/internal/file-store.mjs
var fsp = fs.promises;
var C = fs.constants;
var OWNER_ONLY_DIR_MODE = 448;
var OWNER_ONLY_FILE_MODE = 384;
var OWNER_ONLY_EXEC_MODE = 448;
var O_NOFOLLOW = C.O_NOFOLLOW ?? 0;
var O_NONBLOCK = C.O_NONBLOCK ?? 0;
var FileStoreError = /* @__PURE__ */ (() => {
  class FileStoreError2 extends Error {
    constructor(reason, relPath) {
      super(`path ${JSON.stringify(relPath)} ${reason}`);
      this.name = "FileStoreError";
      this.reason = reason;
      this.relPath = relPath;
    }
  }
  FileStoreError2.ESCAPES_ROOT = "escapes the store root";
  FileStoreError2.IS_A_SYMLINK = "is a symlink";
  FileStoreError2.NOT_A_FILE = "is not a regular file";
  FileStoreError2.NOT_A_DIRECTORY = "is not a directory";
  FileStoreError2.NOT_UTF8 = "is not valid utf-8";
  FileStoreError2.MOVE_DESTINATION_EXISTS = "already exists";
  return FileStoreError2;
})();
function isPathLegal(p) {
  return p.startsWith("/") && !p.split("/").includes("..");
}
var FileStore = /* @__PURE__ */ (() => {
  class FileStore2 {
    /** @internal — use {@link FileStore.open} / {@link openFileStore}. */
    constructor(root, removedOnDispose, utf8Only = false) {
      this.hashes = /* @__PURE__ */ new Map();
      this.rootPath = root;
      this.removedOnDispose = removedOnDispose;
      this.decoder = utf8Only ? new TextDecoder("utf-8", { fatal: true }) : void 0;
    }
    /** Resolve `root`; creates nothing — only {@link createRoot} makes the folder. */
    static async open(root, opts) {
      if (!platformSupported()) {
        throw new Error("FileStore requires O_NOFOLLOW support on this platform");
      }
      let removedOnDispose = false;
      try {
        await fsp.lstat(root);
      } catch (e) {
        if (e.code !== "ENOENT")
          throw e;
        removedOnDispose = true;
      }
      return new FileStore2(path.resolve(root), removedOnDispose, opts?.utf8 ?? false);
    }
    /** Create the root directory and any missing ancestors; already existing is fine. */
    async createRoot() {
      await makeDirAndAncestors(this.rootPath);
    }
    /** The resolved root, and what {@link dispose} will do to it. */
    root() {
      return { path: this.rootPath, removedOnDispose: this.removedOnDispose };
    }
    /**
     * Remove the root iff `open` created it; pre-existing roots are kept.
     *
     * Wired to `Symbol.asyncDispose` at runtime when the host provides it, so
     * `await using` works on engines with explicit resource management.
     */
    async dispose() {
      if (!this.removedOnDispose)
        return;
      await fsp.rm(this.rootPath, { recursive: true, force: true });
    }
    /**
     * Write `data` (`string` UTF-8 or bytes) atomically to the file at `relPath`.
     *
     * Missing directories below the root are created; a missing root is not —
     * the write fails with `ENOENT`.
     */
    async put(relPath, data, opts) {
      const tail = relPath.replace(/\\/g, "/");
      if (tail.endsWith("/") || tail.endsWith("/.") || tail === "" || tail === ".") {
        throw new FileStoreError(FileStoreError.NOT_A_FILE, relPath);
      }
      const dest = this.resolveUnderRoot(relPath);
      const payload = typeof data === "string" ? encodeUTF8(data) : data;
      this.requireUtf8(relPath, payload);
      await makeDirsBelowRoot(this.rootPath, path.dirname(dest));
      await replaceViaTemp(dest, payload, opts?.executable ?? false);
    }
    /** The file's bytes; `null` when absent. */
    async get(relPath) {
      const dest = this.resolveUnderRoot(relPath);
      let handle;
      try {
        handle = await openRegularFile(relPath, dest);
      } catch (e) {
        if (e.code === "ENOENT")
          return null;
        throw e;
      }
      let data;
      try {
        const buf = await handle.readFile();
        data = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      } finally {
        await handle.close();
      }
      this.requireUtf8(relPath, data);
      return data;
    }
    /** The relative path of every file under the directory `under`. */
    async ls(under = "/") {
      const base = this.resolveUnderRoot(under);
      return new Set((await filenamesInDir(this.rootPath, under, base)).map(([rel]) => rel));
    }
    /**
     * Every symlink under `under` — listings skip them and reads refuse them,
     * so a caller that must know they exist asks here.
     */
    async findSymlinks(under = "/") {
      const base = this.resolveUnderRoot(under);
      return symlinksInDir(this.rootPath, under, base);
    }
    /**
     * `{relPath: sha256Hex}` of every file under the directory `under`.
     *
     * Unchanged files — same size, mtime, and ctime since the last call —
     * reuse their recorded hash instead of being re-read.
     */
    async hashtree(under = "/") {
      const base = this.resolveUnderRoot(under);
      const walkStartNs = _internals.nowNs();
      const out = /* @__PURE__ */ Object.create(null);
      for (const [rel, full] of await filenamesInDir(this.rootPath, under, base)) {
        const sha = await this.hashViaCache(rel, full, walkStartNs);
        if (sha !== null)
          out[rel] = sha;
      }
      return out;
    }
    /** One file's sha256; `null` when absent. Shares {@link hashtree}'s cache. */
    async hashFile(relPath) {
      const dest = this.resolveUnderRoot(relPath);
      let st;
      try {
        st = await fsp.lstat(dest, { bigint: true });
      } catch (e) {
        if (e.code === "ENOENT")
          return null;
        throw e;
      }
      if (st.isSymbolicLink())
        throw new FileStoreError(FileStoreError.IS_A_SYMLINK, relPath);
      if (!st.isFile())
        throw new FileStoreError(FileStoreError.NOT_A_FILE, relPath);
      const rel = path.relative(this.rootPath, dest).split(path.sep).join("/");
      return this.hashViaCache(rel, dest, _internals.nowNs());
    }
    /**
     * Rename `src` to `dst`; an existing `dst` is refused. The banned store
     * root as either end does nothing.
     */
    async move(src, dst) {
      const s = this.resolveUnderRoot(src);
      const d = this.resolveUnderRoot(dst);
      if (s === this.rootPath || d === this.rootPath)
        return;
      const dstExists = await fsp.stat(d).then(() => true, () => false);
      if (dstExists)
        throw new FileStoreError(FileStoreError.MOVE_DESTINATION_EXISTS, dst);
      await makeDirsBelowRoot(this.rootPath, path.dirname(d));
      await fsp.rename(s, d);
    }
    /** Delete a file or subtree; absent — and the banned store root — do nothing. */
    async remove(relPath) {
      const dest = this.resolveUnderRoot(relPath);
      if (dest === this.rootPath)
        return;
      let st;
      try {
        st = await fsp.lstat(dest, { bigint: true });
      } catch (e) {
        if (e.code === "ENOENT")
          return;
        throw e;
      }
      if (st.isDirectory()) {
        await fsp.rm(dest, { recursive: true, force: true });
      } else {
        try {
          await fsp.unlink(dest);
        } catch (e) {
          if (e.code !== "ENOENT")
            throw e;
        }
      }
    }
    /** Where `relPath` is on disk. Refused with {@link FileStoreError} when it escapes the root. */
    resolveUnderRoot(relPath) {
      const parts = partsOf(relPath);
      if (parts.includes("..")) {
        throw new FileStoreError(FileStoreError.ESCAPES_ROOT, relPath);
      }
      return parts.length === 0 ? this.rootPath : path.join(this.rootPath, ...parts);
    }
    requireUtf8(relPath, data) {
      if (!this.decoder)
        return;
      try {
        this.decoder.decode(data);
      } catch {
        throw new FileStoreError(FileStoreError.NOT_UTF8, relPath);
      }
    }
    async hashViaCache(rel, full, walkStartNs) {
      let st;
      try {
        st = await fsp.lstat(full, { bigint: true });
      } catch (e) {
        if (e.code === "ENOENT")
          return null;
        throw e;
      }
      if (!st.isFile())
        return null;
      const cached = this.hashes.get(rel);
      let sha;
      if (cached !== void 0 && unchangedSinceHashed(cached, st)) {
        sha = cached.sha;
      } else {
        try {
          sha = await _internals.hashFile(full);
        } catch (e) {
          const code = e.code;
          if (code === "ENOENT" || e instanceof FileStoreError)
            return null;
          if (code === "ELOOP" || code === "EMLINK")
            return null;
          throw e;
        }
      }
      if (oldEnoughToCache(st, walkStartNs)) {
        this.hashes.set(rel, { mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, size: st.size, sha });
      }
      return sha;
    }
  }
  FileStore2.isPathLegal = isPathLegal;
  return FileStore2;
})();
function partsOf(relPath) {
  return relPath.replace(/\\/g, "/").split("/").filter((p) => p !== "" && p !== ".");
}
function platformSupported() {
  return O_NOFOLLOW !== 0;
}
async function makeDirAndAncestors(dir) {
  const missing = [];
  let current = dir;
  for (; ; ) {
    try {
      await fsp.stat(current);
      break;
    } catch (e) {
      const code = e.code;
      if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "ELOOP")
        throw e;
    }
    missing.push(current);
    const parent = path.dirname(current);
    if (parent === current)
      break;
    current = parent;
  }
  for (const directory of missing.reverse()) {
    try {
      await fsp.mkdir(directory, { mode: OWNER_ONLY_DIR_MODE });
    } catch (e) {
      if (e.code !== "EEXIST")
        throw e;
    }
  }
}
async function makeDirsBelowRoot(root, dir) {
  const below = path.relative(root, dir);
  if (below === "")
    return;
  let current = root;
  for (const part of below.split(path.sep)) {
    current = path.join(current, part);
    try {
      await fsp.mkdir(current, { mode: OWNER_ONLY_DIR_MODE });
    } catch (e) {
      if (e.code !== "EEXIST")
        throw e;
    }
  }
}
async function replaceViaTemp(dest, data, isExecutable) {
  const mode = isExecutable ? OWNER_ONLY_EXEC_MODE : OWNER_ONLY_FILE_MODE;
  const tmp = path.join(path.dirname(dest), `.fs-${crypto.randomBytes(8).toString("hex")}.tmp`);
  let handle;
  try {
    handle = await fsp.open(tmp, C.O_WRONLY | C.O_CREAT | C.O_EXCL | O_NOFOLLOW, mode);
    await handle.writeFile(data);
    await handle.close();
    handle = void 0;
    await fsp.rename(tmp, dest);
  } catch (err) {
    if (handle)
      await handle.close().catch(() => {
      });
    await fsp.unlink(tmp).catch(() => {
    });
    throw err;
  }
}
async function openRegularFile(relPath, dest) {
  let handle;
  try {
    handle = await fsp.open(dest, C.O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (e) {
    const code = e.code;
    if (code === "ELOOP" || code === "EMLINK") {
      throw new FileStoreError(FileStoreError.IS_A_SYMLINK, relPath);
    }
    throw e;
  }
  try {
    const st = await handle.stat();
    if (!st.isFile())
      throw new FileStoreError(FileStoreError.NOT_A_FILE, relPath);
  } catch (e) {
    await handle.close().catch(() => {
    });
    throw e;
  }
  return handle;
}
async function hashFile(full) {
  const digest = crypto.createHash("sha256");
  const handle = await openRegularFile(path.basename(full), full);
  const buf = new Uint8Array(1024 * 1024);
  try {
    for (; ; ) {
      const { bytesRead } = await handle.read(buf, 0, buf.length);
      if (bytesRead === 0)
        break;
      digest.update(buf.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return digest.digest("hex");
}
async function filenamesInDir(root, under, base) {
  if (!await requireDir(under, base))
    return [];
  const out = [];
  await walk(base, (full, entry) => {
    if (entry.isFile())
      out.push([path.relative(root, full).split(path.sep).join("/"), full]);
  });
  out.sort();
  return out;
}
async function symlinksInDir(root, under, base) {
  const relOf = (full) => path.relative(root, full).split(path.sep).join("/");
  let st;
  try {
    st = await fsp.lstat(base, { bigint: true });
  } catch (e) {
    const code = e.code;
    if (code === "ENOENT" || code === "ENOTDIR")
      return /* @__PURE__ */ new Set();
    throw e;
  }
  if (st.isSymbolicLink())
    return /* @__PURE__ */ new Set([relOf(base)]);
  if (!st.isDirectory())
    throw new FileStoreError(FileStoreError.NOT_A_DIRECTORY, under);
  const out = /* @__PURE__ */ new Set();
  await walk(base, (full, entry) => {
    if (entry.isSymbolicLink())
      out.add(relOf(full));
  });
  return out;
}
async function requireDir(under, base) {
  let st;
  try {
    st = await fsp.lstat(base, { bigint: true });
  } catch (e) {
    const code = e.code;
    if (code === "ENOENT" || code === "ENOTDIR")
      return false;
    throw e;
  }
  if (!st.isDirectory())
    throw new FileStoreError(FileStoreError.NOT_A_DIRECTORY, under);
  return true;
}
async function walk(base, visit) {
  const stack = [base];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (e.code === "ENOENT")
        continue;
      throw e;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      visit(full, entry);
      if (entry.isDirectory() && !entry.isSymbolicLink())
        stack.push(full);
    }
  }
}
function unchangedSinceHashed(cached, st) {
  return st.mtimeNs === cached.mtimeNs && st.ctimeNs === cached.ctimeNs && st.size === cached.size;
}
function oldEnoughToCache(st, walkStartNs) {
  const newestNs = st.mtimeNs > st.ctimeNs ? st.mtimeNs : st.ctimeNs;
  return newestNs < walkStartNs - _internals.timestampTrustMarginNs;
}
var TIMESTAMP_TRUST_MARGIN_NS = 2000000000n;
var _internals = {
  hashFile,
  timestampTrustMarginNs: TIMESTAMP_TRUST_MARGIN_NS,
  nowNs: () => BigInt(Date.now()) * 1000000n
};
var LocalFileStore = FileStore;
var asyncDispose = Symbol.asyncDispose;
if (asyncDispose) {
  Object.defineProperty(FileStore.prototype, asyncDispose, {
    value: FileStore.prototype.dispose,
    configurable: true,
    writable: true
  });
}

// node_modules/@anthropic-ai/sdk/tools/agent-toolset/memories.mjs
var _SessionMemoryStores_instances;
var _SessionMemoryStores_client;
var _SessionMemoryStores_workdir;
var _SessionMemoryStores_syncIntervalMs;
var _SessionMemoryStores_syncDeletions;
var _SessionMemoryStores_log;
var _SessionMemoryStores_lastSyncAt;
var _SessionMemoryStores_finished;
var _SessionMemoryStores_stores;
var _SessionMemoryStores_unsaved;
var _SessionMemoryStores_storeRoot;
var _SessionMemoryStores_scanMarker;
var _SessionMemoryStores_syncStore;
var _SessionMemoryStores_save;
var _SessionMemoryStores_findUnsaved;
var _SessionMemoryStores_flushStore;
var _SessionMemoryStores_recover;
var _SessionMemoryStores_listAndSettle;
var _SessionMemoryStores_stampAndPull;
var _SessionMemoryStores_syncPath;
var _SessionMemoryStores_removeLocal;
var _SessionMemoryStores_write;
var _SessionMemoryStores_pullAll;
var _SessionMemoryStores_uploadAll;
var _SessionMemoryStores_listMemories;
var _SessionMemoryStores_upload;
var _SessionMemoryStores_send;
var _SessionMemoryStores_corroboratedDelete;
var _SessionMemoryStores_deleteRemote;
var MEMORY_FLUSH_TIMEOUT_MS = 3e4;
var MARKER_PATH = ".anthropic-memory-store";
var MARKER_VERSION = 1;
function isMarker(rel) {
  return fold(partsOf(rel).join("/")) === fold(MARKER_PATH);
}
function markerSha(memoryStoreId) {
  return sha256(`version ${MARKER_VERSION}
${memoryStoreId}`);
}
var DELETE_CORROBORATION_MS = 3e4;
var LIST_PAGE_SIZE = 100;
var FULL_LIST_PAGE_SIZE = 20;
var FETCH_CONCURRENCY = 16;
var UPLOAD_CONCURRENCY = 32;
var DELETE_CAP_FLOOR = 8;
var DELETE_CAP_CEILING = 50;
var REQUEST_TIMEOUT_MS = 3e4;
var UPLOAD_AFTER_COMMAND_TIMEOUT_MS = 5e3;
var MAX_FILES_IN_NOTE = 10;
var NOT_SAVED = "not saved to memory, so the change was not made";
var NOT_CONFIRMED = "the memory store did not confirm the change, so read the file again before you retry";
var CHANGED_BY_ANOTHER_SESSION = "another session changed this memory, so the next sync replaces this file with that version. Then read the file and make your change again";
var SessionMemoryError = /* @__PURE__ */ (() => {
  class SessionMemoryError2 extends AnthropicError {
    constructor(message, cause) {
      super(message);
      if (cause !== void 0)
        this.cause = cause;
    }
  }
  SessionMemoryError2._errorName = "SessionMemoryError";
  return SessionMemoryError2;
})();
var DeletePass = class {
  constructor(mode, cap, waiveWindow) {
    this.mode = mode;
    this.cap = cap;
    this.waiveWindow = waiveWindow;
    this.attempted = 0;
    this.capped = 0;
    this.suppressed = 0;
  }
  takeSlot() {
    if (this.attempted >= this.cap) {
      this.capped++;
      return false;
    }
    this.attempted++;
    return true;
  }
};
var SessionMemoryStores = /* @__PURE__ */ (() => {
  class SessionMemoryStores2 {
    constructor(client, opts) {
      _SessionMemoryStores_instances.add(this);
      _SessionMemoryStores_client.set(this, void 0);
      _SessionMemoryStores_workdir.set(this, void 0);
      _SessionMemoryStores_syncIntervalMs.set(this, void 0);
      _SessionMemoryStores_syncDeletions.set(this, void 0);
      _SessionMemoryStores_log.set(this, void 0);
      _SessionMemoryStores_lastSyncAt.set(this, void 0);
      _SessionMemoryStores_finished.set(this, false);
      _SessionMemoryStores_stores.set(this, []);
      _SessionMemoryStores_unsaved.set(this, /* @__PURE__ */ new Map());
      __classPrivateFieldSet(this, _SessionMemoryStores_client, client, "f");
      __classPrivateFieldSet(this, _SessionMemoryStores_workdir, opts.workdir, "f");
      __classPrivateFieldSet(this, _SessionMemoryStores_syncIntervalMs, opts.syncIntervalMs ?? DEFAULT_MEMORY_SYNC_INTERVAL_MS, "f");
      checkMemorySyncInterval(__classPrivateFieldGet(this, _SessionMemoryStores_syncIntervalMs, "f"), "syncIntervalMs");
      __classPrivateFieldSet(this, _SessionMemoryStores_syncDeletions, opts.syncDeletions ?? "enabled", "f");
      __classPrivateFieldSet(this, _SessionMemoryStores_log, loggerFor(client), "f");
      __classPrivateFieldSet(this, _SessionMemoryStores_lastSyncAt, performance.now(), "f");
    }
    /**
     * Every attached store's root directory.
     *
     * The worker lists these as the file tools' allowed roots so a store
     * mounted outside the workdir stays reachable.
     */
    get roots() {
      return __classPrivateFieldGet(this, _SessionMemoryStores_stores, "f").map((s) => s.files.root().path);
    }
    /**
     * Root directories of stores attached read-only.
     *
     * The file tools consult this to refuse writes into read-only stores.
     */
    get readOnlyRoots() {
      return __classPrivateFieldGet(this, _SessionMemoryStores_stores, "f").filter((s) => s.readOnly).map((s) => s.files.root().path);
    }
    async download(session, signal) {
      for (const resource of session.resources) {
        if (resource.type !== "memory_store")
          continue;
        const root = __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_storeRoot).call(this, resource);
        let store;
        try {
          store = {
            memoryStoreId: resource.memory_store_id,
            // utf8: a binary file is refused at put/get, not mid-sync.
            files: await LocalFileStore.open(root, { utf8: true }),
            folder: await canonicalize(root),
            readOnly: resource.access === "read_only",
            baseline: /* @__PURE__ */ new Map(),
            ids: /* @__PURE__ */ new Map(),
            refusedShas: /* @__PURE__ */ new Map(),
            uploadErrors: /* @__PURE__ */ new Map(),
            pendingDeletes: /* @__PURE__ */ new Map(),
            toRestore: /* @__PURE__ */ new Map(),
            sentShas: /* @__PURE__ */ new Map(),
            shasBeforeWrite: /* @__PURE__ */ new Map()
          };
          if (!store.files.root().removedOnDispose) {
            throw new SessionMemoryError(`something already exists at the memory store's path: ${root} (memory_store_id=${resource.memory_store_id}); it must not exist when the session starts`);
          }
          try {
            await store.files.createRoot();
          } catch (e) {
            if (!isErrno(e))
              throw e;
            throw new SessionMemoryError(`cannot create the memory store's folder: ${root} (memory_store_id=${resource.memory_store_id}): ${e}; the worker host must make this mount path writable`, e);
          }
          await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_stampAndPull).call(this, store, { signal });
          __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").info("downloaded memories", {
            count: store.baseline.size,
            memory_store_id: store.memoryStoreId,
            dest: store.files.root().path
          });
          __classPrivateFieldGet(this, _SessionMemoryStores_stores, "f").push(store);
        } catch (e) {
          if (store)
            await store.files.dispose().catch(() => {
            });
          if (e instanceof SessionMemoryError)
            throw e;
          throw new SessionMemoryError(`failed to download memory store memory_store_id=${resource.memory_store_id}: ${e}`, e);
        }
      }
      __classPrivateFieldSet(this, _SessionMemoryStores_lastSyncAt, performance.now(), "f");
    }
    async finish(signal) {
      if (__classPrivateFieldGet(this, _SessionMemoryStores_finished, "f")) {
        throw new AnthropicError("finish() was already called: it is the session's last sync and runs once");
      }
      __classPrivateFieldSet(this, _SessionMemoryStores_finished, true, "f");
      await this.syncAll(true, signal);
    }
    /** @internal — reconcile every store once; the tests' deterministic driver */
    async syncAll(final, signal) {
      await Promise.all(__classPrivateFieldGet(this, _SessionMemoryStores_stores, "f").map((store) => __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_syncStore).call(this, store, final, signal)));
      __classPrivateFieldSet(this, _SessionMemoryStores_lastSyncAt, performance.now(), "f");
    }
    /** @internal — the files that are missing now get pulled again instead of deleted; never throws */
    async restoreMissing() {
      for (const store of __classPrivateFieldGet(this, _SessionMemoryStores_stores, "f")) {
        const local = await store.files.ls().catch(() => /* @__PURE__ */ new Set());
        for (const rel of [...store.baseline.keys(), ...store.sentShas.keys()]) {
          if (!local.has(rel))
            store.toRestore.set(rel, performance.now());
        }
      }
    }
    async syncIfDue(signal) {
      if (performance.now() - __classPrivateFieldGet(this, _SessionMemoryStores_lastSyncAt, "f") < __classPrivateFieldGet(this, _SessionMemoryStores_syncIntervalMs, "f"))
        return;
      await this.syncAll(false, signal);
    }
    /**
     * Saves `content` to the store whose folder holds the canonical path `file`, and then writes the file.
     * Returns `false` and does nothing if `file` is in no store's folder.
     * @internal
     */
    async writeFile(file, content, opts) {
      const store = __classPrivateFieldGet(this, _SessionMemoryStores_stores, "f").find(({ folder }) => isWithin(folder, file));
      if (!store) {
        for (const { folder, files } of __classPrivateFieldGet(this, _SessionMemoryStores_stores, "f")) {
          const root = files.root().path;
          if (!await isInside(folder, file, root))
            continue;
          throw new ToolError(`${NOT_SAVED}: the path of this memory folder is ${root}.`);
        }
        return false;
      }
      if (store.readOnly)
        throw new ToolError(`${NOT_SAVED}: this memory store is read-only.`);
      const rel = path.relative(store.folder, file).split(path.sep).join("/");
      const save = async (stop, deadline) => {
        try {
          await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_save).call(this, store, rel, content, opts.replacing, stop, deadline);
        } catch (e) {
          if (e instanceof ConflictError)
            await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_syncStore).call(this, store, false, stop, deadline);
          throw e;
        }
      };
      await withDeadline(MEMORY_FLUSH_TIMEOUT_MS, async (deadline) => {
        const stop = new AbortController();
        const unlink = [linkAbort(opts.signal, stop), linkAbort(deadline, stop)];
        try {
          await opts.inTurn(() => save(stop.signal, deadline), stop.signal);
        } catch (e) {
          if (e instanceof ToolError || isErrno(e))
            throw e;
          __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("a write to a memory file failed", {
            path: rel,
            memory_store_id: store.memoryStoreId,
            error: String(e)
          });
          throw new ToolError(e instanceof FileStoreError ? `${NOT_SAVED}: the path ${e.reason}` : e instanceof ConflictError ? `${NOT_SAVED}: ${reasonOf(e)}. Read the file again before you retry.` : is4xx(e) ? `${NOT_SAVED}: ${reasonOf(e)}` : deadline.aborted ? `${NOT_CONFIRMED}: no answer within ${MEMORY_FLUSH_TIMEOUT_MS / 1e3} seconds` : `${NOT_CONFIRMED}: ${reasonOf(e)}`);
        } finally {
          for (const cleanup of unlink)
            cleanup();
        }
      });
      return true;
    }
    /**
     * Uploads the changed files, waiting at most `UPLOAD_AFTER_COMMAND_TIMEOUT_MS`, and returns a note
     * for the agent that lists the files that are still not saved, once for each content and reason.
     * Never throws.
     * @internal
     */
    async saveChangedFiles(opts) {
      let unsaved = await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_findUnsaved).call(this);
      if (unsaved.some((file) => !__classPrivateFieldGet(this, _SessionMemoryStores_unsaved, "f").has(JSON.stringify(file)))) {
        await withDeadline(UPLOAD_AFTER_COMMAND_TIMEOUT_MS, async (deadline) => {
          const stop = new AbortController();
          const unlink = [linkAbort(opts.signal, stop), linkAbort(deadline, stop)];
          const flush = async () => {
            await Promise.all(__classPrivateFieldGet(this, _SessionMemoryStores_stores, "f").map((store) => __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_flushStore).call(this, store, stop.signal, deadline, { alwaysList: false })));
            unsaved = await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_findUnsaved).call(this);
          };
          await opts.inTurn(flush, stop.signal).catch(() => {
          });
          for (const cleanup of unlink)
            cleanup();
        });
      }
      const fresh = unsaved.filter((file) => !__classPrivateFieldGet(this, _SessionMemoryStores_unsaved, "f").get(JSON.stringify(file))).sort((a, b) => a.file < b.file ? -1 : 1);
      const later = fresh.splice(MAX_FILES_IN_NOTE);
      if (!opts.signal?.aborted) {
        __classPrivateFieldSet(this, _SessionMemoryStores_unsaved, new Map(unsaved.map((file) => [JSON.stringify(file), true])), "f");
        for (const file of later)
          __classPrivateFieldGet(this, _SessionMemoryStores_unsaved, "f").set(JSON.stringify(file), false);
      }
      if (fresh.length === 0)
        return void 0;
      const lines = fresh.map(({ file, why }) => `${file}: ${why ?? "not uploaded yet, and the upload will be tried again"}`);
      if (later.length > 0)
        lines.push(`and ${later.length} more files, which the next bash results list`);
      return "[These memory files are not saved, so each one is the only copy of its current content, including anything you merged into it from files you deleted. That content is lost if the session ends first. Each line says why. Fix what you can, for example by splitting a file that is too large. A file is listed again only if it or its reason changes.\n" + lines.join("\n") + "]";
    }
    async flushWrites(signal, deadline = signal) {
      await Promise.all(__classPrivateFieldGet(this, _SessionMemoryStores_stores, "f").map((store) => __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_flushStore).call(this, store, signal, deadline)));
    }
    /**
     * Remove every store directory that {@link SessionMemoryStores.download}
     * created. Pre-existing directories are left alone — that is
     * {@link FileStore.dispose}'s own rule. A folder that fails the marker
     * check is kept too — sync left it as found, so must dispose.
     */
    async dispose() {
      for (const store of __classPrivateFieldGet(this, _SessionMemoryStores_stores, "f")) {
        const root = store.files.root();
        try {
          const scan = await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_scanMarker).call(this, store);
          if (!scan.markerOk && Object.keys(scan.files).length > 0) {
            __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn(`${scan.distrustReason}; leaving the memory store folder on disk`, {
              root: root.path,
              memory_store_id: store.memoryStoreId
            });
            continue;
          }
          await store.files.dispose();
        } catch (e) {
          if (!(e instanceof FileStoreError) && !isErrno(e))
            throw e;
          __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("failed to remove the memory store folder", {
            root: store.files.root().path,
            memory_store_id: store.memoryStoreId,
            error: String(e)
          });
          continue;
        }
        if (root.removedOnDispose) {
          __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").info("removed memory store dir", {
            dest: root.path,
            memory_store_id: store.memoryStoreId
          });
        }
      }
    }
  }
  _SessionMemoryStores_client = /* @__PURE__ */ new WeakMap(), _SessionMemoryStores_workdir = /* @__PURE__ */ new WeakMap(), _SessionMemoryStores_syncIntervalMs = /* @__PURE__ */ new WeakMap(), _SessionMemoryStores_syncDeletions = /* @__PURE__ */ new WeakMap(), _SessionMemoryStores_log = /* @__PURE__ */ new WeakMap(), _SessionMemoryStores_lastSyncAt = /* @__PURE__ */ new WeakMap(), _SessionMemoryStores_finished = /* @__PURE__ */ new WeakMap(), _SessionMemoryStores_stores = /* @__PURE__ */ new WeakMap(), _SessionMemoryStores_unsaved = /* @__PURE__ */ new WeakMap(), _SessionMemoryStores_instances = /* @__PURE__ */ new WeakSet(), _SessionMemoryStores_storeRoot = function _SessionMemoryStores_storeRoot2(resource) {
    if (resource.mount_path) {
      if (!isPathLegal(resource.mount_path)) {
        throw new SessionMemoryError(`memory store mount_path is not a clean absolute path: ${JSON.stringify(resource.mount_path)} (memory_store_id=${resource.memory_store_id})`);
      }
      return resource.mount_path;
    }
    return path.join(__classPrivateFieldGet(this, _SessionMemoryStores_workdir, "f"), "memory", resource.name || resource.memory_store_id);
  }, _SessionMemoryStores_scanMarker = async function _SessionMemoryStores_scanMarker2(store) {
    const startedAt = performance.now();
    const local = await store.files.hashtree();
    for (const [rel, missingAt] of store.toRestore) {
      if (missingAt < startedAt && rel in local)
        store.toRestore.delete(rel);
    }
    const marker = local[MARKER_PATH];
    for (const rel of Object.keys(local).filter(isMarker))
      delete local[rel];
    if (marker === markerSha(store.memoryStoreId)) {
      return { files: local, markerOk: true, distrustReason: null };
    }
    return {
      files: local,
      markerOk: false,
      distrustReason: marker !== void 0 ? "the marker file does not match this store" : "the marker file is gone"
    };
  }, _SessionMemoryStores_syncStore = async function _SessionMemoryStores_syncStore2(store, final, signal, deadline = final ? signal : void 0) {
    try {
      const scan = await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_scanMarker).call(this, store);
      const local = scan.files;
      if (!scan.markerOk) {
        if (Object.keys(local).length > 0) {
          __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn(`${scan.distrustReason}; leaving the memory store folder as found and not syncing`, {
            root: store.files.root().path,
            memory_store_id: store.memoryStoreId
          });
          return;
        }
        await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_recover).call(this, store, "the folder or its marker is gone", signal);
        return;
      }
      const remote = await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_listAndSettle).call(this, store, signal);
      if (Object.keys(local).length === 0 && store.baseline.size > 1) {
        await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_recover).call(this, store, "every memory file is gone at once", signal);
        return;
      }
      const deletes = new DeletePass(__classPrivateFieldGet(this, _SessionMemoryStores_syncDeletions, "f"), Math.max(DELETE_CAP_FLOOR, Math.min(DELETE_CAP_CEILING, Math.floor(store.baseline.size / 4))), final);
      const pulls = [];
      for (const [rel, { sha }] of store.uploadErrors) {
        if (store.refusedShas.get(rel) !== sha)
          store.uploadErrors.delete(rel);
      }
      const paths = [.../* @__PURE__ */ new Set([...remote.keys(), ...Object.keys(local), ...store.baseline.keys()])].sort();
      for (const rel of paths) {
        signal?.throwIfAborted();
        const sha = await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_syncPath).call(this, store, rel, remote.get(rel), local[rel], pulls, deletes, signal, deadline);
        if (sha !== void 0)
          store.baseline.set(rel, sha);
        else
          store.baseline.delete(rel);
      }
      await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_pullAll).call(this, store, pulls, signal);
      if (deletes.suppressed > 0) {
        __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").debug("remote deletes are disabled; locally deleted memories stay on the server", {
          count: deletes.suppressed,
          memory_store_id: store.memoryStoreId
        });
      }
      if (deletes.capped > 0) {
        __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn(`delete cap reached: ${deletes.mode === "log_only" ? "would send" : "sent"} ${deletes.attempted} deletes, held ${deletes.capped} for later syncs`, { memory_store_id: store.memoryStoreId });
      }
    } catch (e) {
      if (signal?.aborted)
        return;
      __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("memory sync failed", { memory_store_id: store.memoryStoreId, error: String(e) });
    }
  }, _SessionMemoryStores_save = async function _SessionMemoryStores_save2(store, rel, content, replacing, signal, deadline) {
    if (!store.baseline.has(rel))
      rel = await pathOnDisk(store.folder, rel);
    if (isMarker(rel)) {
      throw new ToolError(`${NOT_SAVED}: this file marks the folder as a memory store.`);
    }
    if (rel.includes("\\"))
      throw new ToolError(`${NOT_SAVED}: a path with a backslash cannot sync.`);
    if (await store.files.hashFile(MARKER_PATH) !== markerSha(store.memoryStoreId)) {
      throw new ToolError(`${NOT_SAVED}: the folder cannot sync without its original ${MARKER_PATH} file.`);
    }
    const shaOnDisk = await store.files.hashFile(rel);
    if (replacing !== void 0 && shaOnDisk !== sha256(replacing)) {
      throw new ToolError(`${NOT_SAVED}: the file changed in the meantime. Read it again before you retry.`);
    }
    if (store.sentShas.has(rel))
      await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_listAndSettle).call(this, store, signal);
    const existing = lastSynced(store, rel);
    store.shasBeforeWrite.set(rel, shaOnDisk);
    let sha;
    try {
      sha = await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_send).call(this, store, rel, content, existing, deadline).catch((e) => {
        if (existing && isStatus(e, 404))
          return __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_send).call(this, store, rel, content, void 0, deadline);
        throw e;
      });
    } catch (e) {
      if (!(e instanceof ConflictError))
        throw e;
      sha = sha256(content);
      if ((await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_listAndSettle).call(this, store, signal)).get(rel)?.content_sha256 !== sha)
        throw e;
    }
    store.sentShas.set(rel, /* @__PURE__ */ new Set([sha]));
    const executable = await fs.promises.lstat(path.join(store.files.root().path, rel)).then(({ mode }) => (mode & fs.constants.S_IXUSR) !== 0, () => false);
    if (!await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_write).call(this, store, rel, content, { executable })) {
      throw new ToolError("the memory store saved this, but the file could not be written.");
    }
    store.baseline.set(rel, sha);
    store.sentShas.delete(rel);
  }, _SessionMemoryStores_findUnsaved = async function _SessionMemoryStores_findUnsaved2() {
    const unsaved = [];
    for (const store of __classPrivateFieldGet(this, _SessionMemoryStores_stores, "f")) {
      const root = store.files.root().path;
      const files = await store.files.hashtree().catch(() => void 0);
      if (!files) {
        unsaved.push({ file: root, why: "the folder or a file in it cannot be read, so it cannot sync" });
        continue;
      }
      for (const [rel, sha] of Object.entries(files)) {
        if (sha === store.baseline.get(rel) || isMarker(rel))
          continue;
        const error = store.uploadErrors.get(rel);
        const why = store.readOnly ? "the memory store is read-only" : files[MARKER_PATH] !== markerSha(store.memoryStoreId) ? `the folder cannot sync without its original ${MARKER_PATH} file` : rel.includes("\\") ? "a path with a backslash cannot sync" : error?.sha === sha ? error.why : void 0;
        unsaved.push({ file: path.join(root, rel), sha, why });
      }
    }
    return unsaved;
  }, _SessionMemoryStores_flushStore = async function _SessionMemoryStores_flushStore2(store, signal, deadline, { alwaysList } = { alwaysList: true }) {
    const dirty = /* @__PURE__ */ new Map();
    const unsent = /* @__PURE__ */ new Set();
    const push = async () => {
      if (store.readOnly)
        return;
      const scan = await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_scanMarker).call(this, store);
      if (!scan.markerOk) {
        __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn(`${scan.distrustReason}; not uploading anything from the memory store folder`, {
          root: store.files.root().path,
          memory_store_id: store.memoryStoreId
        });
        return;
      }
      for (const [rel, sha] of Object.entries(scan.files)) {
        const changed = sha !== store.baseline.get(rel) || store.sentShas.has(rel);
        if (changed && store.refusedShas.get(rel) !== sha) {
          dirty.set(rel, sha);
          unsent.add(rel);
        }
      }
      if (dirty.size === 0 || signal?.aborted)
        return;
      const hasFailedUpload = () => [...dirty.keys()].some((rel) => store.sentShas.has(rel));
      const mustList = alwaysList || hasFailedUpload();
      const remote = mustList ? await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_listAndSettle).call(this, store, signal) : void 0;
      const uploads = [];
      for (const rel of [...dirty.keys()].sort()) {
        const localSha = dirty.get(rel);
        const baseSha = store.baseline.get(rel);
        const existing = remote ? remote.get(rel) : lastSynced(store, rel);
        if (localSha === baseSha) {
          unsent.delete(rel);
          continue;
        }
        if (existing !== void 0 && existing.content_sha256 === localSha) {
          store.baseline.set(rel, existing.content_sha256);
          unsent.delete(rel);
          continue;
        }
        if (existing !== void 0 && existing.content_sha256 !== baseSha) {
          __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("memory changed both locally and remotely; the flush leaves the remote version", {
            path: rel,
            memory_store_id: store.memoryStoreId
          });
          store.uploadErrors.set(rel, { sha: localSha, why: CHANGED_BY_ANOTHER_SESSION });
          __classPrivateFieldSet(this, _SessionMemoryStores_lastSyncAt, -Infinity, "f");
          unsent.delete(rel);
          continue;
        }
        uploads.push([rel, localSha, existing]);
      }
      await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_uploadAll).call(this, store, uploads, unsent, signal, deadline);
      if (!mustList && hasFailedUpload())
        await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_flushStore2).call(this, store, signal, deadline);
    };
    try {
      await settledOrAborted(push(), deadline);
      if (signal?.aborted && unsent.size > 0) {
        __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn(`memory flush cut off part-way; ${unsent.size} of ${dirty.size} changed files had not finished uploading`, { memory_store_id: store.memoryStoreId });
      }
    } catch (e) {
      __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("memory flush failed", { memory_store_id: store.memoryStoreId, error: String(e) });
    }
  }, _SessionMemoryStores_recover = /** Rebuild a destroyed folder from the server; sends no deletes, no uploads. */
  async function _SessionMemoryStores_recover2(store, reason, signal) {
    __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn(`${reason}; re-downloading the memory store folder instead of syncing`, {
      root: store.files.root().path,
      memory_store_id: store.memoryStoreId
    });
    await store.files.createRoot();
    await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_stampAndPull).call(this, store, { signal, timeout: REQUEST_TIMEOUT_MS });
  }, _SessionMemoryStores_listAndSettle = /**
   * List the store by path, and add the uploads that it saved without a response to the baseline.
   * The file that a failed `writeFile` left is older than its upload, so the next sync must pull
   * that upload: its record stays until the file changes.
   */
  async function _SessionMemoryStores_listAndSettle2(store, signal) {
    const remote = /* @__PURE__ */ new Map();
    const options = { signal, timeout: REQUEST_TIMEOUT_MS };
    for await (const [rel, item] of __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_listMemories).call(this, store.memoryStoreId, "basic", options)) {
      signal?.throwIfAborted();
      remote.set(rel, item);
    }
    store.ids = new Map([...remote].map(([rel, item]) => [rel, item.id]));
    for (const [rel, shas] of store.sentShas) {
      const sha = remote.get(rel)?.content_sha256;
      if (sha !== void 0 && shas.has(sha)) {
        const shaBefore = store.shasBeforeWrite.get(rel);
        if (shaBefore !== void 0) {
          const shaNow = await store.files.hashFile(rel).catch(() => null);
          if (shaNow === null || shaNow === shaBefore) {
            store.sentShas.set(rel, /* @__PURE__ */ new Set([sha]));
            continue;
          }
        }
        store.baseline.set(rel, sha);
      }
      store.sentShas.delete(rel);
    }
    return remote;
  }, _SessionMemoryStores_stampAndPull = /**
   * Write the marker, then pull every remote memory. Baseline is cleared
   * first so a failed write never leaves an entry whose file is not on disk.
   * Every memory is needed here, so the listing carries the content — pages
   * cost far fewer round-trips than a request per memory.
   */
  async function _SessionMemoryStores_stampAndPull2(store, options) {
    store.baseline = /* @__PURE__ */ new Map();
    store.sentShas.clear();
    store.pendingDeletes.clear();
    store.toRestore.clear();
    await store.files.put(MARKER_PATH, `version ${MARKER_VERSION}
${store.memoryStoreId}`);
    for await (const [rel, item] of __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_listMemories).call(this, store.memoryStoreId, "full", options)) {
      store.ids.set(rel, item.id);
      if (await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_write).call(this, store, rel, item.content ?? "")) {
        store.baseline.set(rel, item.content_sha256);
      }
    }
  }, _SessionMemoryStores_syncPath = /**
   * Reconcile one path. Returns the sha to record in the baseline, or
   * `undefined` to drop the path from it.
   *
   * `pulls` is an output: when the remote version should be written to disk,
   * this appends `[rel, remote]` to it instead of writing — `rel` is the
   * file to write, `remote` the listed memory whose content `#pullAll` will
   * fetch and write there.
   */
  async function _SessionMemoryStores_syncPath2(store, rel, remote, localSha, pulls, deletes, signal, deadline) {
    const baseSha = store.baseline.get(rel);
    if (localSha !== void 0)
      store.pendingDeletes.delete(rel);
    if (!remote) {
      if (localSha === void 0) {
        store.pendingDeletes.delete(rel);
        return void 0;
      }
      if (baseSha !== void 0) {
        if (localSha === baseSha) {
          const fresh = await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_removeLocal).call(this, store, rel, baseSha);
          if (fresh === void 0)
            return void 0;
          if (fresh === baseSha)
            return baseSha;
          localSha = fresh;
        }
        if (store.readOnly) {
          __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("memory deleted remotely but edited locally; keeping the file, which a read-only store cannot push", { path: rel, memory_store_id: store.memoryStoreId });
        } else if (store.refusedShas.get(rel) !== localSha) {
          __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").info("memory deleted remotely but edited locally; re-creating it from the file", {
            path: rel,
            memory_store_id: store.memoryStoreId
          });
        }
      }
      if (store.readOnly)
        return void 0;
      if (store.refusedShas.get(rel) === localSha)
        return void 0;
      return await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_upload).call(this, store, rel, localSha, void 0, deadline);
    }
    const remoteSha = remote.content_sha256;
    const remoteChanged = remoteSha !== baseSha;
    const locallyEdited = localSha !== void 0 && localSha !== baseSha && localSha !== remoteSha;
    const localChanged = !store.readOnly && locallyEdited;
    if (localSha === void 0 && baseSha !== void 0) {
      if (remoteChanged) {
        __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("memory deleted locally but changed remotely; restoring the remote version", {
          path: rel,
          memory_store_id: store.memoryStoreId
        });
      }
      if (remoteChanged || store.toRestore.has(rel)) {
        store.pendingDeletes.delete(rel);
        pulls.push([rel, remote]);
      } else if (!store.readOnly) {
        return await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_corroboratedDelete).call(this, store, rel, remote, baseSha, deletes, signal);
      }
      return baseSha;
    }
    if (remoteChanged) {
      if (localSha === remoteSha)
        return remoteSha;
      if (locallyEdited) {
        __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("memory changed both locally and remotely; keeping the remote version", {
          path: rel,
          memory_store_id: store.memoryStoreId
        });
      }
      pulls.push([rel, remote]);
      return baseSha;
    }
    if (localChanged) {
      if (store.refusedShas.get(rel) === localSha)
        return remoteSha;
      return await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_upload).call(this, store, rel, localSha, remote, deadline) ?? remoteSha;
    }
    return remoteSha;
  }, _SessionMemoryStores_removeLocal = /**
   * Remove the file for a memory the server no longer has, if it still holds
   * `expectSha`. Returns `undefined` when the file is gone from disk,
   * `expectSha` when it must stay in the baseline (I/O error), or the file's
   * fresh sha when it was edited since the scan.
   */
  async function _SessionMemoryStores_removeLocal2(store, rel, expectSha) {
    let freshSha;
    try {
      freshSha = await store.files.hashFile(rel);
    } catch (e) {
      if (!(e instanceof FileStoreError) && !isErrno(e))
        throw e;
      return expectSha;
    }
    if (freshSha === null)
      return void 0;
    if (freshSha !== expectSha)
      return freshSha;
    try {
      await store.files.remove(rel);
    } catch (e) {
      if (!(e instanceof FileStoreError) && !isErrno(e))
        throw e;
      __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("failed to remove memory deleted remotely", {
        path: rel,
        memory_store_id: store.memoryStoreId,
        error: String(e)
      });
      return expectSha;
    }
    return void 0;
  }, _SessionMemoryStores_write = /**
   * Write a memory's content to disk; `false` (and a warning) on failure.
   *
   * A `..` component in the wire path reaches here as {@link FileStoreError} —
   * that is the escape guard.
   */
  async function _SessionMemoryStores_write2(store, rel, content, opts) {
    try {
      const { files } = store;
      if (await isSameFile(files.resolveUnderRoot(rel), files.resolveUnderRoot(MARKER_PATH))) {
        throw new FileStoreError("is the file that marks the folder as a memory store", rel);
      }
      await files.put(rel, content, opts);
    } catch (e) {
      if (!(e instanceof FileStoreError) && !isErrno(e))
        throw e;
      __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("failed to write memory", {
        path: rel,
        memory_store_id: store.memoryStoreId,
        error: String(e)
      });
      return false;
    }
    return true;
  }, _SessionMemoryStores_pullAll = /**
   * Fetch and write the given memories, {@link FETCH_CONCURRENCY} at a time.
   *
   * The sync's content pass: the listing carried no content, so each memory
   * is fetched individually and written as it arrives. On success the path's
   * baseline advances; on a failed fetch or write the old entry stays and the
   * next sync retries. A 404 means the memory was deleted after the listing —
   * the next sync reconciles it.
   */
  async function _SessionMemoryStores_pullAll2(store, pulls, signal) {
    if (pulls.length === 0)
      return;
    const pullOne = async (rel, listed) => {
      let item;
      try {
        item = checkJSON(await __classPrivateFieldGet(this, _SessionMemoryStores_client, "f").beta.memoryStores.memories.retrieve(listed.id, { memory_store_id: store.memoryStoreId, view: "full" }, { signal, timeout: REQUEST_TIMEOUT_MS }));
      } catch (e) {
        if (isStatus(e, 404))
          return;
        __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("failed to fetch memory content", {
          path: rel,
          memory_store_id: store.memoryStoreId,
          error: String(e)
        });
        return;
      }
      if (await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_write).call(this, store, rel, item.content ?? "")) {
        store.baseline.set(rel, item.content_sha256);
        store.toRestore.delete(rel);
      }
    };
    const queue = pulls[Symbol.iterator]();
    const worker = async () => {
      for (const [rel, listed] of queue)
        await pullOne(rel, listed);
    };
    await Promise.all(Array.from({ length: Math.min(FETCH_CONCURRENCY, pulls.length) }, worker));
  }, _SessionMemoryStores_uploadAll = /**
   * Upload the given files, {@link UPLOAD_CONCURRENCY} at a time, taking each
   * path off `unsent` as its upload returns, until `signal` aborts.
   */
  async function _SessionMemoryStores_uploadAll2(store, uploads, unsent, signal, deadline) {
    const queue = uploads[Symbol.iterator]();
    const worker = async () => {
      for (const [rel, localSha, existing] of queue) {
        if (signal?.aborted)
          return;
        const sha = await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_upload).call(this, store, rel, localSha, existing, deadline);
        if (sha !== void 0)
          store.baseline.set(rel, sha);
        if (!deadline?.aborted)
          unsent.delete(rel);
      }
    };
    await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, uploads.length) }, worker));
  }, _SessionMemoryStores_listMemories = /**
   * The store's memories keyed by relative path (the wire path's leading `/`
   * stripped — `#send` re-prefixes it) — `basic` view (shas, no content) at
   * {@link LIST_PAGE_SIZE} per page unless the caller needs `full` pages.
   * `memory_prefix` rollups and the reserved marker path are skipped.
   */
  async function* _SessionMemoryStores_listMemories2(memoryStoreId, view, options) {
    const limit = view === "basic" ? LIST_PAGE_SIZE : FULL_LIST_PAGE_SIZE;
    const { memories } = __classPrivateFieldGet(this, _SessionMemoryStores_client, "f").beta.memoryStores;
    const firstPage = await memories.list(memoryStoreId, { view, limit }, options);
    for await (const page of firstPage.iterPages()) {
      checkJSON(page["body"]);
      for (const item of page.data) {
        if (item.type !== "memory")
          continue;
        const rel = item.path.replace(/^\/+/, "");
        if (isMarker(rel)) {
          __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("the server listed the reserved marker path; skipping", {
            path: item.path,
            memory_store_id: memoryStoreId
          });
          continue;
        }
        yield [rel, item];
      }
    }
  }, _SessionMemoryStores_upload = /**
   * Push one local file; `undefined` keeps the old baseline so the next pass retries.
   *
   * A refusal the server would repeat (400/413, the utf-8 gate) enters
   * `refusedShas`: warned once, retried only after the file changes.
   */
  async function _SessionMemoryStores_upload2(store, rel, localSha, existing, deadline) {
    try {
      const data = await store.files.get(rel);
      if (data === null)
        return void 0;
      store.shasBeforeWrite.delete(rel);
      const content = new TextDecoder("utf-8", { ignoreBOM: true }).decode(data);
      return await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_send).call(this, store, rel, content, existing, deadline);
    } catch (e) {
      if (existing && isStatus(e, 404)) {
        return await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_upload2).call(this, store, rel, localSha, void 0, deadline);
      }
      const permanent = e instanceof FileStoreError || isStatus(e, 400) || isStatus(e, 413);
      if (e instanceof FileStoreError) {
        store.uploadErrors.set(rel, { sha: localSha, why: `the file ${e.reason}` });
      } else if (e instanceof APIError && is4xx(e) && !isStatus(e, 408) && !isStatus(e, 429)) {
        store.uploadErrors.set(rel, { sha: localSha, why: e.apiMessage || `status ${e.status}` });
      }
      if (existing && isStatus(e, 409)) {
        __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("memory changed both locally and remotely; the upload was refused and the local edit loses", {
          path: rel,
          memory_store_id: store.memoryStoreId
        });
      } else if (permanent && localSha !== void 0) {
        store.refusedShas.set(rel, localSha);
        __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("the server rejected this memory file, so it stays un-synced until its content changes", { path: rel, memory_store_id: store.memoryStoreId, rejection: String(e) });
      } else {
        __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("failed to upload memory", {
          path: rel,
          memory_store_id: store.memoryStoreId,
          error: String(e)
        });
      }
      return void 0;
    }
  }, _SessionMemoryStores_send = /**
   * Only time aborts the request, because the server can still save an aborted
   * one after the next pass has listed the store.
   */
  async function _SessionMemoryStores_send2(store, rel, content, existing, deadline) {
    const sha = sha256(content);
    const unsettled = store.sentShas.get(rel) ?? /* @__PURE__ */ new Set();
    store.sentShas.set(rel, unsettled.add(sha));
    const { memories } = __classPrivateFieldGet(this, _SessionMemoryStores_client, "f").beta.memoryStores;
    const send = (signal) => existing ? memories.update(existing.id, {
      memory_store_id: store.memoryStoreId,
      content,
      precondition: { type: "content_sha256", content_sha256: existing.content_sha256 }
    }, { signal }) : memories.create(store.memoryStoreId, { path: "/" + rel, content }, { signal });
    let item;
    try {
      item = checkJSON(await withDeadline(MEMORY_FLUSH_TIMEOUT_MS, send, deadline));
    } catch (e) {
      if (isStatus(e, 400) || isStatus(e, 413))
        unsettled.delete(sha);
      if (unsettled.size === 0)
        store.sentShas.delete(rel);
      throw e;
    }
    store.refusedShas.delete(rel);
    store.sentShas.delete(rel);
    store.ids.set(rel, item.id);
    return item.content_sha256;
  }, _SessionMemoryStores_corroboratedDelete = /** Send the server delete only after the wait, the cap, and a fresh re-check all clear. */
  async function _SessionMemoryStores_corroboratedDelete2(store, rel, remote, baseSha, deletes, signal) {
    if (deletes.mode === "disabled") {
      deletes.suppressed++;
      return baseSha;
    }
    let firstAbsent = store.pendingDeletes.get(rel);
    if (firstAbsent === void 0) {
      firstAbsent = performance.now();
      store.pendingDeletes.set(rel, firstAbsent);
    }
    if (!deletes.waiveWindow && performance.now() - firstAbsent < DELETE_CORROBORATION_MS) {
      return baseSha;
    }
    let markerOk;
    let stillAbsent;
    try {
      markerOk = await store.files.hashFile(MARKER_PATH) === markerSha(store.memoryStoreId);
      stillAbsent = await store.files.hashFile(rel) === null;
    } catch (e) {
      if (!(e instanceof FileStoreError) && !isErrno(e))
        throw e;
      markerOk = stillAbsent = false;
    }
    if (!markerOk)
      return baseSha;
    if (!stillAbsent) {
      store.pendingDeletes.delete(rel);
      return baseSha;
    }
    if (!deletes.takeSlot())
      return baseSha;
    if (deletes.mode === "log_only") {
      __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").info("log-only: sync would delete this memory on the server", {
        path: rel,
        memory_store_id: store.memoryStoreId
      });
      return baseSha;
    }
    const sha = await __classPrivateFieldGet(this, _SessionMemoryStores_instances, "m", _SessionMemoryStores_deleteRemote).call(this, store, rel, remote, baseSha, signal);
    if (sha === void 0) {
      store.pendingDeletes.delete(rel);
    }
    return sha;
  }, _SessionMemoryStores_deleteRemote = async function _SessionMemoryStores_deleteRemote2(store, rel, remote, baseSha, signal) {
    try {
      await __classPrivateFieldGet(this, _SessionMemoryStores_client, "f").beta.memoryStores.memories.delete(remote.id, { memory_store_id: store.memoryStoreId, expected_content_sha256: baseSha }, { signal, timeout: REQUEST_TIMEOUT_MS });
    } catch (e) {
      if (isStatus(e, 404))
        return void 0;
      if (isStatus(e, 409) || isStatus(e, 412)) {
        __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("memory deleted locally but changed remotely; keeping the remote version", {
          path: rel,
          memory_store_id: store.memoryStoreId
        });
      } else {
        __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").warn("failed to delete memory", {
          path: rel,
          memory_store_id: store.memoryStoreId,
          error: String(e)
        });
      }
      return baseSha;
    }
    __classPrivateFieldGet(this, _SessionMemoryStores_log, "f").info("propagated local deletion", { path: rel, memory_store_id: store.memoryStoreId });
    return void 0;
  };
  return SessionMemoryStores2;
})();
function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf-8").digest("hex");
}
async function pathOnDisk(root, rel) {
  const names = rel.split("/");
  for (const [depth, name] of names.entries()) {
    const dir = path.join(root, ...names.slice(0, depth));
    if (name === "" || await fileID(path.join(dir, name)) === "missing")
      break;
    const listed = await fs.promises.readdir(dir);
    if (listed.includes(name))
      continue;
    const candidates = [...listed.filter((other) => fold(other) === fold(name)), ...listed];
    let same;
    for (const other of candidates) {
      if (await isSameFile(path.join(dir, other), path.join(dir, name))) {
        same = other;
        break;
      }
    }
    if (same === void 0)
      throw new ToolError(`${NOT_SAVED}: the folder does not list this file.`);
    names[depth] = same;
  }
  return names.join("/");
}
function lastSynced(store, rel) {
  const id = store.ids.get(rel);
  const sha = store.baseline.get(rel);
  return id !== void 0 && sha !== void 0 ? { id, content_sha256: sha } : void 0;
}
function reasonOf(e) {
  return e instanceof APIError && e.apiMessage || castToError(e).message;
}
function isErrno(e) {
  return typeof e === "object" && e !== null && typeof e.code === "string";
}

// node_modules/@anthropic-ai/sdk/tools/agent-toolset/node.mjs
var _BashSession_process;
var _BashSession_savedOutput;
var _BashProcess_instances;
var _BashProcess_proc;
var _BashProcess_group;
var _BashProcess_watchdog;
var _BashProcess_state;
var _BashProcess_running;
var _BashProcess_onExit;
var _BashProcess_killGroup;
var _RunningCommand_sentinel;
var _RunningCommand_streams;
var _CommandStream_instances;
var _CommandStream_sentinel;
var _CommandStream_held;
var _CommandStream_rest;
var _CommandStream_keep;
var _SavedOutput_liveDirs;
var _SavedOutput_dir;
var _SavedOutput_pending;
var _Shell_ctx;
var _Shell_savedOutput;
var _Shell_process;
var _LineRangeCollector_instances;
var _LineRangeCollector_filePath;
var _LineRangeCollector_startLine;
var _LineRangeCollector_endLine;
var _LineRangeCollector_start;
var _LineRangeCollector_end;
var _LineRangeCollector_limit;
var _LineRangeCollector_line;
var _LineRangeCollector_collected;
var _LineRangeCollector_collectedBytes;
var _LineRangeCollector_collect;
var _LineRangeCollector_overLimitError;
var fs3 = fs.promises;
var BASH_OUTPUT_LIMIT = 3e4;
var BASH_SAVED_OUTPUT_BYTES = 32 * 1024 * 1024;
var BASH_TIMEOUT_MS = 295e3;
var BASH_EXIT_DRAIN_MS = 200;
var DEFAULT_MAX_FILE_BYTES = 256 * 1024;
var DEFAULT_MAX_READ_BYTES = 11e4;
var DEFAULT_MAX_IMAGE_BASE64_BYTES = 5 * 1024 * 1024;
var DEFAULT_MAX_PDF_BYTES = 20 * 1024 * 1024;
var MEDIA_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".pdf"];
var READ_STREAM_CHUNK_BYTES = 64 * 1024;
var NEWLINE = Buffer.from("\n");
var GREP_OUTPUT_LIMIT = 100 * 1024;
var GREP_TIMEOUT_MS = 6e4;
var GREP_MAX_LINE_LENGTH = 2e3;
var GREP_BATCH_LINES = 1e3;
var GREP_MAX_SEARCHES = 4;
var GLOB_RESULT_LIMIT = 200;
var BashTimeoutError = /* @__PURE__ */ (() => {
  class BashTimeoutError2 extends AnthropicError {
    constructor(timeoutMs) {
      super(`bash command timed out after ${timeoutMs}ms`);
      this.timeoutMs = timeoutMs;
    }
  }
  BashTimeoutError2._errorName = "BashTimeoutError";
  return BashTimeoutError2;
})();
var ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
var fsGlob = fs3.glob;
function rejectUnrestrictedPaths(value) {
  if (value === void 0)
    return;
  throw new AnthropicError("The `unrestrictedPaths` option you passed to the agent toolset (AgentToolContext) is no longer supported. The toolset's file tools (read, write, edit, glob, grep) are now always confined to the working directory plus the directories listed in `allowedRoots`. Remove `unrestrictedPaths` from your context; to let the file tools reach any other directory, add it to `allowedRoots`.");
}
function betaAgentToolset20260401(ctx) {
  return [
    betaBashTool(ctx),
    betaReadTool(ctx),
    betaWriteTool(ctx),
    betaEditTool(ctx),
    betaGlobTool(ctx),
    betaGrepTool(ctx)
  ];
}
async function resolvePath(ctx, p) {
  rejectUnrestrictedPaths(ctx.unrestrictedPaths);
  return confineToRoot(ctx.workdir, p, { allowedRoots: ctx.allowedRoots ?? [] });
}
async function readOnlyRootFor(ctx, target) {
  for (const dir of savedOutputDirs(ctx))
    if (await isInside(dir, target))
      return dir;
  return containingRoot(ctx.readOnlyRoots ?? [], target, isInside);
}
async function resolveReadablePath(ctx, p) {
  const real = await canonicalize(path.resolve(ctx.workdir, p)).catch(() => void 0);
  if (real !== void 0 && [...savedOutputDirs(ctx)].some((dir) => isWithin(dir, real)))
    return real;
  return resolvePath(ctx, p);
}
function refusedBy(tool, resolved) {
  return resolved.catch((e) => {
    throw e instanceof ToolError ? new ToolError(`${tool}: ${e.message}`) : e;
  });
}
var savedOutputDirsByContext = /* @__PURE__ */ new WeakMap();
function savedOutputDirs(ctx) {
  let dirs = savedOutputDirsByContext.get(ctx);
  if (!dirs)
    savedOutputDirsByContext.set(ctx, dirs = /* @__PURE__ */ new Set());
  return dirs;
}
var BashSession = /* @__PURE__ */ (() => {
  class BashSession2 {
    constructor(dir, env) {
      _BashSession_process.set(this, void 0);
      _BashSession_savedOutput.set(this, new SavedOutput(/* @__PURE__ */ new Set()));
      __classPrivateFieldSet(this, _BashSession_process, new BashProcess(dir, env), "f");
    }
    /** Whether the underlying shell process has exited. */
    get closed() {
      return __classPrivateFieldGet(this, _BashSession_process, "f").closed;
    }
    /**
     * Runs `command`, for at most 295 seconds by default. A timeout or an abort kills the shell and its
     * background jobs. Output over 30,000 characters is cut, and ends with the path of a file that has the rest.
     */
    async exec(command, opts = {}) {
      const { timeoutMs = BASH_TIMEOUT_MS, signal } = opts;
      const { output, exitCode, timedOut } = await __classPrivateFieldGet(this, _BashSession_process, "f").run(command, {
        timeoutMs,
        signal,
        savedOutput: __classPrivateFieldGet(this, _BashSession_savedOutput, "f")
      });
      if (timedOut)
        throw new BashTimeoutError(timeoutMs);
      return { output, exitCode };
    }
    /** Kills the shell and its background jobs. */
    close() {
      __classPrivateFieldGet(this, _BashSession_process, "f").close();
      void __classPrivateFieldGet(this, _BashSession_savedOutput, "f").remove();
    }
  }
  _BashSession_process = /* @__PURE__ */ new WeakMap(), _BashSession_savedOutput = /* @__PURE__ */ new WeakMap();
  return BashSession2;
})();
var BASH_SETUP = "exec 10>&- 11>&-; { exec 30>&10 31>&11; } >/dev/null 2>&1; exec >/dev/null 2>&1; command printf '\\0' >&31\n";
var BashProcess = /* @__PURE__ */ (() => {
  class BashProcess2 {
    constructor(dir, env = scrubbedShellEnv()) {
      _BashProcess_instances.add(this);
      _BashProcess_proc.set(this, void 0);
      _BashProcess_group.set(this, void 0);
      _BashProcess_watchdog.set(this, void 0);
      _BashProcess_state.set(this, "live");
      _BashProcess_running.set(this, void 0);
      __classPrivateFieldSet(this, _BashProcess_proc, child_process.spawn("/bin/bash", ["--noprofile", "--norc"], {
        cwd: dir,
        // `env` is the full base environment (the scrubbed process env by
        // default, or the verbatim replacement from `AgentToolContext.env`).
        // PS1/PS2/TERM are shell-control settings that are always applied so
        // the pipe-based sentinel exec parsing works — not part of the
        // user-facing environment. HISTFILE keeps a nested shell off the user's history.
        env: { ...env, PS1: "", PS2: "", TERM: "dumb", HISTFILE: "" },
        stdio: "pipe",
        detached: true
      }), "f");
      __classPrivateFieldGet(this, _BashProcess_proc, "f").on("error", () => {
      });
      __classPrivateFieldSet(this, _BashProcess_group, __classPrivateFieldGet(this, _BashProcess_proc, "f").pid, "f");
      if (__classPrivateFieldGet(this, _BashProcess_group, "f") === void 0)
        throw new AnthropicError(`could not start /bin/bash in ${dir}`);
      __classPrivateFieldSet(this, _BashProcess_watchdog, child_process.spawn("/bin/bash", ["--noprofile", "--norc", "-c", `read; kill -KILL -- -${__classPrivateFieldGet(this, _BashProcess_group, "f")}`], {
        cwd: "/",
        env: {},
        stdio: ["pipe", "ignore", "ignore"],
        detached: true
      }).on("error", () => {
      }), "f");
      __classPrivateFieldGet(this, _BashProcess_proc, "f").stdout.setEncoding("utf8").on("data", (d) => __classPrivateFieldGet(this, _BashProcess_running, "f")?.append("stdout", d));
      let isSetUp = false;
      __classPrivateFieldGet(this, _BashProcess_proc, "f").stderr.setEncoding("utf8").on("data", (d) => {
        const start = isSetUp ? 0 : d.indexOf("\0") + 1;
        isSetUp || (isSetUp = start > 0);
        if (isSetUp)
          __classPrivateFieldGet(this, _BashProcess_running, "f")?.append("stderr", d.slice(start));
      });
      __classPrivateFieldGet(this, _BashProcess_proc, "f").stdin.on("error", () => {
      });
      __classPrivateFieldGet(this, _BashProcess_proc, "f").stdin.write(BASH_SETUP);
      __classPrivateFieldGet(this, _BashProcess_proc, "f").once("exit", () => void __classPrivateFieldGet(this, _BashProcess_instances, "m", _BashProcess_onExit).call(this));
    }
    get closed() {
      return __classPrivateFieldGet(this, _BashProcess_state, "f") !== "live";
    }
    async run(command, opts) {
      const { timeoutMs, signal } = opts;
      if (this.closed)
        throw new AnthropicError("bash session terminated");
      signal?.throwIfAborted();
      const running = __classPrivateFieldSet(this, _BashProcess_running, new RunningCommand(), "f");
      __classPrivateFieldGet(this, _BashProcess_proc, "f").stdin.write(running.script(command));
      const wake = new AbortController();
      const unlink = [linkAbort(signal, wake), linkAbort(running.done.signal, wake)];
      await sleep(timeoutMs, wake.signal);
      for (const cleanup of unlink)
        cleanup();
      await new Promise((resolve) => setImmediate(resolve));
      const interrupted = !running.done.signal.aborted;
      const aborted = interrupted && wake.signal.aborted;
      if (interrupted) {
        __classPrivateFieldGet(this, _BashProcess_instances, "m", _BashProcess_killGroup).call(this);
        await sleep(BASH_EXIT_DRAIN_MS, running.done.signal);
      }
      __classPrivateFieldSet(this, _BashProcess_running, void 0, "f");
      try {
        if (__classPrivateFieldGet(this, _BashProcess_state, "f") === "closed")
          throw new AnthropicError("bash session terminated");
        if (interrupted)
          this.close();
        if (aborted)
          throw signal.reason;
        const exitCode = interrupted ? -1 : running.exitCode ?? __classPrivateFieldGet(this, _BashProcess_proc, "f").exitCode ?? -1;
        const stderrEnd = interrupted ? `
command timed out after ${timeoutMs / 1e3}s
` : "";
        const output = await running.output(exitCode, stderrEnd, opts.savedOutput);
        return { output, exitCode, timedOut: interrupted };
      } finally {
        await running.close();
      }
    }
    close() {
      if (__classPrivateFieldGet(this, _BashProcess_state, "f") === "closed")
        return;
      __classPrivateFieldSet(this, _BashProcess_state, "closed", "f");
      __classPrivateFieldGet(this, _BashProcess_running, "f")?.done.abort();
      __classPrivateFieldGet(this, _BashProcess_instances, "m", _BashProcess_killGroup).call(this);
      for (const output of [__classPrivateFieldGet(this, _BashProcess_proc, "f").stdout, __classPrivateFieldGet(this, _BashProcess_proc, "f").stderr])
        output.unref();
      __classPrivateFieldGet(this, _BashProcess_proc, "f").stdin.destroy();
      __classPrivateFieldGet(this, _BashProcess_proc, "f").unref();
    }
  }
  _BashProcess_proc = /* @__PURE__ */ new WeakMap(), _BashProcess_group = /* @__PURE__ */ new WeakMap(), _BashProcess_watchdog = /* @__PURE__ */ new WeakMap(), _BashProcess_state = /* @__PURE__ */ new WeakMap(), _BashProcess_running = /* @__PURE__ */ new WeakMap(), _BashProcess_instances = /* @__PURE__ */ new WeakSet(), _BashProcess_onExit = async function _BashProcess_onExit2() {
    if (this.closed)
      return;
    __classPrivateFieldSet(this, _BashProcess_state, "exited", "f");
    await Promise.race([events.once(__classPrivateFieldGet(this, _BashProcess_proc, "f"), "close").catch(() => {
    }), sleep(BASH_EXIT_DRAIN_MS)]);
    __classPrivateFieldGet(this, _BashProcess_instances, "m", _BashProcess_killGroup).call(this);
    __classPrivateFieldGet(this, _BashProcess_running, "f")?.done.abort();
  }, _BashProcess_killGroup = function _BashProcess_killGroup2() {
    try {
      if (__classPrivateFieldGet(this, _BashProcess_group, "f") !== void 0)
        process.kill(-__classPrivateFieldGet(this, _BashProcess_group, "f"), "SIGKILL");
    } catch {
    }
    __classPrivateFieldSet(this, _BashProcess_group, void 0, "f");
    if (__classPrivateFieldGet(this, _BashProcess_watchdog, "f").pid !== void 0)
      __classPrivateFieldGet(this, _BashProcess_watchdog, "f").kill("SIGKILL");
  };
  return BashProcess2;
})();
var RunningCommand = /* @__PURE__ */ (() => {
  class RunningCommand2 {
    constructor() {
      this.done = new AbortController();
      _RunningCommand_sentinel.set(this, `__ANT_CMD_${crypto.randomUUID()}_DONE__`);
      _RunningCommand_streams.set(this, {
        stdout: new CommandStream(__classPrivateFieldGet(this, _RunningCommand_sentinel, "f")),
        stderr: new CommandStream(__classPrivateFieldGet(this, _RunningCommand_sentinel, "f"))
      });
    }
    get exitCode() {
      return __classPrivateFieldGet(this, _RunningCommand_streams, "f").stdout.status === void 0 ? void 0 : __classPrivateFieldGet(this, _RunningCommand_streams, "f").stderr.status;
    }
    script(command) {
      const quoted = command.replace(/'/g, `'\\''`);
      const evaluate = `\\builtin unset __ant_status; { \\builtin eval '{ :
${quoted}

}
__ant_status=$?'; }`;
      const run = `${evaluate} </dev/null >&30 2>&31; ! \\builtin : "\${__ant_status=$?}"`;
      const status = "__ant_status=${__ant_status-$?}";
      const report = `\\builtin printf '\\n%s%s%d\\n' ${__classPrivateFieldGet(this, _RunningCommand_sentinel, "f").slice(0, 8)} ${__classPrivateFieldGet(this, _RunningCommand_sentinel, "f").slice(8)}`;
      return `${run}
${status} && ${report} "$__ant_status" >&31 && ${report} 0 >&30 || \\builtin exit
`;
    }
    append(stream2, chunk) {
      __classPrivateFieldGet(this, _RunningCommand_streams, "f")[stream2].append(chunk);
      if (this.exitCode !== void 0)
        this.done.abort();
    }
    async output(exitCode, stderrEnd, savedOutput) {
      const { stdout, stderr } = __classPrivateFieldGet(this, _RunningCommand_streams, "f");
      stdout.end();
      stderr.end(stderrEnd);
      const [first, second] = exitCode === 0 ? [stdout, stderr] : [stderr, stdout];
      const separator = stderr.start ? "\n" : "";
      const start = first.start + separator + second.start;
      if (start.length <= BASH_OUTPUT_LIMIT)
        return start.replace(ANSI_RE, "").replace(/\n+$/, "");
      const kept = startOf(start, BASH_OUTPUT_LIMIT);
      const cutLines = 1 + first.lineBreaks + separator.length + second.lineBreaks - countLineBreaks(kept);
      const saved = await savedOutput.replace([first.texts(), [separator], second.texts()]);
      return `${kept.replace(ANSI_RE, "")}

... [${cutLines} lines truncated] ${saved}...`;
    }
    async close() {
      await Promise.all([__classPrivateFieldGet(this, _RunningCommand_streams, "f").stdout.close(), __classPrivateFieldGet(this, _RunningCommand_streams, "f").stderr.close()]);
    }
  }
  _RunningCommand_sentinel = /* @__PURE__ */ new WeakMap(), _RunningCommand_streams = /* @__PURE__ */ new WeakMap();
  return RunningCommand2;
})();
var CommandStream = /* @__PURE__ */ (() => {
  class CommandStream2 {
    constructor(sentinel) {
      _CommandStream_instances.add(this);
      this.start = "";
      this.lineBreaks = 0;
      _CommandStream_sentinel.set(this, void 0);
      _CommandStream_held.set(this, "");
      _CommandStream_rest.set(this, void 0);
      __classPrivateFieldSet(this, _CommandStream_sentinel, sentinel, "f");
    }
    append(chunk) {
      if (this.status !== void 0)
        return;
      const text = __classPrivateFieldGet(this, _CommandStream_held, "f") + chunk;
      const match = new RegExp(`
?${__classPrivateFieldGet(this, _CommandStream_sentinel, "f")}(\\d+)
`).exec(text);
      const output = startOf(text, match?.index ?? text.length - `
${__classPrivateFieldGet(this, _CommandStream_sentinel, "f")}255`.length);
      __classPrivateFieldGet(this, _CommandStream_instances, "m", _CommandStream_keep).call(this, output);
      __classPrivateFieldSet(this, _CommandStream_held, match ? "" : text.slice(output.length), "f");
      if (match)
        this.status = Number(match[1]);
    }
    end(last = "") {
      __classPrivateFieldGet(this, _CommandStream_instances, "m", _CommandStream_keep).call(this, __classPrivateFieldGet(this, _CommandStream_held, "f") + last);
    }
    async *texts() {
      yield this.start;
      if (!__classPrivateFieldGet(this, _CommandStream_rest, "f"))
        return;
      await __classPrivateFieldGet(this, _CommandStream_rest, "f").written;
      yield* (await __classPrivateFieldGet(this, _CommandStream_rest, "f").file).createReadStream({ start: 0, encoding: "utf8" });
    }
    async close() {
      const rest = __classPrivateFieldGet(this, _CommandStream_rest, "f");
      await rest?.written.finally(async () => (await rest.file).close()).catch(() => {
      });
    }
  }
  _CommandStream_sentinel = /* @__PURE__ */ new WeakMap(), _CommandStream_held = /* @__PURE__ */ new WeakMap(), _CommandStream_rest = /* @__PURE__ */ new WeakMap(), _CommandStream_instances = /* @__PURE__ */ new WeakSet(), _CommandStream_keep = function _CommandStream_keep2(text) {
    this.lineBreaks += countLineBreaks(text);
    if (this.start.length <= BASH_OUTPUT_LIMIT) {
      this.start += text;
      return;
    }
    const rest = __classPrivateFieldSet(this, _CommandStream_rest, __classPrivateFieldGet(this, _CommandStream_rest, "f") ?? { file: openNamelessFile(), written: Promise.resolve(), bytes: 0 }, "f");
    if (rest.bytes >= BASH_SAVED_OUTPUT_BYTES)
      return;
    rest.bytes += Buffer.byteLength(text);
    rest.written = rest.written.then(async () => (await rest.file).appendFile(text));
    rest.written.catch(() => this.close());
  };
  return CommandStream2;
})();
async function openNamelessFile() {
  const name = path.join(os.tmpdir(), `bash-output-${crypto.randomUUID()}`);
  const file = await fs3.open(name, "wx+", FILE_CREATE_MODE);
  await fs3.rm(name, { force: true }).catch(() => {
  });
  return file;
}
function countLineBreaks(text) {
  let count = 0;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
    count++;
  return count;
}
function startOf(text, length) {
  return text.slice(0, Math.max(0, length)).replace(/[\ud800-\udbff]$/, "");
}
var SavedOutput = /* @__PURE__ */ (() => {
  class SavedOutput2 {
    constructor(liveDirs) {
      _SavedOutput_liveDirs.set(this, void 0);
      _SavedOutput_dir.set(this, void 0);
      _SavedOutput_pending.set(this, Promise.resolve());
      __classPrivateFieldSet(this, _SavedOutput_liveDirs, liveDirs, "f");
    }
    /** Resolves with the sentence that names the file, which is empty if it could not be written. */
    replace(parts) {
      let bytesLeft = BASH_SAVED_OUTPUT_BYTES;
      async function* bytesThatFit() {
        for (const part of parts) {
          for await (const text of part) {
            const size = Buffer.byteLength(text);
            const room = Buffer.alloc(Math.min(size, bytesLeft));
            yield room.subarray(0, room.write(text));
            if ((bytesLeft -= size) < 0)
              return;
          }
        }
      }
      const saved = this.remove().then(async () => {
        __classPrivateFieldSet(this, _SavedOutput_dir, await fs3.mkdtemp(path.join(await fs3.realpath(os.tmpdir()), "bash-output-")), "f");
        __classPrivateFieldGet(this, _SavedOutput_liveDirs, "f").add(__classPrivateFieldGet(this, _SavedOutput_dir, "f"));
        const file = path.join(__classPrivateFieldGet(this, _SavedOutput_dir, "f"), `${crypto.randomUUID()}.txt`);
        await fs3.writeFile(file, bytesThatFit(), { flag: "wx", mode: FILE_CREATE_MODE });
        const what = bytesLeft < 0 ? `First ${BASH_SAVED_OUTPUT_BYTES >> 20} MiB of output` : "Full output";
        return `${what} saved to: ${file} \u2014 use read with view_range to read specific portions. `;
      });
      __classPrivateFieldSet(this, _SavedOutput_pending, saved.catch(() => {
      }), "f");
      return saved.catch(() => this.remove().then(() => ""));
    }
    remove() {
      const removed = __classPrivateFieldGet(this, _SavedOutput_pending, "f").then(async () => {
        if (__classPrivateFieldGet(this, _SavedOutput_dir, "f") === void 0)
          return;
        __classPrivateFieldGet(this, _SavedOutput_liveDirs, "f").delete(__classPrivateFieldGet(this, _SavedOutput_dir, "f"));
        await fs3.rm(__classPrivateFieldGet(this, _SavedOutput_dir, "f"), { recursive: true, force: true }).catch(() => {
        });
        __classPrivateFieldSet(this, _SavedOutput_dir, void 0, "f");
      });
      return __classPrivateFieldSet(this, _SavedOutput_pending, removed, "f");
    }
  }
  _SavedOutput_liveDirs = /* @__PURE__ */ new WeakMap(), _SavedOutput_dir = /* @__PURE__ */ new WeakMap(), _SavedOutput_pending = /* @__PURE__ */ new WeakMap();
  return SavedOutput2;
})();
function betaBashTool(ctx) {
  rejectUnrestrictedPaths(ctx.unrestrictedPaths);
  const shells = /* @__PURE__ */ new Map();
  const shellOf = (thread) => {
    let shell = shells.get(thread?.key);
    if (!shell)
      shells.set(thread?.key, shell = new Shell(ctx));
    thread?.signal.addEventListener("abort", shell.kill, { once: true });
    return shell;
  };
  return betaTool({
    name: "bash",
    description: "Run a bash command in a persistent shell. State (cwd, env vars) persists across calls.",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string", description: "The command to run" },
        restart: { type: "boolean", description: "Restart the persistent shell before running" },
        timeout_ms: { type: "integer", description: "Per-call timeout in milliseconds" }
      }
    },
    run: async ({ command, restart, timeout_ms }, context) => {
      const shell = shellOf(context?._sessionThread);
      const prev = shell.tail;
      const gate = promiseWithResolvers();
      shell.tail = gate.promise;
      try {
        await prev;
      } catch {
      }
      try {
        context?.signal?.throwIfAborted();
        if (restart)
          await shell.restart();
        if (!command) {
          if (restart)
            return "bash session restarted";
          throw new ToolError("bash: command is required");
        }
        const timeoutMs = timeout_ms && timeout_ms > 0 ? Math.min(timeout_ms, BASH_TIMEOUT_MS) : BASH_TIMEOUT_MS;
        return await shell.run(command, timeoutMs, context?.signal);
      } catch (e) {
        if (e instanceof ToolError)
          throw e;
        throw new ToolError(`bash: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        gate.resolve();
      }
    },
    close: async () => {
      const killed = [...shells.values()].map((shell) => shell.kill());
      shells.delete(void 0);
      await Promise.all(killed);
    }
  });
}
var BASH_HOW_TO_RESTART = "Call bash with restart set to true to start a new one. It starts in the original working directory, without the old shell's variables, activated environments and background jobs.";
var BASH_SHELL_GONE = `[The shell is gone. ${BASH_HOW_TO_RESTART}]`;
var BASH_COMMAND_NOT_RUN = `[This command did not run, because the shell is gone. ${BASH_HOW_TO_RESTART}]`;
var Shell = /* @__PURE__ */ (() => {
  class Shell2 {
    constructor(ctx) {
      this.tail = Promise.resolve();
      _Shell_ctx.set(this, void 0);
      _Shell_savedOutput.set(this, void 0);
      _Shell_process.set(this, void 0);
      this.kill = () => {
        __classPrivateFieldGet(this, _Shell_process, "f")?.close();
        return __classPrivateFieldGet(this, _Shell_savedOutput, "f").remove();
      };
      __classPrivateFieldSet(this, _Shell_ctx, ctx, "f");
      __classPrivateFieldSet(this, _Shell_savedOutput, new SavedOutput(savedOutputDirs(ctx)), "f");
    }
    async run(command, timeoutMs, signal) {
      const bash = __classPrivateFieldSet(this, _Shell_process, __classPrivateFieldGet(this, _Shell_process, "f") ?? new BashProcess(__classPrivateFieldGet(this, _Shell_ctx, "f").workdir, __classPrivateFieldGet(this, _Shell_ctx, "f").env), "f");
      if (bash.closed)
        throw new ToolError(BASH_COMMAND_NOT_RUN);
      const savedOutput = __classPrivateFieldGet(this, _Shell_savedOutput, "f");
      const { output, exitCode } = await bash.run(command, { timeoutMs, signal, savedOutput });
      let text = bash.closed ? `${output || "(no output)"}
${BASH_SHELL_GONE}` : output;
      const note = await __classPrivateFieldGet(this, _Shell_ctx, "f")._saveMemoryFiles?.(signal);
      if (note)
        text = `${text || "(no output)"}
${note}`;
      if (exitCode !== 0)
        throw new ToolError(text || "(no output)");
      return text;
    }
    async restart() {
      await this.kill();
      __classPrivateFieldSet(this, _Shell_process, void 0, "f");
    }
  }
  _Shell_ctx = /* @__PURE__ */ new WeakMap(), _Shell_savedOutput = /* @__PURE__ */ new WeakMap(), _Shell_process = /* @__PURE__ */ new WeakMap();
  return Shell2;
})();
function betaReadTool(ctx) {
  rejectUnrestrictedPaths(ctx.unrestrictedPaths);
  return betaTool({
    name: "read",
    description: "Read a UTF-8 text, image, or PDF file relative to the workdir.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: { type: "string" },
        view_range: {
          type: "array",
          items: { type: "integer" },
          description: "[start_line, end_line] 1-indexed inclusive"
        }
      },
      required: ["file_path"]
    },
    run: async ({ file_path, view_range }) => {
      if (!file_path)
        throw new ToolError("read: file_path is required");
      const abs = await refusedBy("read", resolveReadablePath(ctx, file_path));
      if (view_range?.length && view_range.length !== 2) {
        throw new ToolError("read: view_range must be [start_line, end_line]");
      }
      let data;
      try {
        const st = await fs3.stat(abs);
        if (!st.isFile()) {
          throw new ToolError(`read: ${file_path} is not a regular file`);
        }
        const mediaType = await sniffMediaType(abs, file_path);
        if (mediaType) {
          if (view_range?.length) {
            throw new ToolError("read: view_range is not supported for image/PDF files");
          }
          return await readMedia(abs, file_path, st.size, mediaType, ctx);
        }
        const { maxFileBytes: limit = DEFAULT_MAX_READ_BYTES } = ctx;
        if (limit !== null && st.size > limit) {
          if (!view_range?.length) {
            throw new ToolError(`read: ${file_path} is ${st.size} bytes, exceeds ${limit}-byte limit. Use the view_range parameter to read specific line ranges, e.g. view_range: [1, 500].`);
          }
          const [startLine2, endLine2] = view_range;
          return await readRangeStreaming(abs, file_path, startLine2, endLine2, limit);
        }
        data = decodeUtf8(await fs3.readFile(abs), file_path);
      } catch (e) {
        if (e instanceof ToolError)
          throw e;
        throw new ToolError(`read: ${fsErrorMessage(e, file_path)}`);
      }
      if (!view_range?.length)
        return data;
      const [startLine, endLine] = view_range;
      const lines = data.split("\n");
      const start = Math.max(0, startLine - 1);
      const end = endLine > 0 ? endLine : lines.length;
      return lines.slice(start, end).join("\n");
    }
  });
}
async function readMedia(abs, filePath, size, mediaType, ctx) {
  const { maxImageBase64Bytes = DEFAULT_MAX_IMAGE_BASE64_BYTES, maxPdfBytes = DEFAULT_MAX_PDF_BYTES, maxFileBytes } = ctx;
  const maxImageBytes = Math.floor((maxImageBase64Bytes ?? Infinity) / 4) * 3;
  const limit = Math.min(mediaType === "application/pdf" ? maxPdfBytes ?? Infinity : maxImageBytes, maxFileBytes ?? Infinity);
  if (size > limit) {
    throw new ToolError(`read: ${filePath} is ${size} bytes, exceeds ${limit}-byte limit for image/PDF files.`);
  }
  const data = await fs3.readFile(abs, "base64");
  return mediaType === "application/pdf" ? [{ type: "document", source: { type: "base64", media_type: mediaType, data } }] : [{ type: "image", source: { type: "base64", media_type: mediaType, data } }];
}
async function sniffMediaType(abs, filePath) {
  const extensions = [filePath, abs].map((name) => path.extname(name).toLowerCase());
  if (!extensions.some((extension) => MEDIA_EXTENSIONS.includes(extension)))
    return void 0;
  const file = await fs3.open(abs);
  try {
    const { buffer: buffer2, bytesRead } = await file.read(Buffer.alloc(12), 0, 12, 0);
    const head = buffer2.toString("latin1", 0, bytesRead);
    if (head.startsWith("\x89PNG\r\n\n"))
      return "image/png";
    if (head.startsWith("\xFF\xD8\xFF"))
      return "image/jpeg";
    if (head.startsWith("GIF87a") || head.startsWith("GIF89a"))
      return "image/gif";
    if (head.startsWith("RIFF") && head.startsWith("WEBP", 8))
      return "image/webp";
    if (head.startsWith("%PDF-"))
      return "application/pdf";
    return void 0;
  } finally {
    await file.close();
  }
}
function decodeUtf8(bytes, filePath) {
  if (!buffer.isUtf8(bytes)) {
    throw new ToolError(`read: ${filePath}: not valid UTF-8 text (binary files are only supported for image/PDF extensions)`);
  }
  return bytes.toString("utf8");
}
async function readRangeStreaming(abs, filePath, startLine, endLine, limit) {
  const lines = new LineRangeCollector(filePath, startLine, endLine, limit);
  if (lines.rangeIsEmpty())
    return "";
  const stream2 = fs.createReadStream(abs, { highWaterMark: READ_STREAM_CHUNK_BYTES });
  try {
    for await (const chunk of stream2) {
      lines.collectFrom(chunk);
      if (lines.rangeIsCollected())
        break;
    }
  } finally {
    stream2.destroy();
  }
  return lines.text();
}
var LineRangeCollector = /* @__PURE__ */ (() => {
  class LineRangeCollector2 {
    constructor(filePath, startLine, endLine, limit) {
      _LineRangeCollector_instances.add(this);
      _LineRangeCollector_filePath.set(this, void 0);
      _LineRangeCollector_startLine.set(this, void 0);
      _LineRangeCollector_endLine.set(this, void 0);
      _LineRangeCollector_start.set(this, void 0);
      _LineRangeCollector_end.set(this, void 0);
      _LineRangeCollector_limit.set(this, void 0);
      _LineRangeCollector_line.set(this, 0);
      _LineRangeCollector_collected.set(this, []);
      _LineRangeCollector_collectedBytes.set(this, 0);
      __classPrivateFieldSet(this, _LineRangeCollector_filePath, filePath, "f");
      __classPrivateFieldSet(this, _LineRangeCollector_startLine, startLine, "f");
      __classPrivateFieldSet(this, _LineRangeCollector_endLine, endLine, "f");
      __classPrivateFieldSet(this, _LineRangeCollector_start, Math.max(0, startLine - 1), "f");
      __classPrivateFieldSet(this, _LineRangeCollector_end, endLine > 0 ? endLine : Infinity, "f");
      __classPrivateFieldSet(this, _LineRangeCollector_limit, limit, "f");
    }
    rangeIsEmpty() {
      return __classPrivateFieldGet(this, _LineRangeCollector_end, "f") <= __classPrivateFieldGet(this, _LineRangeCollector_start, "f");
    }
    rangeIsCollected() {
      return __classPrivateFieldGet(this, _LineRangeCollector_line, "f") >= __classPrivateFieldGet(this, _LineRangeCollector_end, "f");
    }
    collectFrom(chunk) {
      var _a;
      let lineStart = 0;
      while (lineStart < chunk.length && !this.rangeIsCollected()) {
        const newline = chunk.indexOf(10, lineStart);
        const lineEnd = newline < 0 ? chunk.length : newline;
        if (__classPrivateFieldGet(this, _LineRangeCollector_line, "f") >= __classPrivateFieldGet(this, _LineRangeCollector_start, "f")) {
          __classPrivateFieldGet(this, _LineRangeCollector_instances, "m", _LineRangeCollector_collect).call(this, chunk.subarray(lineStart, lineEnd), newline >= 0);
        }
        if (newline < 0)
          break;
        __classPrivateFieldSet(this, _LineRangeCollector_line, (_a = __classPrivateFieldGet(this, _LineRangeCollector_line, "f"), _a++, _a), "f");
        lineStart = newline + 1;
      }
    }
    text() {
      return decodeUtf8(Buffer.concat(__classPrivateFieldGet(this, _LineRangeCollector_collected, "f"), __classPrivateFieldGet(this, _LineRangeCollector_collectedBytes, "f")), __classPrivateFieldGet(this, _LineRangeCollector_filePath, "f"));
    }
  }
  _LineRangeCollector_filePath = /* @__PURE__ */ new WeakMap(), _LineRangeCollector_startLine = /* @__PURE__ */ new WeakMap(), _LineRangeCollector_endLine = /* @__PURE__ */ new WeakMap(), _LineRangeCollector_start = /* @__PURE__ */ new WeakMap(), _LineRangeCollector_end = /* @__PURE__ */ new WeakMap(), _LineRangeCollector_limit = /* @__PURE__ */ new WeakMap(), _LineRangeCollector_line = /* @__PURE__ */ new WeakMap(), _LineRangeCollector_collected = /* @__PURE__ */ new WeakMap(), _LineRangeCollector_collectedBytes = /* @__PURE__ */ new WeakMap(), _LineRangeCollector_instances = /* @__PURE__ */ new WeakSet(), _LineRangeCollector_collect = function _LineRangeCollector_collect2(lineBytes, newlineTerminated) {
    __classPrivateFieldGet(this, _LineRangeCollector_collected, "f").push(lineBytes);
    __classPrivateFieldSet(this, _LineRangeCollector_collectedBytes, __classPrivateFieldGet(this, _LineRangeCollector_collectedBytes, "f") + lineBytes.length, "f");
    if (newlineTerminated && __classPrivateFieldGet(this, _LineRangeCollector_line, "f") + 1 < __classPrivateFieldGet(this, _LineRangeCollector_end, "f")) {
      __classPrivateFieldGet(this, _LineRangeCollector_collected, "f").push(NEWLINE);
      __classPrivateFieldSet(this, _LineRangeCollector_collectedBytes, __classPrivateFieldGet(this, _LineRangeCollector_collectedBytes, "f") + NEWLINE.length, "f");
    }
    if (__classPrivateFieldGet(this, _LineRangeCollector_collectedBytes, "f") > __classPrivateFieldGet(this, _LineRangeCollector_limit, "f"))
      throw __classPrivateFieldGet(this, _LineRangeCollector_instances, "m", _LineRangeCollector_overLimitError).call(this);
  }, _LineRangeCollector_overLimitError = function _LineRangeCollector_overLimitError2() {
    if (__classPrivateFieldGet(this, _LineRangeCollector_end, "f") - __classPrivateFieldGet(this, _LineRangeCollector_start, "f") === 1) {
      return new ToolError(`read: line ${__classPrivateFieldGet(this, _LineRangeCollector_start, "f") + 1} of ${__classPrivateFieldGet(this, _LineRangeCollector_filePath, "f")} alone exceeds ${__classPrivateFieldGet(this, _LineRangeCollector_limit, "f")}-byte limit. The read tool cannot return part of a line, so view_range cannot narrow this further.`);
    }
    return new ToolError(`read: view_range [${__classPrivateFieldGet(this, _LineRangeCollector_startLine, "f")}, ${__classPrivateFieldGet(this, _LineRangeCollector_endLine, "f")}] of ${__classPrivateFieldGet(this, _LineRangeCollector_filePath, "f")} exceeds ${__classPrivateFieldGet(this, _LineRangeCollector_limit, "f")}-byte limit. Narrow the view_range to read a smaller portion.`);
  };
  return LineRangeCollector2;
})();
function betaWriteTool(ctx) {
  rejectUnrestrictedPaths(ctx.unrestrictedPaths);
  return betaTool({
    name: "write",
    description: "Write a UTF-8 text file relative to the workdir, creating parent directories as needed.",
    inputSchema: {
      type: "object",
      properties: { file_path: { type: "string" }, content: { type: "string" } },
      required: ["file_path", "content"]
    },
    run: async ({ file_path, content }, context) => {
      if (!file_path)
        throw new ToolError("write: file_path is required");
      const abs = await refusedBy("write", resolvePath(ctx, file_path));
      const ro = await refusedBy("write", readOnlyRootFor(ctx, abs));
      if (ro !== void 0) {
        throw new ToolError(`write: ${file_path} is inside read-only directory ${ro}`);
      }
      try {
        if (!await ctx._writeMemoryFile?.(abs, content ?? "", { signal: context?.signal })) {
          await fs3.mkdir(path.dirname(abs), { recursive: true, mode: DIR_CREATE_MODE });
          await atomicWriteFile(abs, content ?? "");
        }
      } catch (e) {
        if (e instanceof ToolError)
          throw new ToolError(`write: ${file_path}: ${e.message}`);
        throw new ToolError(`write: ${fsErrorMessage(e, file_path)}`);
      }
      return `wrote ${Buffer.byteLength(content ?? "")} bytes to ${file_path}`;
    }
  });
}
function betaEditTool(ctx) {
  rejectUnrestrictedPaths(ctx.unrestrictedPaths);
  return betaTool({
    name: "edit",
    description: "Replace old_string with new_string in a file. old_string must be unique unless replace_all.",
    inputSchema: {
      type: "object",
      properties: {
        file_path: { type: "string" },
        old_string: { type: "string" },
        new_string: { type: "string" },
        replace_all: { type: "boolean" }
      },
      required: ["file_path", "old_string", "new_string"]
    },
    run: async ({ file_path, old_string, new_string, replace_all }, context) => {
      if (!file_path)
        throw new ToolError("edit: file_path is required");
      if (!old_string)
        throw new ToolError("edit: old_string is required");
      const abs = await refusedBy("edit", resolvePath(ctx, file_path));
      const ro = await refusedBy("edit", readOnlyRootFor(ctx, abs));
      if (ro !== void 0) {
        throw new ToolError(`edit: ${file_path} is inside read-only directory ${ro}`);
      }
      const { maxFileBytes: limit = DEFAULT_MAX_FILE_BYTES } = ctx;
      let data;
      try {
        const st = await fs3.stat(abs);
        if (!st.isFile()) {
          throw new ToolError(`edit: ${file_path} is not a regular file`);
        }
        if (limit !== null && st.size > limit) {
          throw new ToolError(`edit: ${file_path} is ${st.size} bytes, exceeds ${limit}-byte limit. The edit tool loads the whole file and cannot modify a file this large.`);
        }
        const bytes = await fs3.readFile(abs);
        if (!buffer.isUtf8(bytes)) {
          throw new ToolError(`edit: ${file_path}: not valid UTF-8 text (cannot edit binary files)`);
        }
        data = bytes.toString("utf8");
      } catch (e) {
        if (e instanceof ToolError)
          throw e;
        throw new ToolError(`edit: ${fsErrorMessage(e, file_path)}`);
      }
      const count = data.split(old_string).length - 1;
      if (count === 0)
        throw new ToolError(`edit: old_string not found in ${file_path}`);
      if (replace_all && count > 1 && limit !== null) {
        const size = Buffer.byteLength(data) + count * (Buffer.byteLength(new_string) - Buffer.byteLength(old_string));
        if (size > limit) {
          throw new ToolError(`edit: ${count} replacements would make ${file_path} ${size} bytes, exceeds ${limit}-byte limit.`);
        }
      }
      let updated;
      if (replace_all) {
        updated = data.split(old_string).join(new_string);
      } else {
        if (count > 1)
          throw new ToolError(`edit: old_string appears ${count} times in ${file_path} (must be unique)`);
        updated = data.replace(old_string, () => new_string);
      }
      try {
        if (!await ctx._writeMemoryFile?.(abs, updated, { replacing: data, signal: context?.signal })) {
          await atomicWriteFile(abs, updated);
        }
      } catch (e) {
        if (e instanceof ToolError)
          throw new ToolError(`edit: ${file_path}: ${e.message}`);
        throw new ToolError(`edit: write: ${fsErrorMessage(e, file_path)}`);
      }
      return `edited ${file_path} (${replace_all ? count : 1} replacement(s))`;
    }
  });
}
function patternCanAscend(pattern) {
  return pattern.split(/[\\/{},]/).includes("..");
}
function betaGlobTool(ctx) {
  rejectUnrestrictedPaths(ctx.unrestrictedPaths);
  return betaTool({
    name: "glob",
    description: "Match files under the workdir against a glob pattern. Results are mtime-sorted, newest first.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        path: { type: "string", description: "Directory to search in. Defaults to the workdir." }
      },
      required: ["pattern"]
    },
    run: async ({ pattern, path: searchPath }) => {
      if (!pattern)
        throw new ToolError("glob: pattern is required");
      if (path.isAbsolute(pattern)) {
        throw new ToolError("glob: absolute pattern not permitted; pass a relative pattern (and optionally path)");
      }
      if (patternCanAscend(pattern)) {
        throw new ToolError('glob: ".." is not permitted in the pattern');
      }
      const root = searchPath ? await refusedBy("glob", resolvePath(ctx, searchPath)) : path.resolve(ctx.workdir);
      const realRoot = searchPath ? root : await canonicalize(root);
      const matches = [];
      let remaining = WALK_MAX_ENTRIES;
      try {
        for await (const entry of fsGlob(pattern, {
          cwd: root,
          withFileTypes: true,
          exclude: (d) => d.name === ".git" || d.name === "node_modules"
        })) {
          if (remaining-- <= 0)
            break;
          if (!entry.isFile())
            continue;
          const full = path.join(entry.parentPath, entry.name);
          let real;
          try {
            real = await fs3.realpath(full);
          } catch {
            continue;
          }
          if (!isWithin(realRoot, real))
            continue;
          let mtime = 0;
          try {
            mtime = (await fs3.stat(full)).mtimeMs;
          } catch {
          }
          matches.push({ path: full, mtime });
        }
      } catch (e) {
        throw new ToolError(`glob: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (matches.length === 0)
        return "no matches";
      matches.sort((a, b) => b.mtime - a.mtime);
      return matches.slice(0, GLOB_RESULT_LIMIT).map((m) => m.path).join("\n");
    }
  });
}
function betaGrepTool(ctx) {
  rejectUnrestrictedPaths(ctx.unrestrictedPaths);
  return betaTool({
    name: "grep",
    description: "Search file contents for a regex. Uses ripgrep if available, otherwise a built-in walker.",
    inputSchema: {
      type: "object",
      properties: { pattern: { type: "string" }, path: { type: "string" } },
      required: ["pattern"]
    },
    run: async ({ pattern, path: p }, context) => {
      if (!pattern)
        throw new ToolError("grep: pattern is required");
      let searchPath = path.resolve(ctx.workdir);
      if (p)
        searchPath = await refusedBy("grep", resolveReadablePath(ctx, p));
      const rg = await findExecutable("rg", [ctx.workdir, ...ctx.allowedRoots ?? []]);
      return rg ? runRipgrep(rg, pattern, searchPath, context?.signal) : runWalkGrep(pattern, searchPath, context?.signal);
    }
  });
}
function runRipgrep(rg, pattern, searchPath, signal) {
  return new Promise((resolve, reject) => {
    const proc = child_process.spawn(rg, ["--no-config", "-n", "--no-heading", "-e", pattern, "--", searchPath], {
      // A link called `rg` may lead to a program that goes by the name it was started under.
      argv0: "rg",
      env: scrubbedShellEnv(),
      ...signal ? { signal } : {}
    });
    proc.on("error", (e) => {
      if (signal?.aborted)
        return reject(new ToolError("grep: aborted"));
      reject(new ToolError(`grep: rg failed: ${e.message}`));
    });
    if (proc.pid === void 0)
      return;
    let out = "";
    let errOut = "";
    let truncated = false;
    proc.stdout.on("data", (d) => {
      if (truncated)
        return;
      out += d;
      if (out.length > GREP_OUTPUT_LIMIT) {
        truncated = true;
        out = out.slice(0, GREP_OUTPUT_LIMIT);
        proc.kill("SIGKILL");
      }
    });
    proc.stderr.on("data", (d) => errOut += d);
    proc.on("close", (code) => {
      if (signal?.aborted)
        return reject(new ToolError("grep: aborted"));
      if (truncated)
        return resolve(out + `
[output truncated at ${GREP_OUTPUT_LIMIT} bytes]`);
      if (code === 0)
        return resolve(out);
      if (code === 1)
        return resolve("no matches");
      reject(new ToolError(`grep: rg failed: ${errOut || `exit ${code}`}`));
    });
  });
}
var grepSlots = new AsyncQueue();
for (let i = 0; i < GREP_MAX_SEARCHES; i++)
  grepSlots.push();
async function runWalkGrep(pattern, root, signal) {
  let re;
  try {
    re = new RegExp(pattern);
  } catch (e) {
    throw new ToolError(`grep: invalid regex: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (signal?.aborted)
    throw new ToolError("grep: aborted");
  const { done } = await grepSlots.next(signal ?? void 0);
  if (done)
    throw new ToolError("grep: aborted");
  const hits = [];
  let budget = GREP_OUTPUT_LIMIT;
  const push = (line) => {
    budget -= line.length + 1;
    if (budget < 0) {
      hits.push(`[output truncated at ${GREP_OUTPUT_LIMIT} bytes]`);
      return false;
    }
    hits.push(line);
    return true;
  };
  const stop = new AbortController();
  const unlink = linkAbort(signal, stop);
  const timer = setTimeout(() => stop.abort(), GREP_TIMEOUT_MS);
  const match = lineMatcher(re, stop.signal);
  const grepPath = (rel) => grepFile(path.join(root, rel), match, push, stop.signal);
  const search = async () => {
    const stat = await fs3.stat(root).catch(() => null);
    return stat?.isFile() ? grepPath("") : walk2(root, "", grepPath, stop.signal);
  };
  try {
    await Promise.race([search(), events.once(stop.signal, "abort")]);
    if (signal?.aborted)
      throw new ToolError("grep: aborted");
    if (stop.signal.aborted) {
      if (hits.length === 0)
        throw new ToolError(`grep: timed out after ${GREP_TIMEOUT_MS / 1e3}s`);
      hits.push(`[the search was cut short after ${GREP_TIMEOUT_MS} ms]`);
    }
  } finally {
    clearTimeout(timer);
    unlink();
    stop.abort();
    grepSlots.push();
  }
  if (hits.length === 0)
    return "no matches";
  return hits.join("\n");
}
async function grepFile(file, match, push, signal) {
  const stream2 = fs.createReadStream(file, { encoding: "utf8" });
  stream2.on("error", () => {
  });
  const rl = readline.createInterface({ input: stream2, crlfDelay: Infinity, signal });
  stream2.on("data", (chunk) => {
    if (chunk.includes("\0"))
      rl.close();
  });
  try {
    for await (const { numbers, lines } of lineBatches(rl)) {
      const matched = await match(lines);
      for (const [i, line] of lines.entries()) {
        if (matched[i] && !push(`${file}:${numbers[i]}:${line}`))
          return false;
      }
      if (matched.length < lines.length)
        break;
    }
  } finally {
    rl.close();
    stream2.destroy();
  }
  return true;
}
async function* lineBatches(input) {
  let i = 0;
  let numbers = [];
  let lines = [];
  try {
    for await (const line of input) {
      i++;
      if (line.length > GREP_MAX_LINE_LENGTH)
        continue;
      numbers.push(i);
      if (lines.push(line) < GREP_BATCH_LINES)
        continue;
      yield { numbers, lines };
      numbers = [];
      lines = [];
    }
  } catch {
  }
  if (lines.length > 0)
    yield { numbers, lines };
}
function lineMatcher(re, signal) {
  let reply = promiseWithResolvers();
  const fail = (cause) => {
    reply.promise.catch(() => {
    });
    reply.reject(Object.assign(new ToolError(`grep: search failed: ${cause.message}`), { cause }));
  };
  const start = async () => {
    try {
      const worker = new worker_threads.Worker(GREP_WORKER_SOURCE, {
        eval: true,
        workerData: re.source,
        // keep this process's credentials and preloads out of the thread
        env: {},
        execArgv: [],
        // otherwise a thread that can't start leaks listeners on this process's streams
        stdout: true,
        stderr: true,
        // the default stack is smaller than the main thread's, and V8 crashes compiling a deeply nested regex on it
        resourceLimits: { stackSizeMb: 8 }
      });
      signal.addEventListener("abort", () => void worker.terminate(), { once: true });
      worker.on("message", (matched) => {
        reply.resolve(matched);
        reply = promiseWithResolvers();
      });
      worker.on("error", fail);
      worker.on("exit", (code) => fail(new AnthropicError(`worker exited with code ${code}`)));
      await reply.promise;
      return worker;
    } catch {
      return null;
    }
  };
  let starting;
  return async (lines) => {
    if (signal.aborted)
      return [];
    const worker = await (starting ?? (starting = start()));
    if (signal.aborted)
      return [];
    if (worker) {
      worker.postMessage(lines);
      return reply.promise;
    }
    const matched = [];
    try {
      for (const line of lines)
        matched.push(re.test(line));
    } catch {
    }
    return matched;
  };
}
var GREP_WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
let re;
parentPort.on('message', (lines) => {
  re ??= new RegExp(workerData);
  const matched = [];
  try {
    for (const line of lines) matched.push(re.test(line));
  } catch {}
  parentPort.postMessage(matched);
});
parentPort.postMessage([]);
`;
var WALK_MAX_DEPTH = 40;
var WALK_MAX_ENTRIES = 5e4;
async function walk2(root, rel, fn, signal) {
  let remaining = WALK_MAX_ENTRIES;
  async function inner(rel2, depth) {
    if (depth > WALK_MAX_DEPTH)
      return true;
    if (signal?.aborted)
      return false;
    let entries;
    try {
      entries = await fs3.readdir(path.join(root, rel2), { withFileTypes: true });
    } catch {
      return true;
    }
    for (const e of entries) {
      if (e.name === ".git" || e.name === "node_modules")
        continue;
      if (remaining-- <= 0)
        return false;
      if (signal?.aborted)
        return false;
      const childRel = rel2 ? path.join(rel2, e.name) : e.name;
      if (e.isDirectory()) {
        if (!await inner(childRel, depth + 1))
          return false;
      } else if (e.isFile()) {
        if (await fn(childRel) === false)
          return false;
      }
    }
    return true;
  }
  await inner(rel, 0);
}
export {
  BashSession,
  BashTimeoutError,
  DEFAULT_MEMORY_SYNC_INTERVAL_MS,
  MARKER_PATH,
  MEMORY_FLUSH_TIMEOUT_MS,
  MIN_MEMORY_SYNC_INTERVAL_MS,
  SessionMemoryError,
  SessionMemoryStores,
  betaAgentToolset20260401,
  betaBashTool,
  betaEditTool,
  betaGlobTool,
  betaGrepTool,
  betaReadTool,
  betaWriteTool,
  extractSkillArchive,
  resolvePath,
  setupSkills
};
