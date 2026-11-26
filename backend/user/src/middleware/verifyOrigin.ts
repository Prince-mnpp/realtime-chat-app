import type { NextFunction, Request, Response } from "express";
import { configDotenv } from "dotenv";

configDotenv();

const FRONTEND_URL = process.env.FRONTEND_URL;

if(!FRONTEND_URL){
  throw new Error("FRONTEND_URL must be configured");
}

const allowedOrigin = new URL(FRONTEND_URL).origin;

export const verifyOrigin = (req: Request, res: Response, next: NextFunction): void => {
  if(["GET", "HEAD", "OPTIONS"].includes(req.method)){
    next();
    return;
  }

  const origin = req.headers.origin;

  if(!origin){
    return next();
  }

  if(!origin || origin !== allowedOrigin){
    res.status(403).json({
      message: "Request origin is not allowed",
    })
    return;
  }

  next();
}