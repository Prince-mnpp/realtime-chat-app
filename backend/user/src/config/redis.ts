import { configDotenv } from "dotenv";
import { createClient } from "redis";

configDotenv();

const redisUrl = process.env.REDIS_URL;

if (!redisUrl) {
  throw new Error("REDIS_URL is not defined");
}

export const redisClient = createClient({
  url: redisUrl,
  pingInterval: 30000, // after every 3 seconds redis try to retry creating client ... if it fails
  socket: {
    tls: true,
    connectTimeout: 20000, // Give Upstash TLS 20 seconds to establish
    reconnectStrategy: (retries) => Math.min(retries * 500, 3000)
  }
});

redisClient.on("error", (error) => {
  console.error("Redis Client Error:", error);
});

redisClient.connect()
  .then(() => {
    console.log("connected to redis");
  })
  .catch(console.error);
