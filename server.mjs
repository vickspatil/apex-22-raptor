#!/usr/bin/env node
// APEX-22 // Zero-Dependency LAN HTTP + RFC 6455 WebSocket Multiplayer Server
// Serves static assets + real-time dogfight multiplayer on a single port (default 8088).

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8088;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.stl': 'model/stl',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const FFA_COLORS = [
  '#38bdf8', '#fb7185', '#4ade80', '#facc15',
  '#c084fc', '#fb923c', '#2dd4bf', '#f472b6',
];

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const addrs = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        addrs.push({ iface: name, ip: net.address, url: `http://${net.address}:${PORT}` });
      }
    }
  }
  return addrs;
}

// ============================================================================
// MINIMAL ZERO-DEPENDENCY RFC 6455 WEBSOCKET CONNECTION
// ============================================================================
class WSClient {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.closed = false;
    this.onMessage = null;
    this.onClose = null;

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._handleClose());
    socket.on('error', () => this._handleClose());
  }

  _handleClose() {
    if (this.closed) return;
    this.closed = true;
    if (this.onClose) this.onClose();
  }

  _onData(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buf.length < 4) return;
        payloadLen = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buf.length < 10) return;
        payloadLen = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }

      if (payloadLen > 1024 * 1024) {
        this.close();
        return;
      }

      const maskLen = masked ? 4 : 0;
      const frameLen = offset + maskLen + payloadLen;
      if (this.buf.length < frameLen) return;

      let payload = this.buf.subarray(offset + maskLen, frameLen);
      if (masked) {
        const mask = this.buf.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      }
      this.buf = this.buf.subarray(frameLen);

      if (opcode === 0x8) {
        this.close();
        return;
      } else if (opcode === 0x9) {
        this._sendFrame(0xA, payload); // Pong
      } else if (opcode === 0x1) {
        if (this.onMessage) {
          try {
            this.onMessage(payload.toString('utf8'));
          } catch {
            // ignore malformed JSON
          }
        }
      }
    }
  }

  _sendFrame(opcode, payloadBuf) {
    if (this.closed || this.socket.destroyed) return;
    const len = payloadBuf.length;
    let header;
    if (len < 126) {
      header = Buffer.allocUnsafe(2);
      header[0] = 0x80 | opcode;
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.allocUnsafe(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    try {
      this.socket.write(Buffer.concat([header, payloadBuf]));
    } catch {
      this._handleClose();
    }
  }

  sendJSON(obj) {
    if (this.closed) return;
    const raw = Buffer.from(JSON.stringify(obj), 'utf8');
    this._sendFrame(0x1, raw);
  }

  ping() {
    this._sendFrame(0x9, Buffer.alloc(0));
  }

  close() {
    if (this.closed) return;
    try {
      this._sendFrame(0x8, Buffer.alloc(0));
      this.socket.end();
    } catch {
      // ignore
    }
    this._handleClose();
  }
}

// ============================================================================
// AUTHORITATIVE GAME ROOM STATE
// ============================================================================
const RING_COUNT = 16;
const DRONE_COUNT = 10;

let nextPlayerId = 1;
const players = new Map(); // id -> player obj

const room = {
  phase: 'lobby',          // 'lobby' | 'playing' | 'ended'
  mode: 'ffa',             // 'ffa' (Singles) | 'teams' (Alpha vs Bravo)
  spawnMode: 'runway',     // 'runway' (takeoff from airbase) | 'air' (instant airborne)
  durationSec: 180,        // Custom match timer in seconds (0 = unlimited)
  timeRemaining: 180,
  hostId: null,
  activeRingIdx: 0,
  drones: Array.from({ length: DRONE_COUNT }, (_, i) => ({
    id: i,
    alive: true,
    respawnAt: 0,
  })),
  killFeed: [],
  startTimeMs: Date.now(),
  points: {
    playerKill: 1000,
    hitBonus: 50,
    ringPass: 200,
    droneKill: 350,
    crashPenalty: 150,
  },
};

function sanitizeName(name) {
  const s = String(name || 'PILOT').trim().toUpperCase().replace(/[^A-Z0-9_\- ]/g, '').slice(0, 14);
  return s || 'PILOT';
}

function assignTeamAuto() {
  let alpha = 0;
  let bravo = 0;
  for (const p of players.values()) {
    if (p.team === 'alpha') alpha++;
    else if (p.team === 'bravo') bravo++;
  }
  return alpha <= bravo ? 'alpha' : 'bravo';
}

function getSpawnPoint(playerIndex, team, forceAir = false) {
  const onRunway = !forceAir && room.spawnMode === 'runway';
  if (onRunway) {
    // South Airbase (Alpha / FFA) at z=+140 facing North (-Z)
    // North Airbase (Bravo) at z=-2810 facing South (+Z)
    const isNorthBase = room.mode === 'teams' && team === 'bravo';
    const laneOffset = ((playerIndex % 3) - 1) * 11;
    const stagger = Math.floor(playerIndex / 3) * 28;
    if (isNorthBase) {
      return { pos: [laneOffset, 10.6, -2800 + stagger], yaw: Math.PI, grounded: true };
    }
    return { pos: [laneOffset, 10.6, 150 - stagger], yaw: 0, grounded: true };
  }
  if (room.mode === 'teams') {
    const isAlpha = team === 'alpha';
    const spread = ((playerIndex % 5) - 2) * 55;
    return isAlpha
      ? { pos: [spread, 125, 420], yaw: 0, grounded: false }
      : { pos: [spread, 145, -2450], yaw: Math.PI, grounded: false };
  }
  const angle = (playerIndex * 2.39996) % (Math.PI * 2);
  const rad = 680 + (playerIndex % 3) * 260;
  const x = Math.cos(angle) * rad;
  const z = Math.sin(angle) * rad - 950;
  const yaw = Math.atan2(-x, -(-950 - z));
  return { pos: [x, 165 + (playerIndex % 4) * 35, z], yaw, grounded: false };
}

function computeTeamScores() {
  let alpha = 0;
  let bravo = 0;
  for (const p of players.values()) {
    if (p.team === 'alpha') alpha += p.score;
    else if (p.team === 'bravo') bravo += p.score;
  }
  return { alpha, bravo };
}

function serializePlayerPublic(p) {
  return {
    id: p.id,
    name: p.name,
    team: p.team,
    color: room.mode === 'teams' ? (p.team === 'alpha' ? '#38bdf8' : '#fb7185') : p.color,
    score: p.score,
    kills: p.kills,
    deaths: p.deaths,
    rings: p.rings,
    drones: p.drones,
    hp: p.hp,
    alive: p.alive,
    streak: p.streak,
    isHost: p.id === room.hostId,
  };
}

function broadcast(msg, excludeId = null) {
  for (const [id, p] of players.entries()) {
    if (id !== excludeId) p.ws.sendJSON(msg);
  }
}

function broadcastRoomState() {
  const roster = Array.from(players.values())
    .map(serializePlayerPublic)
    .sort((a, b) => b.score - a.score || b.kills - a.kills);
  broadcast({
    type: 'room_state',
    phase: room.phase,
    mode: room.mode,
    spawnMode: room.spawnMode,
    durationSec: room.durationSec,
    timeRemaining: Math.ceil(room.timeRemaining),
    hostId: room.hostId,
    activeRingIdx: room.activeRingIdx,
    drones: room.drones.map((d) => ({ id: d.id, alive: d.alive })),
    teamScores: computeTeamScores(),
    roster,
    points: room.points,
    serverNow: Date.now() - room.startTimeMs,
  });
}

function pushFeed(text, accent = '#7cffb2') {
  const item = { id: Date.now() + Math.random(), text, accent };
  room.killFeed.unshift(item);
  if (room.killFeed.length > 6) room.killFeed.pop();
  broadcast({ type: 'feed', item });
}

function startMatch() {
  room.phase = 'playing';
  room.timeRemaining = room.durationSec;
  room.activeRingIdx = 0;
  room.killFeed = [];
  room.drones.forEach((d) => {
    d.alive = true;
    d.respawnAt = 0;
  });

  let idx = 0;
  for (const p of players.values()) {
    p.score = 0;
    p.kills = 0;
    p.deaths = 0;
    p.rings = 0;
    p.drones = 0;
    p.streak = 0;
    p.hp = 100;
    p.alive = true;
    p.joinedMidMatch = true;
    p.respawnAt = 0;
    p.invulnUntil = Date.now() + 3000;
    const sp = getSpawnPoint(idx++, p.team);
    p.pos = sp.pos;
    p.quat = [0, Math.sin(sp.yaw / 2), 0, Math.cos(sp.yaw / 2)];
    p.speed = sp.grounded ? 0 : 155;
    p.boosting = false;
    p.ws.sendJSON({ type: 'spawn', pos: sp.pos, yaw: sp.yaw, grounded: sp.grounded });
  }
  pushFeed(`MATCH STARTED — ${room.mode === 'teams' ? 'ALPHA vs BRAVO' : 'SINGLES FFA'}`, '#ffd166');
  broadcastRoomState();
}

function endMatch() {
  if (room.phase !== 'playing') return;
  room.phase = 'ended';
  const roster = Array.from(players.values())
    .map(serializePlayerPublic)
    .sort((a, b) => b.score - a.score || b.kills - a.kills);
  const teamScores = computeTeamScores();
  let winnerText = 'DRAW';
  if (room.mode === 'teams') {
    if (teamScores.alpha > teamScores.bravo) winnerText = 'ALPHA SQUADRON WINS!';
    else if (teamScores.bravo > teamScores.alpha) winnerText = 'BRAVO SQUADRON WINS!';
    else winnerText = 'SQUADRON TIE!';
  } else if (roster.length > 0) {
    winnerText = `${roster[0].name} WINS!`;
  }
  broadcast({ type: 'match_over', winnerText, teamScores, roster });
  broadcastRoomState();
}

function handleClientMessage(player, msg) {
  const now = Date.now();
  switch (msg.type) {
    case 'join': {
      player.name = sanitizeName(msg.name);
      if (msg.team === 'alpha' || msg.team === 'bravo') {
        player.team = msg.team;
      }
      if (room.phase === 'playing' && !player.joinedMidMatch) {
        player.joinedMidMatch = true;
        player.hp = 100;
        player.alive = true;
        player.invulnUntil = now + 3500;
        const sp = getSpawnPoint(players.size, player.team);
        player.pos = sp.pos;
        player.ws.sendJSON({ type: 'spawn', pos: sp.pos, yaw: sp.yaw, grounded: sp.grounded });
      }
      pushFeed(`${player.name} ENTERED AIRSPACE`, '#6ee7b7');
      broadcastRoomState();
      break;
    }

    case 'set_team': {
      if (msg.team === 'alpha' || msg.team === 'bravo') {
        player.team = msg.team;
        broadcastRoomState();
      }
      break;
    }

    case 'set_config': {
      if (player.id !== room.hostId) return;
      if (msg.mode === 'ffa' || msg.mode === 'teams') {
        room.mode = msg.mode;
      }
      if (msg.spawnMode === 'runway' || msg.spawnMode === 'air') {
        room.spawnMode = msg.spawnMode;
      }
      if (typeof msg.durationSec === 'number' && Number.isFinite(msg.durationSec)) {
        const clamped = Math.max(0, Math.min(3600, Math.round(msg.durationSec)));
        room.durationSec = clamped;
        if (room.phase === 'lobby') room.timeRemaining = clamped;
      }
      broadcastRoomState();
      break;
    }

    case 'start_match': {
      if (player.id !== room.hostId) return;
      startMatch();
      break;
    }

    case 'return_lobby': {
      if (player.id !== room.hostId) return;
      room.phase = 'lobby';
      room.timeRemaining = room.durationSec;
      broadcastRoomState();
      break;
    }

    case 'state': {
      if (!Array.isArray(msg.pos) || !Array.isArray(msg.quat)) return;
      player.pos = msg.pos;
      player.quat = msg.quat;
      player.speed = Number(msg.speed) || 150;
      player.boosting = !!msg.boosting;
      player.lastSeen = now;
      break;
    }

    case 'fire': {
      if (room.phase !== 'playing' || !player.alive) return;
      broadcast({
        type: 'fire',
        ownerId: player.id,
        team: player.team,
        isMissile: !!msg.isMissile,
        pos: msg.pos,
        vel: msg.vel,
        quat: msg.quat,
        targetPlayerId: msg.targetPlayerId ?? null,
        targetDroneId: msg.targetDroneId ?? null,
      }, player.id);
      // Warn locked target player of incoming missile!
      if (msg.isMissile && msg.targetPlayerId != null) {
        const target = players.get(msg.targetPlayerId);
        if (target && target.alive) {
          target.ws.sendJSON({ type: 'missile_warn', from: player.name });
        }
      }
      break;
    }

    case 'hit_player': {
      if (room.phase !== 'playing' || !player.alive) return;
      const victim = players.get(msg.victimId);
      if (!victim || !victim.alive || victim.id === player.id) return;
      if (room.mode === 'teams' && victim.team === player.team) return; // no friendly fire
      if (now < victim.invulnUntil) return;

      const dmg = msg.weapon === 'missile' ? 75 : 22;
      victim.hp = Math.max(0, victim.hp - dmg);
      victim.lastDamagedAt = now;
      player.score += room.points.hitBonus;

      victim.ws.sendJSON({ type: 'damaged', hp: victim.hp, by: player.name, weapon: msg.weapon });
      player.ws.sendJSON({ type: 'hit_confirm', victimId: victim.id, dmg, killed: victim.hp <= 0 });

      if (victim.hp <= 0) {
        victim.alive = false;
        victim.deaths += 1;
        victim.streak = 0;
        victim.respawnAt = now + 5200;

        player.kills += 1;
        player.streak += 1;
        const streakBonus = player.streak >= 3 ? (player.streak - 2) * 200 : 0;
        const totalPts = room.points.playerKill + streakBonus;
        player.score += totalPts;

        victim.ws.sendJSON({
          type: 'killed',
          killerId: player.id,
          killerName: player.name,
          weapon: msg.weapon === 'missile' ? 'FOX-3' : 'CANNON',
          respawnMs: 5200,
        });

        broadcast({ type: 'explosion', pos: victim.pos, scale: 2.2 });
        const wTag = msg.weapon === 'missile' ? 'FOX-3' : 'CANNON';
        const sTag = streakBonus > 0 ? ` [${player.streak}x STREAK]` : '';
        pushFeed(`${player.name} [${wTag}] ${victim.name} +${totalPts}${sTag}`, '#ff758f');
      }
      broadcastRoomState();
      break;
    }

    case 'ring_pass': {
      if (room.phase !== 'playing' || !player.alive) return;
      if (msg.ringIdx !== room.activeRingIdx) return;
      player.rings += 1;
      player.score += room.points.ringPass;
      room.activeRingIdx = (room.activeRingIdx + 1) % RING_COUNT;
      pushFeed(`${player.name} CLEARED RING #${msg.ringIdx + 1} +${room.points.ringPass}`, '#ffd166');
      broadcastRoomState();
      break;
    }

    case 'drone_kill': {
      if (room.phase !== 'playing' || !player.alive) return;
      const drone = room.drones[msg.droneId];
      if (!drone || !drone.alive) return;
      drone.alive = false;
      drone.respawnAt = now + 11000;
      player.drones += 1;
      player.score += room.points.droneKill;
      broadcast({ type: 'explosion', pos: msg.pos, scale: 1.4 });
      pushFeed(`${player.name} SPLASHED DRONE +${room.points.droneKill}`, '#56f0ff');
      broadcastRoomState();
      break;
    }

    case 'stunt': {
      if (room.phase !== 'playing' || !player.alive) return;
      const pts = Math.max(50, Math.min(800, Math.round(Number(msg.pts) || 250)));
      const label = String(msg.label || 'STUNT').toUpperCase().slice(0, 26);
      // Simple anti-spam cooldown (1.2s between stunt claims)
      if (player.lastStuntAt && now - player.lastStuntAt < 1200) return;
      player.lastStuntAt = now;
      player.score += pts;
      if (msg.repair) {
        player.hp = 100;
      }
      pushFeed(`${player.name} [${label}] +${pts}`, msg.accent || '#c084fc');
      broadcastRoomState();
      break;
    }

    case 'crash': {
      if (room.phase !== 'playing' || !player.alive) return;
      player.alive = false;
      player.hp = 0;
      player.deaths += 1;
      player.streak = 0;
      player.score = Math.max(0, player.score - room.points.crashPenalty);
      player.respawnAt = now + 5200;
      broadcast({ type: 'explosion', pos: player.pos, scale: 2.2 });
      pushFeed(`${player.name} CRASHED (-${room.points.crashPenalty})`, '#fb923c');
      broadcastRoomState();
      break;
    }
  }
}

// ============================================================================
// SERVER TICKS: 25 Hz FLIGHT SNAPSHOTS + 4 Hz MATCH / RESPAWN / REGEN TICK
// ============================================================================
setInterval(() => {
  if (players.size === 0) return;
  const states = [];
  for (const p of players.values()) {
    states.push({
      id: p.id,
      pos: p.pos,
      quat: p.quat,
      speed: p.speed,
      boosting: p.boosting,
      hp: p.hp,
      alive: p.alive,
    });
  }
  broadcast({ type: 'snapshots', t: Date.now() - room.startTimeMs, players: states });
}, 40); // 25 Hz

let lastTickMs = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = (now - lastTickMs) / 1000;
  lastTickMs = now;

  let dirty = false;

  // Match countdown timer
  if (room.phase === 'playing' && room.durationSec > 0) {
    const prevSec = Math.ceil(room.timeRemaining);
    room.timeRemaining = Math.max(0, room.timeRemaining - dt);
    if (Math.ceil(room.timeRemaining) !== prevSec) dirty = true;
    if (room.timeRemaining <= 0) {
      endMatch();
      return;
    }
  }

  // Drone respawns
  for (const d of room.drones) {
    if (!d.alive && now >= d.respawnAt) {
      d.alive = true;
      dirty = true;
    }
  }

  // Player respawns & slow out-of-combat HP regeneration
  let idx = 0;
  for (const p of players.values()) {
    idx++;
    if (room.phase === 'playing') {
      if (!p.alive && p.respawnAt > 0 && now >= p.respawnAt) {
        p.alive = true;
        p.hp = 100;
        p.respawnAt = 0;
        p.invulnUntil = now + 3200;
        const sp = getSpawnPoint(idx + Math.floor(Math.random() * 6), p.team);
        p.pos = sp.pos;
        p.ws.sendJSON({ type: 'spawn', pos: sp.pos, yaw: sp.yaw, grounded: sp.grounded });
        dirty = true;
      } else if (p.alive && p.hp < 100 && now - p.lastDamagedAt > 7500) {
        p.hp = Math.min(100, p.hp + 4);
        dirty = true;
      }
    }
  }

  if (dirty) broadcastRoomState();
}, 250);

// Keepalive ping every 15s
setInterval(() => {
  for (const p of players.values()) p.ws.ping();
}, 15000);

// ============================================================================
// HTTP STATIC FILE SERVER + WEBSOCKET UPGRADE HANDLER
// ============================================================================
const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }

  if (urlPath === '/api/info') {
    const lan = getLanAddresses();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ port: PORT, lan }));
    return;
  }

  const safeRel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const absPath = path.resolve(__dirname, safeRel);
  if (!absPath.startsWith(__dirname)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(absPath, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(absPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': ext === '.glb' ? 'public, max-age=3600' : 'no-cache',
    });
    fs.createReadStream(absPath).pipe(res);
  });
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.destroy();
    return;
  }
  const accept = crypto
    .createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');

  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  const ws = new WSClient(socket);
  const id = nextPlayerId++;
  const color = FFA_COLORS[(id - 1) % FFA_COLORS.length];
  const player = {
    id,
    ws,
    name: `RAPTOR-${id}`,
    team: assignTeamAuto(),
    color,
    score: 0,
    kills: 0,
    deaths: 0,
    rings: 0,
    drones: 0,
    streak: 0,
    hp: 100,
    alive: true,
    pos: [0, 120, 160],
    quat: [0, 0, 0, 1],
    speed: 155,
    boosting: false,
    respawnAt: 0,
    invulnUntil: 0,
    lastDamagedAt: 0,
    lastSeen: Date.now(),
    joinedMidMatch: false,
  };

  players.set(id, player);
  if (room.hostId === null) room.hostId = id;

  ws.sendJSON({
    type: 'welcome',
    id,
    name: player.name,
    team: player.team,
    color: player.color,
    lan: getLanAddresses(),
    serverNow: Date.now() - room.startTimeMs,
  });
  broadcastRoomState();

  ws.onMessage = (raw) => {
    const msg = JSON.parse(raw);
    handleClientMessage(player, msg);
  };

  ws.onClose = () => {
    players.delete(id);
    pushFeed(`${player.name} LEFT AIRSPACE`, '#94a3b8');
    if (room.hostId === id) {
      const next = players.keys().next();
      room.hostId = next.done ? null : next.value;
    }
    if (players.size === 0) {
      room.phase = 'lobby';
      room.timeRemaining = room.durationSec;
    }
    broadcastRoomState();
  };
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  APEX-22 // LAN Multiplayer Server running on port ${PORT}`);
  console.log(`  Local:   http://localhost:${PORT}`);
  const lan = getLanAddresses();
  for (const l of lan) {
    console.log(`  LAN:     ${l.url}  (${l.iface})`);
  }
  console.log('');
});
