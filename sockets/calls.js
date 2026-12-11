// Voice/video call signaling for WebRTC.
// Audio and video travel directly between the two browsers (peer to peer);
// this server only relays the small setup messages (offer, answer, network
// candidates) and the ringing / accept / reject / end events.

import { v4 as uuid } from "uuid";

export const CALL_EVENTS = {
  CALL_USER: "CALL_USER", // caller -> server
  INCOMING_CALL: "INCOMING_CALL", // server -> callee (all tabs)
  CALL_ACCEPT: "CALL_ACCEPT", // callee -> server
  CALL_ACCEPTED: "CALL_ACCEPTED", // server -> caller
  CALL_REJECT: "CALL_REJECT", // callee -> server
  CALL_END: "CALL_END", // either -> server (hang up / cancel)
  CALL_ENDED: "CALL_ENDED", // server -> other side, with a reason
  CALL_FAILED: "CALL_FAILED", // server -> caller (offline / busy)
  CALL_STARTED: "CALL_STARTED", // server -> caller, with the callId
  CALL_HANDLED_ELSEWHERE: "CALL_HANDLED_ELSEWHERE", // other tabs of callee
  WEBRTC_SIGNAL: "WEBRTC_SIGNAL", // offer / answer / ice, both ways
};

const RING_TIMEOUT_MS = 35000;

// callId -> { callId, type, callerId, calleeId, callerSocket, calleeSocket, status, timer }
const calls = new Map();
// userId -> callId (a user can be in one call at a time)
const userCall = new Map();

const endCall = (io, callId, reason, endedBySocket) => {
  const call = calls.get(callId);
  if (!call) return;
  clearTimeout(call.timer);
  calls.delete(callId);
  userCall.delete(call.callerId);
  userCall.delete(call.calleeId);

  const payload = { callId, reason };
  // Tell everyone involved except the socket that ended it
  if (call.callerSocket !== endedBySocket) io.to(call.callerSocket).emit(CALL_EVENTS.CALL_ENDED, payload);
  if (call.calleeSocket) {
    if (call.calleeSocket !== endedBySocket) io.to(call.calleeSocket).emit(CALL_EVENTS.CALL_ENDED, payload);
  } else {
    // Still ringing: stop the ring on all of the callee's tabs
    io.to(call.calleeId).emit(CALL_EVENTS.CALL_ENDED, payload);
  }
};

export default function registerCallHandlers(io, socket, isOnline) {
  const user = socket.user;
  const me = user._id.toString();

  socket.on(CALL_EVENTS.CALL_USER, ({ to, type = "video", chatId } = {}) => {
    const calleeId = to?.toString();
    if (!calleeId || calleeId === me) return;
    const callType = type === "audio" ? "audio" : "video";

    if (!isOnline(calleeId))
      return socket.emit(CALL_EVENTS.CALL_FAILED, { reason: "offline" });
    if (userCall.has(me))
      return socket.emit(CALL_EVENTS.CALL_FAILED, { reason: "self-busy" });
    if (userCall.has(calleeId))
      return socket.emit(CALL_EVENTS.CALL_FAILED, { reason: "busy" });

    const callId = uuid();
    const call = {
      callId,
      type: callType,
      chatId,
      callerId: me,
      calleeId,
      callerSocket: socket.id,
      calleeSocket: null,
      status: "ringing",
    };
    call.timer = setTimeout(() => endCall(io, callId, "no-answer"), RING_TIMEOUT_MS);
    calls.set(callId, call);
    userCall.set(me, callId);
    userCall.set(calleeId, callId);

    socket.emit(CALL_EVENTS.CALL_STARTED, { callId });
    io.to(calleeId).emit(CALL_EVENTS.INCOMING_CALL, {
      callId,
      type: callType,
      chatId,
      from: { _id: me, name: user.name, avatar: user.avatar?.url },
    });
  });

  socket.on(CALL_EVENTS.CALL_ACCEPT, ({ callId } = {}) => {
    const call = calls.get(callId);
    if (!call || call.calleeId !== me || call.status !== "ringing") return;

    clearTimeout(call.timer);
    call.status = "active";
    call.calleeSocket = socket.id;

    // Stop ringing on the callee's other tabs/devices
    socket.to(me).emit(CALL_EVENTS.CALL_HANDLED_ELSEWHERE, { callId });
    io.to(call.callerSocket).emit(CALL_EVENTS.CALL_ACCEPTED, { callId });
  });

  socket.on(CALL_EVENTS.CALL_REJECT, ({ callId } = {}) => {
    const call = calls.get(callId);
    if (!call || call.calleeId !== me || call.status !== "ringing") return;
    socket.to(me).emit(CALL_EVENTS.CALL_HANDLED_ELSEWHERE, { callId });
    endCall(io, callId, "rejected", socket.id);
  });

  socket.on(CALL_EVENTS.CALL_END, ({ callId } = {}) => {
    const call = calls.get(callId);
    if (!call || (call.callerId !== me && call.calleeId !== me)) return;
    const reason = call.status === "ringing" ? "cancelled" : "ended";
    endCall(io, callId, reason, socket.id);
  });

  // Relay WebRTC offer / answer / ICE candidates to the other device
  socket.on(CALL_EVENTS.WEBRTC_SIGNAL, ({ callId, data } = {}) => {
    const call = calls.get(callId);
    if (!call || call.status !== "active" || !data) return;
    const target =
      socket.id === call.callerSocket
        ? call.calleeSocket
        : socket.id === call.calleeSocket
        ? call.callerSocket
        : null;
    if (target) io.to(target).emit(CALL_EVENTS.WEBRTC_SIGNAL, { callId, data });
  });

  socket.on("disconnect", () => {
    const callId = userCall.get(me);
    const call = callId && calls.get(callId);
    if (!call) return;
    // Only end it if this socket was actually part of the call
    if (call.callerSocket === socket.id || call.calleeSocket === socket.id)
      endCall(io, callId, "disconnected", socket.id);
  });
}
