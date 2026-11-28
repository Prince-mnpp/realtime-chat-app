import express from "express";
import dotenv from "dotenv";
import connectdb from "./config/db.js";
import { createClient } from "redis";
import { connectRabbitMQ } from "./config/rabbitmq.js";
import UserRouter from "./routes/user.js";
import cors from "cors";
import cookieParser from "cookie-parser";
import { verifyOrigin } from "./middleware/verifyOrigin.js";


dotenv.config();

connectdb();

connectRabbitMQ();


const app = express();

app.use(cookieParser());
app.use(express.json());
app.use(verifyOrigin);

app.use(cors());

app.get("/", (req, res) => {
  res.json("hello");
})

app.use("/api/v1", UserRouter);

const port = process.env.PORT ?? 5000;

app.listen(port, () => {
  console.log(`server is running at port http://localhost:${port}`);
});