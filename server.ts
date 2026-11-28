import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import {createServer} from 'node:http';
import {WebSocketServer, WebSocket} from 'ws';
import {createServer as createViteServer} from 'vite';
import {
  createShuffledBallDeck,
  generateBingoCard,
  numberToAmharicCall,
} from './src/utils/bingo.ts';
import type {BingoCell} from './src/utils/bingo.ts';

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_FILE = path.join(DATA_DIR, 'bingo_store.json');

interface ServerUserAccount {
  userId: number;
  name: string;
  phone: string;
  registered: boolean;
  registrationBonus: number;
  totalDeposited: number;
  totalWon: number;
  totalLost: number;
  totalConverted: number;
  totalWithdrawn: number;
  lockedStake: number;
  coins: number;
  referralsCount: number;
  referredBy: string | null;
}

interface StoreData {
  nextUserId: number;
  usersByPhone: Record<string, ServerUserAccount>;
  usedTxIds: string[];
}

interface ClaimedCartelaInfo {
  cartelaNumber: number;
  userId: number;
  userName: string;
  phone: string;
  stake: number;
  isBot?: boolean;
}

interface RoundWinnerInfo {
  type: 'PLAYER' | 'HOUSE';
  cartelaNumber: number;
  winnerName: string;
  userId?: number;
  stake?: number;
  prize: number;
  winningCoords: string[];
  callsCount: number;
}

const BOT_PLAYER_NAMES = [
  'አበበ', 'ብሩክ', 'ዳዊት', 'ኤደን', 'ፋሲል', 'ሄለን', 'ካሳ', 'ሊያ', 'ሚኪያስ', 'ናሆም',
  'ሳራ', 'ዮሐንስ', 'ቤዛ', 'ዳንኤል', 'ፍቅር', 'ገነት', 'ሃና', 'ክብሮም', 'ማርታ', 'ናታን',
  'ራሄል', 'ሳሙኤል', 'ትግስት', 'ዮናስ', 'ዘላለም', 'አለም', 'ብርሃን', 'ደሳለኝ', 'ኤልሳ', 'ፍሬው',
  'ግርማ', 'ሂሩት', 'ከበደ', 'ለምለም', 'መኮንን', 'ንጉስ', 'ራስ', 'ሰላም', 'ታደሰ', 'ውብሸት',
  'ዘውዱ', 'አማኑኤል', 'ቤተል', 'ደረጀ', 'ኤርሚያስ', 'ፍፁም', 'ጌታቸው', 'ሀብታም', 'ኪሩቤል', 'መስፍን',
  'አዲስ', 'በላይ', 'ዳግም', 'ኤፍሬም', 'ፋንታሁን', 'ገብሬ', 'ሀይሌ', 'ካህሳይ', 'ለማ', 'ማሙሽ',
  'ነብዩ', 'ሩት', 'ሰለሞን', 'ተስፋዬ', 'ወርቁ', 'ዘነበ', 'አስቴር', 'ብሌን', 'ደመቀ', 'ኤሊያስ',
  'ፈለቀ', 'ግዛው', 'ህሊና', 'ከተማ', 'ልኡል', 'መላኩ', 'ንግስት', 'ረድኤት', 'ስንታየሁ', 'ታምራት',
  'ውበት', 'ዘሪሁን', 'አቤል', 'ብርቱካን', 'ዶርካስ', 'ኤልያና', 'ፍቅርተ', 'ጉዲሳ', 'ሀብቴ', 'ካሌብ',
  'ሉላ', 'ሜሮን', 'ናርዶስ', 'ሮቤል', 'ሲሳይ', 'ትዕግስት', 'ዋሲሁን', 'ዘመን', 'አንዱአለም', 'በረከት',
];

function getContenderName(cartelaNumber: number, roundNumber: number): string {
  const index = (cartelaNumber + roundNumber * 13) % BOT_PLAYER_NAMES.length;
  return BOT_PLAYER_NAMES[index];
}

type RoomPhase = 'COUNTDOWN' | 'PLAYING' | 'ROUND_END';

function loadStore(): StoreData {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, {recursive: true});
    }
    if (!fs.existsSync(STORE_FILE)) {
      const initial: StoreData = {nextUserId: 84920135, usersByPhone: {}, usedTxIds: []};
      fs.writeFileSync(STORE_FILE, JSON.stringify(initial, null, 2), 'utf8');
      return initial;
    }
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as StoreData;
    return {
      nextUserId: parsed.nextUserId || 84920135,
      usersByPhone: parsed.usersByPhone || {},
      usedTxIds: Array.isArray(parsed.usedTxIds) ? parsed.usedTxIds : [],
    };
  } catch {
    return {nextUserId: 84920135, usersByPhone: {}, usedTxIds: []};
  }
}

const store: StoreData = loadStore();

function saveStore(): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, {recursive: true});
    }
    fs.writeFileSync(STORE_FILE, JSON.stringify(store, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to persist store:', err);
  }
}

function findUserById(userId: number): ServerUserAccount | undefined {
  return Object.values(store.usersByPhone).find((u) => u.userId === userId);
}

function computeBalance(u: ServerUserAccount): number {
  const raw =
    u.registrationBonus +
    u.totalDeposited +
    u.totalWon +
    u.totalConverted -
    u.totalLost -
    u.totalWithdrawn -
    u.lockedStake;
  return Math.max(0, Math.round(raw * 100) / 100);
}

// Clear any stale locked stakes if server restarted mid-round
for (const u of Object.values(store.usersByPhone)) {
  u.lockedStake = 0;
}
saveStore();

function shuffleNumbers(arr: number[]): number[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function checkCardLines(
  card: BingoCell[][],
  calledSet: Set<number>,
  markedSet?: Set<string>,
): string[] {
  const coords = new Set<string>();

  const isCellHit = (r: number, c: number): boolean => {
    const cell = card[r][c];
    if (cell.value === 'FREE') return true;
    const hitCalled = calledSet.has(cell.value);
    if (!hitCalled) return false;
    if (markedSet) {
      return markedSet.has(`${r}-${c}`);
    }
    return true;
  };

  for (let r = 0; r < 5; r += 1) {
    if ([0, 1, 2, 3, 4].every((c) => isCellHit(r, c))) {
      for (let c = 0; c < 5; c += 1) coords.add(`${r}-${c}`);
    }
  }
  for (let c = 0; c < 5; c += 1) {
    if ([0, 1, 2, 3, 4].every((r) => isCellHit(r, c))) {
      for (let r = 0; r < 5; r += 1) coords.add(`${r}-${c}`);
    }
  }
  if ([0, 1, 2, 3, 4].every((i) => isCellHit(i, i))) {
    for (let i = 0; i < 5; i += 1) coords.add(`${i}-${i}`);
  }
  if ([0, 1, 2, 3, 4].every((i) => isCellHit(i, 4 - i))) {
    for (let i = 0; i < 5; i += 1) coords.add(`${i}-${4 - i}`);
  }

  return Array.from(coords);
}

function pickRandomContenderTarget(): number {
  return 46 + Math.floor(Math.random() * (88 - 46 + 1));
}

function createShuffledBotPool(): number[] {
  // Internal contender card IDs live strictly outside human boards (501..600)
  return shuffleNumbers(Array.from({length: 100}, (_, idx) => 501 + idx));
}

interface BotContender {
  cartelaNumber: number;
  userName: string;
  stake: number;
}

// Authoritative 24/7 Live Bingo Room State
const room = {
  roundNumber: 1,
  phase: 'COUNTDOWN' as RoomPhase,
  countdownSec: 30,
  claimedCartelas: {} as Record<number, ClaimedCartelaInfo>,
  botContenders: [] as BotContender[],
  targetContenders: pickRandomContenderTarget(),
  botQueue: createShuffledBotPool(),
  botPlayOrder: [] as number[],
  isGameFavored: true,
  deck: [] as number[],
  calledNumbers: [] as number[],
  winner: null as RoundWinnerInfo | null,
};

let wssRef: WebSocketServer | null = null;

function computeRoomMetrics() {
  const humanClaims = Object.values(room.claimedCartelas);
  const botCount = room.botContenders.length;
  const activePlayersCount = humanClaims.length + botCount;
  const humanPool = humanClaims.reduce((sum, c) => sum + c.stake, 0);
  const botPool = room.botContenders.reduce((sum, b) => sum + b.stake, 0);
  const totalPool = humanPool + botPool;
  const highestHumanStake = humanClaims.reduce((max, c) => Math.max(max, c.stake), 0);
  const winnerShareBirr = Math.max(
    highestHumanStake > 0 ? highestHumanStake * 8 : 0,
    Math.round(totalPool * 0.85),
  );
  return {activePlayersCount, winnerShareBirr};
}

function isUserPlayingInRoom(userId?: number): boolean {
  if (typeof userId !== 'number' || userId <= 0) return false;
  return Object.values(room.claimedCartelas).some((c) => c.userId === userId);
}

function getPublicRoomState(viewerUserId?: number) {
  const {activePlayersCount, winnerShareBirr} = computeRoomMetrics();
  const publicClaims: Record<number, Omit<ClaimedCartelaInfo, 'isBot'>> = {};
  for (const [key, claim] of Object.entries(room.claimedCartelas)) {
    publicClaims[Number(key)] = {
      cartelaNumber: claim.cartelaNumber,
      userId: claim.userId,
      userName: claim.userName,
      phone: claim.phone,
      stake: claim.stake,
    };
  }
  const canViewGamePlay =
    room.phase === 'COUNTDOWN' || isUserPlayingInRoom(viewerUserId);

  return {
    roundNumber: room.roundNumber,
    phase: room.phase,
    countdownSec: room.countdownSec,
    claimedCartelas: publicClaims,
    calledNumbers: canViewGamePlay ? room.calledNumbers : [],
    winner: canViewGamePlay ? room.winner : null,
    onlineConnections: wssRef ? wssRef.clients.size : 0,
    activePlayersCount,
    winnerShareBirr,
  };
}

function broadcast(payload: unknown): void {
  if (!wssRef) return;
  const serialized = JSON.stringify(payload);
  for (const client of wssRef.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(serialized);
    }
  }
}

function broadcastRoomState(): void {
  if (!wssRef) return;
  for (const client of wssRef.clients) {
    if (client.readyState === WebSocket.OPEN) {
      const clientWithId = client as WebSocket & {boundUserId?: number};
      client.send(
        JSON.stringify({
          type: 'room:state',
          room: getPublicRoomState(clientWithId.boundUserId),
        }),
      );
    }
  }
}

function pushAccountUpdateToSocket(ws: WebSocket, account: ServerUserAccount): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({type: 'account:sync', account}));
  }
}

function broadcastAccountUpdatesForParticipants(userIds: number[]): void {
  if (!wssRef || userIds.length === 0) return;
  for (const uid of userIds) {
    const acc = findUserById(uid);
    if (!acc) continue;
    const msg = JSON.stringify({type: 'account:sync', account: acc});
    for (const client of wssRef.clients) {
      const clientWithId = client as WebSocket & {boundUserId?: number};
      if (client.readyState === WebSocket.OPEN && clientWithId.boundUserId === uid) {
        client.send(msg);
      }
    }
  }
}

function settleLosersAndClearLocks(winnerUserId?: number): number[] {
  const affectedUserIds: number[] = [];
  for (const claim of Object.values(room.claimedCartelas)) {
    const acc = findUserById(claim.userId);
    if (!acc) continue;
    affectedUserIds.push(acc.userId);
    if (winnerUserId && acc.userId === winnerUserId) {
      acc.lockedStake = Math.max(0, acc.lockedStake - claim.stake);
    } else {
      acc.lockedStake = Math.max(0, acc.lockedStake - claim.stake);
      acc.totalLost += claim.stake;
    }
  }
  saveStore();
  return affectedUserIds;
}

function addGradualContenders(desiredTotal: number): boolean {
  const humanCount = Object.keys(room.claimedCartelas).length;
  let currentTotal = humanCount + room.botContenders.length;
  const targetCap = Math.max(desiredTotal, humanCount);
  let added = false;
  while (currentTotal < targetCap && room.botQueue.length > 0) {
    const nextCartela = room.botQueue.pop()!;
    room.botContenders.push({
      cartelaNumber: nextCartela,
      userName: getContenderName(nextCartela, room.roundNumber),
      stake: 10,
    });
    currentTotal += 1;
    added = true;
  }
  return added;
}

function buildRoundDeck(
  isGameFavored: boolean,
  humanClaims: ClaimedCartelaInfo[],
  botContenders: BotContender[],
): number[] {
  let targetCardNum: number | null = null;
  if (isGameFavored && botContenders.length > 0) {
    targetCardNum =
      botContenders[Math.floor(Math.random() * botContenders.length)].cartelaNumber;
  } else if (!isGameFavored && humanClaims.length > 0) {
    targetCardNum =
      humanClaims[Math.floor(Math.random() * humanClaims.length)].cartelaNumber;
  }

  if (targetCardNum === null) {
    return createShuffledBallDeck();
  }

  const card = generateBingoCard(targetCardNum);
  const lineNums: number[] = [];
  for (const col of [0, 1, 3, 4]) {
    const val = card[2][col].value;
    if (typeof val === 'number') {
      lineNums.push(val);
    }
  }

  const lineSet = new Set(lineNums);
  const remaining = shuffleNumbers(
    Array.from({length: 75}, (_, i) => i + 1).filter((n) => !lineSet.has(n)),
  );
  const earlyMix = shuffleNumbers([...lineNums, ...remaining.slice(0, 10)]);
  return [...earlyMix, ...remaining.slice(10)];
}

function startCountdownRound(): void {
  room.roundNumber += 1;
  room.phase = 'COUNTDOWN';
  room.countdownSec = 30;
  room.claimedCartelas = {};
  room.botContenders = [];
  room.targetContenders = pickRandomContenderTarget();
  room.botQueue = createShuffledBotPool();
  room.botPlayOrder = [];
  room.isGameFavored = true;
  room.deck = [];
  room.calledNumbers = [];
  room.winner = null;
  broadcastRoomState();
}

function transitionToPlaying(): void {
  // Top up internal contenders to the round's randomized 46..88 target
  addGradualContenders(room.targetContenders);
  room.botPlayOrder = shuffleNumbers(
    room.botContenders.map((b) => b.cartelaNumber),
  );
  const humanClaims = Object.values(room.claimedCartelas);
  // 60% game win rate, 40% player win rate when human players participate
  room.isGameFavored = humanClaims.length === 0 ? true : Math.random() < 0.6;
  room.deck = buildRoundDeck(room.isGameFavored, humanClaims, room.botContenders);
  room.calledNumbers = [room.deck[0]];
  room.winner = null;
  room.phase = 'PLAYING';
  broadcastRoomState();
}

function drawNextBall(): void {
  if (room.phase !== 'PLAYING') return;

  const nextIndex = room.calledNumbers.length;
  if (nextIndex >= room.deck.length) {
    const affected = settleLosersAndClearLocks();
    const {winnerShareBirr} = computeRoomMetrics();
    const fallbackBot = room.botContenders[0];
    const fallbackNum = fallbackBot ? fallbackBot.cartelaNumber : 501;
    room.phase = 'ROUND_END';
    room.winner = {
      type: 'HOUSE',
      cartelaNumber: fallbackNum,
      winnerName: fallbackBot
        ? fallbackBot.userName
        : getContenderName(fallbackNum, room.roundNumber),
      prize: winnerShareBirr,
      winningCoords: ['0-0', '1-1', '2-2', '3-3', '4-4'],
      callsCount: nextIndex,
    };
    broadcastRoomState();
    broadcastAccountUpdatesForParticipants(affected);
    setTimeout(startCountdownRound, 6000);
    return;
  }

  const nextBall = room.deck[nextIndex];
  room.calledNumbers.push(nextBall);

  // On 40% player-favored rounds, allow human players time until call #22 before bot checks
  const allowBotCheck = room.isGameFavored || room.calledNumbers.length >= 22;
  if (allowBotCheck) {
    const calledSet = new Set(room.calledNumbers);
    for (const botCardNum of room.botPlayOrder) {
      const bot = room.botContenders.find((b) => b.cartelaNumber === botCardNum);
      if (!bot) continue;
      const card = generateBingoCard(botCardNum);
      const winningCoords = checkCardLines(card, calledSet);
      if (winningCoords.length > 0) {
        const affected = settleLosersAndClearLocks();
        const {winnerShareBirr} = computeRoomMetrics();
        room.phase = 'ROUND_END';
        room.winner = {
          type: 'HOUSE',
          cartelaNumber: botCardNum,
          winnerName: bot.userName,
          prize: winnerShareBirr,
          winningCoords,
          callsCount: room.calledNumbers.length,
        };
        broadcastRoomState();
        broadcastAccountUpdatesForParticipants(affected);
        setTimeout(startCountdownRound, 6000);
        return;
      }
    }
  }

  broadcastRoomState();
}

// 24/7 Server Clock: 1s countdown ticks (gradual 46..88 contender fill) + 4s ball calls
let tickCounter = 0;
setInterval(() => {
  if (room.phase === 'COUNTDOWN') {
    room.countdownSec -= 1;
    if (room.countdownSec <= 0) {
      room.countdownSec = 0;
      tickCounter = 0;
      transitionToPlaying();
    } else {
      const elapsed = 30 - room.countdownSec;
      const desiredTotal = Math.round((elapsed / 30) * room.targetContenders);
      const added = addGradualContenders(desiredTotal);
      if (added) {
        broadcastRoomState();
      } else {
        broadcast({
          type: 'room:countdown',
          roundNumber: room.roundNumber,
          countdownSec: room.countdownSec,
          onlineConnections: wssRef ? wssRef.clients.size : 0,
        });
      }
    }
  } else if (room.phase === 'PLAYING') {
    tickCounter += 1;
    if (tickCounter >= 4) {
      tickCounter = 0;
      drawNextBall();
    }
  }
}, 1000);

async function startServer() {
  const app = express();
  app.use(express.json());

  // REST API: Register / Login with Phone
  app.post('/api/register', (req, res) => {
    const rawName = String(req.body?.name || '').trim() || 'ተጫዋች';
    const rawPhone = String(req.body?.phone || '').replace(/\s+/g, '').trim();
    const referredBy = req.body?.referredBy ? String(req.body.referredBy).trim() : null;

    if (!/^(09|07)\d{8}$/.test(rawPhone)) {
      res.status(400).json({
        error: 'እባክዎ ትክክለኛ የኢትዮጵያ ስልክ ቁጥር ያስገቡ (በ 09 ወይም 07 የሚጀምር 10 አሃዝ)።',
      });
      return;
    }

    const existing = store.usersByPhone[rawPhone];
    if (existing) {
      if (rawName && rawName !== 'ተጫዋች') {
        existing.name = rawName;
      }
      saveStore();
      res.json({account: existing, isNew: false});
      return;
    }

    const newUserId = store.nextUserId++;
    const newAccount: ServerUserAccount = {
      userId: newUserId,
      name: rawName,
      phone: rawPhone,
      registered: true,
      registrationBonus: 10,
      totalDeposited: 0,
      totalWon: 0,
      totalLost: 0,
      totalConverted: 0,
      totalWithdrawn: 0,
      lockedStake: 0,
      coins: 0,
      referralsCount: 0,
      referredBy,
    };

    if (referredBy) {
      const refNum = Number(referredBy);
      const inviter = Number.isFinite(refNum) ? findUserById(refNum) : undefined;
      if (inviter) {
        inviter.coins += 3;
        inviter.referralsCount += 1;
      }
    }

    store.usersByPhone[rawPhone] = newAccount;
    saveStore();
    res.json({account: newAccount, isNew: true});
  });

  app.get('/api/account/:userId', (req, res) => {
    const uid = Number(req.params.userId);
    const acc = findUserById(uid);
    if (!acc) {
      res.status(404).json({error: 'Account not found'});
      return;
    }
    res.json({account: acc});
  });

  app.post('/api/deposit', (req, res) => {
    const uid = Number(req.body?.userId);
    const amount = Number(req.body?.amount);
    const txId = String(req.body?.txId || '')
      .trim()
      .toUpperCase();
    const acc = findUserById(uid);
    if (!acc) {
      res.status(404).json({error: 'መጀመሪያ ስልክ ቁጥርዎን ያስመዝግቡ።'});
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      res.status(400).json({error: 'ትክክለኛ የብር መጠን ያስገቡ።'});
      return;
    }
    if (!txId || txId.length < 4) {
      res.status(400).json({error: 'የደረሰኝ ቁጥር (Transaction ID) ማስገባት ግዴታ ነው።'});
      return;
    }
    if (store.usedTxIds.includes(txId)) {
      res.status(400).json({error: 'ይህ የደረሰኝ ቁጥር ቀድሞ ጥቅም ላይ ውሏል።'});
      return;
    }

    store.usedTxIds.push(txId);
    acc.totalDeposited += amount;
    acc.coins += 3;
    saveStore();
    res.json({account: acc});
  });

  app.post('/api/withdraw', (req, res) => {
    const uid = Number(req.body?.userId);
    const amount = Number(req.body?.amount);
    const acc = findUserById(uid);
    if (!acc) {
      res.status(404).json({error: 'መጀመሪያ ስልክ ቁጥርዎን ያስመዝግቡ።'});
      return;
    }
    const bal = computeBalance(acc);
    if (!Number.isFinite(amount) || amount <= 0) {
      res.status(400).json({error: 'ከ0 በላይ ትክክለኛ መጠን ያስገቡ።'});
      return;
    }
    if (amount > bal) {
      res.status(400).json({error: `ቀሪ ሂሳብዎ (${bal.toFixed(2)} ብር) ብቻ ነው።`});
      return;
    }

    acc.totalWithdrawn += amount;
    saveStore();
    res.json({account: acc});
  });

  app.post('/api/convert-coins', (req, res) => {
    const uid = Number(req.body?.userId);
    const acc = findUserById(uid);
    if (!acc) {
      res.status(404).json({error: 'መጀመሪያ ስልክ ቁጥርዎን ያስመዝግቡ።'});
      return;
    }
    if (acc.coins < 10) {
      res.status(400).json({error: 'ቢያንስ 10 Coins ያስፈልጋል።'});
      return;
    }

    const addedBirr = acc.coins;
    acc.totalConverted += addedBirr;
    acc.coins = 0;
    saveStore();
    res.json({account: acc, addedBirr});
  });

  app.post('/api/referral/simulate', (req, res) => {
    const uid = Number(req.body?.userId);
    const acc = findUserById(uid);
    if (!acc) {
      res.status(404).json({error: 'መጀመሪያ ስልክ ቁጥርዎን ያስመዝግቡ።'});
      return;
    }
    acc.coins += 3;
    acc.referralsCount += 1;
    saveStore();
    res.json({account: acc});
  });

  const ttsMemoryCache = new Map<number, Buffer>();
  const ttsCacheDir = path.join(DATA_DIR, 'tts_cache');

  app.get('/api/tts/:num', async (req, res) => {
    const num = Number(req.params.num);
    if (!Number.isInteger(num) || num < 1 || num > 75) {
      res.status(400).send('Invalid number');
      return;
    }

    const memBuf = ttsMemoryCache.get(num);
    if (memBuf) {
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(memBuf);
      return;
    }

    const diskPath = path.join(ttsCacheDir, `call_${num}.mp3`);
    try {
      if (fs.existsSync(diskPath)) {
        const buf = fs.readFileSync(diskPath);
        ttsMemoryCache.set(num, buf);
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(buf);
        return;
      }

      const amharicText = numberToAmharicCall(num);
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&tl=am&client=tw-ob&q=${encodeURIComponent(
        amharicText,
      )}`;
      const upstream = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
        },
      });
      if (!upstream.ok) {
        res.status(503).send('TTS unavailable');
        return;
      }
      const arr = await upstream.arrayBuffer();
      const buf = Buffer.from(arr);
      if (buf.length < 100) {
        res.status(503).send('TTS empty');
        return;
      }
      if (!fs.existsSync(ttsCacheDir)) {
        fs.mkdirSync(ttsCacheDir, {recursive: true});
      }
      fs.writeFileSync(diskPath, buf);
      ttsMemoryCache.set(num, buf);
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.send(buf);
    } catch {
      res.status(503).send('TTS error');
    }
  });

  app.get('/api/room', (_req, res) => {
    res.json({room: getPublicRoomState()});
  });

  const httpServer = createServer(app);
  const wss = new WebSocketServer({server: httpServer, path: '/ws'});
  wssRef = wss;

  wss.on('connection', (ws) => {
    const clientWithId = ws as WebSocket & {boundUserId?: number};
    ws.send(JSON.stringify({type: 'room:state', room: getPublicRoomState()}));
    broadcast({
      type: 'room:presence',
      onlineConnections: wss.clients.size,
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as {
          type: string;
          userId?: number;
          cartelaNumber?: number;
          stake?: number;
          markedCoords?: string[];
        };

        if (msg.type === 'auth:bind' && typeof msg.userId === 'number') {
          clientWithId.boundUserId = msg.userId;
          const acc = findUserById(msg.userId);
          if (acc) {
            pushAccountUpdateToSocket(ws, acc);
          }
          ws.send(
            JSON.stringify({
              type: 'room:state',
              room: getPublicRoomState(msg.userId),
            }),
          );
          return;
        }

        if (msg.type === 'game:join') {
          const userId = Number(msg.userId);
          const cartelaNumber = Number(msg.cartelaNumber);
          const stake = Number(msg.stake);

          if (room.phase !== 'COUNTDOWN') {
            ws.send(
              JSON.stringify({
                type: 'error',
                message: 'ጨዋታው ተጀምሯል! ቀጣዩ የ30 ሰከንድ ቆጠራ ሲጀምር ካርቴላ ይምረጡ።',
              }),
            );
            return;
          }

          if (!Number.isInteger(cartelaNumber) || cartelaNumber < 1 || cartelaNumber > 500) {
            ws.send(JSON.stringify({type: 'error', message: 'ትክክለኛ ካርቴላ ይምረጡ።'}));
            return;
          }

          if (![10, 20, 50, 100].includes(stake)) {
            ws.send(JSON.stringify({type: 'error', message: 'ትክክለኛ መደብ ይምረጡ።'}));
            return;
          }

          const acc = findUserById(userId);
          if (!acc) {
            ws.send(
              JSON.stringify({
                type: 'error',
                message: 'ኦንላይን ለመጫወት መጀመሪያ በ Register for an Account ይመዝገቡ።',
              }),
            );
            return;
          }

          clientWithId.boundUserId = acc.userId;

          const existingOwner = room.claimedCartelas[cartelaNumber];
          if (existingOwner && existingOwner.userId !== acc.userId) {
            ws.send(
              JSON.stringify({
                type: 'error',
                message: `ካርቴላ #${cartelaNumber} በሌላ ተጫዋች (${existingOwner.userName}) ተይዟል። ሌላ ቁጥር ይምረጡ።`,
              }),
            );
            return;
          }

          // Check if user already claimed another cartela in this countdown; release old one first
          let previousStake = 0;
          for (const [key, claim] of Object.entries(room.claimedCartelas)) {
            if (claim.userId === acc.userId) {
              previousStake += claim.stake;
              delete room.claimedCartelas[Number(key)];
            }
          }
          acc.lockedStake = Math.max(0, acc.lockedStake - previousStake);

          const avail = computeBalance(acc);
          if (avail < stake) {
            // Re-restore old claim if needed? Better simply reject and save
            saveStore();
            pushAccountUpdateToSocket(ws, acc);
            broadcastRoomState();
            ws.send(
              JSON.stringify({
                type: 'error',
                message: `በቂ ሂሳብ የለም (${avail.toFixed(2)} ብር)። Deposit Your Account ይጠቀሙ።`,
              }),
            );
            return;
          }

          acc.lockedStake += stake;
          room.claimedCartelas[cartelaNumber] = {
            cartelaNumber,
            userId: acc.userId,
            userName: acc.name,
            phone: acc.phone,
            stake,
          };
          saveStore();
          pushAccountUpdateToSocket(ws, acc);
          broadcastRoomState();
          return;
        }

        if (msg.type === 'game:leave') {
          const userId = Number(msg.userId);
          if (room.phase !== 'COUNTDOWN') return;
          const acc = findUserById(userId);
          if (!acc) return;

          for (const [key, claim] of Object.entries(room.claimedCartelas)) {
            if (claim.userId === acc.userId) {
              acc.lockedStake = Math.max(0, acc.lockedStake - claim.stake);
              delete room.claimedCartelas[Number(key)];
            }
          }
          saveStore();
          pushAccountUpdateToSocket(ws, acc);
          broadcastRoomState();
          return;
        }

        if (msg.type === 'game:claim_bingo') {
          if (room.phase !== 'PLAYING') {
            ws.send(JSON.stringify({type: 'error', message: 'ጨዋታው በመካሄድ ላይ አይደለም።'}));
            return;
          }

          const userId = Number(msg.userId);
          const cartelaNumber = Number(msg.cartelaNumber);
          const claim = room.claimedCartelas[cartelaNumber];

          if (!claim || claim.userId !== userId) {
            ws.send(JSON.stringify({type: 'error', message: 'ይህ ካርቴላ በእርስዎ ስም አልተያዘም።'}));
            return;
          }

          const card = generateBingoCard(cartelaNumber);
          const calledSet = new Set(room.calledNumbers);
          const markedSet = new Set(Array.isArray(msg.markedCoords) ? msg.markedCoords : []);
          const winningCoords = checkCardLines(card, calledSet, markedSet);

          if (winningCoords.length === 0) {
            ws.send(
              JSON.stringify({
                type: 'error',
                message: 'ገና ሙሉ መስመር አልሞሉም — የተጠሩ ቁጥሮችን በመንካት አንድ መስመር ይሙሉ!',
              }),
            );
            return;
          }

          const winnerAcc = findUserById(userId);
          if (!winnerAcc) return;

          const prize = Math.max(claim.stake * 8, computeRoomMetrics().winnerShareBirr);
          const netProfit = prize - claim.stake;
          winnerAcc.totalWon += netProfit;

          const affected = settleLosersAndClearLocks(winnerAcc.userId);
          room.phase = 'ROUND_END';
          room.winner = {
            type: 'PLAYER',
            cartelaNumber,
            winnerName: winnerAcc.name,
            userId: winnerAcc.userId,
            stake: claim.stake,
            prize,
            winningCoords,
            callsCount: room.calledNumbers.length,
          };

          broadcastRoomState();
          broadcastAccountUpdatesForParticipants(affected);
          setTimeout(startCountdownRound, 6000);
        }
      } catch (err) {
        console.error('WebSocket message error:', err);
      }
    });

    ws.on('close', () => {
      broadcast({
        type: 'room:presence',
        onlineConnections: wss.clients.size,
      });
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Bingo One 24/7 server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
