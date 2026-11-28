import argon2 from "argon2";
import { Session } from "../model/session.js";
import dotenv from "dotenv";
import jwt, { type JwtPayload } from "jsonwebtoken";
import {createHash} from "crypto";
import { redisClient } from "../config/redis.js";

dotenv.config();

const JWT_SECRET = process.env.JWT_SECRET;
const REFRESH_TOKEN_SECRET = process.env.REFRESH_TOKEN_SECRET;

if(!JWT_SECRET || JWT_SECRET.length < 6){
  throw new Error("JWT SECRET must be atleast 6 characters long");
}

if(!REFRESH_TOKEN_SECRET || REFRESH_TOKEN_SECRET.length < 6){
  throw new Error("refresh_token must be atleast 6 characters long");
}

interface AccessTokenPayload {
  _id: string;
  name: string;
  email: string;
  isEmailValid: boolean;
  sessionId: string;
}

export const createAccessToken = (
  payload: AccessTokenPayload
): string => {
  return jwt.sign({
    user: {
      _id: payload._id,
      name: payload.name,
      email: payload.email,
      isEmailValid: payload.isEmailValid,
    },
    sessionId: payload.sessionId,
    tokenType: "access",
  },
  JWT_SECRET,
  {
    algorithm: "HS256",
    expiresIn: "15m"
  }
)
}

export const createRefreshToken = (sessionId: string): string => {
  return jwt.sign({
    sessionId,
    tokenType: "refresh",
  },
  REFRESH_TOKEN_SECRET,
  {
    algorithm: "HS256",
    expiresIn: "7d"
  }
  )
}

export const hashPassword = async (password : string) => {
  const hash = await argon2.hash(password);
  return hash;
}

export const comparePassword = async (password : string, hash: string) => {
  return await argon2.verify(hash, password);
};

interface SessionMetadata {
  ip?: string;
  userAgent?: string;
}

export const createSession = async (
  userId: string,
  metadata: SessionMetadata
) => {
  const session = await Session.create({
    userId,
    ...(metadata.ip !== undefined && { ip: metadata.ip }),
    ...(metadata.userAgent !== undefined && {
      userAgent: metadata.userAgent,
    }),
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  });

  return session;
};

export function hashtoken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export const verifyRefreshToken = (token: string) => {
  const decoded = jwt.verify(token, REFRESH_TOKEN_SECRET, {
    algorithms: ["HS256"],
  })

  const payload = decoded as JwtPayload & {
    sessionId?: unknown,
    tokenType?: unknown,
  }

  if(!decoded || !payload.sessionId || typeof payload.sessionId !== "string"){
    throw new Error("invalid refresh token");
  }

  return {
    sessionId: payload.sessionId,
    tokenType: "refresh",
  }
};

interface RateLimitOptions {
  key: string,
  limit: number,
  windowSeconds: number,
};


export const checkRateLimit = async ({
  key,
  limit,
  windowSeconds,
}: RateLimitOptions): Promise<boolean> => {
  const script = `
    local currentCount = redis.call("INCR", KEYS[1])

    if currentCount == 1 then
      redis.call("EXPIRE", KEYS[1], ARGV[1])
    end

    return currentCount
  `;

  const currentCount = Number(
    await redisClient.eval(script, {
      keys: [key],
      arguments: [String(windowSeconds)],
    })
  );

  return currentCount <= limit;
};
