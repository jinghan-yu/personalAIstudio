import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Request, RequestHandler, Response } from "express";
import { accounts, authSecret } from "./config";
import { UserInfo } from "./types";

declare global {
  namespace Express {
    interface Request {
      user: UserInfo;
    }
  }
}

const lifetime = 30 * 24 * 60 * 60;
const cookie = { httpOnly: true, sameSite: "lax", path: "/" } as const;
const sign = (payload: string) => createHmac("sha256", authSecret).update(payload).digest("base64url");
const digest = (value: string) => createHash("sha256").update(value).digest();

function verify(token: string): UserInfo | undefined {
  if (token.length > 4096) return;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return;
  if (!timingSafeEqual(digest(signature), digest(sign(payload)))) return;
  try {
    const { username, role, exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!Number.isSafeInteger(exp) || exp <= Math.floor(Date.now() / 1000)) return;
    return accounts.find(account => account.user.username === username && account.user.role === role)?.user;
  } catch {
    return undefined;
  }
}

export const authenticate: RequestHandler = (req, res, next) => {
  const bearer = /^Bearer\s+(\S+)$/i.exec(req.get("Authorization") || "")?.[1];
  const session = req.headers.cookie?.split(";").map(part => part.trim())
    .find(part => part.startsWith("rs_token="))?.slice("rs_token=".length);
  const query = typeof req.query.token === "string" ? req.query.token : undefined;
  const user = [bearer, session, query].flatMap(token => token ? [verify(token)] : []).find(Boolean);
  if (!user) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  req.user = user;
  next();
};

export function login(req: Request, res: Response) {
  const { username, password } = req.body ?? {};
  const account = accounts.find(entry => entry.user.username === username);
  if (typeof password !== "string" ||
      !timingSafeEqual(digest(password), digest(account?.password ?? "")) || !account) {
    res.status(401).json({ error: "Invalid credentials" });
    return;
  }
  const { user } = account;
  const payload = Buffer.from(JSON.stringify({
    username: user.username, role: user.role, exp: Math.floor(Date.now() / 1000) + lifetime,
  })).toString("base64url");
  const token = `${payload}.${sign(payload)}`;
  res.cookie("rs_token", token, { ...cookie, maxAge: lifetime * 1000, secure: req.secure });
  res.json({ token, user });
}

export function logout(req: Request, res: Response) {
  res.clearCookie("rs_token", { ...cookie, secure: req.secure });
  res.json({ ok: true });
}
