import { TryCatch } from "../middlewares/error.js";
import { ErrorHandler } from "../utils/utility.js";
import { Chat } from "../models/chat.js";
import { deleteFilesFromClodinary, emitEvent, uploadFilesToCloudinary } from "../utils/features.js";
import { ALERT, MESSAGE_DELETED, NEW_MESSAGE, NEW_MESSAGE_ALERT, REFETCH_CHATS } from "../constants/events.js";
import { getOtherMember } from "../lib/helper.js";
import { User } from "../models/user.js";
import { Message } from "../models/message.js";
import mongoose from "mongoose";



const newGroupChat = TryCatch( async(req,res,next) => {

    const { name, members } = req.body;

    const allMembers = [...members, req.user];
    await Chat.create({
        name,
        groupChat: true,
        creator: req.user,
        members: allMembers,

    });
    emitEvent(req, ALERT, allMembers, `Welcome to ${name} groups`);
    emitEvent(req, REFETCH_CHATS, members);

    return res.status(201).json({
        success: true,
        message: "Group Cheated",

    });

});


const getMyChats = TryCatch( async(req,res,next) => {

    const chats = await Chat.find({ members: req.user }).populate(
        "members",
        "name avatar"

    );

    // Latest visible message of each chat, for WhatsApp-style previews
    const lastMessages = await Message.aggregate([
        {
            $match: {
                chat: { $in: chats.map((c) => c._id) },
                deletedFor: { $ne: new mongoose.Types.ObjectId(req.user) },
            },
        },
        { $sort: { createdAt: -1 } },
        {
            $group: {
                _id: "$chat",
                content: { $first: "$content" },
                sender: { $first: "$sender" },
                createdAt: { $first: "$createdAt" },
                attachments: { $first: { $size: { $ifNull: ["$attachments", []] } } },
                deletedForEveryone: { $first: "$deletedForEveryone" },
            },
        },
    ]);
    const lastByChat = new Map(lastMessages.map((m) => [m._id.toString(), m]));

    const transformedCats = chats.map(({_id,name,members,groupChat,updatedAt}) => {

        const otherMember = getOtherMember(members, req.user);
        const last = lastByChat.get(_id.toString());

        return{
            _id,
            groupChat,
            lastMessage: last
                ? {
                    content: last.deletedForEveryone ? "" : (last.content || "").slice(0, 120),
                    hasAttachment: !last.deletedForEveryone && last.attachments > 0,
                    deleted: !!last.deletedForEveryone,
                    sender: last.sender,
                    createdAt: last.createdAt,
                }
                : null,
            lastActivity: last?.createdAt || updatedAt,
            avatar: groupChat ? members.slice(0,3).map(({avatar}) => avatar.url)
            : [otherMember.avatar.url],
            name: groupChat ? name : otherMember.name ,
            members: members.reduce((prev,curr) =>{

                if(curr._id.toString() !== req.user.toString()){
                    prev.push(curr._id);
                }
                return prev;
            },[]),

        };
    });
    // Most recent conversations first
    transformedCats.sort((a, b) => new Date(b.lastActivity) - new Date(a.lastActivity));

    return res.status(200).json({
        success: true,
        chats: transformedCats,
        

    });
});
  
    const getMyGroups = TryCatch (async (req, res, next) => {

        const chats = await Chat.find({
            members: req.user,
            groupChat: true,
            creator: req.user
        }).populate("members", "name avatar");
    const groups = chats.map(({ members, _id, groupChat, name }) => ({
        _id,
        groupChat,
        name,
        avatar: members.slice(0, 3).map(({ avatar }) => avatar.url ),
    }));
    return res.status(200).json({
        success: true,
        groups,
    });
    });


    const addMembers = TryCatch (async (req, res, next) => {

        const { chatId, members } = req.body;

        const chat = await Chat.findById(chatId);

        if(!chat) return next(new ErrorHandler("Chat not found",400));


        if(!chat.groupChat) 
            return next(new ErrorHandler("This is not a group chat",404));


        if(chat.creator.toString() !== req.user.toString())
            return next(new ErrorHandler("You Are Not Allowed to add members",403));
        const allNewMembersPromise = members.map((i) => User.findById(i, "name"));

        const allNewMembers = await Promise.all(allNewMembersPromise);

        const uniqueMembers = allNewMembers
        .filter((i) => !chat.members.includes(i._id.toString()))
        .map((i) =>i._id);
        chat.members.push(...uniqueMembers);
    
        if(chat.members.length >100)
            return  next(new ErrorHandler("Groups members Limit reached",400));
        await chat.save();
        const allUserName = allNewMembers.map((i) => i.name).join(",");

        emitEvent(
            req,
            ALERT,
            chat.members,
            `${allUserName} have been added in the group`
        );
        emitEvent(req, REFETCH_CHATS, chat.members);

    return res.status(200).json({
        success: true,
        message: "members added successfully",
    });
    });

    const removeMember = TryCatch(async (req, res, next) => {

        const { userId, chatId } = req.body;
        const [ chat, userThatWillBeRemoved ] = await Promise.all([
            Chat.findById(chatId),
            User.findById(userId, "name"),
        ]);
        if (!chat) return next(new ErrorHandler("Chat not found",404));


        if (!chat.groupChat) 
            return next(new ErrorHandler("This is not a group chat",400));


        if (chat.creator.toString() !== req.user.toString())
            return next(new ErrorHandler("You Are Not Allowed to add members",403));

        if (chat.members.length <= 2)
            return next(new ErrorHandler("Group must have at least 2 Members", 400));

        const allMembers = chat.members.map((i) => i.toString());
        chat.members = chat.members.filter((member) => member.toString() !== userId.toString());

        await chat.save();
        emitEvent(
            req,
            ALERT,
            chat.members,
            {message:`${userThatWillBeRemoved.name} has been removed from the group`,chatId}
        );
        emitEvent(req, REFETCH_CHATS, allMembers);

        return res.status(200).json({
            success: true,
            message: "Member Removed Successfully",
        });
    });

    const leaveGroup = TryCatch (async (req, res, next) => {
        const chatId = req.params.id;

        const chat = await Chat.findById(chatId);

     
        if(!chat) return next(new ErrorHandler("Chat not found",404));


        if(!chat.groupChat) 
            return next(new ErrorHandler("This is not a group chat",400));

        const remainingMembers = chat.members.filter(
            (member) => member.toString() !== req.user.toString()
    );

        if (remainingMembers.length < 2)
            return next(new ErrorHandler("Group Must Have at Least 2 Members", 400));


        if(chat.creator.toString() === req.user.toString()){
            const randomElement = Math.floor(Math.random() * remainingMembers.length);
            const newCreator = remainingMembers[randomElement];
            chat.creator = newCreator;
        }
        chat.members = remainingMembers;

       const [user] = await Promise.all([
        User.findById(req.user, "name"),chat.save(),
    ]);
        
        emitEvent(
            req,
            ALERT,
            chat.members,{
            chatId,
            message:`User ${user.name} has left the group`,
    });

        return res.status(200).json({
            success: true,
            message: "Leave Group Successfully",
        });
    });

    const sendAttachments = TryCatch(async (req, res, next) => {
        const { chatId } = req.body;

        const files = req.files || [];
        if(files.length < 1) return next(new ErrorHandler("Please provide attachments", 400));
        
        if(files.length > 10)
            return next(new ErrorHandler("File Can't be more then 10",400));



        const [chat, me ] = await Promise.all([
            Chat.findById(chatId),
            User.findById(req.user, "name"),
        ]);

        if(!chat) return next(new ErrorHandler("Chat Not Found",404));

        
       
       const attachments = await uploadFilesToCloudinary(files);

        const messageForDB = { 
            content: "",
            attachments,
            sender: me._id, 
            chat: chatId ,
        };

            const message = await Message.create(messageForDB);

        const messageForRealTime = { 
            ...messageForDB,
            _id: message._id,
            createdAt: message.createdAt,
            sender: {
                _id: me._id,
                name: me.name,
            },
            };

        emitEvent(req, NEW_MESSAGE, chat.members, {
            message: messageForRealTime,
        chatId,
    });

    emitEvent(req,NEW_MESSAGE_ALERT, chat.members, { chatId })


        return res.status(200).json({
            success: true,
            message,
    });
});


// Details for the profile / group info panel
const getChatInfo = TryCatch(async (req, res, next) => {
    const chat = await Chat.findById(req.params.id)
        .populate("members", "name username bio avatar createdAt")
        .lean();
    if (!chat) return next(new ErrorHandler("Chat not found", 404));

    const me = req.user.toString();
    if (!chat.members.some((m) => m._id.toString() === me))
        return next(new ErrorHandler("You are not allowed to access this chat", 403));

    const toUser = (u) => ({
        _id: u._id,
        name: u.name,
        username: u.username,
        bio: u.bio,
        avatar: u.avatar?.url,
        createdAt: u.createdAt,
    });

    // Recent shared photos/videos/files (not deleted for me or everyone)
    const mediaMessages = await Message.find({
        chat: chat._id,
        deletedForEveryone: { $ne: true },
        deletedFor: { $ne: req.user },
        "attachments.0": { $exists: true },
    })
        .sort({ createdAt: -1 })
        .limit(12)
        .select("attachments createdAt")
        .lean();
    const media = mediaMessages
        .flatMap((m) => m.attachments.map((a) => ({ url: a.url, createdAt: m.createdAt })))
        .slice(0, 12);

    const info = {
        _id: chat._id,
        groupChat: chat.groupChat,
        createdAt: chat.createdAt,
        media,
    };

    if (chat.groupChat) {
        info.name = chat.name;
        info.creator = chat.creator;
        info.members = chat.members.map(toUser);
    } else {
        const other = chat.members.find((m) => m._id.toString() !== me);
        info.user = other ? toUser(other) : null;
    }

    return res.status(200).json({ success: true, info });
});

const getChatDetails = TryCatch (async (req, res, next) => {


    if(req.query.populate==="true"){
        const chat = await Chat.findById(req.params.id).populate("members", "name avatar").lean();

        if(!chat) return next(new ErrorHandler("Chat not Found", 404));
        chat.members = chat.members.map(({_id, name, avatar }) => ({
        _id,
        name,
        avatar: avatar.url,
    }));

        return res.status(200).json({
            success: true,
            chat,
        });

    } else {

        const chat = await Chat.findById(req.params.id);
        if(!chat) return next(new ErrorHandler("Chat not Found", 404));

        return res.status(200).json({
            success: true,
            chat,
        });

    }

});

const renameGroup = TryCatch(async (req,res,next) => {


    const chatId = req.params.id;
    const {name} = req.body;

    const chat = await Chat.findById(chatId);
    if(!chat) return next(new ErrorHandler("Chat not Found", 404));
    if(!chat.groupChat) return next(new ErrorHandler("This is not a group chat", 400));

    if(chat.creator.toString() !== req.user.toString())
        return next(new ErrorHandler("You Are Not Allowed to Rename The Group", 403));
    chat.name = name;
    await chat.save();

    emitEvent(req, REFETCH_CHATS, chat.members);
    
    return res.status(200).json({
        success: true,
        message: "Group Rename Successfully",
    });
    
});

const deleteChat = TryCatch(async(req, res, next) => {

    const chatId = req.params.id;
    const {name} = req.body;

    const chat = await Chat.findById(chatId);
    if(!chat) return next(new ErrorHandler("Chat not Found", 404));

    const members = chat.members;

    if(chat.groupChat && chat.creator.toString() !== req.user.toString())
        return next(new ErrorHandler("You are not allowed to delete the Chat", 403));

    if(!chat.groupChat && !chat.members.includes(req.user.toString())){
        return next(new ErrorHandler("You are not allowed to delete the Chat", 403)
    );
    }

    const messagesWithAttachments = await Message.find({ chat: chatId,attachments: { $exists: true, $ne: [] },
     });
     const public_ids = [];

     messagesWithAttachments.forEach(({ attachments }) => 
        attachments.forEach(({ public_id }) => 
            public_ids.push(public_id))
    );

    await Promise.all([
            deleteFilesFromClodinary(public_ids),
            chat.deleteOne(),
            Message.deleteMany({ chat: chatId }),
    ]);

    emitEvent(req, REFETCH_CHATS, members );

    return res.status(200).json({
        success: true,
        message: "Chat Deleted Successfully",
    });


});





// Delete messages: type "me" hides them only for this user,
// type "everyone" removes them for all members (sender only).
const deleteMessages = TryCatch(async (req, res, next) => {
    const { chatId, messageIds, type } = req.body;

    const chat = await Chat.findById(chatId);
    if (!chat) return next(new ErrorHandler("Chat not found", 404));

    if (!chat.members.some((m) => m.toString() === req.user.toString()))
        return next(new ErrorHandler("You are not allowed to access this chat", 403));

    const messages = await Message.find({ _id: { $in: messageIds }, chat: chatId });
    if (messages.length === 0)
        return next(new ErrorHandler("Messages not found", 404));

    if (type === "everyone") {
        const notMine = messages.some(
            (m) => m.sender.toString() !== req.user.toString()
        );
        if (notMine)
            return next(
                new ErrorHandler("You can only delete your own messages for everyone", 403)
            );

        const public_ids = [];
        messages.forEach(({ attachments }) =>
            attachments.forEach(({ public_id }) => public_ids.push(public_id))
        );

        const ids = messages.map((m) => m._id);
        await Promise.all([
            deleteFilesFromClodinary(public_ids),
            Message.updateMany(
                { _id: { $in: ids } },
                { $set: { deletedForEveryone: true, content: "", attachments: [] } }
            ),
        ]);

        emitEvent(req, MESSAGE_DELETED, chat.members, {
            chatId,
            messageIds: ids.map(String),
        });

        return res.status(200).json({
            success: true,
            message: ids.length > 1 ? "Messages deleted for everyone" : "Message deleted for everyone",
        });
    }

    await Message.updateMany(
        { _id: { $in: messages.map((m) => m._id) } },
        { $addToSet: { deletedFor: req.user } }
    );

    return res.status(200).json({
        success: true,
        message: messages.length > 1 ? "Messages deleted" : "Message deleted",
    });
});

const getMessages = TryCatch(async (req,res, next) => {

    const chatId = req.params.id;
    const { page = 1 } = req.query;

    const resultPerPage = 20;
    const skip = (page - 1) * resultPerPage;

    const chat = await Chat.findById(chatId);

    if (!chat) return next(new ErrorHandler("Chat not found", 404));

    if(!chat.members.includes(req.user.toString())) 
        return next(
    new ErrorHandler("You are not allowed to access this chat, 403")
    );


    // Hide messages this user deleted "for me"
    const visibleFilter = { chat: chatId, deletedFor: { $ne: req.user } };

    const [rawMessages, totalMessagesCount ] = await Promise.all([
        Message.find(visibleFilter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(resultPerPage)
        .populate("sender", "name avatar")
        .lean(),Message.countDocuments(visibleFilter),

    ]);

    // Strip content of messages deleted for everyone
    const messages = rawMessages.map(({ deletedFor, ...m }) =>
        m.deletedForEveryone ? { ...m, content: "", attachments: [] } : m
    );
    const totalPages = Math.ceil(totalMessagesCount / resultPerPage) || 0;
   

    return res.status(200).json({
        success: true,
        messages: messages.reverse(),
        totalPages,

    });
});


 

export { 
    deleteMessages,
    getChatInfo,
    newGroupChat, 
    getMyChats, 
    getMyGroups, 
    addMembers, 
    removeMember, 
    leaveGroup,
    sendAttachments,
    getChatDetails,
    renameGroup,
    deleteChat,
    getMessages,
};