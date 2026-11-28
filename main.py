import re
import os
import sqlite3
import threading
from flask import Flask, request, jsonify, send_file
from telegram import Update, ReplyKeyboardMarkup, KeyboardButton, InlineKeyboardMarkup, InlineKeyboardButton, WebAppInfo
from telegram.ext import Application, CommandHandler, MessageHandler, filters, ContextTypes

# ==========================================
# 1. መሰረታዊ ማስተካከያዎች
# ==========================================
BOT_TOKEN = "9045041200:AAHtWJVccZr6tz8Dv1Vm7jXj-GxdPpRY0a0"      # ከ @BotFather ያገኙትን ቶከን እዚህ ያስገቡ
ADMIN_ID = 758213699                           # የእርስዎ የቴሌግራም User ID
SECRET_KEY = "BingoOne2026Secret"              # ስልክዎ ላይ ባለው SMS Forwarder URL ላይ የሚገባ የይለፍ ቃል
RENDER_APP_URL = "https://bingo-bot-ebce.onrender.com"
TELEBIRR_NUMBER = "0961068641"                 # ተጫዋቾች ብር የሚልኩበት የእርስዎ ቴሌብር ቁጥር
TELEBIRR_NAME = "Natneal Ashebir"              # በቴሌብር የሚታየው ስምዎ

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
# 3. Flask Web Server & Telebirr SMS Webhook
# ==========================================
flask_app = Flask(__name__)

@flask_app.route('/', methods=['GET'])
def home():
    return "Good Bingo Bot Server is Active!", 200

@flask_app.route('/game', methods=['GET'])
def serve_game():
    return send_file("game.html")

@flask_app.route('/sms-webhook', methods=['POST', 'GET'])
def receive_sms():
    req_secret = request.args.get("secret") or (request.json or {}).get("secret") or request.form.get("secret")
    if req_secret != SECRET_KEY:
        return jsonify({"status": "unauthorized"}), 401

    raw_data = ""
    if request.is_json:
        raw_data = str(request.json)
    elif request.form:
        raw_data = " ".join([f"{k}: {v}" for k, v in request.form.items()])
    else:
        raw_data = request.get_data(as_text=True)

    if "127" in raw_data or "telebirr" in raw_data.lower() or "ቴሌብር" in raw_data:
        amount_match = re.search(r'(?:ETB|ብር)\s*([0-9]+(?:\.[0-9]+)?)', raw_data, re.IGNORECASE)
        if not amount_match:
            amount_match = re.search(r'([0-9]+(?:\.[0-9]+)?)\s*(?:ETB|ብር)', raw_data, re.IGNORECASE)

        tx_match = re.search(
            r'(?:transaction\s*(?:number|id)\s*(?:is|:)?\s*|የሂሳብ\s*እንቅስቃሴ\s*ቁጥር\s*(?:፡|:)?\s*)([A-Z0-9]{8,15})',
            raw_data,
            re.IGNORECASE
        )

        if amount_match and tx_match:
            amount = float(amount_match.group(1))
            tx_id = tx_match.group(1).upper()
            try:
                cursor.execute("INSERT INTO telebirr_tx (tx_id, amount, is_used) VALUES (?, ?, 0)", (tx_id, amount))
                conn.commit()
                print(f"New Telebirr Deposit: {tx_id} -> {amount} ETB")
            except sqlite3.IntegrityError:
                pass

    return jsonify({"status": "ok"}), 200

def run_flask():
    port = int(os.environ.get("PORT", 5000))
    flask_app.run(host="0.0.0.0", port=port)

# ==========================================
# 4. የቴሌግራም ቦት ሜኑ እና ተግባራት
# ==========================================
def get_main_menu():
    keyboard = [
        [KeyboardButton("🚀 Start the Bot"), KeyboardButton("🎱 Start Playing Bingo")],
        [KeyboardButton("📝 Register for an Account"), KeyboardButton("💰 Check Account Balance")],
        [KeyboardButton("📥 Deposit Your Account"), KeyboardButton("📤 Withdraw Funds")],
        [KeyboardButton("🔄 Convert Coin to Wallet"), KeyboardButton("👥 Invite Your Friend")],
        [KeyboardButton("📖 View Game Instruction"), KeyboardButton("☎️ Contact Support")]
    ]
    return ReplyKeyboardMarkup(keyboard, resize_keyboard=True)

async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user = update.effective_user
    ref_id = int(context.args) if context.args and context.args.isdigit() else None
    register_user(user.id, user.first_name, ref_id)

    welcome_text = (
        f"👋 ሰላም {user.first_name}! ወደ **Good Bingo (ቢንጎ ዋን)** እንኳን በደህና መጡ! 🎉\n\n"
        "እዚህ ቦት ላይ በቀላሉ ቢንጎ በመጫወት መዝናናት እና በቅጽበት ገንዘብ ማሸነፍ ይችላሉ።\n"
        "👇 ለመጀመር ከታች ካሉት አማራጮች አንዱን ይምረጡ፦"
    )
    await update.message.reply_text(welcome_text, reply_markup=get_main_menu(), parse_mode="Markdown")

async def handle_message(update: Update, context: ContextTypes.DEFAULT_TYPE):
    text = update.message.text.strip()
    user_id = update.effective_user.id
    user_data = get_user(user_id)

    if not user_data:
        register_user(user_id, update.effective_user.first_name)
        user_data = get_user(user_id)

    state = context.user_data.get("state")

    if state == "WAITING_PHONE":
        cursor.execute("UPDATE users SET phone = ? WHERE user_id = ?", (text, user_id))
        conn.commit()
        context.user_data["state"] = None
        await update.message.reply_text(f"✅ ስልክ ቁጥርዎ `{text}` በተሳካ ሁኔታ ተመዝግቧል!", parse_mode="Markdown")
        return

    elif state == "WAITING_TX_ID":
        context.user_data["state"] = None
        tx_id = text.upper()
        cursor.execute("SELECT amount, is_used FROM telebirr_tx WHERE tx_id = ?", (tx_id,))
        tx_record = cursor.fetchone()

        if not tx_record:
            await update.message.reply_text(
                "❌ ይህ የትራንዛክሽን ቁጥር አልተገኘም ወይም ገና አልደረሰም።\n"
                "እባክዎ ትክክለኛውን ኮድ (ለምሳሌ፡ `BFC45X89`) ደግመው ይሞክሩ።",
                parse_mode="Markdown"
            )
        elif tx_record[1] == 1:
            await update.message.reply_text("⚠️ ይህ የትራንዛክሽን ቁጥር ቀድሞ ጥቅም ላይ ውሏል!")
        else:
            amount = tx_record[0]
            cursor.execute("UPDATE telebirr_tx SET is_used = 1 WHERE tx_id = ?", (tx_id,))
            cursor.execute("UPDATE users SET balance = balance + ? WHERE user_id = ?", (amount, user_id))
            conn.commit()

            await update.message.reply_text(
                f"🎉 **ክፍያዎ በተሳካ ሁኔታ ተረጋግጧል!**\n\n"
                f"💵 የተጨመረ ብር፦ **{amount} ብር**\n"
                f"🧾 ትራንዛክሽን ቁጥር፦ `{tx_id}`",
                parse_mode="Markdown"
            )
            await context.bot.send_message(
                chat_id=ADMIN_ID,
                text=f"✅ **አውቶማቲክ ዲፖዚት!**\n👤 ተጫዋች: {user_data[1]} (`{user_id}`)\n💵 መጠን: **{amount} ብር**\n🧾 ኮድ: `{tx_id}`",
                parse_mode="Markdown"
            )
        return

    elif state == "WAITING_WITHDRAW_AMOUNT":
        context.user_data["state"] = None
        try:
            amount = float(text)
            if amount < 50:
                await update.message.reply_text("❌ ዝቅተኛው ወጪ መጠን **50 ብር** ነው።", parse_mode="Markdown")
            elif amount > user_data[3]:
                await update.message.reply_text("❌ በአካውንትዎ ውስጥ በቂ ቀሪ ሂሳብ የለም!")
            else:
                cursor.execute("UPDATE users SET balance = balance - ? WHERE user_id = ?", (amount, user_id))
                conn.commit()
                await update.message.reply_text(f"✅ የ **{amount} ብር** ወጪ ጥያቄዎ ተልኳል። ወደ `{user_data[2]}` ይላክልዎታል!", parse_mode="Markdown")
                await context.bot.send_message(
                    chat_id=ADMIN_ID,
                    text=f"📤 **የወጪ ጥያቄ (Withdraw)!**\n👤 ተጫዋች: {user_data[1]} (`{user_id}`)\n📱 ስልክ: `{user_data[2]}`\n💵 መጠን: **{amount} ብር**",
                    parse_mode="Markdown"
                )
        except ValueError:
            await update.message.reply_text("❌ እባክዎ ትክክለኛ ቁጥር ብቻ ያስገቡ።")
        return

    if text == "🚀 Start the Bot":
        await start(update, context)

    elif text == "🎱 Start Playing Bingo":
       game_ur1 = "https://ai.studio/apps/632517ce-1521-485d-a52b-4a26bf851f05"
       kb = InlineKeyboardMarkup([
            [InlineKeyboardButton("🎮 ካርቴላ ይምረጡና ይጫወቱ (Open Game)", web_app=WebAppInfo(url=game_url))]
        ])
       msg = (
            "🎱 **Good Bingo ቀጥታ ጨዋታ**\n\n"
            f"💵 ያለዎት ቀሪ ሂሳብ፦ **{user_data[3]} ብር**\n"
            "👇 ከታች ያለውን ቁልፍ በመጫን መጫወት ይጀምሩ!"
        )
       await update.message.reply_text(msg, reply_markup=kb, parse_mode="Markdown")

    elif text == "📝 Register for an Account":
        context.user_data["state"] = "WAITING_PHONE"
        await update.message.reply_text("📝 እባክዎ የቴሌብር ስልክ ቁጥርዎን ይጻፉ (ለምሳሌ፡ `0911223344`):", parse_mode="Markdown")

    elif text == "💰 Check Account Balance":
        msg = (
            "💰 **የአካውንትዎ ቀሪ ሂሳብ**\n\n"
            f"🆔 መለያ ቁጥር: `{user_id}`\n"
            f"📱 የተመዘገበ ስልክ: `{user_data[2]}`\n"
            f"💵 ዋና ሂሳብ: **{user_data[3]} ብር**\n"
            f"🪙 የቦነስ ኮይን: **{user_data[4]} Coins**"
        )
        await update.message.reply_text(msg, parse_mode="Markdown")

    elif text == "📥 Deposit Your Account":
        context.user_data["state"] = "WAITING_TX_ID"
        msg = (
            "📥 **አውቶማቲክ ገንዘብ ማስገቢያ**\n\n"
            f"📱 **ቴሌብር ቁጥር፦** `{TELEBIRR_NUMBER}` ({TELEBIRR_NAME})\n\n"
            "ገንዘቡን ከላኩ በኋላ ከ `127` በሚመጣልዎት መልዕክት ላይ ያለውን **የትራንዛክሽን ቁጥር** እዚህ ይጻፉ፦"
        )
        await update.message.reply_text(msg, parse_mode="Markdown")

    elif text == "📤 Withdraw Funds":
        if user_data[2] == "አልተመዘገበም": 
            await update.message.reply_text("⚠️ መጀመሪያ **Register for an Account** በመጫን ስልክ ቁጥርዎን ያስመዝግቡ!", parse_mode="Markdown")
        else:
            context.user_data["state"] = "WAITING_WITHDRAW_AMOUNT"
            await update.message.reply_text(f"📤 ወጪ ማድረግ የሚፈልጉትን የብር መጠን ይጻፉ (ቀሪ ሂሳብ: **{user_data[3]} ብር**)፦", parse_mode="Markdown")
    elif text == "🔄 Convert Coin to Wallet":
        coins = user_data[4]
        if coins >= 100:
            birr_to_add = (coins // 100) * 10
            rem_coins = coins % 100
            cursor.execute("UPDATE users SET balance = balance + ?, coins = ? WHERE user_id = ?", (birr_to_add, rem_coins, user_id))
            conn.commit()
            await update.message.reply_text(f"🎉 **{birr_to_add} ብር** ወደ ዋሌትዎ ተዛውሯል!", parse_mode="Markdown")
        else:
            await update.message.reply_text(f"🪙 ያለዎት ኮይን **{coins}** ነው። ወደ ብር ለመቀየር ቢያንስ **100 Coins** ያስፈልግዎታል።", parse_mode="Markdown")

    elif text == "👥 Invite Your Friend":
        bot_username = (await context.bot.get_me()).username
        invite_link = f"https://t.me{bot_username}?start={user_id}"
        await update.message.reply_text(f"👥 **ጓደኛዎን ይጋብዙ፣ 20 Coins ያግኙ!**\n\n🔗 `{invite_link}`", parse_mode="Markdown")

    elif text == "📖 View Game Instruction":
        await update.message.reply_text("📖 **የጨዋታ መመሪያ**\n\n1. ሂሳብዎን በቴሌብር ይሙሉ።\n2. Start Playing Bingo የሚለውን ተጭነው ካርቴላ ይምረጡ።\n3. መስመር ሲሞሉ BINGO ይበሉ!", parse_mode="Markdown")

    elif text == "☎️ Contact Support":
        await update.message.reply_text("☎️ ለማንኛውም እገዛ ያግኙን፦ @BingoOneSupport")

async def admin_add_balance(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if update.effective_user.id != ADMIN_ID:
        return
    try:
        target_id = int(context.args[0])
        amount = float(context.args[1])
        cursor.execute("UPDATE users SET balance = balance + ? WHERE user_id = ?", (amount, target_id))
        conn.commit()
        await update.message.reply_text(f"✅ ለ `{target_id}` **{amount} ብር** ተጨምሯል!", parse_mode="Markdown")
        await context.bot.send_message(chat_id=target_id, text=f"🎉 **{amount} ብር** ወደ ዋሌትዎ ተጨምሯል!", parse_mode="Markdown")
    except Exception:
        await update.message.reply_text("❌ አጠቃቀም፡ `/add USER_ID AMOUNT`", parse_mode="Markdown")

async def admin_stats(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if update.effective_user.id != ADMIN_ID:
        return
    cursor.execute("SELECT COUNT(*), SUM(balance) FROM users")
    total_users, total_bal = cursor.fetchone()
    await update.message.reply_text(f"📊 **አጠቃላይ መረጃ**\n👥 ተጫዋቾች: **{total_users}**\n💰 ጠቅላላ ሂሳብ: **{total_bal or 0} ብር**", parse_mode="Markdown")

def run_bot():
    app = Application.builder().token(BOT_TOKEN).build()
    app.add_handler(CommandHandler("start", start))
    app.add_handler(CommandHandler("add", admin_add_balance))
    app.add_handler(CommandHandler("stats", admin_stats))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, handle_message))
    print("Good Bingo Bot Started...")
    app.run_polling(stop_signals=None)

if __name__ == "__main__":
    threading.Thread(target=run_bot, daemon=True).start()
    port = int(os.environ.get("PORT", 10000))
    flask_app.run(host="0.0.0.0", port=port)
    
