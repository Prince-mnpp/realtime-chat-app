import mongoose, { Document, Types } from "mongoose";
export interface IMessage extends Document {
    chatId: Types.ObjectId;
    sender: string;
    text?: string;
    image?: {
        url: string;
        publicId: string;
    };
    messageType: "text" | "image";
    seen: boolean;
    seenAt?: Date;
    editedAt?: Date | null;
    isDeletedForEveryone: boolean;
    deletedAt?: Date | null;
    deletedFor: Types.ObjectId[];
    createdAt: Date;
    updatedAt: Date;
}
export declare const Messages: mongoose.Model<IMessage, {}, {}, {}, Document<unknown, {}, IMessage, {}, mongoose.DefaultSchemaOptions> & IMessage & Required<{
    _id: Types.ObjectId;
}> & {
    __v: number;
} & {
    id: string;
}, any, IMessage>;
//# sourceMappingURL=Messages.d.ts.map