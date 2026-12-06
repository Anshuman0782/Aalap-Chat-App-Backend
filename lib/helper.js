
export const getOtherMember = (members, userId) => 
     members.find((member) => member.id.toString() !== 
    userId.toString());

// Every socket joins a room named after its user id, so emitting to these
// rooms reaches all of a user's open tabs/devices.
export const getSockets = (users = []) =>
    users.filter(Boolean).map((user) => (user._id || user).toString());
  
export const getBase64 = (file) =>
    `data:${file.mimetype};base64,${file.buffer.toString("base64")}`;