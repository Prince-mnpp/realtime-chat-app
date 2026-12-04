import mongoose, { Document, Schema, Types } from "mongoose";
const schema = new Schema({
    chatId: {
        type: Schema.Types.ObjectId,
        ref: "Chat",
        required: true,
    },
    sender: {
        type: String,
        required: true,
    },
    text: String,
    image: {
        url: String,
        publicId: String,
    },
    messageType: {
        type: String,
        enum: ["text", "image"],
        default: "text",
    },
    seen: {
        type: Boolean,
        default: false,
    },
    seenAt: {
        type: Date,
        default: null,
    },
    editedAt: {
        type: Date,
        default: null,
    },
    isDeletedForEveryone: {
        type: Boolean,
        default: false,
    },
    deletedAt: {
        type: Date,
        default: null,
    },
    deletedFor: {
        type: [{
                type: Schema.Types.ObjectId,
            }],
        default: [],
    }
}, {
    timestamps: true,
});
export const Messages = mongoose.model("Messages", schema);
//# sourceMappingURL=Messages.js.map