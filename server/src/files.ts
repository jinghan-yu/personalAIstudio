import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { promisify, TextDecoder } from "node:util";
import { Request, Response } from "express";
import { pipeline } from "node:stream/promises";
import { cliEnv } from "./config";
import { Attachment, HttpError, UserInfo } from "./types";

const exec = promisify(execFile);
const hidden = new Set([".git", "node_modules", "__pycache__", ".DS_Store", ".studio_uploads"]);
const denied = () => new HttpError(403, "Access denied: path outside allowed workspace");

export function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
    throw new HttpError(400, `Invalid ${name}`);
  }
  return value;
}

export function inside(base: string, target: string) {
  return target === base || target.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
}

function realOrMissing(filename: string): string {
  try {
    return fs.realpathSync(filename);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw denied();
    // A broken symlink must not be treated as an ordinary missing path.
    if (fs.lstatSync(filename, { throwIfNoEntry: false })?.isSymbolicLink()) throw denied();
    const parent = path.dirname(filename);
    if (parent === filename) throw denied();
    return path.join(realOrMissing(parent), path.basename(filename));
  }
}

export function workspacePath(user: UserInfo, value: unknown, name = "path"): string {
  const resolved = path.resolve(requiredString(value, name));
  if (!user.roots.some(root => inside(root, resolved))) throw denied();
  const real = realOrMissing(resolved);
  if (!user.roots.some(root => inside(realOrMissing(root), real))) throw denied();
  return resolved;
}

function projectChild(user: UserInfo, project: string, filename: string) {
  const resolved = workspacePath(user, path.resolve(project, filename));
  if (!inside(project, resolved) || !inside(realOrMissing(project), realOrMissing(resolved))) throw denied();
  return resolved;
}

export function projectDirectory(user: UserInfo, value: unknown) {
  const project = workspacePath(user, value, "projectPath");
  if (!fs.statSync(project, { throwIfNoEntry: false })?.isDirectory()) {
    throw new HttpError(404, "Project directory not found");
  }
  return project;
}

const safeName = (value: unknown, label: string) =>
  requiredString(value, label).replace(/[^a-zA-Z0-9._-]/g, "-").replace(/\.{2,}/g, "-");

async function git(project: string, args: string[]) {
  const env = Object.fromEntries(Object.entries(cliEnv).filter(([key]) => !key.startsWith("GIT_")));
  const { stdout } = await exec("git", [
    "--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false",
    "-c", "core.quotePath=false", ...args,
  ], { cwd: project, env: { ...env, GIT_TERMINAL_PROMPT: "0" }, maxBuffer: 32 * 1024 * 1024, timeout: 15_000 });
  return stdout;
}

async function gitRoot(user: UserInfo, project: string) {
  let top: string;
  try {
    if ((await git(project, ["rev-parse", "--is-inside-work-tree"])).trim() !== "true") return;
    top = (await git(project, ["rev-parse", "--show-toplevel"])).replace(/\r?\n$/, "");
  } catch (error) {
    const failure = error as { code?: unknown; stderr?: string };
    if (failure.code === "ENOENT" || failure.stderr?.includes("not a git repository")) return;
    throw error;
  }
  // Git can discover a parent repository beyond the caller's workspace.
  if (!user.roots.some(root => inside(realOrMissing(root), realOrMissing(top)))) return;
  return top;
}

export interface ProjectListItem {
  id: string;
  name: string;
  folderName: string;
  hasAlias?: boolean;
  hidden?: boolean;
  path: string;
  root: string;
  isRoot: boolean;
  isGit: boolean;
}

export interface ProjectPrefsView {
  projectAliases?: Record<string, string>;
  hiddenProjects?: string[];
}

export function isGitRepoFast(project: string, root: string): boolean {
  let cur = path.resolve(project);
  const stop = path.resolve(root);
  for (let depth = 0; depth < 8; depth++) {
    if (fs.existsSync(path.join(cur, ".git"))) return true;
    if (cur === stop) break;
    const parent = path.dirname(cur);
    if (parent === cur || !inside(stop, parent)) break;
    cur = parent;
  }
  return false;
}

export function buildProjectInfo(
  project: string,
  root: string,
  isRoot: boolean,
  isGit: boolean,
  prefs?: ProjectPrefsView
): ProjectListItem {
  const folderName = path.basename(project) || project;
  const alias = prefs?.projectAliases?.[project]?.trim();
  const hidden = !isRoot && Boolean(prefs?.hiddenProjects?.includes(project));
  return {
    id: project,
    name: alias || folderName,
    folderName,
    ...(alias && alias !== folderName ? { hasAlias: true } : {}),
    ...(hidden ? { hidden: true } : {}),
    path: project,
    root,
    isRoot,
    isGit,
  };
}

export function listProjectsForUser(user: UserInfo, prefs?: ProjectPrefsView): ProjectListItem[] {
  const list: ProjectListItem[] = [];
  for (const root of user.roots) {
    fs.mkdirSync(workspacePath(user, root), { recursive: true });
    list.push(buildProjectInfo(root, root, true, isGitRepoFast(root, root), prefs));
    const children = fs.readdirSync(root, { withFileTypes: true });
    for (const child of children) {
      if (child.name.startsWith(".") || !child.isDirectory()) continue;
      let project: string;
      try {
        project = projectChild(user, root, child.name);
      } catch (error) {
        if (error instanceof HttpError && error.status === 403) continue;
        throw error;
      }
      list.push(buildProjectInfo(project, root, false, isGitRepoFast(project, root), prefs));
    }
  }
  return list;
}

export async function projects(req: Request, res: Response) {
  res.json({ projects: listProjectsForUser(req.user) });
}

export function createProjectDir(user: UserInfo, nameVal: unknown, rootVal?: unknown) {
  const name = safeName(nameVal, "name");
  if (name === "." || name === ".git") throw new HttpError(400, "Invalid name");
  const root = workspacePath(user, rootVal ?? user.roots[0], "root");
  const project = projectChild(user, root, name);
  fs.mkdirSync(project, { recursive: true });
  return { project, root, isGit: isGitRepoFast(project, root) };
}

export function createProject(req: Request, res: Response) {
  const { project, root, isGit } = createProjectDir(req.user, req.body?.name, req.body?.root);
  res.json({ project: buildProjectInfo(project, root, false, isGit) });
}

const INVALID_FOLDER_CHARS_RE = /[\/\\\0$`"'&|;<>?*~\r\n\t]/;

function validateFolderName(raw: unknown): string {
  if (typeof raw !== "string") throw new HttpError(400, "文件夹名称无效");
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 80) {
    throw new HttpError(400, "文件夹名称不能为空且不能超过 80 个字符");
  }
  if (
    trimmed === "." ||
    trimmed === ".." ||
    trimmed === ".git" ||
    trimmed.startsWith(".") ||
    trimmed.startsWith("-") ||
    trimmed.includes("..") ||
    INVALID_FOLDER_CHARS_RE.test(trimmed)
  ) {
    throw new HttpError(400, "文件夹名称不能以点或短横线开头，且不能包含路径分隔符或特殊 Shell 字符");
  }
  return trimmed;
}

export function findDirectChildProjectRoot(user: UserInfo, targetPath: string): string | undefined {
  const resolved = path.resolve(targetPath);
  for (const root of user.roots) {
    const resolvedRoot = path.resolve(root);
    if (resolved !== resolvedRoot && path.dirname(resolved) === resolvedRoot) {
      return root;
    }
  }
  return undefined;
}

export function renameProjectDir(user: UserInfo, projectPathVal: unknown, newFolderNameVal: unknown) {
  const oldPath = projectDirectory(user, projectPathVal);
  const root = findDirectChildProjectRoot(user, oldPath);
  if (!root) {
    throw new HttpError(400, "根目录或嵌套子目录不支持重命名磁盘文件夹，请改用仅修改显示名称");
  }
  const lstat = fs.lstatSync(oldPath, { throwIfNoEntry: false });
  if (!lstat || !lstat.isDirectory() || lstat.isSymbolicLink()) {
    throw new HttpError(400, "仅支持重命名普通工作区文件夹（不支持符号链接）");
  }
  const newFolderName = validateFolderName(newFolderNameVal);
  const newPath = projectChild(user, root, newFolderName);
  if (newPath === oldPath) {
    return { oldPath, newPath, root, isGit: isGitRepoFast(newPath, root), renamed: false };
  }
  const caseOnlyRename = newPath.toLowerCase() === oldPath.toLowerCase();
  if (!caseOnlyRename && fs.existsSync(newPath)) {
    throw new HttpError(409, `目标文件夹「${newFolderName}」已存在`);
  }
  if (caseOnlyRename) {
    const tmpPath = projectChild(user, root, `.rs-rename-${Date.now()}-${randomBytes(4).toString("hex")}`);
    fs.renameSync(oldPath, tmpPath);
    try {
      fs.renameSync(tmpPath, newPath);
    } catch (err) {
      try {
        fs.renameSync(tmpPath, oldPath);
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  } else {
    fs.renameSync(oldPath, newPath);
  }
  return { oldPath, newPath, root, isGit: isGitRepoFast(newPath, root), renamed: true };
}

export async function removeProjectDir(
  user: UserInfo,
  projectPathVal: unknown,
  confirmNameVal: unknown
) {
  const targetPath = projectDirectory(user, projectPathVal);
  const root = findDirectChildProjectRoot(user, targetPath);
  if (!root) {
    throw new HttpError(400, "不能删除根目录或非直接子目录工作区");
  }
  const lstat = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  if (!lstat || !lstat.isDirectory() || lstat.isSymbolicLink()) {
    throw new HttpError(400, "仅支持删除普通工作区目录（不支持符号链接）");
  }
  const folderName = path.basename(targetPath);
  if (typeof confirmNameVal !== "string" || confirmNameVal.trim() !== folderName) {
    throw new HttpError(400, `请输入准确的文件夹名称「${folderName}」以确认删除`);
  }
  const realRoot = fs.realpathSync(root);
  const realTarget = fs.realpathSync(targetPath);
  if (realTarget === realRoot || !inside(realRoot, realTarget) || path.dirname(realTarget) !== realRoot) {
    throw denied();
  }

  // If this folder is a git worktree (.git is a regular file), detach cleanly via git worktree remove first
  const dotGitPath = path.join(targetPath, ".git");
  const dotGitStat = fs.lstatSync(dotGitPath, { throwIfNoEntry: false });
  if (dotGitStat?.isFile()) {
    try {
      const text = fs.readFileSync(dotGitPath, "utf8");
      const m = /^gitdir:\s*(.+)$/m.exec(text);
      if (m) {
        const gitDir = path.resolve(targetPath, m[1].trim());
        const mainGitDir = path.resolve(gitDir, "..", "..");
        if (fs.existsSync(mainGitDir)) {
          await git(path.dirname(mainGitDir), ["worktree", "remove", "--force", targetPath]).catch(() => {});
        }
      }
    } catch {
      // fall back to fs.rmSync below
    }
  }

  if (fs.existsSync(targetPath)) {
    fs.rmSync(targetPath, { recursive: true, force: false });
  }
  return { projectPath: targetPath, root, folderName };
}

const mimeTypes: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".svg": "image/svg+xml",
  ".pdf": "application/pdf", ".json": "application/json", ".md": "text/markdown",
  ".csv": "text/csv", ".html": "text/html", ".htm": "text/html", ".css": "text/css",
  ".js": "text/javascript", ".mjs": "text/javascript", ".ts": "text/plain",
  ".xml": "application/xml", ".yaml": "application/yaml", ".yml": "application/yaml",
  ".zip": "application/zip", ".gz": "application/gzip", ".wasm": "application/wasm",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav",
  ".woff": "font/woff", ".woff2": "font/woff2", ".txt": "text/plain",
  ".py": "text/x-python", ".sh": "text/plain", ".toml": "text/plain",
  ".jsx": "text/plain", ".tsx": "text/plain", ".log": "text/plain",
};
const rawUrl = (filename: string) => `/api/files/raw?path=${encodeURIComponent(filename)}`;

export function tree(req: Request, res: Response) {
  const project = projectDirectory(req.user, req.query.projectPath);
  const cwd = req.query.dir === undefined ? project :
    projectChild(req.user, project, requiredString(req.query.dir, "dir"));
  const entries = fs.readdirSync(cwd, { withFileTypes: true }).flatMap(entry => {
    if (hidden.has(entry.name) || (entry.name.startsWith(".uploading-") && entry.name.endsWith(".part"))) return [];
    let filename: string;
    try {
      filename = projectChild(req.user, project, path.join(cwd, entry.name));
    } catch (error) {
      if (error instanceof HttpError && error.status === 403) return [];
      throw error;
    }
    const stats = fs.statSync(filename, { throwIfNoEntry: false });
    if (!stats || (!stats.isDirectory() && !stats.isFile())) return [];
    return [{
      name: entry.name, path: filename, relativePath: path.relative(project, filename),
      type: stats.isDirectory() ? "dir" : "file", size: stats.size, mtime: stats.mtime.toISOString(),
    }];
  });
  entries.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  res.json({ cwd, entries });
}

async function openFile(filename: string) {
  const handle = await open(fs.realpathSync(filename), fs.constants.O_RDONLY |
    fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stats = await handle.stat();
    if (!stats.isFile()) throw new HttpError(404, "File not found");
    return { handle, size: stats.size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function decode(data: Buffer) {
  if (data.some(byte => byte < 32 && byte !== 9 && byte !== 10 && byte !== 12 && byte !== 13)) return;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return undefined;
  }
}

export async function content(req: Request, res: Response) {
  const filename = workspacePath(req.user, req.query.path);
  const { handle, size } = await openFile(filename);
  try {
    const limit = 512 * 1024;
    const ext = path.extname(filename).toLowerCase();
    const mime = mimeTypes[ext];
    let text: string | undefined;
    const binaryMime = mime && /^(image\/(?!svg)|audio\/|video\/|font\/|application\/(pdf|zip|gzip|wasm))/.test(mime);
    if (size <= limit && !binaryMime) {
      const buffer = Buffer.alloc(size + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead <= size) text = decode(buffer.subarray(0, bytesRead));
    }
    const info = { path: filename, name: path.basename(filename), size };
    res.json(text === undefined
      ? { ...info, mimeType: mime || "application/octet-stream", isBinary: true, url: rawUrl(filename) }
      : { ...info, mimeType: mime || "text/plain", isBinary: false, content: text });
  } finally {
    await handle.close();
  }
}

export async function raw(req: Request, res: Response) {
  const filename = workspacePath(req.user, req.query.path);
  const { handle, size } = await openFile(filename);
  const mime = mimeTypes[path.extname(filename).toLowerCase()] || "application/octet-stream";
  if (/^(text\/html|image\/svg\+xml|application\/xml)$/.test(mime)) {
    res.set("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  }
  res.set({
    "Content-Type": mime,
    "Content-Length": String(size),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "private, no-store",
    ...(req.query.download === "1"
      ? {
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(filename))}`,
        }
      : {}),
  });
  if (!size || req.method === "HEAD" || res.destroyed || res.writableEnded) {
    await handle.close().catch(() => {});
    if (!res.destroyed && !res.writableEnded) res.end();
    return;
  }
  try {
    await pipeline(handle.createReadStream({ end: size - 1 }), res);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (
      code !== "ERR_STREAM_PREMATURE_CLOSE" &&
      code !== "ERR_STREAM_UNABLE_TO_PIPE" &&
      code !== "ECONNRESET" &&
      code !== "EPIPE"
    ) {
      throw error;
    }
  } finally {
    await handle.close().catch(() => {});
  }
}

export function upload(req: Request, res: Response) {
  const project = projectDirectory(req.user, req.body?.projectPath);
  const name = safeName(req.body?.filename, "filename").slice(0, 200);
  const mimeType = requiredString(req.body?.mimeType, "mimeType");
  const encoded = req.body?.dataBase64;
  if (typeof encoded !== "string" || encoded.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
    throw new HttpError(400, "Invalid dataBase64");
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, "") ||
      (encoded.includes("=") && bytes.toString("base64") !== encoded)) {
    throw new HttpError(400, "Invalid dataBase64");
  }
  const directory = projectChild(req.user, project, ".studio_uploads");
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  let timestamp = Date.now();
  for (;;) {
    const filename = projectChild(req.user, project, path.join(directory, `${timestamp++}-${name}`));
    try {
      fs.writeFileSync(filename, bytes, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
      throw error;
    }
    const attachment: Attachment = {
      name, path: filename, relativePath: path.relative(project, filename),
      mimeType, size: bytes.length, url: rawUrl(filename),
    };
    res.json({ attachment });
    return;
  }
}

const maxStreamUploadBytes = Math.max(
  10 * 1024 * 1024,
  (Number(process.env.MAX_UPLOAD_MB) || 10240) * 1024 * 1024
);

function uniqueFilePath(user: UserInfo, project: string, targetDir: string, name: string, overwrite: boolean): string {
  const first = projectChild(user, project, path.join(targetDir, name));
  if (overwrite || !fs.existsSync(first)) return first;
  const ext = path.extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let i = 1; i < 1000; i++) {
    const candidate = projectChild(user, project, path.join(targetDir, `${stem}(${i})${ext}`));
    if (!fs.existsSync(candidate)) return candidate;
  }
  return projectChild(user, project, path.join(targetDir, `${Date.now()}-${name}`));
}

export async function uploadStream(req: Request, res: Response) {
  req.setTimeout(0);
  res.setTimeout(0);

  const project = projectDirectory(req.user, req.query.projectPath);
  const targetDir = req.query.dir
    ? projectChild(req.user, project, requiredString(req.query.dir, "dir"))
    : project;
  if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
    throw new HttpError(404, "Target directory not found");
  }

  const name = safeName(req.query.filename, "filename").slice(0, 200);
  if (name === "." || name === ".." || name === ".git") {
    throw new HttpError(400, "Invalid filename");
  }
  const overwrite = req.query.overwrite === "1" || req.query.overwrite === "true";

  const contentLengthHeader = Number(req.headers["content-length"] || 0);
  if (Number.isFinite(contentLengthHeader) && contentLengthHeader > maxStreamUploadBytes) {
    throw new HttpError(413, `File exceeds maximum allowed upload size (${Math.round(maxStreamUploadBytes / (1024 * 1024))} MB)`);
  }

  const tmpName = `.uploading-${Date.now()}-${randomBytes(6).toString("hex")}.part`;
  const tmpPath = projectChild(req.user, project, path.join(targetDir, tmpName));
  const cleanup = () => {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
  };

  let written = 0;
  let tooLarge = false;
  const limiter = new Transform({
    transform(chunk, _enc, cb) {
      written += chunk.length;
      if (written > maxStreamUploadBytes) {
        tooLarge = true;
        cb(new HttpError(413, `File exceeds maximum allowed upload size (${Math.round(maxStreamUploadBytes / (1024 * 1024))} MB)`));
        return;
      }
      cb(null, chunk);
    },
  });

  const writer = fs.createWriteStream(tmpPath, { flags: "wx", mode: 0o600 });
  const onAborted = () => {
    limiter.destroy();
    writer.destroy();
    cleanup();
  };
  req.once("aborted", onAborted);

  try {
    await pipeline(req, limiter, writer);
    req.off("aborted", onAborted);
    if (req.destroyed && !req.complete) {
      cleanup();
      return;
    }
    const finalPath = uniqueFilePath(req.user, project, targetDir, name, overwrite);
    fs.renameSync(tmpPath, finalPath);
    const finalName = path.basename(finalPath);
    res.json({
      file: {
        name: finalName,
        path: finalPath,
        relativePath: path.relative(project, finalPath),
        size: written,
        url: rawUrl(finalPath),
      },
    });
  } catch (err) {
    req.off("aborted", onAborted);
    cleanup();
    if (tooLarge) {
      throw new HttpError(413, `File exceeds maximum allowed upload size (${Math.round(maxStreamUploadBytes / (1024 * 1024))} MB)`);
    }
    if (res.headersSent || req.aborted) return;
    throw err;
  }
}

export function attachmentsFor(user: UserInfo, project: string, value: unknown): Attachment[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value)) throw new HttpError(400, "Invalid attachments");
  return value.map(item => {
    const filename = projectChild(user, project, requiredString(item?.path, "attachment path"));
    const stats = fs.statSync(filename, { throwIfNoEntry: false });
    if (!stats?.isFile()) throw new HttpError(404, "Attachment not found");
    return {
      name: requiredString(item.name, "attachment name"),
      mimeType: requiredString(item.mimeType, "attachment mimeType"),
      path: filename, relativePath: path.relative(project, filename), size: stats.size, url: rawUrl(filename),
    };
  });
}

export async function gitStatus(req: Request, res: Response) {
  const project = projectDirectory(req.user, req.query.projectPath);
  const top = await gitRoot(req.user, project);
  if (!top) {
    res.json({ isGit: false, files: [] });
    return;
  }
  const [branch, status] = await Promise.all([
    git(project, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => git(project, ["symbolic-ref", "--short", "HEAD"])),
    git(project, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "."]),
  ]);
  const files = [];
  const records = status.split("\0");
  for (let i = 0; i < records.length && records[i]; i++) {
    const xy = records[i].slice(0, 2);
    files.push({
      path: path.relative(project, path.resolve(top, records[i].slice(3))),
      status: xy.trim(), staged: xy[0] !== " " && xy[0] !== "?",
    });
    if (/[RC]/.test(xy)) i++;
  }
  res.json({ isGit: true, branch: branch.trim(), files });
}

async function untrackedDiff(filename: string, relative: string) {
  if (!fs.lstatSync(filename, { throwIfNoEntry: false })?.isFile()) return "";
  const { handle } = await openFile(filename);
  try {
    const buffer = Buffer.alloc(200 * 1024);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const body = decode(buffer.subarray(0, bytesRead));
    const from = `a/${relative}`;
    const to = `b/${relative}`;
    const header = `diff --git ${from} ${to}\nnew file mode 100644\n`;
    if (body === undefined) return `${header}Binary files /dev/null and ${to} differ\n`;
    if (!body) return header;
    const hasNewline = body.endsWith("\n");
    const lines = (hasNewline ? body.slice(0, -1) : body).split("\n");
    return `${header}--- /dev/null\n+++ ${to}\n@@ -0,0 +1,${lines.length} @@\n` +
      lines.map(line => `+${line}\n`).join("") + (hasNewline ? "" : "\\ No newline at end of file\n");
  } finally {
    await handle.close();
  }
}

export async function gitDiff(req: Request, res: Response) {
  const project = projectDirectory(req.user, req.query.projectPath);
  const file = req.query.file === undefined ? undefined :
    projectChild(req.user, project, requiredString(req.query.file, "file"));
  if (!(await gitRoot(req.user, project))) {
    res.json({ diff: "" });
    return;
  }
  const scope = file ? path.relative(project, file) || "." : ".";
  const head = await git(project, ["rev-parse", "--verify", "HEAD"]).then(() => true, () => false);
  const gitDiffArgs = ["diff", "--no-ext-diff", "--no-textconv"];
  const [tracked, startingIndex, untracked] = await Promise.all([
    git(project, [...gitDiffArgs, ...(head ? ["HEAD"] : []), "--", scope]),
    head ? "" : git(project, [...gitDiffArgs, "--cached", "--", scope]),
    git(project, ["ls-files", "--others", "--exclude-standard", "-z", "--", scope]),
  ]);
  const diffs = [startingIndex, tracked];
  for (const relative of untracked.split("\0").filter(Boolean)) {
    let filename: string;
    try {
      filename = projectChild(req.user, project, relative);
    } catch (error) {
      if (error instanceof HttpError && error.status === 403) continue;
      throw error;
    }
    diffs.push(await untrackedDiff(filename, relative));
  }
  res.json({ diff: diffs.join("") });
}
