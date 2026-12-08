const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 10000;
const MAX_PLAYERS = 4;
const REPORT_EMAIL = "modcuabi.com@gmail.com";

const server = http.createServer((req, res) => {
  if (req.method === "POST" && req.url === "/bug-report") {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString();
      if (body.length > 64 * 1024) req.destroy();
    });
    req.on("end", async () => {
      try {
        const data = JSON.parse(body || "{}");
        const subject = String(data.subject || "Hata Bildirimi").slice(0, 120);
        const message = String(data.message || "").slice(0, 4000);
        if (!message.trim()) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Mesaj boş" }));
          return;
        }

        const entry = `[${new Date().toISOString()}] ${subject}: ${message}\n`;
        console.log("=== YENİ HATA BİLDİRİMİ ===\n" + entry);
        fs.appendFile(path.join(__dirname, "bug_reports.log"), entry, () => {});

        // İsteğe bağlı: Render Environment'a RESEND_API_KEY eklenirse doğrudan e-posta da atar
        if (process.env.RESEND_API_KEY) {
          await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              from: "Parkur Hata Bildir <onboarding@resend.dev>",
              to: [REPORT_EMAIL],
              subject: `[Parkur Hata] ${subject}`,
              text: message,
            }),
          }).catch((e) => console.error("Mail gönderim hatası:", e));
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }

  res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Parkour Relay Server Running\n");
});

const wss = new WebSocketServer({ server });

// code -> { code, name, password, codeOnly, hostId, inMatch, players: Map<id, {ws, id, name, charIndex}> }
const rooms = new Map();
let nextClientId = 2; // 1 is reserved conceptually if needed, each client gets unique int id

function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  do {
    code = "";
    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
  } while (rooms.has(code));
  return code;
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(obj));
  }
}

function broadcastRoom(room, obj, excludeId = null) {
  const msg = JSON.stringify(obj);
  for (const [id, p] of room.players.entries()) {
    if (id !== excludeId && p.ws.readyState === 1) {
      p.ws.send(msg);
    }
  }
}

function serializePlayers(room) {
  const out = {};
  for (const [id, p] of room.players.entries()) {
    out[String(id)] = {
      name: p.name,
      char_index: p.charIndex,
      ready: true,
    };
  }
  return out;
}

function getPublicRooms() {
  const list = [];
  for (const room of rooms.values()) {
    if (!room.codeOnly && room.players.size < MAX_PLAYERS) {
      list.push({
        code: room.code,
        name: room.name,
        count: room.players.size,
        max: MAX_PLAYERS,
        has_pass: room.password !== "",
        in_match: room.inMatch,
      });
    }
  }
  return list;
}

function removeClientFromRoom(ws) {
  if (!ws.roomCode) return;
  const room = rooms.get(ws.roomCode);
  if (!room) {
    ws.roomCode = null;
    return;
  }

  const leaving = room.players.get(ws.clientId);
  room.players.delete(ws.clientId);
  ws.roomCode = null;

  if (!leaving) return;

  if (room.players.size === 0) {
    rooms.delete(room.code);
    return;
  }

  // Kurucu düşerse odadaki bir sonraki oyuncuyu kurucu yap (oda kapanmasın!)
  if (ws.clientId === room.hostId) {
    const nextHost = room.players.keys().next().value;
    room.hostId = nextHost;
  }

  broadcastRoom(room, {
    type: "peer_left",
    peer_id: ws.clientId,
    name: leaving.name,
    host_id: room.hostId,
    players: serializePlayers(room),
  });
}

wss.on("connection", (ws) => {
  ws.clientId = nextClientId++;
  ws.roomCode = null;

  send(ws, { type: "welcome", id: ws.clientId });

  ws.on("message", (raw) => {
    let data;
    try {
      data = JSON.parse(raw.toString());
    } catch {
      return;
    }

    switch (data.type) {
      case "list_rooms": {
        send(ws, { type: "rooms_list", rooms: getPublicRooms() });
        break;
      }

      case "create_room": {
        removeClientFromRoom(ws);
        const code = generateRoomCode();
        const uname = String(data.username || "Kurucu").trim() || "Kurucu";
        const room = {
          code,
          name: String(data.room_name || "Parkur Odası").trim() || "Parkur Odası",
          password: String(data.password || ""),
          codeOnly: Boolean(data.code_only),
          hostId: ws.clientId,
          inMatch: false,
          seed: 1,
          players: new Map(),
        };
        room.players.set(ws.clientId, {
          ws,
          id: ws.clientId,
          name: uname,
          charIndex: 0,
        });
        rooms.set(code, room);
        ws.roomCode = code;

        send(ws, {
          type: "room_created",
          code,
          host_id: room.hostId,
          players: serializePlayers(room),
        });
        break;
      }

      case "join_room": {
        removeClientFromRoom(ws);
        const code = String(data.code || "").trim().toUpperCase();
        const room = rooms.get(code);
        if (!room) {
          send(ws, { type: "join_rejected", reason: "Oda bulunamadı! Kodu kontrol et." });
          return;
        }
        if (room.players.size >= MAX_PLAYERS) {
          send(ws, { type: "join_rejected", reason: "Oda dolu! (Maksimum 4 kişi)" });
          return;
        }
        if (room.password !== "" && String(data.password || "") !== room.password) {
          send(ws, { type: "join_rejected", reason: "Oda şifresi hatalı!" });
          return;
        }
        const uname = String(data.username || "").trim();
        if (!uname) {
          send(ws, { type: "join_rejected", reason: "Geçerli bir kullanıcı adı girin." });
          return;
        }
        for (const p of room.players.values()) {
          if (p.name.toLowerCase() === uname.toLowerCase()) {
            send(ws, {
              type: "join_rejected",
              reason: `Bu kullanıcı adı ('${uname}') odada zaten kullanılıyor!`,
            });
            return;
          }
        }

        // Find first free character 0..3
        let freeChar = -1;
        for (let idx = 0; idx < 4; idx++) {
          let taken = false;
          for (const p of room.players.values()) {
            if (p.charIndex === idx) {
              taken = true;
              break;
            }
          }
          if (!taken) {
            freeChar = idx;
            break;
          }
        }
        if (freeChar < 0) {
          send(ws, { type: "join_rejected", reason: "Boş karakter kalmadı!" });
          return;
        }

        room.players.set(ws.clientId, {
          ws,
          id: ws.clientId,
          name: uname,
          charIndex: freeChar,
        });
        ws.roomCode = code;

        send(ws, {
          type: "join_accepted",
          code,
          room_name: room.name,
          host_id: room.hostId,
          players: serializePlayers(room),
        });

        if (room.inMatch) {
          // Oyun zaten başladıysa yeni/tekrar bağlanan oyuncuyu direkt maça sok
          send(ws, {
            type: "match_started",
            seed: room.seed,
            players: serializePlayers(room),
          });
          broadcastRoom(
            room,
            {
              type: "peer_joined_match",
              peer_id: ws.clientId,
              name: uname,
              char_index: freeChar,
              players: serializePlayers(room),
            },
            ws.clientId
          );
        } else {
          broadcastRoom(
            room,
            {
              type: "peer_joined",
              name: uname,
              players: serializePlayers(room),
            },
            ws.clientId
          );
        }
        break;
      }

      case "select_char": {
        const room = rooms.get(ws.roomCode);
        if (!room) return;
        const charIdx = Number(data.char_index);
        for (const [id, p] of room.players.entries()) {
          if (id !== ws.clientId && p.charIndex === charIdx) {
            send(ws, {
              type: "char_rejected",
              reason: "Bu karakter başka bir oyuncu tarafından seçildi!",
            });
            return;
          }
        }
        const me = room.players.get(ws.clientId);
        if (me) {
          me.charIndex = charIdx;
          broadcastRoom(room, {
            type: "lobby_updated",
            players: serializePlayers(room),
          });
        }
        break;
      }

      case "start_match": {
        const room = rooms.get(ws.roomCode);
        if (!room || ws.clientId !== room.hostId) return;
        room.inMatch = true;
        room.seed = Number(data.seed || 1);
        broadcastRoom(room, {
          type: "match_started",
          seed: room.seed,
          players: serializePlayers(room),
        });
        break;
      }

      case "leave_room": {
        removeClientFromRoom(ws);
        break;
      }

      case "state":
      case "voice": {
        const room = rooms.get(ws.roomCode);
        if (!room) return;
        data.from_id = ws.clientId;
        broadcastRoom(room, data, ws.clientId);
        break;
      }

      case "bump": {
        const room = rooms.get(ws.roomCode);
        if (!room) return;
        const target = room.players.get(Number(data.target_id));
        if (target) {
          data.from_id = ws.clientId;
          send(target.ws, data);
        }
        break;
      }
    }
  });

  ws.on("close", () => {
    removeClientFromRoom(ws);
  });
});

server.listen(PORT, () => {
  console.log(`Parkour Relay Server listening on port ${PORT}`);
});
