import express from "express";
import { connectDB } from "./utils/features.js";
import dotenv from "dotenv";
import { errorMiddleware } from "./middlewares/error.js";
import cookieParser from "cookie-parser";
import { Server } from "socket.io";
import { createServer } from "http";
import { NEW_MESSAGE, NEW_MESSAGE_ALERT, START_TYPING } from "./constants/events.js";
import { v4 as uuid } from "uuid";
import { getSockets } from "./lib/helper.js";
import { Message } from "./models/message.js";
import cors from "cors"; 
import {v2 as cloudinary} from "cloudinary";
import { corsOptions } from "./constants/config.js";
import { socketAuthenticator } from "./middlewares/auth.js";
import userRoute from "./routes/user.js";
import chatRoute from "./routes/chat.js";
import adminRoute from "./routes/admin.js";
import { ONLINE_USERS, STOP_TYPING } from "./constants/events.js";
import registerTicTacToe from "./sockets/tictactoe.js";
import registerFourInARow from "./sockets/fourinarow.js";
import registerCallHandlers from "./sockets/calls.js";




dotenv.config({
   path: "./.env",
});

const mongoURI = process.env.MONGO_URI;
const port = process.env.PORT || 3000;
const envMode = (process.env.NODE_ENV || "PRODUCTION").trim();
const adminSecretKey = process.env.ADMIN_SECRET_KEY || 
"Hello World";
// userId -> number of connected sockets (tabs/devices). A user is online
// while they have at least one connection, like WhatsApp.
const onlineUserCounts = new Map();
const getOnlineUsers = () => Array.from(onlineUserCounts.keys());

connectDB(mongoURI);
cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,


});

const app = express();
const server = createServer(app);
const io = new Server(server, {
    cors: corsOptions,
});

app.set("io", io);
registerTicTacToe(io);
registerFourInARow(io);


app.use(express.json());
app.use(cookieParser());
app.use(cors(corsOptions));

app.use("/api/v1/user", userRoute);
app.use("/api/v1/chat", chatRoute);
app.use("/api/v1/admin", adminRoute);


app.get("/", (req, res) => {
    res.send("Hello World!");
});

io.use((socket, next) => {
    cookieParser()(socket.request, socket.request.res,
        async (err) => await socketAuthenticator(err, socket, next)
    );
});


io.on("connection", (socket) => {
    const user =  socket.user;
    const userKey = user._id.toString();

    socket.join(userKey);

    const connections = (onlineUserCounts.get(userKey) || 0) + 1;
    onlineUserCounts.set(userKey, connections);
    if (connections === 1) io.emit(ONLINE_USERS, getOnlineUsers());
    else socket.emit(ONLINE_USERS, getOnlineUsers());

    // Client asks for the current list when a page mounts
    socket.on(ONLINE_USERS, () => socket.emit(ONLINE_USERS, getOnlineUsers()));

    // Voice / video call signaling
    registerCallHandlers(io, socket, (id) => onlineUserCounts.has(id));


    socket.on(NEW_MESSAGE, async({chatId,members,message})=> {


        const messageForDB = {
            content: message,
            sender: user._id,
            chat: chatId,
        };

        let savedMessage;
        try {
            savedMessage = await Message.create(messageForDB);
        } catch (error) {
            console.error("Failed to save message:", error.message);
            return;
        }

        const messageForRealTime = {
            content: message,
            _id: savedMessage._id,
            sender:{
                _id: user._id,
                name: user.name,
            },
            chat: chatId,
            createdAt: new Date().toISOString(),
        };

        const membersSocket = getSockets(members);
        io.to(membersSocket).emit(NEW_MESSAGE,{
            chatId,
            message: messageForRealTime,
        });
        io.to(membersSocket).emit(NEW_MESSAGE_ALERT, { chatId });
    });

    socket.on(START_TYPING,({members,chatId}) => {
        const membersSockets = getSockets(members);
        socket.to(membersSockets).emit(START_TYPING,{chatId});
    });


    socket.on(STOP_TYPING,({members,chatId}) => {
        const membersSockets = getSockets(members);
        socket.to(membersSockets).emit(STOP_TYPING, {chatId});
    });

    socket.on("disconnect", () => {
        const left = (onlineUserCounts.get(userKey) || 1) - 1;
        if (left > 0) {
            onlineUserCounts.set(userKey, left);
            return;
        }
        onlineUserCounts.delete(userKey);
        io.emit(ONLINE_USERS, getOnlineUsers());
    });

});

app.use(errorMiddleware);

server.listen(port, () => {
    console.log(`Server is running on port ${port} in ${envMode} Mode`);
});

export {
    envMode, adminSecretKey
}

