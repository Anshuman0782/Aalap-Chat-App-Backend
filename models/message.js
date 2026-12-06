import mongoose, { model, Schema, Types } from "mongoose";

const schema = new Schema({

    content: String,
    

    attachments: [
        {
                public_id: {
                    type: String,
                    required: true,
                },
                url: {
                    type: String,
                    required: true,
            },
        },
    ],

    sender: {
        type: Types.ObjectId,
        ref: "User",
        required: true,
    },
    chat: {
        type: Types.ObjectId,
        // ref: "Chat",
        required: true,
    },
    // Users who chose "Delete for me"
    deletedFor: [
        {
            type: Types.ObjectId,
            ref: "User",
        },
    ],
    // Sender chose "Delete for everyone"
    deletedForEveryone: {
        type: Boolean,
        default: false,
    },
},
{
    timestamps: true,
    
}
);
export const Message = mongoose.models.Message || model("Message", schema);

