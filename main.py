import re
import os
import sqlite3
import threading
from flask import Flask, request, jsonify, render_template_string
from telegram import Update, ReplyKeyboardMarkup, KeyboardButton, InlineKeyboardMarkup, InlineKeyboardButton, WebAppInfo
from telegram.ext import Application, CommandHandler, MessageHandler, filters, ContextTypes

# ==========================================
# 1. መሰረታዊ ማስተካከያዎች (እዚህ ጋር የእርስዎን መረጃ ያስገቡ)
# ==========================================
BOT_TOKEN = "9045041200:AAHtWJVccZr6tz8Dv1Vm7jXj-GxdPpRY0a0"      # ከ @BotFather ያገኙትን የ Good bingo ቶከን ያስገቡ
ADMIN_ID =     758213699              # የእርስዎን የቴሌግራም User ID ያስገቡ (ከ @userinfobot ያገኙታል)
SECRET_KEY = "BingoOne2026Secret"              # ስልክዎ ላይ ባለው SMS Forwarder URL ላይ የሚገባ የይለፍ ቃል
RENDER_APP_URL = "https://onrender.com"  # Render ላይ ሲጭኑ የሚሰጥዎትን ሊንክ እዚህ ያስገቡ
TELEBIRR_NUMBER = "0961068641"                 # ተጫዋቾች ብር የሚልኩበት የእርስዎ ቴሌብር ቁጥር
TELEBIRR_NAME = "natneal"                     # በቴሌብር የሚታየው ስምዎ

# ==========================================
# 2. ዳታቤዝ (SQLite Database)
# ==========================================
conn = sqlite3.connect("good_bingo.db", check_same_thread=False)
cursor = conn.cursor()

cursor.execute("""
CREATE TABLE IF NOT EXISTS users (
    user_id INTEGER PRIMARY KEY,
    name TEXT,
    phone TEXT DEFAULT 'አልተመዘገበም',
    balance REAL DEFAULT 0.0,
    coins INTEGER DEFAULT 50,
    referred_by INTEGER
)
""")

cursor.execute("""
CREATE TABLE IF NOT EXISTS telebirr_tx (
    tx_id TEXT PRIMARY KEY,
    amount REAL,
    is_used INTEGER DEFAULT 0
)
""")
conn.commit()

def get_user(user_id):
    cursor.execute("SELECT * FROM users WHERE user_id = ?", (user_id,))
    return cursor.fetchone()

def register_user(user_id, name, referred_by=None):
    if not get_user(user_id):
        cursor.execute("INSERT INTO users (user_id, name, referred_by) VALUES (?, ?, ?)", (user_id, name, referred_by))
        if referred_by and get_user(referred_by):
            cursor.execute("UPDATE users SET coins = coins + 20 WHERE user_id = ?", (referred_by,))
        conn.commit()

# ==========================================
# 3. ቴሌግራም ውስጥ የሚከፈት የቢንጎ ጌም (Mini App HTML)
# ==========================================
MINI_APP_HTML = """
<!DOCTYPE html>
<html lang="am">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Good Bingo - ቢንጎ ዋን</title>
    <script src="https://telegram.org"></script>
    <style>
        body { font-family: 'Segoe UI', sans-serif; background-color: #0f172a; color: #fff; margin: 0; padding: 15px; text-align: center; }
        .header { background: #1e293b; padding: 12px; border-radius: 10px; margin-bottom: 15px; border: 1px solid #334155; }
        .header h2 { margin: 0; color: #facc15; font-size: 1.3rem; }
        .bet-buttons { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 15px 0; }
        .bet-btn { background: #334155; color: #fff; border: 2px solid transparent; padding: 10px 5px; border-radius: 8px; font-weight: bold; cursor: pointer; }
        .bet-btn.active { background: #0ea5e9; border-color: #facc15; color: #000; }
        .cartela-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 8px; max-height: 280px; overflow-y: auto; background: #1e293b; padding: 10px; border-radius: 10px; }
        .cartela-num { background: #475569; padding: 12px 5px; border-radius: 6px; font-weight: bold; cursor: pointer; }
        .cartela-num.selected { background: #22c55e; color: #000; }
        #game-screen { display: none; }
        .call-box { background: #1e293b; padding: 12px; border-radius: 10px; margin-bottom: 15px; border: 1px solid #facc15; }
        #current-call { font-size: 2.2rem; font-weight: bold; color: #38bdf8; }
        .bingo-header, .bingo-board { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; }
        .bingo-header { color: #facc15; font-weight: bold; font-size: 1.2rem; margin-bottom: 5px; }
        .cell { background: #334155; padding: 14px 4px; border-radius: 8px; font-weight: bold; font-size: 1.1rem; cursor: pointer; }
        .cell.marked { background: #22c55e; color: #000; }
        .cell.free { background: #f59e0b; color: #000; font-size: 0.85rem; }
        .action-btn { width: 100%; padding: 14px; margin-top: 15px; font-size: 1.1rem; font-weight: bold; border: none; border-radius: 10px; cursor: pointer; }
        .btn-start { background: #22c55e; color: #000; }
        .btn-bingo { background: #facc15; color: #000; }
        #msg { margin-top: 12px; font-weight: bold; color: #f87171; }
    </style>
</head>
<body>
    <div class="header">
        <h2>🎱 Good Bingo (ቢንጎ ዋን)</h2>
        <div id="user-greeting" style="font-size: 0.85rem; color: #cbd5e1; margin-top: 4px;">እንኳን ደህና መጡ!</div>
    </div>
    <div id="selection-screen">
        <div><strong>1. የመወራረጃ መደብ ይምረጡ (ብር)፦</strong></div>
        <div class="bet-buttons">
            <button class="bet-btn active" onclick="selectBet(10, this)">10 ብር</button>
            <button class="bet-btn" onclick="selectBet(20, this)">20 ብር</button>
            <button class="bet-btn" onclick="selectBet(50, this)">50 ብር</button>
            <button class="bet-btn" onclick="selectBet(100, this)">100 ብር</button>
        </div>
        <div style="margin-bottom: 8px;"><strong>2. እድለኛ ካርቴላ ይምረጡ (1 - 50)፦</strong></div>
        <div class="cartela-grid" id="cartela-list"></div>
        <button class="action-btn btn-start" onclick="startGame()">🚀 ጨዋታውን ጀምር</button>
        <div id="sel-msg" style="color: #f87171; margin-top: 8px; font-weight: bold;"></div>
    </div>
    <div id="game-screen">
        <div class="call-box">
            <div style="font-size: 0.85rem; color: #94a3b8;">መደብ: <span id="active-bet">10</span> ብር | ካርቴላ #<span id="active-cartela">1</span></div>
            <div id="current-call">ዝግጁ...</div>
        </div>
        <div class="bingo-header"><div>B</div><div>I</div><div>N</div><div>G</div><div>O</div></div>
        <div class="bingo-board" id="board"></div>
        <button class="action-btn btn-bingo" onclick="checkBingo()">🎉 BINGO! (አሸንፌያለሁ)</button>
        <div id="msg"></div>
    </div>
    <script>
        const tg = window.Telegram.WebApp;
        tg.expand();
        if (tg.initDataUnsafe && tg.initDataUnsafe.user) {
            document.getElementById('user-greeting').innerText = "ተጫዋች: " + tg.initDataUnsafe.user.first_name;
        }
        let selectedBet = 10, selectedCartela = null, calledNumbers = [], callInterval;
        const cartelaList = document.getElementById('cartela-list');
        for (let i = 1; i <= 50; i++) {
            let div = document.createElement('div');
            div.className = 'cartela-num';
            div.innerText = i;
            div.onclick = function() {
                document.querySelectorAll('.cartela-num').forEach(el => el.classList.remove('selected'));
                div.classList.add('selected');
                selectedCartela = i;
            };
            cartelaList.appendChild(div);
        }
        function selectBet(amount, btn) {
            selectedBet = amount;
            document.querySelectorAll('.bet-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
        }
        function generateColumn(min, max) {
            let nums = [];
            while (nums.length < 5) {
                let r = Math.floor(Math.random() * (max - min + 1)) + min;
                if (!nums.includes(r)) nums.push(r);
            }
            return nums;
        }
        function startGame() {
            if (!selectedCartela) {
                document.getElementById('sel-msg').innerText = "⚠️ እባክዎ መጀመሪያ ካርቴላ ይምረጡ!";
                return;
            }
            document.getElementById('selection-screen').style.display = 'none';
            document.getElementById('game-screen').style.display = 'block';
            document.getElementById('active-bet').innerText = selectedBet;
            document.getElementById('active-cartela').innerText = selectedCartela;
            const boardEl = document.getElementById('board');
            boardEl.innerHTML = '';
            let cols = [generateColumn(1, 15), generateColumn(16, 30), generateColumn(31, 45), generateColumn(46, 60), generateColumn(61, 75)];
            for (let row = 0; row < 5; row++) {
                for (let col = 0; col < 5; col++) {
                    let cell = document.createElement('div');
                    cell.className = 'cell';
                    if (row === 2 && col === 2) {
                        cell.innerText = 'FREE';
                        cell.classList.add('free', 'marked');
                    } else {
                        let num = cols[col][row];
                        cell.innerText = num;
                        cell.onclick = function() {
                            if (calledNumbers.includes(num)) cell.classList.toggle('marked');
                            else document.getElementById('msg').innerText = '❌ ይህ ቁጥር ገና አልተጠራም!';
                        };
                    }
                    boardEl.appendChild(cell);
                }
            }
            callInterval = setInterval(autoCallNumber, 3000);
        }
        function autoCallNumber() {
            if (calledNumbers.length >= 75) { clearInterval(callInterval); return; }
            let num;
            do { num = Math.floor(Math.random() * 75) + 1; } while (calledNumbers.includes(num));
            calledNumbers.push(num);
            let letter = num <= 15 ? 'B' : num <= 30 ? 'I' : num <= 45 ? 'N' : num <= 60 ? 'G' : 'O';
            document.getElementById('current-call').innerText = `${letter}-${num}`;
            document.getElementById('msg').innerText = '';
        }
        function checkBingo() {
            const cells = document.querySelectorAll('.cell');
            const grid = [];
