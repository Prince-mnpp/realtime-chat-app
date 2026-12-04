import type { Request, Response } from "express";
import TryCatch from "../config/TryCatch.js";
import { publishToQueue } from "../config/rabbitmq.js";
import {User} from "../model/User.js";
import { generateToken } from "../config/generateToken.js";
import type { AuthenticatedRequest } from "../middleware/isAuth.js";
import { forgotPasswordSchema, loginUserSchema, registerUserSchema, resetPasswordSchema } from "../validators/user.js";
import { checkRateLimit, comparePassword, createAccessToken, createRefreshToken, createSession, hashPassword, hashtoken, verifyRefreshToken } from "../utils/user.js";
import { Session } from "../model/session.js";
import { randomBytes, createHash } from "crypto";
import { redisClient } from "../config/redis.js";

export const registerUser = TryCatch(async(req: Request, res: Response) => {
  const { data, error } = registerUserSchema.safeParse(req.body);

  if (error) {
    res.status(400).json({
      message: error.issues[0]?.message ?? "Invalid input",
    });
    return;
  }

  const {name, email, mobileNumber, password} = data;

  const userExist = await User.findOne({email});

  if(userExist){
    res.status(409).json({
      message: "User already exists"
    })
    return;
  }

  const passwordHash = await hashPassword(password);

  const registrationIp: string | undefined = req.ip;

  const user = await User.create({
    name,
    email,
    mobileNumber,
    passwordHash,
    emailVerified: true,
    ...(registrationIp ? { registrationIp } : {}),
  })

  const session = await createSession(user._id.toString(), {
  ...(registrationIp !== undefined && { ip: registrationIp }),
  ...(req.headers["user-agent"] !== undefined && {
    userAgent: req.headers["user-agent"],
  }),
});

  const accessToken = createAccessToken({
    _id: user._id.toString(),
    name: user.name,
    email: user.email,
    isEmailValid: user.emailVerified,
    sessionId: session.id,
  })

  const refreshToken = createRefreshToken(session.id);

  session.refreshTokenHash = hashtoken(refreshToken);
  await session.save();

  const cookieConfig = {
    httpOnly : true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
  };

  res.cookie("access_token", accessToken, {
    ...cookieConfig,
    maxAge: 15 * 60 * 1000,
    path: "/"
  })

  res.cookie("refresh_token", refreshToken, {
    ...cookieConfig,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/",
  });

  res.status(201).json({
    message: "Registration Successfull",

    user: {
      id: user._id.toString,
      name: user.name,
      email: user.email,
      mobileNumber: user.mobileNumber,
      emailVerified: user.emailVerified,
    },
  });
});

export const refreshAccessToken = TryCatch(async (req: Request, res: Response) => {
  const token = req.cookies?.refresh_token;

  if(!token){
    res.status(401).json({
      message: "Refresh token is required",
    });
    return;
  }

  let decoded: ReturnType<typeof verifyRefreshToken>;

  try {
    decoded = verifyRefreshToken(token);
  } catch (error) {
    res.status(401).json({
      message: "invalid or expired token",
    })
    return;
  }

  const session = await Session.findById(decoded.sessionId).select("+refreshTokenHash");

  if(
    !session ||
    session.revoked ||
    session.expiresAt.getTime() <= Date.now() ||
    !session.refreshTokenHash
  )  {
    res.status(401).json({
      message: "Session is invalid or expired"
    })
    return;
  }

  if(session.refreshTokenHash !== hashtoken(token)){
    res.status(401).json({
      message: "Refresh token is no longer valid",
    });
    return;
  }

  const user = await User.findById(session.userId);

  if(!user){
    res.status(401).json({
      message: "User no longer exists"
    })
    return;
  }

  const newAccessToken = createAccessToken({
    _id: user._id.toString(),
    name: user.name,
    email: user.email,
    isEmailValid: user.emailVerified,
    sessionId: session.id,
  })

  const newRefreshToken = createRefreshToken(session._id.toString());

  const oldHash = session.refreshTokenHash;
  const newHash = hashtoken(newRefreshToken);

  const result = await Session.updateOne(
    {
      _id: session._id,
      refreshTokenHash: oldHash,
      revoked: false,
      expiresAt : { $gt: new Date() },
    },
    {
      $set: { refreshTokenHash: newHash}
    }
  );

  if(result.modifiedCount !== 1){
    res.status(401).json({
      message : "Refresh token has already been used or revoked"
    });
    return;
  }

  const cookieConfig = {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax" as const,
      path: "/",
    };

    res.cookie("access_token", newAccessToken, {
      ...cookieConfig,
      maxAge: 15 * 60 * 1000,
    });

    res.cookie("refresh_token", newRefreshToken, {
      ...cookieConfig,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    res.status(200).json({
      message: "Tokens refreshed successfully",
    });
});


export const logoutUser = TryCatch(
  async (req: Request, res: Response) => {
    const token = req.cookies?.refresh_token;

    if (token) {
      try {
        const decoded = verifyRefreshToken(token);

        await Session.updateOne(
          { _id: decoded.sessionId },
          { $set: { revoked: true, refreshTokenHash: null } }
        );
      } catch {
        // Invalid token: still continue with logout.
      }
    }

    const cookieOptions = {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax" as const,
      path: "/",
    };

    res.clearCookie("access_token", cookieOptions);
    res.clearCookie("refresh_token", cookieOptions);

    res.status(200).json({
      message: "Logged out successfully",
    });
  }
);


export const loginUser = TryCatch(
  async (req: Request, res: Response) => {

    // 1. Validate request body
    const { data, error } = loginUserSchema.safeParse(req.body);

    if (error) {
      res.status(400).json({
        message: error.issues[0]?.message ?? "Invalid input",
      });
      return;
    }

    const { email, password } = data;

    const normalizedEmail = email.toLowerCase().trim();

const emailKey = createHash("sha256")
  .update(normalizedEmail)
  .digest("hex");

const ip = req.ip || "unknown";

const [ipAllowed, emailAllowed] = await Promise.all([
  checkRateLimit({
    key: `login:ip:${ip}`,
    limit: 10,
    windowSeconds: 900,
  }),

  checkRateLimit({
    key: `login:email:${emailKey}`,
    limit: 5,
    windowSeconds: 900,
  }),
]);

if (!ipAllowed || !emailAllowed) {
  res.status(429).json({
    message: "Too many login attempts. Please try again later.",
  });
  return;
}

    // 2. Find user and explicitly retrieve passwordHash
    const user = await User.findOne({ email }).select("+passwordHash");

    if (!user || !user.passwordHash) {
      res.status(401).json({
        message: "Invalid email or password",
      });
      return;
    }

    // 3. Compare password
    const isPasswordValid = await comparePassword(
      password,
      user.passwordHash
    );

    if (!isPasswordValid) {
      res.status(401).json({
        message: "Invalid email or password",
      });
      return;
    }

    // 4. Check email verification
    if (!user.emailVerified) {
      res.status(403).json({
        message: "Please verify your email before logging in",
      });
      return;
    }

    // 5. Capture login metadata
    const loginIp = req.ip;
    const userAgent = req.headers["user-agent"];

    // 6. Create a new session for this device
    const session = await createSession(
      user._id.toString(),
      {
        ...(loginIp !== undefined && { ip: loginIp }),
        ...(userAgent !== undefined && { userAgent }),
      }
    );

    // 7. Generate access token
    const accessToken = createAccessToken({
      _id: user._id.toString(),
      name: user.name,
      email: user.email,
      isEmailValid: user.emailVerified,
      sessionId: session._id.toString(),
    });

    // 8. Generate refresh token
    const refreshToken = createRefreshToken(
      session._id.toString()
    );

    // 9. Store only the hashed refresh token
    session.refreshTokenHash = hashtoken(refreshToken);
    await session.save();

    // 10. Update last login IP
    if (loginIp) {
      user.lastLoginIp = loginIp;
      await user.save();
    }

    // 11. Configure cookies
    const cookieConfig = {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax" as const,
      path: "/",
    };

    // 12. Set access token cookie
    res.cookie("access_token", accessToken, {
      ...cookieConfig,
      maxAge: 15 * 60 * 1000,
    });

    // 13. Set refresh token cookie
    res.cookie("refresh_token", refreshToken, {
      ...cookieConfig,
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    // 14. Send response
    res.status(200).json({
      message: "Login successful",
      user: {
      id: user._id.toString,
      name: user.name,
      email: user.email,
      mobileNumber: user.mobileNumber,
      emailVerified: user.emailVerified,
    },
    });
  }
);


export const verifyUser = TryCatch(async(req, res) => {
  const {email, otp: enteredOtp} = req.body;

  if(!email || !enteredOtp){
    res.status(400).json({
      message: "Email and otp are required",
    });
    return;
  }

  const otpKey = `otp:${email}`;

  const storedOtp = await redisClient.get(otpKey);

  if(!storedOtp ){
    res.status(400).json({
      message: "otp expired",
    })
    return;
  }
   if(storedOtp !== enteredOtp){
    res.status(400).json({
      message: "Invalid otp: Please enter a valid otp",
    })
    return;
   }

   await redisClient.del(otpKey);

   let user = await User.findOne({ email });

   if(!user){
    const name = email.slice(0, 8);
    user = await User.create({ name, email });
   }

   const token = generateToken(user);

   res.json({
    message:"User verified successfully",
    user,
    token,
   });
});

export const myProfile = TryCatch(async(req:AuthenticatedRequest, res: Response) => {
  const user = req.user;

  res.json(user);
});

export const updateName = TryCatch(async(req: AuthenticatedRequest, res) => {
  const user = await User.findById(req.user?._id);

  if(!user){
    res.status(404).json({
      message:"Please Login",
    });
    return;
  }

  user.name = req.body.name;

  await user.save();

  const token = generateToken(user);

  res.json({
    message: "User Updated",
    user,
    token,
  });
});

export const getAllUsers = TryCatch(async(req: AuthenticatedRequest, res) => {
  if(!req.user?._id){
    res.status(401).json({
      message: "Authentication Required"
    })
    return;
  }

  const users = await User.find({ _id: { $ne: req.user._id } });

  res.json(users);
});

export const getAUser = TryCatch(async(req, res) => {
  const user = await User.findById(req.params.id);

  res.json(user);
})

export const forgotPassword = TryCatch(async(req: Request, res: Response) => {
  const {data, error} = forgotPasswordSchema.safeParse(req.body);

  if(error){
    res.status(400).json({
      message: error.issues[0]?.message?? "Invalid email",
    })
    return;
  }

  const {email} = data;

  const normalizedEmail = email.toLowerCase().trim();

  const emailKey = createHash("sha256").update(normalizedEmail).digest("hex");

  const ip = req.ip || "unknown";

  const [ipAllowed, emailAllowed] = await Promise.all([
    checkRateLimit({
      key: `forgot-password:ip:${ip}`,
      limit: 10,
      windowSeconds: 900,
    }),

    checkRateLimit({
      key: `forgot-password:email:${emailKey}`,
      limit: 3,
      windowSeconds: 900,
    })
  ]);

  if(!ipAllowed || !emailAllowed){
    res.status(429).json({
      message:  "Too many requests. Please try again later",
    });
    return;
  }

  const user = await User.findOne({email}).select("+passwordResetTokenHash").select("+passwordResetExpires");

  const response = "An email will be sent to your email if it is registered...";

  if(!user){
    res.status(200).json({
      message: response,
    })
    return;
  }

  const resetToken = randomBytes(32).toString("hex");

  const resetTokenHash = createHash("sha256").update(resetToken).digest("hex");

  const resetTokenExpires = new Date(Date.now() + 15 * 60 * 1000);

  user.passwordResetTokenHash = resetTokenHash;
  user.passwordResetExpires = resetTokenExpires;

  await user.save();

  // password reset link

  const frontendUrl = process.env.FRONTEND_URL;

  if(!frontendUrl){
    throw new Error("FRONTEND_URL is not configured");
  }

  const resetLink = new URL(
    "/reset-password",
    frontendUrl
  );

  resetLink.searchParams.set("token", resetToken);

  const message = {
    to : user.email,
    subject: "Reset Your Password",
    body: `You requested a password reset.

          Click the link below to reset your password:

          ${resetLink.toString()}

          This link expires in 15 minutes.

          If you did not request this, please ignore this email.`,
  };

  await publishToQueue("send-otp", message);

  res.status(200).json({
    message: response,
  });
});

export const resetPassword = TryCatch(async(req: Request, res: Response) => {
  const {data, error} = resetPasswordSchema.safeParse(req.body);

  if(error){
    res.status(400).json({
      message: error.issues[0]?.message ?? "Invalid input",
    });
    return;
  }

  const {token, newPassword} = data;

  const resetTokenHash = createHash("sha256").update(token).digest("hex");

  const user = await User.findOne({
    passwordResetTokenHash: resetTokenHash,
    passwordResetExpires: {$gt : new Date()},
  }).select("+passwordResetTokenHash +passwordResetExpires");

  if(!user){
    res.status(400).json({
      message: "Invalid or expired password reset token"
    });
    return;
  }

  const passwordHash = await hashPassword(newPassword);

  user.passwordHash = passwordHash;
  user.passwordResetTokenHash = undefined;
  user.passwordResetExpires = undefined;

  await user.save();

  await Session.updateMany(
    {
      userId: user._id,
      revoked: false,
    },
    {
      $set:{
        revoked: true,
        refreshTokenHash: null,
      }
    }
  );

  const cookieConfig = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
  }

  res.clearCookie("access_token", cookieConfig);
  res.clearCookie("refresh_token", cookieConfig);

  res.status(200).json({
    message: "Password reset successfully. Please login again",
  });
});
