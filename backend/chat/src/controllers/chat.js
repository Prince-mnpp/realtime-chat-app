import axios from "axios";
import TryCatch from "../config/TryCatch.js";
import { Chat } from "../models/Chat.js";
import { Messages } from "../models/Messages.js";
import { getRecieverSocketId, io } from "../config/socket.js";
import { Types } from "mongoose";
export const createNewChat = TryCatch(async (req, res) => {
    const userId = req.user?._id;
    const { otherUserId } = req.body;
    if (!otherUserId) {
        res.status(400).json({
            message: "Other userid is required",
        });
        return;
    }
    const existingChat = await Chat.findOne({
        users: { $all: [userId, otherUserId], $size: 2 },
    });
    if (existingChat) {
        res.json({
            message: "Chat already exitst",
            chatId: existingChat._id,
        });
        return;
    }
    const newChat = await Chat.create({
        users: [userId, otherUserId],
    });
    res.status(201).json({
        message: "New Chat created",
        chatId: newChat._id,
    });
});
export const getAllChats = TryCatch(async (req, res) => {
    const userId = req.user?._id;
    if (!userId) {
        res.status(400).json({
            message: " UserId missing",
        });
        return;
    }
    const chats = await Chat.find({ users: userId }).sort({ updatedAt: -1 });
    const chatWithUserData = await Promise.all(chats.map(async (chat) => {
        const otherUserId = chat.users.find((id) => id.toString() !== userId.toString());
        const unseenCount = await Messages.countDocuments({
            chatId: chat._id,
            sender: { $ne: userId },
            seen: false,
        });
        try {
            const { data } = await axios.get(`${process.env.USER_SERVICE}/api/v1/user/${otherUserId}`);
            return {
                user: data,
                chat: {
                    ...chat.toObject(),
                    latestMessage: chat.latestMessage || null,
                    unseenCount,
                },
            };
        }
        catch (error) {
            console.log(error);
            return {
                user: { _id: otherUserId, name: "Unknown User" },
                chat: {
                    ...chat.toObject(),
                    latestMessage: chat.latestMessage || null,
                    unseenCount,
                },
            };
        }
    }));
    res.json({
        chats: chatWithUserData,
    });
});
export const sendMessage = TryCatch(async (req, res) => {
    const senderId = req.user?._id;
    const { chatId, text } = req.body;
    const imageFile = req.file;
    if (!senderId) {
        res.status(401).json({
            message: "unauthorized",
        });
        return;
    }
    if (!chatId) {
        res.status(400).json({
            message: "ChatId Required",
        });
        return;
    }
    if (!text && !imageFile) {
        res.status(400).json({
            message: "Either text or image is required",
        });
        return;
    }
    const chat = await Chat.findById(chatId);
    if (!chat) {
        res.status(404).json({
            message: "Chat not found",
        });
        return;
    }
    const isUserInChat = chat.users.some((userId) => userId.toString() === senderId.toString());
    if (!isUserInChat) {
        res.status(403).json({
            message: "You are not a participant of this chat",
        });
        return;
    }
    const otherUserId = chat.users.find((userId) => userId.toString() !== senderId.toString());
    if (!otherUserId) {
        res.status(401).json({
            message: "No other user",
        });
        return;
    }
    //socket setup
    const receiverSocketId = getRecieverSocketId(otherUserId.toString());
    let isReceiverInChatRoom = false;
    if (receiverSocketId) {
        const receiverSocket = io.sockets.sockets.get(receiverSocketId);
        if (receiverSocket && receiverSocket.rooms.has(chatId)) {
            isReceiverInChatRoom = true;
        }
    }
    let messageData = {
        chatId: chatId,
        sender: senderId,
        seen: isReceiverInChatRoom,
        seenAt: isReceiverInChatRoom ? new Date() : undefined,
    };
    if (imageFile) {
        messageData.image = {
            url: imageFile.path,
            publicId: imageFile.filename,
        };
        messageData.messageType = "image";
        messageData.text = text || "";
    }
    else {
        messageData.text = text;
        messageData.messageType = "text";
    }
    const message = new Messages(messageData);
    const savedMessage = await message.save();
    const latestMessageText = imageFile ? "📷 Image" : text;
    await Chat.findByIdAndUpdate(chatId, {
        latestMessage: {
            text: latestMessageText,
            sender: senderId,
        },
        updatedAt: new Date(),
    }, { new: true });
    //emit to sockets
    io.to(chatId).emit("newMessage", savedMessage);
    if (receiverSocketId) {
        io.to(receiverSocketId).emit("newMessage", savedMessage);
    }
    const senderSocketId = getRecieverSocketId(senderId.toString());
    if (senderSocketId) {
        io.to(senderSocketId).emit("newMessage", savedMessage);
    }
    if (isReceiverInChatRoom && senderSocketId) {
        io.to(senderSocketId).emit("messagesSeen", {
            chatId: chatId,
            seenBy: otherUserId,
            messageIds: [savedMessage._id],
        });
    }
    res.status(201).json({
        message: savedMessage,
        sender: senderId,
    });
});
export const getMessagesByChat = TryCatch(async (req, res) => {
    const userId = req.user?._id?.toString();
    const { chatId } = req.params;
    if (!userId) {
        return res.status(401).json({
            message: "Unauthorized",
        });
    }
    // Validate chat ID
    if (typeof (chatId) !== "string" || !Types.ObjectId.isValid(chatId)) {
        return res.status(400).json({
            message: "Invalid chat ID",
        });
    }
    // Find chat
    const chat = await Chat.findById(chatId);
    if (!chat) {
        return res.status(404).json({
            message: "Chat not found",
        });
    }
    // Check membership
    const isUserInChat = chat.users.some((chatUserId) => chatUserId === userId);
    if (!isUserInChat) {
        return res.status(403).json({
            message: "You are not a participant of this chat",
        });
    }
    // Only visible incoming messages should be marked as seen
    const visibleIncomingMessages = {
        chatId,
        sender: { $ne: userId },
        seen: false,
        isDeletedForEveryone: { $ne: true },
        deletedFor: { $ne: userId },
    };
    const messagesToMarkSeen = await Messages.find(visibleIncomingMessages).select("_id");
    await Messages.updateMany(visibleIncomingMessages, {
        $set: {
            seen: true,
            seenAt: new Date(),
        },
    });
    // Fetch messages visible to this user
    const messages = await Messages.find({
        chatId,
        isDeletedForEveryone: { $ne: true },
        deletedFor: { $ne: userId },
    }).sort({ createdAt: 1 });
    // Find the other participant
    const otherUserId = chat.users.find((id) => id !== userId);
    let otherUser = {
        _id: otherUserId,
        name: "Unknown User",
    };
    if (otherUserId) {
        try {
            const { data } = await axios.get(`${process.env.USER_SERVICE}/api/v1/user/${otherUserId}`);
            otherUser = data;
        }
        catch (error) {
            console.log("Failed to fetch other user:", error);
        }
    }
    // Notify the other participant that messages were seen
    if (messagesToMarkSeen.length > 0 && otherUserId) {
        const otherUserSocketId = getRecieverSocketId(otherUserId);
        if (otherUserSocketId) {
            io.to(otherUserSocketId).emit("messagesSeen", {
                chatId,
                seenBy: userId,
                messageIds: messagesToMarkSeen.map((msg) => msg._id),
            });
        }
    }
    return res.json({
        messages,
        user: otherUser,
    });
});
export const deleteMessageForMe = TryCatch(async (req, res) => {
    const messageId = req.params.messageId;
    if (typeof messageId !== "string" || !Types.ObjectId.isValid(messageId)) {
        return res.status(400).json({
            message: "Invalid message ID",
        });
    }
    const userId = req.user?._id;
    if (!userId) {
        res.status(401).json({
            message: "Unauthorized user"
        });
        return;
    }
    const message = await Messages.findById(messageId);
    if (!message) {
        res.status(404).json({
            message: "Message not found",
        });
        return;
    }
    const chat = await Chat.findOne({
        _id: message.chatId,
        users: userId,
    });
    if (!chat) {
        res.status(403).json({
            message: "You are not a participant of this chat",
        });
        return;
    }
    if (message.isDeletedForEveryone) {
        res.status(400).json({
            message: "This msg is already deleted",
        });
        return;
    }
    await Messages.updateOne({
        _id: messageId,
    }, {
        $addToSet: {
            deletedFor: userId,
        }
    });
    return res.status(200).json({
        success: true,
        message: "Message deleted Successfully",
        messageId,
    });
});
export const deleteMessageForEveryone = TryCatch(async (req, res) => {
    const userId = req.user?._id;
    const messageId = req.params.messageId;
    if (!userId) {
        res.status(401).json({
            message: "Unauthorized"
        });
        return;
    }
    if (typeof (messageId) !== "string" || !Types.ObjectId.isValid(messageId)) {
        res.status(400).json({
            message: "Invalid message Id",
        });
        return;
    }
    const message = await Messages.findById(messageId);
    if (!message) {
        res.status(404).json({
            message: "messge not found",
        });
        return;
    }
    const chat = await Chat.findOne({
        _id: message.chatId,
        users: userId,
    });
    if (!chat) {
        res.status(403).json({
            message: "You are not a participant of this chat",
        });
        return;
    }
    if (message.sender !== userId) {
        res.status(403).json({
            message: "You can only delete your own messages for everyone",
        });
        return;
    }
    if (message.isDeletedForEveryone) {
        res.status(400).json({
            message: "Message is already deleted",
        });
        return;
    }
    const deletedMessage = await Messages.findOneAndUpdate({
        _id: messageId,
        sender: userId,
        isDeletedForEveryone: { $ne: true },
    }, {
        $set: {
            isDeletedForEveryone: true,
            deletedAt: new Date(),
            text: "",
            image: null,
        }
    }, {
        new: true,
    });
    if (!deletedMessage) {
        res.status(409).json({
            message: "Message was already deleted",
        });
        return;
    }
    io.to(message.chatId.toString()).emit("messageDeleted", {
        messageId: message._id,
        chatId: message.chatId,
        deletedBy: userId,
        deletedType: "everyone",
    });
    res.status(200).json({
        message: "Message deleted for everyone",
        messageId,
    });
    return;
});
//# sourceMappingURL=chat.js.map