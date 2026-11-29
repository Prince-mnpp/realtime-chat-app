import express from "express";
import isAuth from "../middlewares/isAuth.js";
import { createNewChat, deleteMessageForMe, getAllChats, getMessagesByChat, sendMessage } from "../controllers/chat.js";
import { upload } from "../middlewares/multer.js";

const router = express.Router();

router.post("/chat/new", isAuth, createNewChat);

router.get("/chat/all", isAuth, getAllChats);

router.post("/message", isAuth, upload.single("image"), sendMessage);

router.get("/message/:chatId", isAuth, getMessagesByChat);

router.delete("/message/:messageId", isAuth, deleteMessageForMe);

export default router;
