JOB CARDS - COMPANY SERVER
==========================

EASY WAY (Windows): download JobCardsServerSetup.exe and double-click it.
Nothing else to install. If Windows says "Windows protected your PC", click
"More info" and then "Run anyway".

The server then:
- starts by itself whenever the PC starts (in the background, no window)
- opens its page the first time, where you choose a password for it
- shows a connection code, like K7P2-9XMQ

On the company admin's phone: Job Cards app > Settings > Company server, type
the code, tap Connect. Done. The company's phones sync through this PC from
anywhere (Wi-Fi or mobile data) and everything is kept here and backed up every
night. Only companies that connected with a code can use it.

To open the server's page later: double-click "Job Cards Server" on the desktop.

Keep the PC switched on and set it not to go to sleep. While it's off, the
phones keep working and the server catches up when it's back.

BACKUPS: every night at 2am, kept 30 days. On the server's page: "Back up now",
"Download" (keep a copy on a USB stick or in Google Drive) and "Restore from a
backup file" (for example on a new PC).

---------------------------------------------------------------------------
WITHOUT THE INSTALLER (any PC with Node.js): run "node server.js" in this
folder, or double-click "Start Server.bat" on Windows. The page is at
http://localhost:8080 and phones on the same Wi-Fi can use the address shown.
