# Install on Windows or Mac

This guide gets the dashboard open in your browser in about five minutes, with no terminal needed. You install Node.js once, download the bot, and double-click a file to start it.

You need Windows 10 or newer, or macOS. The bot runs only on your own computer and never buys anything.

When you finish, your browser shows the dashboard at <http://127.0.0.1:4321> with a green **Connected** badge in the top bar.

- [Windows](#windows)
- [Mac](#mac)
- [See the full dashboard with invented data](#see-the-full-dashboard-with-invented-data)
- [Update to a new version](#update-to-a-new-version)
- [Fix a problem](#fix-a-problem)

## Windows

### 1. Install Node.js

1. Open <https://nodejs.org>.
2. Download the **LTS** version for Windows. The file ends in `.msi`.
3. Open the file and click **Next** through the installer. The default choices are fine.

If you already use the Windows package manager, this command does the same: `winget install OpenJS.NodeJS.LTS`.

### 2. Download the bot

1. Open <https://github.com/hybridbonfire/futgg-price-bot>.
2. Click the green **Code** button, then **Download ZIP**.
3. In your Downloads folder, right-click `futgg-price-bot-main.zip` and choose **Properties**.
4. Tick **Unblock** at the bottom, if it is there, and click **OK**.
5. Right-click the ZIP again and choose **Extract All**, then **Extract**.

Step 4 stops Windows from asking about every file in the folder. You get a folder named `futgg-price-bot-main`. You can move it anywhere.

### 3. Start the bot

1. Open the `futgg-price-bot-main` folder.
2. Double-click **Start FUTGG Price Bot**. Windows may hide the `.cmd` ending.

A black window opens with the line `FUT.GG Price Bot running at http://127.0.0.1:4321`. Your browser then opens the dashboard.

Keep the black window open while you use the bot. Closing it stops the bot.

Windows may warn you about a downloaded file from an unknown publisher, which is likely if you skipped step 4 above. At "Open File - Security Warning", click **Run**. At "Windows protected your PC", click **More info**, then **Run anyway**.

### 4. Stop the bot

Use any one of these:

- Double-click **Stop FUTGG Price Bot** in the same folder.
- In the dashboard, open **Settings** and choose **Shut down**.
- Click the black window and press `Ctrl+C`.

## Mac

### 1. Install Node.js

1. Open <https://nodejs.org>.
2. Download the **LTS** version for macOS. The file ends in `.pkg`.
3. Open the file and click **Continue** through the installer. The default choices are fine.

If you use Homebrew, this command does the same: `brew install node`.

### 2. Download the bot

1. Open <https://github.com/hybridbonfire/futgg-price-bot>.
2. Click the green **Code** button, then **Download ZIP**.
3. Open your Downloads folder. If you see `futgg-price-bot-main.zip`, double-click it to unzip it.

Safari unzips downloads by itself, so you may already see the folder `futgg-price-bot-main`. You can move it anywhere.

### 3. Allow the two launchers, once

macOS blocks scripts downloaded from the internet until you allow them. Do this for **Start FUTGG Price Bot.command**, and later for **Stop FUTGG Price Bot.command**.

On macOS 15 Sequoia or newer:

1. Double-click the file. macOS says it cannot be opened. Click **Done**.
2. Open **System Settings**, then **Privacy & Security**.
3. Scroll down to **Security**. Click **Open Anyway** next to the file's name.
4. Enter your Mac password, then click **Open Anyway** again.

On macOS 14 Sonoma or older, Control-click the file, choose **Open**, then click **Open** in the warning.

macOS remembers the choice, so later double-clicks just work.

### 4. Start the bot

Double-click **Start FUTGG Price Bot.command**.

A Terminal window opens with the line `FUT.GG Price Bot running at http://127.0.0.1:4321`. Your browser then opens the dashboard.

If macOS asks whether Terminal may access your Downloads folder, click **Allow**. Terminal needs it to read the bot's files.

Keep the Terminal window open while you use the bot. Closing it stops the bot.

### 5. Stop the bot

Use any one of these:

- Double-click **Stop FUTGG Price Bot.command**.
- In the dashboard, open **Settings** and choose **Shut down**.
- Click the Terminal window and press `Control+C`.

## What you see the first time

The dashboard shows the cards on the FUT.GG momentum board. It also shows an amber message: **The last scan had a problem**, saying that FUT.GG refuses price requests.

That message is expected today. FUT.GG refuses sales and auction data to automated tools, and the bot respects the refusal, so it lists no buy candidates. The [README](../README.md#price-data-is-refused-by-futgg) explains this in full.

## See the full dashboard with invented data

Demo mode fills the dashboard with invented players and prices. It sends nothing to FUT.GG.

On Windows:

1. Open the `futgg-price-bot-main` folder.
2. Click the address bar at the top, type `cmd` and press Enter.
3. In the black window, type `"Start FUTGG Price Bot.cmd" demo` and press Enter.

On a Mac:

1. Open **Terminal** from Applications, then Utilities.
2. Type `cd` and a space. Drag the `futgg-price-bot-main` folder into the window, then press Return.
3. Type `./"Start FUTGG Price Bot.command" demo` and press Return.

A blue **Demo data** badge in the top bar shows demo mode is on. Stop it the same way as the normal bot.

## Update to a new version

1. Stop the bot.
2. Download the ZIP again and unzip it, as in step 2.
3. Delete the old folder.

The bot keeps nothing on disk that you would lose. Settings you change in the dashboard last until the bot stops. Your browser remembers the theme and alert switches.

## Fix a problem

| What you see | What to do |
| --- | --- |
| "Node.js 20 or newer is required, and it was not found" | Install Node.js, step 1. Then restart your computer, or log out and in |
| "This computer has Node.js 18" or another number below 20 | Install the current LTS version from nodejs.org over the old one |
| The window opens, but the browser does not | Open <http://127.0.0.1:4321> yourself |
| "already running" | The bot runs in another window. The launcher opens the dashboard for it |
| `EADDRINUSE` and port 4321 | Another program uses port 4321. Close it, or start with `--port 4322` |
| Mac: "could not be executed because you do not have appropriate access privileges" | In Terminal, inside the bot's folder, run `chmod +x *.command` |

Starting on another port uses the same command as demo mode, with `--port 4322` in place of `demo`. The dashboard is then at <http://127.0.0.1:4322>. The Stop launchers only know port 4321, so stop that bot from **Settings**.

Still stuck? [Open an issue](https://github.com/hybridbonfire/futgg-price-bot/issues) with your system, your Node.js version (`node -v`), and the text in the bot's window.
