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

function projectInfo(project: string, root: string, isRoot: boolean, isGit: boolean) {
  return { id: project, name: path.basename(project) || project, path: project, root, isRoot, isGit };
}

export async function projects(req: Request, res: Response) {
  const projects = [];
  for (const root of req.user.roots) {
    fs.mkdirSync(workspacePath(req.user, root), { recursive: true });
    projects.push(projectInfo(root, root, true, Boolean(await gitRoot(req.user, root))));
    const children = fs.readdirSync(root, { withFileTypes: true });
    for (const child of children) {
      if (child.name.startsWith(".") || !child.isDirectory()) continue;
      const project = projectChild(req.user, root, child.name);
      projects.push(projectInfo(project, root, false, Boolean(await gitRoot(req.user, project))));
    }
  }
  res.json({ projects });
}

export function createProject(req: Request, res: Response) {
  const name = safeName(req.body?.name, "name");
  if (name === "." || name === ".git") throw new HttpError(400, "Invalid name");
  const root = workspacePath(req.user, req.body?.root ?? req.user.roots[0], "root");
  const project = projectChild(req.user, root, name);
  fs.mkdirSync(project, { recursive: true });
  res.json({ project: projectInfo(project, root, false, false) });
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
  if (!size || req.method === "HEAD") {
    await handle.close();
    res.end();
    return;
  }
  await pipeline(handle.createReadStream({ end: size - 1 }), res);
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
