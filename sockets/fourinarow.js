// Four in a Row: drop discs into a 7x6 grid, first to line up four wins.
// The server owns the board, so moves are validated here (no cheating).
// Supports quick match, private rooms with a code, and rematches.

const ROWS = 6;
const COLS = 7;

const makeRoomCode = (taken) => {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do {
    code = Array.from({ length: 6 }, () =>
      chars[Math.floor(Math.random() * chars.length)]
    ).join("");
  } while (taken.has(code));
  return code;
};

const emptyBoard = () => Array.from({ length: ROWS }, () => Array(COLS).fill(0));

// Returns the 4+ winning cells through (row, col), or null
const findWin = (board, row, col) => {
  const player = board[row][col];
  const directions = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];

  for (const [dr, dc] of directions) {
    const cells = [[row, col]];
    for (const sign of [1, -1]) {
      let r = row + dr * sign;
      let c = col + dc * sign;
      while (r >= 0 && r < ROWS && c >= 0 && c < COLS && board[r][c] === player) {
        cells.push([r, c]);
        r += dr * sign;
        c += dc * sign;
      }
    }
    if (cells.length >= 4) return cells;
  }
  return null;
};

const cleanName = (name) =>
  (name || "Player").toString().trim().slice(0, 20) || "Player";

export default function registerFourInARow(io) {
  const nsp = io.of("/fourinarow");

  const players = new Map(); // socketId -> { socket, name, roomCode }
  const rooms = new Map(); // code -> room
  const queue = []; // socketIds waiting for a quick match

  const removeFromQueue = (id) => {
    const i = queue.indexOf(id);
    if (i !== -1) queue.splice(i, 1);
  };

  const publicState = (room) => ({
    code: room.code,
    board: room.board,
    turn: room.turn, // 1 or 2
    winner: room.winner, // 0 none, 1, 2, or "draw"
    winningCells: room.winningCells,
    lastMove: room.lastMove,
    scores: room.scores,
    players: {
      1: players.get(room.seats[1])?.name || null,
      2: players.get(room.seats[2])?.name || null,
    },
  });

  const broadcast = (room, event = "state") => {
    [1, 2].forEach((seat) => {
      const p = players.get(room.seats[seat]);
      p?.socket.emit(event, { ...publicState(room), you: seat });
    });
  };

  const resetBoard = (room) => {
    room.board = emptyBoard();
    room.winner = 0;
    room.winningCells = [];
    room.lastMove = null;
    room.rematch = new Set();
    // Loser of the last game (or alternate) starts next
    room.turn = room.nextStarter;
    room.nextStarter = room.nextStarter === 1 ? 2 : 1;
  };

  const createRoom = (firstId) => {
    const code = makeRoomCode(new Set(rooms.keys()));
    const room = {
      code,
      seats: { 1: firstId, 2: null },
      scores: { 1: 0, 2: 0 },
      nextStarter: 1,
    };
    resetBoard(room);
    rooms.set(code, room);
    players.get(firstId).roomCode = code;
    return room;
  };

  const leaveRoom = (id) => {
    const player = players.get(id);
    if (!player?.roomCode) return;
    const room = rooms.get(player.roomCode);
    player.roomCode = null;
    if (!room) return;

    const seat = room.seats[1] === id ? 1 : 2;
    room.seats[seat] = null;
    const otherId = room.seats[seat === 1 ? 2 : 1];

    if (otherId) {
      const other = players.get(otherId);
      other.roomCode = null;
      other.socket.emit("opponentLeft");
    }
    rooms.delete(room.code);
  };

  nsp.on("connection", (socket) => {
    players.set(socket.id, { socket, name: "Player", roomCode: null });

    socket.on("quickMatch", ({ name } = {}) => {
      const me = players.get(socket.id);
      me.name = cleanName(name);
      leaveRoom(socket.id);
      removeFromQueue(socket.id);

      const opponentId = queue.shift();
      if (!opponentId || !players.has(opponentId)) {
        queue.push(socket.id);
        socket.emit("waiting", { code: null });
        return;
      }

      const room = createRoom(opponentId);
      room.seats[2] = socket.id;
      me.roomCode = room.code;
      broadcast(room, "start");
    });

    socket.on("createRoom", ({ name } = {}) => {
      const me = players.get(socket.id);
      me.name = cleanName(name);
      leaveRoom(socket.id);
      removeFromQueue(socket.id);

      const room = createRoom(socket.id);
      socket.emit("waiting", { code: room.code });
    });

    socket.on("joinRoom", ({ name, code } = {}) => {
      const me = players.get(socket.id);
      const room = rooms.get((code || "").toString().trim().toUpperCase());

      if (!room) return socket.emit("joinError", { message: "Room not found." });
      if (room.seats[1] && room.seats[2])
        return socket.emit("joinError", { message: "Room is full." });
      if (room.seats[1] === socket.id)
        return socket.emit("joinError", { message: "This is your own room." });

      me.name = cleanName(name);
      leaveRoom(socket.id);
      removeFromQueue(socket.id);

      room.seats[2] = socket.id;
      me.roomCode = room.code;
      broadcast(room, "start");
    });

    socket.on("dropDisc", ({ col } = {}) => {
      const me = players.get(socket.id);
      const room = rooms.get(me?.roomCode);
      if (!room || room.winner || !room.seats[1] || !room.seats[2]) return;

      const seat = room.seats[1] === socket.id ? 1 : 2;
      if (room.turn !== seat) return;
      if (!Number.isInteger(col) || col < 0 || col >= COLS) return;

      // Lowest empty row in this column
      let row = -1;
      for (let r = ROWS - 1; r >= 0; r--) {
        if (room.board[r][col] === 0) {
          row = r;
          break;
        }
      }
      if (row === -1) return; // column full

      room.board[row][col] = seat;
      room.lastMove = { row, col };

      const win = findWin(room.board, row, col);
      if (win) {
        room.winner = seat;
        room.winningCells = win;
        room.scores[seat] += 1;
        room.nextStarter = seat === 1 ? 2 : 1; // loser starts next
      } else if (room.board[0].every((cell) => cell !== 0)) {
        room.winner = "draw";
      } else {
        room.turn = seat === 1 ? 2 : 1;
      }

      broadcast(room);
    });

    socket.on("rematch", () => {
      const me = players.get(socket.id);
      const room = rooms.get(me?.roomCode);
      if (!room || !room.winner) return;

      room.rematch.add(socket.id);
      if (room.rematch.size === 2) {
        resetBoard(room);
        broadcast(room, "start");
        return;
      }

      const otherId = room.seats[room.seats[1] === socket.id ? 2 : 1];
      players.get(otherId)?.socket.emit("rematchOffer", { from: me.name });
      socket.emit("rematchWaiting");
    });

    socket.on("leave", () => {
      removeFromQueue(socket.id);
      leaveRoom(socket.id);
    });

    socket.on("disconnect", () => {
      removeFromQueue(socket.id);
      leaveRoom(socket.id);
      players.delete(socket.id);
    });
  });
}
